//! Drives, removable media and network locations.
use crate::shell_menu::invoke_on_item;
use crate::util::{
    from_wide, item_name, owner, shell_item, text, wide, Failure, Outcome,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, ERROR_MORE_DATA, NO_ERROR};
use windows::Win32::NetworkManagement::NetManagement::{NetApiBufferFree, MAX_PREFERRED_LENGTH};
use windows::Win32::NetworkManagement::WNet::{
    WNetAddConnection3W, WNetCancelConnection2W, WNetConnectionDialog1W, WNetGetConnectionW,
    CONNECTDLGSTRUCTW, CONNECT_INTERACTIVE, CONNECT_UPDATE_PROFILE, NETRESOURCEW, RESOURCETYPE_DISK,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    NetShareEnum, SetVolumeLabelW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING, SHARE_INFO_1, STYPE_DISKTREE, STYPE_MASK, STYPE_SPECIAL,
};
use windows::Win32::System::Ioctl::{
    PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY,
    STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, IEnumShellItems, SHFormatDrive, SHFMT_ID_DEFAULT, SHFMT_OPT, SIGDN_DESKTOPABSOLUTEPARSING,
    SIGDN_NORMALDISPLAY,
};

const DRIVE_TYPES: [&str; 7] =
    ["unknown", "unknown", "removable", "fixed", "network", "optical", "ram"];
/// USB, and disk image files that are mounted as a drive.
const UNPLUGGABLE_BUS_TYPES: [i32; 2] = [7, 15];

fn can_be_unplugged(letter: char) -> bool {
    unsafe {
        let Ok(device) = CreateFileW(
            &wide(&format!(r"\\.\{letter}:")),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        ) else {
            return false;
        };
        let query = STORAGE_PROPERTY_QUERY {
            PropertyId: StorageDeviceProperty,
            QueryType: PropertyStandardQuery,
            ..Default::default()
        };
        // u64 keeps the buffer aligned for the descriptor.
        let mut buffer = [0u64; 128];
        let result = DeviceIoControl(
            device,
            IOCTL_STORAGE_QUERY_PROPERTY,
            Some(&query as *const _ as *const c_void),
            size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            Some(buffer.as_mut_ptr() as *mut c_void),
            size_of_val(&buffer) as u32,
            None,
            None,
        );
        let _ = CloseHandle(device);
        let bus = (*(buffer.as_ptr() as *const STORAGE_DEVICE_DESCRIPTOR)).BusType.0;
        result.is_ok() && UNPLUGGABLE_BUS_TYPES.contains(&bus)
    }
}

fn remote_path(letter: char) -> Option<String> {
    let mut buffer = vec![0u16; 1024];
    let mut length = buffer.len() as u32;
    let result = unsafe {
        WNetGetConnectionW(&wide(&format!("{letter}:")), Some(PWSTR(buffer.as_mut_ptr())), &mut length)
    };
    (result == NO_ERROR).then(|| from_wide(&buffer))
}

fn describe(letter: char, kind: u32) -> Value {
    let root = format!(r"{letter}:\");
    let root_w = wide(&root);
    let mut label = [0u16; 261];
    let mut system = [0u16; 261];
    let (mut free, mut total) = (0u64, 0u64);
    let ready = unsafe {
        GetVolumeInformationW(&root_w, Some(&mut label), None, None, None, Some(&mut system)).is_ok()
            && GetDiskFreeSpaceExW(&root_w, Some(&mut free), Some(&mut total), None).is_ok()
    };
    json!({
        "root": root,
        "type": DRIVE_TYPES[kind.min(6) as usize],
        "ready": ready,
        "label": from_wide(&label),
        "fileSystem": from_wide(&system),
        "total": total,
        "free": free,
        "external": kind == 2 || (kind == 3 && can_be_unplugged(letter)),
        "remotePath": if kind == 4 { remote_path(letter) } else { None },
    })
}

/// Every drive letter. A disconnected network drive can take half a minute to answer, so each drive
/// gets its own thread and slow ones are reported as not ready.
pub fn drives() -> Value {
    let mask = unsafe { GetLogicalDrives() };
    let (sender, receiver) = mpsc::channel();
    let mut result = BTreeMap::new();
    for index in 0..26u8 {
        if mask & (1 << index) == 0 {
            continue;
        }
        let letter = (b'A' + index) as char;
        let root = format!(r"{letter}:\");
        let kind = unsafe { GetDriveTypeW(&wide(&root)) };
        result.insert(
            letter,
            json!({ "root": root, "type": DRIVE_TYPES[kind.min(6) as usize], "ready": false }),
        );
        let sender = sender.clone();
        std::thread::spawn(move || {
            let _ = sender.send((letter, describe(letter, kind)));
        });
    }
    drop(sender);
    let end = Instant::now() + Duration::from_millis(1500);
    while let Ok((letter, info)) =
        receiver.recv_timeout(end.saturating_duration_since(Instant::now()))
    {
        result.insert(letter, info);
    }
    json!(result.into_values().collect::<Vec<_>>())
}

fn drive_root(args: &Value) -> Outcome<String> {
    let root = text(args, "root")?;
    let bytes = root.as_bytes();
    if bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..] == br":\" {
        Ok(root.to_string())
    } else {
        Err(Failure::new("That is not a drive."))
    }
}

