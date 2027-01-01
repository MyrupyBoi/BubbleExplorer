import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARCHIVE_EXTENSION,
  NETWORK_PATH,
  THIS_PC_PATH,
  isVirtualPath,
  type ActionResult,
  type BreadcrumbItem,
  type DirectoryListing,
  type FilePreviewData,
  type FsItem,
  type ItemProperties,
  type KnownFolderEntry,
  type ListDirectoryOptions,
  type OpenFileResult,
  type ResolvedPath,
} from '../shared/types';
import { isHiddenPath, isOnlineOnly, readItems } from './directoryReader';
import { callHelper, hasHelper } from './nativeHelper';
import {
  getNetworkBreadcrumbs,
  getServerRoot,
  getShareLocation,
  listComputers,
  listShares,
} from './networkService';
import {
  getKnownPath,
  openInFileExplorer,
  openPath,
  readFolderShortcut,
  showItemInFolder,
  type KnownPathName,
} from './platformShell';

export const RECYCLE_BIN_PATH = '__RECYCLE_BIN__';

interface RawDriveInfo {
  name?: string;
  label?: string;
  driveType?: string;
  format?: string;
  total?: number;
  free?: number;
}

const DRIVE_COMMAND =
  '[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady } | ForEach-Object { [PSCustomObject]@{ name=$_.Name; label=$_.VolumeLabel; driveType=$_.DriveType.ToString(); format=$_.DriveFormat; total=$_.TotalSize; free=$_.AvailableFreeSpace } } | ConvertTo-Json -Compress';

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const PREVIEW_TEXT_LIMIT_BYTES = 64 * 1024;
const PREVIEW_IMAGE_LIMIT_BYTES = 10 * 1024 * 1024;
const FOLDER_PROPERTIES_ENTRY_LIMIT = 25_000;

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

const KNOWN_FOLDER_DEFS: Array<{
  name: KnownPathName;
  label: string;
  icon: KnownFolderEntry['icon'];
}> = [
  { name: 'home', label: 'Home', icon: 'home' },
  { name: 'desktop', label: 'Desktop', icon: 'desktop' },
  { name: 'downloads', label: 'Downloads', icon: 'downloads' },
  { name: 'documents', label: 'Documents', icon: 'documents' },
  { name: 'pictures', label: 'Pictures', icon: 'pictures' },
  { name: 'music', label: 'Music', icon: 'music' },
  { name: 'videos', label: 'Videos', icon: 'videos' },
];

function formatDriveDisplayName(letter: string, label?: string): string {
  const cleanLetter = letter.replace(/\\+$/, '');
  const trimmedLabel = label?.trim();
  if (trimmedLabel) {
    return `${trimmedLabel} (${cleanLetter})`;
  }
  return `Drive (${cleanLetter})`;
}

async function readStatFsTotals(
  targetPath: string
): Promise<{ totalBytes?: number; freeBytes?: number }> {
  try {
    const stats = await fs.statfs(targetPath);
    return {
      totalBytes: stats.bsize * stats.blocks,
      freeBytes: stats.bsize * stats.bavail,
    };
  } catch {
    return {};
  }
}

interface HelperDrive {
  root: string;
  type: 'fixed' | 'removable' | 'network' | 'optical' | 'ram' | 'unknown';
  ready: boolean;
  label?: string;
  fileSystem?: string;
  total?: number;
  free?: number;
  external?: boolean;
  remotePath?: string | null;
}

const DRIVE_TYPE_LABELS: Record<HelperDrive['type'], string> = {
  fixed: 'Fixed',
  removable: 'Removable',
  network: 'Network',
  optical: 'CD/DVD',
  ram: 'RAM disk',
  unknown: 'Drive',
};

/** Drives that can be unplugged, such as `E:\\`, or null before the first look. */
let ejectableRoots: Set<string> | null = null;

