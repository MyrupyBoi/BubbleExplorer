use serde_json::Value;
use std::ffi::c_void;
use std::time::{Duration, Instant};
use windows::core::{s, w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{GetLastError, HWND, WIN32_ERROR};
use windows::Win32::Storage::FileSystem::GetLongPathNameW;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::UI::Shell::{
    IShellItem, IShellItemArray, SHCreateItemFromParsingName, SHCreateShellItemArrayFromIDLists,
    SHParseDisplayName, SIGDN, SIGDN_FILESYSPATH, Common::ITEMIDLIST, ILFree,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW,
    TranslateMessage, HWND_MESSAGE, MSG, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT,
    WINDOW_EX_STYLE, WINDOW_STYLE, WS_EX_TOOLWINDOW, WS_POPUP,
};

pub struct Failure {
    pub message: String,
    pub code: Option<i64>,
}

impl Failure {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: None }
    }

    /// A Win32 error number, with the text Windows has for it.
    pub fn win32(code: u32) -> Self {
        WIN32_ERROR(code).to_hresult().into()
    }

    pub fn last() -> Self {
        Self::win32(unsafe { GetLastError() }.0)
    }
}

impl From<windows::core::HRESULT> for Failure {
    fn from(result: windows::core::HRESULT) -> Self {
        windows::core::Error::from(result).into()
    }
}

impl From<windows::core::Error> for Failure {
    fn from(error: windows::core::Error) -> Self {
        let hresult = error.code().0 as u32;
        // Report plain Win32 numbers where there is one: 5 is easier to recognize than 0x80070005.
        let code = if hresult & 0xFFFF_0000 == 0x8007_0000 { hresult & 0xFFFF } else { hresult };
        let text = error.message();
        let message = if text.trim().is_empty() {
            format!("Windows reported error 0x{hresult:08X}.")
        } else {
            text.trim().to_string()
        };
        Self { message, code: Some(code as i64) }
    }
}

pub type Outcome<T = Value> = Result<T, Failure>;

pub fn text<'a>(args: &'a Value, name: &str) -> Outcome<&'a str> {
    args[name]
        .as_str()
        .filter(|value| !value.contains('\0'))
        .ok_or_else(|| Failure::new(format!("Missing \"{name}\".")))
}

pub fn texts(args: &Value, name: &str) -> Outcome<Vec<String>> {
    args[name]
        .as_array()
        .and_then(|list| {
            list.iter()
                .map(|v| v.as_str().filter(|s| !s.contains('\0')).map(String::from))
                .collect()
        })
        .ok_or_else(|| Failure::new(format!("Missing \"{name}\".")))
}

pub fn owner(args: &Value) -> HWND {
    HWND(args["hwnd"].as_i64().unwrap_or(0) as *mut c_void)
}

pub fn wide(value: &str) -> HSTRING {
    HSTRING::from(value)
}

/// The `\\?\` form, which has no 260-character limit.
pub fn long_path(path: &str) -> HSTRING {
    if path.starts_with(r"\\?\") || path.starts_with(r"\\.\") {
        HSTRING::from(path)
    } else if let Some(share) = path.strip_prefix(r"\\") {
        HSTRING::from(format!(r"\\?\UNC\{share}"))
    } else {
        HSTRING::from(format!(r"\\?\{path}"))
    }
}

pub fn from_wide(buffer: &[u16]) -> String {
    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..end])
}

/// Reads and frees a string that the shell allocated.
pub fn take_string(value: PWSTR) -> String {
    if value.is_null() {
        return String::new();
    }
    unsafe {
        let text = value.to_string().unwrap_or_default();
        CoTaskMemFree(Some(value.0 as *const c_void));
        text
    }
}

pub fn shell_item(path: &str) -> windows::core::Result<IShellItem> {
    unsafe { SHCreateItemFromParsingName(&wide(path), None) }
}

pub fn item_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    unsafe { item.GetDisplayName(kind) }.ok().map(take_string)
}

pub fn item_path(item: &IShellItem) -> Option<String> {
    item_name(item, SIGDN_FILESYSPATH)
}

/// An absolute item ID list that frees itself.
pub struct Pidl(pub *mut ITEMIDLIST);

impl Pidl {
    pub fn parse(path: &str) -> windows::core::Result<Self> {
        let mut pidl = std::ptr::null_mut();
        unsafe { SHParseDisplayName(&wide(path), None, &mut pidl, 0, None)? };
        Ok(Self(pidl))
    }

    pub fn as_const(&self) -> *const ITEMIDLIST {
        self.0
    }
}

impl Drop for Pidl {
    fn drop(&mut self) {
        unsafe { ILFree(Some(self.0)) };
    }
}

/// Windows hides from older programs that a file is only online. This asks for the truth.
pub fn expose_cloud_files() {
    const PHCM_EXPOSE_PLACEHOLDERS: i8 = 2;
    unsafe {
        let Ok(ntdll) = GetModuleHandleW(w!("ntdll.dll")) else { return };
        // Older builds of Windows 10 don't have it.
        if let Some(set_mode) = GetProcAddress(ntdll, s!("RtlSetProcessPlaceholderCompatibilityMode")) {
            let set_mode: unsafe extern "system" fn(i8) -> i8 = std::mem::transmute(set_mode);
            set_mode(PHCM_EXPOSE_PLACEHOLDERS);
        }
    }
}

/// Expands short names like `RUNNER~1`. The shell treats the two forms as different folders.
pub fn long_name(path: &str) -> String {
    let mut buffer = vec![0u16; 32_768];
    let length = unsafe { GetLongPathNameW(&wide(path), Some(&mut buffer)) } as usize;
    if length == 0 || length > buffer.len() { path.to_string() } else { from_wide(&buffer) }
}

pub fn shell_items(paths: &[String]) -> windows::core::Result<IShellItemArray> {
    let pidls = paths.iter().map(|p| Pidl::parse(p)).collect::<windows::core::Result<Vec<_>>>()?;
    let raw: Vec<*const ITEMIDLIST> = pidls.iter().map(Pidl::as_const).collect();
    unsafe { SHCreateShellItemArrayFromIDLists(&raw) }
}

/// A window of our own for calls that need one. Message-only unless `menu_owner` is set.
pub struct HiddenWindow(pub HWND);

impl HiddenWindow {
    pub fn new(menu_owner: bool) -> windows::core::Result<Self> {
        let (ex_style, style, parent) = if menu_owner {
            (WS_EX_TOOLWINDOW, WS_POPUP, None)
        } else {
            (WINDOW_EX_STYLE(0), WINDOW_STYLE(0), Some(HWND_MESSAGE))
        };
        let hwnd = unsafe {
            CreateWindowExW(
                ex_style, w!("STATIC"), PCWSTR::null(), style, 0, 0, 0, 0, parent, None, None, None,
            )?
        };
        Ok(Self(hwnd))
    }
}

impl Drop for HiddenWindow {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

/// Runs the message loop until `done` returns true or the time is up. True if `done` ended it.
pub fn pump_until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + limit;
    loop {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        if done() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        unsafe { MsgWaitForMultipleObjectsEx(None, 50, QS_ALLINPUT, MWMO_INPUTAVAILABLE) };
    }
}
