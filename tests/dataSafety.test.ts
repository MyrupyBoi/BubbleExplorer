import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyItems,
  createFile,
  moveItems,
  trashItems,
  undoOperation,
} from '../electron/fsOperations';
import { disposeStaleBackups } from '../electron/replacedBackups';

async function exists(p: string): Promise<boolean> {
  return fs.lstat(p).then(
    () => true,
    () => false
  );
}

async function write(filePath: string, text: string): Promise<string> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, text);
  return filePath;
}

const read = (filePath: string): Promise<string> => fs.readFile(filePath, 'utf8');

/** Regression tests for the Phase 0 data-loss bugs listed in TAKEOVER.md. */
describe('data safety', () => {
  const ENV_KEYS = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'APPDATA'] as const;
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let tempDir: string;
  let src: string;
  let dest: string;
  let trashDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-data-safety-'));
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.XDG_DATA_HOME = path.join(tempDir, '.xdg-data');
    // These tests look inside the trash, so they need the one in the temporary folder.
    process.env.BUBBLEEXPLORER_NO_HELPER = '1';
    process.env.XDG_CONFIG_HOME = path.join(tempDir, '.xdg-config');
    process.env.APPDATA = path.join(tempDir, '.appdata');
    trashDir = path.join(tempDir, '.xdg-data', 'Trash', 'files');
    src = path.join(tempDir, 'src');
    dest = path.join(tempDir, 'dest');
    await fs.mkdir(src);
    await fs.mkdir(dest);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('0.1 replacing merges folders', () => {
    for (const [label, run] of [
      ['copy', copyItems],
      ['move', moveItems],
    ] as const) {
      it(`${label}: unrelated files in the destination folder survive`, async () => {
        await write(path.join(src, 'Photos', 'new.txt'), 'new');
        await write(path.join(src, 'Photos', 'shared.txt'), 'incoming');
        await write(path.join(src, 'Photos', 'sub', 'deep.txt'), 'deep');
        await write(path.join(dest, 'Photos', 'keep.txt'), 'keep');
        await write(path.join(dest, 'Photos', 'shared.txt'), 'existing');
        await write(path.join(dest, 'Photos', 'sub', 'keep-deep.txt'), 'keep deep');

        const res = await run([path.join(src, 'Photos')], dest, 'replace');
        expect(res.ok, res.error).toBe(true);
        expect(res.createdPaths).toEqual([path.join(dest, 'Photos')]);
        expect(await read(path.join(dest, 'Photos', 'keep.txt'))).toBe('keep');
        expect(await read(path.join(dest, 'Photos', 'sub', 'keep-deep.txt'))).toBe('keep deep');
        expect(await read(path.join(dest, 'Photos', 'new.txt'))).toBe('new');
        expect(await read(path.join(dest, 'Photos', 'shared.txt'))).toBe('incoming');
        expect(await read(path.join(dest, 'Photos', 'sub', 'deep.txt'))).toBe('deep');
        expect(await exists(path.join(src, 'Photos'))).toBe(label === 'copy');
      });
    }

    it('asks per file, and merges without asking when nothing collides', async () => {
      await write(path.join(src, 'Photos', 'a.txt'), 'a');
      await write(path.join(src, 'Photos', 'sub', 'b.txt'), 'b');
      await write(path.join(dest, 'Photos', 'sub', 'b.txt'), 'old b');
      const asked = await copyItems([path.join(src, 'Photos')], dest, 'ask');
      expect(asked.ok).toBe(false);
      expect(asked.conflicts?.map((c) => c.destPath)).toEqual([
        path.join(dest, 'Photos', 'sub', 'b.txt'),
      ]);
      expect(await exists(path.join(dest, 'Photos', 'a.txt'))).toBe(false);

      await fs.rm(path.join(dest, 'Photos', 'sub', 'b.txt'));
      expect((await copyItems([path.join(src, 'Photos')], dest, 'ask')).ok).toBe(true);
    });

    it('applies a different answer to each conflicting file', async () => {
      for (const name of ['r.txt', 'k.txt', 's.txt']) {
        await write(path.join(src, 'P', name), 'incoming');
        await write(path.join(dest, 'P', name), 'existing');
      }
      const at = (name: string): string => path.join(dest, 'P', name);
      const res = await copyItems([path.join(src, 'P')], dest, 'ask', {
        [at('r.txt')]: 'replace',
        [at('k.txt')]: 'keepBoth',
        [at('s.txt')]: 'skip',
      });
      expect(res.ok, res.error).toBe(true);
      expect(await read(at('r.txt'))).toBe('incoming');
      expect(await read(at('k.txt'))).toBe('existing');
      expect(await read(at('k - Copy.txt'))).toBe('incoming');
      expect(await read(at('s.txt'))).toBe('existing');
    });

    it('moving with Skip leaves the skipped file at its source', async () => {
      await write(path.join(src, 'P', 'dup.txt'), 'incoming');
      await write(path.join(src, 'P', 'ok.txt'), 'ok');
      await write(path.join(dest, 'P', 'dup.txt'), 'existing');
      const res = await moveItems([path.join(src, 'P')], dest, 'skip');
      expect(res.ok, res.error).toBe(true);
      expect(await read(path.join(src, 'P', 'dup.txt'))).toBe('incoming');
      expect(await read(path.join(dest, 'P', 'dup.txt'))).toBe('existing');
      expect(await read(path.join(dest, 'P', 'ok.txt'))).toBe('ok');
    });

    it('a copy that fails midway leaves the original file intact', async () => {
      const incoming = await write(path.join(src, 'report.txt'), 'incoming');
      const target = await write(path.join(dest, 'report.txt'), 'precious');
      const full = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      vi.spyOn(fs, 'copyFile').mockImplementation(async (_from, to) => {
        await fs.writeFile(to, 'inc');
        throw full;
      });
      vi.spyOn(fs, 'cp').mockRejectedValue(full);

      const res = await copyItems([incoming], dest, 'replace');
      expect(res.ok).toBe(false);
      expect(await read(target)).toBe('precious');
      expect(await fs.readdir(dest)).toEqual(['report.txt']);
    });

    it('restores the original when the final swap fails', async () => {
      const incoming = await write(path.join(src, 'report.txt'), 'incoming');
      const target = await write(path.join(dest, 'report.txt'), 'precious');
      const realRename = fs.rename.bind(fs);
      let failed = false;
      vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (String(to) === target && path.basename(String(from)).startsWith('.~bubble-')) {
          failed = true;
          throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        }
        return realRename(from, to);
      });
      const res = await copyItems([incoming], dest, 'replace');
      expect(failed).toBe(true);
      expect(res.ok).toBe(false);
      expect(await read(target)).toBe('precious');
      expect(await fs.readdir(dest)).toEqual(['report.txt']);
    });

    it('does not let two same-named sources overwrite each other', async () => {
      const one = await write(path.join(src, 'one', 'x.txt'), 'one');
      const two = await write(path.join(src, 'two', 'x.txt'), 'two');
      const res = await moveItems([one, two], dest, 'replace');
      expect(res.ok, res.error).toBe(true);
      const contents = await Promise.all(
        (await fs.readdir(dest)).map((name) => read(path.join(dest, name)))
      );
      expect(contents.sort()).toEqual(['one', 'two']);
    });

    it('refuses to replace a folder that contains the item being moved', async () => {
      await write(path.join(dest, 'P', 'keep.txt'), 'keep');
      const inner = await write(path.join(dest, 'P', 'P'), 'file named like its parent');
      const res = await moveItems([inner], dest, 'replace');
      expect(res.ok).toBe(false);
      expect(await read(path.join(dest, 'P', 'keep.txt'))).toBe('keep');
      expect(await read(inner)).toBe('file named like its parent');
    });
  });

  describe('0.2 undo sends results to the Recycle Bin', () => {
    it('undoing a create keeps the work in the Recycle Bin', async () => {
      const res = await createFile(tempDir, 'draft.txt');
      await fs.writeFile(res.createdPaths[0], 'an hour of work');
      expect((await undoOperation(res.undoRecord!)).ok).toBe(true);
      expect(await exists(res.createdPaths[0])).toBe(false);
      expect(await read(path.join(trashDir, 'draft.txt'))).toBe('an hour of work');
    });

    it('undoing a copy keeps edits in the Recycle Bin', async () => {
      const file = await write(path.join(src, 'notes.txt'), 'v1');
      const res = await copyItems([file], dest);
      await fs.writeFile(res.createdPaths[0], 'edited after copying');
      expect((await undoOperation(res.undoRecord!)).ok).toBe(true);
      expect(await read(path.join(trashDir, 'notes.txt'))).toBe('edited after copying');
    });

    it('undoing a merge removes only what the copy added', async () => {
      await write(path.join(src, 'P', 'new.txt'), 'new');
      await write(path.join(src, 'P', 'sub', 'x.txt'), 'x');
      await write(path.join(dest, 'P', 'keep.txt'), 'keep');
      const res = await copyItems([path.join(src, 'P')], dest, 'replace');
      expect((await undoOperation(res.undoRecord!)).ok).toBe(true);
      expect(await fs.readdir(path.join(dest, 'P'))).toEqual(['keep.txt']);
    });
  });

  describe('0.3 undoing a move never overwrites', () => {
    it('refuses when something new is at the original path', async () => {
      const original = await write(path.join(src, 'plan.txt'), 'moved');
      const res = await moveItems([original], dest);
      await fs.writeFile(original, 'newer file');
      const undo = await undoOperation(res.undoRecord!);
      expect(undo.ok).toBe(false);
      expect(undo.error).toContain('plan.txt');
      expect(await read(original)).toBe('newer file');
      expect(await read(path.join(dest, 'plan.txt'))).toBe('moved');
      // Once the path is free the same undo works.
      await fs.rm(original);
      expect((await undoOperation(undo.remainingRecord!)).ok).toBe(true);
      expect(await read(original)).toBe('moved');
    });
  });

  describe('0.4 undo brings back replaced items', () => {
    for (const [label, run] of [
      ['copy', copyItems],
      ['move', moveItems],
    ] as const) {
      it(`${label}: the replaced file is restored`, async () => {
        const incoming = await write(path.join(src, 'a.txt'), 'incoming');
        const target = await write(path.join(dest, 'a.txt'), 'original');
        const res = await run([incoming], dest, 'replace');
        expect(await read(target)).toBe('incoming');
        const undo = await undoOperation(res.undoRecord!);
        expect(undo.ok, undo.error).toBe(true);
        expect(await read(target)).toBe('original');
        expect(await read(incoming)).toBe('incoming');
      });

      it(`${label}: undoing a folder merge restores both sides`, async () => {
        await write(path.join(src, 'P', 'same.txt'), 'incoming');
        await write(path.join(src, 'P', 'sub', 'new.txt'), 'new');
        await write(path.join(dest, 'P', 'same.txt'), 'original');
        await write(path.join(dest, 'P', 'keep.txt'), 'keep');
        const res = await run([path.join(src, 'P')], dest, 'replace');
        const undo = await undoOperation(res.undoRecord!);
        expect(undo.ok, undo.error).toBe(true);
        expect((await fs.readdir(path.join(dest, 'P'))).sort()).toEqual(['keep.txt', 'same.txt']);
        expect(await read(path.join(dest, 'P', 'same.txt'))).toBe('original');
        expect(await read(path.join(src, 'P', 'same.txt'))).toBe('incoming');
        expect(await read(path.join(src, 'P', 'sub', 'new.txt'))).toBe('new');
      });
    }
  });

  describe('0.5 undo after a delete', () => {
    it('restores an item when its Recycle Bin location is known', async () => {
      const file = await write(path.join(src, 'gone.txt'), 'content');
      const res = await trashItems([file]);
      expect(res.undoRecord?.kind).toBe('trash');
      const undo = await undoOperation(res.undoRecord!);
      expect(undo.ok, undo.error).toBe(true);
      expect(await read(file)).toBe('content');
    });

    it('says so when the location is unknown, instead of undoing something else', async () => {
      const undo = await undoOperation({
        kind: 'trash',
        items: [{ originalPath: path.join(src, 'gone.txt'), trashedPath: null }],
      });
      expect(undo.ok).toBe(false);
      expect(undo.error).toMatch(/can.t be undone/i);
      expect(undo.remainingRecord).toBeUndefined();
    });

    it('does not overwrite a newer file when restoring', async () => {
      const file = await write(path.join(src, 'gone.txt'), 'old');
      const res = await trashItems([file]);
      await fs.writeFile(file, 'newer');
      expect((await undoOperation(res.undoRecord!)).ok).toBe(false);
      expect(await read(file)).toBe('newer');
    });
  });

  describe('moves across volumes', () => {
    /** Makes `src` behave like a different volume from everything else. */
    function splitVolumes(): void {
      const realRename = fs.rename.bind(fs);
      const inSrc = (p: unknown): boolean => String(p).startsWith(src + path.sep);
      vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (inSrc(from) !== inSrc(to)) {
          throw Object.assign(new Error('cross-device'), { code: 'EXDEV' });
        }
        return realRename(from, to);
      });
    }

    it('moves a folder, replaces a file, and undoes both', async () => {
      splitVolumes();
      await write(path.join(src, 'Dir', 'sub', 'a.txt'), 'a');
      const file = await write(path.join(src, 'same.txt'), 'incoming');
      await write(path.join(dest, 'same.txt'), 'original');
      const res = await moveItems([path.join(src, 'Dir'), file], dest, 'replace');
      expect(res.ok, res.error).toBe(true);
      expect(await fs.readdir(src)).toEqual([]);
      expect(await read(path.join(dest, 'Dir', 'sub', 'a.txt'))).toBe('a');
      expect(await read(path.join(dest, 'same.txt'))).toBe('incoming');
      expect(res.undoRecord).toMatchObject({
        kind: 'move',
        moves: [{ fromPath: path.join(src, 'Dir'), toPath: path.join(dest, 'Dir') }, {}],
      });

      const undo = await undoOperation(res.undoRecord!);
      expect(undo.ok, undo.error).toBe(true);
      expect(await read(path.join(src, 'Dir', 'sub', 'a.txt'))).toBe('a');
      expect(await read(file)).toBe('incoming');
      expect(await fs.readdir(dest)).toEqual(['same.txt']);
      expect(await read(path.join(dest, 'same.txt'))).toBe('original');
    });

    it('a failure partway leaves every file in exactly one place', async () => {
      splitVolumes();
      for (const name of ['1.txt', '2.txt', '3.txt']) await write(path.join(src, 'Dir', name), name);
      const realCopy = fs.copyFile.bind(fs);
      vi.spyOn(fs, 'copyFile').mockImplementation(async (from, to, mode) => {
        if (String(from).endsWith('2.txt')) {
          throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        }
        return realCopy(from, to, mode);
      });
      const res = await moveItems([path.join(src, 'Dir')], dest);
      expect(res.ok).toBe(false);
      const left = await fs.readdir(path.join(src, 'Dir'));
      const moved = await fs.readdir(path.join(dest, 'Dir'));
      expect([...left, ...moved].sort()).toEqual(['1.txt', '2.txt', '3.txt']);

      vi.mocked(fs.copyFile).mockRestore();
      const undo = await undoOperation(res.undoRecord!);
      expect(undo.ok, undo.error).toBe(true);
      expect((await fs.readdir(path.join(src, 'Dir'))).sort()).toEqual(['1.txt', '2.txt', '3.txt']);
      expect(await fs.readdir(dest)).toEqual([]);
    });
  });

  describe('replaced-file backups', () => {
    it('go to the Recycle Bin once their undo entry can no longer be used', async () => {
      const incoming = await write(path.join(src, 'a.txt'), 'incoming');
      await write(path.join(dest, 'a.txt'), 'original');
      const res = await copyItems([incoming], dest, 'replace');
      const record = res.undoRecord as { replaced: Array<{ backupPath: string }> };
      const { backupPath } = record.replaced[0];
      expect(await read(backupPath)).toBe('original');

      await disposeStaleBackups();
      expect(await exists(backupPath)).toBe(false);
      const [batch] = await fs.readdir(trashDir);
      expect(batch).toMatch(/^Files replaced /);
      expect(await read(path.join(trashDir, batch, 'a.txt'))).toBe('original');
    });

    it('leave no empty folders behind after an undo', async () => {
      const incoming = await write(path.join(src, 'a.txt'), 'incoming');
      await write(path.join(dest, 'a.txt'), 'original');
      const res = await copyItems([incoming], dest, 'replace');
      const record = res.undoRecord as { replaced: Array<{ backupPath: string }> };
      expect((await undoOperation(res.undoRecord!)).ok).toBe(true);
      expect(await exists(path.dirname(path.dirname(record.replaced[0].backupPath)))).toBe(false);
    });
  });
});
