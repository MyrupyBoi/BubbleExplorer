import React, { useMemo } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Lock,
  Minus,
  Sparkles,
} from 'lucide-react';
import { THIS_PC_PATH, isVirtualPath, type DetailsColumn, type FsItem, type SortDirection, type SortField } from '../../shared/types';
import {
  formatBytes,
  formatDateShort,
  getDriveUsageRatio,
  getItemTypeLabel,
} from '../utils/sortAndFilter';
import { useItemDetails } from '../hooks/useItemDetails';
import { useVirtualItems } from '../hooks/useVirtualItems';
import { ItemFlags, ItemIcon } from './ItemIcon';
import { SignInButton } from './SignInButton';
import { useDropTargets } from '../hooks/useDropTargets';
import { endItemDrag, startItemDrag, type DropHandler } from '../utils/dragAndDrop';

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
  /** Set when signing in to the server may help. */
  onSignIn?: () => void;
  filterQuery: string;
  sortBy: SortField;
  sortDirection: SortDirection;
  onChangeSort: (field: SortField) => void;
  /** Extra columns next to the usual ones. */
  columns: DetailsColumn[];
  onContextMenuHeader: (e: React.MouseEvent) => void;
  onToggleSelectAll: () => void;
  onItemClick: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onOpenItem: (item: FsItem) => void;
  onOpenInNewTab: (item: FsItem) => void;
  onContextMenuItem: (item: FsItem, index: number, e: React.MouseEvent) => void;
  onContextMenuBackground: (e: React.MouseEvent) => void;
  onDropItems?: DropHandler;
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

const CREATED_COLUMN: (typeof COLUMNS)[number] = {
  field: 'created',
  label: 'Date Created',
  className: 'details-col-extra',
  hint: 'Sort by the date each item was created',
};

export const DETAILS_COLUMN_LABELS: Record<DetailsColumn, string> = {
  created: 'Date Created',
  dimensions: 'Dimensions',
  length: 'Length',
  dateTaken: 'Date Taken',
  title: 'Title',
  authors: 'Authors',
  artists: 'Artists',
  album: 'Album',
  tags: 'Tags',
};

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
  onSignIn,
  filterQuery,
  sortBy,
  sortDirection,
  onChangeSort,
  columns,
  onContextMenuHeader,
  onToggleSelectAll,
  onItemClick,
  onOpenItem,
  onOpenInNewTab,
  onContextMenuItem,
  onContextMenuBackground,
  onDropItems,
  onGoBack,
}) => {
  const { activeKey: dropTargetPath, dropTarget } = useDropTargets(onDropItems);
  const canDropOnStage = !isVirtualPath(currentPath);

  const { scrollRef, listRef, range } = useVirtualItems<HTMLDivElement, HTMLTableSectionElement>({
    count: items.length,
    focusIndex: selectedIndex,
    focusKey: items[selectedIndex]?.path ?? '',
    getCoveredTop: (scroller) => scroller.querySelector('thead')?.offsetHeight ?? 0,
  });
  const visibleItems = useMemo(
    () => items.slice(range.start, range.end),
    [items, range.start, range.end]
  );
  const getDetails = useItemDetails(visibleItems, columns);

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

  return (
    <main
      className={`details-view-stage ${canDropOnStage && dropTargetPath === currentPath ? 'is-drop-target' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenuBackground(e);
      }}
      {...dropTarget(canDropOnStage ? currentPath : null, { isBackground: true })}
    >
      <div className="ambient-glow" aria-hidden="true" />

      <div className="details-table-scroll" ref={scrollRef}>
        <table
          className="details-table"
          style={columns.length > 0 ? { minWidth: 700 + columns.length * 150 } : undefined}
          aria-label={`Contents of ${currentDisplayName}`}
        >
          <thead
            className="details-thead"
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onContextMenuHeader(e);
            }}
          >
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
              {(columns.includes('created') ? [...COLUMNS, CREATED_COLUMN] : COLUMNS).map((col) => {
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
                          : `${col.hint} · Right-click to choose columns`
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
              {columns
                .filter((column) => column !== 'created')
                .map((column) => (
                  <th key={column} className="details-col-extra" scope="col">
                    <span className="details-plain-header">{DETAILS_COLUMN_LABELS[column]}</span>
                  </th>
                ))}
            </tr>
          </thead>

          <tbody>
            {parentPath && (
              <tr
                className={`details-row details-parent-row ${dropTargetPath === parentPath ? 'is-drop-target' : ''}`}
                onDoubleClick={onGoBack}
                {...dropTarget(isVirtualPath(parentPath) ? null : parentPath)}
                data-tooltip="Parent folder"
                data-tooltip-detail={
                  parentPath !== THIS_PC_PATH
                    ? 'Double-click or press Backspace to go up · Drop files to move here'
                    : 'Double-click or press Backspace to return to This PC'
                }
              >
                <td className="details-col-check" />
                <td className="details-col-name" colSpan={4 + columns.length}>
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
          </tbody>

          <tbody ref={listRef}>
            {range.before > 0 && <tr aria-hidden="true" style={{ height: range.before }} />}
            {visibleItems.map((item, offset) => {
              const index = range.start + offset;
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
                  data-virtual-item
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
                  onDragStart={(e) => startItemDrag(item, selectedPaths, e)}
                  onDragEnd={endItemDrag}
                  {...dropTarget(isContainer ? item.path : null)}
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
                        <ItemIcon item={item} size={17} />
                      </span>
                      <span className="details-item-name">{item.name}</span>
                      <ItemFlags item={item} />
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
                  {columns.includes('created') && (
                    <td className="details-col-extra">{formatDateShort(item.createdMs) || '—'}</td>
                  )}
                  {columns
                    .filter((column) => column !== 'created')
                    .map((column) => (
                      <td key={column} className="details-col-extra">
                        {getDetails(item)?.[column] ?? ''}
                      </td>
                    ))}
                </tr>
              );
            })}
            {range.after > 0 && <tr aria-hidden="true" style={{ height: range.after }} />}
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
            <SignInButton onSignIn={onSignIn} />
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
