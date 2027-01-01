import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { shell } from 'electron';
import {
  THIS_PC_PATH,
  type ActionResult,
  type BreadcrumbItem,
  type DirectoryListing,
  type FsItem,
  type ListDirectoryOptions,
} from '../shared/types';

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

function formatDriveDisplayName(letter: string, label?: string): string {
  const cleanLetter = letter.replace(/\\+$/, '');
  const trimmedLabel = label?.trim();
  if (trimmedLabel) {
    return `${trimmedLabel} (${cleanLetter})`;
  }
  return `Drive (${cleanLetter})`;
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
        let totalBytes: number | undefined;
        let freeBytes: number | undefined;
        try {
          const stats = await fs.statfs(drivePath);
          totalBytes = stats.bsize * stats.blocks;
          freeBytes = stats.bsize * stats.bavail;
        } catch {
          // statfs is optional on some Windows virtual/network mounts
        }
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

export async function listDrives(): Promise<FsItem[]> {
  try {
    const items = await queryDrivesViaPowerShell();
    if (items.length > 0) {
      return items;
    }
  } catch {
    // Fall through to filesystem probe fallback
  }
  return queryDrivesFallback();
}

export function isDriveRoot(resolvedPath: string): boolean {
  const normalized = path.resolve(resolvedPath);
  const parsed = path.parse(normalized);
  return normalized.toLowerCase() === parsed.root.toLowerCase();
}

export function buildBreadcrumbs(resolvedPath: string): BreadcrumbItem[] {
  const crumbs: BreadcrumbItem[] = [{ label: 'This PC', path: THIS_PC_PATH }];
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
    return 'Access denied — Windows restricted this folder.';
  }
  if (code === 'ENOENT') {
    return 'This folder no longer exists or the drive was disconnected.';
  }
  if (code === 'ENOTDIR') {
    return 'This path is not a folder.';
  }
  return err instanceof Error ? err.message : 'Unable to read this location.';
}

async function populateFileStats(items: FsItem[]): Promise<void> {
  const files = items.filter((item) => item.kind === 'file');
  if (files.length === 0 || files.length > 200) {
    return;
  }

  const concurrency = 16;
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (file) => {
        try {
          const stat = await fs.stat(file.path);
          file.sizeBytes = stat.size;
          file.modifiedMs = stat.mtimeMs;
        } catch {
          // Ignore individual unreadable files
        }
      })
    );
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

  const resolved = path.resolve(targetPath);
  const atRoot = isDriveRoot(resolved);
  const parentPath = atRoot ? THIS_PC_PATH : path.dirname(resolved);
  const displayName = atRoot ? resolved.replace(/\\+$/, '') : path.basename(resolved);
  const breadcrumbs = buildBreadcrumbs(resolved);

  try {
    const dirents = await fs.readdir(resolved, { withFileTypes: true });
    const items: FsItem[] = [];

    for (const dirent of dirents) {
      const name = dirent.name;
      const isHidden = name.startsWith('.') || name.startsWith('$');
      if (isHidden && !options.showHidden) {
        continue;
      }

      const fullPath = path.join(resolved, name);
      let isDir = dirent.isDirectory();

      if (dirent.isSymbolicLink()) {
        try {
          const stat = await fs.stat(fullPath);
          isDir = stat.isDirectory();
        } catch {
          // Broken symlink — skip silently
          continue;
        }
      }

      if (options.foldersOnly && !isDir) {
        continue;
      }

      if (isDir) {
        items.push({
          name,
          path: fullPath,
          kind: 'folder',
          isHidden,
        });
      } else {
        const ext = path.extname(name);
        items.push({
          name,
          path: fullPath,
          kind: 'file',
          extension: ext ? ext.slice(1).toLowerCase() : undefined,
          isHidden,
        });
      }
    }

    items.sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === 'folder' ? -1 : 1;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    await populateFileStats(items);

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
    };
  }
}

export async function openFileDefault(filePath: string): Promise<ActionResult> {
  if (!filePath || filePath === THIS_PC_PATH) {
    return { ok: false, error: 'Cannot open "This PC" as a file.' };
  }
  const errorMessage = await shell.openPath(path.resolve(filePath));
  if (errorMessage) {
    return { ok: false, error: errorMessage };
  }
  return { ok: true };
}

export async function revealInExplorer(targetPath: string): Promise<ActionResult> {
  if (!targetPath || targetPath === THIS_PC_PATH) {
    return { ok: false, error: 'Select a drive or folder to reveal in File Explorer.' };
  }
  const resolved = path.resolve(targetPath);
  if (isDriveRoot(resolved)) {
    const err = await shell.openPath(resolved);
    return err ? { ok: false, error: err } : { ok: true };
  }
  shell.showItemInFolder(resolved);
  return { ok: true };
}
