import type { KeybindAction, KeybindActionMeta } from './types';

export const MOUSE_WHEEL_DOWN = 'WheelDown';
export const MOUSE_WHEEL_UP = 'WheelUp';
export const MOUSE_BACK = 'MouseBack';
export const MOUSE_FORWARD = 'MouseForward';
export const MOUSE_MIDDLE = 'MiddleClick';

export const MOUSE_BINDINGS = new Set<string>([
  MOUSE_WHEEL_DOWN,
  MOUSE_WHEEL_UP,
  MOUSE_BACK,
  MOUSE_FORWARD,
  MOUSE_MIDDLE,
]);

export const DEFAULT_KEYBINDS: Record<KeybindAction, string[]> = {
  scrollNext: [MOUSE_WHEEL_DOWN, 'ArrowDown'],
  scrollPrev: [MOUSE_WHEEL_UP, 'ArrowUp'],
  openFolder: ['Enter'],
  openFile: ['Enter'],
  openInIde: ['Shift+Enter'],
  openCurrentInIde: ['Ctrl+Shift+Enter'],
  goBack: ['Backspace', 'Escape'],
  goRoot: ['Home'],
  openInExplorer: ['Ctrl+E'],
  toggleFoldersOnly: ['Ctrl+F'],
  toggleHidden: ['Ctrl+H'],
  quickFilter: ['/'],
  openSettings: ['Ctrl+,'],
  navHistoryBack: ['Alt+ArrowLeft', MOUSE_BACK],
  navHistoryForward: ['Alt+ArrowRight', MOUSE_FORWARD],
  focusAddressBar: ['Ctrl+L', 'Alt+D', 'F4'],
  refreshDir: ['F5', 'Ctrl+R'],
  newTab: ['Ctrl+T'],
  newWindow: ['Ctrl+Alt+N'],
  showMoreOptions: ['Shift+F10'],
  closeTab: ['Ctrl+W'],
  nextTab: ['Ctrl+Tab'],
  prevTab: ['Ctrl+Shift+Tab'],
  newFolder: ['Ctrl+Shift+N'],
  newFile: ['Ctrl+N'],
  renameItem: ['F2'],
  copyItems: ['Ctrl+C'],
  cutItems: ['Ctrl+X'],
  pasteItems: ['Ctrl+V'],
  duplicateItems: ['Ctrl+D'],
  copyPath: ['Ctrl+Shift+C'],
  trashItems: ['Delete'],
  deletePermanent: ['Shift+Delete'],
  undoAction: ['Ctrl+Z'],
  selectAll: ['Ctrl+A'],
  toggleSelectFocused: ['Space'],
  compressZip: ['Ctrl+Shift+Z'],
  showProperties: ['Alt+Enter'],
  openTerminal: ['Ctrl+`'],
  deepSearch: ['Ctrl+Shift+F'],
  togglePreview: ['Alt+P'],
  toggleQuickAccess: ['Ctrl+B'],
  viewOrbit: ['Ctrl+1'],
  viewDetails: ['Ctrl+2'],
  viewGrid: ['Ctrl+3'],
};

