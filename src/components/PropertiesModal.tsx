import React, { useEffect, useId, useRef, useState } from 'react';
import {
  AppWindow,
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  HardDrive,
  Hash,
  Loader2,
  X,
} from 'lucide-react';
import type { FsItem, ItemProperties } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';

export interface PropertiesModalProps {
  item: FsItem | null;
  properties: ItemProperties | null;
  loading: boolean;
  error?: string;
  checksum: string | null;
  checksumLoading: boolean;
  onComputeChecksum: () => void;
  onToggleReadOnly: (next: boolean) => void;
  onCopyPath: (path: string) => void;
  onRevealInExplorer: (path: string) => void;
  /** Opens the Windows dialog, with Security, Sharing and Previous Versions. Windows only. */
  onOpenWindowsProperties?: (path: string) => void;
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

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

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

function formatExactBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`;
}

function formatTimestamp(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(new Date(ms));
  } catch {
    return '—';
  }
}

function renderItemIcon(item: FsItem, size: number) {
  if (item.kind === 'drive') return <HardDrive size={size} strokeWidth={1.7} />;
  if (item.kind === 'folder') return <Folder size={size} strokeWidth={1.7} />;
  const ext = (item.extension ?? '').toLowerCase();
  if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return <FileJson size={size} strokeWidth={1.7} />;
  }
  if (CODE_EXTS.has(ext)) return <FileCode2 size={size} strokeWidth={1.7} />;
  if (IMAGE_EXTS.has(ext)) return <FileImage size={size} strokeWidth={1.7} />;
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={size} strokeWidth={1.7} />;
  if (TEXT_EXTS.has(ext)) return <FileText size={size} strokeWidth={1.7} />;
  return <File size={size} strokeWidth={1.7} />;
}

function getTypeLabel(item: FsItem, properties: ItemProperties | null): string {
  const driveMeta = properties?.driveMeta ?? item.driveMeta;
  if (item.kind === 'drive') {
    const parts = [driveMeta?.driveType || 'Drive'];
    if (driveMeta?.format) parts.push(`(${driveMeta.format})`);
    return parts.join(' ');
  }
  if (item.kind === 'folder') return 'File folder';
  const ext = properties?.extension ?? item.extension;
  if (!ext) return 'File';
  return `${ext.toUpperCase()} File (.${ext})`;
}

export const PropertiesModal: React.FC<PropertiesModalProps> = ({
  item,
  properties,
  loading,
  error,
  checksum,
  checksumLoading,
  onComputeChecksum,
  onToggleReadOnly,
  onCopyPath,
  onRevealInExplorer,
  onOpenWindowsProperties,
  onClose,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const pointerDownOnBackdrop = useRef(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    setCopiedPath(false);
    setCopiedHash(false);
  }, [item?.path, checksum]);

  useEffect(() => {
    if (!item || !checksum || checksumLoading) return;
    if (document.activeElement === document.body) {
      closeBtnRef.current?.focus({ preventScroll: true });
    }
  }, [item, checksum, checksumLoading]);

  useEffect(() => {
    if (!item) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();
    return () => {
      if (
        previousFocus &&
        document.body.contains(previousFocus) &&
        (document.activeElement === document.body ||
          dialogRef.current?.contains(document.activeElement))
      ) {
        previousFocus.focus();
      }
    };
  }, [item?.path]);

  if (!item) return null;

  const driveMeta = properties?.driveMeta ?? item.driveMeta;
  const displayPath = properties?.path ?? item.path;
  const sizeBytes = properties?.sizeBytes ?? item.sizeBytes;
  const isReadOnly = properties?.isReadOnly ?? Boolean(item.isReadOnly);
  const isHidden = properties?.isHidden ?? Boolean(item.isHidden);
  const isSymlink = properties?.isSymlink ?? Boolean(item.isSymlink);
  const createdMs = properties?.createdMs ?? item.createdMs;
  const modifiedMs = properties?.modifiedMs ?? item.modifiedMs;
  const accessedMs = properties?.accessedMs;

  const hasDriveCapacity =
    driveMeta?.totalBytes !== undefined &&
    driveMeta.totalBytes > 0 &&
    driveMeta.freeBytes !== undefined &&
    driveMeta.freeBytes >= 0;
  const driveUsed = hasDriveCapacity ? Math.max(0, driveMeta.totalBytes! - driveMeta.freeBytes!) : 0;
  const driveUsedPct = hasDriveCapacity
    ? Math.min(100, Math.round((driveUsed / driveMeta.totalBytes!) * 100))
    : 0;
  const meterTone = driveUsedPct >= 95 ? 'is-critical' : driveUsedPct >= 85 ? 'is-warning' : '';

  const handleCopyPath = () => {
    onCopyPath(displayPath);
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1600);
  };

  const handleCopyHash = async () => {
    if (!checksum) return;
    try {
      await bubbleApi.writeClipboardText(checksum);
    } catch {
      // Ignore dev bridge error and try browser clipboard
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(checksum).catch(() => {});
    }
    setCopiedHash(true);
    window.setTimeout(() => setCopiedHash(false), 1600);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (event.key !== 'Tab') return;
    const container = dialogRef.current;
    if (!container) return;
    const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => el.offsetParent !== null
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (event.shiftKey) {
      if (!active || active === first || !container.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !container.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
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
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="explorer-dialog properties-modal"
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div className="dialog-title-row">
            <span className="props-header-icon" aria-hidden="true">
              {renderItemIcon(item, 24)}
            </span>
            <div className="props-header-copy">
              <h2 id={titleId}>{properties?.name ?? item.name}</h2>
              <p className="modal-subtitle">{getTypeLabel(item, properties)}</p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close properties"
            data-tooltip="Close"
            data-tooltip-shortcut="Esc"
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body props-body">
          {loading && !properties && (
            <div className="props-loading-row">
              <Loader2 size={16} className="spin" />
              <span>Calculating properties…</span>
            </div>
          )}

          {error && (
            <div className="dialog-error-banner" role="alert">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}

          <div className="props-section">
            <span className="props-label">Location</span>
            <div className="props-path-row">
              <code className="props-path-code" data-tooltip={displayPath}>
                {displayPath}
              </code>
              <button
                type="button"
                className="ghost-btn props-inline-btn"
                onClick={handleCopyPath}
                data-tooltip={copiedPath ? 'Path copied' : 'Copy full path'}
                data-tooltip-shortcut="Ctrl + Shift + C"
              >
                {copiedPath ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedPath ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="props-divider" />

          <div className="props-grid">
            <div className="props-label">Size</div>
            <div className="props-value">
              {item.kind === 'drive' && hasDriveCapacity ? (
                <span>
                  {formatBytes(driveUsed)} used / {formatBytes(driveMeta!.totalBytes)} total
                </span>
              ) : sizeBytes !== undefined ? (
                <span>
                  {formatBytes(sizeBytes)}{' '}
                  <span className="props-value-muted">({formatExactBytes(sizeBytes)})</span>
                </span>
              ) : (
                <span>—</span>
              )}
              {item.kind === 'folder' &&
                properties?.fileCount !== undefined &&
                properties?.folderCount !== undefined && (
                  <div className="props-contains-line">
                    Contains {properties.fileCount.toLocaleString()}{' '}
                    {properties.fileCount === 1 ? 'file' : 'files'},{' '}
                    {properties.folderCount.toLocaleString()}{' '}
                    {properties.folderCount === 1 ? 'folder' : 'folders'}
                  </div>
                )}
            </div>

            {hasDriveCapacity && (
              <>
                <div className="props-label">Capacity</div>
                <div className="props-value">
                  <div
                    className="preview-drive-meter"
                    role="progressbar"
                    aria-valuenow={driveUsedPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className={`preview-drive-meter-fill ${meterTone}`}
                      style={{ width: `${driveUsedPct}%` }}
                    />
                  </div>
                  <div className="preview-drive-stats">
                    <span>Used: {formatBytes(driveUsed)} ({driveUsedPct}%)</span>
                    <span>Free: {formatBytes(driveMeta!.freeBytes)}</span>
                  </div>
                </div>
              </>
            )}

            <div className="props-label">Created</div>
            <div className="props-value">{formatTimestamp(createdMs)}</div>

            <div className="props-label">Modified</div>
            <div className="props-value">{formatTimestamp(modifiedMs)}</div>

            <div className="props-label">Accessed</div>
            <div className="props-value">{formatTimestamp(accessedMs)}</div>
          </div>

          <div className="props-divider" />

          <div className="props-grid">
            <div className="props-label">Attributes</div>
            <div className="props-attributes">
              <label className="props-checkbox-label">
                <input
                  type="checkbox"
                  checked={isReadOnly}
                  disabled={loading || !properties || item.kind === 'drive'}
                  onChange={(event) => onToggleReadOnly(event.target.checked)}
                  data-tooltip={
                    item.kind === 'drive'
                      ? 'Drive-level read-only toggle is not available'
                      : 'Toggle read-only permission'
                  }
                />
                <span>Read-only</span>
              </label>
              {isHidden && <span className="preview-chip">Hidden</span>}
              {isSymlink && <span className="preview-chip is-accent">Symlink</span>}
            </div>

            {item.kind === 'file' && (
              <>
                <div className="props-label">SHA-256</div>
                <div className="props-checksum-area">
                  {checksumLoading ? (
                    <span className="props-checksum-loading">
                      <Loader2 size={13} className="spin" />
                      <span>Computing SHA-256…</span>
                    </span>
                  ) : checksum ? (
                    <div className="props-checksum-result">
                      <code className="props-checksum-value" data-tooltip="SHA-256 integrity digest">
                        {checksum}
                      </code>
                      <button
                        type="button"
                        className="ghost-btn props-inline-btn props-checksum-copy"
                        onClick={handleCopyHash}
                        data-tooltip={copiedHash ? 'Hash copied' : 'Copy SHA-256 hash'}
                      >
                        {copiedHash ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedHash ? 'Copied' : 'Copy Hash'}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="ghost-btn props-inline-btn"
                      onClick={onComputeChecksum}
                      data-tooltip="Calculate streaming SHA-256 integrity digest"
                    >
                      <Hash size={13} />
                      <span>Compute SHA-256</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="modal-footer dialog-footer">
          <button
            type="button"
            className="ghost-btn"
            onClick={() => onRevealInExplorer(displayPath)}
            data-tooltip="Open this location in system file manager"
            data-tooltip-shortcut="Ctrl + E"
          >
            <ExternalLink size={14} />
            <span>Reveal in Explorer</span>
          </button>
          {onOpenWindowsProperties && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => onOpenWindowsProperties(displayPath)}
              data-tooltip="Security, Sharing, Previous Versions and Details"
            >
              <AppWindow size={14} />
              <span>Windows Properties</span>
            </button>
          )}
          <button
            type="button"
            className="primary-btn"
            onClick={onClose}
            data-tooltip="Close properties"
            data-tooltip-shortcut="Esc"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
