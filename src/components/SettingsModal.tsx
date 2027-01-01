import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  AppWindow,
  Code2,
  FolderSearch,
  Keyboard,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTION_META,
  cloneDefaultKeybinds,
  findKeybindConflicts,
  formatBindingForDisplay,
} from '../../shared/keybinds';
import type {
  AnimationSpeed,
  AppSettings,
  IdeConfig,
  KeybindAction,
  KeybindCategory,
  ScrollSensitivity,
  ShiftEnterTarget,
  ViewMode,
} from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { KeybindRecorder } from './KeybindRecorder';
import { WindowsSettings } from './WindowsSettings';
import { tooltipProps } from './Tooltip';

type SettingsTab = 'ide' | 'keybinds' | 'feel' | 'windows';

export interface SettingsModalProps {
  settings: AppSettings;
  ides: IdeConfig[];
  scanningIdes: boolean;
  onScanIdes: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onResetAllSettings: () => void;
  onClose: () => void;
}

const CATEGORIES: KeybindCategory[] = ['Navigation', 'Opening', 'File Operations', 'View & App'];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  ides,
  scanningIdes,
  onScanIdes,
  onUpdateSettings,
  onResetAllSettings,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ide');
  const [recordingAction, setRecordingAction] = useState<KeybindAction | null>(null);

  // Add custom IDE form
  const [customName, setCustomName] = useState('');
  const [customExec, setCustomExec] = useState('');
  const [customArgs, setCustomArgs] = useState('{path}');

  const conflicts = useMemo(() => findKeybindConflicts(settings.keybinds), [settings.keybinds]);

  const updateKeybind = (action: KeybindAction, nextList: string[]) => {
    onUpdateSettings({
      ...settings,
      keybinds: {
        ...settings.keybinds,
        [action]: Array.from(new Set(nextList)),
      },
    });
  };

  const handleCaptureBinding = (action: KeybindAction, binding: string) => {
    const existing = settings.keybinds[action] ?? [];
    if (!existing.includes(binding)) {
      updateKeybind(action, [...existing, binding]);
    }
    setRecordingAction(null);
  };

  const handleRemoveBinding = (action: KeybindAction, binding: string) => {
    const existing = settings.keybinds[action] ?? [];
    updateKeybind(
      action,
      existing.filter((b) => b !== binding)
    );
  };

  const handleResetAction = (action: KeybindAction) => {
    updateKeybind(action, [...DEFAULT_KEYBINDS[action]]);
  };

  const handleResetAllKeybinds = () => {
    onUpdateSettings({
      ...settings,
      keybinds: cloneDefaultKeybinds(),
    });
  };

  const handleBrowseCustomIde = async () => {
    const picked = await bubbleApi.pickExecutable();
    if (!picked) return;
    setCustomExec(picked);
    if (!customName.trim()) {
      const base = picked.split(/[\\/]/).pop() ?? 'Custom IDE';
      setCustomName(base.replace(/\.(exe|cmd|bat)$/i, ''));
    }
  };

  const handleAddCustomIde = (e: React.FormEvent) => {
    e.preventDefault();
    const name = customName.trim();
    const executable = customExec.trim();
    if (!name || !executable) return;

    const id = `custom-${Date.now()}`;
    const argsTemplate = customArgs
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const newIde: IdeConfig = {
      id,
      name,
      executable,
      argsTemplate: argsTemplate.length > 0 ? argsTemplate : ['{path}'],
      isCustom: true,
    };

    onUpdateSettings({
      ...settings,
      customIdes: [...settings.customIdes, newIde],
      selectedIdeId: id,
    });
    setCustomName('');
    setCustomExec('');
    setCustomArgs('{path}');
    // Trigger re-detection so detected status updates
    setTimeout(onScanIdes, 50);
  };

  const handleDeleteCustomIde = (id: string) => {
    const nextCustom = settings.customIdes.filter((ide) => ide.id !== id);
    const nextSelected =
      settings.selectedIdeId === id ? 'vscode' : settings.selectedIdeId;
    onUpdateSettings({
      ...settings,
      customIdes: nextCustom,
      selectedIdeId: nextSelected,
    });
    setTimeout(onScanIdes, 50);
  };

  const conflictCount = Object.keys(conflicts).length;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="BubbleExplorer Settings"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !recordingAction) onClose();
      }}
    >
      <div className="settings-modal">
        <header className="modal-header">
          <div>
            <h2>Settings</h2>
            <p className="modal-subtitle">Configure your IDE launcher, keybinds, and orbital feel.</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            {...tooltipProps('Close settings', 'Esc', 'Return to explorer', 'bottom')}
          >
            <X size={18} />
          </button>
        </header>

        <div className="modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ide'}
            className={`tab-btn ${activeTab === 'ide' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('ide')}
            {...tooltipProps('IDE & Behavior', undefined, 'Choose default IDE and display filters', 'bottom')}
          >
            <Code2 size={15} />
            <span>IDE & Behavior</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'keybinds'}
            className={`tab-btn ${activeTab === 'keybinds' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('keybinds')}
            {...tooltipProps('Keybinds', undefined, 'Rebind keyboard, wheel, and mouse shortcuts', 'bottom')}
          >
            <Keyboard size={15} />
            <span>Keybinds</span>
            {conflictCount > 0 && (
              <span className="tab-warning-badge">{conflictCount}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'feel'}
            className={`tab-btn ${activeTab === 'feel' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('feel')}
            {...tooltipProps('Navigation & Feel', undefined, 'Configure layout defaults and orbital ring motion', 'bottom')}
          >
            <Sliders size={15} />
            <span>Navigation & Feel</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'windows'}
            className={`tab-btn ${activeTab === 'windows' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('windows')}
            {...tooltipProps('Windows', undefined, 'Choose which program opens your folders', 'bottom')}
          >
            <AppWindow size={15} />
            <span>Windows</span>
          </button>
        </div>

        <div className="modal-body">
          {activeTab === 'ide' && (
            <section className="settings-section">
              <div className="section-head">
                <div>
                  <h3>Preferred IDE</h3>
                  <p>Used when you press {formatBindingForDisplay(settings.keybinds.openInIde[0] ?? 'Shift+Enter')}.</p>
                </div>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={onScanIdes}
                  disabled={scanningIdes}
                  {...tooltipProps('Re-scan IDEs', undefined, 'Detect installed IDEs and custom executables again', 'left')}
                >
                  <RefreshCw size={14} className={scanningIdes ? 'spin' : ''} />
                  <span>{scanningIdes ? 'Scanning...' : 'Re-scan'}</span>
                </button>
              </div>

              <div className="ide-grid">
                {ides.map((ide) => {
                  const selected = settings.selectedIdeId === ide.id;
                  const resolvedPath = ide.detectedPath ?? ide.executable;
                  return (
                    <div
                      key={ide.id}
                      className={`ide-card ${selected ? 'is-selected' : ''} ${ide.detected ? 'is-detected' : ''}`}
                      onClick={() =>
                        onUpdateSettings({ ...settings, selectedIdeId: ide.id })
                      }
                      role="radio"
                      aria-checked={selected}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onUpdateSettings({ ...settings, selectedIdeId: ide.id });
                        }
                      }}
                      {...tooltipProps(
                        selected ? `${ide.name} (Selected)` : `Select ${ide.name}`,
                        undefined,
                        ide.detected ? `Detected at ${resolvedPath}` : `Command: ${resolvedPath}`,
                        'top'
                      )}
                    >
                      <div className="ide-card-top">
                        <div className="ide-title-group">
                          <span className={`ide-radio ${selected ? 'is-checked' : ''}`}>
                            {selected && <Check size={11} />}
                          </span>
                          <span className="ide-name">{ide.name}</span>
                        </div>
                        <div className="ide-badges">
                          {ide.detected ? (
                            <span className="badge-installed">Installed</span>
                          ) : (
                            <span className="badge-missing">Not found</span>
                          )}
                          {ide.isCustom && (
                            <button
                              type="button"
                              className="ide-delete-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteCustomIde(ide.id);
                              }}
                              {...tooltipProps(`Remove ${ide.name}`, undefined, 'Delete this custom IDE entry', 'top')}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="ide-path" data-tooltip={resolvedPath}>
                        {resolvedPath}
                      </div>
                    </div>
                  );
                })}
              </div>

              <form className="custom-ide-box" onSubmit={handleAddCustomIde}>
                <h4>Add Custom IDE</h4>
                <div className="custom-ide-row">
                  <input
                    type="text"
                    placeholder="Name (e.g. Neovim)"
                    aria-label="Custom IDE display name"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    {...tooltipProps('Display name', undefined, 'Label shown in menus and action hints', 'top')}
                  />
                  <div className="exec-picker-group">
                    <input
                      type="text"
                      placeholder="Path to .exe or command"
                      aria-label="Custom IDE executable path"
                      value={customExec}
                      onChange={(e) => setCustomExec(e.target.value)}
                      {...tooltipProps('Executable or command', undefined, 'Full path to an executable or command on PATH', 'top')}
                    />
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => void handleBrowseCustomIde()}
                      {...tooltipProps('Browse', undefined, 'Pick an executable file from disk', 'top')}
                    >
                      <FolderSearch size={14} />
                      <span>Browse</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    className="args-input"
                    placeholder="Args ({path})"
                    aria-label="Custom IDE launch arguments"
                    value={customArgs}
                    onChange={(e) => setCustomArgs(e.target.value)}
                    {...tooltipProps('Launch arguments', undefined, 'Use {path} where the target folder path should be inserted', 'top')}
                  />
                  <button
                    type="submit"
                    className="primary-btn"
                    disabled={!customName.trim() || !customExec.trim()}
                    {...tooltipProps('Add custom IDE', undefined, 'Save and select this custom IDE preset', 'top')}
                  >
                    <Plus size={14} />
                    <span>Add</span>
                  </button>
                </div>
              </form>

              <div className="settings-group">
                <h3>Launch & Display Behavior</h3>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">Open in IDE Target</div>
                    <div className="setting-desc">
                      Choose which folder opens when pressing Shift+Enter.
                    </div>
                  </div>
                  <div className="segmented-control">
                    {(
                      [
                        {
                          value: 'focused',
                          label: 'Focused Folder',
                          detail: 'Open the focused folder/drive, falling back to current folder for files',
                        },
                        {
                          value: 'current',
                          label: 'Current Center',
                          detail: 'Always open the currently displayed folder in your IDE',
                        },
                      ] as Array<{ value: ShiftEnterTarget; label: string; detail: string }>
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={settings.shiftEnterTarget === opt.value ? 'is-active' : ''}
                        onClick={() =>
                          onUpdateSettings({ ...settings, shiftEnterTarget: opt.value })
                        }
                        {...tooltipProps(opt.label, undefined, opt.detail, 'top')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Minimize after opening IDE</div>
                    <div className="setting-desc">
                      Automatically minimize BubbleExplorer once your IDE launches.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.minimizeOnIdeOpen}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, minimizeOnIdeOpen: e.target.checked })
                    }
                    {...tooltipProps('Minimize on IDE launch', undefined, 'Minimize the window after launching a folder in your IDE', 'left')}
                  />
                </label>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Folders & drives only</div>
                    <div className="setting-desc">
                      Hide individual files so navigation focuses strictly on project folders.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.foldersOnly}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, foldersOnly: e.target.checked })
                    }
                    {...tooltipProps('Folders & drives only', formatBindingForDisplay(settings.keybinds.toggleFoldersOnly[0] ?? 'Ctrl+F'), 'Hide regular files in directory views', 'left')}
                  />
                </label>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Show hidden items</div>
                    <div className="setting-desc">
                      Display dotfiles and Windows entries starting with "." or "$".
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showHidden}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, showHidden: e.target.checked })
                    }
                    {...tooltipProps('Show hidden items', formatBindingForDisplay(settings.keybinds.toggleHidden[0] ?? 'Ctrl+H'), 'Show dotfiles and system entries', 'left')}
                  />
                </label>
              </div>
            </section>
          )}

          {activeTab === 'windows' && <WindowsSettings />}

          {activeTab === 'keybinds' && (
            <section className="settings-section">
              <div className="section-head">
                <div>
                  <h3>Customizable Keybinds</h3>
                  <p>
                    Bind keyboard combos, scroll wheel, or mouse side buttons to any action.
                    <strong> Open Folder</strong> and <strong>Open File</strong> can safely share{' '}
                    <code>Enter</code>.
                  </p>
                </div>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={handleResetAllKeybinds}
                  {...tooltipProps('Reset all keybinds', undefined, 'Restore all shortcuts to default bindings', 'left')}
                >
                  <RotateCcw size={14} />
                  <span>Reset Defaults</span>
                </button>
              </div>

              {conflictCount > 0 && (
                <div className="conflict-banner">
                  <AlertTriangle size={15} />
                  <span>
                    {conflictCount} overlapping {conflictCount === 1 ? 'binding' : 'bindings'} detected.
                    Remove duplicates so every action fires predictably.
                  </span>
                </div>
              )}

              {CATEGORIES.map((category) => {
                const actions = KEYBIND_ACTION_META.filter((m) => m.category === category);
                return (
                  <div key={category} className="keybind-category">
                    <h4>{category}</h4>
                    <div className="keybind-list">
                      {actions.map((meta) => {
                        const bindings = settings.keybinds[meta.action] ?? [];
                        const isRecording = recordingAction === meta.action;
                        const hasConflict = bindings.some((b) => Boolean(conflicts[b]));

                        return (
                          <div
                            key={meta.action}
                            className={`keybind-row ${hasConflict ? 'has-conflict' : ''}`}
                          >
                            <div className="keybind-meta">
                              <div className="keybind-label">
                                {meta.label}
                                {hasConflict && <AlertTriangle size={13} className="conflict-icon" />}
                              </div>
                              <div className="keybind-desc">{meta.description}</div>
                            </div>

                            <div className="keybind-controls">
                              <div className="binding-chips">
                                {bindings.map((binding) => {
                                  const isConflicting = Boolean(conflicts[binding]);
                                  return (
                                    <span
                                      key={binding}
                                      className={`binding-chip ${isConflicting ? 'is-conflict' : ''}`}
                                      data-tooltip={
                                        isConflicting
                                          ? `Conflict: also bound to ${conflicts[binding].join(', ')}`
                                          : undefined
                                      }
                                    >
                                      {formatBindingForDisplay(binding)}
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveBinding(meta.action, binding)}
                                        {...tooltipProps(`Remove ${formatBindingForDisplay(binding)}`, undefined, `Unbind from ${meta.label}`, 'top')}
                                      >
                                        <X size={11} />
                                      </button>
                                    </span>
                                  );
                                })}

                                {isRecording ? (
                                  <KeybindRecorder
                                    onCapture={(b) => handleCaptureBinding(meta.action, b)}
                                    onCancel={() => setRecordingAction(null)}
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    className="bind-add-btn"
                                    onClick={() => setRecordingAction(meta.action)}
                                    {...tooltipProps('Add binding', undefined, `Press a key combo, wheel scroll, or mouse button for ${meta.label}`, 'top')}
                                  >
                                    <Plus size={12} />
                                    <span>Bind</span>
                                  </button>
                                )}
                              </div>

                              <button
                                type="button"
                                className="icon-btn subtle"
                                onClick={() => handleResetAction(meta.action)}
                                {...tooltipProps(`Reset ${meta.label}`, undefined, 'Restore default shortcut binding', 'left')}
                              >
                                <RotateCcw size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {activeTab === 'feel' && (
            <section className="settings-section">
              <div className="settings-group">
                <h3>Workspace Layout</h3>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">Default view mode</div>
                    <div className="setting-desc">
                      Layout used for new tabs and initial startup.
                    </div>
                  </div>
                  <div className="segmented-control">
                    {(
                      [
                        { value: 'orbit', label: 'Orbit', detail: 'Signature radial bubble ring' },
                        { value: 'details', label: 'Details', detail: 'Sortable multi-column table' },
                        { value: 'grid', label: 'Grid', detail: 'Tiles with live image thumbnails' },
                      ] as Array<{ value: ViewMode; label: string; detail: string }>
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={settings.defaultViewMode === opt.value ? 'is-active' : ''}
                        onClick={() =>
                          onUpdateSettings({ ...settings, defaultViewMode: opt.value })
                        }
                        {...tooltipProps(`${opt.label} view`, undefined, opt.detail, 'top')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Remember each folder's view</div>
                    <div className="setting-desc">
                      Changing the view or sort order then applies to the current folder only.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.rememberFolderViews}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, rememberFolderViews: e.target.checked })
                    }
                    {...tooltipProps("Remember each folder's view", undefined, 'Folders without a view of their own use the one above', 'left')}
                  />
                </label>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Show Quick Access rail</div>
                    <div className="setting-desc">
                      Display system locations, pinned folders, and recent paths along the left edge.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showQuickAccess}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, showQuickAccess: e.target.checked })
                    }
                    {...tooltipProps('Show Quick Access rail', formatBindingForDisplay(settings.keybinds.toggleQuickAccess[0] ?? 'Ctrl+B'), 'Toggle the left navigation sidebar', 'left')}
                  />
                </label>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Show preview pane</div>
                    <div className="setting-desc">
                      Keep the right-hand inspector drawer open for text, image, archive, and folder previews.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showPreviewPane}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, showPreviewPane: e.target.checked })
                    }
                    {...tooltipProps('Show preview pane', formatBindingForDisplay(settings.keybinds.togglePreview[0] ?? 'Alt+P'), 'Toggle the right-hand inspector drawer', 'left')}
                  />
                </label>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Show status bar</div>
                    <div className="setting-desc">
                      Display live item counts, selection size, clipboard pill, and Undo shortcut along the bottom.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showStatusBar}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, showStatusBar: e.target.checked })
                    }
                    {...tooltipProps('Show status bar', undefined, 'Toggle bottom item counts, clipboard, and undo bar', 'left')}
                  />
                </label>
              </div>

              <div className="settings-group">
                <h3>Scroll Wheel & Orbital Ring</h3>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">Scroll Wheel Sensitivity</div>
                    <div className="setting-desc">
                      Controls how much wheel movement steps to the next orbiting bubble.
                    </div>
                  </div>
                  <div className="segmented-control">
                    {(
                      [
                        { value: 'snappy', label: 'Snappy', detail: 'Low threshold (40px) for fast stepping' },
                        { value: 'balanced', label: 'Balanced', detail: 'Medium threshold (85px)' },
                        { value: 'smooth', label: 'Smooth', detail: 'High threshold (130px) for deliberate control' },
                      ] as Array<{ value: ScrollSensitivity; label: string; detail: string }>
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={settings.scrollSensitivity === opt.value ? 'is-active' : ''}
                        onClick={() =>
                          onUpdateSettings({ ...settings, scrollSensitivity: opt.value })
                        }
                        {...tooltipProps(opt.label, undefined, opt.detail, 'top')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="setting-row is-toggle">
                  <div>
                    <div className="setting-title">Invert scroll wheel direction</div>
                    <div className="setting-desc">
                      Flip clockwise vs counter-clockwise orbital rotation on scroll.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.invertScroll}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, invertScroll: e.target.checked })
                    }
                    {...tooltipProps('Invert scroll direction', undefined, 'Reverse mouse wheel rotation inside Orbit view', 'left')}
                  />
                </label>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">Max visible bubbles in ring</div>
                    <div className="setting-desc">
                      Larger folders smoothly window around your active bubble ({settings.maxVisibleBubbles} visible).
                    </div>
                  </div>
                  <div className="slider-wrap">
                    <input
                      type="range"
                      min={6}
                      max={14}
                      step={1}
                      aria-label="Max visible bubbles in ring"
                      value={settings.maxVisibleBubbles}
                      onChange={(e) =>
                        onUpdateSettings({
                          ...settings,
                          maxVisibleBubbles: Number(e.target.value),
                        })
                      }
                      {...tooltipProps(`Max bubbles: ${settings.maxVisibleBubbles}`, undefined, 'Circularly window folders larger than this count (6–14)', 'top')}
                    />
                    <span className="slider-value">{settings.maxVisibleBubbles}</span>
                  </div>
                </div>

                <div className="setting-row">
                  <div>
                    <div className="setting-title">Animation speed</div>
                    <div className="setting-desc">
                      Adjust transition timing for zooming between folder bubbles.
                    </div>
                  </div>
                  <div className="segmented-control">
                    {(
                      [
                        { value: 'normal', label: 'Normal', detail: 'Standard spring motion' },
                        { value: 'fast', label: 'Fast', detail: 'Snappier shorter transitions' },
                        { value: 'reduced', label: 'Reduced', detail: 'Minimal motion for comfort' },
                      ] as Array<{ value: AnimationSpeed; label: string; detail: string }>
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={settings.animationSpeed === opt.value ? 'is-active' : ''}
                        onClick={() =>
                          onUpdateSettings({ ...settings, animationSpeed: opt.value })
                        }
                        {...tooltipProps(opt.label, undefined, opt.detail, 'top')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>

        <footer className="modal-footer">
          <button
            type="button"
            className="ghost-btn danger-hover"
            onClick={onResetAllSettings}
            {...tooltipProps('Reset all settings', undefined, 'Restore default IDE, layout, feel, and keybind settings', 'top')}
          >
            <RotateCcw size={14} />
            <span>Reset All Settings</span>
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={onClose}
            {...tooltipProps('Done', 'Esc', 'Close settings modal', 'top')}
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
};
