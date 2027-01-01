import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import {
  ARCHIVE_EXTENSION,
  THIS_PC_PATH,
  type ActionResult,
  type ArchiveEntry,
  type ArchiveListing,
  type TransferResult,
} from '../shared/types';
import { openPath } from './platformShell';
import { generateCopyName, TransferCancelledError, type TransferContext } from './transferEngine';

const SIG_LOCAL_HEADER = 0x04034b50;
const SIG_CENTRAL_HEADER = 0x02014b50;
const SIG_END_OF_CENTRAL = 0x06054b50;
const SIG_ZIP64_END = 0x06064b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const ZIP_VERSION_MADE_BY_UNIX = 0x0300;
const ZIP_VERSION_NEEDED = 20;
const ZIP64_VERSION_NEEDED = 45;
const ZIP64_EXTRA_ID = 1;
const ZIP_FLAG_ENCRYPTED = 1;
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;

const DOS_DIR_ATTR = 0x10;
const UNIX_DIR_MODE = 0o040755;
const UNIX_FILE_MODE = 0o100644;

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;
const MAX_EOCD_SEARCH = 22 + 0xffff;
/** Files up to this size are compressed in memory, and stored as they are if that is smaller. */
const IN_MEMORY_LIMIT = 1024 * 1024;
/** From here on a file gets ZIP64 sizes. Below 4 GB, because it may grow while it is read. */
const ZIP64_FILE_FROM = 0xf0000000;
const ALREADY_COMPRESSED = /\.(zip|7z|rar|gz|bz2|xz|zst|jpe?g|png|gif|webp|heic|mp[34]|m4[av]|mkv|mov|avi|webm|ogg|flac|docx|xlsx|pptx|cab|msi)$/i;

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

/** Computes standard IEEE 802.3 CRC-32 checksum. Pass the previous result to continue one. */
export function crc32(buf: Buffer, previous = 0): number {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf, previous);
  let crc = previous ^ 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface PendingZipEntry {
  archivePath: string;
  sourcePath: string;
  isDirectory: boolean;
  mtime: Date;
  size: number;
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
  /** The local header has room for 8-byte sizes. */
  hasZip64Header: boolean;
}

interface ParsedCentralEntry {
  name: string;
  flags: number;
  modified: Date;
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

function fromDosDateTime(dosTime: number, dosDate: number): Date {
  return new Date(
    1980 + (dosDate >> 9),
    Math.max(0, ((dosDate >> 5) & 0x0f) - 1),
    Math.max(1, dosDate & 0x1f),
    dosTime >> 11,
    (dosTime >> 5) & 0x3f,
    (dosTime & 0x1f) * 2
  );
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
      size: 0,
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
      size: lstat.size,
    });
  }
}

/** The extra field with 8-byte values for everything that does not fit in 4 bytes. */
function zip64Extra(values: number[]): Buffer {
  if (values.length === 0) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));
  return extra;
}

function buildLocalHeader(entry: WrittenCentralEntry): Buffer {
  const { hasZip64Header } = entry;
  const extra = zip64Extra(hasZip64Header ? [entry.uncompressedSize, entry.compressedSize] : []);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(SIG_LOCAL_HEADER, 0);
  header.writeUInt16LE(hasZip64Header ? ZIP64_VERSION_NEEDED : ZIP_VERSION_NEEDED, 4);
  header.writeUInt16LE(ZIP_FLAG_UTF8, 6);
  header.writeUInt16LE(entry.method, 8);
  header.writeUInt16LE(entry.dosTime, 10);
  header.writeUInt16LE(entry.dosDate, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(hasZip64Header ? MAX_UINT32 : entry.compressedSize, 18);
  header.writeUInt32LE(hasZip64Header ? MAX_UINT32 : entry.uncompressedSize, 22);
  header.writeUInt16LE(entry.nameBytes.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, entry.nameBytes, extra]);
}

