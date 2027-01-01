import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShellVerb } from '../shared/types';
import { createShortcuts, runShellVerb, showShellMenu } from '../electron/shellService';

describe('shellService', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-shell-'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  // Shortcuts on Windows are written by Electron, which the Electron checks cover.
  it.skipIf(process.platform === 'win32')('creates links under free names', async () => {
    const file = path.join(dir, 'a.txt');
    await fs.writeFile(file, 'a');
    const first = await createShortcuts([file]);
    const second = await createShortcuts([file]);
    expect(first.createdPaths).toEqual([path.join(dir, 'a.txt - Shortcut')]);
    expect(second.createdPaths).toEqual([path.join(dir, 'a.txt - Shortcut (2)')]);
    expect(first.undoRecord).toEqual({ kind: 'copy', createdPaths: first.createdPaths });
    expect(await fs.readFile(first.createdPaths[0], 'utf8')).toBe('a');
  });

  it('refuses relative paths and commands that are not on the list', async () => {
    expect((await showShellMenu(['relative.txt'], false, 0)).ok).toBe(false);
    expect((await createShortcuts([])).ok).toBe(false);
    const result = await runShellVerb([dir], 'format' as ShellVerb, 0);
    expect(result).toEqual({ ok: false, error: 'Unknown command.' });
  });
});
