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
import { THIS_PC_PATH, type FsItem } from '../../shared/types';

export interface SearchResultsOverlayProps {
  rootPath: string;
  rootDisplayName: string;
  query: string;
  onQueryChange: (q: string) => void;
  onRunSearch: (q: string) => void;
  results: FsItem[];
  loading: boolean;
  truncated: boolean;
  error?: string;
  onOpenItem: (item: FsItem) => void;
  onOpenFileLocation: (item: FsItem) => void;
  onContextMenuItem?: (item: FsItem, e: React.MouseEvent) => void;
  onClose: () => void;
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

export const SearchResultsOverlay: React.FC<SearchResultsOverlayProps> = ({
  rootPath,
  rootDisplayName,
  query,
  onQueryChange,
  onRunSearch,
  results,
  loading,
  truncated,
  error,
  onOpenItem,
  onOpenFileLocation,
  onContextMenuItem,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map());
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
    setActiveIndex(-1);
  }, [results]);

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
      onRunSearch(query);
    }, 260);
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, [onRunSearch, query]);

  useEffect(() => {
    if (activeIndex < 0) return;
    rowRefs.current.get(activeIndex)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const triggerImmediateSearch = (targetQuery: string) => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    lastSubmittedRef.current = targetQuery;
    onRunSearch(targetQuery);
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
    if (loading) return 'Searching…';
    if (!query.trim() && results.length === 0) return '';
    return `${results.length} ${results.length === 1 ? 'match' : 'matches'}`;
  }, [loading, query, results.length]);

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

        <div className="search-results-list" role="listbox" aria-label="Search results">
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

          {results.map((item, idx) => {
            const isActive = idx === activeIndex;
            const relParent = getRelativeParentPath(item.path, rootPath);
            const sizeLabel = item.kind === 'file' ? formatBytes(item.sizeBytes) : item.kind === 'folder' ? 'Folder' : 'Drive';
            const dateLabel = formatDate(item.modifiedMs);

            return (
              <div
                key={item.path}
                ref={(node) => {
                  if (node) {
                    rowRefs.current.set(idx, node);
                  } else {
                    rowRefs.current.delete(idx);
                  }
                }}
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
  );
};
