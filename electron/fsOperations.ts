import fs from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  isVirtualPath,
  type ConflictPolicy,
  type ConflictResolutions,
  type ElevatedRequest,
  type ElevatedResult,
  type FileConflictItem,
  type ReplacedItem,
  type TransferResult,
  type TrashedItem,
  type TrashResult,
  type UndoRecord,
  type UndoResult,
} from '../shared/types';
import { findLockers } from './jobs';
import { callIsolatedHelper, hasHelper } from './nativeHelper';
import { trashItem, trashPaths } from './platformShell';
import { releaseBackup } from './replacedBackups';
import {
  findConflicts,
  generateCopyName,
  getErrorCode,
  isSameOrDescendant,
  lstatOrNull,
  measure,
  moveToFreePath,
  pathKey,
  renamePatiently,
  runTransfer,
  TransferCancelledError,
  type TransferContext,
  type TransferOperation,
} from './transferEngine';

export { generateCopyName };

const ILLEGAL_NAME_CHARS = /[<>:"/\\|?*]/;
const RESERVED_DOS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function pathsEqual(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

function isDriveRoot(targetPath: string): boolean {
  const normalized = path.resolve(targetPath);
  const parsed = path.parse(normalized);
  return normalized.toLowerCase() === parsed.root.toLowerCase();
}

async function pathExists(targetPath: string): Promise<boolean> {
  return (await lstatOrNull(targetPath)) !== null;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 0x1f) {
      return true;
    }
  }
  return false;
}

function isAccessDenied(err: unknown): boolean {
  const code = getErrorCode(err);
  return code === 'EACCES' || code === 'EPERM';
}

/** For changes to a single item: says whether doing it as administrator could help. */
function failedResult(err: unknown): TransferResult {
  return {
    ok: false,
    error: getFriendlyOpError(err),
    createdPaths: [],
    ...(isAccessDenied(err) && hasHelper() ? { needsAdmin: true } : {}),
  };
}

/** Lets Windows carry out one change after its administrator prompt. The app itself never elevates. */
export async function runElevated(request: ElevatedRequest, hwnd = 0): Promise<ElevatedResult> {
  try {
    const paths = request.paths.map((item) => path.resolve(item));
    if (paths.length === 0 || paths.some(isDriveRoot)) {
      return { ok: false, error: 'Select a file or folder first.' };
    }
    if ('name' in request) {
      const { ok, error } = validateEntryName(request.name);
      if (!ok) return { ok: false, error: error ?? 'This name is not allowed.' };
    }
    const { cancelled } = await callIsolatedHelper<{ cancelled: boolean }>('fileOperation', {
      ...request,
      paths,
      hwnd,
    });
    return cancelled ? { ok: false, cancelled, error: 'Cancelled.' } : { ok: true };
  } catch (err) {
    return { ok: false, error: getFriendlyOpError(err) };
  }
}

function getFriendlyOpError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM') {
    return 'Access denied — you do not have permission to modify this item.';
  }
  if (code === 'ENOENT') {
    return 'The item no longer exists.';
  }
  if (code === 'EEXIST') {
    return 'An item with that name already exists.';
  }
  if (code === 'ENOTEMPTY') {
    return 'The destination folder is not empty.';
  }
  if (code === 'ENOSPC') {
    return 'There is not enough free disk space to complete this operation.';
  }
  if (code === 'EBUSY') {
    return 'The item is in use by another program.';
  }
  return err instanceof Error ? err.message : 'File operation failed.';
}

