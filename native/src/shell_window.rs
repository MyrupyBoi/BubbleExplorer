//! Answers "Show in folder" from other programs.
//!
//! `SHOpenFolderAndSelectItems` opens the folder with the default file manager, then waits up to 20
//! seconds for a File Explorer window to appear for it, so that it can select the item there. This
//! registers such a window for a moment: the caller returns at once, and we learn what to select.
use crate::protocol::Context;
use crate::util::{item_path, long_name, owner, pump_until, text, HiddenWindow, Outcome, Pidl};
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
use windows::Win32::System::Variant::{VARENUM, VARIANT, VT_ARRAY, VT_UI1};
use windows::Win32::UI::Controls::TBBUTTON;
use windows::Win32::UI::Shell::{
    Common::ITEMIDLIST, IFolderView, IFolderView_Impl, ILCombine, ILFree, ILGetSize, IShellBrowser,
    IShellBrowser_Impl, IWebBrowser_Impl, IWebBrowserApp, IWebBrowserApp_Impl, IShellItem, IShellView, IShellView_Impl, IShellWindows, SHCreateItemFromIDList,
    ShellWindows, FOLDERSETTINGS, _SVGIO, SWC_BROWSER, SVSI_SELECT,
};
use windows::Win32::UI::WindowsAndMessaging::{HMENU, MSG};

#[derive(Default)]
struct Found {
    items: Vec<String>,
    last: Option<Instant>,
}

#[implement(IWebBrowserApp, IServiceProvider, IShellBrowser, IShellView, IFolderView)]
struct FolderWindow {
    folder: Vec<u8>,
    app: HWND,
    found: Rc<RefCell<Found>>,
}

impl FolderWindow_Impl {
    fn as_dispatch(&self) -> Done<IDispatch> {
        let browser: IWebBrowserApp = self.to_interface();
        browser.cast()
    }

