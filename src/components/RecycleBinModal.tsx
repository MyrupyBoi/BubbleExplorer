import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, File, Folder, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import type { RecycledItem } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { isWindowsApp } from '../utils/platform';
import { formatBytes, formatDateShort, pluralize } from '../utils/sortAndFilter';
import { DialogShell } from './FileDialogs';
import { tooltipProps } from './Tooltip';

const MAX_ROWS = 1000;

export interface RecycleBinModalProps {
  /** Something was restored or removed. */
  onChanged: (message: string) => void;
  onOpenInWindows: () => void;
  onClose: () => void;
}

function splitPath(fullPath: string): { name: string; folder: string } {
  const at = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/'));
  return { name: fullPath.slice(at + 1), folder: fullPath.slice(0, at) || fullPath.slice(0, at + 1) };
}

export const RecycleBinModal: React.FC<RecycleBinModalProps> = ({
  onChanged,
  onOpenInWindows,
  onClose,
}) => {
  const [items, setItems] = useState<RecycledItem[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<'delete' | 'empty' | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const load = useCallback(async () => {
    const listing = await bubbleApi.listRecycleBin();
    setItems(listing.items);
    if (!listing.ok) setError(listing.error ?? 'Could not read the Recycle Bin.');
    const present = new Set(listing.items.map((item) => item.trashedPath));
    setSelected((current) => new Set([...current].filter((path) => present.has(path))));
  }, []);

  useEffect(() => void load(), [load]);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return (items ?? []).filter((item) => item.originalPath.toLowerCase().includes(text));
  }, [items, query]);
  const chosen = (items ?? []).filter((item) => selected.has(item.trashedPath));
  const areAllSelected = shown.length > 0 && shown.every((item) => selected.has(item.trashedPath));

  const toggle = (paths: string[], isOn: boolean): void => {
    setPending(null);
    setSelected((current) => {
      const next = new Set(current);
      for (const path of paths) {
        if (isOn) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const run = async (
    action: () => Promise<{ ok: boolean; error?: string }>,
    message: string
  ): Promise<void> => {
    setPending(null);
    setError('');
    setIsBusy(true);
    const result = await action().catch((err: unknown) => ({ ok: false, error: String(err) }));
    setIsBusy(false);
    if (result.ok) onChanged(message);
    else setError(result.error ?? 'This did not work.');
    await load();
  };

  const restore = (): Promise<void> =>
    run(
      () => bubbleApi.undoOperation({ kind: 'trash', items: chosen }),
      `Restored ${pluralize(chosen.length, 'item')}`
    );

  const confirm = (): Promise<void> =>
    pending === 'empty'
      ? run(() => bubbleApi.emptyRecycleBin(), 'Emptied the Recycle Bin')
      : run(
          () => bubbleApi.deleteItemsPermanent(chosen.map((item) => item.trashedPath)),
          `Permanently deleted ${pluralize(chosen.length, 'item')}`
        );

  return (
    <DialogShell titleId="recycle-bin-title" className="archive-dialog recycle-dialog" onClose={onClose}>
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon" aria-hidden="true">
            <Trash2 size={18} />
          </span>
          <div>
            <h2 id="recycle-bin-title">Recycle Bin</h2>
            <p className="modal-subtitle">{items ? pluralize(items.length, 'item') : 'Reading…'}</p>
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} {...tooltipProps('Close', 'Esc')}>
          <X size={16} />
        </button>
      </div>

      <div className="recycle-tools">
        <input
          type="checkbox"
          checked={areAllSelected}
          disabled={shown.length === 0}
          onChange={() => toggle(shown.map((item) => item.trashedPath), !areAllSelected)}
          aria-label="Select all"
        />
        <input
          type="text"
          className="dialog-input"
          placeholder="Filter by name or folder"
          aria-label="Filter the Recycle Bin"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {error && (
        <div className="dialog-error-banner" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      <div className="archive-list">
        {!items && (
          <div className="archive-empty">
            <Loader2 size={18} className="spin" /> Reading the Recycle Bin…
          </div>
        )}
        {items && !error && shown.length === 0 && (
          <div className="archive-empty">
            {items.length === 0 ? 'The Recycle Bin is empty' : 'Nothing matches this filter'}
          </div>
        )}
        {shown.slice(0, MAX_ROWS).map((item) => {
          const { name, folder } = splitPath(item.originalPath);
          return (
            <label key={item.trashedPath} className="archive-row recycle-row">
              <input
                type="checkbox"
                checked={selected.has(item.trashedPath)}
                onChange={(e) => toggle([item.trashedPath], e.target.checked)}
                aria-label={`Select ${name}`}
              />
              {item.isDirectory ? <Folder size={15} /> : <File size={15} />}
              <span className="recycle-name">
                <span>{name}</span>
                <span className="archive-row-size">{folder}</span>
              </span>
              <span className="archive-row-size">{formatDateShort(item.deletedMs)}</span>
              <span className="archive-row-size">{formatBytes(item.sizeBytes)}</span>
            </label>
          );
        })}
        {shown.length > MAX_ROWS && (
          <div className="archive-empty">{shown.length - MAX_ROWS} more. Use the filter to find them.</div>
        )}
      </div>

      {pending ? (
        <div className="modal-footer dialog-footer">
          <span className="recycle-question" role="alert">
            {pending === 'empty'
              ? 'Permanently delete everything in the Recycle Bin?'
              : `Permanently delete ${pluralize(chosen.length, 'item')}?`}
          </span>
          <button type="button" className="ghost-btn" autoFocus onClick={() => setPending(null)}>
            Cancel
          </button>
          <button type="button" className="primary-btn dialog-danger-btn" onClick={() => void confirm()}>
            Delete Permanently
          </button>
        </div>
      ) : (
        <div className="modal-footer dialog-footer">
          {isWindowsApp && (
            <>
              <button type="button" className="ghost-btn" onClick={onOpenInWindows}>
                Open in File Explorer
              </button>
              <button
                type="button"
                className="ghost-btn"
                disabled={isBusy || !items?.length}
                onClick={() => setPending('empty')}
              >
                Empty Recycle Bin…
              </button>
            </>
          )}
          <button
            type="button"
            className="ghost-btn"
            disabled={isBusy || chosen.length === 0}
            onClick={() => setPending('delete')}
          >
            Delete…
          </button>
          <button
            type="button"
            className="primary-btn"
            disabled={isBusy || chosen.length === 0}
            onClick={() => void restore()}
          >
            <RotateCcw size={14} /> Restore{chosen.length > 0 ? ` ${chosen.length}` : ''}
          </button>
        </div>
      )}
    </DialogShell>
  );
};
