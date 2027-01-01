//! Operations that go through the shell's own file engine.
use crate::protocol::Context;
use crate::util::{item_path, owner, shell_item, text, texts, wide, Failure, Outcome};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use windows::core::{implement, Ref, HRESULT, PCWSTR};
use windows::Win32::Foundation::{E_ABORT, S_FALSE};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_DIRECTORY;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::UI::Shell::{
    FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Impl,
    IShellItem, SHEmptyRecycleBinW, FILEOPERATION_FLAGS, FOFX_ADDUNDORECORD, FOFX_RECYCLEONDELETE,
    FOFX_SHOWELEVATIONPROMPT, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOCONFIRMMKDIR, FOF_NOERRORUI,
    FOF_SILENT, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND,
};

/// Set by the shell when the item goes to the Recycle Bin instead of being erased.
const TSF_DELETE_RECYCLE_IF_POSSIBLE: u32 = 0x80;

enum TrashOutcome {
    Trashed(Option<String>),
    /// This drive has no Recycle Bin, or the item is too large for it.
    NotRecyclable,
    Failed(HRESULT),
}

#[derive(Default)]
struct TrashState {
    /// Keyed by the lowercased path as the shell reports it.
    outcomes: RefCell<HashMap<String, TrashOutcome>>,
    cancelled: Cell<bool>,
}

#[implement(IFileOperationProgressSink)]
struct TrashSink {
    state: Rc<TrashState>,
    /// Valid while the operation runs: `trash` owns the context and waits for it.
    ctx: *const Context,
}

impl TrashSink {
    fn ctx(&self) -> &Context {
        unsafe { &*self.ctx }
    }
}

fn key_of(item: &Ref<'_, IShellItem>) -> Option<String> {
    item.as_ref().and_then(item_path).map(|path| path.to_lowercase())
}

#[allow(non_snake_case)]
impl IFileOperationProgressSink_Impl for TrashSink_Impl {
    fn PreDeleteItem(&self, flags: u32, item: Ref<'_, IShellItem>) -> windows::core::Result<()> {
        if self.ctx().is_cancelled() {
            self.state.cancelled.set(true);
            return Err(E_ABORT.into());
        }
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE == 0 {
            // Without this the shell would erase the item for good, without asking.
            if let Some(key) = key_of(&item) {
                self.state.outcomes.borrow_mut().insert(key, TrashOutcome::NotRecyclable);
            }
            return Err(E_ABORT.into());
        }
        Ok(())
    }

    fn PostDeleteItem(
        &self,
        _flags: u32,
        item: Ref<'_, IShellItem>,
        result: HRESULT,
        created: Ref<'_, IShellItem>,
    ) -> windows::core::Result<()> {
        if let Some(key) = key_of(&item) {
            let mut outcomes = self.state.outcomes.borrow_mut();
            if !matches!(outcomes.get(&key), Some(TrashOutcome::NotRecyclable)) {
                let outcome = if result.is_ok() {
                    TrashOutcome::Trashed(created.as_ref().and_then(item_path))
                } else {
                    TrashOutcome::Failed(result)
                };
                outcomes.insert(key, outcome);
            }
        }
        Ok(())
    }

    fn UpdateProgress(&self, total: u32, done: u32) -> windows::core::Result<()> {
        self.ctx().emit(json!({ "done": done, "total": total }));
        Ok(())
    }

