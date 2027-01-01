import React, { useEffect, useRef } from 'react';
import {
  MOUSE_WHEEL_DOWN,
  MOUSE_WHEEL_UP,
  normalizeKeyboardEvent,
  normalizeMouseButton,
} from '../../shared/keybinds';

export interface KeybindRecorderProps {
  onCapture: (binding: string) => void;
  onCancel: () => void;
}

export const KeybindRecorder: React.FC<KeybindRecorderProps> = ({ onCapture, onCancel }) => {
  const activeRef = useRef(true);

  useEffect(() => {
    activeRef.current = true;
    // Brief grace delay so the click that opened recording isn't immediately captured
    const readyAt = performance.now() + 80;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        onCancel();
        return;
      }

      const binding = normalizeKeyboardEvent(e);
      if (!binding) return;
      activeRef.current = false;
      onCapture(binding);
    };

    const handleWheel = (e: WheelEvent) => {
      if (!activeRef.current) return;
      if (performance.now() < readyAt) return;
      if (Math.abs(e.deltaY) < 1) return;

      e.preventDefault();
      e.stopPropagation();
      activeRef.current = false;
      onCapture(e.deltaY > 0 ? MOUSE_WHEEL_DOWN : MOUSE_WHEEL_UP);
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (!activeRef.current) return;
      if (performance.now() < readyAt) return;
      const binding = normalizeMouseButton(e.button);
      if (!binding) return;

      e.preventDefault();
      e.stopPropagation();
      activeRef.current = false;
      onCapture(binding);
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true, passive: false });
    window.addEventListener('wheel', handleWheel, { capture: true, passive: false });
    window.addEventListener('mouseup', handleMouseUp, { capture: true });

    return () => {
      activeRef.current = false;
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      window.removeEventListener('wheel', handleWheel, { capture: true });
      window.removeEventListener('mouseup', handleMouseUp, { capture: true });
    };
  }, [onCapture, onCancel]);

  return (
    <span className="keybind-recorder-pill">
      <span className="recorder-dot" aria-hidden="true" />
      Press key or scroll…{' '}
      <button
        type="button"
        onClick={onCancel}
        data-tooltip="Cancel recording"
        data-tooltip-shortcut="Esc"
      >
        Esc
      </button>
    </span>
  );
};
