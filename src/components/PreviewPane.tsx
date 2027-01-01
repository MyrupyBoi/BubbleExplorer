import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Info,
  Loader2,
  Terminal,
  X,
} from 'lucide-react';
import type { FilePreviewData, FsItem } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';

const MAX_ARCHIVE_ROWS = 200;

export interface PreviewPaneProps {
  item: FsItem | null;
  preview: FilePreviewData | null;
  loading: boolean;
  onClose: () => void;
  onOpenItem: (item: FsItem) => void;
  onOpenInIde: (item: FsItem) => void;
  onCopyPath: (path: string) => void;
  onShowProperties: (item: FsItem) => void;
  onOpenTerminal?: (item: FsItem) => void;
  onExtractZip?: (item: FsItem) => void;
  onCopyContent?: (text: string) => void;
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

function formatModified(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return '—';
  }
}

function renderItemIcon(item: FsItem, size: number) {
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

function getTypeChipLabel(item: FsItem): string {
  if (item.kind === 'drive') {
    return item.driveMeta?.format ? item.driveMeta.format.toUpperCase() : 'DRIVE';
  }
  if (item.kind === 'folder') return 'FOLDER';
  return item.extension ? item.extension.toUpperCase() : 'FILE';
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  item,
  preview,
  loading,
  onClose,
  onOpenItem,
  onOpenInIde,
  onCopyPath,
  onShowProperties,
  onOpenTerminal,
  onExtractZip,
  onCopyContent,
}) => {
  const [copiedContent, setCopiedContent] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [imgDimensions, setImgDimensions] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    setCopiedContent(false);
    setCopiedPath(false);
    setImgDimensions(null);
  }, [item?.path, preview?.dataUrl]);

  const textLineCount = useMemo(() => {
    if (preview?.kind !== 'text' || preview.text === undefined) return 0;
    return countLines(preview.text);
  }, [preview?.kind, preview?.text]);

  const handleCopyContent = async () => {
    if (preview?.kind !== 'text' || preview.text === undefined) return;
    if (onCopyContent) {
      onCopyContent(preview.text);
    } else {
      try {
        await bubbleApi.writeClipboardText(preview.text);
      } catch {
        // Fall through to browser clipboard
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(preview.text).catch(() => {});
      }
    }
    setCopiedContent(true);
    window.setTimeout(() => setCopiedContent(false), 1600);
  };

  const handleCopyPathClick = () => {
    if (!item) return;
    onCopyPath(item.path);
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1600);
  };

  const renderDriveSurface = (target: FsItem) => {
    const meta = target.driveMeta;
    const total = meta?.totalBytes;
    const free = meta?.freeBytes;
    const hasCapacity = total !== undefined && total > 0 && free !== undefined && free >= 0;
    const used = hasCapacity ? Math.max(0, total - free) : undefined;
    const usedPct = hasCapacity && used !== undefined ? Math.min(100, Math.round((used / total) * 100)) : 0;
    const meterTone = usedPct >= 95 ? 'is-critical' : usedPct >= 85 ? 'is-warning' : '';

    return (
      <div className="preview-drive-card">
        <div className="preview-drive-icon">
          <HardDrive size={36} strokeWidth={1.5} />
        </div>
        <div className="preview-drive-title">
          <strong>{meta?.label || target.name}</strong>
          <span>{meta?.driveType || 'Storage Drive'}</span>
        </div>

        <div className="preview-drive-badges">
          {meta?.letter && <span className="preview-chip">{meta.letter}</span>}
          {meta?.format && <span className="preview-chip">{meta.format}</span>}
        </div>

        {hasCapacity && used !== undefined ? (
          <div className="preview-drive-meter-wrap">
            <div className="preview-drive-meter" role="progressbar" aria-valuenow={usedPct} aria-valuemin={0} aria-valuemax={100}>
              <div className={`preview-drive-meter-fill ${meterTone}`} style={{ width: `${usedPct}%` }} />
            </div>
            <div className="preview-drive-stats">
              <span>{formatBytes(used)} used ({usedPct}%)</span>
              <span>{formatBytes(free)} free of {formatBytes(total)}</span>
            </div>
          </div>
        ) : (
          <p className="preview-muted-note">Capacity details unavailable for this drive.</p>
        )}
      </div>
    );
  };

  const renderBody = () => {
    if (!item) {
      return (
        <div className="preview-empty-state">
          <Eye size={28} strokeWidth={1.5} />
          <p>Select a file, folder, or drive to inspect</p>
          <span className="preview-hint">Press Alt + P anytime to toggle this pane</span>
        </div>
      );
    }

    if (loading) {
      return (
        <div className="preview-loading-state">
          <Loader2 size={22} className="spin" />
          <span>Loading preview…</span>
        </div>
      );
    }

    const effectiveKind =
      preview?.kind ??
      (item.kind === 'drive' ? 'drive' : item.kind === 'folder' ? 'folder' : undefined);

    if (effectiveKind === 'error') {
      return (
        <div className="preview-error-banner" role="alert">
          <AlertCircle size={18} />
          <div>
            <strong>Preview unavailable</strong>
            <p>{preview?.error || 'Could not read this item.'}</p>
          </div>
        </div>
      );
    }

    if (effectiveKind === 'text' && preview) {
      const content = preview.text ?? '';
      return (
        <div className="preview-text-surface">
          <div className="preview-surface-bar">
            <div className="preview-surface-badges">
              <span className="preview-chip">{textLineCount} {textLineCount === 1 ? 'line' : 'lines'}</span>
              {preview.truncated && (
                <span
                  className="preview-chip is-warning"
                  data-tooltip="Only the first 64 KB of UTF-8 text is shown"
                >
                  Truncated
                </span>
              )}
            </div>
            <button
              type="button"
              className="ghost-btn preview-mini-btn"
              onClick={handleCopyContent}
              data-tooltip={copiedContent ? 'Copied to clipboard' : 'Copy preview content'}
            >
              {copiedContent ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedContent ? 'Copied' : 'Copy Content'}</span>
            </button>
          </div>
          {preview.truncated && (
            <div className="preview-truncation-notice">
              UTF-8 preview truncated at 64 KB. Open the file to view everything.
            </div>
          )}
          {content.length > 0 ? (
            <pre className="preview-code">
              <code>{content}</code>
            </pre>
          ) : (
            <div className="preview-muted-box">(Empty text file)</div>
          )}
        </div>
      );
    }

    if (effectiveKind === 'image' && preview) {
      return (
        <div className="preview-image-surface">
          <div className="preview-image-frame">
            {preview.dataUrl ? (
              <img
                src={preview.dataUrl}
                alt={item.name}
                className="preview-image"
                onLoad={(event) => {
                  const img = event.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    setImgDimensions({ w: img.naturalWidth, h: img.naturalHeight });
                  }
                }}
              />
            ) : (
              <span className="preview-muted-note">No image data returned.</span>
            )}
          </div>
          <div className="preview-surface-badges preview-image-meta">
            {preview.mimeType && <span className="preview-chip">{preview.mimeType}</span>}
            {imgDimensions && (
              <span className="preview-chip">
                {imgDimensions.w} × {imgDimensions.h}
              </span>
            )}
          </div>
        </div>
      );
    }

    if (effectiveKind === 'archive' && preview) {
      const entries = preview.archiveEntries ?? [];
      return (
        <div className="preview-archive-surface">
          <div className="preview-surface-bar">
            <span className="preview-chip">
              {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
            </span>
            {onExtractZip && (
              <button
                type="button"
                className="primary-btn preview-mini-btn"
                onClick={() => onExtractZip(item)}
                data-tooltip="Extract archive contents into a folder"
              >
                <FileArchive size={13} />
                <span>Extract All…</span>
              </button>
            )}
          </div>
          {entries.length === 0 ? (
            <div className="preview-muted-box">No archive entries found.</div>
          ) : (
            <div className="preview-archive-table-wrap">
              <table className="preview-archive-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className="is-right">Size</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.slice(0, MAX_ARCHIVE_ROWS).map((entry) => (
                    <tr key={entry.path}>
                      <td className="preview-archive-path" data-tooltip={entry.path}>
                        <div className="preview-archive-path-inner">
                          {entry.isDirectory ? (
                            <Folder size={13} aria-hidden="true" />
                          ) : (
                            <File size={13} aria-hidden="true" />
                          )}
                          <span>{entry.path}</span>
                        </div>
                      </td>
                      <td className="is-right">
                        {entry.isDirectory ? '—' : formatBytes(entry.sizeBytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {entries.length > MAX_ARCHIVE_ROWS && (
                <div className="preview-muted-box">{entries.length - MAX_ARCHIVE_ROWS} more</div>
              )}
            </div>
          )}
        </div>
      );
    }

    if (effectiveKind === 'folder') {
      const count = preview?.childCount;
      const countLabel =
        count === undefined ? 'Folder' : `${count} ${count === 1 ? 'item' : 'items'}`;
      return (
        <div className="preview-folder-card">
          <div className="preview-folder-icon">
            <FolderOpen size={38} strokeWidth={1.4} />
          </div>
          <div className="preview-folder-summary">
            <strong>{item.name}</strong>
            <span>{countLabel}</span>
          </div>
          <div className="preview-folder-actions">
            <button
              type="button"
              className="primary-btn"
              onClick={() => onOpenItem(item)}
              data-tooltip="Open this folder"
              data-tooltip-shortcut="Enter"
            >
              <FolderOpen size={14} />
              <span>Open Folder</span>
            </button>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onOpenInIde(item)}
              data-tooltip="Launch selected IDE in this folder"
              data-tooltip-shortcut="Shift + Enter"
            >
              <Code2 size={14} />
              <span>Open in IDE</span>
            </button>
            {onOpenTerminal && (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => onOpenTerminal(item)}
                data-tooltip="Open terminal rooted at this folder"
                data-tooltip-shortcut="Ctrl + `"
              >
                <Terminal size={14} />
                <span>Open Terminal</span>
              </button>
            )}
          </div>
        </div>
      );
    }

    if (effectiveKind === 'drive') {
      return renderDriveSurface(item);
    }

    if (effectiveKind === 'binary') {
      return (
        <div className="preview-binary-card">
          <div className="preview-binary-icon">{renderItemIcon(item, 36)}</div>
          <strong>Binary file</strong>
          <div className="preview-surface-badges">
            <span className="preview-chip">{getTypeChipLabel(item)}</span>
            <span className="preview-chip">{formatBytes(item.sizeBytes)}</span>
          </div>
          <p className="preview-muted-note">
            This file cannot be previewed inline as text or an image.
          </p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => onOpenItem(item)}
            data-tooltip="Open with default application"
            data-tooltip-shortcut="Enter"
          >
            <ExternalLink size={14} />
            <span>Open File</span>
          </button>
        </div>
      );
    }

    return (
      <div className="preview-empty-state">
        {renderItemIcon(item, 28)}
        <p>No preview available yet.</p>
      </div>
    );
  };

  return (
    <aside className="preview-pane" aria-label="Preview inspector">
      <div className="preview-header">
        <div className="preview-header-main">
          <span className="preview-header-icon" aria-hidden="true">
            {item ? renderItemIcon(item, 18) : <Eye size={18} strokeWidth={1.8} />}
          </span>
          <div className="preview-header-text">
            <h3 className="preview-title" data-tooltip={item?.name}>
              {item ? item.name : 'Inspector'}
            </h3>
            {item && <span className="preview-type-chip">{getTypeChipLabel(item)}</span>}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close preview pane"
          data-tooltip="Close Preview Pane"
          data-tooltip-shortcut="Alt + P"
          data-tooltip-placement="left"
        >
          <X size={15} />
        </button>
      </div>

      <div className="preview-body">{renderBody()}</div>

      {item && (
        <>
          <div className="preview-meta-grid">
            <div className="preview-meta-row is-full">
              <span className="preview-meta-label">Path</span>
              <button
                type="button"
                className="preview-path-copy"
                onClick={handleCopyPathClick}
                data-tooltip={copiedPath ? 'Path copied!' : 'Click to copy full path'}
                data-tooltip-detail={item.path}
              >
                <span className="preview-path-text">{item.path}</span>
                {copiedPath ? <Check size={12} /> : <Copy size={12} />}
              </button>
            </div>

            <div className="preview-meta-row">
              <span className="preview-meta-label">Size</span>
              <span className="preview-meta-value">
                {item.kind === 'drive' && item.driveMeta?.totalBytes !== undefined
                  ? formatBytes(item.driveMeta.totalBytes)
                  : item.kind === 'folder'
                    ? preview?.childCount !== undefined
                      ? `${preview.childCount} ${preview.childCount === 1 ? 'item' : 'items'}`
                      : '—'
                    : formatBytes(item.sizeBytes)}
              </span>
            </div>

            <div className="preview-meta-row">
              <span className="preview-meta-label">Modified</span>
              <span className="preview-meta-value">{formatModified(item.modifiedMs)}</span>
            </div>

            {(item.isReadOnly || item.isHidden || item.isSymlink) && (
              <div className="preview-meta-row is-full">
                <span className="preview-meta-label">Flags</span>
                <div className="preview-flag-badges">
                  {item.isReadOnly && <span className="preview-chip is-warning">Read-only</span>}
                  {item.isHidden && <span className="preview-chip">Hidden</span>}
                  {item.isSymlink && <span className="preview-chip is-accent">Symlink</span>}
                </div>
              </div>
            )}
          </div>

          <div className="preview-actions">
            <button
              type="button"
              className="ghost-btn preview-action-btn"
              onClick={() => onOpenItem(item)}
              data-tooltip={item.kind === 'file' ? 'Open file' : 'Open folder'}
              data-tooltip-shortcut="Enter"
            >
              <ExternalLink size={13} />
              <span>Open</span>
            </button>
            <button
              type="button"
              className="ghost-btn preview-action-btn"
              onClick={() => onOpenInIde(item)}
              data-tooltip="Open in selected IDE"
              data-tooltip-shortcut="Shift + Enter"
            >
              <Code2 size={13} />
              <span>IDE</span>
            </button>
            <button
              type="button"
              className="ghost-btn preview-action-btn"
              onClick={handleCopyPathClick}
              data-tooltip="Copy full path"
              data-tooltip-shortcut="Ctrl + Shift + C"
            >
              {copiedPath ? <Check size={13} /> : <Copy size={13} />}
              <span>Copy Path</span>
            </button>
            <button
              type="button"
              className="ghost-btn preview-action-btn"
              onClick={() => onShowProperties(item)}
              data-tooltip="Inspect metadata & SHA-256"
              data-tooltip-shortcut="Alt + Enter"
            >
              <Info size={13} />
              <span>Properties</span>
            </button>
          </div>
        </>
      )}
    </aside>
  );
};
