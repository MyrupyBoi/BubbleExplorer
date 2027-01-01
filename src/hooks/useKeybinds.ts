import { useEffect, useRef } from 'react';
import {
  MOUSE_WHEEL_DOWN,
  MOUSE_WHEEL_UP,
  matchesBinding,
  normalizeKeyboardEvent,
  normalizeMouseButton,
} from '../../shared/keybinds';
import type { KeybindAction, ScrollSensitivity } from '../../shared/types';

export interface UseKeybindsOptions {
  keybinds: Record<KeybindAction, string[]>;
  invertScroll: boolean;
  scrollSensitivity: ScrollSensitivity;
  disabled?: boolean;
  allowSettingsToggle?: boolean;
  captureWheel?: boolean;
  onAction: (action: KeybindAction) => void;
}

const WHEEL_THRESHOLD: Record<ScrollSensitivity, number> = {
  snappy: 40,
  balanced: 85,
  smooth: 130,
};

const WHEEL_COOLDOWN_MS = 45;
const WHEEL_IDLE_RESET_MS = 180;

// Ordered from most specific modifier combinations to least specific across all 43 actions.
const ORDERED_ACTIONS: KeybindAction[] = [
  'openSettings',
  'prevTab',
  'nextTab',
  'openCurrentInIde',
  'newFolder',
  'copyPath',
  'deepSearch',
  'compressZip',
  'deletePermanent',
  'openInIde',
  'showProperties',
  'togglePreview',
  'navHistoryBack',
  'navHistoryForward',
  'focusAddressBar',
  'refreshDir',
  'newWindow',
  'showMoreOptions',
  'newTab',
  'closeTab',
  'newFile',
  'copyItems',
  'cutItems',
  'pasteItems',
  'duplicateItems',
  'undoAction',
  'selectAll',
  'openInExplorer',
  'toggleFoldersOnly',
  'toggleHidden',
  'toggleQuickAccess',
  'openTerminal',
  'viewOrbit',
  'viewDetails',
  'viewGrid',
  'renameItem',
  'trashItems',
  'toggleSelectFocused',
  'quickFilter',
  'goRoot',
  'goBack',
  'scrollNext',
  'scrollPrev',
  'openFolder',
  'openFile',
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function useKeybinds({
  keybinds,
  invertScroll,
  scrollSensitivity,
  disabled = false,
  allowSettingsToggle = false,
  captureWheel = true,
  onAction,
}: UseKeybindsOptions): void {
  const onActionRef = useRef(onAction);
  const keybindsRef = useRef(keybinds);
  const invertRef = useRef(invertScroll);
  const sensitivityRef = useRef(scrollSensitivity);
  const disabledRef = useRef(disabled);
  const allowSettingsRef = useRef(allowSettingsToggle);
  const captureWheelRef = useRef(captureWheel);

  onActionRef.current = onAction;
  keybindsRef.current = keybinds;
  invertRef.current = invertScroll;
  sensitivityRef.current = scrollSensitivity;
  disabledRef.current = disabled;
  allowSettingsRef.current = allowSettingsToggle;
  captureWheelRef.current = captureWheel;

  useEffect(() => {
    let deltaAccum = 0;
    let lastStepAt = 0;
    let resetTimer: number | null = null;

    const dispatchForBinding = (binding: string, e: Event): boolean => {
      const binds = keybindsRef.current;

      for (const action of ORDERED_ACTIONS) {
        if (!matchesBinding(binding, binds[action] ?? [])) continue;

        if (disabledRef.current && !(action === 'openSettings' && allowSettingsRef.current)) {
          return false;
        }

        e.preventDefault();
        // openFolder and openFile are resolved by caller's context-aware handler
        onActionRef.current(action);
        return true;
      }

      return false;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat && e.key === 'Enter') return;

      const binding = normalizeKeyboardEvent(e);
      if (!binding) return;

      if (disabledRef.current) {
        if (
          allowSettingsRef.current &&
          matchesBinding(binding, keybindsRef.current.openSettings ?? [])
        ) {
          e.preventDefault();
          onActionRef.current('openSettings');
        }
        return;
      }

      if (isTypingTarget(e.target)) {
        // Still allow Ctrl+, to toggle settings while typing inside toolbar inputs
        if (matchesBinding(binding, keybindsRef.current.openSettings ?? [])) {
          e.preventDefault();
          onActionRef.current('openSettings');
        }
        return;
      }

      dispatchForBinding(binding, e);
    };

    const handleWheel = (e: WheelEvent) => {
      if (disabledRef.current || !captureWheelRef.current) return;
      if (isTypingTarget(e.target)) return;
      if (Math.abs(e.deltaY) < 0.01) return;

      const rawDelta = invertRef.current ? -e.deltaY : e.deltaY;
      // Normalize line-mode wheel deltas (Firefox/some mice) to pixel scale
      const deltaPx = e.deltaMode === 1 ? rawDelta * 32 : rawDelta;

      // Prevent resetting when reversing direction quickly
      if (deltaAccum !== 0 && Math.sign(deltaAccum) !== Math.sign(deltaPx)) {
        deltaAccum = 0;
      }
      deltaAccum += deltaPx;

      if (resetTimer !== null) {
        window.clearTimeout(resetTimer);
      }
      resetTimer = window.setTimeout(() => {
        deltaAccum = 0;
      }, WHEEL_IDLE_RESET_MS);

      const threshold = WHEEL_THRESHOLD[sensitivityRef.current];
      const now = performance.now();

      if (Math.abs(deltaAccum) >= threshold && now - lastStepAt >= WHEEL_COOLDOWN_MS) {
        const directionBinding = deltaAccum > 0 ? MOUSE_WHEEL_DOWN : MOUSE_WHEEL_UP;
        deltaAccum = 0;
        lastStepAt = now;
        dispatchForBinding(directionBinding, e);
      } else {
        e.preventDefault();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (disabledRef.current) return;
      const binding = normalizeMouseButton(e.button);
      if (!binding) return;
      dispatchForBinding(binding, e);
    };

    window.addEventListener('keydown', handleKeyDown, { passive: false });
    window.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      if (resetTimer !== null) window.clearTimeout(resetTimer);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);
}
