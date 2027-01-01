import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Cpu,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  HardDrive,
  Lock,
  Sparkles,
} from 'lucide-react';
import { THIS_PC_PATH, type AnimationSpeed, type FsItem } from '../../shared/types';
import { computeOrbitSlots, getBubblePurpleTint } from '../utils/orbitLayout';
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
  parseDragPathsPayload,
  setActiveInternalDragPaths,
} from '../utils/sortAndFilter';
import { useOrbitRing } from '../hooks/useOrbitRing';
import type { TransitionDirection } from '../hooks/useDirectory';

/** Half the `.center-bubble` diameter in global.css (regular / compact stage). */
const PARENT_RADIUS = 79;
const PARENT_RADIUS_COMPACT = 63;

const EMPTY_PATHS: ReadonlySet<string> = new Set();

export interface BubbleOrbitProps {
  currentPath: string;
  currentDisplayName: string;
  parentPath: string | null;
  items: FsItem[];
  selectedIndex: number;
  /** Running total of signed scroll steps, so the ring rolls the way the user scrolled. */
  stepCount: number;
  selectedPaths?: ReadonlySet<string>;
  cutPaths?: ReadonlySet<string>;
  maxVisibleBubbles: number;
  animationSpeed: AnimationSpeed;
  transitionDirection: TransitionDirection;
  transitionToken: number;
  loading: boolean;
  error?: string;
  filterQuery: string;
  onSelectIndex?: (idx: number) => void;
  onItemClick?: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onOpenItem: (item: FsItem) => void;
  onOpenInNewTab?: (item: FsItem) => void;
  onContextMenuItem?: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onContextMenuBackground?: (e: React.MouseEvent) => void;
  onDropOnFolder?: (sourcePaths: string[], destFolderPath: string, mode: 'move' | 'copy') => void;
  onDropExternalFiles?: (files: FileList, destFolderPath: string) => void;
  onGoBack: () => void;
}

function renderItemIcon(item: FsItem, size: number) {
  switch (getFileIconCategory(item)) {
    case 'drive':
      return <HardDrive size={size} strokeWidth={1.8} />;
    case 'folder':
      return <Folder size={size} strokeWidth={1.8} />;
    case 'json':
      return <FileJson size={size} strokeWidth={1.8} />;
    case 'code':
      return <FileCode2 size={size} strokeWidth={1.8} />;
    case 'image':
      return <FileImage size={size} strokeWidth={1.8} />;
    case 'archive':
      return <FileArchive size={size} strokeWidth={1.8} />;
    case 'text':
      return <FileText size={size} strokeWidth={1.8} />;
    default:
      return <File size={size} strokeWidth={1.8} />;
  }
}

function getItemMetaText(item: FsItem): string {
  if (item.kind === 'drive') {
    if (item.driveMeta?.freeBytes !== undefined && item.driveMeta?.totalBytes !== undefined) {
      return `${formatBytes(item.driveMeta.freeBytes)} free of ${formatBytes(item.driveMeta.totalBytes)}`;
    }
    return item.driveMeta?.driveType ?? 'Drive';
  }
  if (item.kind === 'folder') return 'Folder';
  const extLabel = item.extension ? item.extension.toUpperCase() : 'FILE';
  const sizeLabel = formatBytes(item.sizeBytes);
  return sizeLabel ? `${extLabel} · ${sizeLabel}` : extLabel;
}

function buildTooltipDetail(item: FsItem, actionHint: string): string {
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
  parts.push(actionHint);
  return parts.join(' · ');
}

