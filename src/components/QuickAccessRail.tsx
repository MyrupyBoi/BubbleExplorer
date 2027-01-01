import React, { useState } from 'react';
import {
  Clock,
  Cpu,
  Download,
  FileText,
  Folder,
  Home,
  Image,
  Monitor,
  Music,
  Pin,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type { BreadcrumbItem, KnownFolderEntry } from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';
import { tooltipProps } from './Tooltip';

const BUBBLE_DRAG_MIME = 'application/x-bubble-paths';

export interface QuickAccessRailProps {
  knownFolders: KnownFolderEntry[];
  pinnedFolders: BreadcrumbItem[];
  recentFolders: BreadcrumbItem[];
  currentPath: string;
  isCurrentPinned: boolean;
  onNavigate: (path: string) => void;
  onOpenInNewTab: (path: string) => void;
  onOpenRecycleBin: () => void;
  onPinCurrent: () => void;
  onUnpinFolder: (path: string) => void;
  onContextMenuFolder?: (
    item: BreadcrumbItem,
    source: 'known' | 'pinned' | 'recent',
    e: React.MouseEvent
  ) => void;
  onDropOnFolder: (sourcePaths: string[], destFolderPath: string, mode: 'move' | 'copy') => void;
}

function normalizePathKey(p: string): string {
  return p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function hasBubbleDragData(e: React.DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes(BUBBLE_DRAG_MIME);
}

function parseDraggedPaths(e: React.DragEvent): string[] | null {
  try {
    const raw = e.dataTransfer.getData(BUBBLE_DRAG_MIME);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const paths = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
    return paths.length > 0 ? paths : null;
  } catch {
    return null;
  }
}

function isInvalidSelfDrop(sourcePaths: string[], destPath: string): boolean {
  const destKey = normalizePathKey(destPath);
  return sourcePaths.some((src) => {
    const srcKey = normalizePathKey(src);
    return destKey === srcKey || destKey.startsWith(`${srcKey}/`);
  });
}

function renderKnownIcon(icon: KnownFolderEntry['icon']): React.ReactNode {
  switch (icon) {
    case 'thispc':
      return <Cpu size={14} />;
    case 'home':
      return <Home size={14} />;
    case 'desktop':
      return <Monitor size={14} />;
    case 'downloads':
      return <Download size={14} />;
    case 'documents':
      return <FileText size={14} />;
    case 'pictures':
      return <Image size={14} />;
    case 'music':
      return <Music size={14} />;
    case 'videos':
      return <Video size={14} />;
    case 'trash':
      return <Trash2 size={14} />;
    default:
      return <Folder size={14} />;
  }
}

export const QuickAccessRail: React.FC<QuickAccessRailProps> = ({
  knownFolders,
  pinnedFolders,
  recentFolders,
  currentPath,
  isCurrentPinned,
  onNavigate,
  onOpenInNewTab,
  onOpenRecycleBin,
  onPinCurrent,
  onUnpinFolder,
  onContextMenuFolder,
  onDropOnFolder,
}) => {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const currentKey = normalizePathKey(currentPath);
  const canPinCurrent = currentPath !== THIS_PC_PATH && !isCurrentPinned;
  const pinnedKeys = new Set(pinnedFolders.map((folder) => normalizePathKey(folder.path)));
  const visibleRecentFolders = recentFolders.filter(
    (folder) => !pinnedKeys.has(normalizePathKey(folder.path))
  );

  const makeDropHandlers = (key: string, destPath: string, allowDrop: boolean) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!allowDrop || !hasBubbleDragData(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? 'copy' : 'move';
      setDragKey(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setDragKey((prev) => (prev === key ? null : prev));
      }
    },
    onDrop: (e: React.DragEvent) => {
      setDragKey((prev) => (prev === key ? null : prev));
      if (!allowDrop) return;
      const sourcePaths = parseDraggedPaths(e);
      if (!sourcePaths || isInvalidSelfDrop(sourcePaths, destPath)) return;
      e.preventDefault();
      const mode = e.ctrlKey || e.metaKey ? 'copy' : 'move';
      onDropOnFolder(sourcePaths, destPath, mode);
    },
  });

  return (
    <aside className="quick-access-rail" aria-label="Quick access sidebar">
      <div className="qa-scroll">
        {/* System Locations */}
        <section className="qa-section" aria-label="System Locations">
          <div className="qa-section-header">
            <span className="qa-section-title">System Locations</span>
          </div>
          <ul className="qa-list">
            {knownFolders.map((entry) => {
              const isTrash = entry.icon === 'trash';
              const isRoot = entry.path === THIS_PC_PATH;
              const isActive = !isTrash && normalizePathKey(entry.path) === currentKey;
              const key = `known:${entry.id}`;
              const isDropTarget = dragKey === key;
              const allowDrop = !isTrash && !isRoot;

              const detail = isTrash
                ? 'Open system Recycle Bin'
                : isRoot
                  ? 'System drives · Middle-click to open in new tab'
                  : `${entry.path} · Middle-click to open in new tab · Drop items to move · Ctrl+drop to copy`;

              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    className={`qa-item ${isActive ? 'is-active' : ''} ${
                      isDropTarget ? 'is-drop-target' : ''
                    } ${isTrash ? 'is-trash' : ''}`}
                    onClick={() => (isTrash ? onOpenRecycleBin() : onNavigate(entry.path))}
                    onMouseDown={(e) => {
                      if (e.button === 1 && !isTrash) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1 && !isTrash) {
                        e.preventDefault();
                        onOpenInNewTab(entry.path);
                      }
                    }}
                    onContextMenu={(e) => {
                      if (!isTrash && onContextMenuFolder) {
                        e.preventDefault();
                        onContextMenuFolder({ label: entry.label, path: entry.path }, 'known', e);
                      }
                    }}
                    {...makeDropHandlers(key, entry.path, allowDrop)}
                    {...tooltipProps(entry.label, undefined, detail, 'right')}
                  >
                    <span className="qa-item-icon">{renderKnownIcon(entry.icon)}</span>
                    <span className="qa-item-label">{entry.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Pinned Folders */}
        <section className="qa-section" aria-label="Pinned Folders">
          <div className="qa-section-header">
            <span className="qa-section-title">Pinned Folders</span>
            {canPinCurrent && (
              <button
                type="button"
                className="qa-header-action"
                onClick={onPinCurrent}
                {...tooltipProps(
                  'Pin current folder',
                  undefined,
                  `Add "${currentPath}" to Pinned Folders`,
                  'right'
                )}
              >
                <Pin size={11} />
                <span>Pin</span>
              </button>
            )}
          </div>

          {pinnedFolders.length === 0 ? (
            <div className="qa-empty-hint">No pinned folders yet</div>
          ) : (
            <ul className="qa-list">
              {pinnedFolders.map((folder) => {
                const isActive = normalizePathKey(folder.path) === currentKey;
                const key = `pinned:${folder.path}`;
                const isDropTarget = dragKey === key;

                return (
                  <li key={folder.path} className="qa-row">
                    <button
                      type="button"
                      className={`qa-item qa-item-with-action ${isActive ? 'is-active' : ''} ${
                        isDropTarget ? 'is-drop-target' : ''
                      }`}
                      onClick={() => onNavigate(folder.path)}
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          onOpenInNewTab(folder.path);
                        }
                      }}
                      onContextMenu={(e) => {
                        if (onContextMenuFolder) {
                          e.preventDefault();
                          onContextMenuFolder(folder, 'pinned', e);
                        }
                      }}
                      {...makeDropHandlers(key, folder.path, true)}
                      {...tooltipProps(
                        folder.label,
                        undefined,
                        `${folder.path} · Middle-click to open in new tab · Drop items to move · Ctrl+drop to copy`,
                        'right'
                      )}
                    >
                      <span className="qa-item-icon is-pinned">
                        <Folder size={14} />
                      </span>
                      <span className="qa-item-label">{folder.label}</span>
                    </button>
                    <button
                      type="button"
                      className="qa-unpin-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUnpinFolder(folder.path);
                      }}
                      {...tooltipProps(
                        'Unpin folder',
                        undefined,
                        `Remove "${folder.label}" from Pinned Folders`,
                        'right'
                      )}
                    >
                      <X size={11} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Recent Folders */}
        <section className="qa-section" aria-label="Recent Folders">
          <div className="qa-section-header">
            <span className="qa-section-title">Recent</span>
          </div>

          {visibleRecentFolders.length === 0 ? (
            <div className="qa-empty-hint">
              {recentFolders.length > 0 ? 'All recent folders are pinned' : 'No recent folders yet'}
            </div>
          ) : (
            <ul className="qa-list">
              {visibleRecentFolders.map((folder) => {
                const isActive = normalizePathKey(folder.path) === currentKey;
                const key = `recent:${folder.path}`;
                const isDropTarget = dragKey === key;

                return (
                  <li key={folder.path}>
                    <button
                      type="button"
                      className={`qa-item ${isActive ? 'is-active' : ''} ${
                        isDropTarget ? 'is-drop-target' : ''
                      }`}
                      onClick={() => onNavigate(folder.path)}
                      onMouseDown={(e) => {
                        if (e.button === 1) e.preventDefault();
                      }}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          onOpenInNewTab(folder.path);
                        }
                      }}
                      onContextMenu={(e) => {
                        if (onContextMenuFolder) {
                          e.preventDefault();
                          onContextMenuFolder(folder, 'recent', e);
                        }
                      }}
                      {...makeDropHandlers(key, folder.path, true)}
                      {...tooltipProps(
                        folder.label,
                        undefined,
                        `${folder.path} · Middle-click to open in new tab · Drop items to move · Ctrl+drop to copy`,
                        'right'
                      )}
                    >
                      <span className="qa-item-icon is-muted">
                        <Clock size={13} />
                      </span>
                      <span className="qa-item-label">{folder.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
};
