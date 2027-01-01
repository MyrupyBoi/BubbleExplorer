import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderSearch,
  HardDrive,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { THIS_PC_PATH, type FsItem, type SearchKind } from '../../shared/types';
import { DATE_FILTERS, SIZE_FILTERS, type useDeepSearch } from '../hooks/useDeepSearch';
import { useVirtualItems } from '../hooks/useVirtualItems';

export interface SearchResultsOverlayProps {
  search: ReturnType<typeof useDeepSearch>;
  rootPath: string;
  rootDisplayName: string;
  onOpenItem: (item: FsItem) => void;
  onOpenFileLocation: (item: FsItem) => void;
  onContextMenuItem?: (item: FsItem, e: React.MouseEvent) => void;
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
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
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

function formatDate(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(ms));
  } catch {
    return '';
  }
}

function renderItemIcon(item: FsItem, size = 16) {
  if (item.kind === 'drive') return <HardDrive size={size} strokeWidth={1.8} />;
  if (item.kind === 'folder') return <Folder size={size} strokeWidth={1.8} />;
  const ext = (item.extension ?? '').toLowerCase();
  if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return <FileJson size={size} strokeWidth={1.8} />;
  }
  if (CODE_EXTS.has(ext)) return <FileCode2 size={size} strokeWidth={1.8} />;
  if (IMAGE_EXTS.has(ext)) return <FileImage size={size} strokeWidth={1.8} />;
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={size} strokeWidth={1.8} />;
  if (TEXT_EXTS.has(ext)) return <FileText size={size} strokeWidth={1.8} />;
  return <File size={size} strokeWidth={1.8} />;
}

function getParentDirectory(fullPath: string): string {
  const slashIdx = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  if (slashIdx < 0) return fullPath;
  if (slashIdx === 0) return '/';
  if (slashIdx === 2 && /^[a-zA-Z]:/.test(fullPath)) return fullPath.slice(0, 3);
  return fullPath.slice(0, slashIdx);
}