async function renameWithCaseSafety(oldPath: string, newPath: string): Promise<void> {
  const parentDir = path.dirname(oldPath);
  const oldBase = path.basename(oldPath);
  const newBase = path.basename(newPath);
  const isCaseOnly = oldBase.toLowerCase() === newBase.toLowerCase();

  if (!isCaseOnly) {
    await renamePatiently(oldPath, newPath);
    return;
  }

  // Two-step hop ensures case-only renames succeed cleanly on case-insensitive filesystems.
  const tempName = `.bubble-rename-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tempPath = path.join(parentDir, tempName);
  await fs.rename(oldPath, tempPath);
  try {
    await fs.rename(tempPath, newPath);
  } catch (err) {
    await fs.rename(tempPath, oldPath).catch(() => {});
    throw err;
  }
}

export function validateEntryName(rawName: string): {
  ok: boolean;
  trimmed: string;
  error?: string;
} {
  if (typeof rawName !== 'string' || rawName.length === 0 || rawName.trim().length === 0) {
    return { ok: false, trimmed: '', error: 'Name cannot be empty.' };
  }

  const trimmed = rawName.trim();

  if (rawName.endsWith(' ') || rawName.endsWith('.')) {
    return { ok: false, trimmed, error: 'Name cannot end with a dot or space.' };
  }

  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, trimmed, error: 'Name cannot be "." or "..".' };
  }

  if (hasControlChars(rawName)) {
    return { ok: false, trimmed, error: 'Name cannot contain control characters.' };
  }

  if (ILLEGAL_NAME_CHARS.test(trimmed)) {
    return {
      ok: false,
      trimmed,
      error: 'Name cannot contain any of these characters: < > : " / \\ | ? *',
    };
  }

  const stemBeforeDot = trimmed.split('.')[0];
  if (RESERVED_DOS_NAMES.test(stemBeforeDot)) {
    return {
      ok: false,
      trimmed,
      error: `"${stemBeforeDot}" is a reserved system name and cannot be used.`,
    };
  }

  return { ok: true, trimmed };
}

export async function createFolder(parentPath: string, name: string): Promise<TransferResult> {
  if (!parentPath || isVirtualPath(parentPath)) {
    return { ok: false, error: 'Cannot create a folder inside This PC.', createdPaths: [] };
  }

  const validation = validateEntryName(name);
  if (!validation.ok) {
    return { ok: false, error: validation.error, createdPaths: [] };
  }

  const resolvedParent = path.resolve(parentPath);
  const targetPath = path.join(resolvedParent, validation.trimmed);

  try {
    if (await pathExists(targetPath)) {
      return {
        ok: false,
        error: `"${validation.trimmed}" already exists in this folder.`,
        createdPaths: [],
      };
    }
    await fs.mkdir(targetPath);
    return {
      ok: true,
      createdPaths: [targetPath],
      undoRecord: { kind: 'create', paths: [targetPath] },
    };
  } catch (err) {
    return failedResult(err);
  }
}

export async function createFile(
  parentPath: string,
  name: string,
  initialContent = ''
): Promise<TransferResult> {
  if (!parentPath || isVirtualPath(parentPath)) {
    return { ok: false, error: 'Cannot create a file inside This PC.', createdPaths: [] };
  }

  const validation = validateEntryName(name);
  if (!validation.ok) {
    return { ok: false, error: validation.error, createdPaths: [] };
  }

  const resolvedParent = path.resolve(parentPath);
  const targetPath = path.join(resolvedParent, validation.trimmed);

  try {
    await fs.writeFile(targetPath, initialContent, { encoding: 'utf8', flag: 'wx' });
    return {
      ok: true,
      createdPaths: [targetPath],
      undoRecord: { kind: 'create', paths: [targetPath] },
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EEXIST') {
      return {
        ok: false,
        error: `"${validation.trimmed}" already exists in this folder.`,
        createdPaths: [],
      };
    }
    return failedResult(err);
  }
}

/** Writes a new file, picking a free name instead of ever replacing one. */
export async function saveNewFile(
  destDir: string,
  name: string,
  bytes: Uint8Array
): Promise<TransferResult> {
  const validation = validateEntryName(name);
  if (!validation.ok) return { ok: false, error: validation.error, createdPaths: [] };
  const dir = path.resolve(destDir);
  let target = path.join(dir, name);
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.writeFile(target, bytes, { flag: 'wx' });
      return {
        ok: true,
        createdPaths: [target],
        undoRecord: { kind: 'copy', createdPaths: [target] },
      };
    } catch (err) {
      const taken = (err as NodeJS.ErrnoException).code === 'EEXIST';
      if (!taken || attempt >= 20) {
        return failedResult(err);
      }
      target = path.join(dir, await generateCopyName(dir, name));
    }
  }
}

export async function renameItem(targetPath: string, newName: string): Promise<TransferResult> {
  if (!targetPath || targetPath === THIS_PC_PATH) {
    return { ok: false, error: 'Cannot rename This PC.', createdPaths: [] };
  }

  const validation = validateEntryName(newName);
  if (!validation.ok) {
    return { ok: false, error: validation.error, createdPaths: [] };
  }

  const oldPath = path.resolve(targetPath);
  if (isDriveRoot(oldPath)) {
    return { ok: false, error: 'Cannot rename a drive root.', createdPaths: [] };
  }

  const parentDir = path.dirname(oldPath);
  const oldBase = path.basename(oldPath);
  const newPath = path.join(parentDir, validation.trimmed);

  if (oldBase === validation.trimmed) {
    return { ok: true, createdPaths: [oldPath] };
  }

  const isCaseOnly = oldBase.toLowerCase() === validation.trimmed.toLowerCase();

  try {
    const oldStat = await fs.lstat(oldPath);

    if (await pathExists(newPath)) {
      if (!isCaseOnly) {
        return {
          ok: false,
          error: `"${validation.trimmed}" already exists in this folder.`,
          createdPaths: [],
        };
      }
      // On case-sensitive filesystems, ensure we don't clobber a distinct entry differing only in case.
      const newStat = await fs.lstat(newPath);
      if (oldStat.ino !== newStat.ino || oldStat.dev !== newStat.dev) {
        return {
          ok: false,
          error: `"${validation.trimmed}" already exists in this folder.`,
          createdPaths: [],
        };
      }
    }

    await renameWithCaseSafety(oldPath, newPath);
    return {
      ok: true,
      createdPaths: [newPath],
      undoRecord: { kind: 'rename', oldPath, newPath },
    };
  } catch (err) {
    return failedResult(err);
  }
}

function dedupeResolvedPaths(sourcePaths: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of sourcePaths) {
    if (!raw || raw === THIS_PC_PATH) continue;
    const resolved = path.resolve(raw);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(resolved);
  }
  return unique;
}

/** Measures the sources for the progress bar, alongside the work so that nothing waits for it. */
async function countWork(
  operation: TransferOperation,
  entries: Array<{ src: string; dest: string }>,
  destRoot: string,
  ctx: TransferContext,
  signal: AbortSignal
): Promise<void> {
  if (!ctx.onTotals || entries.length === 0) return;
  try {
    // Within a volume a move is only a rename, however large the item is.
    if (operation === 'move') {
      const [from, to] = await Promise.all([fs.lstat(entries[0].src), fs.stat(destRoot)]);
      if (from.dev === to.dev) return;
    }
    const { items, bytes } = await measure(entries.map((entry) => entry.src), signal);
    if (!signal.aborted) ctx.onTotals(items, bytes);
  } catch {
    // Progress without a total is still useful.
  }
}

/** Plans and runs a copy or move. With the `ask` policy, conflicts are returned and nothing changes. */
async function transferItems(
  operation: TransferOperation,
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy,
  resolutions: ConflictResolutions,
  ctx: TransferContext
): Promise<TransferResult> {
  if (!destDir || isVirtualPath(destDir)) {
    return { ok: false, error: `Cannot ${operation} items into This PC.`, createdPaths: [] };
  }

  const resolvedDest = path.resolve(destDir);
  const entries: Array<{ src: string; dest: string }> = [];
  const conflicts: FileConflictItem[] = [];
  const answered = new Set(Object.keys(resolutions).map(pathKey));

  try {
    if (!(await fs.stat(resolvedDest)).isDirectory()) {
      return { ok: false, error: 'Destination path is not a folder.', createdPaths: [] };
    }
    for (const src of dedupeResolvedPaths(sourcePaths)) {
      const srcStat = await fs.lstat(src);
      const name = path.basename(src);
      if (isDriveRoot(src)) {
        return { ok: false, error: `Cannot ${operation} a drive root.`, createdPaths: [] };
      }
      const isSameDir = pathsEqual(path.dirname(src), resolvedDest);
      if (isSameDir && operation === 'move') continue;
      if (srcStat.isDirectory() && isSameOrDescendant(src, resolvedDest)) {
        return {
          ok: false,
          error: `Cannot ${operation} "${name}" into itself or one of its subfolders.`,
          createdPaths: [],
        };
      }
      if (isSameDir) {
        const taken = new Set(entries.map((entry) => pathKey(entry.dest)));
        const copyName = await generateCopyName(
          resolvedDest,
          name,
          async (candidate) => taken.has(pathKey(candidate)) || (await pathExists(candidate))
        );
        entries.push({ src, dest: path.join(resolvedDest, copyName) });
        continue;
      }
      const dest = path.join(resolvedDest, name);
      entries.push({ src, dest });
      if (conflictPolicy === 'ask') {
        const found = await findConflicts(src, dest);
        conflicts.push(...found.filter((item) => !answered.has(pathKey(item.destPath))));
      }
    }
  } catch (err) {
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      error: 'One or more items already exist in the destination folder.',
      createdPaths: [],
      conflicts,
    };
  }

  const stopCounting = new AbortController();
  void countWork(operation, entries, resolvedDest, ctx, stopCounting.signal);
  const outcome = await runTransfer(
    operation,
    entries,
    resolvedDest,
    conflictPolicy,
    resolutions,
    ctx
  ).finally(() => stopCounting.abort());

  const result: TransferResult = {
    ok: !outcome.error && !outcome.cancelled,
    createdPaths: outcome.createdPaths,
    ...(outcome.error ? { error: getFriendlyOpError(outcome.error) } : {}),
    ...(outcome.cancelled ? { error: 'Cancelled.', cancelled: true } : {}),
    ...(outcome.skippedCount > 0 ? { skippedCount: outcome.skippedCount } : {}),
    ...(outcome.undoRecord ? { undoRecord: outcome.undoRecord } : {}),
  };
  if (outcome.elevateFrom === undefined) return result;

  const rest = entries.slice(outcome.elevateFrom);
  const elevated = await runElevated({
    operation,
    paths: rest.map((entry) => entry.src),
    destination: resolvedDest,
    names: rest.map(({ src, dest }) =>
      path.basename(src) === path.basename(dest) ? null : path.basename(dest)
    ),
  });
  const arrived: string[] = [];
  for (const { dest } of rest) if (await pathExists(dest)) arrived.push(dest);
  return {
    ...result,
    ...elevated,
    elevated: true,
    createdPaths: [...new Set([...result.createdPaths, ...arrived])],
  };
}

export function copyItems(
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy = 'ask',
  resolutions: ConflictResolutions = {},
  ctx: TransferContext = {}
): Promise<TransferResult> {
  return transferItems('copy', sourcePaths, destDir, conflictPolicy, resolutions, ctx);
}

export function moveItems(
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy = 'ask',
  resolutions: ConflictResolutions = {},
  ctx: TransferContext = {}
): Promise<TransferResult> {
  return transferItems('move', sourcePaths, destDir, conflictPolicy, resolutions, ctx);
}

export async function duplicateItems(
  sourcePaths: string[],
  ctx: TransferContext = {}
): Promise<TransferResult> {
  const sources = dedupeResolvedPaths(sourcePaths);
  if (sources.length === 0) {
    return { ok: true, createdPaths: [] };
  }

  const createdPaths: string[] = [];
  for (const src of sources) {
    if (isDriveRoot(src)) {
      return {
        ok: false,
        error: 'Cannot duplicate a drive root.',
        createdPaths,
        ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
      };
    }
    const result = await copyItems([src], path.dirname(src), 'keepBoth', {}, ctx);
    if (!result.ok) {
      createdPaths.push(...result.createdPaths);
      return {
        ok: false,
        error: result.error,
        ...(result.cancelled ? { cancelled: true } : {}),
        createdPaths,
        ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
      };
    }
    createdPaths.push(...result.createdPaths);
  }

  return {
    ok: true,
    createdPaths,
    ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
  };
}

export async function trashItems(
  targetPaths: string[],
  ctx: TransferContext = {}
): Promise<TrashResult> {
  const targets = dedupeResolvedPaths(targetPaths);
  if (targets.length === 0) {
    return { ok: true };
  }

  const errors: string[] = [];
  const items: TrashedItem[] = [];
  const notRecyclable: string[] = [];
  let needsAdmin = false;
  let cancelled = false;
  const roots = targets.filter(isDriveRoot);
  for (const root of roots) errors.push(`Cannot move drive root "${root}" to Trash.`);
  const allowed = targets.filter((target) => !roots.includes(target));
  try {
    for (const outcome of await trashPaths(allowed, { signal: ctx.signal })) {
      const { path: target, status } = outcome;
      if (status === 'trashed') {
        items.push({ originalPath: target, trashedPath: outcome.trashedPath ?? null });
      } else if (status === 'notRecyclable') {
        notRecyclable.push(target);
      } else if (status === 'failed') {
        needsAdmin = needsAdmin || isAccessDenied(outcome);
        const lockers = needsAdmin ? [] : await findLockers(target);
        const reason = lockers.length > 0 ? `it is open in ${lockers.join(', ')}.` : outcome.error;
        errors.push(`${path.basename(target)}: ${reason ?? 'could not be deleted.'}`);
      } else {
        cancelled = true;
      }
    }
  } catch (err) {
    errors.push(getFriendlyOpError(err));
  }

  return {
    ok: errors.length === 0,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
    ...(items.length > 0 ? { undoRecord: { kind: 'trash', items } } : {}),
    ...(notRecyclable.length > 0 ? { notRecyclable } : {}),
    ...(needsAdmin && hasHelper() ? { needsAdmin } : {}),
    ...(cancelled ? { cancelled } : {}),
  };
}

/**
 * Deletes a tree file by file, so that it can report progress and be stopped. Never follows links.
 * Returns false if something in it was skipped.
 */
async function removeTree(target: string, ctx: TransferContext): Promise<boolean> {
  for (;;) {
    await ctx.checkpoint?.();
    if (ctx.signal?.aborted) throw new TransferCancelledError();
    try {
      const stat = await fs.lstat(target);
      if (stat.isDirectory()) {
        let complete = true;
        for (const name of await fs.readdir(target)) {
          complete = (await removeTree(path.join(target, name), ctx)) && complete;
        }
        if (!complete) return false;
      }
      ctx.onItem?.(target);
      // Also clears the read-only flag when Windows refuses because of it.
      await fs.rm(target, { recursive: true, force: false });
      return true;
    } catch (error) {
      if (error instanceof TransferCancelledError || error instanceof DeleteStopped) throw error;
      const decision = (await ctx.onError?.({ path: target, error })) ?? 'abort';
      if (decision === 'skip') return false;
      if (decision !== 'retry') throw new DeleteStopped(getFriendlyOpError(error), { cause: error });
    }
  }
}

/** The reason was already shown or is being returned, so parent folders must not ask again. */
class DeleteStopped extends Error {}

export async function deleteItemsPermanent(
  targetPaths: string[],
  ctx: TransferContext = {}
): Promise<TrashResult> {
  const targets = dedupeResolvedPaths(targetPaths);
  if (targets.length === 0) {
    return { ok: true };
  }

  const errors: string[] = [];
  let needsAdmin = false;
  for (const target of targets) {
    if (isDriveRoot(target)) {
      errors.push(`Cannot permanently delete drive root "${target}".`);
      continue;
    }
    try {
      if (await removeTree(target, ctx)) await forgetTrashedItem(target);
    } catch (err) {
      if (err instanceof TransferCancelledError) return { ok: false, error: 'Cancelled.', cancelled: true };
      const cause = err instanceof DeleteStopped ? err.cause : err;
      needsAdmin = needsAdmin || isAccessDenied(cause);
      errors.push(`${path.basename(target)}: ${getFriendlyOpError(cause)}`);
    }
  }

  if (errors.length === 0) return { ok: true };
  return {
    ok: false,
    error: errors.join('; '),
    ...(needsAdmin && hasHelper() ? { needsAdmin } : {}),
  };
}

const OCCUPIED = 'something else is now at its original location, so it was left where it is';

/** Puts replaced files back. Returns the ones that could not be restored. */
async function restoreReplaced(replaced: ReplacedItem[], errors: string[]): Promise<ReplacedItem[]> {
  const left: ReplacedItem[] = [];
  for (const item of replaced) {
    const name = path.basename(item.originalPath);
    try {
      if (!(await pathExists(item.backupPath))) {
        errors.push(`${name}: the replaced file is no longer available.`);
        continue;
      }
      if (await pathExists(item.originalPath)) {
        errors.push(`${name}: ${OCCUPIED}.`);
        left.push(item);
        continue;
      }
      await fs.mkdir(path.dirname(item.originalPath), { recursive: true });
      await moveToFreePath(item.backupPath, item.originalPath);
      await releaseBackup(item.backupPath);
    } catch (err) {
      errors.push(`${name}: ${getFriendlyOpError(err)}`);
      left.push(item);
    }
  }
  return left;
}

function undoResult(errors: string[], remainingRecord?: UndoRecord): UndoResult {
  if (errors.length === 0) return { ok: true };
  const shown = errors.slice(0, 3).join('; ');
  const more = errors.length > 3 ? ` (+${errors.length - 3} more)` : '';
  return { ok: false, error: `${shown}${more}`, ...(remainingRecord ? { remainingRecord } : {}) };
}

/** Undoing a create or copy uses the Recycle Bin, because the item may have been edited since. */
async function undoCreated(
  kind: 'create' | 'copy',
  paths: string[],
  replaced: ReplacedItem[]
): Promise<UndoResult> {
  const errors: string[] = [];
  const left: string[] = [];
  for (const target of [...paths].reverse()) {
    try {
      if (await pathExists(target)) await trashItem(target);
    } catch (err) {
      errors.push(`${path.basename(target)}: ${getFriendlyOpError(err)}`);
      left.unshift(target);
    }
  }
  const blocked = new Set(left.map(pathKey));
  const waiting = replaced.filter((item) => blocked.has(pathKey(item.originalPath)));
  const ready = replaced.filter((item) => !blocked.has(pathKey(item.originalPath)));
  const notRestored = [...waiting, ...(await restoreReplaced(ready, errors))];
  if (left.length === 0 && notRestored.length === 0) return undoResult(errors);
  return undoResult(
    errors,
    kind === 'create'
      ? { kind, paths: left }
      : {
          kind,
          createdPaths: left,
          ...(notRestored.length > 0 ? { replaced: notRestored } : {}),
        }
  );
}

async function undoMove(
  record: Extract<UndoRecord, { kind: 'move' }>,
  ctx: TransferContext
): Promise<UndoResult> {
  const errors: string[] = [];
  const left: typeof record.moves = [];
  for (const dir of record.removedDirs ?? []) {
    await fs.mkdir(dir, { recursive: true }).catch(() => {});
  }
  for (const move of [...record.moves].reverse()) {
    const name = path.basename(move.toPath);
    try {
      if (!(await pathExists(move.toPath))) {
        errors.push(`"${name}" no longer exists.`);
        continue;
      }
      if (await pathExists(move.fromPath)) {
        errors.push(`${name}: ${OCCUPIED}.`);
        left.unshift(move);
        continue;
      }
      await fs.mkdir(path.dirname(move.fromPath), { recursive: true });
      await moveToFreePath(move.toPath, move.fromPath, ctx);
    } catch (err) {
      errors.push(`${name}: ${getFriendlyOpError(err)}`);
      left.unshift(move);
    }
  }
  const blocked = new Set(left.map((move) => pathKey(move.toPath)));
  const replaced = record.replaced ?? [];
  const waiting = replaced.filter((item) => blocked.has(pathKey(item.originalPath)));
  const ready = replaced.filter((item) => !blocked.has(pathKey(item.originalPath)));
  const notRestored = [...waiting, ...(await restoreReplaced(ready, errors))];
  const dirsLeft: string[] = [];
  for (const dir of [...(record.createdDirs ?? [])].reverse()) {
    // Not recursive: a folder that still holds something stays.
    await fs.rmdir(dir).catch(() => dirsLeft.unshift(dir));
  }
  if (left.length === 0 && notRestored.length === 0) return undoResult(errors);
  return undoResult(errors, {
    kind: 'move',
    moves: left,
    ...(notRestored.length > 0 ? { replaced: notRestored } : {}),
    ...(dirsLeft.length > 0 ? { createdDirs: dirsLeft } : {}),
  });
}

/** Removes the small file that holds an item's original name: `$Ixxxxxx` for `$Rxxxxxx` on Windows. */
export async function forgetTrashedItem(trashedPath: string): Promise<void> {
  const name = path.basename(trashedPath);
  const dir = path.dirname(trashedPath);
  let infoPath: string;
  if (name.startsWith('$R') && /[\\/]\$Recycle\.Bin[\\/]/i.test(trashedPath)) {
    infoPath = path.join(dir, `$I${name.slice(2)}`);
  } else if (dir.endsWith(path.join('Trash', 'files'))) {
    infoPath = path.join(dir, '..', 'info', `${name}.trashinfo`);
  } else {
    return;
  }
  await fs.rm(infoPath, { force: true }).catch(() => {});
}

async function undoTrash(items: TrashedItem[], ctx: TransferContext): Promise<UndoResult> {
  const errors: string[] = [];
  const left: TrashedItem[] = [];
  const unknown = items.filter((item) => item.trashedPath === null);
  if (unknown.length > 0) {
    errors.push(
      "This delete can't be undone from here. Open the Recycle Bin to restore the items"
    );
  }
  for (const item of items) {
    if (item.trashedPath === null) continue;
    const name = path.basename(item.originalPath);
    try {
      if (!(await pathExists(item.trashedPath))) {
        errors.push(`"${name}" is no longer in the Recycle Bin.`);
      } else if (await pathExists(item.originalPath)) {
        errors.push(`${name}: ${OCCUPIED}.`);
        left.push(item);
      } else {
        await fs.mkdir(path.dirname(item.originalPath), { recursive: true });
        await moveToFreePath(item.trashedPath, item.originalPath, ctx);
        await forgetTrashedItem(item.trashedPath);
      }
    } catch (err) {
      errors.push(`${name}: ${getFriendlyOpError(err)}`);
      left.push(item);
    }
  }
  return undoResult(errors, left.length > 0 ? { kind: 'trash', items: left } : undefined);
}

async function undoRename(record: Extract<UndoRecord, { kind: 'rename' }>): Promise<UndoResult> {
  try {
    if (!(await pathExists(record.newPath))) {
      return { ok: false, error: `Cannot undo rename: "${path.basename(record.newPath)}" no longer exists.` };
    }
    const oldBase = path.basename(record.oldPath);
    const newBase = path.basename(record.newPath);
    const isCaseOnly = oldBase.toLowerCase() === newBase.toLowerCase();
    if (await pathExists(record.oldPath)) {
      if (!isCaseOnly) {
        return { ok: false, error: `Cannot undo rename: "${oldBase}" already exists.` };
      }
      const newStat = await fs.lstat(record.newPath);
      const oldStat = await fs.lstat(record.oldPath);
      if (newStat.ino !== oldStat.ino || newStat.dev !== oldStat.dev) {
        return { ok: false, error: `Cannot undo rename: "${oldBase}" already exists.` };
      }
    }
    await renameWithCaseSafety(record.newPath, record.oldPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: getFriendlyOpError(err) };
}
}

export async function undoOperation(
  record: UndoRecord,
  ctx: TransferContext = {}
): Promise<UndoResult> {
  switch (record.kind) {
    case 'create':
      return undoCreated('create', record.paths, []);
    case 'copy':
      return undoCreated('copy', record.createdPaths, record.replaced ?? []);
    case 'rename':
      return undoRename(record);
    case 'move':
      return undoMove(record, ctx);
    case 'trash':
      return undoTrash(record.items, ctx);
    case 'irreversible':
      return { ok: false, error: "A permanent delete can't be undone." };
    default:
      return { ok: false, error: 'Unsupported undo operation.' };
  }
}
