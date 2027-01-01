import type { FsItem } from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';
import { bubbleApi, isElectronRenderer } from './bubbleApi';
import {
  BUBBLE_DRAG_MIME,
  canDropPathsOnTarget,
  getActiveInternalDragPaths,
  getDragPaths,
  parseDragPathsPayload,
  setActiveInternalDragPaths,
} from './sortAndFilter';

export type DropMode = 'move' | 'copy';

export interface DropRequest {
  paths: string[];
  /** Dropped items that are not files on disk, such as a picture dragged from a web page. */
  contents: File[];
  mode: DropMode;
}

export type DropHandler = (drop: DropRequest, destPath: string) => void;

interface ModifierKeys {
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** `C:`, `\\server\share`, or `/` for anything else. */
function volumeOf(targetPath: string): string {
  const normalized = targetPath.replace(/\//g, '\\').replace(/^\\\\\?\\(UNC\\)?/i, (_all, unc) => (unc ? '\\\\' : ''));
  const drive = /^[a-z]:/i.exec(normalized);
  if (drive) return drive[0].toLowerCase();
  const share = /^\\\\[^\\]+\\[^\\]+/.exec(normalized);
  return share ? share[0].toLowerCase() : '/';
}

/** Like File Explorer: move within a drive, copy to another one. Ctrl copies and Shift moves. */
export function getDropMode(
  sourcePaths: readonly string[],
  destPath: string,
  keys: ModifierKeys
): DropMode {
  if (keys.shiftKey && !keys.ctrlKey) return 'move';
  if (keys.ctrlKey || keys.metaKey) return 'copy';
  const volume = volumeOf(destPath);
  return sourcePaths.every((source) => volumeOf(source) === volume) ? 'move' : 'copy';
}

/** Starts dragging items, in a form that other programs accept when running in Electron. */
export function startItemDrag(
  item: FsItem,
  selectedPaths: ReadonlySet<string>,
  e: React.DragEvent
): void {
  if (item.kind === 'drive') {
    e.preventDefault();
    return;
  }
  const paths = getDragPaths(item, selectedPaths);
  setActiveInternalDragPaths(paths);
  if (isElectronRenderer()) {
    // The system drag replaces the browser's, which could only carry text.
    e.preventDefault();
    void bubbleApi
      .startDrag(paths)
      .catch(() => {})
      // The drop on our own window can arrive just after the drag has ended.
      .then(() => setTimeout(() => setActiveInternalDragPaths([]), 500));
    return;
  }
  e.dataTransfer.setData(BUBBLE_DRAG_MIME, JSON.stringify(paths));
  e.dataTransfer.setData('text/plain', paths.join('\n'));
  e.dataTransfer.effectAllowed = 'copyMove';
}

/** Ends a browser drag. A system drag ends when `startDrag` resolves. */
export function endItemDrag(): void {
  setActiveInternalDragPaths([]);
}

const allowsMove = (effectAllowed: string): boolean =>
  /move|all|uninitialized/i.test(effectAllowed);

/**
 * Accepts or refuses a drag over a folder and sets the pointer. Returns whether it can be dropped.
 * The names of files from other programs are hidden until the drop, so only ours can be checked.
 */
export function acceptDrag(destPath: string, e: React.DragEvent): boolean {
  const types = Array.from(e.dataTransfer.types);
  if (destPath === THIS_PC_PATH) return false;
  if (!types.includes(BUBBLE_DRAG_MIME) && !types.includes('Files')) return false;
  const own = getActiveInternalDragPaths();
  if (own.length > 0 && !canDropPathsOnTarget(own, destPath)) {
    e.dataTransfer.dropEffect = 'none';
    return false;
  }
  e.preventDefault();
  const mode = own.length > 0 ? getDropMode(own, destPath, e) : e.shiftKey ? 'move' : 'copy';
  // Setting an effect that the source does not allow would make the system refuse the drop.
  e.dataTransfer.dropEffect =
    mode === 'move' && allowsMove(e.dataTransfer.effectAllowed) ? 'move' : 'copy';
  return true;
}

/** Reads what was dropped. `null` if there is nothing to do. */
export function readDrop(destPath: string, e: React.DragEvent): DropRequest | null {
  if (destPath === THIS_PC_PATH) return null;
  const own = [...getActiveInternalDragPaths()];
  const files = Array.from(e.dataTransfer.files);
  let paths = parseDragPathsPayload(e.dataTransfer.getData(BUBBLE_DRAG_MIME)) ?? [];
  const contents: File[] = [];
  if (paths.length === 0) {
    for (const file of files) {
      const filePath = bubbleApi.getPathForFile(file);
      if (filePath) paths.push(filePath);
      else contents.push(file);
    }
  }
  if (paths.length + contents.length === 0) return null;
  e.preventDefault();
  setActiveInternalDragPaths([]);
  const isOwn = own.length > 0 || Array.from(e.dataTransfer.types).includes(BUBBLE_DRAG_MIME);
  const mode =
    !isOwn && !allowsMove(e.dataTransfer.effectAllowed) ? 'copy' : getDropMode(paths, destPath, e);
  if (paths.length > 0 && !canDropPathsOnTarget(paths, destPath)) paths = [];
  return paths.length + contents.length > 0 ? { paths, contents, mode } : null;
}
