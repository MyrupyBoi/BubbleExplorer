import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { THIS_PC_PATH, type TransferResult } from '../shared/types';

const SIG_LOCAL_HEADER = 0x04034b50;
const SIG_CENTRAL_HEADER = 0x02014b50;
const SIG_END_OF_CENTRAL = 0x06054b50;

const ZIP_VERSION_MADE_BY_UNIX = 0x0314; // Unix (3), spec 2.0 (20)
const ZIP_VERSION_NEEDED = 20;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;

const DOS_DIR_ATTR = 0x10;
const UNIX_DIR_MODE = 0o040755;
const UNIX_FILE_MODE = 0o100644;

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const MAX_EOCD_SEARCH = 22 + 0xffff;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

/** Computes standard IEEE 802.3 CRC-32 checksum as an unsigned 32-bit integer. */
export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInfo {
  path: string;
  sizeBytes: number;
  isDirectory: boolean;
}

interface PendingZipEntry {
  archivePath: string;
  sourcePath: string;
  isDirectory: boolean;
  mtime: Date;
}

interface WrittenCentralEntry {
  nameBytes: Buffer;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttrs: number;
  localHeaderOffset: number;
}

interface ParsedCentralEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttrs: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const rawYear = date.getFullYear();
  const year = Math.min(2107, Math.max(1980, rawYear));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function toArchivePath(relPath: string, isDirectory: boolean): string {
  const posix = relPath.split(path.sep).join('/').replace(/^\/+/, '');
  if (!isDirectory) return posix;
  return posix.endsWith('/') ? posix : `${posix}/`;
}

function pathExists(targetPath: string): boolean {
  try {
    fs.accessSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function deriveCollisionSafePath(basePath: string, isDirectory: boolean): string {
  if (!pathExists(basePath)) {
    return basePath;
  }
  const dir = path.dirname(basePath);
  const baseName = path.basename(basePath);
  const ext = isDirectory ? '' : path.extname(baseName);
  const stem = ext && ext !== baseName ? baseName.slice(0, -ext.length) : baseName;
  const effectiveExt = ext && ext !== baseName ? ext : '';

  let counter = 2;
  while (true) {
    const candidate = path.join(dir, `${stem} (${counter})${effectiveExt}`);
    if (!pathExists(candidate)) {
      return candidate;
    }
    counter += 1;
  }
}

function deriveDefaultZipPath(sourcePaths: string[]): string {
  const firstResolved = path.resolve(sourcePaths[0]);
  const parentDir = path.dirname(firstResolved);
  if (sourcePaths.length > 1) {
    return deriveCollisionSafePath(path.join(parentDir, 'Archive.zip'), false);
  }

  let isDir = false;
  try {
    isDir = fs.statSync(firstResolved).isDirectory();
  } catch {
    isDir = false;
  }

  const baseName = path.basename(firstResolved);
  let stem = baseName;
  if (!isDir) {
    const ext = path.extname(baseName);
    if (ext && ext !== baseName) {
      stem = baseName.slice(0, -ext.length);
    }
  }
  if (!stem) {
    stem = 'Archive';
  }
  return deriveCollisionSafePath(path.join(parentDir, `${stem}.zip`), false);
}

async function collectEntriesForSource(
  sourcePath: string,
  archivePrefix: string,
  destZipPath: string,
  out: PendingZipEntry[],
  visitedDirs: Set<string>
): Promise<void> {
  const resolvedSource = path.resolve(sourcePath);
  if (resolvedSource === destZipPath) {
    return;
  }

  const lstat = await fsp.lstat(resolvedSource);
  if (lstat.isSymbolicLink()) {
    return;
  }

  if (lstat.isDirectory()) {
    let realKey = resolvedSource;
    try {
      realKey = await fsp.realpath(resolvedSource);
    } catch {
      return;
    }
    if (visitedDirs.has(realKey)) {
      return;
    }
    visitedDirs.add(realKey);

    out.push({
      archivePath: toArchivePath(archivePrefix, true),
      sourcePath: resolvedSource,
      isDirectory: true,
      mtime: lstat.mtime,
    });

    const dirents = await fsp.readdir(resolvedSource, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirents) {
      const childPath = path.join(resolvedSource, dirent.name);
      const childArchivePath = `${archivePrefix}/${dirent.name}`;
      await collectEntriesForSource(childPath, childArchivePath, destZipPath, out, visitedDirs);
    }
    return;
  }

  if (lstat.isFile()) {
    out.push({
      archivePath: toArchivePath(archivePrefix, false),
      sourcePath: resolvedSource,
      isDirectory: false,
      mtime: lstat.mtime,
    });
  }
}

function buildLocalHeader(entry: WrittenCentralEntry): Buffer {
  const header = Buffer.alloc(30 + entry.nameBytes.length);
  header.writeUInt32LE(SIG_LOCAL_HEADER, 0);
  header.writeUInt16LE(ZIP_VERSION_NEEDED, 4);
  header.writeUInt16LE(ZIP_FLAG_UTF8, 6);
  header.writeUInt16LE(entry.method, 8);
  header.writeUInt16LE(entry.dosTime, 10);
  header.writeUInt16LE(entry.dosDate, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.compressedSize, 18);
  header.writeUInt32LE(entry.uncompressedSize, 22);
  header.writeUInt16LE(entry.nameBytes.length, 26);
  header.writeUInt16LE(0, 28);
  entry.nameBytes.copy(header, 30);
  return header;
}

function buildCentralHeader(entry: WrittenCentralEntry): Buffer {
  const header = Buffer.alloc(46 + entry.nameBytes.length);
  header.writeUInt32LE(SIG_CENTRAL_HEADER, 0);
  header.writeUInt16LE(ZIP_VERSION_MADE_BY_UNIX, 4);
  header.writeUInt16LE(ZIP_VERSION_NEEDED, 6);
  header.writeUInt16LE(ZIP_FLAG_UTF8, 8);
  header.writeUInt16LE(entry.method, 10);
  header.writeUInt16LE(entry.dosTime, 12);
  header.writeUInt16LE(entry.dosDate, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.compressedSize, 20);
  header.writeUInt32LE(entry.uncompressedSize, 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(entry.externalAttrs >>> 0, 38);
  header.writeUInt32LE(entry.localHeaderOffset >>> 0, 42);
  entry.nameBytes.copy(header, 46);
  return header;
}

function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirSize: number,
  centralDirOffset: number
): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_END_OF_CENTRAL, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDirSize >>> 0, 12);
  eocd.writeUInt32LE(centralDirOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);
  return eocd;
}