function buildCentralHeader(entry: WrittenCentralEntry): Buffer {
  const big = [entry.uncompressedSize, entry.compressedSize, entry.localHeaderOffset].filter(
    (value) => value >= MAX_UINT32
  );
  const extra = zip64Extra(big);
  const version =
    big.length > 0 || entry.hasZip64Header ? ZIP64_VERSION_NEEDED : ZIP_VERSION_NEEDED;
  const header = Buffer.alloc(46);
  header.writeUInt32LE(SIG_CENTRAL_HEADER, 0);
  header.writeUInt16LE(ZIP_VERSION_MADE_BY_UNIX | version, 4);
  header.writeUInt16LE(version, 6);
  header.writeUInt16LE(ZIP_FLAG_UTF8, 8);
  header.writeUInt16LE(entry.method, 10);
  header.writeUInt16LE(entry.dosTime, 12);
  header.writeUInt16LE(entry.dosDate, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(Math.min(entry.compressedSize, MAX_UINT32), 20);
  header.writeUInt32LE(Math.min(entry.uncompressedSize, MAX_UINT32), 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt32LE(entry.externalAttrs >>> 0, 38);
  header.writeUInt32LE(Math.min(entry.localHeaderOffset, MAX_UINT32), 42);
  return Buffer.concat([header, entry.nameBytes, extra]);
}

function buildEndOfCentralDirectory(count: number, size: number, offset: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_END_OF_CENTRAL, 0);
  eocd.writeUInt16LE(Math.min(count, MAX_UINT16), 8);
  eocd.writeUInt16LE(Math.min(count, MAX_UINT16), 10);
  eocd.writeUInt32LE(Math.min(size, MAX_UINT32), 12);
  eocd.writeUInt32LE(Math.min(offset, MAX_UINT32), 16);
  if (count < MAX_UINT16 && size < MAX_UINT32 && offset < MAX_UINT32) return eocd;

  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(SIG_ZIP64_END, 0);
  end64.writeBigUInt64LE(44n, 4);
  end64.writeUInt16LE(ZIP_VERSION_MADE_BY_UNIX | ZIP64_VERSION_NEEDED, 12);
  end64.writeUInt16LE(ZIP64_VERSION_NEEDED, 14);
  end64.writeBigUInt64LE(BigInt(count), 24);
  end64.writeBigUInt64LE(BigInt(count), 32);
  end64.writeBigUInt64LE(BigInt(size), 40);
  end64.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(SIG_ZIP64_LOCATOR, 0);
  locator.writeBigUInt64LE(BigInt(offset + size), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([end64, locator, eocd]);
}

async function writeAt(handle: fsp.FileHandle, buf: Buffer, position: number): Promise<void> {
  for (let done = 0; done < buf.length; ) {
    done += (await handle.write(buf, done, buf.length - done, position + done)).bytesWritten;
  }
}

/** Checksums and counts what flows through, and waits while the job is paused. */
function meter(ctx: TransferContext, reports: boolean): Transform & { crc: number; size: number } {
  const state = Object.assign(
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        state.crc = crc32(chunk, state.crc);
        state.size += chunk.length;
        if (reports) ctx.onBytes?.(chunk.length);
        (ctx.checkpoint?.() ?? Promise.resolve()).then(() => done(null, chunk), done);
      },
    }),
    { crc: 0, size: 0 }
  );
  return state;
}