async function queryDrivesViaHelper(): Promise<FsItem[]> {
  const drives = await callHelper<HelperDrive[]>('drives', {}, { timeoutMs: 4000 });
  ejectableRoots = new Set(
    drives.filter((drive) => drive.external || drive.type === 'optical').map((drive) => drive.root)
  );
  return (
    drives
      // Empty card readers and disc drives are left out, like in File Explorer. A network drive that
      // is offline stays, so that opening it can reconnect it.
      .filter((drive) => drive.ready || drive.type === 'network')
      .map((drive) => {
        const letter = drive.root.slice(0, 2);
        const label = drive.label?.trim() || drive.remotePath || '';
        return {
          name: formatDriveDisplayName(letter, label),
          path: drive.root,
          kind: 'drive' as const,
          driveMeta: {
            letter,
            label,
            driveType: drive.ready ? DRIVE_TYPE_LABELS[drive.type] : 'Disconnected',
            format: drive.fileSystem || undefined,
            totalBytes: drive.ready ? drive.total : undefined,
            freeBytes: drive.ready ? drive.free : undefined,
            isEjectable: drive.external || drive.type === 'optical',
            isNetwork: drive.type === 'network',
          },
        };
      })
  );
}

function queryDrivesViaPowerShell(): Promise<FsItem[]> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', DRIVE_COMMAND],
      { windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const trimmed = stdout.trim();
        if (!trimmed) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(trimmed) as RawDriveInfo | RawDriveInfo[];
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const items: FsItem[] = list
            .filter((d) => typeof d.name === 'string' && d.name.length > 0)
            .map((d) => {
              const drivePath = path.resolve(d.name!);
              const letter = drivePath.replace(/\\+$/, '');
              const label = typeof d.label === 'string' ? d.label.trim() : '';
              return {
                name: formatDriveDisplayName(letter, label),
                path: drivePath,
                kind: 'drive' as const,
                driveMeta: {
                  letter,
                  label,
                  driveType: d.driveType ?? 'Fixed',
                  format: d.format,
                  totalBytes: typeof d.total === 'number' ? d.total : undefined,
                  freeBytes: typeof d.free === 'number' ? d.free : undefined,
                },
              };
            })
            .sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
          resolve(items);
        } catch (parseErr) {
          reject(parseErr);
        }
      }
    );
  });
}

async function queryDrivesFallback(): Promise<FsItem[]> {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const results = await Promise.all(
    letters.map(async (ch): Promise<FsItem | null> => {
      const drivePath = `${ch}:\\`;
      try {
        await fs.access(drivePath);
        const { totalBytes, freeBytes } = await readStatFsTotals(drivePath);
        return {
          name: formatDriveDisplayName(`${ch}:`),
          path: drivePath,
          kind: 'drive',
          driveMeta: {
            letter: `${ch}:`,
            label: '',
            driveType: 'Fixed',
            totalBytes,
            freeBytes,
          },
        };
      } catch {
        return null;
      }
    })
  );
  return results.filter((item): item is FsItem => item !== null);
}

async function listPosixRoots(): Promise<FsItem[]> {
  const items: FsItem[] = [];
  const seen = new Set<string>();

  const candidates: Array<{ targetPath: string; label: string; letter: string }> = [];
  try {
    const home = os.homedir();
    if (home) {
      candidates.push({ targetPath: path.resolve(home), label: 'Home', letter: '~' });
    }
  } catch {
    // Ignore missing home directory
  }
  candidates.push({ targetPath: path.sep, label: 'Root', letter: path.sep });

  for (const candidate of candidates) {
    if (seen.has(candidate.targetPath)) continue;
    try {
      const stat = await fs.stat(candidate.targetPath);
      if (!stat.isDirectory()) continue;
      seen.add(candidate.targetPath);
      const { totalBytes, freeBytes } = await readStatFsTotals(candidate.targetPath);
      items.push({
        name: formatDriveDisplayName(candidate.letter, candidate.label),
        path: candidate.targetPath,
        kind: 'drive',
        driveMeta: {
          letter: candidate.letter,
          label: candidate.label,
          driveType: 'Fixed',
          totalBytes,
          freeBytes,
        },
      });
    } catch {
      // Skip inaccessible candidate
    }
  }

  return items;
}

export async function listDrives(): Promise<FsItem[]> {
  if (process.platform === 'win32') {
    try {
      if (hasHelper()) return await queryDrivesViaHelper();
      const items = await queryDrivesViaPowerShell();
      if (items.length > 0) {
        return items;
      }
    } catch {
      // Fall through to filesystem probe fallback
    }
    return queryDrivesFallback();
  }

  return listPosixRoots();
}

