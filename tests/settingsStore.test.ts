import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYBINDS } from '../shared/keybinds';
import {
  MAX_RECENT_FOLDERS,
  createDefaultSettings,
  mergeWithDefaults,
  migrateSettingsFile,
} from '../electron/settingsStore';

describe('settingsStore', () => {
  it('falls back to defaults for null or invalid inputs', () => {
    const defaults = createDefaultSettings();
    expect(defaults.defaultViewMode).toBe('orbit');
    expect(defaults.sortBy).toBe('name');
    expect(defaults.sortDirection).toBe('asc');
    expect(defaults.showPreviewPane).toBe(false);
    expect(defaults.showQuickAccess).toBe(true);
    expect(defaults.showStatusBar).toBe(true);
    expect(defaults.pinnedFolders).toEqual([]);
    expect(defaults.recentFolders).toEqual([]);
    expect(mergeWithDefaults(null)).toEqual(defaults);
    expect(mergeWithDefaults('corrupted')).toEqual(defaults);
  });

  it('preserves valid custom keybinds while backfilling missing actions', () => {
    const merged = mergeWithDefaults({
      selectedIdeId: 'cursor',
      keybinds: {
        scrollNext: ['WheelDown', 'J'],
        openInIde: ['Ctrl+O'],
        // missing scrollPrev and others
      },
    });

    expect(merged.selectedIdeId).toBe('cursor');
    expect(merged.keybinds.scrollNext).toEqual(['WheelDown', 'J']);
    expect(merged.keybinds.openInIde).toEqual(['Ctrl+O']);
    expect(merged.keybinds.scrollPrev).toEqual(DEFAULT_KEYBINDS.scrollPrev);
    expect(merged.keybinds.newFolder).toEqual(DEFAULT_KEYBINDS.newFolder);
  });

  it('clamps maxVisibleBubbles and rejects invalid enum and boolean values', () => {
    const low = mergeWithDefaults({
      maxVisibleBubbles: 2,
      scrollSensitivity: 'turbo',
      animationSpeed: 'instant',
      shiftEnterTarget: 'random',
      defaultViewMode: 'carousel',
      sortBy: 'extension',
      sortDirection: 'sideways',
      showPreviewPane: 'yes',
      showQuickAccess: 0,
      showStatusBar: null,
    });
    expect(low.maxVisibleBubbles).toBe(6);
    expect(low.scrollSensitivity).toBe('balanced');
    expect(low.animationSpeed).toBe('normal');
    expect(low.shiftEnterTarget).toBe('focused');
    expect(low.defaultViewMode).toBe('orbit');
    expect(low.sortBy).toBe('name');
    expect(low.sortDirection).toBe('asc');
    expect(low.showPreviewPane).toBe(false);
    expect(low.showQuickAccess).toBe(true);
    expect(low.showStatusBar).toBe(true);

    const valid = mergeWithDefaults({
      maxVisibleBubbles: 99,
      defaultViewMode: 'details',
      sortBy: 'modified',
      sortDirection: 'desc',
      showPreviewPane: true,
      showQuickAccess: false,
      showStatusBar: false,
    });
    expect(valid.maxVisibleBubbles).toBe(14);
    expect(valid.defaultViewMode).toBe('details');
    expect(valid.sortBy).toBe('modified');
    expect(valid.sortDirection).toBe('desc');
    expect(valid.showPreviewPane).toBe(true);
    expect(valid.showQuickAccess).toBe(false);
    expect(valid.showStatusBar).toBe(false);
  });

  it('sanitizes customIdes and drops malformed entries', () => {
    const merged = mergeWithDefaults({
      customIdes: [
        { id: 'nvim', name: 'Neovim', executable: 'nvim.exe', argsTemplate: ['{path}'] },
        { id: '', name: 'Broken', executable: 'bad.exe' },
        { name: 'Missing ID', executable: 'bad.exe' },
      ],
    });

    expect(merged.customIdes).toHaveLength(1);
    expect(merged.customIdes[0]).toMatchObject({
      id: 'nvim',
      name: 'Neovim',
      executable: 'nvim.exe',
      argsTemplate: ['{path}'],
      isCustom: true,
    });
  });

  it('sanitizes, dedupes case-insensitively, and caps recentFolders at 8', () => {
    const rawRecent = Array.from({ length: 12 }, (_, idx) => ({
      label: ` Folder ${idx} `,
      path: ` C:\\Work\\Folder${idx} `,
    }));

    const merged = mergeWithDefaults({
      pinnedFolders: [
        { label: ' Projects ', path: ' C:\\Projects ' },
        { label: 'Duplicate Lower', path: 'c:\\projects' },
        { label: '', path: 'C:\\MissingLabel' },
        { label: 'MissingPath', path: '   ' },
        null,
        { label: 'Downloads', path: 'C:\\Users\\Me\\Downloads' },
      ],
      recentFolders: [
        { label: 'Docs', path: 'C:\\Docs' },
        { label: 'Docs Lower', path: 'c:\\docs' },
        { label: 123, path: 'C:\\Bad' },
        ...rawRecent,
      ],
    });

    expect(merged.pinnedFolders).toEqual([
      { label: 'Projects', path: 'C:\\Projects' },
      { label: 'Downloads', path: 'C:\\Users\\Me\\Downloads' },
    ]);
    expect(merged.recentFolders).toHaveLength(MAX_RECENT_FOLDERS);
    expect(merged.recentFolders[0]).toEqual({ label: 'Docs', path: 'C:\\Docs' });
    expect(merged.recentFolders[1]).toEqual({ label: 'Folder 0', path: 'C:\\Work\\Folder0' });
    expect(merged.recentFolders[7]).toEqual({ label: 'Folder 6', path: 'C:\\Work\\Folder6' });
  });

  it('brings settings over from the old folder once, and never overwrites newer ones', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bubble-settings-'));
    try {
      const oldDir = path.join(dir, 'bubble-explorer');
      const newDir = path.join(dir, 'BubbleExplorer');
      expect(migrateSettingsFile(oldDir, newDir)).toBe(false);
      fs.mkdirSync(oldDir);
      fs.writeFileSync(path.join(oldDir, 'settings.json'), 'old');
      expect(migrateSettingsFile(oldDir, newDir)).toBe(true);
      expect(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')).toBe('old');
      fs.writeFileSync(path.join(newDir, 'settings.json'), 'new');
      expect(migrateSettingsFile(oldDir, newDir)).toBe(false);
      expect(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8')).toBe('new');
      expect(fs.existsSync(path.join(oldDir, 'settings.json'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