/** Writes one entry at `offset` and returns where the next one starts. */
async function writeEntry(
  handle: fsp.FileHandle,
  item: PendingZipEntry,
  offset: number,
  ctx: TransferContext
): Promise<{ entry: WrittenCentralEntry; end: number }> {
  const nameBytes = Buffer.from(item.archivePath, 'utf8');
  if (nameBytes.length > MAX_UINT16) {
    throw new Error(`Entry name is too long for ZIP format: ${item.archivePath}`);
  }
  const entry: WrittenCentralEntry = {
    nameBytes,
    method: ZIP_METHOD_STORE,
    ...toDosDateTime(item.mtime),
    crc: 0,
    compressedSize: 0,
    uncompressedSize: 0,
    externalAttrs: item.isDirectory
      ? ((UNIX_DIR_MODE << 16) | DOS_DIR_ATTR) >>> 0
      : (UNIX_FILE_MODE << 16) >>> 0,
    localHeaderOffset: offset,
    hasZip64Header: item.size >= ZIP64_FILE_FROM,
  };
  const dataStart = offset + buildLocalHeader(entry).length;

  if (!item.isDirectory && item.size <= IN_MEMORY_LIMIT) {
    const raw = await fsp.readFile(item.sourcePath);
    const deflated = raw.length > 0 ? zlib.deflateRawSync(raw) : raw;
    const isSmaller = deflated.length < raw.length;
    entry.method = isSmaller ? ZIP_METHOD_DEFLATE : ZIP_METHOD_STORE;
    entry.crc = crc32(raw);
    entry.uncompressedSize = raw.length;
    const payload = isSmaller ? deflated : raw;
    entry.compressedSize = payload.length;
    await writeAt(handle, payload, dataStart);
    ctx.onBytes?.(raw.length);
  } else if (!item.isDirectory) {
    const counted = meter(ctx, true);
    const isCompressed = ALREADY_COMPRESSED.test(item.sourcePath);
    entry.method = isCompressed ? ZIP_METHOD_STORE : ZIP_METHOD_DEFLATE;
    let position = dataStart;
    const sink = async (chunks: AsyncIterable<Buffer>): Promise<void> => {
      for await (const chunk of chunks) {
        await writeAt(handle, chunk, position);
        position += chunk.length;
      }
    };
    const source = fs.createReadStream(item.sourcePath, { highWaterMark: 512 * 1024 });
    const options = { signal: ctx.signal };
    if (isCompressed) await pipeline(source, counted, sink, options);
    else await pipeline(source, counted, zlib.createDeflateRaw(), sink, options);
    entry.crc = counted.crc;
    entry.uncompressedSize = counted.size;
    entry.compressedSize = position - dataStart;
    const isBig = Math.max(entry.uncompressedSize, entry.compressedSize) >= MAX_UINT32;
    if (isBig && !entry.hasZip64Header) {
      throw new Error(`"${path.basename(item.sourcePath)}" changed while it was being read.`);
    }
  }
  await writeAt(handle, buildLocalHeader(entry), offset);
  return { entry, end: dataStart + entry.compressedSize };
}

const CANCELLED: TransferResult = {
  ok: false,
  error: 'Cancelled.',
  cancelled: true,
  createdPaths: [],
};

/**
 * Compresses one or more files/folders into a standard UTF-8 ZIP archive.
 */
