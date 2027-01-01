import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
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
  Minus,
  Sparkles,
} from 'lucide-react';
import { THIS_PC_PATH, type FsItem, type SortDirection, type SortField } from '../../shared/types';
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

export interface DetailsViewProps {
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
  sortBy: SortField;
  sortDirection: SortDirection;
  onChangeSort: (field: SortField) => void;
  onToggleSelectAll: () => void;
  onItemClick: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onOpenItem: (item: FsItem) => void;
  onOpenInNewTab: (item: FsItem) => void;
  onContextMenuItem: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onContextMenuBackground: (e: React.MouseEvent) => void;
  onDropOnFolder: (sourcePaths: string[], destFolderPath: string, mode: 'move' | 'copy') => void;
  onDropExternalFiles?: (files: FileList, destFolderPath: string) => void;
  onGoBack: () => void;
}

const COLUMNS: Array<{ field: SortField; label: string; className: string; hint: string }> = [
  {
    field: 'name',
    label: 'Name',
    className: 'details-col-name',
    hint: 'Sort by name (natural alphanumeric order)',
  },
  {
    field: 'modified',
    label: 'Date Modified',
    className: 'details-col-modified',
    hint: 'Sort by last modified date (missing dates stay last)',
  },
  {
    field: 'type',
    label: 'Type',
    className: 'details-col-type',
    hint: 'Sort by file type label',
  },
  {
    field: 'size',
    label: 'Size',
    className: 'details-col-size',
    hint: 'Sort files by size and drives by capacity',
  },
];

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

