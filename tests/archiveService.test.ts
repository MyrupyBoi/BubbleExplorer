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
});
