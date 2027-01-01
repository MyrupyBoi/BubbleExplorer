import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  compressToZip,
  crc32,
  extractZip,
  listZipEntries,
} from '../electron/archiveService';

const TAR =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

/** Crafts a minimal STORE-method ZIP archive with arbitrary raw entry names (for security tests). */
function buildRawSingleEntryZip(entryName: string, content: Buffer): Buffer {
  const nameBytes = Buffer.from(entryName, 'utf8');
  const checksum = crc32(content);

  const localHeader = Buffer.alloc(30 + nameBytes.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0x0800, 6);
  localHeader.writeUInt16LE(0, 8);
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(checksum, 14);
  localHeader.writeUInt32LE(content.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBytes.length, 26);
  localHeader.writeUInt16LE(0, 28);
  nameBytes.copy(localHeader, 30);

  const cdOffset = localHeader.length + content.length;
  const centralHeader = Buffer.alloc(46 + nameBytes.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(0x0314, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0x0800, 8);
  centralHeader.writeUInt16LE(0, 10);
  centralHeader.writeUInt16LE(0, 12);
  centralHeader.writeUInt16LE(0, 14);
  centralHeader.writeUInt32LE(checksum, 16);
  centralHeader.writeUInt32LE(content.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(nameBytes.length, 28);
  centralHeader.writeUInt16LE(0, 30);
  centralHeader.writeUInt16LE(0, 32);
  centralHeader.writeUInt16LE(0, 34);
  centralHeader.writeUInt16LE(0, 36);
  centralHeader.writeUInt32LE(0, 38);
  centralHeader.writeUInt32LE(0, 42);
  nameBytes.copy(centralHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralHeader.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, content, centralHeader, eocd]);
}

describe('archiveService', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-archive-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('computes standard IEEE CRC-32 checksum', () => {
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0x00000000);
  });

  it('round-trips nested folders, empty dirs, text, binary, and Unicode filenames', async () => {
    const projectDir = path.join(tmpDir, 'project');
    const nestedDir = path.join(projectDir, 'nested', 'deep');
    const emptyDir = path.join(projectDir, 'empty-dir');
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.mkdir(emptyDir, { recursive: true });

    const textContent = 'BubbleExplorer archive test! '.repeat(200);
    const binaryContent = Buffer.from([0x00, 0xff, 0x13, 0x37, 0xde, 0xad, 0xbe, 0xef]);
    const unicodeFileName = 'café-日本語-note.txt';
    const unicodeContent = 'Unicode content 🚀✨';

    await fs.writeFile(path.join(projectDir, 'readme.txt'), textContent, 'utf8');
    await fs.writeFile(path.join(nestedDir, 'data.bin'), binaryContent);
    await fs.writeFile(path.join(projectDir, unicodeFileName), unicodeContent, 'utf8');

    const zipRes = await compressToZip([projectDir]);
    expect(zipRes.ok).toBe(true);
    expect(zipRes.createdPaths).toHaveLength(1);
    expect(zipRes.undoRecord).toEqual({ kind: 'create', paths: zipRes.createdPaths });

    const zipPath = zipRes.createdPaths[0];
    expect(path.basename(zipPath)).toBe('project.zip');

    const entries = await listZipEntries(zipPath);
    const entryPaths = entries.map((e) => e.path);
    expect(entryPaths).toContain('project/readme.txt');
    expect(entryPaths).toContain('project/nested/deep/data.bin');
    expect(entryPaths).toContain(`project/${unicodeFileName}`);
    expect(entryPaths).toContain('project/empty-dir/');

    const emptyEntry = entries.find((e) => e.path === 'project/empty-dir/');
    expect(emptyEntry?.isDirectory).toBe(true);
    expect(emptyEntry?.sizeBytes).toBe(0);

    const outDir = path.join(tmpDir, 'extracted');
    const extractRes = await extractZip(zipPath, outDir);
    expect(extractRes.ok).toBe(true);
    expect(extractRes.undoRecord).toEqual({ kind: 'create', paths: [outDir] });

    expect(await fs.readFile(path.join(outDir, 'project', 'readme.txt'), 'utf8')).toBe(textContent);
    expect(await fs.readFile(path.join(outDir, 'project', 'nested', 'deep', 'data.bin'))).toEqual(
      binaryContent
    );
    expect(await fs.readFile(path.join(outDir, 'project', unicodeFileName), 'utf8')).toBe(
      unicodeContent
    );
    const emptyStat = await fs.stat(path.join(outDir, 'project', 'empty-dir'));
    expect(emptyStat.isDirectory()).toBe(true);
  });

  it('uses collision-safe Archive (2).zip naming and extracts to collision-safe folder', async () => {
    const fileA = path.join(tmpDir, 'alpha.txt');
    const fileB = path.join(tmpDir, 'beta.txt');
    await fs.writeFile(fileA, 'alpha', 'utf8');
    await fs.writeFile(fileB, 'beta', 'utf8');

    const first = await compressToZip([fileA, fileB]);
    expect(first.ok).toBe(true);
    expect(path.basename(first.createdPaths[0])).toBe('Archive.zip');

    const second = await compressToZip([fileA, fileB]);
    expect(second.ok).toBe(true);
    expect(path.basename(second.createdPaths[0])).toBe('Archive (2).zip');

    const extract1 = await extractZip(first.createdPaths[0]);
    expect(extract1.ok).toBe(true);
    expect(path.basename(extract1.createdPaths[0])).toBe('Archive');

    const extract2 = await extractZip(first.createdPaths[0]);
    expect(extract2.ok).toBe(true);
    expect(path.basename(extract2.createdPaths[0])).toBe('Archive (2)');
  });

  it('blocks zip-slip path traversal attacks without writing outside destDir', async () => {
    const maliciousCases = [
      '../../evil.txt',
      '..\\..\\evil-win.txt',
      '/etc/evil-abs.txt',
      'C:\\Windows\\evil-drive.txt',
    ];

    for (let i = 0; i < maliciousCases.length; i += 1) {
      const zipPath = path.join(tmpDir, `malicious-${i}.zip`);
      const targetDest = path.join(tmpDir, `safe-dest-${i}`);
      const payload = buildRawSingleEntryZip(maliciousCases[i], Buffer.from('pwned', 'utf8'));
      await fs.writeFile(zipPath, payload);

      const res = await extractZip(zipPath, targetDest);
      expect(res.ok).toBe(false);
      expect(res.error?.toLowerCase()).toContain('unsafe');

      await expect(fs.access(path.join(tmpDir, 'evil.txt'))).rejects.toThrow();
      await expect(fs.access(path.join(tmpDir, 'evil-win.txt'))).rejects.toThrow();
      await expect(fs.access(targetDest)).rejects.toThrow();
    }
  });

  it('does not include pre-existing folders in undoRecord when extracting into an existing dir', async () => {
    const srcDir = path.join(tmpDir, 'pkg');
    await fs.mkdir(srcDir, { recursive: true });
    await fs.writeFile(path.join(srcDir, 'new-file.txt'), 'hello', 'utf8');

    const zipRes = await compressToZip([srcDir]);
    expect(zipRes.ok).toBe(true);

    const existingDest = path.join(tmpDir, 'existing-dest');
    const existingPkg = path.join(existingDest, 'pkg');
    await fs.mkdir(existingPkg, { recursive: true });
    const keepFile = path.join(existingPkg, 'keep.txt');
    await fs.writeFile(keepFile, 'keep me', 'utf8');

    const extractRes = await extractZip(zipRes.createdPaths[0], existingDest);
    expect(extractRes.ok).toBe(true);
    expect(extractRes.undoRecord).toEqual({
      kind: 'create',
      paths: [path.join(existingPkg, 'new-file.txt')],
    });
    expect(await fs.readFile(keepFile, 'utf8')).toBe('keep me');
  });

  it('never replaces existing files or an existing archive', async () => {
    const source = path.join(tmpDir, 'note.txt');
    await fs.writeFile(source, 'new');
    const taken = path.join(tmpDir, 'taken.zip');
    await fs.writeFile(taken, 'precious');
    const zipped = await compressToZip([source], taken);
    expect(path.basename(zipped.createdPaths[0])).toBe('taken (2).zip');
    expect(await fs.readFile(taken, 'utf8')).toBe('precious');

    const dest = path.join(tmpDir, 'dest');
    await fs.mkdir(dest);
    await fs.writeFile(path.join(dest, 'note.txt'), 'old');
    const extracted = await extractZip(zipped.createdPaths[0], dest);
    expect(extracted.undoRecord).toEqual({
      kind: 'create',
      paths: [path.join(dest, 'note - Copy.txt')],
    });
    expect(await fs.readFile(path.join(dest, 'note.txt'), 'utf8')).toBe('old');
    expect(await fs.readFile(path.join(dest, 'note - Copy.txt'), 'utf8')).toBe('new');
  });

  it('streams large files and reports progress', async () => {
    const big = Buffer.alloc(5 * 1024 * 1024, 'repeat me ');
    await fs.writeFile(path.join(tmpDir, 'big.txt'), big);
    await fs.writeFile(path.join(tmpDir, 'big.jpg'), big);
    let bytes = 0;
    let totals: number[] = [];
    const ctx = {
      onBytes: (delta: number) => (bytes += delta),
      onTotals: (...args: number[]) => (totals = args),
    };
    const zipped = await compressToZip(
      [path.join(tmpDir, 'big.txt'), path.join(tmpDir, 'big.jpg')],
      undefined,
      ctx
    );
    expect(zipped.ok).toBe(true);
    expect([bytes, totals]).toEqual([2 * big.length, [2, 2 * big.length]]);
    const { size } = await fs.stat(zipped.createdPaths[0]);
    expect(size).toBeGreaterThan(big.length);
    expect(size).toBeLessThan(big.length * 1.2);

    bytes = 0;
    const extracted = await extractZip(zipped.createdPaths[0], undefined, ctx);
    expect(bytes).toBe(2 * big.length);
    for (const name of ['big.txt', 'big.jpg']) {
      expect(big.equals(await fs.readFile(path.join(extracted.createdPaths[0], name)))).toBe(true);
    }
  });

  it('leaves nothing behind when cancelled', async () => {
    const source = path.join(tmpDir, 'big.txt');
    await fs.writeFile(source, Buffer.alloc(5 * 1024 * 1024, 'x'));
    const zip = (await compressToZip([source])).createdPaths[0];
    const dest = path.join(tmpDir, 'dest');
    await fs.mkdir(dest);
    await fs.writeFile(path.join(dest, 'keep.txt'), 'keep');
    const before = (await fs.readdir(tmpDir)).sort();

    for (const run of [
      (ctx: object) => compressToZip([source], undefined, ctx),
      (ctx: object) => extractZip(zip, undefined, ctx),
      (ctx: object) => extractZip(zip, dest, ctx),
    ]) {
      const abort = new AbortController();
      const result = await run({ signal: abort.signal, onBytes: () => abort.abort() });
      expect(result).toMatchObject({ ok: false, cancelled: true });
      expect((await fs.readdir(tmpDir)).sort()).toEqual(before);
      expect(await fs.readdir(dest)).toEqual(['keep.txt']);
    }
  });

  it('removes only its own files when an archive turns out to be damaged', async () => {
    const zip = buildRawSingleEntryZip('sub/data.txt', Buffer.from('hello'));
    zip[zip.indexOf('hello')] ^= 1;
    await fs.writeFile(path.join(tmpDir, 'bad.zip'), zip);
    const dest = path.join(tmpDir, 'dest');
    await fs.mkdir(path.join(dest, 'sub'), { recursive: true });
    await fs.writeFile(path.join(dest, 'sub', 'data.txt'), 'mine');
    const result = await extractZip(path.join(tmpDir, 'bad.zip'), dest);
    expect(result.error).toContain('checksum mismatch');
    expect(await fs.readdir(path.join(dest, 'sub'))).toEqual(['data.txt']);
    expect(await fs.readFile(path.join(dest, 'sub', 'data.txt'), 'utf8')).toBe('mine');
  });

  it('reads ZIP64 archives', async () => {
    const plain = buildRawSingleEntryZip('big/data.txt', Buffer.from('zip64'));
    const eocd = Buffer.from(plain.subarray(plain.length - 22));
    const centralAt = eocd.readUInt32LE(16);
    const central = Buffer.from(plain.subarray(centralAt, plain.length - 22));
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(5n, 4);
    extra.writeBigUInt64LE(5n, 12);
    central.writeUInt32LE(0xffffffff, 20);
    central.writeUInt32LE(0xffffffff, 24);
    central.writeUInt16LE(extra.length, 30);
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeBigUInt64LE(1n, 24);
    record.writeBigUInt64LE(1n, 32);
    record.writeBigUInt64LE(BigInt(central.length + extra.length), 40);
    record.writeBigUInt64LE(BigInt(centralAt), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(centralAt + central.length + extra.length), 8);
    locator.writeUInt32LE(1, 16);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    const zip = path.join(tmpDir, 'z64.zip');
    const parts = [plain.subarray(0, centralAt), central, extra, record, locator, eocd];
    await fs.writeFile(zip, Buffer.concat(parts));

    expect(await listZipEntries(zip)).toEqual([
      { path: 'big/data.txt', sizeBytes: 5, isDirectory: false },
    ]);
    const result = await extractZip(zip);
    const file = path.join(result.createdPaths[0], 'big', 'data.txt');
    expect(await fs.readFile(file, 'utf8')).toBe('zip64');
  });

  it('extracts only the chosen entries', async () => {
    for (const name of ['a/one.txt', 'a/deep/two.txt', 'ab/three.txt']) {
      await fs.mkdir(path.dirname(path.join(tmpDir, 'src', name)), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'src', name), name);
    }
    const zip = (await compressToZip([path.join(tmpDir, 'src')])).createdPaths[0];
    const dest = path.join(tmpDir, 'dest');
    expect((await extractZip(zip, dest, {}, ['src/a/'])).ok).toBe(true);
    expect(await fs.readdir(path.join(dest, 'src'))).toEqual(['a']);
    expect(await fs.readdir(path.join(dest, 'src', 'a'))).toEqual(['deep', 'one.txt']);
  });

  it('extracts other formats with the tar program', async () => {
    await fs.mkdir(path.join(tmpDir, 'src'));
    await fs.writeFile(path.join(tmpDir, 'src', 'file.txt'), 'from tar');
    const archive = path.join(tmpDir, 'pack.tar.gz');
    execFileSync(TAR, ['-czf', archive, '-C', tmpDir, 'src']);
    expect((await listZipEntries(archive)).map((entry) => entry.path)).toEqual([
      'src/',
      'src/file.txt',
    ]);
    const result = await extractZip(archive);
    expect(result.createdPaths).toEqual([path.join(tmpDir, 'pack')]);
    expect(await fs.readFile(path.join(tmpDir, 'pack', 'src', 'file.txt'), 'utf8')).toBe('from tar');

    await fs.writeFile(path.join(tmpDir, 'broken.7z'), 'not an archive');
    const before = await fs.readdir(tmpDir);
    expect((await extractZip(path.join(tmpDir, 'broken.7z'))).error).toContain('.7z');
    expect(await fs.readdir(tmpDir)).toEqual(before);
  });
});
