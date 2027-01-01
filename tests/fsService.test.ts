import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NETWORK_PATH, THIS_PC_PATH } from '../shared/types';
import {
  DirectoryWatcher,
  RECYCLE_BIN_PATH,
  buildBreadcrumbs,
  computeChecksum,
  getItemProperties,
  getKnownFolders,
  isDriveRoot,
  listDirectory,
  listDrives,
  openFileDefault,
  openRecycleBin,
  readFilePreview,
  resolvePathInput,
  revealInExplorer,
  setReadOnly,
} from '../electron/fsService';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const onWindows = process.platform === 'win32';

describe('fsService', () => {
  let tempDir: string;
  const savedEnvVars: Record<string, string | undefined> = {};

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-fs-service-'));
    savedEnvVars.BUBBLE_TEST_DIR = process.env.BUBBLE_TEST_DIR;
    savedEnvVars.XDG_DATA_HOME = process.env.XDG_DATA_HOME;
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(savedEnvVars)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it.runIf(onWindows)('handles drive and share roots in isDriveRoot and buildBreadcrumbs', () => {
    expect(isDriveRoot('C:\\')).toBe(true);
    expect(isDriveRoot('C:\\Users')).toBe(false);
    expect(buildBreadcrumbs('C:\\Users\\me')).toEqual([
      { label: 'This PC', path: THIS_PC_PATH },
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'me', path: 'C:\\Users\\me' },
    ]);
  });

  it.runIf(onWindows)('lists the system drive with its size', async () => {
    const drives = await listDrives();
    const system = drives.find((d) => d.path.toUpperCase() === 'C:\\');
    expect(system?.kind).toBe('drive');
    expect(system?.driveMeta?.totalBytes).toBeGreaterThan(0);
  });

  it.skipIf(onWindows)('handles POSIX roots cleanly in isDriveRoot and buildBreadcrumbs', () => {
    expect(isDriveRoot('/')).toBe(true);
    expect(isDriveRoot('/tmp')).toBe(false);
    expect(isDriveRoot('/tmp/foo/bar')).toBe(false);
    expect(isDriveRoot('')).toBe(false);

    expect(buildBreadcrumbs(THIS_PC_PATH)).toEqual([{ label: 'This PC', path: THIS_PC_PATH }]);
    expect(buildBreadcrumbs('/')).toEqual([
      { label: 'This PC', path: THIS_PC_PATH },
      { label: '/', path: '/' },
    ]);
    expect(buildBreadcrumbs('/tmp/foo/bar')).toEqual([
      { label: 'This PC', path: THIS_PC_PATH },
      { label: '/', path: '/' },
      { label: 'tmp', path: '/tmp' },
      { label: 'foo', path: '/tmp/foo' },
      { label: 'bar', path: '/tmp/foo/bar' },
    ]);
  });

  it.skipIf(onWindows)('exposes Home and Root drive items on non-win32 platforms', async () => {
    const drives = await listDrives();
    expect(drives.length).toBeGreaterThanOrEqual(1);
    const paths = drives.map((d) => d.path);
    expect(paths).toContain(path.resolve(os.homedir()));
    expect(paths).toContain(path.sep);
    for (const drive of drives) {
      expect(drive.kind).toBe('drive');
      expect(drive.driveMeta?.label).toBeTruthy();
      expect(drive.driveMeta?.letter).toBeTruthy();
      expect(drive.driveMeta?.driveType).toBe('Fixed');
    }
  });

  it('resolves path inputs with quotes, ~, case-insensitive %VAR%, and This PC', async () => {
    process.env.BUBBLE_TEST_DIR = tempDir;

    expect(await resolvePathInput('This PC')).toEqual({ ok: true, path: THIS_PC_PATH });
    expect(await resolvePathInput(`"${THIS_PC_PATH}"`)).toEqual({ ok: true, path: THIS_PC_PATH });
    expect(await resolvePathInput('~')).toEqual({ ok: true, path: path.resolve(os.homedir()) });
    expect(await resolvePathInput(`  "${tempDir}"  `)).toEqual({ ok: true, path: tempDir });
    expect(await resolvePathInput('%bubble_test_dir%')).toEqual({ ok: true, path: tempDir });

    const filePath = path.join(tempDir, 'single.txt');
    await fs.writeFile(filePath, 'hi');
    const fileRes = await resolvePathInput(filePath);
    expect(fileRes).toEqual({ ok: true, filePath });
    expect(await resolvePathInput(pathToFileURL(filePath).href)).toEqual({ ok: true, filePath });
    expect((await resolvePathInput(path.join(tempDir, 'missing'))).ok).toBe(false);
    expect(await resolvePathInput('\\\\server\\')).toEqual({ ok: true, path: '\\\\server' });
    expect(await resolvePathInput('network')).toEqual({ ok: true, path: NETWORK_PATH });
    if (process.platform !== 'win32') {
      expect((await resolvePathInput('ms-settings:display')).ok).toBe(false);
    }

    const missingRes = await resolvePathInput(path.join(tempDir, 'does-not-exist'));
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toMatch(/not found/i);

    const emptyRes = await resolvePathInput('   ');
    expect(emptyRes.ok).toBe(false);
  });

  it('returns known folders including This PC, Home, and Recycle Bin', async () => {
    const folders = await getKnownFolders();
    expect(folders[0]).toEqual({
      id: 'this-pc',
      label: 'This PC',
      path: THIS_PC_PATH,
      icon: 'thispc',
    });
    expect(folders.some((f) => f.id === 'home' && f.path === path.resolve(os.homedir()))).toBe(true);
    expect(folders[folders.length - 1]).toEqual({
      id: 'recycle-bin',
      label: 'Recycle Bin',
      path: RECYCLE_BIN_PATH,
      icon: 'trash',
    });
  });

  it('lists directory metadata including createdMs, isReadOnly, isSymlink, hidden, and foldersOnly', async () => {
    const subDir = path.join(tempDir, 'docs');
    await fs.mkdir(subDir);
    const regularFile = path.join(tempDir, 'notes.txt');
    await fs.writeFile(regularFile, 'hello world');
    const roFile = path.join(tempDir, 'readonly.txt');
    await fs.writeFile(roFile, 'locked');
    await fs.chmod(roFile, 0o444);
    const hiddenFile = path.join(tempDir, '.secret');
    await fs.writeFile(hiddenFile, 'shh');
    const linkFile = path.join(tempDir, 'notes-link.txt');
    await fs.symlink(regularFile, linkFile);
    const brokenLink = path.join(tempDir, 'broken-link');
    await fs.symlink(path.join(tempDir, 'missing-target'), brokenLink);

    const defaultListing = await listDirectory(tempDir, {
      foldersOnly: false,
      showHidden: false,
    });
    expect(defaultListing.error).toBeUndefined();
    expect(defaultListing.parentPath).toBe(path.dirname(tempDir));
    const names = defaultListing.items.map((i) => i.name);
    expect(names).toEqual(['docs', 'notes-link.txt', 'notes.txt', 'readonly.txt']);

    const notes = defaultListing.items.find((i) => i.name === 'notes.txt')!;
    expect(notes.sizeBytes).toBe(11);
    expect(typeof notes.modifiedMs).toBe('number');
    expect(typeof notes.createdMs).toBe('number');
    expect(notes.isReadOnly).toBe(false);
    expect(notes.isSymlink).toBe(false);
    expect(notes.extension).toBe('txt');

    const ro = defaultListing.items.find((i) => i.name === 'readonly.txt')!;
    expect(ro.isReadOnly).toBe(true);

    const link = defaultListing.items.find((i) => i.name === 'notes-link.txt')!;
    expect(link.isSymlink).toBe(true);
    expect(link.sizeBytes).toBe(11);

    const withHidden = await listDirectory(tempDir, {
      foldersOnly: false,
      showHidden: true,
    });
    expect(withHidden.items.some((i) => i.name === '.secret' && i.isHidden)).toBe(true);

    const foldersOnly = await listDirectory(tempDir, {
      foldersOnly: true,
      showHidden: false,
    });
    expect(foldersOnly.items.map((i) => i.name)).toEqual(['docs']);

    // Restore write bit so cleanup always works cleanly
    await fs.chmod(roFile, 0o644);
  });

  it('guards openFileDefault and revealInExplorer on THIS_PC_PATH', async () => {
    expect((await openFileDefault(THIS_PC_PATH)).ok).toBe(false);
    expect((await revealInExplorer(THIS_PC_PATH)).ok).toBe(false);
  });

  it.skipIf(onWindows)('returns friendly message when non-win32 Trash folder does not exist', async () => {
    process.env.XDG_DATA_HOME = path.join(tempDir, 'empty-xdg-data');
    const result = await openRecycleBin();
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('previews text, truncation, binary, image, folder, drive, and archive hook', async () => {
    const drivePreview = await readFilePreview(THIS_PC_PATH);
    expect(drivePreview.ok).toBe(true);
    expect(drivePreview.kind).toBe('drive');
    expect(drivePreview.childCount).toBeGreaterThanOrEqual(1);

    const folder = path.join(tempDir, 'folder-preview');
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'a.txt'), 'a');
    await fs.writeFile(path.join(folder, 'b.txt'), 'b');
    const folderPreview = await readFilePreview(folder);
    expect(folderPreview).toEqual({ ok: true, kind: 'folder', childCount: 2 });

    const textFile = path.join(tempDir, 'small.txt');
    await fs.writeFile(textFile, 'BubbleExplorer preview');
    expect(await readFilePreview(textFile)).toEqual({
      ok: true,
      kind: 'text',
      text: 'BubbleExplorer preview',
      truncated: false,
    });

    const emptyFile = path.join(tempDir, 'empty.txt');
    await fs.writeFile(emptyFile, '');
    expect(await readFilePreview(emptyFile)).toEqual({
      ok: true,
      kind: 'text',
      text: '',
      truncated: false,
    });

    const bigFile = path.join(tempDir, 'large.txt');
    await fs.writeFile(bigFile, 'A'.repeat(70 * 1024));
    const bigPreview = await readFilePreview(bigFile);
    expect(bigPreview.ok).toBe(true);
    expect(bigPreview.kind).toBe('text');
    expect(bigPreview.truncated).toBe(true);
    expect(bigPreview.text?.length).toBe(64 * 1024);

    const binFile = path.join(tempDir, 'data.bin');
    await fs.writeFile(binFile, Buffer.from([0x41, 0x00, 0x42, 0x43]));
    expect(await readFilePreview(binFile)).toEqual({ ok: true, kind: 'binary' });

    const imgFile = path.join(tempDir, 'pixel.png');
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await fs.writeFile(imgFile, pngBytes);
    const imgPreview = await readFilePreview(imgFile);
    expect(imgPreview.ok).toBe(true);
    expect(imgPreview.kind).toBe('image');
    expect(imgPreview.mimeType).toBe('image/png');
    expect(imgPreview.dataUrl).toBe(`data:image/png;base64,${pngBytes.toString('base64')}`);

    const zipFile = path.join(tempDir, 'bundle.zip');
    await fs.writeFile(zipFile, 'placeholder');
    expect(await readFilePreview(zipFile)).toEqual({
      ok: true,
      kind: 'archive',
      archiveEntries: [],
    });
    const hookedEntries = [{ path: 'hello.txt', sizeBytes: 5, isDirectory: false }];
    expect(await readFilePreview(zipFile, async () => hookedEntries)).toEqual({
      ok: true,
      kind: 'archive',
      archiveEntries: hookedEntries,
    });

    const missingPreview = await readFilePreview(path.join(tempDir, 'nope.txt'));
    expect(missingPreview.ok).toBe(false);
    expect(missingPreview.kind).toBe('error');
  });

  it('computes recursive folder properties and skips symlink cycles safely', async () => {
    const nested = path.join(tempDir, 'tree', 'sub');
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(tempDir, 'tree', 'root.txt'), '1234');
    await fs.writeFile(path.join(nested, 'child.txt'), '123456');
    // Symlink cycle back to tree root
    await fs.symlink(path.join(tempDir, 'tree'), path.join(nested, 'cycle'));

    const res = await getItemProperties(path.join(tempDir, 'tree'));
    expect(res.ok).toBe(true);
    expect(res.properties?.kind).toBe('folder');
    expect(res.properties?.sizeBytes).toBe(10);
    expect(res.properties?.fileCount).toBe(2);
    expect(res.properties?.folderCount).toBe(1);
    expect(res.properties?.isReadOnly).toBe(false);
    expect(res.properties?.isSymlink).toBe(false);

    const rootProps = await getItemProperties('/');
    expect(rootProps.ok).toBe(true);
    expect(rootProps.properties?.kind).toBe('drive');
    expect(rootProps.properties?.driveMeta).toBeDefined();
  });

  it('computes known SHA-256 checksums and rejects folders', async () => {
    const file = path.join(tempDir, 'hash.txt');
    await fs.writeFile(file, 'hello', 'utf8');
    const res = await computeChecksum(file);
    expect(res).toEqual({
      ok: true,
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    });

    const folderRes = await computeChecksum(tempDir);
    expect(folderRes.ok).toBe(false);
  });

  it('toggles read-only attribute via fs.chmod', async () => {
    const file = path.join(tempDir, 'toggle.txt');
    await fs.writeFile(file, 'content');

    expect((await setReadOnly(file, true)).ok).toBe(true);
    let stat = await fs.stat(file);
    expect(stat.mode & 0o222).toBe(0);

    expect((await setReadOnly(file, false)).ok).toBe(true);
    stat = await fs.stat(file);
    expect(stat.mode & 0o222).not.toBe(0);
  });

  it('manages DirectoryWatcher lifecycle cleanly', async () => {
    const dirA = path.join(tempDir, 'watch-a');
    const dirB = path.join(tempDir, 'watch-b');
    await fs.mkdir(dirA);
    await fs.mkdir(dirB);

    const events: string[] = [];
    const watcher = new DirectoryWatcher(50);

    // Gracefully ignores sentinels and invalid paths
    watcher.watch(THIS_PC_PATH, (p) => events.push(p));
    expect(watcher.watchedPath).toBeNull();
    watcher.watch(path.join(tempDir, 'missing'), (p) => events.push(p));
    expect(watcher.watchedPath).toBeNull();

    // Fires debounced event on dirA
    watcher.watch(dirA, (p) => events.push(p));
    expect(watcher.watchedPath).toBe(dirA);
    await fs.writeFile(path.join(dirA, 'one.txt'), '1');
    await fs.writeFile(path.join(dirA, 'two.txt'), '2');
    await wait(160);
    expect(events).toContain(dirA);

    // Switching to dirB stops events from dirA
    events.length = 0;
    watcher.watch(dirB, (p) => events.push(p));
    expect(watcher.watchedPath).toBe(dirB);
    await fs.writeFile(path.join(dirA, 'three.txt'), '3');
    await wait(120);
    expect(events).toEqual([]);

    await fs.writeFile(path.join(dirB, 'inside-b.txt'), 'b');
    await wait(160);
    expect(events).toContain(dirB);

    // Dispose stops future notifications
    events.length = 0;
    watcher.dispose();
    expect(watcher.watchedPath).toBeNull();
    await fs.writeFile(path.join(dirB, 'after-dispose.txt'), 'x');
    await wait(120);
    expect(events).toEqual([]);
  });

  it('watches drives that can be ejected without keeping the folder open', async () => {
    const dir = path.join(tempDir, 'usb');
    await fs.mkdir(dir);
    const events: string[] = [];
    const watcher = new DirectoryWatcher(10, 20);
    watcher.watch(dir, (p) => events.push(p), true);
    expect(watcher.watchedPath).toBe(dir);
    await wait(80);
    expect(events).toEqual([]);
    await fs.writeFile(path.join(dir, 'new.txt'), 'x');
    await wait(120);
    expect(events).toEqual([dir]);
    watcher.dispose();
    await fs.writeFile(path.join(dir, 'later.txt'), 'x');
    await wait(80);
    expect(events).toEqual([dir]);
  });
});