async function writeAll(handle: fsp.FileHandle, buf: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await handle.write(buf, offset, buf.length - offset);
    offset += bytesWritten;
  }
}

/**
 * Compresses one or more files/folders into a standard UTF-8 ZIP archive.
 */
export async function compressToZip(
  sourcePaths: string[],
  destZipPath?: string
): Promise<TransferResult> {
  const cleanedSources = sourcePaths.filter(
    (item) => typeof item === 'string' && item.trim().length > 0
  );
  if (cleanedSources.length === 0) {
    return {
      ok: false,
      error: 'Select at least one file or folder to compress.',
      createdPaths: [],
    };
  }
  if (cleanedSources.some((p) => p === THIS_PC_PATH)) {
    return {
      ok: false,
      error: 'Cannot compress This PC directly. Select files or folders inside a drive.',
      createdPaths: [],
    };
  }

  const resolvedZip =
    typeof destZipPath === 'string' && destZipPath.trim().length > 0
      ? path.resolve(destZipPath)
      : deriveDefaultZipPath(cleanedSources);

  const pending: PendingZipEntry[] = [];
  const visitedDirs = new Set<string>();
  const usedTopLevelNames = new Set<string>();

  try {
    for (const source of cleanedSources) {
      const resolvedSource = path.resolve(source);
      let topName = path.basename(resolvedSource);
      if (!topName) {
        return {
          ok: false,
          error: `Cannot compress root path "${source}".`,
          createdPaths: [],
        };
      }
      if (usedTopLevelNames.has(topName)) {
        const ext = path.extname(topName);
        const stem = ext && ext !== topName ? topName.slice(0, -ext.length) : topName;
        const suffixExt = ext && ext !== topName ? ext : '';
        let counter = 2;
        while (usedTopLevelNames.has(`${stem} (${counter})${suffixExt}`)) {
          counter += 1;
        }
        topName = `${stem} (${counter})${suffixExt}`;
      }
      usedTopLevelNames.add(topName);

      await collectEntriesForSource(resolvedSource, topName, resolvedZip, pending, visitedDirs);
    }
  } catch (err) {
    return {
      ok: false,
      error: `Failed to read source items: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  }

  if (pending.length === 0) {
    return {
      ok: false,
      error: 'No readable files or folders were found to compress.',
      createdPaths: [],
    };
  }

  if (pending.length > MAX_UINT16) {
    return {
      ok: false,
      error: `Too many entries (${pending.length}); standard ZIP supports up to ${MAX_UINT16} entries.`,
      createdPaths: [],
    };
  }

  const parentDir = path.dirname(resolvedZip);
  const tempZipPath = path.join(
    parentDir,
    `.${path.basename(resolvedZip)}.tmp-${process.pid}-${Date.now()}`
  );

  let handle: fsp.FileHandle | null = null;
  try {
    await fsp.mkdir(parentDir, { recursive: true });
    handle = await fsp.open(tempZipPath, 'w');

    const centralEntries: WrittenCentralEntry[] = [];
    let offset = 0;

    for (const item of pending) {
      if (offset > MAX_UINT32) {
        throw new Error('Archive exceeds the 4 GB standard ZIP format limit.');
      }

      const nameBytes = Buffer.from(item.archivePath, 'utf8');
      if (nameBytes.length > MAX_UINT16) {
        throw new Error(`Entry name is too long for ZIP format: ${item.archivePath}`);
      }

      const { dosTime, dosDate } = toDosDateTime(item.mtime);

      let method = ZIP_METHOD_STORE;
      let crc = 0;
      let uncompressedSize = 0;
      let payload: Buffer = Buffer.alloc(0);
      let externalAttrs = 0;

      if (item.isDirectory) {
        externalAttrs = ((UNIX_DIR_MODE << 16) | DOS_DIR_ATTR) >>> 0;
      } else {
        const raw = await fsp.readFile(item.sourcePath);
        if (raw.length > MAX_UINT32) {
          throw new Error(`File exceeds 4 GB standard ZIP limit: ${item.sourcePath}`);
        }
        crc = crc32(raw);
        uncompressedSize = raw.length;
        payload = raw;
        if (raw.length > 0) {
          const deflated = zlib.deflateRawSync(raw);
          if (deflated.length < raw.length) {
            method = ZIP_METHOD_DEFLATE;
            payload = deflated;
          }
        }
        externalAttrs = (UNIX_FILE_MODE << 16) >>> 0;
      }

      const centralEntry: WrittenCentralEntry = {
        nameBytes,
        method,
        dosTime,
        dosDate,
        crc,
        compressedSize: payload.length,
        uncompressedSize,
        externalAttrs,
        localHeaderOffset: offset,
      };

      const localHeader = buildLocalHeader(centralEntry);
      if (offset + localHeader.length + payload.length > MAX_UINT32) {
        throw new Error('Archive exceeds the 4 GB standard ZIP format limit.');
      }

      await writeAll(handle, localHeader);
      if (payload.length > 0) {
        await writeAll(handle, payload);
      }

      offset += localHeader.length + payload.length;
      centralEntries.push(centralEntry);
    }

    const centralDirOffset = offset;
    let centralDirSize = 0;
    for (const entry of centralEntries) {
      const centralHeader = buildCentralHeader(entry);
      await writeAll(handle, centralHeader);
      centralDirSize += centralHeader.length;
    }

    if (centralDirOffset > MAX_UINT32 || centralDirSize > MAX_UINT32) {
      throw new Error('Central directory exceeds the 4 GB standard ZIP format limit.');
    }

    const eocd = buildEndOfCentralDirectory(centralEntries.length, centralDirSize, centralDirOffset);
    await writeAll(handle, eocd);

    await handle.close();
    handle = null;

    await fsp.rename(tempZipPath, resolvedZip);
    return {
      ok: true,
      createdPaths: [resolvedZip],
      undoRecord: { kind: 'create', paths: [resolvedZip] },
    };
  } catch (err) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Ignore close error during cleanup
      }
    }
    try {
      await fsp.rm(tempZipPath, { force: true });
    } catch {
      // Ignore cleanup error
    }
    return {
      ok: false,
      error: `Failed to create ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  }
}

function findEocdOffset(buf: Buffer): number {
  if (buf.length < 22) {
    throw new Error('Invalid ZIP archive: file is too small.');
  }
  const minOffset = Math.max(0, buf.length - MAX_EOCD_SEARCH);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === SIG_END_OF_CENTRAL) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
    }
  }
  throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
}

