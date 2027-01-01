import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronRight,
  Copy,
  CornerDownLeft,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderSearch,
  HardDrive,
  LayoutGrid,
  List,
  Orbit,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Settings,
  Star,
  X,
} from 'lucide-react';
import { formatBindingForDisplay } from '../../shared/keybinds';
import type {
  BreadcrumbItem,
  KeybindAction,
  SortDirection,
  SortField,
  ViewMode,
} from '../../shared/types';
import { THIS_PC_PATH } from '../../shared/types';
import { tooltipProps } from './Tooltip';

const BUBBLE_DRAG_MIME = 'application/x-bubble-paths';

export interface ExplorerTabSummary {
  id: string;
  title: string;
  path: string;
}

export interface TitleBarProps {
  tabs: ExplorerTabSummary[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onDropOnTab?: (tabId: string, sourcePaths: string[], mode: 'move' | 'copy') => void;
  onContextMenuTab?: (tab: ExplorerTabSummary, e: React.MouseEvent) => void;

  currentPath: string;
  breadcrumbs: BreadcrumbItem[];
  canGoBack: boolean;
  canGoForward: boolean;
  canGoUp: boolean;
  onNavBack: () => void;
  onNavForward: () => void;
  onGoUp: () => void;
  onRefresh: () => void;

  onNavigateBreadcrumb: (path: string) => void;
  onOpenPathInNewTab?: (path: string) => void;
  onContextMenuBreadcrumb?: (crumb: BreadcrumbItem, e: React.MouseEvent) => void;
  onDropOnBreadcrumb?: (sourcePaths: string[], destPath: string, mode: 'move' | 'copy') => void;

  isEditingAddress: boolean;
  addressInputRef: React.RefObject<HTMLInputElement | null>;
  addressError?: string | null;
  onStartAddressEdit: () => void;
  onAddressSubmit: (rawPath: string) => void;
  onCancelAddressEdit: () => void;

  isCurrentPinned: boolean;
  onTogglePinCurrent: () => void;
  onCopyCurrentPath: () => void;

  filterQuery: string;
  onFilterChange: (q: string) => void;
  filterInputRef: React.RefObject<HTMLInputElement | null>;
  onOpenDeepSearch: () => void;

  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  sortBy: SortField;
  sortDirection: SortDirection;
  onChangeSort: (field: SortField, direction: SortDirection) => void;

  foldersOnly: boolean;
  onToggleFoldersOnly: () => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  showQuickAccess: boolean;
  onToggleQuickAccess: () => void;
  showPreviewPane: boolean;
  onTogglePreviewPane: () => void;
  onOpenSettings: () => void;

  keybinds: Record<KeybindAction, string[]>;
}

const SORT_OPTIONS: Array<{ field: SortField; label: string; shortLabel: string; detail: string }> = [
  { field: 'name', label: 'Name', shortLabel: 'Name', detail: 'Sort alphabetically with natural numbering' },
  { field: 'modified', label: 'Date Modified', shortLabel: 'Date', detail: 'Sort by last modified timestamp' },
  { field: 'type', label: 'Type', shortLabel: 'Type', detail: 'Sort by file kind and extension' },
  { field: 'size', label: 'Size', shortLabel: 'Size', detail: 'Sort files by byte size and drives by capacity' },
];

function firstKey(bindings: string[] | undefined, fallback: string): string {
  if (!bindings || bindings.length === 0) return fallback;
  return formatBindingForDisplay(bindings[0]);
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

export const TitleBar: React.FC<TitleBarProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onDropOnTab,
  onContextMenuTab,
  currentPath,
  breadcrumbs,
  canGoBack,
  canGoForward,
  canGoUp,
  onNavBack,
  onNavForward,
  onGoUp,
  onRefresh,
  onNavigateBreadcrumb,
  onOpenPathInNewTab,
  onContextMenuBreadcrumb,
  onDropOnBreadcrumb,
  isEditingAddress,
  addressInputRef,
  addressError,
  onStartAddressEdit,
  onAddressSubmit,
  onCancelAddressEdit,
  isCurrentPinned,
  onTogglePinCurrent,
  onCopyCurrentPath,
  filterQuery,
  onFilterChange,
  filterInputRef,
  onOpenDeepSearch,
  viewMode,
  onChangeViewMode,
  sortBy,
  sortDirection,
  onChangeSort,
  foldersOnly,
  onToggleFoldersOnly,
  showHidden,
  onToggleHidden,
  showQuickAccess,
  onToggleQuickAccess,
  showPreviewPane,
  onTogglePreviewPane,
  onOpenSettings,
  keybinds,
}) => {
  const [draftAddress, setDraftAddress] = useState('');
  const [sortOpen, setSortOpen] = useState(false);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragCrumbPath, setDragCrumbPath] = useState<string | null>(null);

  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbStripRef = useRef<HTMLElement | null>(null);
  const wasEditingRef = useRef(false);

  // Keep current folder crumb visible when path truncates at narrow viewports.
  useEffect(() => {
    const el = breadcrumbStripRef.current;
    if (el) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [breadcrumbs, isEditingAddress]);

  // Sync draft path and auto-select on entering address edit mode.
  useEffect(() => {
    if (isEditingAddress && !wasEditingRef.current) {
      setDraftAddress(currentPath === THIS_PC_PATH ? '' : currentPath);
      requestAnimationFrame(() => {
        addressInputRef.current?.focus();
        addressInputRef.current?.select();
      });
    }
    wasEditingRef.current = isEditingAddress;
  }, [isEditingAddress, currentPath, addressInputRef]);

  // Dismiss sort popover on outside pointerdown or Escape.
  useEffect(() => {
    if (!sortOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setSortOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setSortOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [sortOpen]);

  const isRootThisPc = currentPath === THIS_PC_PATH;

  const kNewTab = firstKey(keybinds.newTab, 'Ctrl + T');
  const kCloseTab = firstKey(keybinds.closeTab, 'Ctrl + W');
  const kBack = firstKey(keybinds.navHistoryBack, 'Alt + ←');
  const kForward = firstKey(keybinds.navHistoryForward, 'Alt + →');
  const kUp = firstKey(keybinds.goBack, 'Backspace');
  const kRefresh = firstKey(keybinds.refreshDir, 'F5');
  const kRoot = firstKey(keybinds.goRoot, 'Home');
  const kAddress = firstKey(keybinds.focusAddressBar, 'Ctrl + L');
  const kCopyPath = firstKey(keybinds.copyPath, 'Ctrl + Shift + C');
  const kFilter = firstKey(keybinds.quickFilter, '/');
  const kDeepSearch = firstKey(keybinds.deepSearch, 'Ctrl + Shift + F');
  const kViewOrbit = firstKey(keybinds.viewOrbit, 'Ctrl + 1');
  const kViewDetails = firstKey(keybinds.viewDetails, 'Ctrl + 2');
  const kViewGrid = firstKey(keybinds.viewGrid, 'Ctrl + 3');
  const kFoldersOnly = firstKey(keybinds.toggleFoldersOnly, 'Ctrl + F');
  const kHidden = firstKey(keybinds.toggleHidden, 'Ctrl + H');
  const kQuickAccess = firstKey(keybinds.toggleQuickAccess, 'Ctrl + B');
  const kPreview = firstKey(keybinds.togglePreview, 'Alt + P');
  const kSettings = firstKey(keybinds.openSettings, 'Ctrl + ,');

  const activeSortMeta = SORT_OPTIONS.find((opt) => opt.field === sortBy) ?? SORT_OPTIONS[0];
  const canCloseTabs = tabs.length > 1;

  return (
    <header className="titlebar-shell">
      {/* Row 1: Draggable Tab Strip */}
      <div className="titlebar titlebar-tabs-row">
        <button
          type="button"
          className="titlebar-brand no-drag"
          onClick={() => onNavigateBreadcrumb(THIS_PC_PATH)}
          {...tooltipProps(
            'BubbleExplorer',
            kRoot,
            'Navigate to This PC and view all system drives',
            'bottom'
          )}
        >
          <span className="brand-orb" aria-hidden="true" />
          <span className="brand-name">BubbleExplorer</span>
        </button>

        <div className="tab-strip no-drag" role="tablist" aria-label="Open tabs">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isTabRoot = tab.path === THIS_PC_PATH;
            const isDropTarget = dragTabId === tab.id;
            const tabPathLabel = isTabRoot ? 'This PC' : tab.path;
            const tabDetailParts = [tabPathLabel];
            if (canCloseTabs) tabDetailParts.push('Middle-click to close');
            if (!isTabRoot && onDropOnTab) {
              tabDetailParts.push('Drop items to move · Ctrl+drop to copy');
            }

            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={isActive ? 0 : -1}
                aria-selected={isActive}
                className={`tab-pill ${isActive ? 'is-active' : ''} ${
                  isDropTarget ? 'is-drop-target' : ''
                }`}
                onClick={() => onSelectTab(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(tab.id);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1 && canCloseTabs) {
                    e.preventDefault();
                    onCloseTab(tab.id);
                  }
                }}
                onContextMenu={(e) => {
                  if (onContextMenuTab) {
                    e.preventDefault();
                    onContextMenuTab(tab, e);
                  }
                }}
                onDragOver={(e) => {
                  if (!onDropOnTab || isTabRoot || !hasBubbleDragData(e)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? 'copy' : 'move';
                  setDragTabId(tab.id);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragTabId((prev) => (prev === tab.id ? null : prev));
                  }
                }}
                onDrop={(e) => {
                  setDragTabId((prev) => (prev === tab.id ? null : prev));
                  if (!onDropOnTab || isTabRoot) return;
                  const sourcePaths = parseDraggedPaths(e);
                  if (!sourcePaths || isInvalidSelfDrop(sourcePaths, tab.path)) return;
                  e.preventDefault();
                  const mode = e.ctrlKey || e.metaKey ? 'copy' : 'move';
                  onDropOnTab(tab.id, sourcePaths, mode);
                }}
                {...tooltipProps(
                  tab.title || 'This PC',
                  isActive && canCloseTabs ? kCloseTab : undefined,
                  tabDetailParts.join(' · '),
                  'bottom'
                )}
              >
                {isTabRoot ? (
                  <HardDrive size={12} className="tab-icon" />
                ) : (
                  <Folder size={12} className="tab-icon" />
                )}
                <span className="tab-title">{tab.title || 'This PC'}</span>
                {canCloseTabs && (
                  <button
                    type="button"
                    className="tab-close-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    {...tooltipProps('Close tab', kCloseTab, `Close "${tab.title || 'This PC'}"`, 'bottom')}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            className="tab-new-btn"
            onClick={onNewTab}
            {...tooltipProps('New tab', kNewTab, 'Open a new tab at This PC', 'bottom')}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Row 2: Navigation, Address/Breadcrumbs, Filter, View & Tools */}
      <div className="titlebar-nav-row no-drag">
        <div className="nav-controls" role="group" aria-label="History navigation">
          <button
            type="button"
            className="icon-btn nav-btn"
            onClick={onNavBack}
            disabled={!canGoBack}
            {...tooltipProps(
              'Back',
              kBack,
              canGoBack ? 'Return to the previous location in this tab' : 'No previous history',
              'bottom'
            )}
          >
            <ArrowLeft size={14} />
          </button>

          <button
            type="button"
            className="icon-btn nav-btn"
            onClick={onNavForward}
            disabled={!canGoForward}
            {...tooltipProps(
              'Forward',
              kForward,
              canGoForward ? 'Go forward in this tab history' : 'No forward history',
              'bottom'
            )}
          >
            <ArrowRight size={14} />
          </button>

          <button
            type="button"
            className="icon-btn nav-btn"
            onClick={onGoUp}
            disabled={!canGoUp}
            {...tooltipProps(
              'Up',
              kUp,
              canGoUp ? 'Move up to the parent folder' : 'Already at This PC',
              'bottom'
            )}
          >
            <ArrowUp size={14} />
          </button>

          <button
            type="button"
            className="icon-btn nav-btn"
            onClick={onRefresh}
            {...tooltipProps('Refresh', kRefresh, 'Reload the current directory listing', 'bottom')}
          >
            <RotateCw size={13} />
          </button>
        </div>

        {/* Address Bar / Breadcrumb Combo */}
        <div
          className={`address-bar ${isEditingAddress ? 'is-editing' : ''} ${
            addressError ? 'has-error' : ''
          }`}
        >
          {isEditingAddress ? (
            <form
              className="address-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                onAddressSubmit(draftAddress);
              }}
            >
              <FolderOpen size={13} className="address-edit-icon" />
              <input
                ref={addressInputRef}
                type="text"
                className="address-input"
                value={draftAddress}
                placeholder="Type path, %APPDATA%, or ~ and press Enter"
                aria-label="Address bar path"
                onChange={(e) => setDraftAddress(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    onCancelAddressEdit();
                  }
                }}
                {...tooltipProps(
                  'Address bar',
                  kAddress,
                  'Type a path, %ENV_VAR%, or ~ and press Enter',
                  'bottom'
                )}
              />
              {addressError && (
                <span
                  className="address-error-hint"
                  role="alert"
                  {...tooltipProps('Invalid path', undefined, addressError, 'bottom')}
                >
                  {addressError}
                </span>
              )}
              <button
                type="submit"
                className="icon-btn address-inline-btn"
                {...tooltipProps('Go to path', 'Enter', 'Navigate to entered path', 'bottom')}
              >
                <CornerDownLeft size={12} />
              </button>
              <button
                type="button"
                className="icon-btn address-inline-btn"
                onClick={onCancelAddressEdit}
                {...tooltipProps('Cancel', 'Esc', 'Return to breadcrumb view', 'bottom')}
              >
                <X size={12} />
              </button>
            </form>
          ) : (
            <>
              <nav
                ref={breadcrumbStripRef}
                className="breadcrumb-strip"
                aria-label="Current location"
                onClick={(e) => {
                  if (e.target === e.currentTarget) {
                    onStartAddressEdit();
                  }
                }}
                {...tooltipProps(
                  'Location bar',
                  kAddress,
                  'Click empty space or press shortcut to type a path',
                  'bottom'
                )}
              >
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  const isCrumbRoot = crumb.path === THIS_PC_PATH;
                  const isDropTarget = dragCrumbPath === crumb.path;
                  const detailParts = [isCrumbRoot ? 'System drives' : crumb.path];
                  if (onOpenPathInNewTab) detailParts.push('Middle-click for new tab');
                  if (!isCrumbRoot && onDropOnBreadcrumb) {
                    detailParts.push('Drop items to move · Ctrl+drop to copy');
                  }

                  return (
                    <React.Fragment key={crumb.path}>
                      {idx > 0 && <ChevronRight size={13} className="crumb-sep" />}
                      <button
                        type="button"
                        className={`crumb-btn ${isLast ? 'is-current' : ''} ${
                          isDropTarget ? 'is-drop-target' : ''
                        }`}
                        onClick={() => {
                          if (!isLast) {
                            onNavigateBreadcrumb(crumb.path);
                          }
                        }}
                        onMouseDown={(e) => {
                          if (e.button === 1) e.preventDefault();
                        }}
                        onAuxClick={(e) => {
                          if (e.button === 1 && onOpenPathInNewTab) {
                            e.preventDefault();
                            onOpenPathInNewTab(crumb.path);
                          }
                        }}
                        onContextMenu={(e) => {
                          if (onContextMenuBreadcrumb) {
                            e.preventDefault();
                            onContextMenuBreadcrumb(crumb, e);
                          }
                        }}
                        onDragOver={(e) => {
                          if (!onDropOnBreadcrumb || isCrumbRoot || !hasBubbleDragData(e)) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? 'copy' : 'move';
                          setDragCrumbPath(crumb.path);
                        }}
                        onDragLeave={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                            setDragCrumbPath((prev) => (prev === crumb.path ? null : prev));
                          }
                        }}
                        onDrop={(e) => {
                          setDragCrumbPath((prev) => (prev === crumb.path ? null : prev));
                          if (!onDropOnBreadcrumb || isCrumbRoot) return;
                          const sourcePaths = parseDraggedPaths(e);
                          if (!sourcePaths || isInvalidSelfDrop(sourcePaths, crumb.path)) return;
                          e.preventDefault();
                          const mode = e.ctrlKey || e.metaKey ? 'copy' : 'move';
                          onDropOnBreadcrumb(sourcePaths, crumb.path, mode);
                        }}
                        {...tooltipProps(crumb.label, undefined, detailParts.join(' · '), 'bottom')}
                      >
                        {idx === 0 && <HardDrive size={12} />}
                        <span>{crumb.label}</span>
                      </button>
                    </React.Fragment>
                  );
                })}
              </nav>

              <div className="address-bar-actions">
                <button
                  type="button"
                  className={`icon-btn address-inline-btn ${isCurrentPinned ? 'is-active' : ''}`}
                  onClick={onTogglePinCurrent}
                  disabled={isRootThisPc}
                  {...tooltipProps(
                    isCurrentPinned ? 'Unpin folder' : 'Pin folder',
                    undefined,
                    isRootThisPc
                      ? 'This PC is already pinned in System Locations'
                      : isCurrentPinned
                        ? 'Remove current folder from Quick Access'
                        : 'Pin current folder to Quick Access sidebar',
                    'bottom'
                  )}
                >
                  <Star size={12} fill={isCurrentPinned ? 'currentColor' : 'none'} />
                </button>

                <button
                  type="button"
                  className="icon-btn address-inline-btn"
                  onClick={onCopyCurrentPath}
                  disabled={isRootThisPc}
                  {...tooltipProps(
                    'Copy path',
                    kCopyPath,
                    isRootThisPc
                      ? 'Open a drive or folder to copy its filesystem path'
                      : currentPath,
                    'bottom'
                  )}
                >
                  <Copy size={12} />
                </button>

                <button
                  type="button"
                  className="icon-btn address-inline-btn"
                  onClick={onStartAddressEdit}
                  {...tooltipProps(
                    'Edit path',
                    kAddress,
                    'Type path, %APPDATA%, or ~ and press Enter',
                    'bottom'
                  )}
                >
                  <Pencil size={12} />
                </button>
              </div>
            </>
          )}
        </div>

        {/* Filter & Deep Search */}
        <div className="filter-group">
          <label className={`filter-pill ${filterQuery ? 'has-value' : ''}`}>
            <Search size={13} />
            <input
              ref={filterInputRef}
              type="text"
              value={filterQuery}
              placeholder={`Filter (${kFilter})`}
              onChange={(e) => onFilterChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  onFilterChange('');
                  e.currentTarget.blur();
                } else if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              aria-label="Filter items in current folder"
              {...tooltipProps(
                'Quick filter',
                kFilter,
                'Filter items in the current folder (supports * and ?)',
                'bottom'
              )}
            />
            {filterQuery && (
              <button
                type="button"
                className="filter-clear"
                onClick={() => onFilterChange('')}
                {...tooltipProps('Clear filter', 'Esc', 'Show all items in this folder', 'bottom')}
              >
                <X size={12} />
              </button>
            )}
          </label>

          <button
            type="button"
            className="icon-btn"
            onClick={onOpenDeepSearch}
            {...tooltipProps(
              'Deep search',
              kDeepSearch,
              'Search files and subfolders recursively beneath current directory',
              'bottom'
            )}
          >
            <FolderSearch size={14} />
          </button>
        </div>

        {/* View Switcher & Tool Controls */}
        <div className="titlebar-tools">
          <div className="view-switcher" role="group" aria-label="View mode">
            <button
              type="button"
              className={`view-switch-btn ${viewMode === 'orbit' ? 'is-active' : ''}`}
              onClick={() => onChangeViewMode('orbit')}
              aria-pressed={viewMode === 'orbit'}
              {...tooltipProps('Orbit view', kViewOrbit, 'Signature radial bubble orbit', 'bottom')}
            >
              <Orbit size={13} />
            </button>
            <button
              type="button"
              className={`view-switch-btn ${viewMode === 'details' ? 'is-active' : ''}`}
              onClick={() => onChangeViewMode('details')}
              aria-pressed={viewMode === 'details'}
              {...tooltipProps('Details view', kViewDetails, 'Sortable tabular list view', 'bottom')}
            >
              <List size={13} />
            </button>
            <button
              type="button"
              className={`view-switch-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              onClick={() => onChangeViewMode('grid')}
              aria-pressed={viewMode === 'grid'}
              {...tooltipProps('Grid view', kViewGrid, 'Tiles and thumbnail card grid', 'bottom')}
            >
              <LayoutGrid size={13} />
            </button>
          </div>

          {/* Sort Dropdown */}
          <div className="sort-menu-anchor" ref={sortMenuRef}>
            <button
              type="button"
              className={`toolbar-toggle sort-trigger ${sortOpen ? 'is-active' : ''}`}
              onClick={() => setSortOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={sortOpen}
              {...tooltipProps(
                `Sort: ${activeSortMeta.label} (${sortDirection === 'asc' ? 'Asc' : 'Desc'})`,
                undefined,
                'Change sort field and direction',
                'bottom'
              )}
            >
              <ArrowUpDown size={13} />
              <span>{activeSortMeta.shortLabel}</span>
            </button>

            {sortOpen && (
              <div className="sort-popover" role="menu" aria-label="Sort options">
                <div className="sort-popover-heading">Sort by</div>
                {SORT_OPTIONS.map((opt) => {
                  const isSelected = sortBy === opt.field;
                  return (
                    <button
                      key={opt.field}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`sort-popover-item ${isSelected ? 'is-active' : ''}`}
                      onClick={() => {
                        onChangeSort(opt.field, sortDirection);
                        setSortOpen(false);
                      }}
                      {...tooltipProps(opt.label, undefined, opt.detail, 'left')}
                    >
                      <span className="sort-popover-check">
                        {isSelected && <Check size={12} />}
                      </span>
                      <span>{opt.label}</span>
                    </button>
                  );
                })}

                <div className="sort-popover-sep" role="separator" />

                <div className="sort-popover-heading">Direction</div>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sortDirection === 'asc'}
                  className={`sort-popover-item ${sortDirection === 'asc' ? 'is-active' : ''}`}
                  onClick={() => {
                    onChangeSort(sortBy, 'asc');
                    setSortOpen(false);
                  }}
                  {...tooltipProps('Ascending', undefined, 'A–Z, oldest first, smallest first', 'left')}
                >
                  <ArrowUp size={12} className="sort-popover-check" />
                  <span>Ascending</span>
                </button>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sortDirection === 'desc'}
                  className={`sort-popover-item ${sortDirection === 'desc' ? 'is-active' : ''}`}
                  onClick={() => {
                    onChangeSort(sortBy, 'desc');
                    setSortOpen(false);
                  }}
                  {...tooltipProps('Descending', undefined, 'Z–A, newest first, largest first', 'left')}
                >
                  <ArrowDown size={12} className="sort-popover-check" />
                  <span>Descending</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className={`toolbar-toggle ${foldersOnly ? 'is-active' : ''}`}
            onClick={onToggleFoldersOnly}
            aria-pressed={foldersOnly}
            {...tooltipProps(
              foldersOnly ? 'Folders only' : 'Showing all items',
              kFoldersOnly,
              foldersOnly ? 'Click to show files alongside folders' : 'Click to hide files and show only folders',
              'bottom'
            )}
          >
            <FolderOpen size={13} />
            <span>{foldersOnly ? 'Folders' : 'All'}</span>
          </button>

          <button
            type="button"
            className={`icon-btn ${showHidden ? 'is-active' : ''}`}
            onClick={onToggleHidden}
            aria-pressed={showHidden}
            {...tooltipProps(
              showHidden ? 'Hidden items visible' : 'Hidden items hidden',
              kHidden,
              'Toggle dotfiles and system entries',
              'bottom'
            )}
          >
            {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
          </button>

          <button
            type="button"
            className={`icon-btn ${showQuickAccess ? 'is-active' : ''}`}
            onClick={onToggleQuickAccess}
            aria-pressed={showQuickAccess}
            {...tooltipProps(
              showQuickAccess ? 'Hide Quick Access' : 'Show Quick Access',
              kQuickAccess,
              'Toggle system locations, pinned, and recent folders sidebar',
              'bottom'
            )}
          >
            <PanelLeft size={14} />
          </button>

          <button
            type="button"
            className={`icon-btn ${showPreviewPane ? 'is-active' : ''}`}
            onClick={onTogglePreviewPane}
            aria-pressed={showPreviewPane}
            {...tooltipProps(
              showPreviewPane ? 'Hide Preview Pane' : 'Show Preview Pane',
              kPreview,
              'Toggle file preview and metadata inspector drawer',
              'bottom'
            )}
          >
            <PanelRight size={14} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onOpenSettings}
            {...tooltipProps('Settings', kSettings, 'Configure IDEs, appearance, and keybinds', 'bottom')}
          >
            <Settings size={14} />
          </button>
        </div>
      </div>
    </header>
  );
};
