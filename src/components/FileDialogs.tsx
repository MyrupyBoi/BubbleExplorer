import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  File,
  FilePlus2,
  Folder,
  FolderPlus,
  GitMerge,
  HardDrive,
  Pencil,
  ShieldAlert,
  SkipForward,
  Trash2,
  X,
} from 'lucide-react';
import type { ConflictResolutions, FileConflictItem, FsItem } from '../../shared/types';
import { formatBytes, formatDateShort } from '../utils/sortAndFilter';

const FORBIDDEN_WINDOWS_CHARS = /[<>:"/\\|?*]/;
const RESERVED_DOS_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0 && code <= 31) return true;
  }
  return false;
}

/**
 * Pure client-side filename validator mirroring Windows filename rules so users
 * get instant inline feedback before submitting create/rename dialogs.
 * Returns an error message string when invalid, or null when valid.
 */
export function validateEntryNameClient(raw: string): string | null {
  if (raw.length === 0 || raw.trim().length === 0) {
    return 'Name cannot be empty.';
  }

  if (hasControlChar(raw)) {
    return 'Name cannot contain control characters.';
  }

  if (FORBIDDEN_WINDOWS_CHARS.test(raw)) {
    return 'Name cannot contain < > : " / \\ | ? *';
  }

  const trimmed = raw.trim();
  if (trimmed === '.' || trimmed === '..') {
    return 'Name cannot be "." or "..".';
  }

  if (raw.endsWith(' ') || trimmed.endsWith('.')) {
    return 'Name cannot end with a dot or space.';
  }

  if (trimmed.length > 255) {
    return 'Name must be 255 characters or fewer.';
  }

  const baseName = trimmed.split('.')[0].trim();
  if (RESERVED_DOS_NAMES.test(baseName)) {
    return `"${baseName.toUpperCase()}" is a reserved Windows device name.`;
  }

  return null;
}

interface FileTemplate {
  id: string;
  label: string;
  ext: string;
  defaultStem: string;
  content: string;
  hint: string;
}

const FILE_TEMPLATES: FileTemplate[] = [
  { id: 'empty', label: 'Empty', ext: '', defaultStem: 'new-file', content: '', hint: 'Blank file with no extension' },
  { id: 'txt', label: '.txt', ext: '.txt', defaultStem: 'notes', content: '', hint: 'Plain text file' },
  { id: 'md', label: '.md', ext: '.md', defaultStem: 'document', content: '# New Document\n\n', hint: 'Markdown document' },
  { id: 'json', label: '.json', ext: '.json', defaultStem: 'data', content: '{\n  \n}\n', hint: 'JSON configuration file' },
  { id: 'ts', label: '.ts', ext: '.ts', defaultStem: 'index', content: 'export function main(): void {\n  \n}\n', hint: 'TypeScript module' },
  {
    id: 'ps1',
    label: '.ps1',
    ext: '.ps1',
    defaultStem: 'script',
    content: '# PowerShell script\nWrite-Host "Hello from BubbleExplorer"\n',
    hint: 'PowerShell script',
  },
  {
    id: 'bat',
    label: '.bat',
    ext: '.bat',
    defaultStem: 'script',
    content: '@echo off\r\necho Hello from BubbleExplorer\r\n',
    hint: 'Windows batch script',
  },
];

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getStemRangeForName(name: string, isFile: boolean): [number, number] {
  if (!isFile) return [0, name.length];
  const lastDot = name.lastIndexOf('.');
  if (lastDot <= 0) return [0, name.length];
  return [0, lastDot];
}

function renderKindIcon(kind: FsItem['kind'], size = 15) {
  if (kind === 'drive') return <HardDrive size={size} />;
  if (kind === 'folder') return <Folder size={size} />;
  return <File size={size} />;
}

interface DialogShellProps {
  titleId: string;
  className?: string;
  onClose: () => void;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}

export const DialogShell: React.FC<DialogShellProps> = ({
  titleId,
  className = '',
  onClose,
  initialFocusRef,
  children,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const pointerDownOnBackdrop = useRef(false);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (initialFocusRef?.current) {
      initialFocusRef.current.focus();
    } else {
      const firstFocusable = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      firstFocusable?.focus();
    }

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
  }, [initialFocusRef]);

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
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }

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
        className={`explorer-dialog ${className}`.trim()}
        onKeyDown={handleKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
};

export interface CreateEntryModalProps {
  mode: 'folder' | 'file';
  parentPath: string;
  onSubmit: (name: string, templateContent?: string) => void;
  onClose: () => void;
}

