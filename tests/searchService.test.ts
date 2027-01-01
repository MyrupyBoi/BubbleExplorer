import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { searchDirectory } from '../electron/searchService';
import { THIS_PC_PATH } from '../shared/types';

describe('searchService', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-search-test-'));
    await fs.mkdir(path.join(tmpDir, 'src', 'utils'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.hidden-dir'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'reports'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, 'src', 'index.ts'), 'export const a = 1;');
    await fs.writeFile(path.join(tmpDir, 'src', 'utils', 'helper.TS'), 'export const b = 2;');
    await fs.writeFile(path.join(tmpDir, 'src', 'utils', 'README.md'), '# hello');
    await fs.writeFile(path.join(tmpDir, 'reports', 'file_1.txt'), 'one');
    await fs.writeFile(path.join(tmpDir, 'reports', 'file_2.txt'), 'two');
    await fs.writeFile(path.join(tmpDir, 'reports', 'file_10.txt'), 'ten');
    await fs.writeFile(path.join(tmpDir, '.secret.txt'), 'shh');
    await fs.writeFile(path.join(tmpDir, '.hidden-dir', 'inside.ts'), 'hidden');
    await fs.writeFile(path.join(tmpDir, '$recycle-test.txt'), 'sys');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('performs case-insensitive substring matching and populates FsItem fields', async () => {
    const res = await searchDirectory({
      rootPath: tmpDir,
      query: 'readme',
      showHidden: false,
      foldersOnly: false,
    });
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(false);
    expect(res.matches).toHaveLength(1);
    const match = res.matches[0];
    expect(match.name).toBe('README.md');
    expect(match.kind).toBe('file');
    expect(match.extension).toBe('md');
    expect(match.sizeBytes).toBe(7);
    expect(match.modifiedMs).toBeGreaterThan(0);
    expect(match.createdMs).toBeGreaterThanOrEqual(0);
    expect(match.isHidden).toBe(false);
  });

  it('supports wildcard * and ? matching', async () => {
    const tsRes = await searchDirectory({
      rootPath: tmpDir,
      query: '*.ts',
      showHidden: false,
      foldersOnly: false,
    });
    expect(tsRes.ok).toBe(true);
    expect(tsRes.matches.map((m) => m.name).sort()).toEqual(['helper.TS', 'index.ts']);

    const qRes = await searchDirectory({
      rootPath: tmpDir,
      query: 'file_?.txt',
      showHidden: false,
      foldersOnly: false,
    });
    expect(qRes.ok).toBe(true);
    expect(qRes.matches.map((m) => m.name).sort()).toEqual(['file_1.txt', 'file_2.txt']);
  });

  it('respects foldersOnly and showHidden filters', async () => {
    const foldersRes = await searchDirectory({
      rootPath: tmpDir,
      query: 'e',
      showHidden: false,
      foldersOnly: true,
    });
    expect(foldersRes.ok).toBe(true);
    expect(foldersRes.matches.map((m) => m.name)).toEqual(['reports']);

    const hiddenRes = await searchDirectory({
      rootPath: tmpDir,
      query: '.ts',
      showHidden: true,
      foldersOnly: false,
    });
    expect(hiddenRes.ok).toBe(true);
    expect(hiddenRes.matches.map((m) => m.name).sort()).toEqual([
      'helper.TS',
      'index.ts',
      'inside.ts',
    ]);

    const dollarHiddenRes = await searchDirectory({
      rootPath: tmpDir,
      query: 'recycle',
      showHidden: false,
      foldersOnly: false,
    });
    expect(dollarHiddenRes.matches).toHaveLength(0);
  });

  it('truncates results when maxResults is exceeded', async () => {
    const res = await searchDirectory({
      rootPath: tmpDir,
      query: 'file',
      showHidden: false,
      foldersOnly: false,
      maxResults: 2,
    });
    expect(res.ok).toBe(true);
    expect(res.matches).toHaveLength(2);
    expect(res.truncated).toBe(true);
  });

  it('handles symlink cycles safely without infinite recursion', async () => {
    const loopLink = path.join(tmpDir, 'src', 'loop-to-root');
    await fs.symlink(tmpDir, loopLink, 'dir');

    const res = await searchDirectory({
      rootPath: tmpDir,
      query: '*.ts',
      showHidden: false,
      foldersOnly: false,
    });
    expect(res.ok).toBe(true);
    expect(res.matches.map((m) => m.name).sort()).toEqual(['helper.TS', 'index.ts']);
  });

  it('returns clear errors for THIS_PC_PATH and missing root directories', async () => {
    const pcRes = await searchDirectory({
      rootPath: THIS_PC_PATH,
      query: 'test',
      showHidden: false,
      foldersOnly: false,
    });
    expect(pcRes.ok).toBe(false);
    expect(pcRes.error).toBeTruthy();

    const missingRes = await searchDirectory({
      rootPath: path.join(tmpDir, 'does-not-exist'),
      query: 'test',
      showHidden: false,
      foldersOnly: false,
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toBeTruthy();
  });
});
