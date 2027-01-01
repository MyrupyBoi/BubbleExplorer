import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ConflictPolicy,
  ConflictResolutions,
  FileConflictItem,
  ReplacedItem,
  UndoRecord,
} from '../shared/types';
import { copyFileWithProgress, type CopyProgress } from './fileCopy';
import { BackupBatch } from './replacedBackups';

/**
 * Copy/move engine. Its rules exist so that no file is ever lost:
 * - Folders merge. Nothing in the destination is removed unless a file of the same name replaces it.
 * - A file is written under a temporary name first and swapped in only once it is complete.
 * - Whatever a file replaces is moved to a backup that undo restores, never deleted.
 * - A move removes each source only after that source has arrived.
 */

export type TransferOperation = 'copy' | 'move';
export type ErrorDecision = 'retry' | 'skip' | 'abort' | 'elevate';

export interface TransferContext extends CopyProgress {
  onItem?: (sourcePath: string) => void;
  /** How much there is to do, once that is known. */
  onTotals?: (items: number, bytes: number) => void;
  /** Decides what to do after an item fails. Without it the transfer stops at the first error. */
  onError?: (failure: { path: string; error: unknown }) => Promise<ErrorDecision>;
}

export interface TransferOutcome {
  /** Top-level destination paths that were added or changed. */
  createdPaths: string[];
  undoRecord?: UndoRecord;
  error?: unknown;
  cancelled: boolean;
  skippedCount: number;
  /** Index of the entry from which Windows should continue as administrator. */
  elevateFrom?: number;
}

export class TransferCancelledError extends Error {
  constructor() {
    super('Cancelled.');
    this.name = 'TransferCancelledError';
  }
}

const TEMP_PREFIX = '.~bubble-';
const TRANSIENT_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const WINDOWS_RENAME_RETRY_MS = [40, 120, 300, 700];

export function getErrorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

export async function lstatOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.lstat(targetPath);
  } catch (err) {
    const code = getErrorCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export function pathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isSameOrDescendant(ancestor: string, target: string): boolean {
  const rel = path.relative(path.resolve(ancestor), path.resolve(target));
  return rel === '' || (!/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel));
}