    fn StartOperations(&self) -> windows::core::Result<()> { Ok(()) }
    fn FinishOperations(&self, _: HRESULT) -> windows::core::Result<()> { Ok(()) }
    fn PreRenameItem(&self, _: u32, _: Ref<'_, IShellItem>, _: &PCWSTR) -> windows::core::Result<()> { Ok(()) }
    fn PostRenameItem(&self, _: u32, _: Ref<'_, IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<'_, IShellItem>) -> windows::core::Result<()> { Ok(()) }
    fn PreMoveItem(&self, _: u32, _: Ref<'_, IShellItem>, _: Ref<'_, IShellItem>, _: &PCWSTR) -> windows::core::Result<()> { Ok(()) }
    fn PostMoveItem(&self, _: u32, _: Ref<'_, IShellItem>, _: Ref<'_, IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<'_, IShellItem>) -> windows::core::Result<()> { Ok(()) }
    fn PreCopyItem(&self, _: u32, _: Ref<'_, IShellItem>, _: Ref<'_, IShellItem>, _: &PCWSTR) -> windows::core::Result<()> { Ok(()) }
    fn PostCopyItem(&self, _: u32, _: Ref<'_, IShellItem>, _: Ref<'_, IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<'_, IShellItem>) -> windows::core::Result<()> { Ok(()) }
    fn PreNewItem(&self, _: u32, _: Ref<'_, IShellItem>, _: &PCWSTR) -> windows::core::Result<()> { Ok(()) }
    fn PostNewItem(&self, _: u32, _: Ref<'_, IShellItem>, _: &PCWSTR, _: &PCWSTR, _: u32, _: HRESULT, _: Ref<'_, IShellItem>) -> windows::core::Result<()> { Ok(()) }
    fn ResetTimer(&self) -> windows::core::Result<()> { Ok(()) }
    fn PauseTimer(&self) -> windows::core::Result<()> { Ok(()) }
    fn ResumeTimer(&self) -> windows::core::Result<()> { Ok(()) }
}

/// The shell reports long names (`runneradmin`) even for items asked for by short ones (`RUNNER~1`).
fn canonical_key(path: &str) -> String {
    let found = shell_item(path).ok().and_then(|item| item_path(&item));
    found.unwrap_or_else(|| path.to_string()).to_lowercase()
}

/// `paths` holds each item's path and its key in `TrashState::outcomes`.
fn trash_batch(paths: &[(String, String)], state: &Rc<TrashState>, ctx: &Context) -> windows::core::Result<()> {
    unsafe {
        let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
        let quiet = FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0 | FOF_ALLOWUNDO.0;
        operation.SetOperationFlags(
            FILEOPERATION_FLAGS(quiet) | FOFX_RECYCLEONDELETE | FOFX_ADDUNDORECORD,
        )?;
        let sink: IFileOperationProgressSink =
            TrashSink { state: state.clone(), ctx }.into();
        let mut queued = false;
        for (path, key) in paths {
            match shell_item(path) {
                Ok(item) => {
                    operation.DeleteItem(&item, &sink)?;
                    queued = true;
                }
                Err(err) => {
                    state.outcomes.borrow_mut().insert(key.clone(), TrashOutcome::Failed(err.code()));
                }
            }
        }
        if queued {
            operation.PerformOperations()
        } else {
            Ok(())
        }
    }
}

fn root_of(path: &str) -> String {
    let parts = if path.starts_with(r"\\") { 4 } else { 1 };
    path.to_lowercase().split('\\').take(parts).collect::<Vec<_>>().join("\\")
}

/// Sends items to the Recycle Bin. Never erases anything: what can't be recycled is reported.
pub fn trash(args: &Value, ctx: &Context) -> Outcome {
    let paths = texts(args, "paths")?;
    let state = Rc::new(TrashState::default());
    let keyed: Vec<(String, String)> =
        paths.iter().map(|path| (path.clone(), canonical_key(path))).collect();
    let mut rest = keyed.clone();
    let mut refusals: HashMap<String, u32> = HashMap::new();
    while !rest.is_empty() && !state.cancelled.get() {
        let result = trash_batch(&rest, &state, ctx);
        let before = rest.len();
        // Refusing an item aborts the whole batch, so the others have to be tried again.
        let refused: Vec<(String, String)> = {
            let outcomes = state.outcomes.borrow();
            let (finished, left): (Vec<_>, Vec<_>) =
                rest.into_iter().partition(|(_, key)| outcomes.contains_key(key));
            rest = left;
            finished
                .into_iter()
                .filter(|(_, key)| matches!(outcomes.get(key), Some(TrashOutcome::NotRecyclable)))
                .collect()
        };
        for (_, key) in refused {
            *refusals.entry(root_of(&key)).or_default() += 1;
        }
        // A few refusals on the same drive mean that it has no Recycle Bin at all.
        rest.retain(|(_, key)| {
            let hopeless = refusals.get(&root_of(key)).is_some_and(|count| *count >= 3);
            if hopeless {
                state.outcomes.borrow_mut().insert(key.clone(), TrashOutcome::NotRecyclable);
            }
            !hopeless
        });
        if rest.len() == before {
            let code = result.err().map_or(E_ABORT, |err| err.code());
            for (_, key) in rest.drain(..) {
                state.outcomes.borrow_mut().insert(key, TrashOutcome::Failed(code));
            }
        }
    }
    let outcomes = state.outcomes.borrow();
    let rows: Vec<Value> = keyed
        .iter()
        .map(|(path, key)| match outcomes.get(key) {
            Some(TrashOutcome::Trashed(location)) => {
                json!({ "path": path, "status": "trashed", "trashedPath": location })
            }
            Some(TrashOutcome::NotRecyclable) => json!({ "path": path, "status": "notRecyclable" }),
            Some(TrashOutcome::Failed(code)) => {
                let failure = Failure::from(*code);
                json!({ "path": path, "status": "failed", "error": failure.message, "code": failure.code })
            }
            None => json!({ "path": path, "status": "cancelled" }),
        })
        .collect();
    Ok(json!(rows))
}

pub fn empty_trash(args: &Value) -> Outcome {
    let result = unsafe {
        SHEmptyRecycleBinW(
            Some(owner(args)),
            PCWSTR::null(),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
    };
    match result {
        Ok(()) => Ok(json!(true)),
        // An empty bin is reported as E_UNEXPECTED.
        Err(err) if err.code().0 as u32 == 0x8000_FFFF => Ok(json!(true)),
        Err(err) => Err(err.into()),
    }
}

/// Runs one operation with the normal Windows dialogs, including the administrator prompt. Windows
/// elevates only this operation, so neither the app nor this helper ever runs elevated.
pub fn with_windows_ui(args: &Value) -> Outcome {
    let paths = texts(args, "paths")?;
    let aborted = unsafe {
        let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
        operation.SetOperationFlags(
            FILEOPERATION_FLAGS(FOF_ALLOWUNDO.0 | FOF_NOCONFIRMMKDIR.0) | FOFX_SHOWELEVATIONPROMPT,
        )?;
        let hwnd = owner(args);
        if !hwnd.is_invalid() {
            operation.SetOwnerWindow(hwnd)?;
        }
        let kind = text(args, "operation")?;
        let destination = match kind {
            "copy" | "move" => Some(shell_item(text(args, "destination")?)?),
            _ => None,
        };
        for (index, path) in paths.iter().enumerate() {
            let item = shell_item(path)?;
            // A new name for this item, when it may not keep its own.
            let renamed = args["names"][index].as_str().map(wide);
            let name = renamed.as_ref().map_or(PCWSTR::null(), |name| PCWSTR(name.as_ptr()));
            match (kind, &destination) {
                ("copy", Some(folder)) => operation.CopyItem(&item, folder, name, None)?,
                ("move", Some(folder)) => operation.MoveItem(&item, folder, name, None)?,
                ("rename", _) => operation.RenameItem(&item, &wide(text(args, "name")?), None)?,
                ("delete", _) => operation.DeleteItem(&item, None)?,
                ("newFolder", _) => operation.NewItem(
                    &item, FILE_ATTRIBUTE_DIRECTORY.0, &wide(text(args, "name")?), PCWSTR::null(), None,
                )?,
                _ => return Err(Failure::new("Unknown operation.")),
            }
        }
        if let Err(err) = operation.PerformOperations() {
            // Closing the prompt or the progress window is not an error.
            let cancelled = matches!(err.code().0 as u32, 0x8007_04C7 | 0x8027_0000 | 0x8000_4004);
            if !cancelled && err.code() != S_FALSE {
                return Err(err.into());
            }
            true
        } else {
            operation.GetAnyOperationsAborted()?.as_bool()
        }
    };
    Ok(json!({ "cancelled": aborted }))
}