export const KEYBIND_ACTION_META: KeybindActionMeta[] = [
  // Navigation
  {
    action: 'scrollNext',
    label: 'Scroll Next Bubble',
    description: 'Rotate the orbital ring forward to focus the next item.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'scrollPrev',
    label: 'Scroll Previous Bubble',
    description: 'Rotate the orbital ring backward to focus the previous item.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'goBack',
    label: 'Go Up / Parent Bubble',
    description: 'Zoom back out to the parent folder (up to "This PC").',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'goRoot',
    label: 'Return to "This PC"',
    description: 'Jump straight back to the root "This PC" drive bubble.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'navHistoryBack',
    label: 'History Back',
    description: 'Navigate backward in the active tab history stack.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'navHistoryForward',
    label: 'History Forward',
    description: 'Navigate forward in the active tab history stack.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'focusAddressBar',
    label: 'Focus Address Bar',
    description: 'Edit the current path directly with environment variable and ~ expansion.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'refreshDir',
    label: 'Refresh Folder',
    description: 'Reload the active directory listing from disk.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'newTab',
    label: 'New Tab',
    description: 'Open a new browsing tab rooted at "This PC".',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'newWindow',
    label: 'New Window',
    description: 'Open another window at the current folder.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'showMoreOptions',
    label: 'Windows Menu',
    description: 'Open the full Windows context menu, with entries from other programs.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'closeTab',
    label: 'Close Tab',
    description: 'Close the active browsing tab (keeps at least one tab open).',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'nextTab',
    label: 'Next Tab',
    description: 'Switch focus to the next open browsing tab.',
    category: 'Navigation',
    conflictGroup: 'global',
  },
  {
    action: 'prevTab',
    label: 'Previous Tab',
    description: 'Switch focus to the previous open browsing tab.',
    category: 'Navigation',
    conflictGroup: 'global',
  },

  // Opening
  {
    action: 'openFolder',
    label: 'Open Folder / Drive',
    description: 'Dive into the focused drive or folder bubble.',
    category: 'Opening',
    conflictGroup: 'folder',
  },
  {
    action: 'openFile',
    label: 'Open File',
    description: 'Open the focused file with its default Windows application.',
    category: 'Opening',
    conflictGroup: 'file',
  },
  {
    action: 'openInIde',
    label: 'Open in IDE',
    description: 'Launch your selected IDE at the target folder (focused or current).',
    category: 'Opening',
    conflictGroup: 'global',
  },
  {
    action: 'openCurrentInIde',
    label: 'Open Current Bubble in IDE',
    description: 'Always launch your selected IDE at the center folder bubble.',
    category: 'Opening',
    conflictGroup: 'global',
  },
  {
    action: 'openInExplorer',
    label: 'Reveal in File Explorer',
    description: 'Open or highlight the active item inside Windows File Explorer.',
    category: 'Opening',
    conflictGroup: 'global',
  },
  {
    action: 'openTerminal',
    label: 'Open Terminal Here',
    description: 'Open a terminal window rooted at the current or selected folder.',
    category: 'Opening',
    conflictGroup: 'global',
  },

  // File Operations
  {
    action: 'newFolder',
    label: 'New Folder',
    description: 'Create a new folder inside the active directory.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'newFile',
    label: 'New File',
    description: 'Create a new empty file inside the active directory.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'renameItem',
    label: 'Rename Item',
    description: 'Rename the currently focused file or folder.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'copyItems',
    label: 'Copy',
    description: 'Copy the selected files and folders to the internal clipboard.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'cutItems',
    label: 'Cut',
    description: 'Mark the selected files and folders to move on paste.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'pasteItems',
    label: 'Paste',
    description: 'Copy or move clipboard items into the current directory.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'duplicateItems',
    label: 'Duplicate',
    description: 'Create collision-safe copies of the selected items in place.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'copyPath',
    label: 'Copy Path',
    description: 'Copy full filesystem path(s) of the selection to the clipboard.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'trashItems',
    label: 'Move to Recycle Bin / Trash',
    description: 'Safely send selected items to the system Recycle Bin or Trash.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'deletePermanent',
    label: 'Delete Permanently',
    description: 'Permanently remove selected items after confirmation.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'undoAction',
    label: 'Undo Last Operation',
    description: 'Revert the most recent create, rename, copy, or move action.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'selectAll',
    label: 'Select All',
    description: 'Select every visible item in the active directory.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'toggleSelectFocused',
    label: 'Toggle Item Selection',
    description: 'Add or remove the currently focused item from the multi-selection.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'compressZip',
    label: 'Compress to ZIP',
    description: 'Archive the selected files and folders into a .zip bundle.',
    category: 'File Operations',
    conflictGroup: 'global',
  },
  {
    action: 'showProperties',
    label: 'Properties',
    description: 'Inspect metadata, recursive size, read-only state, and SHA-256 checksum.',
    category: 'File Operations',
    conflictGroup: 'global',
  },

  // View & App
  {
    action: 'toggleFoldersOnly',
    label: 'Toggle Folders Only',
    description: 'Show only drives and folders, or include files as well.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'toggleHidden',
    label: 'Toggle Hidden Items',
    description: 'Show or hide dotfiles and system entries starting with "." or "$".',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'quickFilter',
    label: 'Quick Filter',
    description: 'Focus the live filter input to narrow orbiting bubbles by name.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'deepSearch',
    label: 'Deep Search',
    description: 'Recursively search filenames beneath the active directory.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'togglePreview',
    label: 'Toggle Preview Pane',
    description: 'Show or hide the file preview and metadata inspector pane.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'toggleQuickAccess',
    label: 'Toggle Quick Access Sidebar',
    description: 'Show or hide the system locations, pinned, and recent folders sidebar.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'viewOrbit',
    label: 'Orbital View',
    description: 'Switch to the signature orbital bubble ring view.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'viewDetails',
    label: 'Details View',
    description: 'Switch to the sortable tabular details view.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'viewGrid',
    label: 'Grid View',
    description: 'Switch to the tiles and thumbnail grid view.',
    category: 'View & App',
    conflictGroup: 'global',
  },
  {
    action: 'openSettings',
    label: 'Open Settings',
    description: 'Open or close the IDE & Keybind settings modal.',
    category: 'View & App',
    conflictGroup: 'global',
  },
];

