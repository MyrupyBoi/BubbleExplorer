//! Answers "Show in folder" from other programs.
//!
//! `SHOpenFolderAndSelectItems` opens the folder with the default file manager, then waits up to 20
//! seconds for a File Explorer window to appear for it, so that it can select the item there. This
//! registers such a window for a moment: the caller returns at once, and we learn what to select.
use crate::protocol::Context;
use crate::util::{item_path, owner, pump_until, text, HiddenWindow, Outcome, Pidl};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::ffi::c_void;
use std::rc::Rc;
use std::time::{Duration, Instant};
use windows::core::{implement, BSTR, IUnknown, IUnknownImpl, Interface, Ref, BOOL, GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{E_NOINTERFACE, E_NOTIMPL, HWND, LPARAM, LRESULT, POINT, RECT, SHANDLE_PTR, VARIANT_BOOL, WPARAM};
use windows::Win32::System::Com::{
    CoCreateInstance, IDispatch, IDispatch_Impl, IServiceProvider, IServiceProvider_Impl, IStream,
    ITypeInfo, CLSCTX_ALL, DISPATCH_FLAGS, DISPPARAMS, EXCEPINFO,
};
use windows::Win32::System::Ole::{IOleWindow_Impl, OLEMENUGROUPWIDTHS, SafeArrayAccessData, SafeArrayCreateVector, SafeArrayUnaccessData};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::System::Variant::{VARENUM, VARIANT, VT_ARRAY, VT_UI1};
use windows::Win32::UI::Controls::TBBUTTON;
use windows::Win32::UI::Shell::{
    Common::ITEMIDLIST, IFolderView, IFolderView_Impl, ILCombine, ILFree, ILGetSize, IShellBrowser,
    IShellBrowser_Impl, IWebBrowser_Impl, IWebBrowserApp, IWebBrowserApp_Impl, IShellItem, IShellView, IShellView_Impl, IShellWindows, SHCreateItemFromIDList,
    ShellWindows, FOLDERSETTINGS, _SVGIO, SWC_EXPLORER, SVSI_SELECT,
};
use windows::Win32::UI::WindowsAndMessaging::{HMENU, MSG};

#[derive(Default)]
struct Found {
    items: Vec<String>,
    asked: bool,
    last: Option<Instant>,
    trace: Vec<String>,
}

#[implement(IWebBrowserApp, IServiceProvider, IShellBrowser, IShellView, IFolderView)]
struct FolderWindow {
    folder: Vec<u8>,
    hwnd: HWND,
    app: HWND,
    found: Rc<RefCell<Found>>,
}

impl FolderWindow_Impl {
    fn log(&self, what: &str) {
        self.found.borrow_mut().trace.push(what.to_string());
    }

    fn note_selection(&self, child: *const ITEMIDLIST, flags: u32) {
        let mut found = self.found.borrow_mut();
        found.trace.push(format!("select flags={flags:#x} null={}", child.is_null()));
        found.last = Some(Instant::now());
        if child.is_null() || flags & SVSI_SELECT.0 as u32 == 0 {
            return;
        }
        unsafe {
            let full = ILCombine(Some(self.folder.as_ptr() as *const ITEMIDLIST), Some(child));
            if let Ok(item) = SHCreateItemFromIDList(full) {
                found.items.extend(item_path(&item));
            }
            ILFree(Some(full));
        }
    }
}

type Done<T = ()> = windows::core::Result<T>;

fn unsupported<T>() -> Done<T> {
    Err(E_NOTIMPL.into())
}

#[allow(non_snake_case)]
impl IServiceProvider_Impl for FolderWindow_Impl {
    fn QueryService(&self, service: *const GUID, iid: *const GUID, object: *mut *mut c_void) -> Done {
        self.found.borrow_mut().asked = true;
        unsafe {
            let me: IUnknown = self.to_interface();
            let result = me.query(iid, object);
            self.found.borrow_mut().trace.push(format!("service {:?} iid {:?} -> {:#x}", *service, *iid, result.0));
            result.ok()
        }
    }
}

#[allow(non_snake_case)]
impl IOleWindow_Impl for FolderWindow_Impl {
    fn GetWindow(&self) -> Done<HWND> { Ok(self.hwnd) }
    fn ContextSensitiveHelp(&self, _: BOOL) -> Done { unsupported() }
}

#[allow(non_snake_case)]
impl IShellBrowser_Impl for FolderWindow_Impl {
    fn QueryActiveShellView(&self) -> Done<IShellView> {
        self.found.borrow_mut().trace.push("active view".into());
        self.found.borrow_mut().asked = true;
        Ok(self.to_interface())
    }
    fn InsertMenusSB(&self, _: HMENU, _: *mut OLEMENUGROUPWIDTHS) -> Done { unsupported() }
    fn SetMenuSB(&self, _: HMENU, _: isize, _: HWND) -> Done { unsupported() }
    fn RemoveMenusSB(&self, _: HMENU) -> Done { unsupported() }
    fn SetStatusTextSB(&self, _: &PCWSTR) -> Done { unsupported() }
    fn EnableModelessSB(&self, _: BOOL) -> Done { unsupported() }
    fn TranslateAcceleratorSB(&self, _: *const MSG, _: u16) -> Done { unsupported() }
    fn BrowseObject(&self, _: *const ITEMIDLIST, _: u32) -> Done { Ok(()) }
    fn GetViewStateStream(&self, _: u32) -> Done<IStream> { unsupported() }
    fn GetControlWindow(&self, _: u32) -> Done<HWND> { unsupported() }
    fn SendControlMsg(&self, _: u32, _: u32, _: WPARAM, _: LPARAM, _: *mut LRESULT) -> Done { unsupported() }
    fn OnViewWindowActive(&self, _: Ref<'_, IShellView>) -> Done { Ok(()) }
    fn SetToolbarItems(&self, _: *const TBBUTTON, _: u32, _: u32) -> Done { unsupported() }
}

#[allow(non_snake_case)]
impl IShellView_Impl for FolderWindow_Impl {
    fn SelectItem(&self, child: *const ITEMIDLIST, flags: u32) -> Done {
        self.note_selection(child, flags);
        Ok(())
    }
    fn TranslateAccelerator(&self, _: *const MSG) -> HRESULT { E_NOTIMPL }
    fn EnableModeless(&self, _: BOOL) -> Done { unsupported() }
    fn UIActivate(&self, _: u32) -> Done { Ok(()) }
    fn Refresh(&self) -> Done { Ok(()) }
    fn CreateViewWindow(&self, _: Ref<'_, IShellView>, _: *const FOLDERSETTINGS, _: Ref<'_, IShellBrowser>, _: *const RECT) -> Done<HWND> { unsupported() }
    fn DestroyViewWindow(&self) -> Done { unsupported() }
    fn GetCurrentInfo(&self) -> Done<FOLDERSETTINGS> { unsupported() }
    fn AddPropertySheetPages(&self, _: u32, _: windows::Win32::UI::Controls::LPFNSVADDPROPSHEETPAGE, _: LPARAM) -> Done { unsupported() }
    fn SaveViewState(&self) -> Done { unsupported() }
    fn GetItemObject(&self, _: &_SVGIO, _: *const GUID, _: *mut *mut c_void) -> Done { Err(E_NOINTERFACE.into()) }
}

#[allow(non_snake_case)]
impl IFolderView_Impl for FolderWindow_Impl {
    fn SelectAndPositionItems(
        &self, count: u32, children: *const *const ITEMIDLIST, _: *const POINT, flags: u32,
    ) -> Done {
        if !children.is_null() {
            for index in 0..count as usize {
                self.note_selection(unsafe { *children.add(index) }, flags);
            }
        }
        Ok(())
    }
    fn GetFolder(&self, iid: *const GUID, object: *mut *mut c_void) -> Done {
        self.found.borrow_mut().trace.push("get folder".into());
        unsafe {
            let item: IShellItem = SHCreateItemFromIDList(self.folder.as_ptr() as *const ITEMIDLIST)?;
            item.query(iid, object).ok()
        }
    }
    fn GetCurrentViewMode(&self) -> Done<u32> { Ok(1) }
    fn SetCurrentViewMode(&self, _: u32) -> Done { Ok(()) }
    fn Item(&self, _: i32) -> Done<*mut ITEMIDLIST> { unsupported() }
    fn ItemCount(&self, _: &_SVGIO) -> Done<i32> { Ok(0) }
    fn Items(&self, _: &_SVGIO, _: *const GUID, _: *mut *mut c_void) -> Done { unsupported() }
    fn GetSelectionMarkedItem(&self) -> Done<i32> { unsupported() }
    fn GetFocusedItem(&self) -> Done<i32> { unsupported() }
    fn GetItemPosition(&self, _: *const ITEMIDLIST) -> Done<POINT> { unsupported() }
    fn GetSpacing(&self, _: *mut POINT) -> Done { unsupported() }
    fn GetDefaultSpacing(&self) -> Done<POINT> { unsupported() }
    fn GetAutoArrange(&self) -> Done { unsupported() }
    fn SelectItem(&self, _: i32, _: u32) -> Done { Ok(()) }
}

#[allow(non_snake_case)]
impl IDispatch_Impl for FolderWindow_Impl {
    fn GetTypeInfoCount(&self) -> Done<u32> { Ok(0) }
    fn GetTypeInfo(&self, _: u32, _: u32) -> Done<ITypeInfo> { unsupported() }
    fn GetIDsOfNames(&self,  _: *const GUID, _: *const PCWSTR, _: u32, _: u32, _: *mut i32) -> Done { unsupported() }
    fn Invoke(&self, id: i32, _: *const GUID, _: u32, _: DISPATCH_FLAGS, _: *const DISPPARAMS, _: *mut VARIANT, _: *mut EXCEPINFO, _: *mut u32) -> Done {
        self.found.borrow_mut().trace.push(format!("invoke {id}"));
        unsupported()
    }
}

#[allow(non_snake_case)]
impl IWebBrowser_Impl for FolderWindow_Impl {
    fn GoBack(&self) -> Done { self.log("GoBack"); unsupported() }
    fn GoForward(&self) -> Done { self.log("GoForward"); unsupported() }
    fn GoHome(&self) -> Done { self.log("GoHome"); unsupported() }
    fn GoSearch(&self) -> Done { self.log("GoSearch"); unsupported() }
    fn Navigate(&self, _: &BSTR, _: *const VARIANT, _: *const VARIANT, _: *const VARIANT, _: *const VARIANT) -> Done { self.log("Navigate"); unsupported() }
    fn Refresh(&self) -> Done { self.log("Refresh"); unsupported() }
    fn Refresh2(&self, _: *const VARIANT) -> Done { self.log("Refresh2"); unsupported() }
    fn Stop(&self) -> Done { self.log("Stop"); unsupported() }
    fn Application(&self) -> Done<IDispatch> { self.log("Application"); { let me: IWebBrowserApp = self.to_interface(); me.cast() } }
    fn Parent(&self) -> Done<IDispatch> { self.log("Parent"); unsupported() }
    fn Container(&self) -> Done<IDispatch> { self.log("Container"); unsupported() }
    fn Document(&self) -> Done<IDispatch> { self.log("Document"); { let me: IWebBrowserApp = self.to_interface(); me.cast() } }
    fn TopLevelContainer(&self) -> Done<VARIANT_BOOL> { self.log("TopLevelContainer"); unsupported() }
    fn Type(&self) -> Done<BSTR> { self.log("Type"); unsupported() }
    fn Left(&self) -> Done<i32> { self.log("Left"); unsupported() }
    fn SetLeft(&self, _: i32) -> Done { self.log("SetLeft"); unsupported() }
    fn Top(&self) -> Done<i32> { self.log("Top"); unsupported() }
    fn SetTop(&self, _: i32) -> Done { self.log("SetTop"); unsupported() }
    fn Width(&self) -> Done<i32> { self.log("Width"); unsupported() }
    fn SetWidth(&self, _: i32) -> Done { self.log("SetWidth"); unsupported() }
    fn Height(&self) -> Done<i32> { self.log("Height"); unsupported() }
    fn SetHeight(&self, _: i32) -> Done { self.log("SetHeight"); unsupported() }
    fn LocationName(&self) -> Done<BSTR> { self.log("LocationName"); unsupported() }
    fn LocationURL(&self) -> Done<BSTR> { self.log("LocationURL"); unsupported() }
    fn Busy(&self) -> Done<VARIANT_BOOL> { self.log("Busy"); Ok(VARIANT_BOOL(0)) }
}

#[allow(non_snake_case)]
impl IWebBrowserApp_Impl for FolderWindow_Impl {
    fn Quit(&self) -> Done { self.log("Quit"); unsupported() }
    fn ClientToWindow(&self, _: *mut i32, _: *mut i32) -> Done { self.log("ClientToWindow"); unsupported() }
    fn PutProperty(&self, _: &BSTR, _: &VARIANT) -> Done { self.log("PutProperty"); unsupported() }
    fn GetProperty(&self, _: &BSTR) -> Done<VARIANT> { self.log("GetProperty"); unsupported() }
    fn Name(&self) -> Done<BSTR> { self.log("Name"); unsupported() }
    fn HWND(&self) -> Done<SHANDLE_PTR> { self.log("HWND"); Ok(SHANDLE_PTR(self.app.0 as isize)) }
    fn FullName(&self) -> Done<BSTR> { self.log("FullName"); unsupported() }
    fn Path(&self) -> Done<BSTR> { self.log("Path"); unsupported() }
    fn Visible(&self) -> Done<VARIANT_BOOL> { self.log("Visible"); Ok(VARIANT_BOOL(-1)) }
    fn SetVisible(&self, _: VARIANT_BOOL) -> Done { self.log("SetVisible"); unsupported() }
    fn StatusBar(&self) -> Done<VARIANT_BOOL> { self.log("StatusBar"); unsupported() }
    fn SetStatusBar(&self, _: VARIANT_BOOL) -> Done { self.log("SetStatusBar"); unsupported() }
    fn StatusText(&self) -> Done<BSTR> { self.log("StatusText"); unsupported() }
    fn SetStatusText(&self, _: &BSTR) -> Done { self.log("SetStatusText"); unsupported() }
    fn ToolBar(&self) -> Done<i32> { self.log("ToolBar"); unsupported() }
    fn SetToolBar(&self, _: i32) -> Done { self.log("SetToolBar"); unsupported() }
    fn MenuBar(&self) -> Done<VARIANT_BOOL> { self.log("MenuBar"); unsupported() }
    fn SetMenuBar(&self, _: VARIANT_BOOL) -> Done { self.log("SetMenuBar"); unsupported() }
    fn FullScreen(&self) -> Done<VARIANT_BOOL> { self.log("FullScreen"); unsupported() }
    fn SetFullScreen(&self, _: VARIANT_BOOL) -> Done { self.log("SetFullScreen"); unsupported() }
}

/// An item ID list in the form `IShellWindows` expects: a byte array inside a VARIANT.
struct PidlVariant(VARIANT);

impl PidlVariant {
    fn new(bytes: &[u8]) -> Self {
        unsafe {
            let array = SafeArrayCreateVector(VT_UI1, 0, bytes.len() as u32);
            let mut data = std::ptr::null_mut();
            let mut variant = VARIANT::default();
            if !array.is_null() && SafeArrayAccessData(array, &mut data).is_ok() {
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), data as *mut u8, bytes.len());
                let _ = SafeArrayUnaccessData(array);
                let inner = &mut *variant.Anonymous.Anonymous;
                inner.vt = VARENUM(VT_ARRAY.0 | VT_UI1.0);
                inner.Anonymous.parray = array;
            }
            Self(variant)
        }
    }
}

