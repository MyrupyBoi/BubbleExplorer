import fs from 'node:fs';
import path from 'node:path';
import { ALL_KEYBIND_ACTIONS, cloneDefaultKeybinds } from '../shared/keybinds';
import type {
  AnimationSpeed,
  AppSettings,
  IdeConfig,
  ScrollSensitivity,
  ShiftEnterTarget,
} from '../shared/types';

export const SETTINGS_VERSION = 1;

export function createDefaultSettings(): AppSettings {
  return {
    version: SETTINGS_VERSION,
    selectedIdeId: 'vscode',
    customIdes: [],
    keybinds: cloneDefaultKeybinds(),
    foldersOnly: false,
    showHidden: false,
    shiftEnterTarget: 'focused',
    minimizeOnIdeOpen: false,
    invertScroll: false,
    scrollSensitivity: 'balanced',
    maxVisibleBubbles: 10,
    animationSpeed: 'normal',
  };
}

export const DEFAULT_SETTINGS: AppSettings = createDefaultSettings();

const VALID_SHIFT_TARGETS = new Set<ShiftEnterTarget>(['focused', 'current']);
const VALID_SCROLL_SENSITIVITIES = new Set<ScrollSensitivity>(['snappy', 'balanced', 'smooth']);
const VALID_ANIMATION_SPEEDS = new Set<AnimationSpeed>(['normal', 'fast', 'reduced']);

function sanitizeCustomIde(raw: unknown): IdeConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return null;
  if (typeof obj.executable !== 'string' || !obj.executable.trim()) return null;

  const argsTemplate = Array.isArray(obj.argsTemplate)
    ? obj.argsTemplate.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
    : ['{path}'];

  return {
    id: obj.id.trim(),
    name: obj.name.trim(),
    executable: obj.executable.trim(),
    argsTemplate: argsTemplate.length > 0 ? argsTemplate : ['{path}'],
    isCustom: true,
  };
}

/**
 * Pure helper that safely merges arbitrary persisted JSON with DEFAULT_SETTINGS,
 * ensuring missing or corrupted fields never crash the app.
 */
export function mergeWithDefaults(raw: unknown): AppSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const obj = raw as Record<string, unknown>;

  const keybinds = cloneDefaultKeybinds();
  if (obj.keybinds && typeof obj.keybinds === 'object') {
    const rawKeybinds = obj.keybinds as Record<string, unknown>;
    for (const action of ALL_KEYBIND_ACTIONS) {
      const value = rawKeybinds[action];
      if (Array.isArray(value)) {
        keybinds[action] = Array.from(
          new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))
        );
      }
    }
  }

  const customIdes = Array.isArray(obj.customIdes)
    ? obj.customIdes.map(sanitizeCustomIde).filter((ide): ide is IdeConfig => ide !== null)
    : [];

  const maxVisibleRaw =
    typeof obj.maxVisibleBubbles === 'number' && Number.isFinite(obj.maxVisibleBubbles)
      ? Math.round(obj.maxVisibleBubbles)
      : defaults.maxVisibleBubbles;

  return {
    version: SETTINGS_VERSION,
    selectedIdeId:
      typeof obj.selectedIdeId === 'string' && obj.selectedIdeId.trim().length > 0
        ? obj.selectedIdeId.trim()
        : defaults.selectedIdeId,
    customIdes,
    keybinds,
    foldersOnly: typeof obj.foldersOnly === 'boolean' ? obj.foldersOnly : defaults.foldersOnly,
    showHidden: typeof obj.showHidden === 'boolean' ? obj.showHidden : defaults.showHidden,
    shiftEnterTarget:
      typeof obj.shiftEnterTarget === 'string' &&
      VALID_SHIFT_TARGETS.has(obj.shiftEnterTarget as ShiftEnterTarget)
        ? (obj.shiftEnterTarget as ShiftEnterTarget)
        : defaults.shiftEnterTarget,
    minimizeOnIdeOpen:
      typeof obj.minimizeOnIdeOpen === 'boolean'
        ? obj.minimizeOnIdeOpen
        : defaults.minimizeOnIdeOpen,
    invertScroll: typeof obj.invertScroll === 'boolean' ? obj.invertScroll : defaults.invertScroll,
    scrollSensitivity:
      typeof obj.scrollSensitivity === 'string' &&
      VALID_SCROLL_SENSITIVITIES.has(obj.scrollSensitivity as ScrollSensitivity)
        ? (obj.scrollSensitivity as ScrollSensitivity)
        : defaults.scrollSensitivity,
    maxVisibleBubbles: Math.min(14, Math.max(6, maxVisibleRaw)),
    animationSpeed:
      typeof obj.animationSpeed === 'string' &&
      VALID_ANIMATION_SPEEDS.has(obj.animationSpeed as AnimationSpeed)
        ? (obj.animationSpeed as AnimationSpeed)
        : defaults.animationSpeed,
  };
}

export function loadSettings(filePath: string): { settings: AppSettings; existed: boolean } {
  try {
    if (!fs.existsSync(filePath)) {
      return { settings: createDefaultSettings(), existed: false };
    }
    const rawText = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(rawText) as unknown;
    return { settings: mergeWithDefaults(parsed), existed: true };
  } catch {
    return { settings: createDefaultSettings(), existed: false };
  }
}

export function saveSettings(filePath: string, settings: AppSettings): AppSettings {
  const sanitized = mergeWithDefaults(settings);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(sanitized, null, 2), 'utf-8');
  fs.renameSync(tempPath, filePath);
  return sanitized;
}
