//! File attributes, copying with progress, and who is using a file.
use crate::protocol::Context;
use crate::util::{from_wide, long_path, take_string, text, texts, wide, Failure, Outcome};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::time::{Duration, Instant};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_MORE_DATA, ERROR_NO_MORE_FILES, ERROR_REQUEST_ABORTED,
    ERROR_SUCCESS, FILETIME, HANDLE, HLOCAL,
};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::Storage::FileSystem::{
    CopyFileExW, FindClose, FindExInfoBasic, FindExSearchNameMatch, FindFirstFileExW,
    FindNextFileW, GetFileAttributesExW, GetFileAttributesW, GetFileExInfoStandard,
    SetFileAttributesW, COPY_FILE_FAIL_IF_EXISTS, FILE_FLAGS_AND_ATTRIBUTES,
    FIND_FIRST_EX_LARGE_FETCH, INVALID_FILE_ATTRIBUTES, LPPROGRESS_ROUTINE_CALLBACK_REASON,
    WIN32_FILE_ATTRIBUTE_DATA, WIN32_FIND_DATAW, FILE_ATTRIBUTE_REPARSE_POINT,
    COPYPROGRESSROUTINE_PROGRESS, PROGRESS_CANCEL, PROGRESS_CONTINUE,
};
use windows::Win32::System::RestartManager::{
    RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY,
    RM_PROCESS_INFO,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::Shell::PropertiesSystem::{
    IPropertyStore, PSFormatForDisplayAlloc, PSGetPropertyKeyFromName,
    SHGetPropertyStoreFromParsingName, GPS_BESTEFFORT, PDFF_DEFAULT,
};
use windows::Win32::Foundation::PROPERTYKEY;

fn unix_ms(time: FILETIME) -> i64 {
    let ticks = ((time.dwHighDateTime as i64) << 32) | time.dwLowDateTime as i64;
    (ticks - 116_444_736_000_000_000) / 10_000
}

fn join64(high: u32, low: u32) -> u64 {
    ((high as u64) << 32) | low as u64
}

/// One row per entry: name, attributes, size, modified, created, reparse tag. All of it comes from
/// the directory itself, so even very large folders need no call per file.
pub fn list(args: &Value) -> Outcome {
    let dir = text(args, "path")?;
    let mut pattern = long_path(dir).to_string_lossy();
    if !pattern.ends_with('\\') {
        pattern.push('\\');
    }
    pattern.push('*');
    let mut rows = Vec::new();
    unsafe {
        let mut data = WIN32_FIND_DATAW::default();
        let handle = FindFirstFileExW(
            &wide(&pattern),
            FindExInfoBasic,
            &mut data as *mut _ as *mut c_void,
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )?;
        let result = loop {
            let name = from_wide(&data.cFileName);
            if name != "." && name != ".." {
                let is_link = data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
                rows.push(json!([
                    name,
                    data.dwFileAttributes,
                    join64(data.nFileSizeHigh, data.nFileSizeLow),
                    unix_ms(data.ftLastWriteTime),
                    unix_ms(data.ftCreationTime),
                    if is_link { data.dwReserved0 } else { 0 },
                ]));
            }
            if let Err(err) = FindNextFileW(handle, &mut data) {
                break if err.code() == ERROR_NO_MORE_FILES.to_hresult() { Ok(()) } else { Err(err) };
            }
        };
        let _ = FindClose(handle);
        result?;
    }
    Ok(json!(rows))
}

/// Attributes of each path, or null where it can't be read.
pub fn attributes(args: &Value) -> Outcome {
    let found: Vec<Value> = texts(args, "paths")?
        .iter()
        .map(|path| unsafe {
            let mut data = WIN32_FILE_ATTRIBUTE_DATA::default();
            let target = &mut data as *mut _ as *mut c_void;
            match GetFileAttributesExW(&long_path(path), GetFileExInfoStandard, target) {
                Ok(()) => json!(data.dwFileAttributes),
                Err(_) => Value::Null,
            }
        })
        .collect();
    Ok(json!(found))
}

/// Attributes that may be changed: read-only, hidden, pinned and unpinned (the OneDrive commands).
const CHANGEABLE: u32 = 0x1 | 0x2 | 0x0008_0000 | 0x0010_0000;
/// Attributes that `SetFileAttributesW` accepts. The rest only describe the file.
const SETTABLE: u32 = 0x1 | 0x2 | 0x4 | 0x20 | 0x80 | 0x100 | 0x1000 | 0x2000 | 0x0008_0000 | 0x0010_0000;

pub fn set_attributes(args: &Value) -> Outcome {
    let add = args["add"].as_u64().unwrap_or(0) as u32 & CHANGEABLE;
    let remove = args["remove"].as_u64().unwrap_or(0) as u32 & CHANGEABLE;
    for path in texts(args, "paths")? {
        let path = long_path(&path);
        unsafe {
            let current = GetFileAttributesW(&path);
            if current == INVALID_FILE_ATTRIBUTES {
                return Err(Failure::last());
            }
            let next = (current & !remove | add) & SETTABLE & !0x80;
            let next = if next == 0 { 0x80 } else { next };
            SetFileAttributesW(&path, FILE_FLAGS_AND_ATTRIBUTES(next))?;
        }
    }
    Ok(json!(true))
}

struct CopyState<'a> {
    ctx: &'a Context,
    last: Instant,
}

