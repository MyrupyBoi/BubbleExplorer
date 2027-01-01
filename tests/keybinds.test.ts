import { describe, expect, it } from 'vitest';
import {
  ALL_KEYBIND_ACTIONS,
  DEFAULT_KEYBINDS,
  cloneDefaultKeybinds,
  findKeybindConflicts,
  formatBindingForDisplay,
  matchesBinding,
  normalizeKeyboardEvent,
  normalizeMouseButton,
} from '../shared/keybinds';

describe('keybinds', () => {
  it('registers all 45 actions with defaults', () => {
    expect(ALL_KEYBIND_ACTIONS).toHaveLength(45);
    for (const action of ALL_KEYBIND_ACTIONS) {
      expect(DEFAULT_KEYBINDS[action].length).toBeGreaterThan(0);
    }
  });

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

  it('normalizes modifier order, function keys, tab, and backtick canonically', () => {
    expect(
      normalizeKeyboardEvent({ key: 'f', ctrlKey: true, altKey: true, shiftKey: true, metaKey: false })
    ).toBe('Ctrl+Alt+Shift+F');
    expect(
      normalizeKeyboardEvent({ key: 'Enter', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false })
    ).toBe('Shift+Enter');
    expect(
      normalizeKeyboardEvent({ key: 'Enter', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false })
    ).toBe('Alt+Enter');
    expect(
      normalizeKeyboardEvent({ key: ' ', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('Space');
    expect(
      normalizeKeyboardEvent({ key: ',', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('Ctrl+,');
    expect(
      normalizeKeyboardEvent({ key: '`', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('Ctrl+`');
    expect(
      normalizeKeyboardEvent({ key: 'Tab', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false })
    ).toBe('Ctrl+Shift+Tab');
    expect(
      normalizeKeyboardEvent({ key: 'F2', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })
    ).toBe('F2');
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
    expect(formatBindingForDisplay('Alt+ArrowLeft')).toBe('Alt + ←');
    expect(formatBindingForDisplay('Ctrl+Shift+Tab')).toBe('Ctrl + Shift + Tab');
    expect(formatBindingForDisplay('Shift+Delete')).toBe('Shift + Del');
    expect(formatBindingForDisplay('Ctrl+`')).toBe('Ctrl + `');
  });

  it('matches bindings in a list', () => {
    expect(matchesBinding('WheelDown', DEFAULT_KEYBINDS.scrollNext)).toBe(true);
    expect(matchesBinding('ArrowDown', DEFAULT_KEYBINDS.scrollNext)).toBe(true);
    expect(matchesBinding('WheelUp', DEFAULT_KEYBINDS.scrollNext)).toBe(false);
    expect(matchesBinding('F4', DEFAULT_KEYBINDS.focusAddressBar)).toBe(true);
    expect(matchesBinding('Ctrl+L', DEFAULT_KEYBINDS.focusAddressBar)).toBe(true);
    expect(matchesBinding('Alt+ArrowLeft', DEFAULT_KEYBINDS.navHistoryBack)).toBe(true);
    expect(matchesBinding('MouseBack', DEFAULT_KEYBINDS.navHistoryBack)).toBe(true);
    expect(matchesBinding('Ctrl+Shift+N', DEFAULT_KEYBINDS.newFolder)).toBe(true);
    expect(matchesBinding('Ctrl+Shift+F', DEFAULT_KEYBINDS.deepSearch)).toBe(true);
    expect(matchesBinding('Ctrl+`', DEFAULT_KEYBINDS.openTerminal)).toBe(true);
    expect(matchesBinding('Ctrl+1', DEFAULT_KEYBINDS.viewOrbit)).toBe(true);
    expect(matchesBinding('Ctrl+2', DEFAULT_KEYBINDS.viewDetails)).toBe(true);
    expect(matchesBinding('Ctrl+3', DEFAULT_KEYBINDS.viewGrid)).toBe(true);
  });

  it('has zero conflicts across all 45 default actions (disjoint openFolder + openFile share Enter)', () => {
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
