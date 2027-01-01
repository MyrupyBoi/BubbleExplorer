//! The real Windows context menu, and single commands from it. These load other programs' shell
//! extensions, so they run in a helper process of their own.
use crate::protocol::Context;
use crate::util::{owner, pump_until, shell_item, shell_items, text, texts, Failure, HiddenWindow, Outcome};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::ffi::CString;
use std::time::{Duration, Instant};
use windows::core::{IUnknown, Interface, BOOL, HSTRING, PCSTR, PCWSTR, PSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_SHIFT};
use windows::Win32::UI::Shell::{
    BHID_SFObject, BHID_SFUIObject, DefSubclassProc, IContextMenu, IContextMenu2, IContextMenu3,
    IShellFolder, SHCreateThreadRef, SHSetThreadRef, SetWindowSubclass, CMF_EXTENDEDVERBS,
    CMF_NORMAL, CMF_CANRENAME, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, GCS_VERBW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyMenu, EnumWindows, GetCursorPos, GetWindowThreadProcessId,
    IsWindowVisible, PostMessageW, SetForegroundWindow, TrackPopupMenuEx, HMENU, SW_SHOWNORMAL,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
    WM_NULL,
};

const CMIC_MASK_UNICODE: u32 = 0x4000;
const CMIC_MASK_SHIFT_DOWN: u32 = 0x1000_0000;
const CMIC_MASK_CONTROL_DOWN: u32 = 0x4000_0000;
const FIRST_ID: u32 = 1;
const LAST_ID: u32 = 0x7FFF;

/// Commands that the app carries out itself, so that its tabs, undo and clipboard stay right.
const APP_VERBS: [&str; 11] = [
    "open", "explore", "opennewwindow", "opennewtab", "opennewprocess", "cut", "copy", "paste",
    "delete", "rename", "refresh",
];

thread_local! {
    static ACTIVE_MENU: RefCell<Option<IContextMenu>> = const { RefCell::new(None) };
}

struct Ole;

impl Ole {
    fn start() -> windows::core::Result<Self> {
        unsafe { OleInitialize(None)? };
        Ok(Self)
    }
}

impl Drop for Ole {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

struct PopupMenu(HMENU);

impl Drop for PopupMenu {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.0);
        }
    }
}

