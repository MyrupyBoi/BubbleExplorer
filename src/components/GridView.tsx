import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  HardDrive,
  Link2,
  Lock,
  Sparkles,
} from 'lucide-react';
import { THIS_PC_PATH, type FsItem } from '../../shared/types';
import {
  BUBBLE_DRAG_MIME,
  canDropPathsOnTarget,
  formatBytes,
  formatDateShort,
  getActiveInternalDragPaths,
  getDragPaths,
  getDriveUsageRatio,
  getFileIconCategory,
  getItemTypeLabel,
  isImageExtension,
  parseDragPathsPayload,
  setActiveInternalDragPaths,
} from '../utils/sortAndFilter';

export interface GridViewProps {
  items: FsItem[];
  selectedIndex: number;
  selectedPaths: ReadonlySet<string>;
  cutPaths: ReadonlySet<string>;
  currentPath: string;
  currentDisplayName: string;
  parentPath: string | null;
  loading: boolean;
  error?: string;
  filterQuery: string;
  onLoadThumbnail?: (filePath: string) => Promise<string | null>;
  onItemClick: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onOpenItem: (item: FsItem) => void;
  onOpenInNewTab: (item: FsItem) => void;
  onContextMenuItem: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onContextMenuBackground: (e: React.MouseEvent) => void;
  onDropOnFolder: (sourcePaths: string[], destFolderPath: string, mode: 'move' | 'copy') => void;
  onDropExternalFiles?: (files: FileList, destFolderPath: string) => void;
  onGoBack: () => void;
}

function renderItemIcon(item: FsItem, size: number) {
  switch (getFileIconCategory(item)) {
    case 'drive':
      return <HardDrive size={size} strokeWidth={1.6} />;
    case 'folder':
      return <Folder size={size} strokeWidth={1.6} />;
    case 'json':
      return <FileJson size={size} strokeWidth={1.6} />;
    case 'code':
      return <FileCode2 size={size} strokeWidth={1.6} />;
    case 'image':
      return <FileImage size={size} strokeWidth={1.6} />;
    case 'archive':
      return <FileArchive size={size} strokeWidth={1.6} />;
    case 'text':
      return <FileText size={size} strokeWidth={1.6} />;
    default:
      return <File size={size} strokeWidth={1.6} />;
  }
}

function buildCardMetaText(item: FsItem): string {
  if (item.kind === 'drive') {
    if (item.driveMeta?.freeBytes !== undefined && item.driveMeta?.totalBytes !== undefined) {
      return `${formatBytes(item.driveMeta.freeBytes)} free of ${formatBytes(item.driveMeta.totalBytes)}`;
    }
    return getItemTypeLabel(item);
  }
  if (item.kind === 'folder') {
    return formatDateShort(item.modifiedMs) || 'File folder';
  }
  const size = formatBytes(item.sizeBytes);
  const ext = item.extension ? item.extension.toUpperCase() : 'FILE';
  return size ? `${ext} · ${size}` : ext;
}

function buildCardTooltipDetail(item: FsItem): string {
  const parts: string[] = [getItemTypeLabel(item)];
  if (item.kind === 'drive') {
    if (item.driveMeta?.freeBytes !== undefined && item.driveMeta?.totalBytes !== undefined) {
      parts.push(
        `${formatBytes(item.driveMeta.freeBytes)} free of ${formatBytes(item.driveMeta.totalBytes)}`
      );
    }
  } else {
    if (item.kind === 'file') {
      const size = formatBytes(item.sizeBytes);
      if (size) parts.push(size);
    }
    const modified = formatDateShort(item.modifiedMs);
    if (modified) parts.push(modified);
  }
  const isContainer = item.kind === 'folder' || item.kind === 'drive';
  parts.push(
    isContainer
      ? 'Double-click to open · Middle-click for new tab · Right-click for options'
      : 'Double-click to open · Right-click for options'
  );
  return parts.join(' · ');
}

interface GridThumbnailProps {
  item: FsItem;
  onLoadThumbnail?: (filePath: string) => Promise<string | null>;
}