export const BubbleOrbit: React.FC<BubbleOrbitProps> = ({
  currentPath,
  currentDisplayName,
  parentPath,
  items,
  selectedIndex,
  stepCount,
  selectedPaths = EMPTY_PATHS,
  cutPaths = EMPTY_PATHS,
  maxVisibleBubbles,
  animationSpeed,
  transitionDirection,
  transitionToken,
  loading,
  error,
  filterQuery,
  onSelectIndex,
  onItemClick,
  onOpenItem,
  onOpenInNewTab,
  onContextMenuItem,
  onContextMenuBackground,
  onDropOnFolder,
  onDropExternalFiles,
  onGoBack,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  // The ring rolls after the first click of a double-click, so remember what was clicked.
  const doubleClickItemRef = useRef<FsItem | null>(null);
  const [stageSize, setStageSize] = useState({ width: 1080, height: 620 });
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCompactStage = stageSize.width < 680 || stageSize.height < 480;

  const radiusX = useMemo(() => {
    const ratio = isCompactStage ? 0.37 : 0.34;
    const maxRx = Math.min(340, stageSize.width * ratio);
    return Math.max(150, maxRx);
  }, [isCompactStage, stageSize.width]);

  const radiusY = useMemo(() => {
    const ratio = isCompactStage ? 0.37 : 0.36;
    const maxRy = Math.min(235, stageSize.height * ratio);
    return Math.max(145, maxRy);
  }, [isCompactStage, stageSize.height]);

  const parentRadius = isCompactStage ? PARENT_RADIUS_COMPACT : PARENT_RADIUS;

  const ring = useOrbitRing({
    items,
    selectedIndex,
    stepCount,
    ringSize: maxVisibleBubbles,
    animationSpeed,
  });

  const slots = useMemo(
    () =>
      computeOrbitSlots(
        items.length,
        ring.position,
        maxVisibleBubbles,
        radiusX,
        radiusY,
        parentRadius
      ),
    [items.length, ring.position, maxVisibleBubbles, radiusX, radiusY, parentRadius]
  );

  const isThisPc = currentPath === THIS_PC_PATH;
  const canDropOnParent = Boolean(parentPath && parentPath !== THIS_PC_PATH);
  const canDropOnStage = !isThisPc;
  const speedClass = `speed-${animationSpeed}`;
  const transitionClass =
    animationSpeed === 'reduced' || transitionDirection === 'none'
      ? ''
      : transitionDirection === 'in'
        ? 'animate-zoom-in'
        : 'animate-zoom-out';

  const subtitle = useMemo(() => {
    if (error) return 'Access restricted';
    if (loading) return 'Scanning...';
    const count = items.length;
    if (isThisPc) {
      return `${count} ${count === 1 ? 'drive' : 'drives'}`;
    }
    return `${count} ${count === 1 ? 'item' : 'items'}`;
  }, [error, loading, items.length, isThisPc]);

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
        onDropOnFolder?.(sourcePaths, destPath, e.ctrlKey ? 'copy' : 'move');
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
      ref={stageRef}
      className={`orbit-stage ${speedClass} ${isCompactStage ? 'is-compact-stage' : ''} ${canDropOnStage && dropTargetPath === currentPath ? 'is-drop-target' : ''}`}
      onContextMenu={(e) => {
        if (!onContextMenuBackground) return;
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
      <div className="ambient-glow secondary" aria-hidden="true" />

      <div
        key={`${transitionToken}-${currentPath}`}
        className={`orbit-world ${transitionClass}`}
        onClickCapture={(e) => {
          if (e.detail === 1) doubleClickItemRef.current = null;
        }}
        onDoubleClick={() => {
          const item = doubleClickItemRef.current;
          doubleClickItemRef.current = null;
          if (item) onOpenItem(item);
        }}
      >
        {/* Orbital ring SVG track + active focus beam */}
        <svg
          className="orbit-svg"
          width={stageSize.width}
          height={stageSize.height}
          viewBox={`${-stageSize.width / 2} ${-stageSize.height / 2} ${stageSize.width} ${stageSize.height}`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id="focusBeam"
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={0}
              x2={0}
              y2={radiusY}
            >
              <stop offset="0%" stopColor="rgba(168, 85, 247, 0.12)" />
              <stop offset="100%" stopColor="rgba(192, 132, 252, 0.78)" />
            </linearGradient>
            <linearGradient
              id="orbitRingOuterFade"
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={-radiusY}
              x2={0}
              y2={radiusY}
            >
              <stop offset="0%" stopColor="rgba(168, 85, 247, 0)" />
              <stop offset="42%" stopColor="rgba(161, 161, 170, 0.06)" />
              <stop offset="72%" stopColor="rgba(168, 85, 247, 0.18)" />
              <stop offset="100%" stopColor="rgba(192, 132, 252, 0.34)" />
            </linearGradient>
            <linearGradient
              id="orbitRingInnerFade"
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={-radiusY * 0.62}
              x2={0}
              y2={radiusY * 0.62}
            >
              <stop offset="0%" stopColor="rgba(168, 85, 247, 0)" />
              <stop offset="48%" stopColor="rgba(168, 85, 247, 0.05)" />
              <stop offset="100%" stopColor="rgba(168, 85, 247, 0.18)" />
            </linearGradient>
          </defs>
          <ellipse
            cx={0}
            cy={0}
            rx={radiusX}
            ry={radiusY}
            className="orbit-ring-outer"
            stroke="url(#orbitRingOuterFade)"
          />
          <ellipse
            cx={0}
            cy={0}
            rx={radiusX * 0.62}
            ry={radiusY * 0.62}
            className="orbit-ring-inner"
            stroke="url(#orbitRingInnerFade)"
          />
          {items.length > 0 && (
            <line
              x1={0}
              y1={0}
              x2={0}
              y2={radiusY}
              stroke="url(#focusBeam)"
              strokeWidth={2}
              strokeDasharray="4 6"
            />
          )}
        </svg>

        {/* Top fade veil dissolving upper-hemisphere bubbles into black */}
        <div className="orbit-top-fade" aria-hidden="true" />

        {/* Center Bubble ("This PC" or active folder) */}
        <button
          type="button"
          className={`center-bubble ${isThisPc ? 'is-root' : 'is-folder'} ${canDropOnParent && dropTargetPath === parentPath ? 'is-drop-target' : ''}`}
          onClick={() => parentPath && onGoBack()}
          onContextMenu={(e) => {
            if (!onContextMenuBackground) return;
            e.preventDefault();
            e.stopPropagation();
            onContextMenuBackground(e);
          }}
          onDragOver={(e) => {
            if (canDropOnParent && parentPath) handleTargetDragOver(parentPath, e);
          }}
          onDragLeave={(e) => {
            if (canDropOnParent && parentPath) handleTargetDragLeave(parentPath, e);
          }}
          onDrop={(e) => {
            if (canDropOnParent && parentPath) handleTargetDrop(parentPath, e);
          }}
          disabled={!parentPath}
          aria-label={isThisPc ? 'This PC root bubble' : `${currentDisplayName}, click to go up`}
          data-tooltip={isThisPc ? 'This PC' : currentPath}
          data-tooltip-detail={
            canDropOnParent
              ? 'Click or Backspace to go up · Drop files to move here'
              : parentPath
                ? 'Click or Backspace to return to This PC'
                : 'Root Bubble: This PC'
          }
          data-tooltip-placement="bottom"
        >
          <div className="center-bubble-ring" aria-hidden="true" />
          <div className="center-bubble-icon">
            {isThisPc ? <Cpu size={34} strokeWidth={1.6} /> : <Folder size={34} strokeWidth={1.6} />}
          </div>
          <div className="center-bubble-title">{currentDisplayName}</div>
          <div className="center-bubble-sub">{subtitle}</div>
          {parentPath && (
            <span className="center-bubble-hint">
              <ArrowLeft size={11} /> Parent
            </span>
          )}
        </button>

        {/* Orbiting child bubbles */}
        {items.length > 0 &&
          slots.map((slot) => {
            const item = items[slot.itemIndex];
            if (!item) return null;

            const isFocused = slot.isFocused;
            const isSelected = selectedPaths.has(item.path);
            const isCut = cutPaths.has(item.path);
            const isContainer = item.kind === 'folder' || item.kind === 'drive';
            const isDropTarget = isContainer && dropTargetPath === item.path;
            const purpleTint = getBubblePurpleTint(item.path);
            const driveRatio = getDriveUsageRatio(item);
            const tooltipDetail = buildTooltipDetail(
              item,
              isFocused
                ? 'Click or Enter to open · Shift+Enter for IDE'
                : 'Click to focus · Double-click to open · Right-click for options'
            );

            return (
              <button
                key={slot.virtualIndex}
                type="button"
                tabIndex={slot.isRepeat ? -1 : undefined}
                aria-hidden={slot.isRepeat || undefined}
                draggable={item.kind !== 'drive'}
                className={[
                  'orbit-bubble',
                  `kind-${item.kind}`,
                  `tint-${purpleTint}`,
                  isFocused ? 'is-focused' : '',
                  slot.opacity === 0 ? 'is-out-of-view' : '',
                  isSelected ? 'is-selected' : '',
                  isCut ? 'is-cut' : '',
                  isDropTarget ? 'is-drop-target' : '',
                  item.isHidden ? 'is-hidden' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{
                  transform: `translate(${slot.x}px, ${slot.y}px) translate(-50%, -50%) scale(${slot.scale})`,
                  opacity: slot.opacity,
                  zIndex: slot.zIndex,
                }}
                aria-label={`${item.name}, ${getItemTypeLabel(item)}`}
                aria-pressed={isSelected || isFocused}
                data-tooltip={item.name}
                data-tooltip-detail={tooltipDetail}
                data-tooltip-placement={isFocused ? 'top' : 'auto'}
                onClick={(e) => {
                  // Second click of a double-click: handled by onDoubleClick above.
                  if (e.detail > 1) return;
                  const hasModifier = e.ctrlKey || e.metaKey || e.shiftKey;
                  if (!hasModifier && slot.virtualIndex === ring.target) {
                    if (e.detail === 1) onOpenItem(item);
                    return;
                  }
                  doubleClickItemRef.current = item;
                  ring.rotateTo(slot.virtualIndex);
                  if (onItemClick) {
                    onItemClick(item, slot.itemIndex, e);
                  } else {
                    onSelectIndex?.(slot.itemIndex);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1 && isContainer) {
                    e.preventDefault();
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1 && isContainer && onOpenInNewTab) {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenInNewTab(item);
                  }
                }}
                onContextMenu={(e) => {
                  if (!onContextMenuItem) return;
                  e.preventDefault();
                  e.stopPropagation();
                  // The menu focuses items that are not part of the selection yet.
                  if (!isSelected) ring.rotateTo(slot.virtualIndex);
                  onContextMenuItem(item, slot.itemIndex, e);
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
                {isFocused ? (
                  <div className="bubble-card-content">
                    <div className="bubble-icon-wrap">{renderItemIcon(item, 22)}</div>
                    <div className="bubble-meta-col">
                      <div className="bubble-name-focused">{item.name}</div>
                      <div className="bubble-sub-focused">{getItemMetaText(item)}</div>
                      {driveRatio !== null && (
                        <div className="drive-meter" aria-hidden="true">
                          <div className="drive-meter-fill" style={{ width: `${driveRatio}%` }} />
                        </div>
                      )}
                    </div>
                    {isSelected && (
                      <span className="bubble-select-badge" aria-hidden="true">
                        <Check size={11} strokeWidth={2.8} />
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="bubble-node-content">
                    <div className="bubble-node-orb">
                      {renderItemIcon(item, 19)}
                      {isSelected && (
                        <span className="bubble-select-badge is-orb" aria-hidden="true">
                          <Check size={10} strokeWidth={2.8} />
                        </span>
                      )}
                    </div>
                    <span className="bubble-node-label">{item.name}</span>
                  </div>
                )}
              </button>
            );
          })}

        {/* Status / Empty / Error overlays positioned softly above center */}
        {!loading && error && (
          <div className="orbit-state-banner is-error">
            <Lock size={15} />
            <span>{error}</span>
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="orbit-state-banner">
            <Sparkles size={15} />
            <span>
              {filterQuery.trim()
                ? `No bubbles match "${filterQuery.trim()}"`
                : 'This folder is empty — press Backspace to return.'}
            </span>
          </div>
        )}
      </div>

      {/* Subtle index badge */}
      {items.length > 0 && (
        <div className="orbit-counter" aria-live="polite">
          <span className="orbit-counter-active">{selectedIndex + 1}</span>
          <span className="orbit-counter-sep">/</span>
          <span>{items.length}</span>
          {items.length > maxVisibleBubbles && (
            <span className="orbit-counter-window">ring {maxVisibleBubbles}</span>
          )}
        </div>
      )}
    </main>
  );
};