/// Lets shell extensions fill and draw their own submenus.
unsafe extern "system" fn menu_proc(
    hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize,
) -> LRESULT {
    if matches!(msg, WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR) {
        let menu = ACTIVE_MENU.with_borrow(Clone::clone);
        if let Some(menu) = menu {
            if let Ok(menu) = menu.cast::<IContextMenu3>() {
                let mut result = LRESULT(0);
                if menu.HandleMenuMsg2(msg, wparam, lparam, Some(&mut result)).is_ok() {
                    return if msg == WM_MENUCHAR { result } else { LRESULT(0) };
                }
            } else if let Ok(menu) = menu.cast::<IContextMenu2>() {
                if menu.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                    return LRESULT(0);
                }
            }
        }
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

fn menu_for(paths: &[String], background: bool, hwnd: HWND) -> Outcome<IContextMenu> {
    unsafe {
        if background {
            let folder = paths.first().ok_or_else(|| Failure::new("Missing folder."))?;
            let folder: IShellFolder = shell_item(folder)?.BindToHandler(None, &BHID_SFObject)?;
            Ok(folder.CreateViewObject(hwnd)?)
        } else {
            Ok(shell_items(paths)?.BindToHandler(None, &BHID_SFUIObject)?)
        }
    }
}

fn verb_of(menu: &IContextMenu, index: u32) -> String {
    let mut buffer = [0u16; 260];
    let result = unsafe {
        menu.GetCommandString(
            index as usize, GCS_VERBW, None, PSTR(buffer.as_mut_ptr() as *mut u8), 259,
        )
    };
    if result.is_ok() { crate::util::from_wide(&buffer) } else { String::new() }
}

unsafe extern "system" fn count_visible(hwnd: HWND, data: LPARAM) -> BOOL {
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == GetCurrentProcessId() && IsWindowVisible(hwnd).as_bool() {
        *(data.0 as *mut u32) += 1;
    }
    BOOL(1)
}

fn visible_windows() -> u32 {
    let mut count = 0u32;
    unsafe {
        let _ = EnumWindows(Some(count_visible), LPARAM(&mut count as *mut _ as isize));
    }
    count
}

/// Runs something from the menu, then keeps this thread alive while it still has work or windows,
/// such as a Properties window. `done` is called as soon as the command itself has returned.
fn invoke_and_stay(run: impl FnOnce() -> Outcome<()>, done: impl FnOnce()) -> Outcome<()> {
    // Commands that continue on other threads hold a reference to this counter.
    let references = Box::leak(Box::new(0i32)) as *mut i32;
    let mut thread_ref: Option<IUnknown> = None;
    unsafe {
        let _ = SHCreateThreadRef(references, &mut thread_ref);
        let _ = SHSetThreadRef(thread_ref.as_ref());
    }
    run()?;
    done();
    unsafe {
        let _ = SHSetThreadRef(None);
    }
    drop(thread_ref);
    let started = Instant::now();
    let mut quiet_since = Instant::now();
    pump_until(Duration::from_secs(24 * 3600), || {
        let busy = visible_windows() > 0 || unsafe { references.read_volatile() } > 0;
        if busy {
            quiet_since = Instant::now();
        }
        started.elapsed() > Duration::from_secs(2) && quiet_since.elapsed() > Duration::from_secs(1)
    });
    Ok(())
}

fn key_down(key: i32) -> bool {
    unsafe { GetAsyncKeyState(key) < 0 }
}

/// Shows the menu at the mouse pointer. Answers `{"verb": "..."}` for a command that the app has to
/// run itself, and `{}` once Windows has run one or the menu was closed.
pub fn show(args: &Value, ctx: &Context) -> Outcome<()> {
    let paths = texts(args, "paths")?;
    let _ole = Ole::start()?;
    let window = HiddenWindow::new(true)?;
    let menu = menu_for(&paths, args["background"].as_bool().unwrap_or(false), window.0)?;
    let popup = PopupMenu(unsafe { CreatePopupMenu()? });
    let shift = key_down(VK_SHIFT.0 as i32);
    let flags = CMF_NORMAL | CMF_CANRENAME | if shift { CMF_EXTENDEDVERBS } else { 0 };
    unsafe { menu.QueryContextMenu(popup.0, 0, FIRST_ID, LAST_ID, flags).ok()? };

    let mut point = POINT::default();
    let chosen = unsafe {
        GetCursorPos(&mut point)?;
        if let (Some(x), Some(y)) = (args["x"].as_i64(), args["y"].as_i64()) {
            point = POINT { x: x as i32, y: y as i32 };
        }
        let _ = SetWindowSubclass(window.0, Some(menu_proc), 1, 0);
        ACTIVE_MENU.set(Some(menu.clone()));
        // Without the focus, the menu would not close when the user clicks elsewhere.
        let _ = SetForegroundWindow(window.0);
        ctx.emit(json!({ "shown": true }));
        let chosen = TrackPopupMenuEx(
            popup.0, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, point.x, point.y, window.0, None,
        );
        let _ = PostMessageW(Some(window.0), WM_NULL, WPARAM(0), LPARAM(0));
        chosen.0 as u32
    };
    if chosen < FIRST_ID {
        ACTIVE_MENU.set(None);
        ctx.answer(json!({}));
        return Ok(());
    }
    let index = chosen - FIRST_ID;
    let verb = verb_of(&menu, index);
    if APP_VERBS.iter().any(|own| verb.eq_ignore_ascii_case(own)) {
        ACTIVE_MENU.set(None);
        ctx.answer(json!({ "verb": verb.to_lowercase() }));
        return Ok(());
    }

    let mut mask = CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE;
    if key_down(VK_SHIFT.0 as i32) {
        mask |= CMIC_MASK_SHIFT_DOWN;
    }
    if key_down(VK_CONTROL.0 as i32) {
        mask |= CMIC_MASK_CONTROL_DOWN;
    }
    let info = CMINVOKECOMMANDINFOEX {
        cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: mask,
        hwnd: window.0,
        // Small numbers in the pointer mean "the nth entry".
        lpVerb: PCSTR(index as usize as *const u8),
        lpVerbW: PCWSTR(index as usize as *const u16),
        nShow: SW_SHOWNORMAL.0,
        ptInvoke: point,
        ..Default::default()
    };
    let result = invoke_and_stay(
        || {
            unsafe { menu.InvokeCommand(&info as *const _ as *const CMINVOKECOMMANDINFO)? };
            Ok(())
        },
        || ctx.answer(json!({})),
    );
    ACTIVE_MENU.set(None);
    result
}

fn invoke_verb(menu: &IContextMenu, verb: &str, hwnd: HWND) -> Outcome<()> {
    let popup = PopupMenu(unsafe { CreatePopupMenu()? });
    let ansi = CString::new(verb).map_err(|_| Failure::new("Invalid command."))?;
    let unicode = HSTRING::from(verb);
    unsafe {
        menu.QueryContextMenu(popup.0, 0, FIRST_ID, LAST_ID, CMF_NORMAL).ok()?;
        let info = CMINVOKECOMMANDINFOEX {
            cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
            fMask: CMIC_MASK_UNICODE,
            hwnd,
            lpVerb: PCSTR(ansi.as_ptr() as *const u8),
            lpVerbW: PCWSTR(unicode.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        menu.InvokeCommand(&info as *const _ as *const CMINVOKECOMMANDINFO)?;
    }
    Ok(())
}

pub fn invoke_on_item(path: &str, verb: &str, hwnd: HWND) -> Outcome<()> {
    let _ole = Ole::start()?;
    invoke_verb(&menu_for(&[path.to_string()], false, hwnd)?, verb, hwnd)
}

/// Runs one named command, such as `properties`, `print` or `runas`, on the given items.
pub fn run_verb(args: &Value, ctx: &Context) -> Outcome<()> {
    let paths = texts(args, "paths")?;
    let verb = text(args, "verb")?;
    let _ole = Ole::start()?;
    let window = HiddenWindow::new(true)?;
    let hwnd = if owner(args).is_invalid() { window.0 } else { owner(args) };
    let menu = menu_for(&paths, false, hwnd)?;
    invoke_and_stay(
        || {
            unsafe {
                let _ = SetForegroundWindow(window.0);
            }
            invoke_verb(&menu, verb, hwnd)
        },
        || ctx.answer(json!(true)),
    )
}

