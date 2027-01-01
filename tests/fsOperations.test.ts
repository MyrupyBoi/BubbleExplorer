import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  copyItems,
  createFile,
  createFolder,
  deleteItemsPermanent,
  duplicateItems,
  generateCopyName,
  moveItems,
  renameItem,
  trashItems,
  undoOperation,
  validateEntryName,
} from '../electron/fsOperations';
import { isDriveRoot } from '../electron/fsService';
import { NETWORK_PATH } from '../shared/types';

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

describe('fsOperations', () => {
  let tempDir: string;
  let savedXdgDataHome: string | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-fs-ops-'));
    savedXdgDataHome = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = path.join(tempDir, '.xdg-data');
    // These tests look inside the trash, so they need the one in the temporary folder.
    process.env.BUBBLEEXPLORER_NO_HELPER = '1';
  });

  afterEach(async () => {
    if (savedXdgDataHome === undefined) {
      delete process.env.XDG_DATA_HOME;
    } else {
      process.env.XDG_DATA_HOME = savedXdgDataHome;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('validates entry names against Windows illegal chars, control chars, dots/spaces, and DOS names', () => {
    const valid = ['report.pdf', '.env', '.gitignore', 'Notes (2027)', 'COM10', 'console.log'];
    for (const name of valid) {
      expect(validateEntryName(name)).toEqual({ ok: true, trimmed: name });
    }

    const forbiddenChars = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    for (const ch of forbiddenChars) {
      const res = validateEntryName(`bad${ch}name.txt`);
      expect(res.ok).toBe(false);
    }

    const invalidNames = [
      '',
      '   ',
      '.',
      '..',
      'trailing.',
      'trailing ',
      'bad\x00name',
      'bad\nname',
      'CON',
      'prn',
      'Aux',
      'nul.txt',
      'COM1',
      'COM9.log',
      'LPT1',
      'lpt9.tar.gz',
    ];
    for (const name of invalidNames) {
      const res = validateEntryName(name);
      expect(res.ok, `expected "${name}" to be invalid`).toBe(false);
    }
  });

  it('generates collision-safe copy names for files, dotfiles, and folders', async () => {
    const taken = new Set<string>([
      path.join(tempDir, 'report - Copy.pdf'),
      path.join(tempDir, '.env - Copy'),
    ]);
    const check = async (p: string) => taken.has(p);

    expect(await generateCopyName(tempDir, 'report.pdf', check)).toBe('report - Copy (2).pdf');
    expect(await generateCopyName(tempDir, '.env', check)).toBe('.env - Copy (2)');
    expect(await generateCopyName(tempDir, 'Folder', check)).toBe('Folder - Copy');
  });

  it('creates folders and files and supports undo', async () => {
    const folderRes = await createFolder(tempDir, 'Projects');
    expect(folderRes.ok).toBe(true);
    expect(folderRes.createdPaths).toEqual([path.join(tempDir, 'Projects')]);
    expect(await exists(path.join(tempDir, 'Projects'))).toBe(true);
    expect((await createFolder(tempDir, 'Projects')).ok).toBe(false);

    const fileRes = await createFile(tempDir, 'readme.md', '# Hello');
    expect(fileRes.ok).toBe(true);
    expect(await fs.readFile(path.join(tempDir, 'readme.md'), 'utf8')).toBe('# Hello');
    expect((await createFile(tempDir, 'readme.md')).ok).toBe(false);

    expect((await undoOperation(fileRes.undoRecord!)).ok).toBe(true);
    expect(await exists(path.join(tempDir, 'readme.md'))).toBe(false);
    expect((await undoOperation(folderRes.undoRecord!)).ok).toBe(true);
    expect(await exists(path.join(tempDir, 'Projects'))).toBe(false);
  });

  it('renames items including case-only rename and undo', async () => {
    const filePath = path.join(tempDir, 'notes.txt');
    await fs.writeFile(filePath, 'memo');

    const res = await renameItem(filePath, 'journal.txt');
    expect(res.ok).toBe(true);
    const renamedPath = path.join(tempDir, 'journal.txt');
    expect(await exists(renamedPath)).toBe(true);
    expect(await exists(filePath)).toBe(false);
    expect(res.undoRecord).toEqual({
      kind: 'rename',
      oldPath: filePath,
      newPath: renamedPath,
    });

    const caseRes = await renameItem(renamedPath, 'Journal.txt');
    expect(caseRes.ok).toBe(true);
    const upperPath = path.join(tempDir, 'Journal.txt');
    expect(await fs.readdir(tempDir)).toContain('Journal.txt');
    expect(caseRes.undoRecord).toEqual({
      kind: 'rename',
      oldPath: renamedPath,
      newPath: upperPath,
    });

    expect((await undoOperation(caseRes.undoRecord!)).ok).toBe(true);
    expect(await fs.readdir(tempDir)).toContain('journal.txt');
    expect((await undoOperation(res.undoRecord!)).ok).toBe(true);
    expect(await exists(filePath)).toBe(true);
  });

  it('copies recursively, handles same-dir naming, conflicts, and self-copy guard', async () => {
    const srcFolder = path.join(tempDir, 'src');
    const destFolder = path.join(tempDir, 'dest');
    await fs.mkdir(path.join(srcFolder, 'nested'), { recursive: true });
    await fs.mkdir(destFolder);
    const srcFile = path.join(srcFolder, 'data.txt');
    await fs.writeFile(srcFile, 'original');
    await fs.writeFile(path.join(srcFolder, 'nested', 'deep.txt'), 'deep');

    // Same-dir auto copy naming
    const sameDirCopy = await copyItems([srcFile], srcFolder);
    expect(sameDirCopy.ok).toBe(true);
    expect(sameDirCopy.createdPaths).toEqual([path.join(srcFolder, 'data - Copy.txt')]);

    // Guard against copying folder into itself or descendant
    expect((await copyItems([srcFolder], srcFolder)).ok).toBe(false);
    expect((await copyItems([srcFolder], path.join(srcFolder, 'nested'))).ok).toBe(false);

    // Recursive folder copy
    const dirCopy = await copyItems([srcFolder], destFolder);
    expect(dirCopy.ok).toBe(true);
    expect(await fs.readFile(path.join(destFolder, 'src', 'nested', 'deep.txt'), 'utf8')).toBe('deep');

    // Conflict handling: ask / skip / keepBoth / replace
    const destFile = path.join(destFolder, 'data.txt');
    await fs.writeFile(destFile, 'existing');

    const askRes = await copyItems([srcFile], destFolder, 'ask');
    expect(askRes.ok).toBe(false);
    expect(askRes.conflicts).toHaveLength(1);
    expect(askRes.conflicts?.[0].name).toBe('data.txt');

    const skipRes = await copyItems([srcFile], destFolder, 'skip');
    expect(skipRes.ok).toBe(true);
    expect(skipRes.createdPaths).toEqual([]);
    expect(await fs.readFile(destFile, 'utf8')).toBe('existing');

    const keepBothRes = await copyItems([srcFile], destFolder, 'keepBoth');
    expect(keepBothRes.ok).toBe(true);
    expect(keepBothRes.createdPaths).toEqual([path.join(destFolder, 'data - Copy.txt')]);
    expect(await fs.readFile(path.join(destFolder, 'data - Copy.txt'), 'utf8')).toBe('original');

    const replaceRes = await copyItems([srcFile], destFolder, 'replace');
    expect(replaceRes.ok).toBe(true);
    expect(await fs.readFile(destFile, 'utf8')).toBe('original');

    // Undo copy removes created items
    expect((await undoOperation(dirCopy.undoRecord!)).ok).toBe(true);
    expect(await exists(path.join(destFolder, 'src'))).toBe(false);
  });

  it('moves items with conflict handling, self-move guard, and undo', async () => {
    const dirA = path.join(tempDir, 'a');
    const dirB = path.join(tempDir, 'b');
    await fs.mkdir(path.join(dirA, 'child'), { recursive: true });
    await fs.mkdir(dirB);
    const fileA = path.join(dirA, 'move-me.txt');
    await fs.writeFile(fileA, 'payload');

    expect((await moveItems([dirA], path.join(dirA, 'child'))).ok).toBe(false);

    const moved = await moveItems([fileA], dirB);
    expect(moved.ok).toBe(true);
    expect(await exists(fileA)).toBe(false);
    expect(await fs.readFile(path.join(dirB, 'move-me.txt'), 'utf8')).toBe('payload');

    expect((await undoOperation(moved.undoRecord!)).ok).toBe(true);
    expect(await fs.readFile(fileA, 'utf8')).toBe('payload');
    expect(await exists(path.join(dirB, 'move-me.txt'))).toBe(false);
  });

  it('duplicates items, moves items to trash, and permanently deletes items', async () => {
    const file = path.join(tempDir, 'item.txt');
    await fs.writeFile(file, 'content');

    const dup = await duplicateItems([file]);
    expect(dup.ok).toBe(true);
    expect(dup.createdPaths).toEqual([path.join(tempDir, 'item - Copy.txt')]);
    expect(await exists(dup.createdPaths[0])).toBe(true);

    const trashRes = await trashItems([dup.createdPaths[0]]);
    expect(trashRes.ok).toBe(true);
    expect(await exists(dup.createdPaths[0])).toBe(false);
    const trashFiles = await fs.readdir(path.join(process.env.XDG_DATA_HOME!, 'Trash', 'files'));
    expect(trashFiles).toContain('item - Copy.txt');

    const delRes = await deleteItemsPermanent([file]);
    expect(delRes.ok).toBe(true);
    expect(await exists(file)).toBe(false);

    const missingDel = await deleteItemsPermanent([path.join(tempDir, 'missing.txt')]);
    expect(missingDel.ok).toBe(false);
    expect(missingDel.error).toBeTruthy();
  });

  // On Windows, path.resolve('\\\\nas') is C:\nas: a folder that has nothing to do with the computer.
  it('refuses to change a computer on the network', async () => {
    for (const server of ['\\\\nas', '\\\\nas\\', NETWORK_PATH]) {
      const results = [
        await trashItems([server]),
        await deleteItemsPermanent([server]),
        await renameItem(server, 'other'),
        await copyItems([server], tempDir, 'keepBoth'),
        await moveItems([server], tempDir, 'keepBoth'),
        await duplicateItems([server]),
        await createFolder(server, 'new'),
      ];
      for (const result of results) {
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/cannot|can't|open a/i);
      }
      expect(isDriveRoot(server)).toBe(true);
    }
  });
});