export async function compressToZip(
  sourcePaths: string[],
  destZipPath?: string,
  ctx: TransferContext = {}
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
      ? deriveCollisionSafePath(path.resolve(destZipPath), false)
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

  ctx.onTotals?.(
    pending.length,
    pending.reduce((sum, item) => sum + item.size, 0)
  );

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
      await ctx.checkpoint?.();
      if (ctx.signal?.aborted) throw new TransferCancelledError();
      ctx.onItem?.(item.sourcePath);
      const { entry, end } = await writeEntry(handle, item, offset, ctx);
      centralEntries.push(entry);
      offset = end;
    }

    const directory = Buffer.concat(centralEntries.map(buildCentralHeader));
    await writeAt(handle, directory, offset);
    const ending = buildEndOfCentralDirectory(centralEntries.length, directory.length, offset);
    await writeAt(handle, ending, offset + directory.length);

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
    if (ctx.signal?.aborted) return CANCELLED;
    return {
      ok: false,
      error: `Failed to create ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  }
}

/** Characters 128–255 of the DOS code page, which old ZIP programs use for names. */
const CP437 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

function decodeName(bytes: Buffer, flags: number): string {
  if ((flags & ZIP_FLAG_UTF8) !== 0) return bytes.toString('utf8');
  try {
    // Many programs write UTF-8 without saying so.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return [...bytes].map((b) => (b < 128 ? String.fromCharCode(b) : CP437[b - 128])).join('');
  }
}

/** Reads a ZIP archive in pieces, so its size does not matter. */
class ZipReader {
  private constructor(
    private readonly handle: fsp.FileHandle,
    private readonly fileSize: number,
    readonly entries: ParsedCentralEntry[]
  ) {}

  static async open(zipPath: string): Promise<ZipReader> {
    const handle = await fsp.open(zipPath, 'r');
    try {
      const { size } = await handle.stat();
      return new ZipReader(handle, size, await readCentralDirectory(handle, size));
    } catch (err) {
      await handle.close();
      throw err;
    }
  }

  close(): Promise<void> {
    return this.handle.close();
  }

  /** Where the entry's data is. Throws if the archive is damaged there. */
  private async locate(entry: ParsedCentralEntry): Promise<number> {
    if (entry.localHeaderOffset + 30 > this.fileSize) {
      throw new Error(`Corrupt ZIP archive: invalid local header offset for "${entry.name}".`);
    }
    const header = await readAt(this.handle, entry.localHeaderOffset, 30);
    if (header.readUInt32LE(0) !== SIG_LOCAL_HEADER) {
      throw new Error(`Corrupt ZIP archive: invalid local file header for "${entry.name}".`);
    }
    const start =
      entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
    if (start + entry.compressedSize > this.fileSize) {
      throw new Error(`Corrupt ZIP archive: truncated file data for "${entry.name}".`);
    }
    return start;
  }

  async check(entry: ParsedCentralEntry): Promise<void> {
    if ((entry.flags & ZIP_FLAG_ENCRYPTED) !== 0) {
      throw new Error('This archive is protected with a password, which is not supported.');
    }
    if (entry.method !== ZIP_METHOD_STORE && entry.method !== ZIP_METHOD_DEFLATE) {
      throw new UnsupportedMethodError(
        `Unsupported compression method (${entry.method}) for "${entry.name}".`
      );
    }
    if (!entry.isDirectory) await this.locate(entry);
  }

  /** Extracts a file to a free path and verifies its size and checksum. */
  async extract(entry: ParsedCentralEntry, targetPath: string, ctx: TransferContext): Promise<void> {
    const start = await this.locate(entry);
    const source: Readable =
      entry.compressedSize === 0
        ? Readable.from([])
        : fs.createReadStream('', {
            fd: this.handle,
            autoClose: false,
            start,
            end: start + entry.compressedSize - 1,
            highWaterMark: 512 * 1024,
          });
    const counted = meter(ctx, true);
    // A forged archive can unpack to far more than it says.
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        const isTooBig = counted.size + chunk.length > entry.uncompressedSize;
        done(isTooBig ? new Error(`Corrupt ZIP entry size mismatch for "${entry.name}".`) : null, chunk);
      },
    });
    // `wx` refuses a path that exists, so from here on the file is ours to clean up.
    const target = (await fsp.open(targetPath, 'wx')).createWriteStream();
    try {
      const options = { signal: ctx.signal };
      if (entry.method === ZIP_METHOD_STORE) await pipeline(source, limit, counted, target, options);
      else await pipeline(source, zlib.createInflateRaw(), limit, counted, target, options);
      if (counted.size !== entry.uncompressedSize) {
        throw new Error(`Corrupt ZIP entry size mismatch for "${entry.name}".`);
      }
      if (counted.crc !== entry.crc) {
        throw new Error(`Corrupt ZIP entry checksum mismatch for "${entry.name}".`);
      }
    } catch (err) {
      await fsp.unlink(targetPath).catch(() => {});
      throw err;
    }
    await fsp.utimes(targetPath, entry.modified, entry.modified).catch(() => {});
  }
}

class UnsupportedMethodError extends Error {}

async function readAt(handle: fsp.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  for (let done = 0; done < length; ) {
    const { bytesRead } = await handle.read(buf, done, length - done, position + done);
    if (bytesRead === 0) throw new Error('Corrupt ZIP archive: it ends too early.');
    done += bytesRead;
  }
  return buf;
}

async function readCentralDirectory(
  handle: fsp.FileHandle,
  fileSize: number
): Promise<ParsedCentralEntry[]> {
  if (fileSize < 22) throw new Error('Invalid ZIP archive: file is too small.');
  const tailStart = Math.max(0, fileSize - MAX_EOCD_SEARCH);
  const tail = await readAt(handle, tailStart, fileSize - tailStart);
  const eocd = findEocdOffset(tail);
  let diskNumber = tail.readUInt16LE(eocd + 4);
  let count = tail.readUInt16LE(eocd + 10);
  let size = tail.readUInt32LE(eocd + 12);
  let offset = tail.readUInt32LE(eocd + 16);
  let end = tailStart + eocd;

  if (count === MAX_UINT16 || size === MAX_UINT32 || offset === MAX_UINT32) {
    const locator = end >= 20 ? await readAt(handle, end - 20, 20) : null;
    if (locator?.readUInt32LE(0) === SIG_ZIP64_LOCATOR) {
      const recordAt = Number(locator.readBigUInt64LE(8));
      if (recordAt + 56 > fileSize) throw new Error('Corrupt ZIP archive: invalid ZIP64 record.');
      const record = await readAt(handle, recordAt, 56);
      if (record.readUInt32LE(0) !== SIG_ZIP64_END) {
        throw new Error('Corrupt ZIP archive: invalid ZIP64 record.');
      }
      diskNumber = record.readUInt32LE(16);
      count = Number(record.readBigUInt64LE(32));
      size = Number(record.readBigUInt64LE(40));
      offset = Number(record.readBigUInt64LE(48));
      end = recordAt;
    }
  }
  if (diskNumber !== 0) throw new Error('Multi-disk ZIP archives are not supported.');
  if (offset + size > end) {
    throw new Error('Corrupt ZIP archive: Central Directory bounds exceed file size.');
  }
  return parseCentralDirectory(await readAt(handle, offset, size), count);
}

/** Replaces the values that did not fit in 4 bytes with those from the ZIP64 extra field. */
function applyZip64(extra: Buffer, values: number[]): number[] {
  for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
    if (extra.readUInt16LE(at) !== ZIP64_EXTRA_ID) continue;
    const field = extra.subarray(at + 4, at + 4 + extra.readUInt16LE(at + 2));
    let position = 0;
    return values.map((value) => {
      if (value !== MAX_UINT32 || position + 8 > field.length) return value;
      position += 8;
      return Number(field.readBigUInt64LE(position - 8));
    });
  }
  return values;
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

function parseCentralDirectory(buf: Buffer, totalEntries: number): ParsedCentralEntry[] {
  const entries: ParsedCentralEntry[] = [];
  let cursor = 0;
  const cdEnd = buf.length;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd) {
      throw new Error('Corrupt ZIP archive: truncated Central Directory entry.');
    }
    if (buf.readUInt32LE(cursor) !== SIG_CENTRAL_HEADER) {
      throw new Error('Corrupt ZIP archive: invalid Central Directory signature.');
    }

    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const crc = buf.readUInt32LE(cursor + 16);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error('Corrupt ZIP archive: entry metadata exceeds Central Directory bounds.');
    }

    const extraAt = cursor + 46 + nameLen;
    const name = decodeName(buf.subarray(cursor + 46, extraAt), flags);
    const [uncompressedSize, compressedSize, localHeaderOffset] = applyZip64(
      buf.subarray(extraAt, extraAt + extraLen),
      [buf.readUInt32LE(cursor + 24), buf.readUInt32LE(cursor + 20), buf.readUInt32LE(cursor + 42)]
    );
    const isDirectory =
      name.endsWith('/') ||
      name.endsWith('\\') ||
      ((externalAttrs & DOS_DIR_ATTR) !== 0 && uncompressedSize === 0);

    entries.push({
      name,
      flags,
      modified: fromDosDateTime(buf.readUInt16LE(cursor + 12), buf.readUInt16LE(cursor + 14)),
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
 * Lists what is in an archive without extracting it. Sizes are only known for ZIP.
 */
export async function listZipEntries(zipPath: string): Promise<ArchiveEntry[]> {
  const resolvedZip = path.resolve(zipPath);
  if (!isZipFile(resolvedZip)) return listWithTar(resolvedZip);
  const reader = await ZipReader.open(resolvedZip);
  await reader.close();
  return reader.entries.map((entry) => ({
    path: entry.name,
    sizeBytes: entry.uncompressedSize,
    isDirectory: entry.isDirectory,
  }));
}

export async function listArchive(zipPath: string): Promise<ArchiveListing> {
  try {
    return { ok: true, entries: await listZipEntries(zipPath) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), entries: [] };
  }
}

/** Without this, a name like `a.txt:b` would write a hidden stream instead of a file. */
function toWindowsName(segment: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = segment.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned) || !cleaned ? `_${cleaned}` : cleaned;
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
    safeSegments.push(process.platform === 'win32' ? toWindowsName(seg) : seg);
  }

  const destWithSep = resolvedDest.endsWith(path.sep) ? resolvedDest : `${resolvedDest}${path.sep}`;
  const candidate =
    safeSegments.length === 0 ? resolvedDest : path.resolve(resolvedDest, ...safeSegments);

  if (candidate !== resolvedDest && !candidate.startsWith(destWithSep)) {
    throw new Error(`Unsafe ZIP entry escapes destination directory: "${entryName}"`);
  }

  return candidate;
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

/** Windows marks downloads, and warns before running them. Extracted files need the same mark. */
async function readDownloadMark(archivePath: string): Promise<Buffer | null> {
  if (process.platform !== 'win32') return null;
  return fsp.readFile(`${archivePath}:Zone.Identifier`).catch(() => null);
}

/**
 * Extracts an archive, or only the entries in `only` and what is below them. Existing files are
 * never replaced. Entry names that would end up outside the destination are refused.
 */
export async function extractZip(
  zipPath: string,
  destDir?: string,
  ctx: TransferContext = {},
  only?: string[]
): Promise<TransferResult> {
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
    const stem = baseName.replace(ARCHIVE_EXTENSION, '') || 'Extracted';
    resolvedDest = deriveCollisionSafePath(path.join(parentDir, stem), true);
    didCreateRoot = true;
  }

  const mark = await readDownloadMark(resolvedZip);
  if (!isZipFile(resolvedZip) && only) {
    return { ok: false, error: 'Extract this whole archive to get files out of it.', createdPaths: [] };
  }
  if (!isZipFile(resolvedZip)) return extractWithTar(resolvedZip, resolvedDest, didCreateRoot, mark, ctx);

  let reader: ZipReader;
  try {
    reader = await ZipReader.open(resolvedZip);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      createdPaths: [],
    };
  }
  const wanted = only?.map((name) => name.replace(/[\\/]+$/, ''));
  const entries = reader.entries.filter(
    ({ name }) => !wanted || wanted.some((w) => name === w || name.startsWith(`${w}/`) || name.startsWith(`${w}\\`))
  );

  // First pass: validate every entry path, compression method, and bounds before touching disk.
  const validated: Array<{ entry: ParsedCentralEntry; targetPath: string }> = [];
  try {
    for (const entry of entries) {
      const targetPath = resolveSafeZipTarget(resolvedDest, entry.name);
      await reader.check(entry);
      validated.push({ entry, targetPath });
    }
  } catch (err) {
    await reader.close();
    if (err instanceof UnsupportedMethodError && !only) {
      return extractWithTar(resolvedZip, resolvedDest, didCreateRoot, mark, ctx);
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      createdPaths: [],
    };
  }
  ctx.onTotals?.(
    validated.length,
    validated.reduce((sum, { entry }) => sum + entry.uncompressedSize, 0)
  );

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

    for (const { entry, targetPath: wantedPath } of validated) {
      let targetPath = wantedPath;
      if (targetPath === resolvedDest) {
        continue;
      }
      await ctx.checkpoint?.();
      if (ctx.signal?.aborted) throw new TransferCancelledError();
      ctx.onItem?.(targetPath);

      await assertNoSymlinkInChain(resolvedDest, targetPath);

      if (entry.isDirectory) {
        await ensureDirTracked(targetPath);
        continue;
      }

      const parentDir = path.dirname(targetPath);
      await ensureDirTracked(parentDir);

      if (pathExists(targetPath)) {
        targetPath = path.join(parentDir, await generateCopyName(parentDir, path.basename(targetPath)));
      }
      await reader.extract(entry, targetPath, ctx);
      newlyCreatedPaths.push(targetPath);
      if (path.dirname(targetPath) === resolvedDest) topLevelCreated.add(targetPath);
      if (mark) await fsp.writeFile(`${targetPath}:Zone.Identifier`, mark).catch(() => {});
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
    } else {
      // Only what this run created, newest first. A folder that holds anything else stays.
      for (const created of [...newlyCreatedPaths].reverse()) {
        const isFolder = await fsp.lstat(created).then((stat) => stat.isDirectory(), () => false);
        await (isFolder ? fsp.rmdir(created) : fsp.rm(created, { force: true })).catch(() => {});
      }
    }
    if (ctx.signal?.aborted) return CANCELLED;
    return {
      ok: false,
      error: `Failed to extract ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
      createdPaths: [],
    };
  } finally {
    await reader.close();
  }
}