    fn note_selection(&self, child: *const ITEMIDLIST, flags: u32) {
        let mut found = self.found.borrow_mut();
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
    fn QueryService(&self, _service: *const GUID, iid: *const GUID, object: *mut *mut c_void) -> Done {
        unsafe {
            let me: IUnknown = self.to_interface();
            me.query(iid, object).ok()
        }
    }
}

#[allow(non_snake_case)]
impl IOleWindow_Impl for FolderWindow_Impl {
    fn GetWindow(&self) -> Done<HWND> { Ok(self.app) }
    fn ContextSensitiveHelp(&self, _: BOOL) -> Done { unsupported() }
}

#[allow(non_snake_case)]
impl IShellBrowser_Impl for FolderWindow_Impl {
    fn QueryActiveShellView(&self) -> Done<IShellView> {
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
    fn GetIDsOfNames(&self, _: *const GUID, _: *const PCWSTR, _: u32, _: u32, _: *mut i32) -> Done { unsupported() }
    fn Invoke(&self, _: i32, _: *const GUID, _: u32, _: DISPATCH_FLAGS, _: *const DISPPARAMS, _: *mut VARIANT, _: *mut EXCEPINFO, _: *mut u32) -> Done { unsupported() }
}

#[allow(non_snake_case)]
impl IWebBrowser_Impl for FolderWindow_Impl {
    fn GoBack(&self) -> Done { unsupported() }
    fn GoForward(&self) -> Done { unsupported() }
    fn GoHome(&self) -> Done { unsupported() }
    fn GoSearch(&self) -> Done { unsupported() }
    fn Navigate(&self, _: &BSTR, _: *const VARIANT, _: *const VARIANT, _: *const VARIANT, _: *const VARIANT) -> Done { unsupported() }
    fn Refresh(&self) -> Done { unsupported() }
    fn Refresh2(&self, _: *const VARIANT) -> Done { unsupported() }
    fn Stop(&self) -> Done { unsupported() }
    fn Application(&self) -> Done<IDispatch> { self.as_dispatch() }
    fn Parent(&self) -> Done<IDispatch> { unsupported() }
    fn Container(&self) -> Done<IDispatch> { unsupported() }
    fn Document(&self) -> Done<IDispatch> { self.as_dispatch() }
    fn TopLevelContainer(&self) -> Done<VARIANT_BOOL> { unsupported() }
    fn Type(&self) -> Done<BSTR> { unsupported() }
    fn Left(&self) -> Done<i32> { unsupported() }
    fn SetLeft(&self, _: i32) -> Done { unsupported() }
    fn Top(&self) -> Done<i32> { unsupported() }
    fn SetTop(&self, _: i32) -> Done { unsupported() }
    fn Width(&self) -> Done<i32> { unsupported() }
    fn SetWidth(&self, _: i32) -> Done { unsupported() }
    fn Height(&self) -> Done<i32> { unsupported() }
    fn SetHeight(&self, _: i32) -> Done { unsupported() }
    fn LocationName(&self) -> Done<BSTR> { unsupported() }
    fn LocationURL(&self) -> Done<BSTR> { unsupported() }
    fn Busy(&self) -> Done<VARIANT_BOOL> { Ok(VARIANT_BOOL(0)) }
}

#[allow(non_snake_case)]
impl IWebBrowserApp_Impl for FolderWindow_Impl {
    fn Quit(&self) -> Done { unsupported() }
    fn ClientToWindow(&self, _: *mut i32, _: *mut i32) -> Done { unsupported() }
    fn PutProperty(&self, _: &BSTR, _: &VARIANT) -> Done { unsupported() }
    fn GetProperty(&self, _: &BSTR) -> Done<VARIANT> { unsupported() }
    fn Name(&self) -> Done<BSTR> { unsupported() }
    fn HWND(&self) -> Done<SHANDLE_PTR> { Ok(SHANDLE_PTR(self.app.0 as isize)) }
    fn FullName(&self) -> Done<BSTR> { unsupported() }
    fn Path(&self) -> Done<BSTR> { unsupported() }
    fn Visible(&self) -> Done<VARIANT_BOOL> { Ok(VARIANT_BOOL(-1)) }
    fn SetVisible(&self, _: VARIANT_BOOL) -> Done { unsupported() }
    fn StatusBar(&self) -> Done<VARIANT_BOOL> { unsupported() }
    fn SetStatusBar(&self, _: VARIANT_BOOL) -> Done { unsupported() }
    fn StatusText(&self) -> Done<BSTR> { unsupported() }
    fn SetStatusText(&self, _: &BSTR) -> Done { unsupported() }
    fn ToolBar(&self) -> Done<i32> { unsupported() }
    fn SetToolBar(&self, _: i32) -> Done { unsupported() }
    fn MenuBar(&self) -> Done<VARIANT_BOOL> { unsupported() }
    fn SetMenuBar(&self, _: VARIANT_BOOL) -> Done { unsupported() }
    fn FullScreen(&self) -> Done<VARIANT_BOOL> { unsupported() }
    fn SetFullScreen(&self, _: VARIANT_BOOL) -> Done { unsupported() }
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

/// Stands in for a File Explorer window showing `path`. Answers `{"items": [...]}`: what the program
/// that opened the folder wanted selected, or nothing if no program looked for the window.
pub fn wait_for_selection(args: &Value, ctx: &Context) -> Outcome {
    let pidl = Pidl::parse(&long_name(text(args, "path")?))?;
    let folder = unsafe {
        let size = ILGetSize(Some(pidl.as_const())) as usize;
        std::slice::from_raw_parts(pidl.as_const() as *const u8, size).to_vec()
    };
    let limit = Duration::from_millis(args["timeoutMs"].as_u64().unwrap_or(3000));
    let found = Rc::new(RefCell::new(Found::default()));
    let window = HiddenWindow::new(true)?;
    let app = if owner(args).is_invalid() { window.0 } else { owner(args) };
    let location = PidlVariant::new(&folder);
    let browser: IWebBrowserApp = FolderWindow { folder, app, found: found.clone() }.into();
    let object: IDispatch = browser.cast()?;

    unsafe {
        let windows: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
        if args["pending"] == true {
            let thread = windows::Win32::System::Threading::GetCurrentThreadId() as i32;
            let pending = windows.RegisterPending(thread, &location.0, &VARIANT::default(), SWC_BROWSER);
            eprintln!("pending {pending:?}");
        }
        // The caller only looks for windows of this class.
        let cookie = windows.Register(&object, window.0 .0 as isize as i32, SWC_BROWSER)?;
        let _ = windows.OnNavigate(cookie, &location.0);
        let second = HiddenWindow::new(true)?;
        let mut again = None;
        let begun = Instant::now();
        pump_until(limit, || {
            if args["again"] == true && again.is_none() && begun.elapsed().as_millis() > 300 {
                again = Some(windows.Register(&object, second.0 .0 as isize as i32, SWC_BROWSER));
                eprintln!("again {again:?}");
            }
            let found = found.borrow();
            // The items arrive one call at a time, so wait for a short silence after the last one.
            ctx.is_cancelled() || found.last.is_some_and(|last| last.elapsed().as_millis() > 250)
        });
        let _ = windows.Revoke(cookie);
    }
    let found = found.borrow();
    Ok(json!({ "items": found.items }))
}
