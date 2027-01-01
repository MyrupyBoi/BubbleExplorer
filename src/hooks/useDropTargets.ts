import { useState } from 'react';
import { acceptDrag, readDrop, type DropHandler } from '../utils/dragAndDrop';

export interface DropTargetProps {
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
}

/**
 * Makes elements accept dropped files. `activeKey` is the target under the pointer. Spread
 * `dropTarget(path)` on an element; pass `null` for one that can't take files.
 */
export function useDropTargets(onDrop: DropHandler | undefined): {
  activeKey: string | null;
  dropTarget: (destPath: string | null, options?: { key?: string; isBackground?: boolean }) => DropTargetProps;
} {
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const dropTarget = (
    destPath: string | null,
    { key = destPath ?? '', isBackground = false }: { key?: string; isBackground?: boolean } = {}
  ): DropTargetProps => {
    if (!destPath || !onDrop) return {};
    const release = (): void => setActiveKey((current) => (current === key ? null : current));
    return {
      onDragOver: (e) => {
        if (acceptDrag(destPath, e)) {
          // The background gets the drag only when no item on top of it did.
          if (!isBackground) e.stopPropagation();
          setActiveKey(key);
        } else {
          release();
        }
      },
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release();
      },
      onDrop: (e) => {
        setActiveKey(null);
        const drop = readDrop(destPath, e);
        if (!drop) return;
        if (!isBackground) e.stopPropagation();
        onDrop(drop, destPath);
      },
    };
  };

  return { activeKey, dropTarget };
}