function parseCentralDirectory(buf: Buffer): ParsedCentralEntry[] {
  const eocdOffset = findEocdOffset(buf);
  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const centralDirDisk = buf.readUInt16LE(eocdOffset + 6);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || centralDirDisk !== 0) {
    throw new Error('Multi-disk ZIP archives are not supported.');
  }
  if (
    totalEntries === MAX_UINT16 ||
    centralDirSize === MAX_UINT32 ||
    centralDirOffset === MAX_UINT32
  ) {
    throw new Error('ZIP64 archives are not supported.');
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new Error('Corrupt ZIP archive: Central Directory bounds exceed file size.');
  }

  const entries: ParsedCentralEntry[] = [];
  let cursor = centralDirOffset;
  const cdEnd = centralDirOffset + centralDirSize;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd) {
      throw new Error('Corrupt ZIP archive: truncated Central Directory entry.');
    }
    if (buf.readUInt32LE(cursor) !== SIG_CENTRAL_HEADER) {
      throw new Error('Corrupt ZIP archive: invalid Central Directory signature.');
    }

    const method = buf.readUInt16LE(cursor + 10);
    const crc = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error('Corrupt ZIP archive: entry metadata exceeds Central Directory bounds.');
    }

    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const isDirectory =
      name.endsWith('/') ||
      name.endsWith('\\') ||
      ((externalAttrs & DOS_DIR_ATTR) !== 0 && uncompressedSize === 0);

    entries.push({
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      externalAttrs,
      localHeaderOffset,
      isDirectory,
    });

    cursor = recordEnd;
  }

  return entries;
}