/// Stands in for a File Explorer window showing `path`. Answers `{"asked": bool, "items": [...]}`:
/// whether a program looked for the window, and which items it wanted selected.
pub fn wait_for_selection(args: &Value, ctx: &Context) -> Outcome {
    let pidl = Pidl::parse(text(args, "path")?)?;
    let folder = unsafe {
        let size = ILGetSize(Some(pidl.as_const())) as usize;
        std::slice::from_raw_parts(pidl.as_const() as *const u8, size).to_vec()
    };
    let limit = Duration::from_millis(args["timeoutMs"].as_u64().unwrap_or(3000));
    let found = Rc::new(RefCell::new(Found::default()));
    let class = windows::Win32::UI::Shell::ShellWindowTypeConstants(args["class"].as_i64().unwrap_or(0) as i32);
    let window = HiddenWindow::new(true)?;
    let app = if owner(args).is_invalid() { window.0 } else { owner(args) };
    let location = PidlVariant::new(&folder);
    let inner: IDispatch = {
        let app: IWebBrowserApp = FolderWindow { folder, hwnd: window.0, app, found: found.clone() }.into();
        app.cast()?
    };
    let object = spy(inner);
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_WNDPROC};
        SetWindowLongPtrW(window.0, GWLP_WNDPROC, log_message as usize as isize);
    }

    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
        let nowhere = VARIANT::default();
        let thread = GetCurrentThreadId() as i32;
        let pending = if args["pending"].as_bool().unwrap_or(true) {
            windows.RegisterPending(thread, &location.0, &nowhere, class)
        } else {
            Err(E_NOTIMPL.into())
        };
        let handle = if args["ownWindow"].as_bool().unwrap_or(true) { window.0 } else { app };
        let cookie = windows.Register(&object, handle.0 as isize as i32, class)?;
        let navigated = windows.OnNavigate(cookie, &location.0);
        found.borrow_mut().trace.push(format!("registered {pending:?} {cookie} navigate {navigated:?}"));
        pump_until(limit, || {
            let found = found.borrow();
            // The items arrive one call at a time, so wait for a short silence after the last one.
            ctx.is_cancelled() || found.last.is_some_and(|last| last.elapsed().as_millis() > 250)
        });
        let _ = windows.Revoke(cookie);
        if let Ok(pending) = pending {
            if pending != cookie {
                let _ = windows.Revoke(pending);
            }
        }
    }
    let found = found.borrow();
    let spied = SPIED.lock().unwrap().clone();
    Ok(json!({ "items": found.items, "trace": found.trace, "spied": spied }))
}