/** Drives, shared folders, and places that are no folders at all. None of them can be changed. */
export function isDriveRoot(resolvedPath: string): boolean {
  if (isVirtualPath(resolvedPath)) return true;
  if (!resolvedPath) return false;
  const normalized = path.resolve(resolvedPath);
  const parsed = path.parse(normalized);
  return normalized.toLowerCase() === parsed.root.toLowerCase();
}

export function buildBreadcrumbs(resolvedPath: string): BreadcrumbItem[] {
  const crumbs: BreadcrumbItem[] = [{ label: 'This PC', path: THIS_PC_PATH }];
  if (!resolvedPath || resolvedPath === THIS_PC_PATH) return crumbs;

  if (getShareLocation(resolvedPath)) return getNetworkBreadcrumbs(resolvedPath);
  const parsed = path.parse(resolvedPath);
  const root = parsed.root;
  if (!root) return crumbs;

  const driveLabel = root.replace(/\\+$/, '');
  crumbs.push({ label: driveLabel || root, path: root });

  const relative = resolvedPath.slice(root.length);
  if (!relative) return crumbs;

  const segments = relative.split(path.sep).filter(Boolean);
  let cursor = root;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    crumbs.push({ label: segment, path: cursor });
  }
  return crumbs;
}

function getFriendlyFsError(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM') {
    return 'Access denied — you do not have permission to access this location.';
  }
  if (code === 'ENOENT') {
    return 'This path no longer exists or the drive was disconnected.';
  }
  if (code === 'ENOTDIR') {
    return 'This path is not a folder.';
  }
  return err instanceof Error ? err.message : 'Unable to read this location.';
}

function isDirectory(targetPath: string): Promise<boolean> {
  return fs.stat(targetPath).then(
    (stat) => stat.isDirectory(),
    () => false
  );
}

function extractCreatedMs(stat: { birthtimeMs: number; ctimeMs: number }): number {
  return stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.ctimeMs;
}

/** Lists the computers on the network, or the shared folders of one of them. */
async function listNetworkPlace(server: string | null): Promise<DirectoryListing> {
  const place = {
    path: server ?? NETWORK_PATH,
    displayName: server ? server.slice(2) : 'Network',
    parentPath: server ? NETWORK_PATH : THIS_PC_PATH,
    breadcrumbs: getNetworkBreadcrumbs(server ?? NETWORK_PATH),
  };
  try {
    const items = await (server ? listShares(server) : listComputers());
    return { ...place, items: items.sort((a, b) => nameCollator.compare(a.name, b.name)) };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ...place, items: [], error, ...(server && hasHelper() ? { canSignIn: true } : {}) };
  }
}

export async function listDirectory(
  targetPath: string,
  options: ListDirectoryOptions
): Promise<DirectoryListing> {
  if (!targetPath || targetPath === THIS_PC_PATH) {
    const items = await listDrives();
    return {
      path: THIS_PC_PATH,
      displayName: 'This PC',
      parentPath: null,
      breadcrumbs: [{ label: 'This PC', path: THIS_PC_PATH }],
      items,
    };
  }

  const server = getServerRoot(targetPath);
  if (server || targetPath === NETWORK_PATH) return listNetworkPlace(server);

  const resolved = path.resolve(targetPath);
  const atRoot = isDriveRoot(resolved);
  const share = getShareLocation(resolved);
  const parentPath = !atRoot ? path.dirname(resolved) : share ? share.server : THIS_PC_PATH;
  const displayName = atRoot ? resolved.replace(/\\+$/, '') || resolved : path.basename(resolved);
  const breadcrumbs = buildBreadcrumbs(resolved);

  try {
    const items = (await readItems(resolved)).filter(
      (item) =>
        (options.showHidden || !item.isHidden) && (!options.foldersOnly || item.kind === 'folder')
    );
    items.sort((a, b) =>
      a.kind === b.kind ? nameCollator.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1
    );

    return {
      path: resolved,
      displayName,
      parentPath,
      breadcrumbs,
      items,
    };
  } catch (err) {
    return {
      path: resolved,
      displayName,
      parentPath,
      breadcrumbs,
      items: [],
      error: getFriendlyFsError(err),
      ...(share && hasHelper() ? { canSignIn: true } : {}),
    };
  }
}

