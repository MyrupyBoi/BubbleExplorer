import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { callIsolatedHelper, errnoFor, hasHelper, type HelperCallOptions } from './nativeHelper';

export type KnownPathName =
  | 'home'
  | 'desktop'
  | 'documents'
  | 'downloads'
  | 'pictures'
  | 'music'
  | 'videos';

interface ElectronImageLike {
  isEmpty: () => boolean;
  toDataURL: () => string;
}

interface ElectronAppLike {
  getPath: (name: string) => string;
  getFileIcon: (targetPath: string, options: { size: 'large' }) => Promise<ElectronImageLike>;
}

interface ElectronShellLike {
  openPath: (targetPath: string) => Promise<string>;
  showItemInFolder: (targetPath: string) => void;
  trashItem: (targetPath: string) => Promise<void>;
  readShortcutLink?: (shortcutPath: string) => { target: string };
  writeShortcutLink?: (shortcutPath: string, operation: 'create', options: { target: string; cwd?: string }) => boolean;
}

interface ElectronClipboardLike {
  writeText: (text: string) => Promise<void>;
  readText: () => Promise<string>;
  has: (mimeType: string) => Promise<boolean>;
  read: () => Promise<Array<{ types: string[]; getType: (mimeType: string) => Promise<Blob | string> }>>;
}

interface ElectronMainModule {
  app?: ElectronAppLike;
  shell?: ElectronShellLike;
  clipboard?: ElectronClipboardLike;
  nativeImage?: {
    createThumbnailFromPath: (
      targetPath: string,
      size: { width: number; height: number }
    ) => Promise<ElectronImageLike>;
  };
}

const KNOWN_SUBFOLDERS: Record<Exclude<KnownPathName, 'home'>, string> = {
  desktop: 'Desktop',
  documents: 'Documents',
  downloads: 'Downloads',
  pictures: 'Pictures',
  music: 'Music',
  videos: 'Videos',
};

let fallbackClipboardText = '';

/**
 * Safely resolves Electron main-process APIs at runtime.
 * In plain Node.js, Vitest, or Vite, `require('electron')` resolves to the binary
 * path string rather than an API object, so top-level ES imports must be avoided.
 */
function getElectronMain(): ElectronMainModule | null {
  // Outside Electron, just requiring the package can download the whole Electron binary.
  if (!process.versions.electron) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded: unknown = require('electron');
    if (typeof loaded === 'object' && loaded !== null) {
      const mod = loaded as ElectronMainModule;
      if (mod.app && typeof mod.app.getPath === 'function') {
        return mod;
      }
    }
  } catch {
    // Not running inside Electron main process
  }
  return null;
}

const toDataUrl = (image: ElectronImageLike | undefined): string | null =>
  image && !image.isEmpty() ? image.toDataURL() : null;

/** Only Windows is asked, which caches thumbnails and knows many formats. */
export async function createThumbnail(filePath: string, size: number): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  const images = getElectronMain()?.nativeImage;
  return toDataUrl(await images?.createThumbnailFromPath(filePath, { width: size, height: size }));
}

export async function readFileIcon(filePath: string): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  return toDataUrl(await getElectronMain()?.app?.getFileIcon(filePath, { size: 'large' }));
}

/** Returns true when executing inside the Electron main process. */
export function isElectronMainProcess(): boolean {
  return getElectronMain() !== null;
}

/**
 * Returns the persistent userData directory.
 * Uses Electron's `app.getPath('userData')` when available, otherwise falls back
 * to a platform-appropriate config directory or OS temp directory.
 */
export function getUserDataPath(): string {
  const electron = getElectronMain();
  if (electron?.app) {
    try {
      return electron.app.getPath('userData');
    } catch {
      // Fall through to Node fallback
    }
  }

  if (process.platform === 'win32' && process.env.APPDATA) {
    return path.join(process.env.APPDATA, 'BubbleExplorer');
  }

  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    return path.join(xdgConfig, 'BubbleExplorer');
  }

  try {
    const home = os.homedir();
    if (home) {
      return path.join(home, '.config', 'BubbleExplorer');
    }
  } catch {
    // Fall through to temp directory
  }

  return path.join(os.tmpdir(), 'bubble-explorer');
}

/**
 * Resolves a standard OS user directory (`home`, `desktop`, `downloads`, etc.).
 * Returns `null` if the directory cannot be determined or does not exist.
 */
export function getKnownPath(name: KnownPathName): string | null {
  const electron = getElectronMain();
  if (electron?.app) {
    try {
      const resolved = electron.app.getPath(name);
      if (resolved && fs.existsSync(resolved)) {
        return resolved;
      }
    } catch {
      // Fall through to homedir probe
    }
  }

  let home = '';
  try {
    home = os.homedir();
  } catch {
    return null;
  }
  if (!home) return null;

  if (name === 'home') {
    return fs.existsSync(home) ? home : null;
  }

  const candidate = path.join(home, KNOWN_SUBFOLDERS[name]);
  return fs.existsSync(candidate) ? candidate : null;
}