const GridThumbnail: React.FC<GridThumbnailProps> = ({ item, onLoadThumbnail }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shouldLoad = item.kind === 'file' && isImageExtension(item.extension) && Boolean(onLoadThumbnail);

  useEffect(() => {
    setThumbUrl(null);
    setFailed(false);
    setInView(false);
  }, [item.path]);

  useEffect(() => {
    if (!shouldLoad) return;
    const el = hostRef.current;
    if (!el) return;

    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldLoad, item.path]);

  useEffect(() => {
    if (!shouldLoad || !inView || !onLoadThumbnail || failed || thumbUrl) return;
    let cancelled = false;

    void onLoadThumbnail(item.path)
      .then((url) => {
        if (cancelled) return;
        if (url) {
          setThumbUrl(url);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [shouldLoad, inView, onLoadThumbnail, item.path, failed, thumbUrl]);

  return (
    <div ref={hostRef} className={`grid-card-visual kind-${item.kind}`}>
      {thumbUrl && !failed ? (
        <img
          src={thumbUrl}
          alt=""
          className="grid-card-thumb"
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="grid-card-icon" aria-hidden="true">
          {renderItemIcon(item, 36)}
        </span>
      )}
    </div>
  );
};

export const GridView: React.FC<GridViewProps> = ({
  items,
  selectedIndex,
  selectedPaths,
  cutPaths,
  currentPath,
  currentDisplayName,
  loading,
  error,
  filterQuery,
  onLoadThumbnail,
  onItemClick,
  onOpenItem,
  onOpenInNewTab,
  onContextMenuItem,
  onContextMenuBackground,
  onDropOnFolder,
  onDropExternalFiles,
}) => {
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const isThisPc = currentPath === THIS_PC_PATH;
  const canDropOnStage = !isThisPc;

  const handleDragStartItem = (item: FsItem, e: React.DragEvent) => {
    if (item.kind === 'drive') {
      e.preventDefault();
      return;
    }
    const paths = getDragPaths(item, selectedPaths);
    e.dataTransfer.setData(BUBBLE_DRAG_MIME, JSON.stringify(paths));
    e.dataTransfer.setData('text/plain', paths.join('\n'));
    e.dataTransfer.effectAllowed = 'copyMove';
    setActiveInternalDragPaths(paths);
  };

  const handleDragEndItem = () => {
    setActiveInternalDragPaths([]);
    setDropTargetPath(null);
  };

  const handleTargetDragOver = (destPath: string, e: React.DragEvent, stopBubble = true) => {
    if (!destPath || destPath === THIS_PC_PATH) return;
    const types = e.dataTransfer.types;
    const hasBubble = types.includes(BUBBLE_DRAG_MIME);
    const hasFiles = types.includes('Files');

    if (hasBubble) {
      const activePaths = getActiveInternalDragPaths();
      if (activePaths.length > 0 && !canDropPathsOnTarget(activePaths, destPath)) {
        e.dataTransfer.dropEffect = 'none';
        if (dropTargetPath === destPath) setDropTargetPath(null);
        return;
      }
      e.preventDefault();
      if (stopBubble) e.stopPropagation();
      e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move';
      if (dropTargetPath !== destPath) setDropTargetPath(destPath);
      return;
    }

    if (hasFiles && onDropExternalFiles) {
      e.preventDefault();
      if (stopBubble) e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      if (dropTargetPath !== destPath) setDropTargetPath(destPath);
    }
  };

  const handleTargetDragLeave = (destPath: string, e: React.DragEvent) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    if (dropTargetPath === destPath) {
      setDropTargetPath(null);
    }
  };

  const handleTargetDrop = (destPath: string, e: React.DragEvent, stopBubble = true) => {
    if (!destPath || destPath === THIS_PC_PATH) return;
    const raw = e.dataTransfer.getData(BUBBLE_DRAG_MIME);
    const hasBubble = Boolean(raw) || e.dataTransfer.types.includes(BUBBLE_DRAG_MIME);

    if (hasBubble) {
      e.preventDefault();
      if (stopBubble) e.stopPropagation();
      setDropTargetPath(null);
      setActiveInternalDragPaths([]);
      const sourcePaths = parseDragPathsPayload(raw);
      if (sourcePaths && canDropPathsOnTarget(sourcePaths, destPath)) {
        onDropOnFolder(sourcePaths, destPath, e.ctrlKey ? 'copy' : 'move');
      }
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0 && onDropExternalFiles) {
      e.preventDefault();
      if (stopBubble) e.stopPropagation();
      setDropTargetPath(null);
      onDropExternalFiles(e.dataTransfer.files, destPath);
    }
  };

  return (
    <main
      className={`grid-view-stage ${canDropOnStage && dropTargetPath === currentPath ? 'is-drop-target' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenuBackground(e);
      }}
      onDragOver={(e) => {
        if (canDropOnStage) handleTargetDragOver(currentPath, e, false);
      }}
      onDragLeave={(e) => {
        if (canDropOnStage) handleTargetDragLeave(currentPath, e);
      }}
      onDrop={(e) => {
        if (canDropOnStage) handleTargetDrop(currentPath, e, false);
      }}
    >
      <div className="ambient-glow" aria-hidden="true" />

      {items.length > 0 && (
        <div className="grid-view-list" role="grid" aria-label={`Contents of ${currentDisplayName}`}>
          {items.map((item, index) => {
            const isFocused = index === selectedIndex;
            const isSelected = selectedPaths.has(item.path);
            const isCut = cutPaths.has(item.path);
            const isContainer = item.kind === 'folder' || item.kind === 'drive';
            const isDropTarget = isContainer && dropTargetPath === item.path;
            const driveRatio = getDriveUsageRatio(item);

            return (
              <div
                key={item.path}
                role="gridcell"
                tabIndex={isFocused ? 0 : -1}
                draggable={item.kind !== 'drive'}
                aria-selected={isSelected || isFocused}
                aria-label={`${item.name}, ${getItemTypeLabel(item)}`}
                data-tooltip={item.name}
                data-tooltip-detail={buildCardTooltipDetail(item)}
                className={[
                  'grid-card',
                  `kind-${item.kind}`,
                  isFocused ? 'is-focused' : '',
                  isSelected ? 'is-selected' : '',
                  isCut ? 'is-cut' : '',
                  isDropTarget ? 'is-drop-target' : '',
                  item.isHidden ? 'is-hidden' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={(e) => onItemClick(item, index, e)}
                onDoubleClick={() => onOpenItem(item)}
                onMouseDown={(e) => {
                  if (e.button === 1 && isContainer) {
                    e.preventDefault();
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1 && isContainer) {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenInNewTab(item);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuItem(item, index, e);
                }}
                onDragStart={(e) => handleDragStartItem(item, e)}
                onDragEnd={handleDragEndItem}
                onDragOver={(e) => {
                  if (isContainer) handleTargetDragOver(item.path, e);
                }}
                onDragLeave={(e) => {
                  if (isContainer) handleTargetDragLeave(item.path, e);
                }}
                onDrop={(e) => {
                  if (isContainer) handleTargetDrop(item.path, e);
                }}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isSelected}
                  aria-label={`${isSelected ? 'Deselect' : 'Select'} ${item.name}`}
                  className={`grid-card-check ${isSelected ? 'is-checked' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onItemClick(item, index, e);
                  }}
                  data-tooltip={isSelected ? 'Deselect item' : 'Select item'}
                  data-tooltip-detail="Ctrl+Click to toggle · Shift+Click for range"
                  data-tooltip-placement="right"
                >
                  {isSelected && <Check size={11} strokeWidth={2.8} />}
                </button>

                {(item.isSymlink || item.isReadOnly) && (
                  <div className="grid-card-flags" aria-hidden="true">
                    {item.isSymlink && <Link2 size={11} />}
                    {item.isReadOnly && <Lock size={11} />}
                  </div>
                )}

                <GridThumbnail item={item} onLoadThumbnail={onLoadThumbnail} />

                <div className="grid-card-body">
                  <div className="grid-card-name">{item.name}</div>
                  <div className="grid-card-meta">{buildCardMetaText(item)}</div>
                  {driveRatio !== null && (
                    <div className="drive-meter" aria-hidden="true">
                      <div className="drive-meter-fill" style={{ width: `${driveRatio}%` }} />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {loading && items.length === 0 && (
        <div className="view-state-banner">
          <Sparkles size={15} />
          <span>Scanning {currentDisplayName}...</span>
        </div>
      )}

      {!loading && error && (
        <div className="view-state-banner is-error">
          <Lock size={15} />
          <span>{error}</span>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="view-state-banner">
          <Sparkles size={15} />
          <span>
            {filterQuery.trim()
              ? `No items match "${filterQuery.trim()}"`
              : 'This folder is empty — press Backspace to return.'}
          </span>
        </div>
      )}
    </main>
  );
};