function buildRowTooltipDetail(item: FsItem): string {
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

export const DetailsView: React.FC<DetailsViewProps> = ({
  items,
  selectedIndex,
  selectedPaths,
  cutPaths,
  currentPath,
  currentDisplayName,
  parentPath,
  loading,
  error,
  filterQuery,
  sortBy,
  sortDirection,
  onChangeSort,
  onToggleSelectAll,
  onItemClick,
  onOpenItem,
  onOpenInNewTab,
  onContextMenuItem,
  onContextMenuBackground,
  onDropOnFolder,
  onDropExternalFiles,
  onGoBack,
}) => {
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const isThisPc = currentPath === THIS_PC_PATH;
  const canDropOnStage = !isThisPc;

  const selectedCountInView = useMemo(() => {
    if (selectedPaths.size === 0 || items.length === 0) return 0;
    let count = 0;
    for (const item of items) {
      if (selectedPaths.has(item.path)) count++;
    }
    return count;
  }, [items, selectedPaths]);

  const allSelected = items.length > 0 && selectedCountInView === items.length;
  const someSelected = selectedCountInView > 0 && selectedCountInView < items.length;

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
      className={`details-view-stage ${canDropOnStage && dropTargetPath === currentPath ? 'is-drop-target' : ''}`}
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

      <div className="details-table-scroll">
        <table className="details-table" aria-label={`Contents of ${currentDisplayName}`}>
          <thead className="details-thead">
            <tr>
              <th className="details-col-check" scope="col">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={someSelected ? 'mixed' : allSelected}
                  aria-label={allSelected ? 'Deselect all items' : 'Select all items'}
                  className={`details-check-btn ${allSelected ? 'is-checked' : someSelected ? 'is-mixed' : ''}`}
                  onClick={onToggleSelectAll}
                  disabled={items.length === 0}
                  data-tooltip={allSelected ? 'Deselect all' : 'Select all'}
                  data-tooltip-detail={
                    items.length > 0
                      ? `${selectedCountInView} of ${items.length} selected`
                      : 'No items to select'
                  }
                  data-tooltip-shortcut="Ctrl+A"
                >
                  {allSelected ? (
                    <Check size={12} strokeWidth={2.8} />
                  ) : someSelected ? (
                    <Minus size={12} strokeWidth={2.8} />
                  ) : null}
                </button>
              </th>
              {COLUMNS.map((col) => {
                const isActive = sortBy === col.field;
                const nextDir = isActive && sortDirection === 'asc' ? 'descending' : 'ascending';
                return (
                  <th
                    key={col.field}
                    className={col.className}
                    scope="col"
                    aria-sort={
                      isActive ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      type="button"
                      className={`details-sort-btn ${isActive ? 'is-active' : ''} ${col.field === 'size' ? 'is-align-right' : ''}`}
                      onClick={() => onChangeSort(col.field)}
                      aria-label={`Sort by ${col.label} (${nextDir})`}
                      data-tooltip={`Sort by ${col.label}`}
                      data-tooltip-detail={
                        isActive
                          ? `Currently ${sortDirection === 'asc' ? 'ascending' : 'descending'} · Click to sort ${nextDir}`
                          : col.hint
                      }
                      data-tooltip-placement="bottom"
                    >
                      <span>{col.label}</span>
                      {isActive && (
                        <span className="details-sort-arrow" aria-hidden="true">
                          {sortDirection === 'asc' ? (
                            <ArrowUp size={13} strokeWidth={2.2} />
                          ) : (
                            <ArrowDown size={13} strokeWidth={2.2} />
                          )}
                        </span>
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {parentPath && (
              <tr
                className={`details-row details-parent-row ${parentPath !== THIS_PC_PATH && dropTargetPath === parentPath ? 'is-drop-target' : ''}`}
                onDoubleClick={onGoBack}
                onDragOver={(e) => {
                  if (parentPath !== THIS_PC_PATH) handleTargetDragOver(parentPath, e);
                }}
                onDragLeave={(e) => {
                  if (parentPath !== THIS_PC_PATH) handleTargetDragLeave(parentPath, e);
                }}
                onDrop={(e) => {
                  if (parentPath !== THIS_PC_PATH) handleTargetDrop(parentPath, e);
                }}
                data-tooltip="Parent folder"
                data-tooltip-detail={
                  parentPath !== THIS_PC_PATH
                    ? 'Double-click or press Backspace to go up · Drop files to move here'
                    : 'Double-click or press Backspace to return to This PC'
                }
              >
                <td className="details-col-check" />
                <td className="details-col-name" colSpan={4}>
                  <button
                    type="button"
                    className="details-parent-btn"
                    onClick={onGoBack}
                    data-tooltip="Parent folder"
                    data-tooltip-shortcut="Backspace"
                    data-tooltip-detail={
                      parentPath !== THIS_PC_PATH
                        ? 'Return to parent folder · Drop files to move here'
                        : 'Return to This PC'
                    }
                    data-tooltip-placement="right"
                  >
                    <ArrowLeft size={14} strokeWidth={2} />
                    <span>..</span>
                  </button>
                </td>
              </tr>
            )}

            {items.map((item, index) => {
              const isFocused = index === selectedIndex;
              const isSelected = selectedPaths.has(item.path);
              const isCut = cutPaths.has(item.path);
              const isContainer = item.kind === 'folder' || item.kind === 'drive';
              const isDropTarget = isContainer && dropTargetPath === item.path;
              const driveRatio = getDriveUsageRatio(item);
              const typeLabel = getItemTypeLabel(item);
              const modifiedLabel = formatDateShort(item.modifiedMs);
              const sizeLabel =
                item.kind === 'file' ? formatBytes(item.sizeBytes) : item.kind === 'folder' ? '—' : '';

              return (
                <tr
                  key={item.path}
                  tabIndex={isFocused ? 0 : -1}
                  draggable={item.kind !== 'drive'}
                  aria-selected={isSelected || isFocused}
                  aria-label={`${item.name}, ${typeLabel}`}
                  data-tooltip={item.name}
                  data-tooltip-detail={buildRowTooltipDetail(item)}
                  className={[
                    'details-row',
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
                  <td className="details-col-check">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`${isSelected ? 'Deselect' : 'Select'} ${item.name}`}
                      className={`details-check-btn ${isSelected ? 'is-checked' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onItemClick(item, index, e);
                      }}
                      data-tooltip={isSelected ? 'Deselect item' : 'Select item'}
                      data-tooltip-detail="Ctrl+Click to toggle · Shift+Click for range"
                      data-tooltip-placement="right"
                    >
                      {isSelected && <Check size={12} strokeWidth={2.8} />}
                    </button>
                  </td>
                  <td className="details-col-name">
                    <div className="details-name-cell">
                      <span className="details-item-icon" aria-hidden="true">
                        {renderItemIcon(item, 17)}
                      </span>
                      <span className="details-item-name">{item.name}</span>
                      {item.isSymlink && (
                        <span
                          className="details-item-flag"
                          aria-label="Symbolic link"
                          data-tooltip="Symbolic link"
                        >
                          <Link2 size={12} />
                        </span>
                      )}
                      {item.isReadOnly && (
                        <span
                          className="details-item-flag"
                          aria-label="Read-only"
                          data-tooltip="Read-only"
                        >
                          <Lock size={11} />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="details-col-modified">{modifiedLabel || '—'}</td>
                  <td className="details-col-type">{typeLabel}</td>
                  <td className="details-col-size">
                    {item.kind === 'drive' && driveRatio !== null ? (
                      <div className="details-drive-size">
                        <div className="drive-meter" aria-hidden="true">
                          <div className="drive-meter-fill" style={{ width: `${driveRatio}%` }} />
                        </div>
                        <span className="details-drive-text">
                          {formatBytes(item.driveMeta?.freeBytes)} free of{' '}
                          {formatBytes(item.driveMeta?.totalBytes)}
                        </span>
                      </div>
                    ) : (
                      <span className="details-mono-size">{sizeLabel || '—'}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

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
      </div>
    </main>
  );
};
