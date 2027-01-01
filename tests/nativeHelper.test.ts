import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setCloudPinned } from '../electron/cloudFiles';
import { runDriveCommand } from '../electron/driveService';
import { createFile, trashItems, undoOperation } from '../electron/fsOperations';
import { listDirectory, listDrives } from '../electron/fsService';
import { getItemDetails } from '../electron/itemDetails';
import { callHelper, callIsolatedHelper, hasHelper } from '../electron/nativeHelper';
import { listRecycleBin } from '../electron/recycleBin';
import { NETWORK_PATH } from '../shared/types';

// Only Windows builds have the helper. CI sets this so that a missing one fails instead of skipping.
const required = process.env.BUBBLE_HELPER_REQUIRED === '1';

describe.skipIf(!hasHelper() && !required)('Windows helper', () => {
  let dir: string;
  const write = async (name: string, content = name): Promise<string> => {
    const file = path.join(dir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  };

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'bubble helper & ü-')));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

  it('reports unknown commands and Windows errors', async () => {
    await expect(callHelper('nope')).rejects.toThrow('Unknown command');
    await expect(callHelper('list', { path: path.join(dir, 'gone') })).rejects.toMatchObject({
      code: 'ENOENT',
      win32: 3,
    });
  });

  it('lists drives quickly', async () => {
    await callHelper('ping');
    const began = Date.now();
    const drives = await listDrives();
    expect(Date.now() - began).toBeLessThan(2000);
    const system = drives.find((d) => d.path === 'C:\\');
    expect(system?.driveMeta).toMatchObject({ letter: 'C:', driveType: 'Fixed', format: 'NTFS' });
    expect(system?.driveMeta?.totalBytes).toBeGreaterThan(1e9);
  });

  it('lists names, sizes, dates and attributes, also below very long paths', async () => {
    await write('日本語 file.txt', '12345');
    const hidden = await write('hidden.txt');
    execFileSync('attrib', ['+h', hidden]);
    const deep = path.join(dir, ...Array.from({ length: 12 }, (_, i) => `${i}`.repeat(30)));
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, 'deep.txt'), 'x');

    type Row = [string, number, number, number, number, number];
    const rows = await callHelper<Row[]>('list', { path: dir });
    const named = new Map(rows.map((row) => [row[0], row]));
    expect([...named.keys()].sort()).toEqual((await fs.readdir(dir)).sort());
    const stat = await fs.stat(path.join(dir, '日本語 file.txt'));
    const [, attributes, size, modified, created, tag] = named.get('日本語 file.txt')!;
    expect(size).toBe(5);
    expect(Math.abs(modified - stat.mtimeMs)).toBeLessThan(2);
    expect(Math.abs(created - stat.birthtimeMs)).toBeLessThan(2);
    expect([attributes & 2, tag]).toEqual([0, 0]);
    expect(named.get('hidden.txt')![1] & 2).toBe(2);
    expect((await callHelper<Row[]>('list', { path: deep })).map((row) => row[0])).toEqual(['deep.txt']);
  });

  it('changes only the attributes it is asked to', async () => {
    const file = await write('a.txt');
    await callHelper('setAttributes', { paths: [file], add: 2 });
    expect(execFileSync('attrib', [file], { encoding: 'utf8' })).toMatch(/^A\s+H/);
    await callHelper('setAttributes', { paths: [file], remove: 2 });
    expect(execFileSync('attrib', [file], { encoding: 'utf8' })).toMatch(/^A\s+[A-Z]:/);
    const [attributes, missing] = await callHelper<Array<number | null>>('attributes', {
      paths: [file, path.join(dir, 'gone')],
    });
    expect([attributes! & 0x20, missing]).toEqual([0x20, null]);
  });

  it('sends items to the Recycle Bin, and undo brings them back', async () => {
    const file = await write('delete me.txt', 'precious');
    await write('folder/inner/keep.txt', 'also precious');
    const folder = path.join(dir, 'folder');
    const result = await trashItems([file, folder, path.join(dir, 'gone.txt')]);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('gone.txt');
    expect(await fs.readdir(dir)).toEqual([]);

    const record = result.undoRecord!;
    expect(record.kind).toBe('trash');
    const trashed = record.kind === 'trash' ? record.items.map((item) => item.trashedPath!) : [];
    for (const location of trashed) expect(location).toMatch(/\\\$Recycle\.Bin\\S-1-[^\\]+\\\$R/i);

    expect(await undoOperation(record)).toEqual({ ok: true });
    expect(await fs.readFile(file, 'utf8')).toBe('precious');
    expect(await fs.readFile(path.join(folder, 'inner/keep.txt'), 'utf8')).toBe('also precious');
    for (const location of trashed) {
      const info = location.replace(/\$R([^\\]*)$/, '$I$1');
      await expect(fs.lstat(info)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('undoing a new file sends it to the Recycle Bin, also when asked for by its short name', async () => {
    const created = await createFile(dir, 'a rather long file name.txt', 'work');
    const file = created.createdPaths[0];
    const script = `(New-Object -ComObject Scripting.FileSystemObject).GetFile('${file}').ShortPath`;
    const short = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
    // Starting PowerShell can take seconds on a busy machine. The undo itself may not.
    const began = Date.now();
    const undone = await undoOperation({ kind: 'create', paths: [short.trim()] });
    expect(Date.now() - began).toBeLessThan(3000);
    expect(undone).toEqual({ ok: true });
    expect(await fs.readdir(dir)).toEqual([]);
  }, 30_000);

  // Replaces what is on the clipboard, so it stays off people's own machines.
  it.runIf(process.env.CI)('shares copied and cut files through the Windows clipboard', async () => {
    const file = await write('clip ü.txt');
    interface Clip {
      sequence: number;
      paths: string[];
      cut: boolean;
    }
    const { sequence } = await callHelper<Clip>('clipboardWrite', { paths: [file, dir], mode: 'cut' });
    expect(await callHelper<Clip>('clipboardRead')).toMatchObject({
      paths: [file, dir],
      cut: true,
      sequence,
    });
    const powershell = (script: string): string =>
      execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
        encoding: 'utf8',
      }).trim();
    expect(powershell('(Get-Clipboard -Format FileDropList).Count')).toBe('2');
    powershell(`Set-Clipboard -LiteralPath '${file}'`);
    expect(await callHelper<Clip>('clipboardRead')).toMatchObject({ paths: [file], cut: false });
    // Something else was copied since, so this must leave the clipboard alone.
    expect(await callHelper('clipboardClear', { sequence })).toBe(false);
    expect((await callHelper<Clip>('clipboardRead')).paths).toEqual([file]);
    expect(await callHelper('clipboardClear')).toBe(true);
    expect((await callHelper<Clip>('clipboardRead')).paths).toEqual([]);
  }, 30_000);

  it('copies with progress, keeps alternate streams, never overwrites, and can be cancelled', async () => {
    const source = path.join(dir, 'big.bin');
    await fs.writeFile(source, Buffer.alloc(300 * 1024 * 1024, 7));
    await fs.writeFile(`${source}:Zone.Identifier`, '[ZoneTransfer]');
    const copy = path.join(dir, 'copy.bin');
    await callHelper('copyFile', { from: source, to: copy });
    expect((await fs.stat(copy)).size).toBe(300 * 1024 * 1024);
    expect(await fs.readFile(`${copy}:Zone.Identifier`, 'utf8')).toBe('[ZoneTransfer]');
    await expect(callHelper('copyFile', { from: source, to: copy })).rejects.toMatchObject({
      code: 'EEXIST',
    });

    const cancelled = path.join(dir, 'cancelled.bin');
    const abort = new AbortController();
    const copying = callHelper('copyFile', { from: source, to: cancelled }, { signal: abort.signal });
    abort.abort();
    await expect(copying).rejects.toMatchObject({ code: 'ECANCELED' });
    await expect(fs.lstat(cancelled)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);

  it('names the program that has a file open', async () => {
    const file = await write('open.txt');
    const handle = await fs.open(file, 'r+');
    try {
      const found = await callHelper<Array<{ pid: number; name: string }>>('lockers', { paths: [file] });
      expect(found.map((program) => program.pid)).toContain(process.pid);
      expect(found.every((program) => program.name.length > 0)).toBe(true);
    } finally {
      await handle.close();
    }
    expect(await callHelper('lockers', { paths: [file] })).toEqual([]);
  });

  it('reads Windows properties', async () => {
    const png = path.resolve(__dirname, '../build/icon.png');
    const [row] = await callHelper<Array<Record<string, string>>>('details', {
      paths: [png],
      names: ['System.Image.Dimensions', 'System.ItemTypeText'],
    });
    expect(row['System.Image.Dimensions']).toMatch(/\d+.*x.*\d+/);
  });

  it('fills the extra columns of the details view', async () => {
    const png = path.resolve(__dirname, '../build/icon.png');
    const text = await write('a.txt');
    const [image, other] = await getItemDetails([png, text], ['created', 'dimensions', 'length']);
    expect(image.dimensions).toMatch(/\d+.*x.*\d+/);
    expect(other).toEqual({});
  });

  it('lists what is in the Recycle Bin and restores it', async () => {
    const file = await write('in the bin ü.txt', 'kept');
    await trashItems([file]);
    const listing = await listRecycleBin();
    expect(listing.ok).toBe(true);
    const found = listing.items.filter((item) => item.originalPath === file);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ sizeBytes: 4, isDirectory: false });
    expect(Math.abs(Date.now() - found[0].deletedMs)).toBeLessThan(60_000);
    expect((await undoOperation({ kind: 'trash', items: found })).ok).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe('kept');
    expect((await listRecycleBin()).items.some((item) => item.originalPath === file)).toBe(false);
  });

  it('never erases an item that has no Recycle Bin, such as one on a network drive', async () => {
    const file = await write('on a share.txt', 'kept');
    const shared = file.replace(/^([a-z]):/i, '\\\\localhost\\$1$$');
    expect(await fs.readFile(shared, 'utf8')).toBe('kept');
    const result = await trashItems([shared]);
    expect(result.notRecyclable).toEqual([shared]);
    expect(result.undoRecord).toBeUndefined();
    expect(await fs.readFile(file, 'utf8')).toBe('kept');
  });

  it('marks files as kept or only online, for folders with everything in them', async () => {
    const inner = await write('cloud/inner/a.txt');
    const cloud = path.join(dir, 'cloud');
    const read = async (target: string): Promise<number> =>
      (await callHelper<number[]>('attributes', { paths: [target] }))[0];
    expect((await setCloudPinned([cloud], true)).ok).toBe(true);
    for (const target of [cloud, inner]) expect((await read(target)) & 0x8_0000).not.toBe(0);
    expect((await setCloudPinned([cloud], false)).ok).toBe(true);
    for (const target of [cloud, inner]) expect((await read(target)) & 0x18_0000).toBe(0x10_0000);
    expect(await fs.readFile(inner, 'utf8')).toBe('cloud/inner/a.txt');
  });

  it('lists the shares of a server and explains a server that is not there', async () => {
    const shares = await listDirectory('\\\\localhost', { showHidden: false, foldersOnly: false });
    expect(shares.error).toBeUndefined();
    expect(shares.parentPath).toBe(NETWORK_PATH);
    const missing = await runDriveCommand('eject', 'not a drive');
    expect(missing.ok).toBe(false);
    expect(missing.error).toBeTruthy();
  });

  it('runs file operations through Windows itself', async () => {
    await write('from/a.txt', 'moved');
    const to = path.join(dir, 'to');
    await fs.mkdir(to);
    const run = (args: object): Promise<unknown> =>
      callIsolatedHelper('fileOperation', args, { timeoutMs: 20_000 });
    const source = path.join(dir, 'from', 'a.txt');
    expect(await run({ operation: 'move', paths: [source], destination: to })).toEqual({ cancelled: false });
    expect(await fs.readFile(path.join(to, 'a.txt'), 'utf8')).toBe('moved');
    await run({ operation: 'rename', paths: [path.join(to, 'a.txt')], name: 'b.txt' });
    await run({ operation: 'newFolder', paths: [to], name: 'made' });
    expect((await fs.readdir(to)).sort()).toEqual(['b.txt', 'made']);
  }, 30_000);

  // These open real menus and windows, which would get in the way on someone's own computer.
  describe.runIf(process.env.CI)('windows of its own', () => {
    const powershell = (script: string): string =>
      execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
        encoding: 'utf8',
      }).trim();
    const until = async (check: () => boolean, what: string): Promise<void> => {
      for (const end = Date.now() + 15_000; Date.now() < end; ) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(`Timed out waiting for ${what}`);
    };
    /** Titles of visible windows containing `text`. Get-Process misses windows that have an owner. */
    const windowTitles = (text: string, close = false): string =>
      powershell(`Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices;
        public static class W { delegate bool P(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
        public static string Find(string text, bool close) { var all = ""; EnumWindows((h, l) => { var s = new StringBuilder(300);
          GetWindowText(h, s, 300); if (IsWindowVisible(h) && s.ToString().Contains(text)) { all += s + ";"; if (close) PostMessage(h, 16, IntPtr.Zero, IntPtr.Zero); }
          return true; }, IntPtr.Zero); return all; } }'
        [W]::Find('${text}', $${close})`).trim();

    it('shows the Windows menu and reports that it was closed', async () => {
      const file = await write('menu.txt');
      for (const args of [{ paths: [file] }, { paths: [dir], background: true }]) {
        let shown = (): void => {};
        const opened = new Promise<void>((resolve) => (shown = resolve));
        const result = callIsolatedHelper('shellMenu', args, { onEvent: shown, timeoutMs: 25_000 });
        await Promise.race([opened, result]);
        await new Promise((resolve) => setTimeout(resolve, 800));
        powershell("(New-Object -ComObject WScript.Shell).SendKeys('{ESC}{ESC}')");
        expect(await result).toEqual({});
      }
    }, 60_000);

    it('opens the Windows Properties dialog and stays until it is closed', async () => {
      const file = await write('props file.txt');
      expect(await callIsolatedHelper('verb', { paths: [file], verb: 'properties' })).toBe(true);
      await until(() => windowTitles('props file') !== '', 'the dialog');
      windowTitles('props file', true);
      await until(() => windowTitles('props file') === '', 'the dialog to close');
    }, 60_000);
  });
});