/**
 * Reads entry metadata from a ZIP file's Central Directory without extracting it.
 */
export async function listZipEntries(zipPath: string): Promise<ZipEntryInfo[]> {
  const resolvedZip = path.resolve(zipPath);
  const buf = await fsp.readFile(resolvedZip);
  const entries = parseCentralDirectory(buf);
  return entries.map((entry) => ({
    path: entry.name,
    sizeBytes: entry.uncompressedSize,
    isDirectory: entry.isDirectory,
  }));
}

/**
 * Validates and resolves a ZIP entry path against `resolvedDest` to block Zip Slip attacks.
 */
function resolveSafeZipTarget(resolvedDest: string, entryName: string): string {
  if (!entryName || entryName.includes('\0')) {
    throw new Error(`Unsafe ZIP entry path rejected: "${entryName}"`);
  }

  const normalized = entryName.replaceAll('\\', '/');
  if (normalized.startsWith('/')) {
    throw new Error(`Unsafe absolute ZIP entry path rejected: "${entryName}"`);
  }
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Unsafe drive-prefixed ZIP entry path rejected: "${entryName}"`);
  }

  const rawSegments = normalized.split('/');
  const safeSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') {
      continue;
    }
    if (seg === '..') {
      throw new Error(`Unsafe path traversal ZIP entry rejected: "${entryName}"`);
    }
    safeSegments.push(seg);
  }

  const destWithSep = resolvedDest.endsWith(path.sep) ? resolvedDest : `${resolvedDest}${path.sep}`;
  const candidate =
    safeSegments.length === 0 ? resolvedDest : path.resolve(resolvedDest, ...safeSegments);

  if (candidate !== resolvedDest && !candidate.startsWith(destWithSep)) {
    throw new Error(`Unsafe ZIP entry escapes destination directory: "${entryName}"`);
  }

  return candidate;
}

function getEntryDataSlice(buf: Buffer, entry: ParsedCentralEntry): Buffer {
  const localOffset = entry.localHeaderOffset;
  if (localOffset + 30 > buf.length) {
    throw new Error(`Corrupt ZIP archive: invalid local header offset for "${entry.name}".`);
  }
  if (buf.readUInt32LE(localOffset) !== SIG_LOCAL_HEADER) {
    throw new Error(`Corrupt ZIP archive: invalid local file header for "${entry.name}".`);
  }

  const localNameLen = buf.readUInt16LE(localOffset + 26);
  const localExtraLen = buf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataEnd > buf.length) {
    throw new Error(`Corrupt ZIP archive: truncated file data for "${entry.name}".`);
  }
  return buf.subarray(dataStart, dataEnd);
}

async function assertNoSymlinkInChain(resolvedDest: string, targetPath: string): Promise<void> {
  const relative = path.relative(resolvedDest, targetPath);
  if (!relative || relative === '.') return;

  const segments = relative.split(path.sep).filter(Boolean);
  let current = resolvedDest;
  for (const segment of segments) {
    current = path.join(current, segment);
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to extract through symbolic link: "${current}"`);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }
}

/**
 * Extracts a ZIP archive using STORE or DEFLATE with strict Zip Slip path traversal protection.
 */