function getRelativeParentPath(itemPath: string, rootPath: string): string {
  const parent = getParentDirectory(itemPath);
  if (!rootPath || rootPath === THIS_PC_PATH) {
    return parent;
  }

  const normalizedRoot = rootPath.replace(/[\\/]+$/, '');
  const normalizedParent = parent.replace(/[\\/]+$/, '');
  const caseInsensitive = /^[a-zA-Z]:/.test(normalizedRoot);

  const cmpRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  const cmpParent = caseInsensitive ? normalizedParent.toLowerCase() : normalizedParent;

  if (cmpParent === cmpRoot) {
    return '.';
  }
  if (cmpParent.startsWith(`${cmpRoot}/`) || cmpParent.startsWith(`${cmpRoot}\\`)) {
    return normalizedParent.slice(normalizedRoot.length + 1);
  }
  return parent;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedName(name: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return name;

  const tokens = trimmed
    .split(/[*?]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  if (tokens.length === 0) return name;

  const pattern = new RegExp(`(${tokens.map(escapeRegex).join('|')})`, 'gi');
  const pieces = name.split(pattern);
  const lowerTokens = new Set(tokens.map((t) => t.toLowerCase()));

  return pieces.map((piece, idx) =>
    lowerTokens.has(piece.toLowerCase()) ? (
      <mark key={`${piece}-${idx}`} className="search-highlight">
        {piece}
      </mark>
    ) : (
      <React.Fragment key={`${piece}-${idx}`}>{piece}</React.Fragment>
    )
  );
}

const KIND_FILTERS: Record<SearchKind, string> = {
  folder: 'Folders',
  document: 'Documents',
  image: 'Pictures',
  video: 'Videos',
  audio: 'Music',
  archive: 'Archives',
  code: 'Code',
};

function labelsOf<Key extends string>(filters: Record<Key, { label: string }>): Record<Key, string> {
  const entries = Object.entries<{ label: string }>(filters);
  return Object.fromEntries(entries.map(([key, { label }]) => [key, label])) as Record<Key, string>;
}

interface FilterSelectProps<Key extends string> {
  label: string;
  value: Key | '';
  options: Record<Key, string>;
  onChange: (value: Key | '') => void;
}

function FilterSelect<Key extends string>({ label, value, options, onChange }: FilterSelectProps<Key>) {
  return (
    <label className={`search-filter ${value ? 'is-active' : ''}`}>
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as Key | '')}>
        <option value="">Any</option>
        {Object.entries<string>(options).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export const SearchResultsOverlay: React.FC<SearchResultsOverlayProps> = ({
  search,
  rootPath,
  rootDisplayName,
  onOpenItem,
  onOpenFileLocation,
  onContextMenuItem,
}) => {
  const { query, results, loading, truncated, error, filters } = search;
  const { setQuery: onQueryChange, run: onRunSearch, close: onClose } = search;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pointerDownOnBackdrop = useRef(false);
  const lastSubmittedRef = useRef(query);
  const debounceRef = useRef<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (query === lastSubmittedRef.current) return;
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
    }
    if (!query.trim()) {
      return;
    }
    debounceRef.current = window.setTimeout(() => {
      lastSubmittedRef.current = query;
      setActiveIndex(-1);
      void onRunSearch(query);
    }, 260);
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, [onRunSearch, query]);

  const { scrollRef, listRef, range } = useVirtualItems<HTMLDivElement, HTMLDivElement>({
    count: results.length,
    focusIndex: activeIndex,
    focusKey: results[activeIndex]?.path ?? '',
  });

  const triggerImmediateSearch = (targetQuery: string) => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    lastSubmittedRef.current = targetQuery;
    setActiveIndex(-1);
    void onRunSearch(targetQuery);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (event.key === 'ArrowDown') {
      if (results.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((prev) => (prev < results.length - 1 ? prev + 1 : 0));
      return;
    }

    if (event.key === 'ArrowUp') {
      if (results.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((prev) => (prev > 0 ? prev - 1 : results.length - 1));
      return;
    }

    if (event.key === 'Enter') {
      const target = event.target as HTMLElement | null;
      // Let focused action buttons handle their own Enter click
      if (target && target.tagName === 'BUTTON') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex >= 0 && activeIndex < results.length) {
        onOpenItem(results[activeIndex]);
      } else {
        triggerImmediateSearch(query);
      }
    }
  };

  const matchLabel = useMemo(() => {
    if (!loading && !query.trim() && results.length === 0) return '';
    const matches = `${results.length.toLocaleString()} ${results.length === 1 ? 'match' : 'matches'}`;
    if (!loading) return matches;
    return search.scanned > 0
      ? `Searching… ${matches} in ${search.scanned.toLocaleString()} items`
      : 'Searching…';
  }, [loading, query, results.length, search.scanned]);

  return (
    <div
      className="modal-backdrop search-backdrop"
      onMouseDown={(event) => {
        pointerDownOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pointerDownOnBackdrop.current) {
          onClose();
        }
        pointerDownOnBackdrop.current = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search subfolders"
        className="search-overlay"
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="search-overlay-header">
          <div className="search-scope-group">
            <span className="search-title">Deep Search</span>
            <span className="search-scope-pill" data-tooltip={rootPath}>
              <Folder size={12} aria-hidden="true" />
              <span>{rootDisplayName}</span>
            </span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close search overlay"
            data-tooltip="Close Search"
            data-tooltip-shortcut="Esc"
          >
            <X size={15} />
          </button>
        </div>

        <form
          className="search-input-bar"
          onSubmit={(event) => {
            event.preventDefault();
            triggerImmediateSearch(query);
          }}
        >
          <Search size={16} className="search-input-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="search-input"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search files & folders (supports *.ts, report_??)..."
            aria-label="Search query"
            autoComplete="off"
            spellCheck={false}
            data-tooltip="Deep search query"
            data-tooltip-detail="Matches filenames recursively; supports * and ? wildcards"
            data-tooltip-placement="top"
          />
          {query && (
            <button
              type="button"
              className="icon-btn subtle"
              onClick={() => {
                if (debounceRef.current !== null) {
                  window.clearTimeout(debounceRef.current);
                  debounceRef.current = null;
                }
                onQueryChange('');
                lastSubmittedRef.current = '';
                setActiveIndex(-1);
                inputRef.current?.focus();
              }}
              aria-label="Clear search query"
              data-tooltip="Clear query"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="submit"
            className="primary-btn search-submit-btn"
            disabled={loading}
            data-tooltip="Search subfolders now"
            data-tooltip-shortcut="Enter"
          >
            {loading ? <Loader2 size={14} className="spin" /> : <Search size={14} />}
            <span>Search</span>
          </button>
        </form>

        <div className="search-filters">
          <FilterSelect
            label="Type"
            value={filters.kind}
            options={KIND_FILTERS}
            onChange={(kind) => search.changeFilters({ ...filters, kind })}
          />
          <FilterSelect
            label="Modified"
            value={filters.date}
            options={labelsOf(DATE_FILTERS)}
            onChange={(date) => search.changeFilters({ ...filters, date })}
          />
          <FilterSelect
            label="Size"
            value={filters.size}
            options={labelsOf(SIZE_FILTERS)}
            onChange={(size) => search.changeFilters({ ...filters, size })}
          />
          {loading && (
            <button type="button" className="ghost-btn search-stop-btn" onClick={search.cancel}>
              Stop
            </button>
          )}
        </div>

        <div className="search-status-bar">
          <div className="search-match-meta">
            {matchLabel && <span>{matchLabel}</span>}
            {truncated && (
              <span
                className="preview-chip is-warning"
                data-tooltip="Result limit reached. Narrow your search term for more specific matches."
              >
                capped
              </span>
            )}
          </div>
          <div className="search-key-hints" aria-hidden="true">
            <span>↑ ↓ Navigate</span>
            <span>Enter Open</span>
            <span>Esc Close</span>
          </div>
        </div>

        {error && (
          <div className="dialog-error-banner search-error" role="alert">
            <AlertCircle size={14} />
            <span>{error}</span>
          </div>
        )}

        <div className="search-results-list" ref={scrollRef} role="listbox" aria-label="Search results">
          {loading && results.length === 0 && (
            <div className="search-empty-state">
              <Loader2 size={20} className="spin" />
              <span>Searching inside {rootDisplayName}…</span>
            </div>
          )}

          {!loading && !error && results.length === 0 && (
            <div className="search-empty-state">
              <FolderSearch size={26} strokeWidth={1.5} />
              {query.trim() ? (
                <span>No matches found in {rootDisplayName}</span>
              ) : (
                <span>Try a filename or wildcard pattern like *.ts or report_??</span>
              )}
            </div>
          )}

          <div
            ref={listRef}
            className="search-results-rows"
            style={{ paddingTop: range.before, paddingBottom: range.after }}
          >
            {results.slice(range.start, range.end).map((item, offset) => {
              const idx = range.start + offset;
              const isActive = idx === activeIndex;
              const relParent = getRelativeParentPath(item.path, rootPath);
              const sizeLabel = item.kind === 'file' ? formatBytes(item.sizeBytes) : item.kind === 'folder' ? 'Folder' : 'Drive';
              const dateLabel = formatDate(item.modifiedMs);

              return (
                <div
                  key={item.path}
                  data-virtual-item
                  role="option"
                  aria-selected={isActive}
                  className={`search-result-row ${isActive ? 'is-active' : ''}`}
                  onPointerEnter={() => setActiveIndex(idx)}
                  onClick={() => onOpenItem(item)}
                  onContextMenu={(event) => {
                    if (onContextMenuItem) {
                      event.preventDefault();
                      onContextMenuItem(item, event);
                    }
                  }}
                >
                  <span className="search-result-icon" aria-hidden="true">
                    {renderItemIcon(item, 16)}
                  </span>
                  <div className="search-result-main">
                    <div className="search-result-name">{renderHighlightedName(item.name, query)}</div>
                    <div className="search-result-path" data-tooltip={item.path}>
                      {relParent}
                    </div>
                  </div>
                  <div className="search-result-meta">
                    <span>{sizeLabel}</span>
                    {dateLabel && <span className="search-result-date">{dateLabel}</span>}
                  </div>
                  <button
                    type="button"
                    className="ghost-btn search-locate-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenFileLocation(item);
                    }}
                    data-tooltip="Open location"
                    data-tooltip-detail="Navigate to parent folder and focus this item"
                  >
                    <FolderSearch size={13} />
                    <span>Open location</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
