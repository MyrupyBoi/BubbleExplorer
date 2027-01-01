import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBINDS,
  cloneDefaultKeybinds,
  findKeybindConflicts,
  formatBindingForDisplay,
  matchesBinding,
  normalizeKeyboardEvent,
  normalizeMouseButton,
} from '../shared/keybinds';

describe('keybinds', () => {
  it('returns null for bare modifier keys', () => {
    expect(
      normalizeKeyboardEvent({ key: 'Shift', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false })
    ).toBeNull();
    expect(
      normalizeKeyboardEvent({ key: 'Control', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
    ).toBeNull();
    expect(
      normalizeKeyboardEvent({ key: 'Alt', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false })
    ).toBeNull();
  });

  it('normalizes modifier order and letter casing canonically', () => {
    expect(
      normalizeKeyboardEvent({ key: 'f', ctrlKey: true, altKey: true, shiftKey: true, metaKey: false })
    ).toBe('Ctrl+Alt+Shift+F');
    expect(
      normalizeKeyboardEvent({ key: 'Enter', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false })
    ).toBe('Shift+Enter');
    expect(
      normalizeKeyboardEvent({ key: ' ', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('Space');
    expect(
      normalizeKeyboardEvent({ key: ',', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('Ctrl+,');
  });

  it('normalizes mouse side and middle buttons', () => {
    expect(normalizeMouseButton(1)).toBe('MiddleClick');
    expect(normalizeMouseButton(3)).toBe('MouseBack');
    expect(normalizeMouseButton(4)).toBe('MouseForward');
    expect(normalizeMouseButton(0)).toBeNull();
  });

  it('formats bindings into friendly keycap labels', () => {
    expect(formatBindingForDisplay('WheelDown')).toBe('Scroll ↓');
    expect(formatBindingForDisplay('WheelUp')).toBe('Scroll ↑');
    expect(formatBindingForDisplay('Shift+Enter')).toBe('Shift + Enter');
    expect(formatBindingForDisplay('ArrowUp')).toBe('↑');
  });

  it('matches bindings in a list', () => {
    expect(matchesBinding('WheelDown', DEFAULT_KEYBINDS.scrollNext)).toBe(true);
    expect(matchesBinding('ArrowDown', DEFAULT_KEYBINDS.scrollNext)).toBe(true);
    expect(matchesBinding('WheelUp', DEFAULT_KEYBINDS.scrollNext)).toBe(false);
  });

  it('does NOT flag default openFolder + openFile sharing Enter as a conflict', () => {
    const conflicts = findKeybindConflicts(cloneDefaultKeybinds());
    expect(Object.keys(conflicts)).toHaveLength(0);
  });

  it('flags overlapping conflicts across global actions', () => {
    const keybinds = cloneDefaultKeybinds();
    keybinds.goRoot = ['Ctrl+F']; // conflicts with toggleFoldersOnly
    const conflicts = findKeybindConflicts(keybinds);
    expect(conflicts['Ctrl+F']).toContain('goRoot');
    expect(conflicts['Ctrl+F']).toContain('toggleFoldersOnly');
  });
});