/** Opens a file. Folders, and shortcuts to folders, come back in `navigateTo` instead. */
export async function openFileDefault(filePath: string): Promise<OpenFileResult> {
  if (!filePath || isVirtualPath(filePath)) {
    return { ok: false, error: 'Cannot open "This PC" as a file.' };
  }
  const resolved = path.resolve(filePath);
  const folder = (await isDirectory(resolved)) ? resolved : await readFolderShortcut(resolved);
  // Windows would hand a folder to the default file manager, which may be this app.
  if (folder) return { ok: true, navigateTo: folder };
  const errorMessage = await openPath(resolved);
  if (errorMessage) {
    return { ok: false, error: errorMessage };
  }
  return { ok: true };
}

export async function revealInExplorer(targetPath: string): Promise<ActionResult> {
  if (!targetPath || isVirtualPath(targetPath)) {
    return { ok: false, error: 'Select a drive or folder to reveal in File Explorer.' };
  }
  const resolved = path.resolve(targetPath);
  if (isDriveRoot(resolved)) {
    const err =
      process.platform === 'win32' ? await openInFileExplorer(resolved) : await openPath(resolved);
    return err ? { ok: false, error: err } : { ok: true };
  }
  showItemInFolder(resolved);
  return { ok: true };
}

function expandEnvVars(input: string): string {
  return input.replace(/%([^%]+)%/g, (match, rawKey: string) => {
    const targetKey = rawKey.toLowerCase();
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toLowerCase() === targetKey && typeof value === 'string') {
        return value;
      }
    }
    return match;
  });
}

function stripSurroundingQuotes(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/** Places that only File Explorer and Settings can show. */
const WINDOWS_LOCATION = /^(shell:|ms-settings:|::\{|control panel$)/i;

export async function resolvePathInput(rawInput: string): Promise<ResolvedPath> {
  const cleaned = stripSurroundingQuotes(rawInput ?? '');
  if (!cleaned) {
    return { ok: false, error: 'Please enter a folder path.' };
  }

  const lower = cleaned.toLowerCase();
  if (lower === 'this pc' || lower === THIS_PC_PATH.toLowerCase()) {
    return { ok: true, path: THIS_PC_PATH };
  }
  if (lower === 'network' || lower === NETWORK_PATH.toLowerCase()) {
    return { ok: true, path: NETWORK_PATH };
  }
  if (WINDOWS_LOCATION.test(cleaned)) {
    if (process.platform !== 'win32') return { ok: false, error: 'This location needs Windows.' };
    const location = lower === 'control panel' ? 'shell:ControlPanelFolder' : cleaned;
    return spawnDetachedQuiet('explorer.exe', [location]);
  }
  const server = getServerRoot(cleaned);
  if (server) return { ok: true, path: server };

  let expanded = expandEnvVars(cleaned);
  if (expanded === '~') {
    expanded = os.homedir();
  } else if (expanded.startsWith('~/')) {
    expanded = path.join(os.homedir(), expanded.slice(2));
  } else if (expanded.startsWith('~\\')) {
    expanded = path.join(os.homedir(), expanded.slice(2).replace(/\\/g, path.sep));
  }

  if (/^file:\/\//i.test(expanded)) {
    try {
      expanded = fileURLToPath(expanded);
    } catch {
      return { ok: false, error: `This is not a valid file address: ${cleaned}` };
    }
  }

  const resolved = path.resolve(expanded);
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) return { ok: true, filePath: resolved };
    return { ok: true, path: resolved };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    // Opening it shows the reason, with a way to sign in.
    if (getShareLocation(resolved)) return { ok: true, path: resolved };
    if (code === 'ENOENT') {
      return { ok: false, error: `Not found: ${cleaned}` };
    }
    return { ok: false, error: getFriendlyFsError(err) };
  }
}

export async function getKnownFolders(): Promise<KnownFolderEntry[]> {
  const entries: KnownFolderEntry[] = [
    { id: 'this-pc', label: 'This PC', path: THIS_PC_PATH, icon: 'thispc' },
  ];

  for (const def of KNOWN_FOLDER_DEFS) {
    const candidate = getKnownPath(def.name);
    if (!candidate) continue;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isDirectory()) {
        entries.push({
          id: def.name,
          label: def.label,
          path: candidate,
          icon: def.icon,
        });
      }
    } catch {
      // Skip inaccessible known folder
    }
  }

  if (process.platform === 'win32') {
    entries.push({ id: 'network', label: 'Network', path: NETWORK_PATH, icon: 'network' });
  }

  entries.push({
    id: 'recycle-bin',
    label: 'Recycle Bin',
    path: RECYCLE_BIN_PATH,
    icon: 'trash',
  });

  return entries;
}