/** Antivirus and indexers briefly lock new files on Windows, so renames there get a few tries. */
export async function renamePatiently(from: string, to: string): Promise<void> {
  const delays = process.platform === 'win32' ? WINDOWS_RENAME_RETRY_MS : [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      if (attempt >= delays.length || !TRANSIENT_CODES.has(getErrorCode(err) ?? '')) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

function splitStemExt(name: string): { stem: string; ext: string } {
  const ext = path.extname(name);
  return !ext || ext === name ? { stem: name, ext: '' } : { stem: name.slice(0, -ext.length), ext };
}

export async function generateCopyName(
  dirPath: string,
  originalName: string,
  existsFn: (candidatePath: string) => Promise<boolean> = async (p) => (await lstatOrNull(p)) !== null
): Promise<string> {
  const { stem, ext } = splitStemExt(originalName);
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = index === 1 ? `${stem} - Copy${ext}` : `${stem} - Copy (${index})${ext}`;
    if (!(await existsFn(path.join(dirPath, candidate)))) return candidate;
  }
  return `${stem} - Copy (${Date.now()})${ext}`;
}

/** True when both sides are folders, so the transfer merges them instead of conflicting. */
async function mergesInto(srcStat: Stats, destPath: string, destStat: Stats): Promise<boolean> {
  if (!srcStat.isDirectory()) return false;
  if (destStat.isDirectory()) return true;
  if (!destStat.isSymbolicLink()) return false;
  return fs.stat(destPath).then(
    (st) => st.isDirectory(),
    () => false
  );
}

/** Lists every file that would collide, looking inside folders that exist on both sides. */
export async function findConflicts(
  srcPath: string,
  destPath: string,
  displayPath = path.basename(srcPath)
): Promise<FileConflictItem[]> {
  const destStat = await lstatOrNull(destPath);
  if (!destStat) return [];
  const srcStat = await fs.lstat(srcPath);
  if (await mergesInto(srcStat, destPath, destStat)) {
    const nested: FileConflictItem[] = [];
    for (const name of await fs.readdir(srcPath)) {
      nested.push(
        ...(await findConflicts(
          path.join(srcPath, name),
          path.join(destPath, name),
          path.join(displayPath, name)
        ))
      );
    }
    return nested;
  }
  const isDirectory = srcStat.isDirectory();
  return [
    {
      sourcePath: srcPath,
      destPath,
      name: path.basename(destPath),
      displayPath,
      isDirectory,
      canReplace: !isDirectory && !destStat.isDirectory(),
      sourceSizeBytes: isDirectory ? undefined : srcStat.size,
      sourceModifiedMs: srcStat.mtimeMs,
      destSizeBytes: destStat.isDirectory() ? undefined : destStat.size,
      destModifiedMs: destStat.mtimeMs,
    },
  ];
}

async function copySymlink(src: string, dest: string): Promise<void> {
  const target = await fs.readlink(src);
  let type: 'junction' | 'file' | undefined;
  if (process.platform === 'win32') {
    // Junctions need no special privilege, unlike directory symlinks.
    type = await fs.stat(src).then(
      (st) => (st.isDirectory() ? 'junction' : 'file'),
      () => 'file' as const
    );
  }
  await fs.symlink(target, dest, type);
}

interface EntryResult {
  finalPath: string;
  /** Something was added or changed at the destination. */
  changed: boolean;
  /** Nothing was skipped, so a move may remove the source folder. */
  complete: boolean;
}

class TransferRun {
  readonly created: string[] = [];
  readonly moves: Array<{ fromPath: string; toPath: string }> = [];
  readonly replaced: ReplacedItem[] = [];
  readonly createdDirs: string[] = [];
  readonly removedDirs: string[] = [];
  skippedCount = 0;

  /** Entries this run produced. They are never replaced by a later source of the same name. */
  private readonly produced = new Set<string>();
  private readonly backups: BackupBatch;
  private readonly resolutions = new Map<string, ConflictPolicy>();

  constructor(
    private readonly operation: TransferOperation,
    private readonly destRoot: string,
    private readonly policy: ConflictPolicy,
    resolutions: ConflictResolutions,
    private readonly ctx: TransferContext
  ) {
    this.backups = new BackupBatch(destRoot);
    for (const [destPath, choice] of Object.entries(resolutions)) {
      this.resolutions.set(pathKey(destPath), choice);
    }
  }

  private checkCancelled(): void {
    if (this.ctx.signal?.aborted) throw new TransferCancelledError();
  }

  private isOwnOutput(destPath: string): boolean {
    let current = path.resolve(destPath);
    while (isSameOrDescendant(this.destRoot, current) && pathKey(current) !== pathKey(this.destRoot)) {
      if (this.produced.has(pathKey(current))) return true;
      current = path.dirname(current);
    }
    return false;
  }

  /** Transfers one source, applying the retry/skip decision when it fails. */
  async transfer(src: string, dest: string, recordCreated = true): Promise<EntryResult> {
    for (;;) {
      await this.ctx.checkpoint?.();
      this.checkCancelled();
      try {
        return await this.transferOnce(src, dest, recordCreated);
      } catch (error) {
        if (error instanceof TransferCancelledError || error instanceof AbortedByError) throw error;
        // Cancelling stops a copy in the middle, which looks like a failure.
        this.checkCancelled();
        const decision = (await this.ctx.onError?.({ path: src, error })) ?? 'abort';
        if (decision === 'retry') continue;
        if (decision === 'skip') {
          this.skippedCount += 1;
          return { finalPath: dest, changed: false, complete: false };
        }
        throw new AbortedByError(error, decision === 'elevate');
      }
    }
  }

  private async transferOnce(src: string, dest: string, recordCreated: boolean): Promise<EntryResult> {
    const srcStat = await fs.lstat(src);
    const destStat = await lstatOrNull(dest);
    if (!destStat) return this.place(src, srcStat, dest, recordCreated);
    if (await mergesInto(srcStat, dest, destStat)) return this.merge(src, dest);

    const choice: ConflictPolicy = this.isOwnOutput(dest)
      ? 'keepBoth'
      : (this.resolutions.get(pathKey(dest)) ?? this.policy);
    if (choice === 'skip') {
      this.skippedCount += 1;
      return { finalPath: dest, changed: false, complete: false };
    }
    if (choice === 'keepBoth') {
      const dir = path.dirname(dest);
      const copyName = await generateCopyName(dir, path.basename(dest));
      // A folder this run created is undone as a whole, but a renamed file in a merge is not.
      return this.place(src, srcStat, path.join(dir, copyName), recordCreated);
    }
    if (choice === 'ask') {
      throw Object.assign(new Error(`"${path.basename(dest)}" already exists.`), { code: 'EEXIST' });
    }
    await this.replace(src, srcStat, dest, destStat);
    return { finalPath: dest, changed: true, complete: true };
  }

  /** Puts `src` at a free destination. */
  private async place(
    src: string,
    srcStat: Stats,
    dest: string,
    recordCreated: boolean
  ): Promise<EntryResult> {
    this.ctx.onItem?.(src);
    if (this.operation === 'move') {
      try {
        await renamePatiently(src, dest);
        this.produced.add(pathKey(dest));
        this.moves.push({ fromPath: src, toPath: dest });
        this.ctx.onBytes?.(srcStat.isFile() ? srcStat.size : 0);
        return { finalPath: dest, changed: true, complete: true };
      } catch (err) {
        if (getErrorCode(err) !== 'EXDEV') throw err;
      }
    }

    if (srcStat.isDirectory()) return this.placeFolder(src, srcStat, dest, recordCreated);

    const staged = await this.stage(src, srcStat, path.dirname(dest));
    try {
      if (await lstatOrNull(dest)) {
        throw Object.assign(new Error(`"${path.basename(dest)}" already exists.`), { code: 'EEXIST' });
      }
      await renamePatiently(staged, dest);
    } catch (err) {
      await fs.rm(staged, { force: true }).catch(() => {});
      throw err;
    }
    if (this.operation === 'move') await this.removeMovedSource(src, dest);
    this.produced.add(pathKey(dest));
    if (this.operation === 'move') {
      this.moves.push({ fromPath: src, toPath: dest });
    } else if (recordCreated) {
      this.created.push(dest);
    }
    return { finalPath: dest, changed: true, complete: true };
  }

  private async placeFolder(
    src: string,
    srcStat: Stats,
    dest: string,
    recordCreated: boolean
  ): Promise<EntryResult> {
    const names = await fs.readdir(src);
    await fs.mkdir(dest);
    this.produced.add(pathKey(dest));
    if (this.operation === 'move') this.createdDirs.push(dest);
    else if (recordCreated) this.created.push(dest);

    const movesBefore = this.moves.length;
    const dirsBefore = this.createdDirs.length - 1;
    let complete = true;
    for (const name of names) {
      const result = await this.transfer(path.join(src, name), path.join(dest, name), false);
      complete = complete && result.complete;
    }
    await fs.utimes(dest, srcStat.atime, srcStat.mtime).catch(() => {});

    if (this.operation === 'move' && complete && (await this.removeEmptySource(src))) {
      // The whole folder arrived: undo it as one move instead of one per file.
      this.moves.length = movesBefore;
      this.createdDirs.length = dirsBefore;
      this.moves.push({ fromPath: src, toPath: dest });
    }
    return { finalPath: dest, changed: true, complete };
  }

  private async merge(src: string, dest: string): Promise<EntryResult> {
    let changed = false;
    let complete = true;
    const ownFolder = this.isOwnOutput(dest);
    for (const name of await fs.readdir(src)) {
      const result = await this.transfer(path.join(src, name), path.join(dest, name), !ownFolder);
      changed = changed || result.changed;
      complete = complete && result.complete;
    }
    if (this.operation === 'move' && complete && (await this.removeEmptySource(src))) {
      this.removedDirs.push(src);
      changed = true;
    }
    return { finalPath: dest, changed, complete };
  }

  private async replace(src: string, srcStat: Stats, dest: string, destStat: Stats): Promise<void> {
    const name = path.basename(dest);
    if (srcStat.isDirectory() || destStat.isDirectory()) {
      throw new Error(`"${name}" can't be replaced: one of the two is a folder and the other is a file.`);
    }
    if (srcStat.ino !== 0 && srcStat.ino === destStat.ino && srcStat.dev === destStat.dev) {
      throw new Error(`"${name}" is the same file in both places.`);
    }
    this.ctx.onItem?.(src);

    const stagingDir = path.dirname(dest);
    let incoming = src;
    if (this.operation === 'copy') incoming = await this.stage(src, srcStat, stagingDir);
    for (;;) {
      const backupPath = await this.backups.stash(dest).catch(async (err: unknown) => {
        if (incoming !== src) await fs.rm(incoming, { force: true }).catch(() => {});
        throw err;
      });
      try {
        await renamePatiently(incoming, dest);
        if (this.operation === 'move' && incoming !== src) await this.removeMovedSource(src, dest);
        this.replaced.push({ originalPath: dest, backupPath });
        break;
      } catch (err) {
        try {
          await renamePatiently(backupPath, dest);
        } catch {
          // Still recoverable: undo knows where the original is.
          this.replaced.push({ originalPath: dest, backupPath });
          throw err;
        }
        if (incoming === src && getErrorCode(err) === 'EXDEV') {
          incoming = await this.stage(src, srcStat, stagingDir);
          continue;
        }
        if (incoming !== src) await fs.rm(incoming, { force: true }).catch(() => {});
        throw err;
      }
    }

    this.produced.add(pathKey(dest));
    if (this.operation === 'copy') {
      this.created.push(dest);
      return;
    }
    this.moves.push({ fromPath: src, toPath: dest });
    if (incoming === src) this.ctx.onBytes?.(srcStat.size);
  }

  /** Copies a file or link to a temporary name beside its destination. */
  private async stage(src: string, srcStat: Stats, destDir: string): Promise<string> {
    const staged = path.join(destDir, `${TEMP_PREFIX}${Math.random().toString(36).slice(2, 10)}.tmp`);
    try {
      if (srcStat.isSymbolicLink()) {
        await copySymlink(src, staged);
      } else {
        await copyFileWithProgress(src, staged, srcStat.size, this.ctx);
        if (process.platform !== 'win32') {
          // Windows copies timestamps itself, and refuses to set them on read-only files.
          await fs.utimes(staged, srcStat.atime, srcStat.mtime).catch(() => {});
        }
      }
      return staged;
    } catch (err) {
      await fs.rm(staged, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Finishes a cross-volume move. If the source can't be removed, the new copy is withdrawn. */
  private async removeMovedSource(src: string, arrivedAt: string): Promise<void> {
    try {
      await fs.rm(src, { force: true });
    } catch (err) {
      await fs.rm(arrivedAt, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Never recursive: a file added to the folder during the move must survive. */
  private async removeEmptySource(src: string): Promise<boolean> {
    return fs.rmdir(src).then(
      () => true,
      () => false
    );
  }

  undoRecord(): UndoRecord | undefined {
    const replaced = this.replaced.length > 0 ? { replaced: [...this.replaced] } : {};
    if (this.operation === 'copy') {
      if (this.created.length === 0 && this.replaced.length === 0) return undefined;
      return { kind: 'copy', createdPaths: [...this.created], ...replaced };
    }
    if (this.moves.length + this.removedDirs.length + this.replaced.length === 0) return undefined;
    return {
      kind: 'move',
      moves: [...this.moves],
      ...replaced,
      ...(this.createdDirs.length > 0 ? { createdDirs: [...this.createdDirs] } : {}),
      ...(this.removedDirs.length > 0 ? { removedDirs: [...this.removedDirs] } : {}),
    };
  }
}

/** Carries the original error out of nested folders without asking about it again at each level. */
class AbortedByError extends Error {
  constructor(
    readonly original: unknown,
    readonly elevate: boolean
  ) {
    super('Aborted.');
  }
}

export async function runTransfer(
  operation: TransferOperation,
  entries: Array<{ src: string; dest: string }>,
  destRoot: string,
  policy: ConflictPolicy,
  resolutions: ConflictResolutions = {},
  ctx: TransferContext = {}
): Promise<TransferOutcome> {
  const run = new TransferRun(operation, destRoot, policy, resolutions, ctx);
  const createdPaths: string[] = [];
  let error: unknown;
  let cancelled = false;
  let elevateFrom: number | undefined;
  for (const [index, entry] of entries.entries()) {
    const recordsBefore = run.created.length + run.moves.length;
    try {
      const result = await run.transfer(entry.src, entry.dest);
      if (result.changed) createdPaths.push(result.finalPath);
    } catch (err) {
      if (run.created.length + run.moves.length > recordsBefore) createdPaths.push(entry.dest);
      if (err instanceof TransferCancelledError) cancelled = true;
      else if (err instanceof AbortedByError && err.elevate) elevateFrom = index;
      else error = err instanceof AbortedByError ? err.original : err;
      break;
    }
  }
  return {
    createdPaths,
    undoRecord: run.undoRecord(),
    error,
    cancelled,
    skippedCount: run.skippedCount,
    ...(elevateFrom === undefined ? {} : { elevateFrom }),
  };
}

/** Moves one item to a free path, across volumes if needed. Throws if it does not fully arrive. */
export async function moveToFreePath(
  src: string,
  dest: string,
  ctx: TransferContext = {}
): Promise<void> {
  const outcome = await runTransfer('move', [{ src, dest }], path.dirname(dest), 'ask', {}, ctx);
  if (outcome.cancelled) throw new TransferCancelledError();
  if (outcome.error) throw outcome.error;
}

/** Counts the files and bytes below `paths`. Stops quietly at what it can't read. */
export async function measure(
  paths: string[],
  signal?: AbortSignal
): Promise<{ items: number; bytes: number }> {
  const total = { items: 0, bytes: 0 };
  const pending = [...paths];
  const visit = async (): Promise<void> => {
    for (let next = pending.pop(); next !== undefined && !signal?.aborted; next = pending.pop()) {
      const current = next;
      const stat = await lstatOrNull(current).catch(() => null);
      if (!stat) continue;
      total.items += 1;
      if (stat.isFile()) total.bytes += stat.size;
      if (stat.isDirectory()) {
        const names = await fs.readdir(current).catch(() => [] as string[]);
        for (const name of names) pending.push(path.join(current, name));
      }
    }
  };
  while (pending.length > 0 && !signal?.aborted) {
    await Promise.all(Array.from({ length: 8 }, visit));
  }
  return total;
}
