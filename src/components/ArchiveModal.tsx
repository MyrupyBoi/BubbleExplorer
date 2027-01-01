import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, File, FileArchive, Folder, Loader2, X } from 'lucide-react';
import type { ArchiveEntry, FsItem } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { formatBytes } from '../utils/sortAndFilter';
import { DialogShell } from './FileDialogs';
import { tooltipProps } from './Tooltip';

/** More rows than this would make the window slow. */
const MAX_ROWS = 1000;

export interface ArchiveRow {
  name: string;
  /** The entry as the archive spells it, without a slash at the end. */
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
}

/** What is directly inside `folder`. Many archives don't list their folders, so they are derived. */
export function listArchiveFolder(entries: ArchiveEntry[], folder: string): ArchiveRow[] {
  const prefix = folder ? `${folder}/` : '';
  const rows = new Map<string, ArchiveRow>();
  for (const entry of entries) {
    const full = entry.path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!full.startsWith(prefix) || full.length === prefix.length) continue;
    const [name, ...rest] = full.slice(prefix.length).split('/');
    const isDirectory = rest.length > 0 || entry.isDirectory;
    const row = rows.get(name) ?? { name, path: prefix + name, isDirectory, sizeBytes: 0 };
    row.isDirectory ||= isDirectory;
    row.sizeBytes += entry.sizeBytes;
    rows.set(name, row);
  }
  return [...rows.values()].sort(
    (a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      a.name.localeCompare(b.name, undefined, { numeric: true })
  );
}

export interface ArchiveModalProps {
  item: FsItem;
  /** Without `only`, everything is extracted. */
  onExtract: (item: FsItem, only?: string[]) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

export const ArchiveModal: React.FC<ArchiveModalProps> = ({ item, onExtract, onError, onClose }) => {
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [error, setError] = useState('');
  const [folder, setFolder] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Single files can only be taken out of ZIP archives.
  const isZip = /\.zip$/i.test(item.name);

  useEffect(() => {
    let isCurrent = true;
    void bubbleApi.listArchive(item.path).then((listing) => {
      if (!isCurrent) return;
      setEntries(listing.entries);
      if (!listing.ok) setError(listing.error ?? 'Could not read this archive.');
    });
    return () => {
      isCurrent = false;
    };
  }, [item.path]);

  const rows = useMemo(() => listArchiveFolder(entries ?? [], folder), [entries, folder]);
  const crumbs = folder ? folder.split('/') : [];

  const openRow = async (row: ArchiveRow): Promise<void> => {
    if (row.isDirectory) {
      setFolder(row.path);
      return;
    }
    if (!isZip) {
      onError('Extract this archive to open the files inside it.');
      return;
    }
    const result = await bubbleApi.openArchiveEntry(item.path, row.path);
    if (!result.ok) onError(result.error ?? 'Could not open this file.');
  };

  const toggle = (path: string): void =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <DialogShell titleId="archive-title" className="archive-dialog" onClose={onClose}>
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon" aria-hidden="true">
            <FileArchive size={19} />
          </span>
          <div>
            <h2 id="archive-title">{item.name}</h2>
            {isZip && (
              <p className="modal-subtitle">
                Files open as read-only copies. Changes are not saved in the archive.
              </p>
            )}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} {...tooltipProps('Close', 'Esc')}>
          <X size={16} />
        </button>
      </div>

      <nav className="archive-crumbs" aria-label="Folder inside the archive">
        {['', ...crumbs].map((name, index) => (
          <React.Fragment key={index}>
            {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
            <button
              type="button"
              onClick={() => setFolder(crumbs.slice(0, index).join('/'))}
              disabled={index === crumbs.length}
            >
              {name || item.name}
            </button>
          </React.Fragment>
        ))}
      </nav>

      {error && (
        <div className="dialog-error-banner" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      <div className="archive-list">
        {!entries && (
          <div className="archive-empty">
            <Loader2 size={18} className="spin" /> Reading the archive…
          </div>
        )}
        {entries && !error && rows.length === 0 && <div className="archive-empty">Nothing in here</div>}
        {rows.slice(0, MAX_ROWS).map((row) => (
          <div key={row.path} className="archive-row">
            {isZip && (
              <input
                type="checkbox"
                checked={selected.has(row.path)}
                onChange={() => toggle(row.path)}
                aria-label={`Select ${row.name}`}
              />
            )}
            <button type="button" className="archive-row-name" onClick={() => void openRow(row)}>
              {row.isDirectory ? <Folder size={15} /> : <File size={15} />}
              <span>{row.name}</span>
            </button>
            <span className="archive-row-size">{isZip ? formatBytes(row.sizeBytes) : ''}</span>
          </div>
        ))}
        {rows.length > MAX_ROWS && (
          <div className="archive-empty">{rows.length - MAX_ROWS} more. Extract the archive to see all.</div>
        )}
      </div>

      <div className="modal-footer dialog-footer">
        {selected.size > 0 && (
          <button type="button" className="ghost-btn" onClick={() => onExtract(item, [...selected])}>
            Extract {selected.size} Selected
          </button>
        )}
        <button
          type="button"
          className="primary-btn"
          disabled={!entries || Boolean(error)}
          onClick={() => onExtract(item)}
        >
          Extract All
        </button>
      </div>
    </DialogShell>
  );
};