function spawnDetachedQuiet(command: string, args: string[]): Promise<ActionResult> {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      let settled = false;
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: err.message });
        }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve({ ok: true });
        }
      });
    } catch (err) {
      resolve({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to open Recycle Bin.',
      });
    }
  });
}

export async function openRecycleBin(): Promise<ActionResult> {
  if (process.platform === 'win32') {
    // Avoid platformShell.openPath because it applies path.resolve() to shell: URIs.
    return spawnDetachedQuiet('explorer.exe', ['shell:RecycleBinFolder']);
  }

  const xdgData = process.env.XDG_DATA_HOME?.trim();
  const trashDir = xdgData
    ? path.join(xdgData, 'Trash', 'files')
    : path.join(os.homedir(), '.local', 'share', 'Trash', 'files');

  try {
    const stat = await fs.stat(trashDir);
    if (!stat.isDirectory()) {
      return { ok: false, error: 'Trash folder is not available on this system.' };
    }
    const err = await openPath(trashDir);
    return err ? { ok: false, error: err } : { ok: true };
  } catch {
    return { ok: false, error: 'Trash folder is empty or has not been created yet.' };
  }
}

export async function readFilePreview(
  targetPath: string,
  zipLister?: (p: string) => Promise<Array<{ path: string; sizeBytes: number; isDirectory: boolean }>>
): Promise<FilePreviewData> {
  if (targetPath && targetPath !== THIS_PC_PATH && isVirtualPath(targetPath)) {
    return { ok: true, kind: 'folder' };
  }
  if (!targetPath || targetPath === THIS_PC_PATH) {
    try {
      const drives = await listDrives();
      return { ok: true, kind: 'drive', childCount: drives.length };
    } catch (err) {
      return { ok: false, kind: 'error', error: getFriendlyFsError(err) };
    }
  }

  const resolved = path.resolve(targetPath);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(resolved);
  } catch (err) {
    return { ok: false, kind: 'error', error: getFriendlyFsError(err) };
  }

  if (stat.isDirectory()) {
    try {
      const entries = await fs.readdir(resolved);
      return { ok: true, kind: 'folder', childCount: entries.length };
    } catch (err) {
      return { ok: false, kind: 'error', error: getFriendlyFsError(err) };
    }
  }

  if (await isOnlineOnly(resolved)) {
    return {
      ok: false,
      kind: 'error',
      error: 'This file is only online. Open it to download it.',
    };
  }

  const ext = path.extname(resolved).slice(1).toLowerCase();
  if (ARCHIVE_EXTENSION.test(resolved)) {
    if (!zipLister) {
      return { ok: true, kind: 'archive', archiveEntries: [] };
    }
    try {
      const archiveEntries = await zipLister(resolved);
      return { ok: true, kind: 'archive', archiveEntries };
    } catch (err) {
      return {
        ok: false,
        kind: 'error',
        error: err instanceof Error ? err.message : 'Unable to read this archive.',
      };
    }
  }

  const mimeType = IMAGE_MIME_TYPES[ext];
  if (mimeType) {
    if (stat.size > PREVIEW_IMAGE_LIMIT_BYTES) {
      return {
        ok: false,
        kind: 'error',
        error: 'Image is too large to preview (exceeds 10 MB limit).',
      };
    }
    try {
      const buffer = await fs.readFile(resolved);
      return {
        ok: true,
        kind: 'image',
        mimeType,
        dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
      };
    } catch (err) {
      return { ok: false, kind: 'error', error: getFriendlyFsError(err) };
    }
  }

  if (stat.size === 0) {
    return { ok: true, kind: 'text', text: '', truncated: false };
  }

  const bytesToRead = Math.min(stat.size, PREVIEW_TEXT_LIMIT_BYTES);
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(resolved, 'r');
    const buffer = Buffer.alloc(bytesToRead);
    const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
    const slice = buffer.subarray(0, bytesRead);
    if (slice.includes(0)) {
      return { ok: true, kind: 'binary' };
    }
    return {
      ok: true,
      kind: 'text',
      text: slice.toString('utf8'),
      truncated: stat.size > PREVIEW_TEXT_LIMIT_BYTES,
    };
  } catch (err) {
    return { ok: false, kind: 'error', error: getFriendlyFsError(err) };
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function computeFolderTotals(
  rootDir: string
): Promise<{ sizeBytes: number; fileCount: number; folderCount: number }> {
  let sizeBytes = 0;
  let fileCount = 0;
  let folderCount = 0;
  let scanned = 0;

  const stack: string[] = [rootDir];
  const visitedDirs = new Set<string>();

  try {
    visitedDirs.add(await fs.realpath(rootDir));
  } catch {
    visitedDirs.add(rootDir);
  }

  while (stack.length > 0 && scanned < FOLDER_PROPERTIES_ENTRY_LIMIT) {
    const current = stack.pop()!;
    let dirents;
    try {
      dirents = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (scanned >= FOLDER_PROPERTIES_ENTRY_LIMIT) {
        break;
      }
      scanned += 1;
      const entryPath = path.join(current, dirent.name);

      if (dirent.isSymbolicLink()) {
        // Skip recursing into symlink targets to avoid cycles and double counting
        continue;
      }

      if (dirent.isDirectory()) {
        folderCount += 1;
        try {
          const real = await fs.realpath(entryPath);
          if (!visitedDirs.has(real)) {
            visitedDirs.add(real);
            stack.push(entryPath);
          }
        } catch {
          // Ignore unreadable directory
        }
      } else {
        fileCount += 1;
        try {
          const st = await fs.stat(entryPath);
          sizeBytes += st.size;
        } catch {
          // Ignore unreadable file
        }
      }
    }
  }

  return { sizeBytes, fileCount, folderCount };
}

export async function getItemProperties(
  targetPath: string
): Promise<{ ok: boolean; properties?: ItemProperties; error?: string }> {
  if (!targetPath || isVirtualPath(targetPath)) {
    return { ok: false, error: 'Properties are not available for this location.' };
  }

  const resolved = path.resolve(targetPath);
  let lstat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    lstat = await fs.lstat(resolved);
  } catch (err) {
    return { ok: false, error: getFriendlyFsError(err) };
  }

  const isSymlink = lstat.isSymbolicLink();
  let stat = lstat;
  if (isSymlink) {
    try {
      stat = await fs.stat(resolved);
    } catch {
      // Keep lstat metadata for broken symlinks
    }
  }

  const atRoot = isDriveRoot(resolved);
  const name = atRoot ? resolved.replace(/\\+$/, '') || resolved : path.basename(resolved);
  const isHidden = !atRoot && (await isHiddenPath(resolved));
  const isReadOnly = (stat.mode & 0o222) === 0;
  const createdMs = extractCreatedMs(stat);
  const modifiedMs = stat.mtimeMs;
  const accessedMs = stat.atimeMs;

  if (atRoot) {
    const drives = await listDrives();
    const matched = drives.find(
      (d) => d.path.toLowerCase() === resolved.toLowerCase()
    );
    let driveMeta = matched?.driveMeta;
    if (!driveMeta) {
      const totals = await readStatFsTotals(resolved);
      driveMeta = {
        letter: resolved.replace(/\\+$/, '') || resolved,
        label: '',
        driveType: 'Fixed',
        totalBytes: totals.totalBytes,
        freeBytes: totals.freeBytes,
      };
    }
    const usedBytes =
      typeof driveMeta.totalBytes === 'number' && typeof driveMeta.freeBytes === 'number'
        ? Math.max(0, driveMeta.totalBytes - driveMeta.freeBytes)
        : 0;
    return {
      ok: true,
      properties: {
        name: matched?.name ?? name,
        path: resolved,
        kind: 'drive',
        sizeBytes: usedBytes,
        createdMs,
        modifiedMs,
        accessedMs,
        isReadOnly,
        isHidden,
        isSymlink,
        driveMeta,
      },
    };
  }

  if (stat.isDirectory()) {
    const totals = await computeFolderTotals(resolved);
    return {
      ok: true,
      properties: {
        name,
        path: resolved,
        kind: 'folder',
        sizeBytes: totals.sizeBytes,
        fileCount: totals.fileCount,
        folderCount: totals.folderCount,
        createdMs,
        modifiedMs,
        accessedMs,
        isReadOnly,
        isHidden,
        isSymlink,
      },
    };
  }

  const ext = path.extname(name);
  return {
    ok: true,
    properties: {
      name,
      path: resolved,
      kind: 'file',
      extension: ext ? ext.slice(1).toLowerCase() : undefined,
      sizeBytes: stat.size,
      createdMs,
      modifiedMs,
      accessedMs,
      isReadOnly,
      isHidden,
      isSymlink,
    },
  };
}