pub fn eject(args: &Value) -> Outcome {
    let root = drive_root(args)?;
    invoke_on_item(&root, "eject", owner(args))?;
    // The command returns at once. The letter goes away when the device is safe to remove.
    let bit = 1u32 << (root.as_bytes()[0].to_ascii_uppercase() - b'A');
    let end = Instant::now() + Duration::from_secs(15);
    let root_w = wide(&root);
    let gone = crate::util::pump_until(end - Instant::now(), || unsafe {
        GetLogicalDrives() & bit == 0
            || GetVolumeInformationW(&root_w, None, None, None, None, None).is_err()
    });
    if gone {
        Ok(json!(true))
    } else {
        Err(Failure::new("Windows could not eject the drive. A program may still be using it."))
    }
}

pub fn format(args: &Value) -> Outcome {
    let root = drive_root(args)?;
    let index = (root.as_bytes()[0].to_ascii_uppercase() - b'A') as u32;
    unsafe { SHFormatDrive(owner(args), index, SHFMT_ID_DEFAULT, SHFMT_OPT(0)) };
    Ok(json!(true))
}

pub fn set_label(args: &Value) -> Outcome {
    let root = drive_root(args)?;
    unsafe { SetVolumeLabelW(&wide(&root), &wide(text(args, "label")?))? };
    Ok(json!(true))
}

/// Signs in to a server or share, with the Windows password prompt if it is needed.
pub fn connect_share(args: &Value) -> Outcome {
    let mut remote: Vec<u16> = text(args, "path")?.encode_utf16().chain([0]).collect();
    let resource = NETRESOURCEW {
        dwType: RESOURCETYPE_DISK,
        lpRemoteName: PWSTR(remote.as_mut_ptr()),
        ..Default::default()
    };
    let result = unsafe {
        WNetAddConnection3W(
            Some(owner(args)), &resource, PCWSTR::null(), PCWSTR::null(), CONNECT_INTERACTIVE,
        )
    };
    match result {
        NO_ERROR => Ok(json!(true)),
        ERROR_CANCELLED => Ok(json!(false)),
        error => Err(Failure::win32(error.0)),
    }
}

/// Shows the Windows "Map network drive" dialog.
pub fn map_drive(args: &Value) -> Outcome {
    let mut remote: Vec<u16> =
        args["path"].as_str().unwrap_or_default().encode_utf16().chain([0]).collect();
    let mut resource = NETRESOURCEW { dwType: RESOURCETYPE_DISK, ..Default::default() };
    if remote.len() > 1 {
        resource.lpRemoteName = PWSTR(remote.as_mut_ptr());
    }
    let mut dialog = CONNECTDLGSTRUCTW {
        cbStructure: size_of::<CONNECTDLGSTRUCTW>() as u32,
        hwndOwner: owner(args),
        lpConnRes: &mut resource,
        ..Default::default()
    };
    let result = unsafe { WNetConnectionDialog1W(&mut dialog) };
    match result.0 {
        0 => Ok(json!(true)),
        // The dialog returns -1 when it is closed.
        u32::MAX => Ok(json!(false)),
        code => Err(Failure::win32(code)),
    }
}

pub fn disconnect_drive(args: &Value) -> Outcome {
    let root = drive_root(args)?;
    let result = unsafe { WNetCancelConnection2W(&wide(&root[..2]), CONNECT_UPDATE_PROFILE, false) };
    if result == NO_ERROR {
        Ok(json!(true))
    } else {
        Err(Failure::win32(result.0))
    }
}

/// The shared folders of `\\server`.
pub fn shares(args: &Value) -> Outcome {
    let server = wide(text(args, "server")?);
    let mut names = Vec::new();
    let mut resume = 0u32;
    loop {
        let mut buffer = std::ptr::null_mut();
        let (mut read, mut total) = (0u32, 0u32);
        let status = unsafe {
            NetShareEnum(
                &server, 1, &mut buffer, MAX_PREFERRED_LENGTH, &mut read, &mut total, Some(&mut resume),
            )
        };
        if status != 0 && status != ERROR_MORE_DATA.0 {
            return Err(Failure::win32(status));
        }
        unsafe {
            if !buffer.is_null() {
                let list = std::slice::from_raw_parts(buffer as *const SHARE_INFO_1, read as usize);
                for share in list {
                    let special = share.shi1_type.0 & STYPE_SPECIAL.0 != 0;
                    if share.shi1_type.0 & STYPE_MASK.0 == STYPE_DISKTREE.0 && !special {
                        names.push(share.shi1_netname.to_string().unwrap_or_default());
                    }
                }
                NetApiBufferFree(Some(buffer as *const c_void));
            }
        }
        if status == 0 {
            return Ok(json!(names));
        }
    }
}

/// Computers that Windows has discovered on the network.
pub fn computers() -> Outcome {
    let network = shell_item("shell:NetworkPlacesFolder")?;
    let items: IEnumShellItems = unsafe { network.BindToHandler(None, &BHID_EnumItems)? };
    let mut found = Vec::new();
    loop {
        let mut next = [None];
        unsafe { items.Next(&mut next, None)? };
        let [Some(item)] = next else { break };
        // Media devices and routers are listed too, but have no file path.
        let path = item_name(&item, SIGDN_DESKTOPABSOLUTEPARSING).unwrap_or_default();
        if path.starts_with(r"\\") {
            found.push(json!({
                "name": item_name(&item, SIGDN_NORMALDISPLAY).unwrap_or_else(|| path.clone()),
                "path": path,
            }));
        }
    }
    Ok(json!(found))
}