export const ALL_KEYBIND_ACTIONS: KeybindAction[] = KEYBIND_ACTION_META.map((m) => m.action);

const ACTION_CONFLICT_GROUP: Record<KeybindAction, 'global' | 'folder' | 'file'> =
  Object.fromEntries(KEYBIND_ACTION_META.map((m) => [m.action, m.conflictGroup])) as Record<
    KeybindAction,
    'global' | 'folder' | 'file'
  >;

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Esc: 'Escape',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Del: 'Delete',
  Return: 'Enter',
};

export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * Normalizes a DOM KeyboardEvent (or compatible object) into a canonical binding string
 * using modifier order: Ctrl+Alt+Shift+Meta+<Key>.
 * Returns null for bare modifier presses.
 */
export function normalizeKeyboardEvent(e: KeyboardEventLike): string | null {
  if (!e.key || MODIFIER_KEYS.has(e.key)) {
    return null;
  }

  let key = KEY_ALIASES[e.key] ?? e.key;

  if (key.length === 1) {
    key = key.toUpperCase();
  } else if (key === 'Dead' && e.code) {
    key = e.code;
  }

  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(key);

  return parts.join('+');
}

/**
 * Normalizes a MouseEvent button index (for auxclick/mouseup) into a binding token.
 */
export function normalizeMouseButton(button: number): string | null {
  if (button === 1) return MOUSE_MIDDLE;
  if (button === 3) return MOUSE_BACK;
  if (button === 4) return MOUSE_FORWARD;
  return null;
}

const DISPLAY_TOKEN_MAP: Record<string, string> = {
  WheelDown: 'Scroll ↓',
  WheelUp: 'Scroll ↑',
  MouseBack: 'Mouse Back',
  MouseForward: 'Mouse Forward',
  MiddleClick: 'Middle Click',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Enter: 'Enter',
  Space: 'Space',
  Tab: 'Tab',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  '`': '`',
};

/**
 * Formats a canonical binding string into a human-friendly keycap label.
 */
export function formatBindingForDisplay(binding: string): string {
  if (DISPLAY_TOKEN_MAP[binding]) {
    return DISPLAY_TOKEN_MAP[binding];
  }
  const parts = binding.split('+');
  return parts.map((part) => DISPLAY_TOKEN_MAP[part] ?? part).join(' + ');
}

export function matchesBinding(binding: string, bindings: string[]): boolean {
  return bindings.includes(binding);
}

/**
 * Detects conflicting bindings across actions.
 * Actions in strictly disjoint contexts ('folder' vs 'file') are NOT flagged as conflicts,
 * allowing both `openFolder` and `openFile` to share `Enter`.
 */
export function findKeybindConflicts(
  keybinds: Record<KeybindAction, string[]>
): Record<string, KeybindAction[]> {
  const byBinding = new Map<string, KeybindAction[]>();

  for (const action of ALL_KEYBIND_ACTIONS) {
    const list = keybinds[action] ?? [];
    for (const binding of list) {
      if (!binding) continue;
      const existing = byBinding.get(binding);
      if (existing) {
        if (!existing.includes(action)) existing.push(action);
      } else {
        byBinding.set(binding, [action]);
      }
    }
  }

  const conflicts: Record<string, KeybindAction[]> = {};

  for (const [binding, actions] of byBinding.entries()) {
    if (actions.length < 2) continue;

    let hasOverlap = false;
    for (let i = 0; i < actions.length; i++) {
      for (let j = i + 1; j < actions.length; j++) {
        const g1 = ACTION_CONFLICT_GROUP[actions[i]];
        const g2 = ACTION_CONFLICT_GROUP[actions[j]];
        const disjoint = (g1 === 'folder' && g2 === 'file') || (g1 === 'file' && g2 === 'folder');
        if (!disjoint) {
          hasOverlap = true;
          break;
        }
      }
      if (hasOverlap) break;
    }

    if (hasOverlap) {
      conflicts[binding] = actions;
    }
  }

  return conflicts;
}

export function cloneDefaultKeybinds(): Record<KeybindAction, string[]> {
  const copy = {} as Record<KeybindAction, string[]>;
  for (const action of ALL_KEYBIND_ACTIONS) {
    copy[action] = [...DEFAULT_KEYBINDS[action]];
  }
  return copy;
}