export async function computeChecksum(
  filePath: string
): Promise<{ ok: boolean; sha256?: string; error?: string }> {
  if (!filePath || isVirtualPath(filePath)) {
    return { ok: false, error: 'Select a file to compute its checksum.' };
  }

  const resolved = path.resolve(filePath);
  try {
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) {
      return { ok: false, error: 'Cannot compute a SHA-256 checksum for a folder.' };
    }
  } catch (err) {
    return { ok: false, error: getFriendlyFsError(err) };
  }

  return new Promise((resolve) => {
    const hash = createHash('sha256');
    const stream = createReadStream(resolved);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.once('error', (err) => {
      resolve({ ok: false, error: getFriendlyFsError(err) });
    });
    stream.once('end', () => {
      resolve({ ok: true, sha256: hash.digest('hex') });
    });
  });
}

export async function setReadOnly(targetPath: string, readOnly: boolean): Promise<ActionResult> {
  if (!targetPath || isVirtualPath(targetPath)) {
    return { ok: false, error: 'Cannot change read-only attribute for This PC.' };
  }

  const resolved = path.resolve(targetPath);
  try {
    const stat = await fs.stat(resolved);
    const baseMode = stat.mode & 0o777;
    const nextMode = readOnly ? baseMode & ~0o222 : baseMode | 0o200;
    await fs.chmod(resolved, nextMode);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: getFriendlyFsError(err) };
  }
}

