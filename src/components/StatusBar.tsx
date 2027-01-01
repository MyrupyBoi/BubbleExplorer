import React from 'react';
import { ClipboardPaste, Info, Undo2, X } from 'lucide-react';
import { formatBindingForDisplay } from '../../shared/keybinds';
import type { KeybindAction, SortDirection, SortField, ViewMode } from '../../shared/types';
import { tooltipProps } from './Tooltip';

export interface StatusBarProps {
  totalCount: number;
  filteredCount: number;
  isFiltering: boolean;
  isRootThisPc: boolean;
  selectedCount: number;
  selectedBytes: number;
  onClearSelection: () => void;

  clipboardMode: 'copy' | 'cut' | null;
  clipboardCount: number;
  canPaste: boolean;
  onPaste: () => void;
  onClearClipboard: () => void;

  canUndo: boolean;
  lastUndoLabel?: string;
  onUndo: () => void;

  hasFocusedItem: boolean;
  onShowProperties: () => void;

  viewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
  keybinds: Record<KeybindAction, string[]>;
}

const VIEW_LABELS: Record<ViewMode, string> = {
  orbit: 'Orbit',
  details: 'Details',
  grid: 'Grid',
};

const SORT_LABELS: Record<SortField, string> = {
  name: 'Name',
  modified: 'Date',
  created: 'Created',
  type: 'Type',
  size: 'Size',
};

function firstKey(bindings: string[] | undefined, fallback: string): string {
  if (!bindings || bindings.length === 0) return fallback;
  return formatBindingForDisplay(bindings[0]);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  if (idx === 0) return `${Math.round(value)} B`;
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  totalCount,
  filteredCount,
  isFiltering,
  isRootThisPc,
  selectedCount,
  selectedBytes,
  onClearSelection,
  clipboardMode,
  clipboardCount,
  canPaste,
  onPaste,
  onClearClipboard,
  canUndo,
  lastUndoLabel,
  onUndo,
  hasFocusedItem,
  onShowProperties,
  viewMode,
  sortBy,
  sortDirection,
  keybinds,
}) => {
  const unitLabel = isRootThisPc
    ? totalCount === 1
      ? 'drive'
      : 'drives'
    : totalCount === 1
      ? 'item'
      : 'items';

  const countText = isFiltering
    ? `${filteredCount} of ${totalCount} ${unitLabel}`
    : `${totalCount} ${unitLabel}`;

  const kPaste = firstKey(keybinds.pasteItems, 'Ctrl + V');
  const kUndo = firstKey(keybinds.undoAction, 'Ctrl + Z');
  const kProps = firstKey(keybinds.showProperties, 'Alt + Enter');

  const sortArrow = sortDirection === 'asc' ? '↑' : '↓';
  const viewSortSummary = `${VIEW_LABELS[viewMode]} · ${SORT_LABELS[sortBy]} ${sortArrow}`;

  return (
    <footer className="status-bar" aria-label="Folder status bar">
      {/* Left: Item & Selection Counts */}
      <div className="status-bar-left">
        <span className="status-count">{countText}</span>

        {selectedCount > 0 && (
          <div className="status-selection-pill">
            <span>
              {selectedCount} selected
              {selectedBytes > 0 ? ` · ${formatBytes(selectedBytes)}` : ''}
            </span>
            <button
              type="button"
              className="status-pill-close"
              onClick={onClearSelection}
              {...tooltipProps('Clear selection', 'Esc', 'Deselect all selected items', 'top')}
            >
              <X size={10} />
            </button>
          </div>
        )}
      </div>

      {/* Center: Active Clipboard Pill */}
      <div className="status-bar-center">
        {clipboardMode && clipboardCount > 0 && (
          <div
            className={`status-clipboard-pill ${
              clipboardMode === 'cut' ? 'is-cut' : 'is-copy'
            }`}
          >
            <span className="status-pulse-dot" aria-hidden="true" />
            <span className="status-clipboard-label">
              {clipboardCount} {clipboardMode === 'cut' ? 'cut' : 'copied'}
            </span>
            <button
              type="button"
              className="status-clipboard-action"
              onClick={onPaste}
              disabled={!canPaste}
              {...tooltipProps(
                'Paste items',
                kPaste,
                canPaste
                  ? `${clipboardMode === 'cut' ? 'Move' : 'Copy'} ${clipboardCount} item(s) into the current folder`
                  : 'Open a folder to paste clipboard items',
                'top'
              )}
            >
              <ClipboardPaste size={11} />
              <span>Paste</span>
            </button>
            <button
              type="button"
              className="status-pill-close"
              onClick={onClearClipboard}
              {...tooltipProps(
                'Clear clipboard',
                undefined,
                'Discard pending copied or cut items',
                'top'
              )}
            >
              <X size={10} />
            </button>
          </div>
        )}
      </div>

      {/* Right: Undo, Properties, View/Sort Badge */}
      <div className="status-bar-right">
        <button
          type="button"
          className="status-action-btn"
          onClick={onUndo}
          disabled={!canUndo}
          {...tooltipProps(
            canUndo && lastUndoLabel ? `Undo ${lastUndoLabel}` : 'Undo',
            kUndo,
            canUndo
              ? lastUndoLabel
                ? `Revert "${lastUndoLabel}"`
                : 'Revert the last file operation'
              : 'No operations to undo',
            'top'
          )}
        >
          <Undo2 size={11} />
          <span>Undo</span>
        </button>

        <button
          type="button"
          className="status-action-btn"
          onClick={onShowProperties}
          disabled={!hasFocusedItem}
          {...tooltipProps(
            'Properties',
            kProps,
            hasFocusedItem
              ? 'Inspect metadata, recursive size, attributes, and SHA-256 checksum'
              : 'Focus an item to view its properties',
            'top'
          )}
        >
          <Info size={11} />
          <span>Properties</span>
        </button>

        <span
          className="status-view-badge"
          {...tooltipProps(
            'Active view & sort',
            undefined,
            `Viewing in ${VIEW_LABELS[viewMode]} mode, sorted by ${SORT_LABELS[sortBy]} (${
              sortDirection === 'asc' ? 'ascending' : 'descending'
            })`,
            'top'
          )}
        >
          {viewSortSummary}
        </span>
      </div>
    </footer>
  );
};
