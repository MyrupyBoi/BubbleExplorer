import fs from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  type ActionResult,
  type ConflictPolicy,
  type ConflictResolutions,
  type FileConflictItem,
  type ReplacedItem,
  type TransferResult,
  type TrashedItem,
  type TrashResult,
  type UndoRecord,
  type UndoResult,
} from '../shared/types';
import { trashItem, trashPaths } from './platformShell';
import { releaseBackup } from './replacedBackups';
import {
  findConflicts,
  generateCopyName,
  isSameOrDescendant,
  lstatOrNull,
  moveToFreePath,
  pathKey,
  renamePatiently,
  runTransfer,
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
  if (!parentPath || parentPath === THIS_PC_PATH) {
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
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
  }
}

export async function createFile(
  parentPath: string,
  name: string,
  initialContent = ''
): Promise<TransferResult> {
  if (!parentPath || parentPath === THIS_PC_PATH) {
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
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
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
        return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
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
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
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

/** Plans and runs a copy or move. With the `ask` policy, conflicts are returned and nothing changes. */
async function transferItems(
  operation: TransferOperation,
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy,
  resolutions: ConflictResolutions,
  ctx: TransferContext
): Promise<TransferResult> {
  if (!destDir || destDir === THIS_PC_PATH) {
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

  const outcome = await runTransfer(
    operation,
    entries,
    resolvedDest,
    conflictPolicy,
    resolutions,
    ctx
  );
  return {
    ok: !outcome.error && !outcome.cancelled,
    createdPaths: outcome.createdPaths,
    ...(outcome.error ? { error: getFriendlyOpError(outcome.error) } : {}),
    ...(outcome.cancelled ? { error: 'Cancelled.' } : {}),
    ...(outcome.undoRecord ? { undoRecord: outcome.undoRecord } : {}),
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

export async function duplicateItems(sourcePaths: string[]): Promise<TransferResult> {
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
    const result = await copyItems([src], path.dirname(src), 'keepBoth');
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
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

export async function trashItems(targetPaths: string[]): Promise<TrashResult> {
  const targets = dedupeResolvedPaths(targetPaths);
  if (targets.length === 0) {
    return { ok: true };
  }

  const errors: string[] = [];
  const items: TrashedItem[] = [];
  const notRecyclable: string[] = [];
  const roots = targets.filter(isDriveRoot);
  for (const root of roots) errors.push(`Cannot move drive root "${root}" to Trash.`);
  const allowed = targets.filter((target) => !roots.includes(target));
  try {
    for (const outcome of await trashPaths(allowed)) {
      const { path: target, status } = outcome;
      if (status === 'trashed') {
        items.push({ originalPath: target, trashedPath: outcome.trashedPath ?? null });
      } else if (status === 'notRecyclable') {
        notRecyclable.push(target);
      } else if (status === 'failed') {
        errors.push(`${path.basename(target)}: ${outcome.error ?? 'could not be deleted.'}`);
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
  };
}

export async function deleteItemsPermanent(targetPaths: string[]): Promise<ActionResult> {
  const targets = dedupeResolvedPaths(targetPaths);
  if (targets.length === 0) {
    return { ok: true };
  }

  const errors: string[] = [];
  for (const target of targets) {
    if (isDriveRoot(target)) {
      errors.push(`Cannot permanently delete drive root "${target}".`);
      continue;
    }
    try {
      await fs.rm(target, { recursive: true, force: false });
    } catch (err) {
      errors.push(`${path.basename(target)}: ${getFriendlyOpError(err)}`);
    }
  }

  return errors.length > 0 ? { ok: false, error: errors.join('; ') } : { ok: true };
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

async function undoMove(record: Extract<UndoRecord, { kind: 'move' }>): Promise<UndoResult> {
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
      await moveToFreePath(move.toPath, move.fromPath);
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

/** Windows keeps the original name of `$Rxxxxxx` in a small `$Ixxxxxx` file next to it. */
export async function forgetTrashedItem(trashedPath: string): Promise<void> {
  const name = path.basename(trashedPath);
  if (!name.startsWith('$R')) return;
  const infoPath = path.join(path.dirname(trashedPath), `$I${name.slice(2)}`);
  await fs.rm(infoPath, { force: true }).catch(() => {});
}

async function undoTrash(items: TrashedItem[]): Promise<UndoResult> {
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
        await moveToFreePath(item.trashedPath, item.originalPath);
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

export async function undoOperation(record: UndoRecord): Promise<UndoResult> {
  switch (record.kind) {
    case 'create':
      return undoCreated('create', record.paths, []);
    case 'copy':
      return undoCreated('copy', record.createdPaths, record.replaced ?? []);
    case 'rename':
      return undoRename(record);
    case 'move':
      return undoMove(record);
    case 'trash':
      return undoTrash(record.items);
    case 'irreversible':
      return { ok: false, error: "A permanent delete can't be undone." };
    default:
      return { ok: false, error: 'Unsupported undo operation.' };
  }
}