export async function extractZip(zipPath: string, destDir?: string): Promise<TransferResult> {
  if (!zipPath || zipPath === THIS_PC_PATH) {
    return {
      ok: false,
      error: 'Select a valid ZIP archive to extract.',
      createdPaths: [],
    };
  }

  const resolvedZip = path.resolve(zipPath);
  try {
    const stat = await fsp.stat(resolvedZip);
    if (!stat.isFile()) {
      return {
        ok: false,
        error: 'The selected ZIP path is not a file.',
        createdPaths: [],
      };
    }
  } catch (err) {
    return {
      ok: false,
      error: `Cannot read ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  }

  let resolvedDest: string;
  let didCreateRoot: boolean;
  if (typeof destDir === 'string' && destDir.trim().length > 0) {
    resolvedDest = path.resolve(destDir);
    didCreateRoot = !pathExists(resolvedDest);
  } else {
    const parentDir = path.dirname(resolvedZip);
    const baseName = path.basename(resolvedZip);
    const ext = path.extname(baseName);
    const stem = (ext && ext !== baseName ? baseName.slice(0, -ext.length) : baseName) || 'Extracted';
    resolvedDest = deriveCollisionSafePath(path.join(parentDir, stem), true);
    didCreateRoot = true;
  }

  let buf: Buffer;
  let entries: ParsedCentralEntry[];
  try {
    buf = await fsp.readFile(resolvedZip);
    entries = parseCentralDirectory(buf);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      createdPaths: [],
    };
  }

  // First pass: validate every entry path, compression method, and bounds before touching disk.
  const validated: Array<{ entry: ParsedCentralEntry; targetPath: string }> = [];
  try {
    for (const entry of entries) {
      const targetPath = resolveSafeZipTarget(resolvedDest, entry.name);
      if (entry.method !== ZIP_METHOD_STORE && entry.method !== ZIP_METHOD_DEFLATE) {
        throw new Error(
          `Unsupported compression method (${entry.method}) for "${entry.name}".`
        );
      }
      if (!entry.isDirectory) {
        getEntryDataSlice(buf, entry);
      }
      validated.push({ entry, targetPath });
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      createdPaths: [],
    };
  }

  const newlyCreatedPaths: string[] = [];
  const topLevelCreated = new Set<string>();
  const ensureDirTracked = async (dirPath: string): Promise<void> => {
    const missing: string[] = [];
    let current = dirPath;
    while (current !== resolvedDest && !pathExists(current)) {
      missing.push(current);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    if (missing.length === 0) return;
    await fsp.mkdir(dirPath, { recursive: true });
    for (let i = missing.length - 1; i >= 0; i -= 1) {
      const created = missing[i];
      newlyCreatedPaths.push(created);
      const rel = path.relative(resolvedDest, created);
      if (rel && rel !== '.') {
        const firstSeg = rel.split(path.sep)[0];
        if (firstSeg && path.dirname(created) === resolvedDest) {
          topLevelCreated.add(path.join(resolvedDest, firstSeg));
        }
      }
    }
  };

  try {
    await fsp.mkdir(resolvedDest, { recursive: true });

    for (const { entry, targetPath } of validated) {
      if (targetPath === resolvedDest) {
        continue;
      }

      await assertNoSymlinkInChain(resolvedDest, targetPath);

      if (entry.isDirectory) {
        await ensureDirTracked(targetPath);
        continue;
      }

      const parentDir = path.dirname(targetPath);
      await ensureDirTracked(parentDir);

      const compressed = getEntryDataSlice(buf, entry);
      const raw =
        entry.method === ZIP_METHOD_DEFLATE ? zlib.inflateRawSync(compressed) : compressed;

      if (raw.length !== entry.uncompressedSize) {
        throw new Error(`Corrupt ZIP entry size mismatch for "${entry.name}".`);
      }
      if (crc32(raw) !== entry.crc) {
        throw new Error(`Corrupt ZIP entry checksum mismatch for "${entry.name}".`);
      }

      const existed = pathExists(targetPath);
      await fsp.writeFile(targetPath, raw);
      if (!existed) {
        newlyCreatedPaths.push(targetPath);
        if (path.dirname(targetPath) === resolvedDest) {
          topLevelCreated.add(targetPath);
        }
      }
    }

    if (didCreateRoot) {
      return {
        ok: true,
        createdPaths: [resolvedDest],
        undoRecord: { kind: 'create', paths: [resolvedDest] },
      };
    }

    const createdList = Array.from(topLevelCreated);
    return {
      ok: true,
      createdPaths: createdList.length > 0 ? createdList : newlyCreatedPaths,
      undoRecord:
        newlyCreatedPaths.length > 0
          ? { kind: 'create', paths: [...newlyCreatedPaths].reverse() }
          : undefined,
    };
  } catch (err) {
    if (didCreateRoot) {
      try {
        await fsp.rm(resolvedDest, { recursive: true, force: true });
      } catch {
        // Ignore rollback failure
      }
    }
    return {
      ok: false,
      error: `Failed to extract ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  }
}
