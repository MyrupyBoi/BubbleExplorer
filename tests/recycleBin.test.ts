import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteItemsPermanent, trashItems, undoOperation } from '../electron/fsOperations';
import { listRecycleBin, parseRecycleInfo } from '../electron/recycleBin';

const DELETED = Date.UTC(2026, 0, 2, 3, 4, 5);
const ORIGINAL = 'C:\\Users\\me\\Ordner ü\\notes.txt';

function recycleInfo(version: 1 | 2, originalPath: string): Buffer {
  const name = Buffer.from(`${originalPath}\0`, 'utf16le');
  const header = Buffer.alloc(version === 2 ? 28 : 24);
  header.writeBigInt64LE(BigInt(version), 0);
  header.writeBigInt64LE(5_000_000_000n, 8);
  header.writeBigInt64LE(BigInt(DELETED) * 10_000n + 116_444_736_000_000_000n, 16);
  if (version === 2) header.writeInt32LE(originalPath.length + 1, 24);
  const fixed = version === 1 ? Buffer.alloc(520 - name.length, 0) : Buffer.alloc(0);
  return Buffer.concat([header, name, fixed]);
}

describe('Recycle Bin', () => {
  it.each([1, 2] as const)('reads version %i of the info files', (version) => {
    expect(parseRecycleInfo(recycleInfo(version, ORIGINAL))).toEqual({
      originalPath: ORIGINAL,
      sizeBytes: 5_000_000_000,
      deletedMs: DELETED,
    });
  });

  it('ignores damaged info files', () => {
    expect(parseRecycleInfo(Buffer.alloc(0))).toBeNull();
    expect(parseRecycleInfo(Buffer.alloc(600))).toBeNull();
    expect(parseRecycleInfo(recycleInfo(2, ''))).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('Recycle Bin view', () => {
  let dir = '';
  const savedDataHome = process.env.XDG_DATA_HOME;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-bin-'));
    process.env.XDG_DATA_HOME = path.join(dir, 'data');
  });
  afterEach(async () => {
    if (savedDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = savedDataHome;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('lists, restores and permanently deletes', async () => {
    const keep = path.join(dir, 'keep me ü.txt');
    const drop = path.join(dir, 'drop');
    await fs.writeFile(keep, 'kept');
    await fs.mkdir(drop);
    await fs.writeFile(path.join(drop, 'inner.txt'), 'x');
    expect(await listRecycleBin()).toEqual({ ok: true, items: [] });

    await trashItems([keep, drop]);
    const { items } = await listRecycleBin();
    expect(items.map((item) => item.originalPath).sort()).toEqual([drop, keep].sort());

    const kept = items.filter((item) => item.originalPath === keep);
    expect((await undoOperation({ kind: 'trash', items: kept })).ok).toBe(true);
    expect(await fs.readFile(keep, 'utf8')).toBe('kept');

    const dropped = items.filter((item) => item.originalPath === drop);
    expect((await deleteItemsPermanent(dropped.map((item) => item.trashedPath))).ok).toBe(true);
    expect((await listRecycleBin()).items).toEqual([]);
    expect(await fs.readdir(path.join(dir, 'data', 'Trash', 'info'))).toEqual([]);
  });
});