unsafe extern "system" fn on_copy_progress(
    _total: i64,
    transferred: i64,
    _stream_size: i64,
    _stream_transferred: i64,
    _stream: u32,
    _reason: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _source: HANDLE,
    _destination: HANDLE,
    data: *const c_void,
) -> COPYPROGRESSROUTINE_PROGRESS {
    let state = &mut *(data as *mut CopyState);
    while state.ctx.is_paused() && !state.ctx.is_cancelled() {
        std::thread::sleep(Duration::from_millis(50));
    }
    if state.ctx.is_cancelled() {
        return PROGRESS_CANCEL;
    }
    if state.last.elapsed() >= Duration::from_millis(100) {
        state.last = Instant::now();
        state.ctx.emit(json!({ "bytes": transferred }));
    }
    PROGRESS_CONTINUE
}

/// Copies one file with everything attached to it (streams, attributes, dates) and reports progress.
/// Windows removes the partial file when the copy is cancelled or fails.
pub fn copy_file(args: &Value, ctx: &Context) -> Outcome {
    let (from, to) = (long_path(text(args, "from")?), long_path(text(args, "to")?));
    let mut state = CopyState { ctx, last: Instant::now() };
    let result = unsafe {
        CopyFileExW(
            &from,
            &to,
            Some(on_copy_progress),
            Some(&mut state as *mut _ as *const c_void),
            None,
            COPY_FILE_FAIL_IF_EXISTS,
        )
    };
    match result {
        Ok(()) => Ok(json!(true)),
        Err(err) if err.code() == ERROR_REQUEST_ABORTED.to_hresult() => {
            Err(Failure { message: "Cancelled.".into(), code: Some(ERROR_REQUEST_ABORTED.0 as i64) })
        }
        Err(err) => Err(err.into()),
    }
}

/// The programs that have any of these files open.
pub fn lockers(args: &Value) -> Outcome {
    let paths: Vec<_> = texts(args, "paths")?.iter().map(|path| wide(path)).collect();
    let names: Vec<PCWSTR> = paths.iter().map(|path| PCWSTR(path.as_ptr())).collect();
    unsafe {
        let mut session = 0u32;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        let status = RmStartSession(&mut session, None, PWSTR(key.as_mut_ptr()));
        if status != ERROR_SUCCESS {
            return Err(Failure::win32(status.0));
        }
        let found = (|| {
            let status = RmRegisterResources(session, Some(&names), None, None);
            if status != ERROR_SUCCESS {
                return Err(Failure::win32(status.0));
            }
            let mut list: Vec<RM_PROCESS_INFO> = Vec::new();
            for _ in 0..5 {
                let (mut needed, mut count, mut reasons) = (0u32, list.len() as u32, 0u32);
                let buffer = (!list.is_empty()).then_some(list.as_mut_ptr());
                let status = RmGetList(session, &mut needed, &mut count, buffer, &mut reasons);
                if status == ERROR_MORE_DATA {
                    list = vec![RM_PROCESS_INFO::default(); needed as usize + 2];
                    continue;
                }
                if status != ERROR_SUCCESS {
                    return Err(Failure::win32(status.0));
                }
                list.truncate(count as usize);
                break;
            }
            Ok(list
                .iter()
                .map(|info| {
                    json!({ "pid": info.Process.dwProcessId, "name": from_wide(&info.strAppName) })
                })
                .collect::<Vec<_>>())
        })();
        let _ = RmEndSession(session);
        Ok(json!(found?))
    }
}

/// Display text of Windows properties such as `System.Image.Dimensions`, one object per path.
pub fn details(args: &Value) -> Outcome {
    let names = texts(args, "names")?;
    let keys: Vec<Option<PROPERTYKEY>> = names
        .iter()
        .map(|name| unsafe {
            let mut key = PROPERTYKEY::default();
            PSGetPropertyKeyFromName(&wide(name), &mut key).ok().map(|_| key)
        })
        .collect();
    let rows: Vec<Value> = texts(args, "paths")?
        .iter()
        .map(|path| unsafe {
            let store: windows::core::Result<IPropertyStore> =
                SHGetPropertyStoreFromParsingName(&wide(path), None, GPS_BESTEFFORT);
            let Ok(store) = store else { return Value::Null };
            let mut row = serde_json::Map::new();
            for (name, key) in names.iter().zip(&keys) {
                let Some(key) = key else { continue };
                let Ok(value) = store.GetValue(key) else { continue };
                if value.is_empty() {
                    continue;
                }
                if let Ok(display) = PSFormatForDisplayAlloc(key, &value, PDFF_DEFAULT) {
                    row.insert(name.clone(), json!(take_string(display)));
                }
            }
            Value::Object(row)
        })
        .collect();
    Ok(json!(rows))
}

/// Names the current user's folder inside `$Recycle.Bin`.
pub fn user_sid() -> Outcome {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let mut buffer = [0u64; 32];
        let mut length = 0u32;
        let read = GetTokenInformation(
            token,
            TokenUser,
            Some(buffer.as_mut_ptr() as *mut c_void),
            size_of_val(&buffer) as u32,
            &mut length,
        );
        let _ = CloseHandle(token);
        read?;
        let user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let mut sid = PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut sid)?;
        let text = sid.to_string().unwrap_or_default();
        LocalFree(Some(HLOCAL(sid.0 as *mut c_void)));
        Ok(json!(text))
    }
}