function isZipFile(filePath: string): boolean {
  return !ARCHIVE_EXTENSION.test(filePath) || /\.zip$/i.test(filePath);
}

/** Windows 10 and 11 include `tar.exe`, which reads many formats. Which ones depends on the version. */
function runTar(args: string[], signal?: AbortSignal): Promise<string> {
  const exe =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    const output: Buffer[] = [];
    let problem = '';
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      problem = `${problem}${chunk.toString('utf8')}`.slice(0, 2000);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString('utf8'));
      else reject(new Error(problem.trim().split('\n')[0] || `tar ended with code ${code}.`));
    });
  });
}

function unreadable(archivePath: string, err: unknown): Error {
  const extension = path.extname(archivePath);
  const reason = err instanceof Error ? err.message : String(err);
  return new Error(`Windows can't open this ${extension} archive. (${reason})`);
}

async function listWithTar(archivePath: string): Promise<ArchiveEntry[]> {
  const text = await runTar(['-tf', archivePath]).catch((err: unknown) => {
    throw unreadable(archivePath, err);
  });
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((name) => ({ path: name, sizeBytes: 0, isDirectory: name.endsWith('/') }));
}

async function markTree(dir: string, mark: Buffer): Promise<void> {
  for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) await markTree(full, mark);
    else if (item.isFile()) await fsp.writeFile(`${full}:Zone.Identifier`, mark).catch(() => {});
  }
}