function spawnDetachedQuiet(command: string, args: string[], verbatim = false): Promise<string> {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
      });
      let settled = false;
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          resolve(err.message);
        }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve('');
        }
      });
    } catch (err) {
      resolve(err instanceof Error ? err.message : 'Unable to launch system handler.');
    }
  });
}

/**
 * Opens a file or folder with the OS default application.
 * Matches Electron `shell.openPath`: resolves to `""` on success, or an error string.
 */
export async function openPath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  const electron = getElectronMain();
  if (electron?.shell && typeof electron.shell.openPath === 'function') {
    return electron.shell.openPath(resolved);
  }

  try {
    await fsp.access(resolved);
  } catch (err) {
    return err instanceof Error ? err.message : 'Target path does not exist.';
  }

  if (process.platform === 'win32') {
    return spawnDetachedQuiet('cmd.exe', ['/c', 'start', '', resolved]);
  }
  if (process.platform === 'darwin') {
    return spawnDetachedQuiet('open', [resolved]);
  }
  return spawnDetachedQuiet('xdg-open', [resolved]);
}

/**
 * Starts File Explorer itself. `openPath` and Electron's `showItemInFolder` go through the default
 * file manager, which is BubbleExplorer once the user has made it the default.
 * `"` can't appear in a Windows path, so quoting the target is always safe.
 */
export function openInFileExplorer(target: string, select = false): Promise<string> {
  const explorer = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
  return spawnDetachedQuiet(explorer, [`${select ? '/select,' : ''}"${target}"`], true);
}

export function writeShortcutLink(linkPath: string, target: string): void {
  const write = getElectronMain()?.shell?.writeShortcutLink;
  if (!write) throw new Error('Shortcuts need the desktop app.');
  if (!write(linkPath, 'create', { target, cwd: path.dirname(target) })) {
    throw new Error(`Windows could not create "${path.basename(linkPath)}".`);
  }
}

/** The folder a `.lnk` shortcut points to, or `null` for other files and broken shortcuts. */
export async function readFolderShortcut(filePath: string): Promise<string | null> {
  if (process.platform !== 'win32' || path.extname(filePath).toLowerCase() !== '.lnk') return null;
  try {
    const target = getElectronMain()?.shell?.readShortcutLink?.(filePath).target;
    return target && (await fsp.stat(target)).isDirectory() ? path.resolve(target) : null;
  } catch {
    return null;
  }
}

/**
 * Reveals an item inside the native OS file manager without throwing in Node environments.
 */
export function showItemInFolder(targetPath: string): void {
  const resolved = path.resolve(targetPath);
  if (process.platform === 'win32') {
    void openInFileExplorer(resolved, true);
    return;
  }
  const electron = getElectronMain();
  if (electron?.shell && typeof electron.shell.showItemInFolder === 'function') {
    electron.shell.showItemInFolder(resolved);
    return;
  }

  if (process.platform === 'darwin') {
    void spawnDetachedQuiet('open', ['-R', resolved]);
  } else {
    void spawnDetachedQuiet('xdg-open', [path.dirname(resolved)]);
  }
}

function resolveNodeTrashDir(): string {
  const xdgData = process.env.XDG_DATA_HOME?.trim();
  if (xdgData) {
    return path.join(xdgData, 'Trash', 'files');
  }
  try {
    const home = os.homedir();
    if (home) {
      return path.join(home, '.local', 'share', 'Trash', 'files');
    }
  } catch {
    // Fall through to temp trash
  }
  return path.join(os.tmpdir(), 'bubble-explorer-trash');
}

function splitNameAndExt(fileName: string): { base: string; ext: string } {
  const ext = path.extname(fileName);
  if (!ext || ext === fileName) {
    return { base: fileName, ext: '' };
  }
  return { base: fileName.slice(0, -ext.length), ext };
}