static SPIED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

unsafe extern "system" fn log_message(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    SPIED.lock().unwrap().push(format!("msg {msg:#x} {:#x} {:#x}", w.0, l.0));
    windows::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, w, l)
}

#[repr(C)]
struct Spy {
    vtable: *const [usize; 7],
    count: std::sync::atomic::AtomicU32,
    inner: IDispatch,
}
unsafe extern "system" fn spy_query(this: *mut Spy, iid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    let result = if *iid == IUnknown::IID || *iid == IDispatch::IID {
        (*this).count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        *out = this as *mut c_void;
        HRESULT(0)
    } else {
        (*this).inner.query(iid, out)
    };
    SPIED.lock().unwrap().push(format!("qi {:?} {:#x}", *iid, result.0));
    result
}
unsafe extern "system" fn spy_add(this: *mut Spy) -> u32 {
    (*this).count.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}
unsafe extern "system" fn spy_release(this: *mut Spy) -> u32 {
    (*this).count.fetch_sub(1, std::sync::atomic::Ordering::Relaxed) - 1
}
unsafe extern "system" fn spy_type_count(_: *mut Spy, count: *mut u32) -> HRESULT {
    *count = 0;
    HRESULT(0)
}
unsafe extern "system" fn spy_type(_: *mut Spy, _: u32, _: u32, _: *mut *mut c_void) -> HRESULT { E_NOTIMPL }
unsafe extern "system" fn spy_names(_: *mut Spy, _: *const GUID, names: *const PCWSTR, _: u32, _: u32, _: *mut i32) -> HRESULT {
    SPIED.lock().unwrap().push(format!("name {:?}", (*names).to_string()));
    E_NOTIMPL
}
unsafe extern "system" fn spy_invoke(_: *mut Spy, id: i32, _: *const GUID, _: u32, _: u16, _: *const DISPPARAMS, _: *mut VARIANT, _: *mut EXCEPINFO, _: *mut u32) -> HRESULT {
    SPIED.lock().unwrap().push(format!("invoke {id}"));
    E_NOTIMPL
}
/// Leaks on purpose: this is an experiment in a process of its own.
fn spy(inner: IDispatch) -> IDispatch {
    let vtable = Box::leak(Box::new([
        spy_query as usize, spy_add as usize, spy_release as usize, spy_type_count as usize,
        spy_type as usize, spy_names as usize, spy_invoke as usize,
    ]));
    let object = Box::leak(Box::new(Spy { vtable, count: 1.into(), inner }));
    unsafe { IDispatch::from_raw(object as *mut Spy as *mut c_void) }
}

pub fn probe(args: &Value) -> Outcome {
    let pidl = Pidl::parse(text(args, "path")?)?;
    let bytes = unsafe {
        let size = ILGetSize(Some(pidl.as_const())) as usize;
        std::slice::from_raw_parts(pidl.as_const() as *const u8, size).to_vec()
    };
    let location = PidlVariant::new(&bytes);
    let nowhere = VARIANT::default();
    let mut rows = Vec::new();
    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
        rows.push(format!("count {:?}", windows.Count()));
        for class in [0, 1, 2, 4, 8] {
            for options in [1, 2, 3] {
                let mut hwnd = 0;
                let result = windows.FindWindowSW(
                    &location.0, &nowhere, windows::Win32::UI::Shell::ShellWindowTypeConstants(class), &mut hwnd,
                    windows::Win32::UI::Shell::ShellWindowFindWindowOptions(options),
                );
                rows.push(format!("class {class} options {options}: hwnd {hwnd} {:?}", result.map(|_| "object")));
            }
        }
    }
    Ok(json!(rows))
}