export class DirectoryWatcher {
  private watcher: FSWatcher | null = null;
  private activePath: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly debounceMs: number;
  private readonly pollMs: number;

  constructor(debounceMs = 250, pollMs = 3000) {
    this.debounceMs = debounceMs;
    this.pollMs = pollMs;
  }

  get watchedPath(): string | null {
    return this.activePath;
  }

  watch(dirPath: string, onChange: (changedPath: string) => void, isEjectable?: boolean): void {
    this.dispose();

    if (!dirPath || isVirtualPath(dirPath) || dirPath === RECYCLE_BIN_PATH) {
      return;
    }

    const resolved = path.resolve(dirPath);
    const root = path.parse(resolved).root.toUpperCase();
    if (isEjectable ?? ejectableRoots?.has(root)) {
      this.activePath = resolved;
      void this.poll(resolved, onChange);
      return;
    }
    if (ejectableRoots === null && hasHelper()) {
      void listDrives().then(() => {
        if (this.activePath === resolved && ejectableRoots?.has(root)) this.watch(dirPath, onChange);
      });
    }
    try {
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        return;
      }
      const watcher = fsWatch(resolved, { persistent: false }, () => {
        if (this.timer) {
          clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.activePath === resolved) {
            onChange(resolved);
          }
        }, this.debounceMs);
      });
      watcher.once('error', () => {
        this.dispose();
      });
      this.watcher = watcher;
      this.activePath = resolved;
    } catch {
      this.dispose();
    }
  }

  /**
   * Compares the folder's contents now and then. A real watcher keeps the folder open, and Windows
   * would then refuse to eject the drive.
   */
  private async poll(dirPath: string, onChange: (changedPath: string) => void): Promise<void> {
    const look = async (): Promise<string> => {
      const items = await readItems(dirPath).catch(() => null);
      return JSON.stringify(items?.map((item) => [item.name, item.sizeBytes, item.modifiedMs]) ?? null);
    };
    let known = await look();
    const next = (): void => {
      if (this.activePath !== dirPath) return;
      this.timer = setTimeout(() => {
        void look().then((current) => {
          if (this.activePath !== dirPath) return;
          if (current !== known) onChange(dirPath);
          known = current;
          next();
        });
      }, this.pollMs);
      this.timer.unref();
    };
    next();
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // Ignore close errors
      }
      this.watcher = null;
    }
    this.activePath = null;
  }
}