function pickUniqueTrashDestination(trashDir: string, originalName: string): string {
  let candidate = path.join(trashDir, originalName);
  if (!fs.existsSync(candidate)) {
    return candidate;
  }
  const { base, ext } = splitNameAndExt(originalName);
  const stamp = Date.now();
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(trashDir, `${base}-${stamp}-${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

async function moveAcrossDevices(src: string, dest: string): Promise<void> {
  await fsp.cp(src, dest, { recursive: true, force: false, errorOnExist: true });
  await fsp.rm(src, { recursive: true, force: true });
}

export interface TrashOutcome {
  path: string;
  /** `notRecyclable`: there is no Recycle Bin for this item, so it was left alone. */
  status: 'trashed' | 'notRecyclable' | 'failed' | 'cancelled';
  /** Where the item is now. Missing when the OS does not say. */
  trashedPath?: string | null;
  error?: string;
  /** Like the `code` of a Node error. */
  code?: string;
}

/**
 * Moves items to the Recycle Bin, and never erases one that can't go there.
 * Without the native helper this uses Electron, which can't say where the items ended up. In plain
 * Node it moves them to `$XDG_DATA_HOME/Trash/files` or a temporary folder.
 */
export async function trashPaths(
  targetPaths: string[],
  options: HelperCallOptions = {}
): Promise<TrashOutcome[]> {
  const resolved = targetPaths.map((target) => path.resolve(target));
  if (hasHelper()) {
    type Row = Omit<TrashOutcome, 'code'> & { code?: number | null };
    const rows = await callIsolatedHelper<Row[]>('trash', { paths: resolved }, options);
    return rows.map(({ code, ...row }) => ({ ...row, code: errnoFor(code) }));
  }
  const outcomes: TrashOutcome[] = [];
  for (const target of resolved) {
    if (options.signal?.aborted) {
      outcomes.push({ path: target, status: 'cancelled' });
      continue;
    }
    try {
      outcomes.push({ path: target, status: 'trashed', trashedPath: await trashWithoutHelper(target) });
    } catch (err) {
      outcomes.push({
        path: target,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
        code: (err as NodeJS.ErrnoException | undefined)?.code,
      });
    }
  }
  return outcomes;
}

/** Moves one item to the Recycle Bin. Throws if it is still where it was. */
export async function trashItem(targetPath: string): Promise<string | null> {
  const [outcome] = await trashPaths([targetPath]);
  if (outcome.status === 'trashed') return outcome.trashedPath ?? null;
  throw new Error(outcome.error ?? 'There is no Recycle Bin for this location.');
}

/** Notes the original location next to the item, like other Linux programs do. */
async function noteTrashedItem(originalPath: string, trashedPath: string): Promise<void> {
  const filesDir = path.dirname(trashedPath);
  if (path.basename(filesDir) !== 'files') return;
  const infoDir = path.join(filesDir, '..', 'info');
  const now = new Date();
  const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  await fsp.mkdir(infoDir, { recursive: true });
  await fsp.writeFile(
    path.join(infoDir, `${path.basename(trashedPath)}.trashinfo`),
    `[Trash Info]\nPath=${encodeURI(originalPath)}\nDeletionDate=${localTime.slice(0, 19)}\n`
  );
}

async function trashWithoutHelper(resolved: string): Promise<string | null> {
  const electron = getElectronMain();
  if (electron?.shell && typeof electron.shell.trashItem === 'function') {
    await electron.shell.trashItem(resolved);
    return null;
  }

  await fsp.lstat(resolved);

  const primaryTrashDir = resolveNodeTrashDir();
  const fallbackTrashDir = path.join(os.tmpdir(), 'bubble-explorer-trash');
  const originalName = path.basename(resolved);

  const attemptMoveInto = async (trashDir: string): Promise<string> => {
    await fsp.mkdir(trashDir, { recursive: true });
    const destination = pickUniqueTrashDestination(trashDir, originalName);
    try {
      await fsp.rename(resolved, destination);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'EXDEV') {
        await moveAcrossDevices(resolved, destination);
      } else {
        throw err;
      }
    }
    await noteTrashedItem(resolved, destination).catch(() => {});
    return destination;
  };

  try {
    return await attemptMoveInto(primaryTrashDir);
  } catch (err) {
    if (primaryTrashDir === fallbackTrashDir) {
      throw err;
    }
    return attemptMoveInto(fallbackTrashDir);
  }
}

/**
 * Writes text to the system clipboard in Electron, or stores it in memory in Node fallback.
 */
export async function writeClipboardText(text: string): Promise<void> {
  fallbackClipboardText = text;
  const electron = getElectronMain();
  if (electron?.clipboard && typeof electron.clipboard.writeText === 'function') {
    await electron.clipboard.writeText(text);
  }
}

/**
 * Reads text from the system clipboard in Electron, or returns the last in-memory value in Node.
 */
export async function readClipboardText(): Promise<string> {
  const electron = getElectronMain();
  if (electron?.clipboard && typeof electron.clipboard.readText === 'function') {
    return electron.clipboard.readText();
  }
  return fallbackClipboardText;
}

export async function hasClipboardImage(): Promise<boolean> {
  return (await getElectronMain()?.clipboard?.has('image/png')) ?? false;
}

/** The picture on the clipboard as PNG, or `null`. */
export async function readClipboardImage(): Promise<Uint8Array | null> {
  for (const item of (await getElectronMain()?.clipboard?.read()) ?? []) {
    if (!item.types.includes('image/png')) continue;
    const image = await item.getType('image/png');
    if (typeof image !== 'string' && image.size > 0) return new Uint8Array(await image.arrayBuffer());
  }
  return null;
}
