import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYBINDS } from '../shared/keybinds';
import { createDefaultSettings, mergeWithDefaults } from '../electron/settingsStore';

describe('settingsStore', () => {
  it('falls back to defaults for null or invalid inputs', () => {
    const defaults = createDefaultSettings();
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
  });

  it('clamps maxVisibleBubbles and rejects invalid enum values', () => {
    const low = mergeWithDefaults({
      maxVisibleBubbles: 2,
      scrollSensitivity: 'turbo',
      animationSpeed: 'instant',
      shiftEnterTarget: 'random',
    });
    expect(low.maxVisibleBubbles).toBe(6);
    expect(low.scrollSensitivity).toBe('balanced');
    expect(low.animationSpeed).toBe('normal');
    expect(low.shiftEnterTarget).toBe('focused');

    const high = mergeWithDefaults({ maxVisibleBubbles: 99 });
    expect(high.maxVisibleBubbles).toBe(14);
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
});