export const CreateEntryModal: React.FC<CreateEntryModalProps> = ({
  mode,
  parentPath,
  onSubmit,
  onClose,
}) => {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('empty');
  const [name, setName] = useState<string>(mode === 'folder' ? 'New Folder' : 'new-file');
  const [selectionPending, setSelectionPending] = useState(true);

  const selectedTemplate = useMemo(
    () => FILE_TEMPLATES.find((tpl) => tpl.id === selectedTemplateId) ?? FILE_TEMPLATES[0],
    [selectedTemplateId]
  );

  const validationError = useMemo(() => validateEntryNameClient(name), [name]);

  useLayoutEffect(() => {
    if (!selectionPending) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const [start, end] = getStemRangeForName(name, mode === 'file');
    input.setSelectionRange(start, end);
    setSelectionPending(false);
  }, [mode, name, selectionPending]);

  const handleSelectTemplate = (template: FileTemplate) => {
    setSelectedTemplateId(template.id);
    const defaultStems = new Set(FILE_TEMPLATES.map((t) => t.defaultStem));
    const currentDot = name.lastIndexOf('.');
    const currentStem = currentDot > 0 ? name.slice(0, currentDot) : name.trim();
    const nextStem = !currentStem || defaultStems.has(currentStem) ? template.defaultStem : currentStem;
    const nextName = `${nextStem}${template.ext}`;
    setName(nextName);
    setSelectionPending(true);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (validationError) return;
    onSubmit(name.trim(), mode === 'file' ? selectedTemplate.content : undefined);
  };

  return (
    <DialogShell
      titleId={titleId}
      className="dialog-compact"
      onClose={onClose}
      initialFocusRef={inputRef}
    >
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon" aria-hidden="true">
            {mode === 'folder' ? <FolderPlus size={18} /> : <FilePlus2 size={18} />}
          </span>
          <div>
            <h2 id={titleId}>{mode === 'folder' ? 'New Folder' : 'New File'}</h2>
            <p className="modal-subtitle dialog-path-subtitle" data-tooltip={parentPath}>
              In {parentPath}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close dialog"
          data-tooltip="Cancel"
          data-tooltip-shortcut="Esc"
        >
          <X size={15} />
        </button>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="modal-body dialog-body">
          {mode === 'file' && (
            <div className="dialog-template-group" role="group" aria-label="File templates">
              <span className="dialog-field-label">Template</span>
              <div className="dialog-template-pills">
                {FILE_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className={`dialog-template-pill ${selectedTemplateId === tpl.id ? 'is-active' : ''}`}
                    onClick={() => handleSelectTemplate(tpl)}
                    data-tooltip={tpl.hint}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="dialog-field">
            <span className="dialog-field-label">
              {mode === 'folder' ? 'Folder name' : 'File name'}
            </span>
            <input
              ref={inputRef}
              type="text"
              className={`dialog-input ${validationError ? 'is-invalid' : ''}`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={mode === 'folder' ? 'Enter folder name' : 'Enter file name'}
              aria-invalid={validationError ? 'true' : 'false'}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          {validationError && (
            <div className="dialog-error-banner" role="alert">
              <AlertTriangle size={14} />
              <span>{validationError}</span>
            </div>
          )}
        </div>

        <div className="modal-footer dialog-footer">
          <button
            type="button"
            className="ghost-btn"
            onClick={onClose}
            data-tooltip="Cancel"
            data-tooltip-shortcut="Esc"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary-btn"
            disabled={Boolean(validationError)}
            data-tooltip={mode === 'folder' ? 'Create folder' : 'Create file'}
            data-tooltip-shortcut="Enter"
          >
            {mode === 'folder' ? 'Create Folder' : 'Create File'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
};

export interface RenameModalProps {
  item: FsItem;
  onSubmit: (newName: string) => void;
  onClose: () => void;
}

/** NTFS allows 32 characters, FAT 11. An empty name is fine. */
function validateDriveLabel(label: string): string | null {
  if (label.trim().length > 32) return 'A drive name can have up to 32 characters.';
  return /[*?/\\|.,;:+=[\]<>"]/.test(label)
    ? 'A drive name can\'t contain * ? / \\ | . , ; : + = [ ] < > "'
    : null;
}

export const RenameModal: React.FC<RenameModalProps> = ({ item, onSubmit, onClose }) => {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isDrive = item.kind === 'drive';
  const currentName = isDrive ? (item.driveMeta?.label ?? '') : item.name;
  const [name, setName] = useState(currentName);
  const [hasEdited, setHasEdited] = useState(false);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const [start, end] = getStemRangeForName(currentName, item.kind === 'file');
    input.setSelectionRange(start, end);
  }, [item.kind, currentName]);

  const invalidReason = useMemo(
    () => (isDrive ? validateDriveLabel(name) : validateEntryNameClient(name)),
    [isDrive, name]
  );
  // Strict case-sensitive comparison allows case-only renames like foo.txt -> Foo.txt
  const isUnchanged = name.trim() === currentName;
  const visibleError = invalidReason ?? (hasEdited && isUnchanged ? 'Name is unchanged.' : null);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (invalidReason || isUnchanged) return;
    onSubmit(name.trim());
  };

  return (
    <DialogShell
      titleId={titleId}
      className="dialog-compact"
      onClose={onClose}
      initialFocusRef={inputRef}
    >
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon" aria-hidden="true">
            <Pencil size={17} />
          </span>
          <div>
            <h2 id={titleId}>Rename {isDrive ? 'Drive' : item.kind === 'folder' ? 'Folder' : 'Item'}</h2>
            <p className="modal-subtitle dialog-path-subtitle" data-tooltip={item.name}>
              Current: {item.name}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close rename dialog"
          data-tooltip="Cancel"
          data-tooltip-shortcut="Esc"
        >
          <X size={15} />
        </button>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="modal-body dialog-body">
          <label className="dialog-field">
            <span className="dialog-field-label">New name</span>
            <input
              ref={inputRef}
              type="text"
              className={`dialog-input ${visibleError ? 'is-invalid' : ''}`}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setHasEdited(true);
              }}
              aria-invalid={visibleError ? 'true' : 'false'}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          {visibleError && (
            <div className="dialog-error-banner" role="alert">
              <AlertTriangle size={14} />
              <span>{visibleError}</span>
            </div>
          )}
        </div>

        <div className="modal-footer dialog-footer">
          <button
            type="button"
            className="ghost-btn"
            onClick={onClose}
            data-tooltip="Cancel"
            data-tooltip-shortcut="Esc"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary-btn"
            disabled={Boolean(invalidReason) || isUnchanged}
            data-tooltip="Apply new name"
            data-tooltip-shortcut="Enter"
          >
            Rename
          </button>
        </div>
      </form>
    </DialogShell>
  );
};

export interface AdminPromptModalProps {
  /** What needs permission, such as "rename “notes.txt”". */
  action: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** Comes before the Windows prompt, so that it never appears out of nowhere. */
export const AdminPromptModal: React.FC<AdminPromptModalProps> = ({ action, onConfirm, onClose }) => {
  const titleId = useId();
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  return (
    <DialogShell
      titleId={titleId}
      className="dialog-compact dialog-admin"
      onClose={onClose}
      initialFocusRef={confirmRef}
    >
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon" aria-hidden="true">
            <ShieldAlert size={19} />
          </span>
          <div>
            <h2 id={titleId}>Administrator Permission Needed</h2>
            <p className="modal-subtitle">
              Windows protects this location. Continue to {action} as administrator? This can’t be undone with
              Ctrl+Z.
            </p>
          </div>
        </div>
      </div>
      <div className="modal-footer dialog-footer">
        <button type="button" className="ghost-btn" onClick={onClose}>
          Cancel
        </button>
        <button ref={confirmRef} type="button" className="primary-btn" onClick={onConfirm}>
          Continue
        </button>
      </div>
    </DialogShell>
  );
};

export interface ConfirmDeleteModalProps {
  items: FsItem[];
  /** The user asked for the Recycle Bin, but this drive has none. */
  isUnrecyclable?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

const MAX_DELETE_PREVIEW = 8;

export const ConfirmDeleteModal: React.FC<ConfirmDeleteModalProps> = ({
  items,
  isUnrecyclable = false,
  onConfirm,
  onClose,
}) => {
  const titleId = useId();
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const visibleItems = items.slice(0, MAX_DELETE_PREVIEW);
  const remaining = Math.max(0, items.length - MAX_DELETE_PREVIEW);
  const count = items.length;
  const totalBytes = useMemo(() => {
    let sum = 0;
    let hasFileSize = false;
    for (const item of items) {
      if (item.kind === 'file' && item.sizeBytes !== undefined) {
        sum += item.sizeBytes;
        hasFileSize = true;
      }
    }
    return hasFileSize ? sum : undefined;
  }, [items]);

  return (
    <DialogShell
      titleId={titleId}
      className="dialog-compact dialog-danger"
      onClose={onClose}
      initialFocusRef={cancelBtnRef}
    >
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon is-danger" aria-hidden="true">
            <ShieldAlert size={19} />
          </span>
          <div>
            <h2 id={titleId}>Delete Permanently?</h2>
            <p className="modal-subtitle">
              {isUnrecyclable
                ? `${count === 1 ? 'This item' : `These ${count} items`} can't go to the Recycle Bin, because the drive doesn't have one or the item is too large. Deleting can't be undone.`
                : `Permanently delete ${count} ${count === 1 ? 'item' : 'items'}? This skips the Recycle Bin and cannot be undone.`}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close delete confirmation"
          data-tooltip="Cancel"
          data-tooltip-shortcut="Esc"
        >
          <X size={15} />
        </button>
      </div>

      <div className="modal-body dialog-body">
        <div className="dialog-item-list" role="list" aria-label="Items to delete">
          {visibleItems.map((item) => (
            <div key={item.path} className="dialog-item-row" role="listitem">
              <span className="dialog-item-icon" aria-hidden="true">
                {renderKindIcon(item.kind)}
              </span>
              <span className="dialog-item-name" data-tooltip={item.path}>
                {item.name}
              </span>
              {item.kind === 'file' && item.sizeBytes !== undefined && (
                <span className="dialog-item-meta">{formatBytes(item.sizeBytes)}</span>
              )}
            </div>
          ))}
          {remaining > 0 && <div className="dialog-item-more">+{remaining} more</div>}
        </div>
        {totalBytes !== undefined && (
          <div className="dialog-summary-note">
            Selected file size: <strong>{formatBytes(totalBytes)}</strong>
          </div>
        )}
      </div>

      <div className="modal-footer dialog-footer">
        <button
          ref={cancelBtnRef}
          type="button"
          className="ghost-btn"
          onClick={onClose}
          data-tooltip="Cancel deletion"
          data-tooltip-shortcut="Esc"
        >
          Cancel
        </button>
        <button
          type="button"
          className="primary-btn dialog-danger-btn"
          onClick={onConfirm}
          data-tooltip="Permanently remove items without sending to Recycle Bin"
        >
          <Trash2 size={14} />
          <span>Delete Permanently</span>
        </button>
      </div>
    </DialogShell>
  );
};

type ConflictChoice = ConflictResolutions[string];

export interface ConflictResolutionModalProps {
  conflicts: FileConflictItem[];
  operation: 'copy' | 'move';
  onResolve: (resolutions: ConflictResolutions) => void;
  onCancel: () => void;
}

const MAX_CONFLICT_ROWS = 200;

const CONFLICT_CHOICES: Array<{ id: ConflictChoice; label: string; hint: string }> = [
  { id: 'replace', label: 'Replace', hint: 'Use the incoming file. Undo brings the old one back' },
  { id: 'keepBoth', label: 'Both', hint: 'Keep the existing file and add the incoming one as a copy' },
  { id: 'skip', label: 'Skip', hint: 'Keep the existing file and leave the incoming one where it is' },
];

/** A folder can't replace a file (or the reverse), so those pairs are kept side by side. */
function choiceFor(conflict: FileConflictItem, choice: ConflictChoice): ConflictChoice {
  return choice === 'replace' && !conflict.canReplace ? 'keepBoth' : choice;
}

function describeVersion(sizeBytes?: number, modifiedMs?: number): string {
  return [
    sizeBytes === undefined ? null : formatBytes(sizeBytes),
    modifiedMs === undefined ? null : formatDateShort(modifiedMs),
  ]
    .filter(Boolean)
    .join(', ');
}

export const ConflictResolutionModal: React.FC<ConflictResolutionModalProps> = ({
  conflicts,
  operation,
  onResolve,
  onCancel,
}) => {
  const titleId = useId();
  const keepBothRef = useRef<HTMLButtonElement | null>(null);
  const [choices, setChoices] = useState<ConflictResolutions>({});
  const count = conflicts.length;
  const verb = operation === 'move' ? 'moving' : 'copying';
  const visibleConflicts = conflicts.slice(0, MAX_CONFLICT_ROWS);
  const remaining = Math.max(0, count - MAX_CONFLICT_ROWS);
  const canChooseEach = count > 1;
  const allSuffix = canChooseEach ? ' All' : '';

  const resolve = (pick: (conflict: FileConflictItem) => ConflictChoice) => {
    onResolve(
      Object.fromEntries(conflicts.map((c) => [c.destPath, choiceFor(c, pick(c))]))
    );
  };

  return (
    <DialogShell
      titleId={titleId}
      className="dialog-conflict"
      onClose={onCancel}
      initialFocusRef={keepBothRef}
    >
      <div className="modal-header">
        <div className="dialog-title-row">
          <span className="dialog-title-icon is-warning" aria-hidden="true">
            <AlertTriangle size={18} />
          </span>
          <div>
            <h2 id={titleId}>
              {count === 1 ? '1 Name Conflict' : `${count} Name Conflicts`}
            </h2>
            <p className="modal-subtitle">
              {count === 1 ? 'This item already exists' : 'These items already exist'} where you are{' '}
              {verb} to. Folders are merged, so nothing else there changes.
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onCancel}
          aria-label="Cancel operation"
          data-tooltip="Cancel"
          data-tooltip-shortcut="Esc"
        >
          <X size={15} />
        </button>
      </div>

      <div className="modal-body dialog-body">
        <div className="dialog-item-list" role="list" aria-label="Conflicting items">
          {visibleConflicts.map((conflict) => {
            const selected = choiceFor(conflict, choices[conflict.destPath] ?? 'keepBoth');
            return (
              <div key={conflict.destPath} className="dialog-item-row" role="listitem">
                <span className="dialog-item-icon" aria-hidden="true">
                  {conflict.isDirectory ? <Folder size={15} /> : <File size={15} />}
                </span>
                <span
                  className="dialog-item-name"
                  data-tooltip={conflict.displayPath}
                  data-tooltip-detail={`Existing: ${describeVersion(conflict.destSizeBytes, conflict.destModifiedMs)} · Incoming: ${describeVersion(conflict.sourceSizeBytes, conflict.sourceModifiedMs)}`}
                >
                  {conflict.displayPath}
                </span>
                {canChooseEach ? (
                  <span
                    className="dialog-conflict-choices"
                    role="radiogroup"
                    aria-label={`Choice for ${conflict.displayPath}`}
                  >
                    {CONFLICT_CHOICES.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        role="radio"
                        aria-checked={selected === choice.id}
                        className={`dialog-choice-btn${selected === choice.id ? ' is-active' : ''}`}
                        disabled={choice.id === 'replace' && !conflict.canReplace}
                        data-tooltip={choice.hint}
                        onClick={() =>
                          setChoices((prev) => ({ ...prev, [conflict.destPath]: choice.id }))
                        }
                      >
                        {choice.label}
                      </button>
                    ))}
                  </span>
                ) : (
                  <span className="dialog-item-meta">
                    {conflict.isDirectory ? 'Folder' : 'File'}
                  </span>
                )}
              </div>
            );
          })}
          {remaining > 0 && (
            <div className="dialog-item-more">+{remaining} more, kept as both unless you pick an option for all</div>
          )}
        </div>

        <div className="dialog-conflict-options">
          <button
            type="button"
            className="dialog-option-card is-danger-hover"
            disabled={!conflicts.some((c) => c.canReplace)}
            onClick={() => resolve(() => 'replace')}
          >
            <GitMerge size={16} aria-hidden="true" />
            <div className="dialog-option-copy">
              <strong>Replace{allSuffix || ' Existing'}</strong>
              <span>
                Use the incoming {count === 1 ? 'version' : 'versions'}. Undo brings the old{' '}
                {count === 1 ? 'one' : 'ones'} back.
              </span>
            </div>
          </button>

          <button
            ref={keepBothRef}
            type="button"
            className="dialog-option-card is-recommended"
            onClick={() => resolve(() => 'keepBoth')}
          >
            <Copy size={16} aria-hidden="true" />
            <div className="dialog-option-copy">
              <strong>Keep Both</strong>
              <span>
                Save the incoming {count === 1 ? 'item' : 'items'} with a &quot; - Copy&quot; suffix.
              </span>
            </div>
          </button>

          <button
            type="button"
            className="dialog-option-card"
            onClick={() => resolve(() => 'skip')}
          >
            <SkipForward size={16} aria-hidden="true" />
            <div className="dialog-option-copy">
              <strong>Skip{allSuffix || ' Conflict'}</strong>
              <span>Leave existing items untouched and finish everything else.</span>
            </div>
          </button>
        </div>
      </div>

      <div className="modal-footer dialog-footer">
        <button
          type="button"
          className="ghost-btn"
          onClick={onCancel}
          data-tooltip="Cancel transfer"
          data-tooltip-shortcut="Esc"
        >
          Cancel
        </button>
        {canChooseEach && (
          <button
            type="button"
            className="primary-btn"
            onClick={() => resolve((c) => choices[c.destPath] ?? 'keepBoth')}
            data-tooltip="Use the choice made for each item above"
          >
            Apply Choices
          </button>
        )}
      </div>
    </DialogShell>
  );
};
