import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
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
import type { TransitionDirection } from '../hooks/useDirectory';

export interface BubbleOrbitProps {
  currentPath: string;
  currentDisplayName: string;
  parentPath: string | null;
  items: FsItem[];
  selectedIndex: number;
  maxVisibleBubbles: number;
  animationSpeed: AnimationSpeed;
  transitionDirection: TransitionDirection;
  transitionToken: number;
  loading: boolean;
  error?: string;
  filterQuery: string;
  onSelectIndex: (idx: number) => void;
  onOpenItem: (item: FsItem) => void;
  onGoBack: () => void;
}

const CODE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'rs',
  'go',
  'java',
  'cs',
  'cpp',
  'c',
  'h',
  'html',
  'css',
  'scss',
  'sql',
  'ps1',
  'sh',
  'bat',
]);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp']);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2']);
const TEXT_EXTS = new Set(['md', 'txt', 'log', 'ini', 'cfg', 'env', 'csv']);

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIdx]}`;
}

function renderItemIcon(item: FsItem, size: number) {
  if (item.kind === 'drive') return <HardDrive size={size} strokeWidth={1.8} />;
  if (item.kind === 'folder') return <Folder size={size} strokeWidth={1.8} />;

  const ext = item.extension ?? '';
  if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return <FileJson size={size} strokeWidth={1.8} />;
  }
  if (CODE_EXTS.has(ext)) return <FileCode2 size={size} strokeWidth={1.8} />;
  if (IMAGE_EXTS.has(ext)) return <FileImage size={size} strokeWidth={1.8} />;
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={size} strokeWidth={1.8} />;
  if (TEXT_EXTS.has(ext)) return <FileText size={size} strokeWidth={1.8} />;
  return <File size={size} strokeWidth={1.8} />;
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

export const BubbleOrbit: React.FC<BubbleOrbitProps> = ({
  currentPath,
  currentDisplayName,
  parentPath,
  items,
  selectedIndex,
  maxVisibleBubbles,
  animationSpeed,
  transitionDirection,
  transitionToken,
  loading,
  error,
  filterQuery,
  onSelectIndex,
  onOpenItem,
  onGoBack,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 1080, height: 620 });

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

  const radiusX = useMemo(() => {
    const maxRx = Math.min(340, stageSize.width * 0.34);
    return Math.max(170, maxRx);
  }, [stageSize.width]);

  const radiusY = useMemo(() => {
    const maxRy = Math.min(235, stageSize.height * 0.36);
    return Math.max(145, maxRy);
  }, [stageSize.height]);

  const slots = useMemo(
    () => computeOrbitSlots(items.length, selectedIndex, maxVisibleBubbles, radiusX, radiusY),
    [items.length, selectedIndex, maxVisibleBubbles, radiusX, radiusY]
  );

  const focusedSlot = slots.find((s) => s.isFocused);
  const isThisPc = currentPath === THIS_PC_PATH;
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

  return (
    <main ref={stageRef} className={`orbit-stage ${speedClass}`}>
      <div className="ambient-glow" aria-hidden="true" />
      <div className="ambient-glow secondary" aria-hidden="true" />

      <div key={`${transitionToken}-${currentPath}`} className={`orbit-world ${transitionClass}`}>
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
              y2={focusedSlot?.y ?? radiusY}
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
          {focusedSlot && (
            <line
              x1={0}
              y1={0}
              x2={focusedSlot.x}
              y2={focusedSlot.y}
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
          className={`center-bubble ${isThisPc ? 'is-root' : 'is-folder'}`}
          onClick={() => parentPath && onGoBack()}
          disabled={!parentPath}
          title={parentPath ? `Click to return to parent folder` : 'Root Bubble: This PC'}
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
            const purpleTint = getBubblePurpleTint(item.path);
            const driveRatio =
              item.kind === 'drive' &&
              item.driveMeta?.totalBytes &&
              item.driveMeta.totalBytes > 0 &&
              item.driveMeta.freeBytes !== undefined
                ? Math.min(
                    100,
                    Math.max(
                      0,
                      ((item.driveMeta.totalBytes - item.driveMeta.freeBytes) /
                        item.driveMeta.totalBytes) *
                        100
                    )
                  )
                : null;

            return (
              <button
                key={item.path}
                type="button"
                className={`orbit-bubble kind-${item.kind} tint-${purpleTint} ${isFocused ? 'is-focused' : ''}`}
                style={{
                  transform: `translate(${slot.x}px, ${slot.y}px) translate(-50%, -50%) scale(${slot.scale})`,
                  opacity: slot.opacity,
                  zIndex: slot.zIndex,
                }}
                onClick={() => {
                  if (isFocused) {
                    onOpenItem(item);
                  } else {
                    onSelectIndex(slot.itemIndex);
                  }
                }}
                onDoubleClick={() => onOpenItem(item)}
                title={`${item.name}\n${item.path}`}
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
                  </div>
                ) : (
                  <div className="bubble-node-content">
                    <div className="bubble-node-orb">{renderItemIcon(item, 19)}</div>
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
