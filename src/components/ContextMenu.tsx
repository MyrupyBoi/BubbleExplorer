import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatBindingForDisplay } from '../../shared/keybinds';

export type ContextMenuEntry =
  | {
      type: 'item';
      id: string;
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      disabled?: boolean;
      disabledReason?: string;
      danger?: boolean;
      active?: boolean;
      onSelect: () => void;
    }
  | { type: 'separator'; id: string }
  | { type: 'header'; id: string; label: string };

export interface ContextMenuProps {
  x: number;
  y: number;
  entries: ContextMenuEntry[];
  onClose: () => void;
  ariaLabel?: string;
}

const VIEWPORT_MARGIN = 8;

function formatMenuShortcut(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes(' + ')) return trimmed;
  const parts = trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return trimmed;
  return formatBindingForDisplay(parts.join('+'));
}

function isFocusableItem(entry: ContextMenuEntry | undefined): boolean {
  return Boolean(entry && entry.type === 'item' && !entry.disabled);
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  entries,
  onClose,
  ariaLabel = 'Context menu',
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const keyboardNavRef = useRef(false);
  const focusedIndexRef = useRef(-1);
  const entriesRef = useRef(entries);
  const onCloseRef = useRef(onClose);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: x, top: y });
  const [positioned, setPositioned] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);

  focusedIndexRef.current = focusedIndex;
  entriesRef.current = entries;
  onCloseRef.current = onClose;

  const clampPosition = useCallback(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.height - VIEWPORT_MARGIN);

    let nextLeft = x;
    let nextTop = y;

    if (nextLeft + rect.width > window.innerWidth - VIEWPORT_MARGIN) {
      nextLeft = x - rect.width;
    }
    if (nextTop + rect.height > window.innerHeight - VIEWPORT_MARGIN) {
      nextTop = y - rect.height;
    }

    nextLeft = Math.min(Math.max(VIEWPORT_MARGIN, nextLeft), maxLeft);
    nextTop = Math.min(Math.max(VIEWPORT_MARGIN, nextTop), maxTop);

    setPosition({ left: nextLeft, top: nextTop });
    setPositioned(true);
  }, [x, y]);

  useLayoutEffect(() => {
    setPositioned(false);
    setFocusedIndex(-1);
    keyboardNavRef.current = false;
    clampPosition();
  }, [clampPosition, entries]);

  useEffect(() => {
    const el = menuRef.current;
    if (el) {
      el.focus({ preventScroll: true });
    }
  }, [x, y, entries]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const handleOutsideContextMenu = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const handleDismiss = () => {
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('contextmenu', handleOutsideContextMenu, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('contextmenu', handleOutsideContextMenu, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [onClose]);

  useEffect(() => {
    if (focusedIndex < 0) return;
    const btn = itemRefs.current.get(focusedIndex);
    if (btn) {
      btn.scrollIntoView({ block: 'nearest' });
      if (keyboardNavRef.current) {
        btn.focus({ preventScroll: true });
        keyboardNavRef.current = false;
      }
    }
  }, [focusedIndex]);

  const moveFocus = useCallback((delta: 1 | -1) => {
    const list = entriesRef.current;
    const total = list.length;
    if (total === 0) return;

    const current = focusedIndexRef.current;
    const start = current < 0 ? (delta === 1 ? -1 : 0) : current;
    for (let step = 1; step <= total; step++) {
      const candidate = (start + delta * step + total) % total;
      if (isFocusableItem(list[candidate])) {
        keyboardNavRef.current = true;
        setFocusedIndex(candidate);
        return;
      }
    }
  }, []);

  const focusEdge = useCallback((edge: 'first' | 'last') => {
    const list = entriesRef.current;
    if (edge === 'first') {
      for (let i = 0; i < list.length; i++) {
        if (isFocusableItem(list[i])) {
          keyboardNavRef.current = true;
          setFocusedIndex(i);
          return;
        }
      }
    } else {
      for (let i = list.length - 1; i >= 0; i--) {
        if (isFocusableItem(list[i])) {
          keyboardNavRef.current = true;
          setFocusedIndex(i);
          return;
        }
      }
    }
  }, []);

  const processKeyEvent = useCallback(
    (event: KeyboardEvent | React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        moveFocus(1);
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        moveFocus(-1);
        return;
      }

      if (event.key === 'Home') {
        event.preventDefault();
        event.stopPropagation();
        focusEdge('first');
        return;
      }

      if (event.key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        focusEdge('last');
        return;
      }

      if (event.key === 'Tab') {
        onCloseRef.current();
        return;
      }

      if (event.key === 'Enter' || event.key === ' ') {
        const idx = focusedIndexRef.current;
        const active = idx >= 0 ? entriesRef.current[idx] : undefined;
        if (active && active.type === 'item' && !active.disabled) {
          event.preventDefault();
          event.stopPropagation();
          onCloseRef.current();
          active.onSelect();
        }
      }
    },
    [focusEdge, moveFocus]
  );

  // Capture arrow/escape navigation even if focus slipped back to document.body.
  useEffect(() => {
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) {
        return;
      }
      processKeyEvent(event);
    };
    document.addEventListener('keydown', handleDocumentKeyDown, true);
    return () => document.removeEventListener('keydown', handleDocumentKeyDown, true);
  }, [processKeyEvent]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    processKeyEvent(event);
  };

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      className="context-menu"
      style={{
        position: 'fixed',
        left: `${position.left}px`,
        top: `${position.top}px`,
        visibility: positioned ? 'visible' : 'hidden',
      }}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {entries.map((entry, index) => {
        if (entry.type === 'separator') {
          return <div key={entry.id} role="separator" className="context-menu-separator" />;
        }

        if (entry.type === 'header') {
          return (
            <div key={entry.id} role="presentation" className="context-menu-header">
              {entry.label}
            </div>
          );
        }

        const isFocused = index === focusedIndex;
        const shortcutLabel = entry.shortcut ? formatMenuShortcut(entry.shortcut) : '';
        const classNames = [
          'context-menu-item',
          entry.danger ? 'is-danger' : '',
          entry.active ? 'is-active' : '',
          entry.disabled ? 'is-disabled' : '',
          isFocused && !entry.disabled ? 'is-focused' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <button
            key={entry.id}
            ref={(node) => {
              if (node) {
                itemRefs.current.set(index, node);
              } else {
                itemRefs.current.delete(index);
              }
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={entry.disabled ? 'true' : undefined}
            className={classNames}
            // Keep disabled items interactive to pointerover so delegated TooltipProvider shows disabledReason
            data-tooltip={entry.disabled && entry.disabledReason ? entry.disabledReason : undefined}
            data-tooltip-placement={entry.disabled && entry.disabledReason ? 'right' : undefined}
            onPointerEnter={() => {
              if (!entry.disabled) {
                setFocusedIndex(index);
              }
            }}
            onClick={() => {
              if (entry.disabled) return;
              onClose();
              entry.onSelect();
            }}
          >
            <span className="context-menu-item-left">
              {entry.icon && (
                <span className="context-menu-icon" aria-hidden="true">
                  {entry.icon}
                </span>
              )}
              <span className="context-menu-label">{entry.label}</span>
            </span>
            {shortcutLabel && (
              <kbd className="context-menu-shortcut" aria-hidden="true">
                {shortcutLabel}
              </kbd>
            )}
          </button>
        );
      })}
    </div>,
    document.body
  );
};