/** Extracts into a folder of its own first, so that `tar` can't touch anything that exists. */
async function extractWithTar(
  archivePath: string,
  resolvedDest: string,
  isNewFolder: boolean,
  mark: Buffer | null,
  ctx: TransferContext
): Promise<TransferResult> {
  let staging: string | undefined;
  try {
    const parent = isNewFolder ? path.dirname(resolvedDest) : resolvedDest;
    await fsp.mkdir(parent, { recursive: true });
    staging = await fsp.mkdtemp(path.join(parent, '.~bubble-extract-'));
    await runTar(['-xf', archivePath, '-C', staging], ctx.signal);
    if (mark) await markTree(staging, mark);
    const createdPaths: string[] = [];
    if (isNewFolder) {
      const target = deriveCollisionSafePath(resolvedDest, true);
      await fsp.rename(staging, target);
      createdPaths.push(target);
    } else {
      for (const name of await fsp.readdir(staging)) {
        const wanted = path.join(resolvedDest, name);
        const target = pathExists(wanted)
          ? path.join(resolvedDest, await generateCopyName(resolvedDest, name))
          : wanted;
        await fsp.rename(path.join(staging, name), target);
        createdPaths.push(target);
      }
    }
    return { ok: true, createdPaths, undoRecord: { kind: 'create', paths: createdPaths } };
  } catch (err) {
    if (ctx.signal?.aborted) return CANCELLED;
    return { ok: false, error: unreadable(archivePath, err).message, createdPaths: [] };
  } finally {
    if (staging) await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

const OPENED_FROM_ARCHIVES = path.join(os.tmpdir(), 'BubbleExplorer archives');

/** Opens a file inside a ZIP through a read-only temporary copy. Changes don't go back. */
export async function openArchiveEntry(zipPath: string, entryPath: string): Promise<ActionResult> {
  await fsp.mkdir(OPENED_FROM_ARCHIVES, { recursive: true });
  const dir = await fsp.mkdtemp(path.join(OPENED_FROM_ARCHIVES, 'open-'));
  const result = await extractZip(zipPath, dir, {}, [entryPath]);
  if (!result.ok) return { ok: false, error: result.error };
  const file = path.join(dir, ...entryPath.split(/[\\/]/).filter(Boolean).map((part) =>
    process.platform === 'win32' ? toWindowsName(part) : part
  ));
  await fsp.chmod(file, 0o444).catch(() => {});
  const problem = await openPath(file);
  return problem ? { ok: false, error: problem } : { ok: true };
}

/** Removes the temporary copies of earlier sessions. Files still in use stay until next time. */
export async function cleanArchiveCopies(): Promise<void> {
  await fsp.rm(OPENED_FROM_ARCHIVES, { recursive: true, force: true }).catch(() => {});
}
