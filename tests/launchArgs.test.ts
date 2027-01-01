import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LaunchQueue,
  cleanLaunchPath,
  parseLaunchPaths,
  resolveLaunchTarget,
} from '../electron/launchArgs';
import type { LaunchTarget } from '../shared/types';

const win = (raw: string): string | null => cleanLaunchPath(raw, 'C:\\start', 'win32');

describe('launch paths on Windows', () => {
  it('repairs drive roots that arrive with an escaped quote', () => {
    expect(win('C:"')).toBe('C:\\');
    expect(win('C:\\')).toBe('C:\\');
    expect(win('D:')).toBe('D:\\');
    expect(win('\\\\server\\share"')).toBe('\\\\server\\share\\');
  });

  it('keeps spaces, symbols and Unicode untouched', () => {
    for (const p of [
      'C:\\My Files\\a & b',
      'C:\\100% done\\%TEMP%',
      'C:\\ünï\\日本語\\🎵',
      "C:\\it's (1) [x] {y}; z,^!",
      '\\\\server\\share\\dir name',
    ]) {
      expect(win(p)).toBe(p);
    }
  });

  it('accepts long and extended-length paths', () => {
    const long = `C:\\${Array.from({ length: 40 }, () => 'segment-name').join('\\')}`;
    expect(long.length).toBeGreaterThan(260);
    expect(win(long)).toBe(long);
    expect(win(`\\\\?\\${long}`)).toBe(long);
    expect(win('\\\\?\\UNC\\server\\share\\dir')).toBe('\\\\server\\share\\dir');
  });

  it('accepts file URLs and resolves relative paths', () => {
    expect(win('file:///C:/My%20Files/x')).toBe('C:\\My Files\\x');
    expect(win('sub\\dir')).toBe('C:\\start\\sub\\dir');
    expect(win('.')).toBe('C:\\start');
  });

  it('ignores switches, virtual locations and empty arguments', () => {
    for (const raw of ['', '  ', '"', '--inspect', '-x', '::{20D04FE0-3AEA}', 'shell:Downloads', 'ms-settings:x']) {
      expect(win(raw), raw).toBeNull();
    }
  });
});

describe('parseLaunchPaths', () => {
  it('skips the executable, Chromium switches and repeats', () => {
    const argv = ['C:\\app\\BubbleExplorer.exe', '--allow-file-access', 'C:\\a', 'D:"', 'C:\\a'];
    expect(parseLaunchPaths(argv, 'C:\\', true, 'win32')).toEqual(['C:\\a', 'D:\\']);
  });

  it('skips the app folder in development', () => {
    expect(parseLaunchPaths(['electron', '.', '/tmp/x'], '/work', false, 'linux')).toEqual(['/tmp/x']);
    expect(parseLaunchPaths(['electron', '.'], '/work', false, 'linux')).toEqual([]);
    expect(
      parseLaunchPaths(['electron', '--inspect=0', '.', '/tmp/x'], '/work', false, 'linux')
    ).toEqual(['/tmp/x']);
  });
});

describe('resolveLaunchTarget', () => {
  it('opens folders directly, files in their parent, and passes missing paths on', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-launch-'));
    const file = path.join(dir, 'a b.txt');
    await fs.writeFile(file, 'x');
    try {
      expect(await resolveLaunchTarget(dir)).toEqual({ path: dir });
      expect(await resolveLaunchTarget(file)).toEqual({ path: dir, focusPath: file });
      const missing = path.join(dir, 'missing');
      expect(await resolveLaunchTarget(missing)).toEqual({ path: missing });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('LaunchQueue', () => {
  it('delivers every target exactly once, whichever side of page load it arrives on', () => {
    const sent: LaunchTarget[] = [];
    const queue = new LaunchQueue((targets) => sent.push(...targets));
    queue.push([{ path: '/1' }]);
    queue.push([{ path: '/2' }, { path: '/3' }]);
    expect(sent).toEqual([]);
    expect(queue.claim()).toEqual([{ path: '/1' }, { path: '/2' }, { path: '/3' }]);
    queue.push([{ path: '/4' }]);
    expect(sent).toEqual([{ path: '/4' }]);
    queue.reset();
    queue.push([{ path: '/5' }]);
    expect(sent).toHaveLength(1);
    expect(queue.claim()).toEqual([{ path: '/5' }]);
  });

  it('merges a selection that arrives before the page is ready into the waiting folder', () => {
    const sent: unknown[] = [];
    const queue = new LaunchQueue((targets) => sent.push(targets));
    queue.push([{ path: '/a' }, { path: '/b' }]);
    queue.push([{ path: '/a', focusPath: '/a/x', reveal: true }]);
    expect(queue.claim()).toEqual([{ path: '/a', focusPath: '/a/x' }, { path: '/b' }]);
    const late = [{ path: '/b', focusPath: '/b/y', reveal: true }];
    queue.push(late);
    expect(sent).toEqual([late]);
  });
});
