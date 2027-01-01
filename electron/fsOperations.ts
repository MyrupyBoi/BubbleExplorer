import fs from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  type ActionResult,
  type ConflictPolicy,
  type FileConflictItem,
  type TransferResult,
  type UndoRecord,
} from '../shared/types';
import { trashItem } from './platformShell';

const ILLEGAL_NAME_CHARS = /[<>:"/\\|?*]/;
const RESERVED_DOS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function pathsEqual(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isDriveRoot(targetPath: string): boolean {
  const normalized = path.resolve(targetPath);
  const parsed = path.parse(normalized);
  return normalized.toLowerCase() === parsed.root.toLowerCase();
}

function isSameOrDescendant(ancestor: string, target: string): boolean {
  const rel = path.relative(path.resolve(ancestor), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function splitStemExt(name: string): { stem: string; ext: string } {
  const ext = path.extname(name);
  if (!ext || ext === name) {
    return { stem: name, ext: '' };
  }
  return { stem: name.slice(0, -ext.length), ext };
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
  return err instanceof Error ? err.message : 'File operation failed.';
}

async function moveEntry(src: string, dest: string): Promise<void> {
  try {
    await fs.rename(src, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EXDEV') {
      await fs.cp(src, dest, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        force: false,
        errorOnExist: true,
      });
      await fs.rm(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

async function renameWithCaseSafety(oldPath: string, newPath: string): Promise<void> {
  const parentDir = path.dirname(oldPath);
  const oldBase = path.basename(oldPath);
  const newBase = path.basename(newPath);
  const isCaseOnly = oldBase.toLowerCase() === newBase.toLowerCase();

  if (!isCaseOnly) {
    await fs.rename(oldPath, newPath);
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

export async function generateCopyName(
  dirPath: string,
  originalName: string,
  existsFn: (candidatePath: string) => Promise<boolean> = pathExists
): Promise<string> {
  const { stem, ext } = splitStemExt(originalName);
  let candidate = `${stem} - Copy${ext}`;
  if (!(await existsFn(path.join(dirPath, candidate)))) {
    return candidate;
  }

  let index = 2;
  while (index < 10_000) {
    candidate = `${stem} - Copy (${index})${ext}`;
    if (!(await existsFn(path.join(dirPath, candidate)))) {
      return candidate;
    }
    index += 1;
  }

  return `${stem} - Copy (${Date.now()})${ext}`;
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

export async function copyItems(
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy = 'ask'
): Promise<TransferResult> {
  if (!destDir || destDir === THIS_PC_PATH) {
    return { ok: false, error: 'Cannot copy items into This PC.', createdPaths: [] };
  }

  const resolvedDest = path.resolve(destDir);
  try {
    const destStat = await fs.stat(resolvedDest);
    if (!destStat.isDirectory()) {
      return { ok: false, error: 'Destination path is not a folder.', createdPaths: [] };
    }
  } catch (err) {
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
  }

  const sources = dedupeResolvedPaths(sourcePaths);
  if (sources.length === 0) {
    return { ok: true, createdPaths: [] };
  }

  interface PlannedCopy {
    src: string;
    name: string;
    isSameDir: boolean;
    destPath: string;
    hasConflict: boolean;
  }

  const plans: PlannedCopy[] = [];
  const conflicts: FileConflictItem[] = [];

  for (const src of sources) {
    let srcStat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      srcStat = await fs.lstat(src);
    } catch (err) {
      return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
    }

    const name = path.basename(src);
    const isDirectory = srcStat.isDirectory();
    if (isDirectory && isSameOrDescendant(src, resolvedDest)) {
      return {
        ok: false,
        error: `Cannot copy "${name}" into itself or one of its subfolders.`,
        createdPaths: [],
      };
    }

    const isSameDir = pathsEqual(path.dirname(src), resolvedDest);
    const destPath = path.join(resolvedDest, name);
    const hasConflict = !isSameDir && (await pathExists(destPath));

    if (hasConflict && conflictPolicy === 'ask') {
      conflicts.push({ sourcePath: src, destPath, name, isDirectory });
    }

    plans.push({ src, name, isSameDir, destPath, hasConflict });
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      error: 'One or more items already exist in the destination folder.',
      createdPaths: [],
      conflicts,
    };
  }

  const createdPaths: string[] = [];
  for (const plan of plans) {
    try {
      let finalDest = plan.destPath;
      if (plan.isSameDir) {
        const copyName = await generateCopyName(resolvedDest, plan.name);
        finalDest = path.join(resolvedDest, copyName);
      } else if (await pathExists(finalDest)) {
        if (conflictPolicy === 'skip') {
          continue;
        }
        if (conflictPolicy === 'keepBoth') {
          const copyName = await generateCopyName(resolvedDest, plan.name);
          finalDest = path.join(resolvedDest, copyName);
        } else if (conflictPolicy === 'replace') {
          await fs.rm(finalDest, { recursive: true, force: true });
        }
      }

      await fs.cp(plan.src, finalDest, {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        force: false,
        errorOnExist: true,
      });
      createdPaths.push(finalDest);
    } catch (err) {
      return {
        ok: false,
        error: getFriendlyOpError(err),
        createdPaths,
        ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
      };
    }
  }

  return {
    ok: true,
    createdPaths,
    ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
  };
}

export async function moveItems(
  sourcePaths: string[],
  destDir: string,
  conflictPolicy: ConflictPolicy = 'ask'
): Promise<TransferResult> {
  if (!destDir || destDir === THIS_PC_PATH) {
    return { ok: false, error: 'Cannot move items into This PC.', createdPaths: [] };
  }

  const resolvedDest = path.resolve(destDir);
  try {
    const destStat = await fs.stat(resolvedDest);
    if (!destStat.isDirectory()) {
      return { ok: false, error: 'Destination path is not a folder.', createdPaths: [] };
    }
  } catch (err) {
    return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
  }

  const sources = dedupeResolvedPaths(sourcePaths);
  if (sources.length === 0) {
    return { ok: true, createdPaths: [] };
  }

  interface PlannedMove {
    src: string;
    name: string;
    destPath: string;
  }

  const plans: PlannedMove[] = [];
  const conflicts: FileConflictItem[] = [];

  for (const src of sources) {
    let srcStat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      srcStat = await fs.lstat(src);
    } catch (err) {
      return { ok: false, error: getFriendlyOpError(err), createdPaths: [] };
    }

    if (pathsEqual(path.dirname(src), resolvedDest)) {
      continue;
    }

    const name = path.basename(src);
    const isDirectory = srcStat.isDirectory();
    if (isDirectory && isSameOrDescendant(src, resolvedDest)) {
      return {
        ok: false,
        error: `Cannot move "${name}" into itself or one of its subfolders.`,
        createdPaths: [],
      };
    }

    const destPath = path.join(resolvedDest, name);
    const hasConflict = await pathExists(destPath);
    if (hasConflict && conflictPolicy === 'ask') {
      conflicts.push({ sourcePath: src, destPath, name, isDirectory });
    }

    plans.push({ src, name, destPath });
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      error: 'One or more items already exist in the destination folder.',
      createdPaths: [],
      conflicts,
    };
  }

  const createdPaths: string[] = [];
  const moves: Array<{ fromPath: string; toPath: string }> = [];

  for (const plan of plans) {
    try {
      let finalDest = plan.destPath;
      if (await pathExists(finalDest)) {
        if (conflictPolicy === 'skip') {
          continue;
        }
        if (conflictPolicy === 'keepBoth') {
          const copyName = await generateCopyName(resolvedDest, plan.name);
          finalDest = path.join(resolvedDest, copyName);
        } else if (conflictPolicy === 'replace') {
          await fs.rm(finalDest, { recursive: true, force: true });
        }
      }

      await moveEntry(plan.src, finalDest);
      createdPaths.push(finalDest);
      moves.push({ fromPath: plan.src, toPath: finalDest });
    } catch (err) {
      return {
        ok: false,
        error: getFriendlyOpError(err),
        createdPaths,
        ...(moves.length > 0 ? { undoRecord: { kind: 'move', moves } } : {}),
      };
    }
  }

  return {
    ok: true,
    createdPaths,
    ...(moves.length > 0 ? { undoRecord: { kind: 'move', moves } } : {}),
  };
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

export async function trashItems(targetPaths: string[]): Promise<ActionResult> {
  const targets = dedupeResolvedPaths(targetPaths);
  if (targets.length === 0) {
    return { ok: true };
  }

  const errors: string[] = [];
  for (const target of targets) {
    if (isDriveRoot(target)) {
      errors.push(`Cannot move drive root "${target}" to Trash.`);
      continue;
    }
    try {
      await trashItem(target);
    } catch (err) {
      errors.push(`${path.basename(target)}: ${getFriendlyOpError(err)}`);
    }
  }

  return errors.length > 0 ? { ok: false, error: errors.join('; ') } : { ok: true };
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

export async function undoOperation(record: UndoRecord): Promise<ActionResult> {
  const errors: string[] = [];

  if (record.kind === 'create' || record.kind === 'copy') {
    const targets = record.kind === 'create' ? record.paths : record.createdPaths;
    for (const target of [...targets].reverse()) {
      try {
        await fs.rm(target, { recursive: true, force: true });
      } catch (err) {
        errors.push(`${path.basename(target)}: ${getFriendlyOpError(err)}`);
      }
    }
    return errors.length > 0 ? { ok: false, error: errors.join('; ') } : { ok: true };
  }

  if (record.kind === 'rename') {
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

  if (record.kind === 'move') {
    for (const move of [...record.moves].reverse()) {
      try {
        if (!(await pathExists(move.toPath))) {
          errors.push(`"${path.basename(move.toPath)}" no longer exists.`);
          continue;
        }
        await fs.mkdir(path.dirname(move.fromPath), { recursive: true });
        await moveEntry(move.toPath, move.fromPath);
      } catch (err) {
        errors.push(`${path.basename(move.toPath)}: ${getFriendlyOpError(err)}`);
      }
    }
    return errors.length > 0 ? { ok: false, error: errors.join('; ') } : { ok: true };
  }

  return { ok: false, error: 'Unsupported undo operation.' };
}
