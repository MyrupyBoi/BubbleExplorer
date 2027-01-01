import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppWindow,
  Archive,
  Check,
  Clipboard,
  ClipboardPaste,
  Cloud,
  Code2,
  Columns3,
  Copy,
  CopyPlus,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  FilePlus,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  HardDrive,
  Info,
  LayoutGrid,
  Link2,
  List,
  Network,
  Orbit,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Printer,
  RefreshCw,
  Scissors,
  Shield,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  type ClipboardFiles,
  ARCHIVE_EXTENSION,
  DETAILS_COLUMNS,
  NETWORK_PATH,
  THIS_PC_PATH,
  isVirtualPath,
  type AppSettings,
  type BreadcrumbItem,
  type ConflictPolicy,
  type ConflictResolutions,
  type DirectoryListing,
  type ElevatedRequest,
  type FileConflictItem,
  type FilePreviewData,
  type FsItem,
  type IdeConfig,
  type ItemProperties,
  type KeybindAction,
  type KnownFolderEntry,
  type LaunchTarget,
  type ShellVerb,
  type DetailsColumn,
  type DriveCommand,
  type SortField,
  type UndoRecord,
  type ViewMode,
} from '../shared/types';
import { cloneDefaultKeybinds, formatBindingForDisplay } from '../shared/keybinds';
import { bubbleApi } from './utils/bubbleApi';
import type { DropRequest } from './utils/dragAndDrop';
import { isWindowsApp } from './utils/platform';
import { listenForLaunchTargets } from './utils/launchTargets';
import { getNormalizedExt, pluralize, sumSelectedBytes } from './utils/sortAndFilter';
import { useDeepSearch } from './hooks/useDeepSearch';
import { useDirectory } from './hooks/useDirectory';
import { getFolderView, withFolderView } from './utils/folderViews';
import { useExplorerTabs } from './hooks/useExplorerTabs';
import { useKeybinds } from './hooks/useKeybinds';
import { TooltipProvider } from './components/Tooltip';
import { TitleBar, type ExplorerTabSummary } from './components/TitleBar';
import { QuickAccessRail } from './components/QuickAccessRail';
import { BubbleOrbit } from './components/BubbleOrbit';
import { DETAILS_COLUMN_LABELS, DetailsView } from './components/DetailsView';
import { GridView } from './components/GridView';
import { ArchiveModal } from './components/ArchiveModal';
import { JobsPanel } from './components/JobsPanel';
import { PreviewPane } from './components/PreviewPane';
import { ActionHud } from './components/ActionHud';
import { StatusBar } from './components/StatusBar';
import { ContextMenu, type ContextMenuEntry } from './components/ContextMenu';
import {
  AdminPromptModal,
  ConfirmDeleteModal,
  ConflictResolutionModal,
  CreateEntryModal,
  RenameModal,
} from './components/FileDialogs';
import { RecycleBinModal } from './components/RecycleBinModal';
import { PropertiesModal } from './components/PropertiesModal';
import { SearchResultsOverlay } from './components/SearchResultsOverlay';
import { SettingsModal } from './components/SettingsModal';
import { Toast, type ToastMessage } from './components/Toast';

/** Types that Windows or its usual programs can print. */
const PRINTABLE_EXTS = new Set(
  'txt log pdf rtf doc docx xls xlsx ppt pptx jpg jpeg png bmp gif tif tiff htm html'.split(' ')
);
/** `\\server\share` */
const SHARE_ROOT = /^\\\\[^\\]+\\[^\\]+\\?$/;
const canRenameDrive = (item: FsItem): boolean =>
  isWindowsApp && item.kind === 'drive' && !item.driveMeta?.isNetwork;
const PROGRAM_EXTS = new Set('exe msi bat cmd'.split(' '));

const MAX_RECENT_FOLDERS = 8;
const MAX_UNDO_STACK = 30;
const MAX_THUMB_CACHE = 120;

const FALLBACK_SETTINGS: AppSettings = {
  version: 1,
  selectedIdeId: 'vscode',
  customIdes: [],
  keybinds: cloneDefaultKeybinds(),
  foldersOnly: false,
  showHidden: false,
  shiftEnterTarget: 'focused',
  minimizeOnIdeOpen: false,
  invertScroll: false,
  scrollSensitivity: 'balanced',
  maxVisibleBubbles: 10,
  animationSpeed: 'normal',
  defaultViewMode: 'orbit',
  sortBy: 'name',
  sortDirection: 'asc',
  showPreviewPane: false,
  showQuickAccess: true,
  showStatusBar: true,
  pinnedFolders: [],
  recentFolders: [],
  detailsColumns: [],
  rememberFolderViews: false,
  folderViews: {},
};

interface UndoEntry {
  label: string;
  record: UndoRecord;
}

interface ConflictState {
  conflicts: FileConflictItem[];
  operation: 'copy' | 'move';
  sourcePaths: string[];
  destDir: string;
  /** Set when this moves cut files, so the clipboard can be emptied afterwards. */
  cutToken?: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  ariaLabel: string;
  entries: ContextMenuEntry[];
}

interface PropertiesState {
  item: FsItem;
  properties: ItemProperties | null;
  loading: boolean;
  error?: string;
  checksum: string | null;
  checksumLoading: boolean;
}

function normalizePathKey(p: string): string {
  return p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

function getParentDirectoryPath(targetPath: string): string {
  const cleaned = targetPath.replace(/[\\/]+$/, '');
  const lastSlash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSlash < 0) return THIS_PC_PATH;
  if (lastSlash === 0) return '/';
  const parent = cleaned.slice(0, lastSlash);
  if (/^[a-zA-Z]:$/.test(parent)) {
    return `${parent}\\`;
  }
  return parent;
}

function firstKey(bindings: string[] | undefined): string | undefined {
  if (!bindings || bindings.length === 0) return undefined;
  return formatBindingForDisplay(bindings[0]);
}

export interface AppProps {
  /** Folders this window was opened for. Empty for a normal launch, which starts at "This PC". */
  launchTargets?: LaunchTarget[];
}

export const App: React.FC<AppProps> = ({ launchTargets = [] }) => {
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [ides, setIdes] = useState<IdeConfig[]>([]);
  const [knownFolders, setKnownFolders] = useState<KnownFolderEntry[]>([]);
  const [scanningIdes, setScanningIdes] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Address bar editing state
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);

  // Clipboard & Undo state
  const [clipboard, setClipboard] = useState<ClipboardFiles | null>(null);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);

  // Overlays & Dialogs
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [createDialog, setCreateDialog] = useState<{ mode: 'folder' | 'file' } | null>(null);
  const [renameTarget, setRenameTarget] = useState<FsItem | null>(null);
  const [deleteConfirmItems, setDeleteConfirmItems] = useState<FsItem[] | null>(null);
  const [deleteIsUnrecyclable, setDeleteIsUnrecyclable] = useState(false);
  const [conflictState, setConflictState] = useState<ConflictState | null>(null);
  const [propertiesState, setPropertiesState] = useState<PropertiesState | null>(null);

  // Preview pane state
  const [previewData, setPreviewData] = useState<FilePreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Deep Search overlay state

  const filterInputRef = useRef<HTMLInputElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const settingsRef = useRef<AppSettings>(FALLBACK_SETTINGS);
  const previewReqRef = useRef(0);
  const propsReqRef = useRef(0);
  const thumbCacheRef = useRef<Map<string, string | null>>(new Map());

  settingsRef.current = settings;

  const showToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ id: Date.now(), kind, text });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const persistSettings = useCallback(
    async (next: AppSettings, showErrors = true) => {
      setSettings(next);
      settingsRef.current = next;
      try {
        const saved = await bubbleApi.saveSettings(next);
        // Something changed in the meantime, and the answer doesn't have it.
        if (settingsRef.current !== next) return;
        setSettings(saved);
        settingsRef.current = saved;
      } catch (err) {
        if (showErrors) {
          showToast('error', err instanceof Error ? err.message : 'Could not save settings.');
        }
      }
    },
    [showToast]
  );

  const handleUpdateSettings = useCallback(
    (next: AppSettings) => persistSettings(next, true),
    [persistSettings]
  );

  const scanIdes = useCallback(async () => {
    setScanningIdes(true);
    try {
      const detected = await bubbleApi.detectIdes();
      setIdes(detected);
    } catch {
      // Keep prior IDE list
    } finally {
      setScanningIdes(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [loadedSettings, folders] = await Promise.all([
          bubbleApi.getSettings(),
          bubbleApi.getKnownFolders().catch(() => [] as KnownFolderEntry[]),
        ]);
        if (!active) return;
        setSettings(loadedSettings);
        settingsRef.current = loadedSettings;
        setKnownFolders(folders);
      } catch (err) {
        if (active) {
          showToast('error', err instanceof Error ? err.message : 'Failed to load settings.');
        }
      } finally {
        if (active) setSettingsLoaded(true);
      }
      // Probing for IDEs touches many paths, so it must not hold up the first paint.
      if (active) void scanIdes();
    })();
    return () => {
      active = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [scanIdes, showToast]);

  useEffect(
    () =>
      bubbleApi.onSettingsChanged((next) => {
        setSettings(next);
        settingsRef.current = next;
      }),
    []
  );

  const explorerTabs = useExplorerTabs(settings.defaultViewMode, launchTargets);

  const pushUndo = useCallback((label: string, record: UndoRecord | undefined) => {
    if (!record) return;
    setUndoStack((prev) => [{ label, record }, ...prev].slice(0, MAX_UNDO_STACK));
  }, []);

  const syncRecentFolders = useCallback(
    (listing: DirectoryListing) => {
      if (listing.error || listing.path === THIS_PC_PATH || listing.path === NETWORK_PATH) return;
      const cur = settingsRef.current;
      const key = normalizePathKey(listing.path);
      if (cur.recentFolders[0] && normalizePathKey(cur.recentFolders[0].path) === key) {
        return;
      }
      const nextRecent: BreadcrumbItem[] = [
        { label: listing.displayName || listing.path, path: listing.path },
        ...cur.recentFolders.filter((entry) => normalizePathKey(entry.path) !== key),
      ].slice(0, MAX_RECENT_FOLDERS);
      void persistSettings({ ...cur, recentFolders: nextRecent }, false);
    },
    [persistSettings]
  );

  const onListingLoaded = useCallback(
    (listing: DirectoryListing, isNavigation: boolean) => {
      if (isNavigation) {
        syncRecentFolders(listing);
      }
    },
    [syncRecentFolders]
  );

  const directory = useDirectory({
    foldersOnly: settings.foldersOnly,
    showHidden: settings.showHidden,
    getSort: (folderPath) => getFolderView(settings, folderPath, explorerTabs.activeViewMode),
    initialTarget: launchTargets[launchTargets.length - 1],
    onListingLoaded,
  });

  const folderView = getFolderView(settings, directory.currentPath, explorerTabs.activeViewMode);
  const { viewMode } = folderView;

  const handleChangeViewMode = (mode: ViewMode): void => {
    if (!settings.rememberFolderViews) {
      explorerTabs.setActiveTabViewMode(mode);
      return;
    }
    void handleUpdateSettings(
      withFolderView(settingsRef.current, directory.currentPath, { ...folderView, viewMode: mode })
    );
  };
  const handleChangeViewModeRef = useRef(handleChangeViewMode);
  handleChangeViewModeRef.current = handleChangeViewMode;
  const changeViewMode = useCallback((mode: ViewMode) => handleChangeViewModeRef.current(mode), []);

  // Keep active tab title aligned whenever directory listing updates
  const syncActiveTabMetaRef = useRef(explorerTabs.syncActiveTabMeta);
  syncActiveTabMetaRef.current = explorerTabs.syncActiveTabMeta;

  useEffect(() => {
    if (!directory.loading) {
      syncActiveTabMetaRef.current(directory.listing.path, directory.listing.displayName);
    }
  }, [directory.loading, directory.listing.path, directory.listing.displayName]);

  const activeIde = useMemo(
    () => ides.find((i) => i.id === settings.selectedIdeId) ?? ides[0],
    [ides, settings.selectedIdeId]
  );

  const cutPaths = useMemo<ReadonlySet<string>>(() => {
    if (!clipboard || clipboard.mode !== 'cut') return new Set();
    return new Set(clipboard.paths);
  }, [clipboard]);

  const selectedItems = useMemo<FsItem[]>(() => {
    if (directory.selectedPaths.size === 0) return [];
    return directory.displayItems.filter((item) => directory.selectedPaths.has(item.path));
  }, [directory.displayItems, directory.selectedPaths]);

  const selectedBytes = useMemo(
    () => sumSelectedBytes(directory.displayItems, directory.selectedPaths),
    [directory.displayItems, directory.selectedPaths]
  );

  const getEffectiveTargets = useCallback(
    (override?: FsItem | null): FsItem[] => {
      if (override) {
        if (directory.selectedPaths.has(override.path) && selectedItems.length > 0) {
          return selectedItems;
        }
        return [override];
      }
      if (selectedItems.length > 0) return selectedItems;
      return directory.selectedItem ? [directory.selectedItem] : [];
    },
    [directory.selectedItem, directory.selectedPaths, selectedItems]
  );

  const isCurrentPinned = useMemo(() => {
    if (directory.currentPath === THIS_PC_PATH) return false;
    const key = normalizePathKey(directory.currentPath);
    return settings.pinnedFolders.some((f) => normalizePathKey(f.path) === key);
  }, [directory.currentPath, settings.pinnedFolders]);

  // Debounced Preview Pane loader
  useEffect(() => {
    if (!settings.showPreviewPane) {
      setPreviewData(null);
      setPreviewLoading(false);
      return;
    }
    const target = directory.selectedItem;
    if (!target) {
      setPreviewData(null);
      setPreviewLoading(false);
      return;
    }

    const reqId = ++previewReqRef.current;
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const data = await bubbleApi.readFilePreview(target.path);
          if (reqId !== previewReqRef.current) return;
          setPreviewData(data);
        } catch (err) {
          if (reqId !== previewReqRef.current) return;
          setPreviewData({
            ok: false,
            kind: 'error',
            error: err instanceof Error ? err.message : 'Preview unavailable.',
          });
        } finally {
          if (reqId === previewReqRef.current) {
            setPreviewLoading(false);
          }
        }
      })();
    }, 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [settings.showPreviewPane, directory.selectedItem?.path]);

  // Thumbnail loader with bounded cache for GridView
  const loadThumbnail = useCallback(async (filePath: string): Promise<string | null> => {
    const cache = thumbCacheRef.current;
    if (cache.has(filePath)) {
      return cache.get(filePath) ?? null;
    }
    try {
      let url = isWindowsApp ? await bubbleApi.getThumbnail(filePath, 256) : null;
      if (!url && /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(filePath)) {
        const data = await bubbleApi.readFilePreview(filePath);
        url = (data.ok && data.kind === 'image' && data.dataUrl) || null;
      }
      if (cache.size >= MAX_THUMB_CACHE) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(filePath, url);
      return url;
    } catch {
      return null;
    }
  }, []);

  const invalidateThumbsForPaths = useCallback((paths: string[]) => {
    const keys = new Set(paths.map(normalizePathKey));
    for (const cachedKey of Array.from(thumbCacheRef.current.keys())) {
      if (keys.has(normalizePathKey(cachedKey))) {
        thumbCacheRef.current.delete(cachedKey);
      }
    }
  }, []);

  // Navigation wrappers syncing active tab history
  const navigateAndRecord = useCallback(
    (
      targetPath: string,
      direction: 'in' | 'out' | 'none' = 'in',
      explicitFocusPath?: string | null
    ) => {
      setIsEditingAddress(false);
      setAddressError(null);
      explorerTabs.recordNavigation(targetPath);
      void directory.navigateTo(targetPath, direction, explicitFocusPath);
    },
    [directory, explorerTabs]
  );

  const handleGoUp = useCallback(() => {
    if (!directory.listing.parentPath) return;
    setIsEditingAddress(false);
    setAddressError(null);
    explorerTabs.recordNavigation(directory.listing.parentPath);
    void directory.goBack();
  }, [directory, explorerTabs]);

  const handleGoRoot = useCallback(() => {
    if (directory.currentPath === THIS_PC_PATH) return;
    setIsEditingAddress(false);
    setAddressError(null);
    explorerTabs.recordNavigation(THIS_PC_PATH, 'This PC');
    void directory.goRoot();
  }, [directory, explorerTabs]);

  const handleHistoryBack = useCallback(() => {
    const targetPath = explorerTabs.stepHistory(-1);
    if (!targetPath) return;
    setIsEditingAddress(false);
    setAddressError(null);
    void directory.loadPath(targetPath, {
      direction: 'out',
      clearFilter: true,
      clearSelection: true,
    });
  }, [directory, explorerTabs]);

  const handleHistoryForward = useCallback(() => {
    const targetPath = explorerTabs.stepHistory(1);
    if (!targetPath) return;
    setIsEditingAddress(false);
    setAddressError(null);
    void directory.loadPath(targetPath, {
      direction: 'in',
      clearFilter: true,
      clearSelection: true,
    });
  }, [directory, explorerTabs]);

  const handleSelectTab = useCallback(
    (tabId: string) => {
      const target = explorerTabs.tabs.find((t) => t.id === tabId);
      if (!target || target.id === explorerTabs.activeTabId) return;
      setIsEditingAddress(false);
      setAddressError(null);
      explorerTabs.selectTab(tabId);
      void directory.loadPath(target.path, {
        direction: 'none',
        focusPath: target.pendingFocus,
        clearFilter: true,
        clearSelection: true,
      });
    },
    [directory, explorerTabs]
  );

  const handleOpenNewTab = useCallback(
    (initialPath: string = THIS_PC_PATH, title?: string) => {
      setIsEditingAddress(false);
      setAddressError(null);
      explorerTabs.openNewTab(initialPath, title);
      void directory.loadPath(initialPath, {
        direction: 'in',
        clearFilter: true,
        clearSelection: true,
      });
    },
    [directory, explorerTabs]
  );

  /** Folders opened from Windows while this window is running: one new tab each. */
  const handleLaunchTargets = useCallback(
    (incoming: LaunchTarget[]) => {
      for (const { path, focusPath, reveal } of incoming) {
        if (reveal && path === directory.currentPath) void directory.refresh(focusPath);
      }
      const targets = incoming.filter((target) => !target.reveal);
      const last = targets[targets.length - 1];
      if (!last) return;
      // Win+E while already at "This PC" only needs to bring the window forward.
      if (targets.length === 1 && last.path === THIS_PC_PATH && directory.currentPath === THIS_PC_PATH) {
        return;
      }
      setIsEditingAddress(false);
      setAddressError(null);
      for (const target of targets) {
        explorerTabs.openNewTab(target.path, undefined, target.focusPath);
      }
      void directory.loadPath(last.path, {
        direction: 'in',
        focusPath: last.focusPath,
        clearFilter: true,
        clearSelection: true,
      });
    },
    [directory, explorerTabs]
  );

  const handleLaunchTargetsRef = useRef(handleLaunchTargets);
  handleLaunchTargetsRef.current = handleLaunchTargets;
  useEffect(() => listenForLaunchTargets((targets) => handleLaunchTargetsRef.current(targets)), []);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      if (explorerTabs.tabs.length <= 1) return;
      const idx = explorerTabs.tabs.findIndex((t) => t.id === tabId);
      const remaining = explorerTabs.tabs.filter((t) => t.id !== tabId);
      const nextActive =
        tabId === explorerTabs.activeTabId
          ? remaining[Math.min(idx, remaining.length - 1)]
          : null;
      explorerTabs.closeTab(tabId);
      if (nextActive) {
        setIsEditingAddress(false);
        setAddressError(null);
        void directory.loadPath(nextActive.path, {
          direction: 'none',
          clearFilter: true,
          clearSelection: true,
        });
      }
    },
    [directory, explorerTabs]
  );

  const handleCycleTab = useCallback(
    (delta: 1 | -1) => {
      const target = explorerTabs.cycleTab(delta);
      if (!target) return;
      setIsEditingAddress(false);
      setAddressError(null);
      void directory.loadPath(target.path, {
        direction: 'none',
        clearFilter: true,
        clearSelection: true,
      });
    },
    [directory, explorerTabs]
  );

  const handleRefresh = useCallback(() => {
    thumbCacheRef.current.clear();
    void directory.refresh();
  }, [directory]);

  const handleResetAllSettings = useCallback(async () => {
    try {
      const reset = await bubbleApi.resetSettings();
      setSettings(reset);
      settingsRef.current = reset;
      showToast('info', 'Settings reset to defaults.');
      void scanIdes();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not reset settings.');
    }
  }, [showToast, scanIdes]);

  const handleCopyText = useCallback(
    async (text: string, label = 'Copied to clipboard') => {
      try {
        const res = await bubbleApi.writeClipboardText(text);
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).catch(() => {});
        }
        if (res.ok) {
          showToast('success', label);
        } else {
          showToast('error', res.error ?? 'Could not copy to clipboard.');
        }
      } catch {
        if (navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(text);
            showToast('success', label);
            return;
          } catch {
            // Fall through to error toast
          }
        }
        showToast('error', 'Could not copy to clipboard.');
      }
    },
    [showToast]
  );

  const handleOpenItem = useCallback(
    async (item: FsItem | null) => {
      if (!item) return;
      if (item.kind === 'folder' || item.kind === 'drive') {
        navigateAndRecord(item.path, 'in');
        return;
      }
      const res = await bubbleApi.openFile(item.path);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not open file.');
      } else if (res.navigateTo) {
        navigateAndRecord(res.navigateTo, 'in');
      }
    },
    [navigateAndRecord, showToast]
  );

  const handleOpenInIde = useCallback(
    async (forceCurrent = false, explicitTarget?: FsItem | null) => {
      let targetPath = '';
      let targetLabel = '';

      if (explicitTarget) {
        if (explicitTarget.kind === 'folder' || explicitTarget.kind === 'drive') {
          targetPath = explicitTarget.path;
          targetLabel = explicitTarget.name;
        } else if (directory.currentPath !== THIS_PC_PATH) {
          targetPath = directory.currentPath;
          targetLabel = directory.listing.displayName;
        }
      } else if (forceCurrent || settings.shiftEnterTarget === 'current') {
        if (directory.currentPath === THIS_PC_PATH) {
          showToast('info', 'Navigate into a drive or folder first.');
          return;
        }
        targetPath = directory.currentPath;
        targetLabel = directory.listing.displayName;
      } else {
        const focused = directory.selectedItem;
        if (focused && (focused.kind === 'folder' || focused.kind === 'drive')) {
          targetPath = focused.path;
          targetLabel = focused.name;
        } else if (directory.currentPath !== THIS_PC_PATH) {
          targetPath = directory.currentPath;
          targetLabel = directory.listing.displayName;
        }
      }

      if (!targetPath) {
        showToast('info', 'Select a drive or folder to open in your IDE.');
        return;
      }

      const ideName = activeIde?.name ?? 'IDE';
      const result = await bubbleApi.openInIde(settings.selectedIdeId, targetPath);
      if (result.ok) {
        showToast('success', `Opening "${targetLabel}" in ${ideName}`);
        if (settings.minimizeOnIdeOpen) {
          window.setTimeout(() => {
            void bubbleApi.minimizeWindow();
          }, 220);
        }
      } else {
        showToast('error', result.error ?? `Failed to launch ${ideName}.`);
      }
    },
    [
      activeIde,
      directory.currentPath,
      directory.listing.displayName,
      directory.selectedItem,
      settings.minimizeOnIdeOpen,
      settings.selectedIdeId,
      settings.shiftEnterTarget,
      showToast,
    ]
  );

  const handleOpenTerminal = useCallback(
    async (explicitPath?: string) => {
      let targetPath = explicitPath;
      if (!targetPath) {
        const focused = directory.selectedItem;
        if (focused && (focused.kind === 'folder' || focused.kind === 'drive')) {
          targetPath = focused.path;
        } else if (directory.currentPath !== THIS_PC_PATH) {
          targetPath = directory.currentPath;
        }
      }
      if (!targetPath || targetPath === THIS_PC_PATH) {
        showToast('info', 'Navigate into a folder or select one to open a terminal.');
        return;
      }
      const res = await bubbleApi.openTerminal(targetPath);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not open terminal.');
      }
    },
    [directory.currentPath, directory.selectedItem, showToast]
  );

  const handleRevealInExplorer = useCallback(
    async (explicitPath?: string) => {
      const target =
        explicitPath ??
        directory.selectedItem?.path ??
        (directory.currentPath !== THIS_PC_PATH ? directory.currentPath : null);
      if (!target || target === THIS_PC_PATH) {
        showToast('info', 'Select a drive or folder to reveal.');
        return;
      }
      const res = await bubbleApi.revealInExplorer(target);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not reveal item in File Explorer.');
      }
    },
    [directory.currentPath, directory.selectedItem, showToast]
  );

  const handleOpenWithDialog = useCallback(
    async (item: FsItem) => {
      const res = await bubbleApi.openWithDialog(item.path);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not open file chooser.');
      }
    },
    [showToast]
  );

  const [isRecycleBinOpen, setIsRecycleBinOpen] = useState(false);

  const handleOpenRecycleBinInWindows = useCallback(async () => {
    setIsRecycleBinOpen(false);
    const res = await bubbleApi.openRecycleBin();
    if (!res.ok) showToast('error', res.error ?? 'Could not open Recycle Bin.');
  }, [showToast]);

  const handleDriveCommand = useCallback(
    async (command: DriveCommand, target: string, name = '', label?: string) => {
      const res = await bubbleApi.runDriveCommand(command, target, label);
      if (res.error) showToast('error', res.error);
      else if (res.ok && command === 'eject') {
        showToast('success', `${name} can be unplugged now`);
        if (directory.currentPath.toLowerCase().startsWith(target.toLowerCase())) {
          navigateAndRecord(THIS_PC_PATH, 'out');
        }
      }
    },
    [directory.currentPath, navigateAndRecord, showToast]
  );

  const handleSignIn = useCallback(async () => {
    const res = await bubbleApi.connectShare(directory.currentPath);
    if (res.ok) void directory.refresh();
    else if (res.error) showToast('error', res.error);
  }, [directory, showToast]);

  const handleCloudPinned = useCallback(
    async (targets: FsItem[], pinned: boolean) => {
      const res = await bubbleApi.setCloudPinned(
        targets.map((target) => target.path),
        pinned
      );
      if (!res.ok) showToast('error', res.error ?? 'Could not change this.');
      void directory.refresh();
    },
    [directory, showToast]
  );

  const handleTogglePinFolder = useCallback(
    (folderPath: string, label?: string) => {
      if (folderPath === THIS_PC_PATH) return;
      const key = normalizePathKey(folderPath);
      const exists = settings.pinnedFolders.some((f) => normalizePathKey(f.path) === key);
      const nextPinned = exists
        ? settings.pinnedFolders.filter((f) => normalizePathKey(f.path) !== key)
        : [
            ...settings.pinnedFolders,
            { label: label ?? (folderPath.split(/[\\/]/).filter(Boolean).pop() || folderPath), path: folderPath },
          ];
      void handleUpdateSettings({ ...settings, pinnedFolders: nextPinned });
      showToast('info', exists ? 'Removed from pinned folders.' : 'Pinned to Quick Access.');
    },
    [handleUpdateSettings, settings, showToast]
  );

  const handleAddressSubmit = useCallback(
    async (rawPath: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) {
        setIsEditingAddress(false);
        setAddressError(null);
        return;
      }
      const res = await bubbleApi.resolvePathInput(trimmed);
      if (!res.ok) {
        setAddressError(res.error ?? 'Path does not exist.');
        return;
      }
      setIsEditingAddress(false);
      setAddressError(null);
      if (res.filePath) {
        const opened = await bubbleApi.openFile(res.filePath);
        if (opened.navigateTo) navigateAndRecord(opened.navigateTo, 'in');
        else if (!opened.ok) showToast('error', opened.error ?? 'Could not open this file.');
        return;
      }
      // Without a path, Windows has opened it.
      if (!res.path) return;
      const isRootOrAncestor =
        res.path === THIS_PC_PATH ||
        directory.currentPath.toLowerCase().startsWith(res.path.toLowerCase());
      navigateAndRecord(res.path, isRootOrAncestor ? 'out' : 'in');
    },
    [directory.currentPath, navigateAndRecord, showToast]
  );

  // Transfer helper (copy/move) with conflict modal fallback
  const syncClipboard = useCallback(async (): Promise<ClipboardFiles | null> => {
    try {
      const current = await bubbleApi.readClipboardFiles();
      setClipboard(current);
      return current;
    } catch {
      setClipboard(null);
      return null;
    }
  }, []);

  // Other programs change the clipboard while this window is in the background.
  useEffect(() => {
    const refresh = (): void => void syncClipboard();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [syncClipboard]);

  const executeTransfer = useCallback(
    async (
      operation: 'copy' | 'move',
      sourcePaths: string[],
      destDir: string,
      policy: ConflictPolicy,
      cutToken?: number,
      resolutions?: ConflictResolutions
    ) => {
      if (sourcePaths.length === 0 || !destDir || isVirtualPath(destDir)) return;
      try {
        const res =
          operation === 'copy'
            ? await bubbleApi.copyItems(sourcePaths, destDir, policy, resolutions)
            : await bubbleApi.moveItems(sourcePaths, destDir, policy, resolutions);

        if (res.conflicts && res.conflicts.length > 0) {
          setConflictState({
            conflicts: res.conflicts,
            operation,
            sourcePaths,
            destDir,
            cutToken,
          });
          return;
        }

        const count = res.createdPaths.length;
        const verb = operation === 'copy' ? 'Copy' : 'Move';
        pushUndo(`${verb} ${pluralize(Math.max(count, 1), 'item')}`, res.undoRecord);
        if (res.elevated && res.ok) pushUndo(`${verb} as administrator`, { kind: 'irreversible' });

        if (!res.ok) {
          const stopped = operation === 'copy' ? 'Copying stopped.' : 'Moving stopped.';
          const undoHint = res.undoRecord ? ' Ctrl+Z undoes what was finished.' : '';
          if (res.cancelled) showToast('info', `${stopped}${undoHint}`);
          else showToast('error', res.error ?? `Failed to ${operation} items.`);
          // Part of the batch may have gone through before the failure.
          if (res.undoRecord || res.elevated) {
            invalidateThumbsForPaths(sourcePaths);
            void directory.refresh();
          }
          return;
        }

        if (count > 0) {
          showToast(
            'success',
            `${operation === 'copy' ? 'Copied' : 'Moved'} ${pluralize(count, 'item')}${
              res.skippedCount ? `, skipped ${res.skippedCount}` : ''
            }`
          );
        } else {
          showToast('info', 'No items changed.');
        }

        if (cutToken !== undefined) {
          await bubbleApi.clearClipboardFiles(cutToken).catch(() => {});
          void syncClipboard();
        }
        invalidateThumbsForPaths(sourcePaths);
        const focusHint =
          normalizePathKey(destDir) === normalizePathKey(directory.currentPath)
            ? (res.createdPaths[0] ?? undefined)
            : undefined;
        void directory.refresh(focusHint);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : `Failed to ${operation} items.`);
      }
    },
    [directory, invalidateThumbsForPaths, pushUndo, showToast, syncClipboard]
  );

  const handleCopyToClipboard = useCallback(
    async (targetsOverride?: FsItem[]) => {
      const targets = targetsOverride ?? getEffectiveTargets();
      const paths = targets.filter((t) => t.kind !== 'drive').map((t) => t.path);
      if (paths.length === 0) {
        showToast('info', 'Select a file or folder to copy.');
        return;
      }
      try {
        setClipboard(await bubbleApi.writeClipboardFiles(paths, 'copy'));
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not copy.');
        return;
      }
      showToast('info', `Copied ${pluralize(paths.length, 'item')} to clipboard`);
    },
    [getEffectiveTargets, showToast]
  );

  const handleCutToClipboard = useCallback(
    async (targetsOverride?: FsItem[]) => {
      const targets = targetsOverride ?? getEffectiveTargets();
      const paths = targets.filter((t) => t.kind !== 'drive').map((t) => t.path);
      if (paths.length === 0) {
        showToast('info', 'Select a file or folder to cut.');
        return;
      }
      try {
        setClipboard(await bubbleApi.writeClipboardFiles(paths, 'cut'));
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not cut.');
        return;
      }
      showToast('info', `Cut ${pluralize(paths.length, 'item')} — paste to move`);
    },
    [getEffectiveTargets, showToast]
  );

  const handlePaste = useCallback(
    async (destOverride?: string) => {
      const destDir = destOverride ?? directory.currentPath;
      if (isVirtualPath(destDir)) {
        showToast('info', 'Navigate into a drive or folder to paste.');
        return;
      }
      // Read again: another program may have copied something since.
      const current = await syncClipboard();
      if (current?.hasImage) {
        const res = await bubbleApi.pasteClipboardImage(destDir);
        pushUndo('Paste image', res.undoRecord);
        if (!res.ok) {
          showToast('error', res.error ?? 'Could not paste the image.');
          return;
        }
        showToast('success', 'Saved the copied image as a file');
        void directory.refresh(res.createdPaths[0]);
        return;
      }
      if (!current || current.paths.length === 0) {
        showToast('info', 'There are no files on the clipboard.');
        return;
      }
      const isCut = current.mode === 'cut';
      await executeTransfer(
        isCut ? 'move' : 'copy',
        current.paths,
        destDir,
        'ask',
        isCut ? current.token : undefined
      );
    },
    [directory, executeTransfer, pushUndo, showToast, syncClipboard]
  );

  const handleDuplicate = useCallback(
    async (targetsOverride?: FsItem[]) => {
      const targets = targetsOverride ?? getEffectiveTargets();
      const paths = targets.filter((t) => t.kind !== 'drive').map((t) => t.path);
      if (paths.length === 0) {
        showToast('info', 'Select a file or folder to duplicate.');
        return;
      }
      const res = await bubbleApi.duplicateItems(paths);
      pushUndo(`Duplicate ${pluralize(res.createdPaths.length, 'item')}`, res.undoRecord);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not duplicate items.');
        if (res.undoRecord) void directory.refresh();
        return;
      }
      showToast('success', `Duplicated ${pluralize(res.createdPaths.length, 'item')}`);
      void directory.refresh(res.createdPaths[0] ?? undefined);
    },
    [directory, getEffectiveTargets, pushUndo, showToast]
  );

  const [adminPrompt, setAdminPrompt] = useState<{
    action: string;
    request: ElevatedRequest;
    created?: string;
  } | null>(null);

  const handleConfirmAdmin = useCallback(async () => {
    if (!adminPrompt) return;
    const { action, request, created } = adminPrompt;
    setAdminPrompt(null);
    const res = await bubbleApi.runElevated(request);
    if (res.cancelled) return;
    if (!res.ok) {
      showToast('error', res.error ?? 'Windows could not do this.');
      return;
    }
    invalidateThumbsForPaths(request.paths);
    pushUndo(`${action} (administrator)`, { kind: 'irreversible' });
    void directory.refresh(created ?? null);
  }, [adminPrompt, directory, invalidateThumbsForPaths, pushUndo, showToast]);

  const handleTrash = useCallback(
    async (targetsOverride?: FsItem[]) => {
      const targets = targetsOverride ?? getEffectiveTargets();
      const paths = targets.filter((t) => t.kind !== 'drive').map((t) => t.path);
      if (paths.length === 0) {
        showToast('info', 'Select a file or folder to move to Recycle Bin.');
        return;
      }
      const res = await bubbleApi.trashItems(paths);
      pushUndo(`Delete ${pluralize(paths.length, 'item')}`, res.undoRecord);
      if (res.notRecyclable) {
        const blocked = new Set(res.notRecyclable);
        setDeleteConfirmItems(targets.filter((target) => blocked.has(target.path)));
        setDeleteIsUnrecyclable(true);
        if (res.undoRecord) void directory.refresh(null);
        if (res.ok) return;
      }
      if (res.needsAdmin) {
        const gone = new Set(
          res.undoRecord?.kind === 'trash' ? res.undoRecord.items.map((i) => i.originalPath) : []
        );
        const left = paths.filter((p) => !gone.has(p));
        setAdminPrompt({
          action: `delete ${pluralize(left.length, 'item')}`,
          request: { operation: 'delete', paths: left },
        });
        if (res.undoRecord) void directory.refresh(null);
        return;
      }
      if (res.cancelled && res.ok) {
        if (res.undoRecord) void directory.refresh(null);
        return;
      }
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not move items to Recycle Bin.');
        if (res.undoRecord) void directory.refresh(null);
        return;
      }
      invalidateThumbsForPaths(paths);
      directory.clearSelection();
      showToast('success', `Moved ${pluralize(paths.length, 'item')} to Recycle Bin`);
      void directory.refresh(null);
    },
    [directory, getEffectiveTargets, invalidateThumbsForPaths, pushUndo, showToast]
  );

  const handleConfirmPermanentDelete = useCallback(async () => {
    if (!deleteConfirmItems || deleteConfirmItems.length === 0) return;
    const paths = deleteConfirmItems.map((item) => item.path);
    setDeleteConfirmItems(null);
    const res = await bubbleApi.deleteItemsPermanent(paths);
    // Without this entry, Ctrl+Z would silently undo whatever came before the delete.
    pushUndo(`Permanently delete ${pluralize(paths.length, 'item')}`, { kind: 'irreversible' });
    if (!res.ok) {
      showToast('error', res.error ?? 'Could not delete items.');
      void directory.refresh();
      return;
    }
    invalidateThumbsForPaths(paths);
    directory.clearSelection();
    showToast('success', `Permanently deleted ${pluralize(paths.length, 'item')}`);
    void directory.refresh(null);
  }, [deleteConfirmItems, directory, invalidateThumbsForPaths, pushUndo, showToast]);

  const handleCreateSubmit = useCallback(
    async (name: string, templateContent?: string) => {
      if (!createDialog || isVirtualPath(directory.currentPath)) return;
      const mode = createDialog.mode;
      const res =
        mode === 'folder'
          ? await bubbleApi.createFolder(directory.currentPath, name)
          : await bubbleApi.createFile(directory.currentPath, name, templateContent);
      if (res.needsAdmin && mode === 'folder') {
        setCreateDialog(null);
        setAdminPrompt({
          action: `create “${name}”`,
          request: { operation: 'newFolder', paths: [directory.currentPath], name },
        });
        return;
      }
      if (!res.ok) {
        showToast('error', res.error ?? `Could not create ${mode}.`);
        return;
      }
      setCreateDialog(null);
      pushUndo(`Create ${name}`, res.undoRecord);
      showToast('success', `Created ${mode} "${name}"`);
      void directory.refresh(res.createdPaths[0] ?? undefined);
    },
    [createDialog, directory, pushUndo, showToast]
  );

  const handleRenameSubmit = useCallback(
    async (newName: string) => {
      if (!renameTarget) return;
      const oldPath = renameTarget.path;
      if (renameTarget.kind === 'drive') {
        setRenameTarget(null);
        void handleDriveCommand('rename', oldPath, renameTarget.name, newName);
        return;
      }
      const res = await bubbleApi.renameItem(oldPath, newName);
      if (res.needsAdmin) {
        setRenameTarget(null);
        setAdminPrompt({
          action: `rename “${renameTarget.name}”`,
          request: { operation: 'rename', paths: [oldPath], name: newName },
        });
        return;
      }
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not rename item.');
        return;
      }
      setRenameTarget(null);
      invalidateThumbsForPaths([oldPath]);
      pushUndo(`Rename ${renameTarget.name}`, res.undoRecord);
      showToast('success', `Renamed to "${newName}"`);
      void directory.refresh(res.createdPaths[0] ?? undefined);
    },
    [directory, handleDriveCommand, invalidateThumbsForPaths, pushUndo, renameTarget, showToast]
  );

  const [openArchive, setOpenArchive] = useState<FsItem | null>(null);

  const handleCompressZip = useCallback(
    async (targetsOverride?: FsItem[]) => {
      const targets = targetsOverride ?? getEffectiveTargets();
      const paths = targets.filter((t) => t.kind !== 'drive').map((t) => t.path);
      if (paths.length === 0) {
        showToast('info', 'Select files or folders to compress.');
        return;
      }
      showToast('info', 'Compressing to ZIP…');
      const res = await bubbleApi.compressToZip(paths);
      if (res.cancelled) {
        showToast('info', 'Compression cancelled.');
        return;
      }
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not create ZIP archive.');
        return;
      }
      pushUndo('Compress to ZIP', res.undoRecord);
      showToast('success', 'Created ZIP archive.');
      void directory.refresh(res.createdPaths[0] ?? undefined);
    },
    [directory, getEffectiveTargets, pushUndo, showToast]
  );

  const handleExtractZip = useCallback(
    async (item: FsItem, only?: string[]) => {
      setOpenArchive(null);
      showToast('info', `Extracting "${item.name}"…`);
      const res = await bubbleApi.extractZip(item.path, undefined, only);
      if (res.cancelled) {
        showToast('info', 'Extraction cancelled.');
        return;
      }
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not extract ZIP archive.');
        return;
      }
      pushUndo(`Extract ${item.name}`, res.undoRecord);
      showToast('success', `Extracted "${item.name}"`);
      void directory.refresh(res.createdPaths[0] ?? undefined);
    },
    [directory, pushUndo, showToast]
  );

  const handleUndo = useCallback(async () => {
    if (undoStack.length === 0) {
      showToast('info', 'Nothing to undo.');
      return;
    }
    const [top] = undoStack;
    // Take the entry off first, so pressing Ctrl+Z twice quickly can't run the same undo twice.
    setUndoStack((prev) => prev.filter((entry) => entry !== top));
    const res = await bubbleApi.undoOperation(top.record);
    if (!res.ok) {
      const { remainingRecord } = res;
      if (remainingRecord) {
        setUndoStack((prev) => [{ label: top.label, record: remainingRecord }, ...prev]);
      }
      showToast('error', res.error ?? 'Undo failed.');
      void directory.refresh();
      return;
    }
    showToast('success', `Undid: ${top.label}`);
    void directory.refresh();
  }, [directory, showToast, undoStack]);

  const handleOpenProperties = useCallback(
    async (targetItem?: FsItem | null) => {
      const item: FsItem | null =
        targetItem ??
        directory.selectedItem ??
        (directory.currentPath !== THIS_PC_PATH
          ? {
              name: directory.listing.displayName,
              path: directory.currentPath,
              kind: 'folder',
            }
          : null);
      if (!item || item.path === THIS_PC_PATH) {
        showToast('info', 'Select an item to view properties.');
        return;
      }

      const reqId = ++propsReqRef.current;
      setPropertiesState({
        item,
        properties: null,
        loading: true,
        checksum: null,
        checksumLoading: false,
      });

      const res = await bubbleApi.getItemProperties(item.path);
      if (reqId !== propsReqRef.current) return;
      if (!res.ok || !res.properties) {
        setPropertiesState((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: res.error ?? 'Could not load properties.',
              }
            : null
        );
        return;
      }
      setPropertiesState((prev) =>
        prev ? { ...prev, loading: false, properties: res.properties ?? null } : null
      );
    },
    [directory.currentPath, directory.listing.displayName, directory.selectedItem, showToast]
  );

  const handleComputeChecksum = useCallback(async () => {
    if (!propertiesState) return;
    const filePath = propertiesState.item.path;
    const reqId = propsReqRef.current;
    setPropertiesState((prev) => (prev ? { ...prev, checksumLoading: true } : null));
    const res = await bubbleApi.computeChecksum(filePath);
    if (reqId !== propsReqRef.current) return;
    if (!res.ok || !res.sha256) {
      setPropertiesState((prev) =>
        prev
          ? {
              ...prev,
              checksumLoading: false,
              error: res.error ?? 'Checksum calculation failed.',
            }
          : null
      );
      return;
    }
    setPropertiesState((prev) =>
      prev ? { ...prev, checksumLoading: false, checksum: res.sha256 ?? null } : null
    );
  }, [propertiesState]);

  const handleToggleReadOnly = useCallback(
    async (next: boolean) => {
      if (!propertiesState) return;
      const res = await bubbleApi.setReadOnly(propertiesState.item.path, next);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not update read-only attribute.');
        return;
      }
      setPropertiesState((prev) =>
        prev && prev.properties
          ? { ...prev, properties: { ...prev.properties, isReadOnly: next } }
          : prev
      );
      showToast('success', next ? 'Marked read-only.' : 'Removed read-only attribute.');
      void directory.refresh();
    },
    [directory, propertiesState, showToast]
  );

  const search = useDeepSearch({
    rootPath: directory.currentPath,
    showHidden: settings.showHidden,
    foldersOnly: settings.foldersOnly,
  });

  const handleOpenSearchLocation = useCallback(
    (item: FsItem) => {
      search.close();
      const parentDir = getParentDirectoryPath(item.path);
      navigateAndRecord(parentDir, 'in', item.path);
    },
    [navigateAndRecord, search.close]
  );

  const handleChangeSort = useCallback(
    (field: SortField, direction?: 'asc' | 'desc') => {
      const nextDirection =
        direction ??
        (folderView.sortBy === field
          ? folderView.sortDirection === 'asc'
            ? 'desc'
            : 'asc'
          : field === 'modified' || field === 'created' || field === 'size'
            ? 'desc'
            : 'asc');
      const sort = { sortBy: field, sortDirection: nextDirection };
      void handleUpdateSettings(
        settings.rememberFolderViews
          ? withFolderView(settingsRef.current, directory.currentPath, { ...folderView, ...sort })
          : { ...settingsRef.current, ...sort }
      );
    },
    [directory.currentPath, folderView, handleUpdateSettings, settings.rememberFolderViews]
  );

  const handleDropItems = useCallback(
    async ({ paths, contents, mode }: DropRequest, destPath: string) => {
      if (paths.length > 0) {
        await executeTransfer(mode === 'copy' ? 'copy' : 'move', paths, destPath, 'ask');
      }
      for (const file of contents) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await bubbleApi.saveNewFile(destPath, file.name || 'Dropped file', bytes);
        pushUndo('Drop file', res.undoRecord);
        if (!res.ok) {
          showToast('error', res.error ?? `Could not save "${file.name}".`);
          return;
        }
        void directory.refresh(res.createdPaths[0]);
      }
    },
    [directory, executeTransfer, pushUndo, showToast]
  );

  // Electron would replace the whole app with a file that is dropped outside every target.
  useEffect(() => {
    const ignore = (e: DragEvent): void => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', ignore);
    window.addEventListener('drop', ignore);
    return () => {
      window.removeEventListener('dragover', ignore);
      window.removeEventListener('drop', ignore);
    };
  }, []);

  /** Opens the real Windows menu. Commands that belong to the app come back to be run here. */
  const handleShowShellMenu = useCallback(
    async (targets: FsItem[]) => {
      const isBackground = targets.length === 0;
      if (isBackground && isVirtualPath(directory.currentPath)) return;
      const paths = isBackground ? [directory.currentPath] : targets.map((t) => t.path);
      const res = await bubbleApi.showShellMenu(paths, isBackground);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not open the Windows menu.');
        return;
      }
      const [first] = targets;
      switch (res.verb) {
        case undefined:
          // Another program may have changed something, such as an extracted archive.
          void directory.refresh();
          break;
        case 'cut':
          void handleCutToClipboard(targets);
          break;
        case 'copy':
          void handleCopyToClipboard(targets);
          break;
        case 'paste':
          void handlePaste(isBackground ? undefined : first.path);
          break;
        case 'delete':
          void handleTrash(targets);
          break;
        case 'rename':
          if (first) setRenameTarget(first);
          break;
        case 'refresh':
          handleRefresh();
          break;
        case 'opennewwindow':
        case 'opennewprocess':
          void bubbleApi.openNewWindow(paths[0]);
          break;
        case 'opennewtab':
          handleOpenNewTab(paths[0]);
          break;
        default:
          if (first) void handleOpenItem(first);
      }
    },
    [
      directory,
      handleCopyToClipboard,
      handleCutToClipboard,
      handleOpenItem,
      handleOpenNewTab,
      handlePaste,
      handleRefresh,
      handleTrash,
      showToast,
    ]
  );

  const handleShellVerb = useCallback(
    async (paths: string[], verb: ShellVerb) => {
      const res = await bubbleApi.runShellVerb(paths, verb);
      if (!res.ok) showToast('error', res.error ?? 'Windows could not run this command.');
    },
    [showToast]
  );

  const handleCreateShortcut = useCallback(
    async (targets: FsItem[]) => {
      const res = await bubbleApi.createShortcuts(targets.map((t) => t.path));
      pushUndo('Create shortcut', res.undoRecord);
      if (!res.ok) showToast('error', res.error ?? 'Could not create a shortcut.');
      if (res.createdPaths.length > 0) void directory.refresh(res.createdPaths[0]);
    },
    [directory, pushUndo, showToast]
  );

  // Context menu builders
  const openItemContextMenu = useCallback(
    (item: FsItem, index: number, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (index >= 0 && !directory.selectedPaths.has(item.path)) {
        directory.setSelectedPaths(new Set([item.path]));
        directory.selectIndex(index);
      }
      const targets =
        directory.selectedPaths.has(item.path) && selectedItems.length > 0
          ? selectedItems
          : [item];
      const isDrive = item.kind === 'drive';
      // Drives, network computers and shared folders can't be changed like files.
      const isFixed = isDrive || isVirtualPath(item.path) || SHARE_ROOT.test(item.path);
      const isFolder = item.kind === 'folder' || isDrive;
      const isArchive = item.kind === 'file' && ARCHIVE_EXTENSION.test(item.name);
      const single = targets.length === 1;
      const kb = settings.keybinds;

      const entries: ContextMenuEntry[] = [
        {
          type: 'item',
          id: 'open',
          label: isFolder ? 'Open' : 'Open File',
          icon: <FolderOpen size={14} />,
          shortcut: firstKey(isFolder ? kb.openFolder : kb.openFile),
          onSelect: () => void handleOpenItem(item),
        },
        ...(isFolder
          ? [
              {
                type: 'item' as const,
                id: 'open-new-tab',
                label: 'Open in New Tab',
                icon: <Plus size={14} />,
                onSelect: () => handleOpenNewTab(item.path, item.name),
              },
              {
                type: 'item' as const,
                id: 'open-new-window',
                label: 'Open in New Window',
                icon: <AppWindow size={14} />,
                onSelect: () => void bubbleApi.openNewWindow(item.path),
              },
              {
                type: 'item' as const,
                id: 'open-ide',
                label: `Open in ${activeIde?.name ?? 'IDE'}`,
                icon: <Code2 size={14} />,
                shortcut: firstKey(kb.openInIde),
                onSelect: () => void handleOpenInIde(false, item),
              },
              {
                type: 'item' as const,
                id: 'open-terminal',
                label: 'Open Terminal Here',
                icon: <Terminal size={14} />,
                shortcut: firstKey(kb.openTerminal),
                onSelect: () => void handleOpenTerminal(item.path),
              },
            ]
          : [
              {
                type: 'item' as const,
                id: 'open-with',
                label: 'Open With…',
                icon: <ExternalLink size={14} />,
                onSelect: () => void handleOpenWithDialog(item),
              },
            ]),
        {
          type: 'item',
          id: 'reveal',
          label: 'Reveal in File Explorer',
          icon: <ExternalLink size={14} />,
          shortcut: firstKey(kb.openInExplorer),
          onSelect: () => void handleRevealInExplorer(item.path),
        },
        ...(isWindowsApp && single && item.kind === 'file'
          ? [
              ...(PRINTABLE_EXTS.has(getNormalizedExt(item.extension))
                ? [
                    {
                      type: 'item' as const,
                      id: 'print',
                      label: 'Print',
                      icon: <Printer size={14} />,
                      onSelect: () => void handleShellVerb([item.path], 'print'),
                    },
                  ]
                : []),
              ...(PROGRAM_EXTS.has(getNormalizedExt(item.extension))
                ? [
                    {
                      type: 'item' as const,
                      id: 'run-as-admin',
                      label: 'Run as Administrator',
                      icon: <Shield size={14} />,
                      onSelect: () => void handleShellVerb([item.path], 'runas'),
                    },
                  ]
                : []),
            ]
          : []),
        ...(isDrive && isWindowsApp && single
          ? [
              { type: 'separator' as const, id: 'sep-drive' },
              ...(item.driveMeta?.isEjectable
                ? [
                    {
                      type: 'item' as const,
                      id: 'eject',
                      label: 'Eject',
                      icon: <Unplug size={14} />,
                      onSelect: () => void handleDriveCommand('eject', item.path, item.name),
                    },
                  ]
                : []),
              item.driveMeta?.isNetwork
                ? {
                    type: 'item' as const,
                    id: 'disconnect',
                    label: 'Disconnect Network Drive',
                    icon: <Unplug size={14} />,
                    onSelect: () => void handleDriveCommand('disconnect', item.path, item.name),
                  }
                : {
                    type: 'item' as const,
                    id: 'format',
                    label: 'Format…',
                    icon: <HardDrive size={14} />,
                    danger: true,
                    onSelect: () => void handleDriveCommand('format', item.path, item.name),
                  },
            ]
          : []),
        ...(isWindowsApp && single && SHARE_ROOT.test(item.path)
          ? [
              {
                type: 'item' as const,
                id: 'map-drive',
                label: 'Map Network Drive…',
                icon: <Network size={14} />,
                onSelect: () =>
                  void handleDriveCommand('map', item.path.replace(/\\$/, ''), item.name),
              },
            ]
          : []),
        ...(isWindowsApp && targets.some((target) => target.cloudStatus)
          ? [
              { type: 'separator' as const, id: 'sep-cloud' },
              {
                type: 'item' as const,
                id: 'cloud-pin',
                label: 'Always Keep on This Device',
                icon: <Pin size={14} />,
                active: targets.every((target) => target.cloudStatus === 'pinned'),
                onSelect: () => void handleCloudPinned(targets, true),
              },
              {
                type: 'item' as const,
                id: 'cloud-free',
                label: 'Free Up Space',
                icon: <Cloud size={14} />,
                disabled: targets.every((target) => target.cloudStatus === 'online'),
                disabledReason: 'This is only online already',
                onSelect: () => void handleCloudPinned(targets, false),
              },
            ]
          : []),
        { type: 'separator', id: 'sep-archive' },
        ...(isArchive && single
          ? [
              {
                type: 'item' as const,
                id: 'browse-archive',
                label: 'Browse Archive',
                icon: <FolderOpen size={14} />,
                onSelect: () => setOpenArchive(item),
              },
              {
                type: 'item' as const,
                id: 'extract-zip',
                label: 'Extract All Here',
                icon: <FileArchive size={14} />,
                onSelect: () => void handleExtractZip(item),
              },
            ]
          : []),
        {
          type: 'item',
          id: 'compress-zip',
          label: 'Compress to ZIP',
          icon: <Archive size={14} />,
          shortcut: firstKey(kb.compressZip),
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot archive an entire drive root' : undefined,
          onSelect: () => void handleCompressZip(targets),
        },
        { type: 'separator', id: 'sep-edit' },
        {
          type: 'item',
          id: 'cut',
          label: 'Cut',
          icon: <Scissors size={14} />,
          shortcut: firstKey(kb.cutItems),
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot cut a drive root' : undefined,
          onSelect: () => handleCutToClipboard(targets),
        },
        {
          type: 'item',
          id: 'copy',
          label: 'Copy',
          icon: <Copy size={14} />,
          shortcut: firstKey(kb.copyItems),
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot copy a drive root' : undefined,
          onSelect: () => handleCopyToClipboard(targets),
        },
        {
          type: 'item',
          id: 'duplicate',
          label: 'Duplicate',
          icon: <CopyPlus size={14} />,
          shortcut: firstKey(kb.duplicateItems),
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot duplicate a drive root' : undefined,
          onSelect: () => void handleDuplicate(targets),
        },
        {
          type: 'item',
          id: 'copy-path',
          label: single ? 'Copy Path' : `Copy ${targets.length} Paths`,
          icon: <Clipboard size={14} />,
          shortcut: firstKey(kb.copyPath),
          onSelect: () =>
            void handleCopyText(targets.map((t) => t.path).join('\n'), 'Copied path'),
        },
        {
          type: 'item',
          id: 'create-shortcut',
          label: 'Create Shortcut',
          icon: <Link2 size={14} />,
          disabled: isFixed,
          disabledReason: isFixed ? 'Shortcuts to drives belong on the desktop' : undefined,
          onSelect: () => void handleCreateShortcut(targets),
        },
        { type: 'separator', id: 'sep-mutate' },
        {
          type: 'item',
          id: 'rename',
          label: 'Rename',
          icon: <Pencil size={14} />,
          shortcut: firstKey(kb.renameItem),
          disabled: !single || (isFixed && !canRenameDrive(item)),
          disabledReason: isFixed
            ? 'Cannot rename this drive'
            : !single
              ? 'Select a single item to rename'
              : undefined,
          onSelect: () => setRenameTarget(item),
        },
        {
          type: 'item',
          id: 'trash',
          label: 'Move to Recycle Bin',
          icon: <Trash2 size={14} />,
          shortcut: firstKey(kb.trashItems),
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot send a drive root to Recycle Bin' : undefined,
          onSelect: () => void handleTrash(targets),
        },
        {
          type: 'item',
          id: 'delete-perm',
          label: 'Delete Permanently',
          icon: <Trash2 size={14} />,
          shortcut: firstKey(kb.deletePermanent),
          danger: true,
          disabled: isFixed,
          disabledReason: isFixed ? 'Cannot delete a drive root' : undefined,
          onSelect: () => {
            setDeleteIsUnrecyclable(false);
            setDeleteConfirmItems(targets);
          },
        },
        { type: 'separator', id: 'sep-props' },
        {
          type: 'item',
          id: 'properties',
          label: 'Properties',
          icon: <Info size={14} />,
          shortcut: firstKey(kb.showProperties),
          onSelect: () => void handleOpenProperties(item),
        },
        ...(isWindowsApp
          ? [
              {
                type: 'item' as const,
                id: 'more-options',
                label: 'Show More Options',
                icon: <Ellipsis size={14} />,
                shortcut: firstKey(kb.showMoreOptions),
                onSelect: () => void handleShowShellMenu(targets),
              },
            ]
          : []),
      ];

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        ariaLabel: `Actions for ${item.name}`,
        entries,
      });
    },
    [
      activeIde,
      directory,
      handleCloudPinned,
      handleCompressZip,
      handleCopyText,
      handleDriveCommand,
      handleCopyToClipboard,
      handleCutToClipboard,
      handleDuplicate,
      handleExtractZip,
      handleOpenInIde,
      handleOpenItem,
      handleOpenNewTab,
      handleOpenProperties,
      handleOpenTerminal,
      handleOpenWithDialog,
      handleRevealInExplorer,
      handleTrash,
      selectedItems,
      settings.keybinds,
    ]
  );

  const openColumnsMenu = useCallback((x: number, y: number) => {
    const choose = (column: DetailsColumn): void => {
      const current = settingsRef.current;
      const shown = current.detailsColumns;
      void handleUpdateSettings({
        ...current,
        detailsColumns: shown.includes(column)
          ? shown.filter((entry) => entry !== column)
          : [...shown, column],
      });
    };
    setContextMenu({
      x,
      y,
      ariaLabel: 'Columns',
      entries: [
        { type: 'header', id: 'hdr-columns', label: 'Extra columns' },
        // Windows reads all of these except the creation date.
        ...DETAILS_COLUMNS.filter((column) => isWindowsApp || column === 'created').map(
          (column): ContextMenuEntry => {
            const isShown = settingsRef.current.detailsColumns.includes(column);
            return {
              type: 'item',
              id: `column-${column}`,
              label: DETAILS_COLUMN_LABELS[column],
              icon: isShown ? <Check size={14} /> : <span style={{ width: 14 }} />,
              active: isShown,
              onSelect: () => choose(column),
            };
          }
        ),
      ],
    });
  }, [handleUpdateSettings]);

  const openBackgroundContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const isRoot = isVirtualPath(directory.currentPath);
      const kb = settings.keybinds;
      const hasFilesToPaste = Boolean(clipboard && clipboard.paths.length > 0);
      const hasClipboard = hasFilesToPaste || Boolean(clipboard?.hasImage);

      const entries: ContextMenuEntry[] = [
        {
          type: 'item',
          id: 'new-folder',
          label: 'New Folder',
          icon: <FolderPlus size={14} />,
          shortcut: firstKey(kb.newFolder),
          disabled: isRoot,
          disabledReason: isRoot ? 'Open a drive or folder first' : undefined,
          onSelect: () => setCreateDialog({ mode: 'folder' }),
        },
        {
          type: 'item',
          id: 'new-file',
          label: 'New File',
          icon: <FilePlus size={14} />,
          shortcut: firstKey(kb.newFile),
          disabled: isRoot,
          disabledReason: isRoot ? 'Open a drive or folder first' : undefined,
          onSelect: () => setCreateDialog({ mode: 'file' }),
        },
        {
          type: 'item',
          id: 'paste',
          label: hasFilesToPaste
            ? `Paste ${pluralize(clipboard!.paths.length, 'item')}`
            : clipboard?.hasImage
              ? 'Paste Image as File'
              : 'Paste',
          icon: <ClipboardPaste size={14} />,
          shortcut: firstKey(kb.pasteItems),
          disabled: isRoot || !hasClipboard,
          disabledReason: isRoot
            ? 'Open a drive or folder to paste'
            : 'Clipboard is empty',
          onSelect: () => handlePaste(directory.currentPath),
        },
        { type: 'separator', id: 'sep-view' },
        { type: 'header', id: 'hdr-view', label: 'View Mode' },
        {
          type: 'item',
          id: 'view-orbit',
          label: 'Orbit',
          icon: <Orbit size={14} />,
          shortcut: firstKey(kb.viewOrbit),
          active: viewMode === 'orbit',
          onSelect: () => changeViewMode('orbit'),
        },
        {
          type: 'item',
          id: 'view-details',
          label: 'Details',
          icon: <List size={14} />,
          shortcut: firstKey(kb.viewDetails),
          active: viewMode === 'details',
          onSelect: () => changeViewMode('details'),
        },
        {
          type: 'item',
          id: 'view-grid',
          label: 'Grid',
          icon: <LayoutGrid size={14} />,
          shortcut: firstKey(kb.viewGrid),
          active: viewMode === 'grid',
          onSelect: () => changeViewMode('grid'),
        },
        {
          type: 'item',
          id: 'toggle-hidden',
          label: settings.showHidden ? 'Hide Hidden Items' : 'Show Hidden Items',
          icon: settings.showHidden ? <EyeOff size={14} /> : <Eye size={14} />,
          shortcut: firstKey(kb.toggleHidden),
          onSelect: () => void handleUpdateSettings({ ...settings, showHidden: !settings.showHidden }),
        },
        ...(viewMode === 'details'
          ? [
              {
                type: 'item' as const,
                id: 'columns',
                label: 'Choose Columns…',
                icon: <Columns3 size={14} />,
                onSelect: () => openColumnsMenu(e.clientX, e.clientY),
              },
            ]
          : []),
        { type: 'separator', id: 'sep-tools' },
        ...(isWindowsApp && isRoot
          ? [
              {
                type: 'item' as const,
                id: 'map-drive',
                label: 'Map Network Drive…',
                icon: <Network size={14} />,
                onSelect: () => void handleDriveCommand('map', ''),
              },
            ]
          : []),
        ...(isWindowsApp && !isRoot
          ? [
              {
                type: 'item' as const,
                id: 'more-options',
                label: 'Show More Options',
                icon: <Ellipsis size={14} />,
                onSelect: () => void handleShowShellMenu([]),
              },
            ]
          : []),
        {
          type: 'item',
          id: 'refresh',
          label: 'Refresh',
          icon: <RefreshCw size={14} />,
          shortcut: firstKey(kb.refreshDir),
          onSelect: handleRefresh,
        },
        {
          type: 'item',
          id: 'deep-search',
          label: 'Deep Search Here',
          icon: <FolderSearch size={14} />,
          shortcut: firstKey(kb.deepSearch),
          onSelect: () => search.open(),
        },
        {
          type: 'item',
          id: 'open-ide-cur',
          label: `Open Folder in ${activeIde?.name ?? 'IDE'}`,
          icon: <Code2 size={14} />,
          shortcut: firstKey(kb.openCurrentInIde),
          disabled: isRoot,
          disabledReason: isRoot ? 'Open a drive or folder first' : undefined,
          onSelect: () => void handleOpenInIde(true),
        },
        {
          type: 'item',
          id: 'open-term-cur',
          label: 'Open Terminal Here',
          icon: <Terminal size={14} />,
          shortcut: firstKey(kb.openTerminal),
          disabled: isRoot,
          disabledReason: isRoot ? 'Open a drive or folder first' : undefined,
          onSelect: () => void handleOpenTerminal(directory.currentPath),
        },
        {
          type: 'item',
          id: 'properties-cur',
          label: 'Folder Properties',
          icon: <Info size={14} />,
          disabled: isRoot,
          disabledReason: isRoot ? 'Select a drive to inspect properties' : undefined,
          onSelect: () =>
            void handleOpenProperties({
              name: directory.listing.displayName,
              path: directory.currentPath,
              kind: 'folder',
            }),
        },
      ];

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        ariaLabel: 'Folder actions',
        entries,
      });
    },
    [
      activeIde,
      clipboard,
      directory.currentPath,
      directory.listing.displayName,
      explorerTabs,
      handleOpenInIde,
      handleOpenProperties,
      handleOpenTerminal,
      handlePaste,
      handleRefresh,
      handleUpdateSettings,
      settings,
      viewMode,
    ]
  );

  const openTabContextMenu = useCallback(
    (tab: ExplorerTabSummary, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const isRoot = tab.path === THIS_PC_PATH;
      const onlyOne = explorerTabs.tabs.length <= 1;

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        ariaLabel: `Tab actions for ${tab.title}`,
        entries: [
          {
            type: 'item',
            id: 'tab-new',
            label: 'New Tab',
            icon: <Plus size={14} />,
            shortcut: firstKey(settings.keybinds.newTab),
            onSelect: () => handleOpenNewTab(THIS_PC_PATH, 'This PC'),
          },
          {
            type: 'item',
            id: 'tab-dup',
            label: 'Duplicate Tab',
            icon: <Copy size={14} />,
            onSelect: () => handleOpenNewTab(tab.path, tab.title),
          },
          {
            type: 'item',
            id: 'tab-copy-path',
            label: 'Copy Path',
            icon: <Clipboard size={14} />,
            disabled: isRoot,
            disabledReason: isRoot ? '"This PC" has no filesystem path' : undefined,
            onSelect: () => void handleCopyText(tab.path, 'Copied tab path'),
          },
          { type: 'separator', id: 'sep-tab' },
          {
            type: 'item',
            id: 'tab-close',
            label: 'Close Tab',
            icon: <X size={14} />,
            shortcut: firstKey(settings.keybinds.closeTab),
            disabled: onlyOne,
            disabledReason: onlyOne ? 'At least one tab must remain open' : undefined,
            onSelect: () => handleCloseTab(tab.id),
          },
        ],
      });
    },
    [explorerTabs.tabs.length, handleCloseTab, handleCopyText, handleOpenNewTab, settings.keybinds]
  );

  const openFolderLinkContextMenu = useCallback(
    (folder: BreadcrumbItem, source: 'known' | 'pinned' | 'recent' | 'crumb', e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const isRoot = folder.path === THIS_PC_PATH;
      const isPinned = settings.pinnedFolders.some(
        (f) => normalizePathKey(f.path) === normalizePathKey(folder.path)
      );

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        ariaLabel: `Actions for ${folder.label}`,
        entries: [
          {
            type: 'item',
            id: 'qa-open',
            label: 'Open',
            icon: <FolderOpen size={14} />,
            onSelect: () => navigateAndRecord(folder.path, 'in'),
          },
          {
            type: 'item',
            id: 'qa-new-tab',
            label: 'Open in New Tab',
            icon: <Plus size={14} />,
            onSelect: () => handleOpenNewTab(folder.path, folder.label),
          },
          {
            type: 'item',
            id: 'qa-pin',
            label: isPinned ? 'Unpin from Quick Access' : 'Pin to Quick Access',
            icon: isPinned ? <PinOff size={14} /> : <Pin size={14} />,
            disabled: isRoot,
            disabledReason: isRoot ? 'Root location is already in System Locations' : undefined,
            onSelect: () => handleTogglePinFolder(folder.path, folder.label),
          },
          { type: 'separator', id: 'sep-qa' },
          {
            type: 'item',
            id: 'qa-copy',
            label: 'Copy Path',
            icon: <Clipboard size={14} />,
            disabled: isRoot,
            disabledReason: isRoot ? '"This PC" has no filesystem path' : undefined,
            onSelect: () => void handleCopyText(folder.path, 'Copied folder path'),
          },
          {
            type: 'item',
            id: 'qa-reveal',
            label: 'Reveal in File Explorer',
            icon: <ExternalLink size={14} />,
            disabled: isRoot || source === 'known' && folder.path === THIS_PC_PATH,
            disabledReason: isRoot ? 'Cannot reveal virtual root' : undefined,
            onSelect: () => void handleRevealInExplorer(folder.path),
          },
        ],
      });
    },
    [
      handleCopyText,
      handleOpenNewTab,
      handleRevealInExplorer,
      handleTogglePinFolder,
      navigateAndRecord,
      settings.pinnedFolders,
    ]
  );

  // Unified Keybind Action Dispatcher (all 44 actions)
  const handleAction = useCallback(
    (action: KeybindAction) => {
      switch (action) {
        case 'scrollNext':
          directory.stepSelection(1);
          break;
        case 'scrollPrev':
          directory.stepSelection(-1);
          break;
        case 'openFolder':
        case 'openFile': {
          const item = directory.selectedItem;
          if (!item) return;
          if (action === 'openFolder' && (item.kind === 'folder' || item.kind === 'drive')) {
            void handleOpenItem(item);
          } else if (action === 'openFile' && item.kind === 'file') {
            void handleOpenItem(item);
          } else if (
            settings.keybinds.openFolder.some((b) => settings.keybinds.openFile.includes(b))
          ) {
            void handleOpenItem(item);
          }
          break;
        }
        case 'openInIde':
          void handleOpenInIde(false);
          break;
        case 'openCurrentInIde':
          void handleOpenInIde(true);
          break;
        case 'goBack':
          if (directory.filterQuery) {
            directory.setFilterQuery('');
          } else if (directory.selectedPaths.size > 1) {
            directory.clearSelection();
          } else {
            handleGoUp();
          }
          break;
        case 'goRoot':
          handleGoRoot();
          break;
        case 'openInExplorer':
          void handleRevealInExplorer();
          break;
        case 'toggleFoldersOnly':
          void handleUpdateSettings({ ...settings, foldersOnly: !settings.foldersOnly });
          break;
        case 'toggleHidden':
          void handleUpdateSettings({ ...settings, showHidden: !settings.showHidden });
          break;
        case 'quickFilter':
          filterInputRef.current?.focus();
          filterInputRef.current?.select();
          break;
        case 'openSettings':
          setSettingsOpen((prev) => !prev);
          break;
        case 'navHistoryBack':
          handleHistoryBack();
          break;
        case 'navHistoryForward':
          handleHistoryForward();
          break;
        case 'focusAddressBar':
          setAddressError(null);
          setIsEditingAddress(true);
          break;
        case 'refreshDir':
          handleRefresh();
          break;
        case 'newTab':
          handleOpenNewTab(THIS_PC_PATH, 'This PC');
          break;
        case 'newWindow':
          void bubbleApi.openNewWindow(directory.currentPath);
          break;
        case 'showMoreOptions':
          if (isWindowsApp) void handleShowShellMenu(getEffectiveTargets());
          break;
        case 'closeTab':
          handleCloseTab(explorerTabs.activeTabId);
          break;
        case 'nextTab':
          handleCycleTab(1);
          break;
        case 'prevTab':
          handleCycleTab(-1);
          break;
        case 'newFolder':
          if (isVirtualPath(directory.currentPath)) {
            showToast('info', 'Open a drive or folder first.');
          } else {
            setCreateDialog({ mode: 'folder' });
          }
          break;
        case 'newFile':
          if (isVirtualPath(directory.currentPath)) {
            showToast('info', 'Open a drive or folder first.');
          } else {
            setCreateDialog({ mode: 'file' });
          }
          break;
        case 'renameItem': {
          const item = directory.selectedItem;
          if (!item || (item.kind === 'drive' && !canRenameDrive(item))) {
            showToast('info', 'Select a file or folder to rename.');
          } else {
            setRenameTarget(item);
          }
          break;
        }
        case 'copyItems':
          handleCopyToClipboard();
          break;
        case 'cutItems':
          handleCutToClipboard();
          break;
        case 'pasteItems':
          handlePaste();
          break;
        case 'duplicateItems':
          void handleDuplicate();
          break;
        case 'copyPath': {
          const targets = getEffectiveTargets();
          if (targets.length > 0) {
            void handleCopyText(targets.map((t) => t.path).join('\n'), 'Copied path');
          } else if (directory.currentPath !== THIS_PC_PATH) {
            void handleCopyText(directory.currentPath, 'Copied folder path');
          }
          break;
        }
        case 'trashItems':
          void handleTrash();
          break;
        case 'deletePermanent': {
          const targets = getEffectiveTargets().filter((t) => t.kind !== 'drive');
          if (targets.length === 0) {
            showToast('info', 'Select a file or folder to delete.');
          } else {
            setDeleteIsUnrecyclable(false);
            setDeleteConfirmItems(targets);
          }
          break;
        }
        case 'undoAction':
          void handleUndo();
          break;
        case 'selectAll':
          directory.selectAll();
          break;
        case 'toggleSelectFocused':
          directory.toggleSelectFocused();
          break;
        case 'compressZip':
          void handleCompressZip();
          break;
        case 'showProperties':
          void handleOpenProperties();
          break;
        case 'openTerminal':
          void handleOpenTerminal();
          break;
        case 'deepSearch':
          search.open();
          break;
        case 'togglePreview':
          void handleUpdateSettings({ ...settings, showPreviewPane: !settings.showPreviewPane });
          break;
        case 'toggleQuickAccess':
          void handleUpdateSettings({ ...settings, showQuickAccess: !settings.showQuickAccess });
          break;
        case 'viewOrbit':
          changeViewMode('orbit');
          break;
        case 'viewDetails':
          changeViewMode('details');
          break;
        case 'viewGrid':
          changeViewMode('grid');
          break;
      }
    },
    [
      directory,
      explorerTabs,
      getEffectiveTargets,
      handleCloseTab,
      handleCompressZip,
      handleCopyText,
      handleCopyToClipboard,
      handleCutToClipboard,
      handleCycleTab,
      handleDuplicate,
      handleGoRoot,
      handleGoUp,
      handleHistoryBack,
      handleHistoryForward,
      handleOpenInIde,
      handleOpenItem,
      handleOpenNewTab,
      handleOpenProperties,
      handleOpenTerminal,
      handlePaste,
      handleRefresh,
      handleRevealInExplorer,
      handleTrash,
      handleUndo,
      handleUpdateSettings,
      settings,
      showToast,
    ]
  );

  const anyModalOpen =
    settingsOpen ||
    Boolean(createDialog) ||
    Boolean(renameTarget) ||
    Boolean(adminPrompt) ||
    Boolean(openArchive) ||
    isRecycleBinOpen ||
    Boolean(deleteConfirmItems) ||
    Boolean(conflictState) ||
    Boolean(propertiesState) ||
    search.isOpen ||
    Boolean(contextMenu) ||
    isEditingAddress;

  // Layered Escape handling for Settings & top-level overlays if focus slips to document.body
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (contextMenu) {
        e.preventDefault();
        setContextMenu(null);
        return;
      }
      if (propertiesState) {
        e.preventDefault();
        setPropertiesState(null);
        return;
      }
      if (isRecycleBinOpen || openArchive) {
        e.preventDefault();
        setIsRecycleBinOpen(false);
        setOpenArchive(null);
        return;
      }
      if (createDialog) {
        e.preventDefault();
        setCreateDialog(null);
        return;
      }
      if (renameTarget) {
        e.preventDefault();
        setRenameTarget(null);
        return;
      }
      if (deleteConfirmItems) {
        e.preventDefault();
        setDeleteConfirmItems(null);
        return;
      }
      if (conflictState) {
        e.preventDefault();
        setConflictState(null);
        return;
      }
      if (search.isOpen) {
        e.preventDefault();
        search.close();
        return;
      }
      if (settingsOpen) {
        e.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (isEditingAddress) {
        e.preventDefault();
        setIsEditingAddress(false);
        setAddressError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    conflictState,
    contextMenu,
    createDialog,
    deleteConfirmItems,
    isEditingAddress,
    isRecycleBinOpen,
    openArchive,
    propertiesState,
    renameTarget,
    search.isOpen,
    settingsOpen,
  ]);

  useKeybinds({
    keybinds: settings.keybinds,
    invertScroll: settings.invertScroll,
    scrollSensitivity: settings.scrollSensitivity,
    disabled: anyModalOpen,
    allowSettingsToggle: settingsOpen,
    captureWheel: viewMode === 'orbit',
    onAction: handleAction,
  });

  if (!settingsLoaded) {
    return <div className="boot-screen" aria-label="Loading BubbleExplorer" />;
  }

  const tabSummaries: ExplorerTabSummary[] = explorerTabs.tabs.map((t) => ({
    id: t.id,
    title: t.title,
    path: t.path,
  }));

  const sharedViewProps = {
    items: directory.displayItems,
    selectedIndex: directory.selectedIndex,
    selectedPaths: directory.selectedPaths,
    cutPaths,
    currentPath: directory.currentPath,
    currentDisplayName: directory.listing.displayName,
    parentPath: directory.listing.parentPath,
    loading: directory.loading,
    error: directory.listing.error,
    onSignIn: directory.listing.canSignIn ? () => void handleSignIn() : undefined,
    filterQuery: directory.filterQuery,
    onItemClick: directory.handleItemClick,
    onOpenItem: (item: FsItem) => void handleOpenItem(item),
    onOpenInNewTab: (item: FsItem) => {
      if (item.kind === 'folder' || item.kind === 'drive') {
        handleOpenNewTab(item.path, item.name);
      }
    },
    onContextMenuItem: openItemContextMenu,
    onContextMenuBackground: openBackgroundContextMenu,
    onDropItems: handleDropItems,
    onGoBack: handleGoUp,
  };

  return (
    <div className={`app-shell${settings.showPreviewPane ? ' has-preview-pane' : ''}`}>
      <TooltipProvider />

      <TitleBar
        tabs={tabSummaries}
        activeTabId={explorerTabs.activeTabId}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onNewTab={() => handleOpenNewTab(THIS_PC_PATH, 'This PC')}
        onContextMenuTab={openTabContextMenu}
        currentPath={directory.currentPath}
        breadcrumbs={directory.listing.breadcrumbs}
        canGoBack={explorerTabs.canGoBack}
        canGoForward={explorerTabs.canGoForward}
        canGoUp={Boolean(directory.listing.parentPath)}
        onNavBack={handleHistoryBack}
        onNavForward={handleHistoryForward}
        onGoUp={handleGoUp}
        onRefresh={handleRefresh}
        onNavigateBreadcrumb={(targetPath) => {
          if (targetPath === directory.currentPath) return;
          const isRootOrAncestor =
            targetPath === THIS_PC_PATH ||
            directory.currentPath.toLowerCase().startsWith(targetPath.toLowerCase());
          navigateAndRecord(targetPath, isRootOrAncestor ? 'out' : 'in');
        }}
        onOpenPathInNewTab={(path) => handleOpenNewTab(path)}
        onContextMenuBreadcrumb={(crumb, e) => openFolderLinkContextMenu(crumb, 'crumb', e)}
        onDropItems={handleDropItems}
        isEditingAddress={isEditingAddress}
        addressInputRef={addressInputRef}
        addressError={addressError}
        onStartAddressEdit={() => {
          setAddressError(null);
          setIsEditingAddress(true);
        }}
        onAddressSubmit={(raw) => void handleAddressSubmit(raw)}
        onCancelAddressEdit={() => {
          setIsEditingAddress(false);
          setAddressError(null);
        }}
        isCurrentPinned={isCurrentPinned}
        onTogglePinCurrent={() =>
          handleTogglePinFolder(directory.currentPath, directory.listing.displayName)
        }
        onCopyCurrentPath={() => {
          if (directory.currentPath !== THIS_PC_PATH) {
            void handleCopyText(directory.currentPath, 'Copied current path');
          }
        }}
        filterQuery={directory.filterQuery}
        onFilterChange={directory.setFilterQuery}
        filterInputRef={filterInputRef}
        onOpenDeepSearch={() => search.open()}
        viewMode={viewMode}
        onChangeViewMode={changeViewMode}
        sortBy={folderView.sortBy}
        sortDirection={folderView.sortDirection}
        onChangeSort={(field, dir) => handleChangeSort(field, dir)}
        foldersOnly={settings.foldersOnly}
        onToggleFoldersOnly={() =>
          void handleUpdateSettings({ ...settings, foldersOnly: !settings.foldersOnly })
        }
        showHidden={settings.showHidden}
        onToggleHidden={() =>
          void handleUpdateSettings({ ...settings, showHidden: !settings.showHidden })
        }
        showQuickAccess={settings.showQuickAccess}
        onToggleQuickAccess={() =>
          void handleUpdateSettings({ ...settings, showQuickAccess: !settings.showQuickAccess })
        }
        showPreviewPane={settings.showPreviewPane}
        onTogglePreviewPane={() =>
          void handleUpdateSettings({ ...settings, showPreviewPane: !settings.showPreviewPane })
        }
        onOpenSettings={() => setSettingsOpen(true)}
        keybinds={settings.keybinds}
      />

      <div className="workspace-body">
        {settings.showQuickAccess && (
          <QuickAccessRail
            knownFolders={knownFolders}
            pinnedFolders={settings.pinnedFolders}
            recentFolders={settings.recentFolders}
            currentPath={directory.currentPath}
            isCurrentPinned={isCurrentPinned}
            onNavigate={(path) => {
              if (path === directory.currentPath) return;
              navigateAndRecord(path, path === THIS_PC_PATH ? 'out' : 'in');
            }}
            onOpenInNewTab={(path) => handleOpenNewTab(path)}
            onOpenRecycleBin={() => setIsRecycleBinOpen(true)}
            onPinCurrent={() =>
              handleTogglePinFolder(directory.currentPath, directory.listing.displayName)
            }
            onUnpinFolder={(path) => handleTogglePinFolder(path)}
            onContextMenuFolder={(item, source, e) =>
              openFolderLinkContextMenu(item, source, e)
            }
            onDropItems={handleDropItems}
          />
        )}

        <main className="workspace-main">
          {viewMode === 'orbit' && (
            <BubbleOrbit
              {...sharedViewProps}
              stepCount={directory.stepCount}
              maxVisibleBubbles={settings.maxVisibleBubbles}
              animationSpeed={settings.animationSpeed}
              transitionDirection={directory.transitionDirection}
              transitionToken={directory.transitionToken}
              onSelectIndex={directory.selectIndex}
            />
          )}

          {viewMode === 'details' && (
            <DetailsView
              {...sharedViewProps}
              sortBy={folderView.sortBy}
              sortDirection={folderView.sortDirection}
              onChangeSort={(field) => handleChangeSort(field)}
              columns={settings.detailsColumns}
              onContextMenuHeader={(e) => openColumnsMenu(e.clientX, e.clientY)}
              onToggleSelectAll={directory.toggleSelectAll}
            />
          )}

          {viewMode === 'grid' && (
            <GridView {...sharedViewProps} onLoadThumbnail={loadThumbnail} />
          )}
        </main>

        {settings.showPreviewPane && (
          <PreviewPane
            item={directory.selectedItem}
            preview={previewData}
            loading={previewLoading}
            onClose={() =>
              void handleUpdateSettings({ ...settings, showPreviewPane: false })
            }
            onOpenItem={(item) => void handleOpenItem(item)}
            onOpenInIde={(item) => void handleOpenInIde(false, item)}
            onCopyPath={(p) => void handleCopyText(p, 'Copied path')}
            onShowProperties={(item) => void handleOpenProperties(item)}
            onOpenTerminal={(item) =>
              void handleOpenTerminal(
                item.kind === 'file' ? getParentDirectoryPath(item.path) : item.path
              )
            }
            onExtractZip={(item) => void handleExtractZip(item)}
            onCopyContent={(text) => void handleCopyText(text, 'Copied file content')}
          />
        )}
      </div>

      <ActionHud
        keybinds={settings.keybinds}
        viewMode={viewMode}
        selectedItem={directory.selectedItem}
        currentPath={directory.currentPath}
        currentDisplayName={directory.listing.displayName}
        activeIde={activeIde}
        shiftEnterTarget={settings.shiftEnterTarget}
        onOpenIde={() => void handleOpenInIde(false)}
        onOpenFocused={() => void handleOpenItem(directory.selectedItem)}
        onNewFolder={() => {
          if (isVirtualPath(directory.currentPath)) {
            showToast('info', 'Open a drive or folder first.');
          } else {
            setCreateDialog({ mode: 'folder' });
          }
        }}
        onGoBack={handleGoUp}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {settings.showStatusBar && (
        <StatusBar
          totalCount={directory.listing.items.length}
          filteredCount={directory.displayItems.length}
          isFiltering={Boolean(directory.filterQuery.trim())}
          isRootThisPc={directory.currentPath === THIS_PC_PATH}
          selectedCount={selectedItems.length}
          selectedBytes={selectedBytes}
          onClearSelection={directory.clearSelection}
          clipboardMode={clipboard?.mode ?? null}
          clipboardCount={clipboard?.paths.length ?? 0}
          canPaste={Boolean(clipboard && clipboard.paths.length > 0 && !isVirtualPath(directory.currentPath))}
          onPaste={() => handlePaste()}
          onClearClipboard={() => {
            if (clipboard) void bubbleApi.clearClipboardFiles(clipboard.token).then(syncClipboard);
          }}
          canUndo={undoStack.length > 0}
          lastUndoLabel={undoStack[0]?.label}
          onUndo={() => void handleUndo()}
          hasFocusedItem={
            Boolean(directory.selectedItem) || directory.currentPath !== THIS_PC_PATH
          }
          onShowProperties={() => void handleOpenProperties()}
          viewMode={viewMode}
          sortBy={folderView.sortBy}
          sortDirection={folderView.sortDirection}
          keybinds={settings.keybinds}
        />
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={contextMenu.entries}
          ariaLabel={contextMenu.ariaLabel}
          onClose={() => setContextMenu(null)}
        />
      )}

      {createDialog && (
        <CreateEntryModal
          mode={createDialog.mode}
          parentPath={directory.currentPath}
          onSubmit={(name, templateContent) => void handleCreateSubmit(name, templateContent)}
          onClose={() => setCreateDialog(null)}
        />
      )}

      {renameTarget && (
        <RenameModal
          item={renameTarget}
          onSubmit={(newName) => void handleRenameSubmit(newName)}
          onClose={() => setRenameTarget(null)}
        />
      )}

      <JobsPanel />

      {isRecycleBinOpen && (
        <RecycleBinModal
          onChanged={(message) => {
            showToast('success', message);
            void directory.refresh();
          }}
          onOpenInWindows={() => void handleOpenRecycleBinInWindows()}
          onClose={() => setIsRecycleBinOpen(false)}
        />
      )}

      {openArchive && (
        <ArchiveModal
          item={openArchive}
          onExtract={(item, only) => void handleExtractZip(item, only)}
          onError={(message) => showToast('error', message)}
          onClose={() => setOpenArchive(null)}
        />
      )}

      {adminPrompt && (
        <AdminPromptModal
          action={adminPrompt.action}
          onConfirm={() => void handleConfirmAdmin()}
          onClose={() => setAdminPrompt(null)}
        />
      )}

      {deleteConfirmItems && (
        <ConfirmDeleteModal
          items={deleteConfirmItems}
          isUnrecyclable={deleteIsUnrecyclable}
          onConfirm={() => void handleConfirmPermanentDelete()}
          onClose={() => setDeleteConfirmItems(null)}
        />
      )}

      {conflictState && (
        <ConflictResolutionModal
          conflicts={conflictState.conflicts}
          operation={conflictState.operation}
          onResolve={(resolutions) => {
            const pending = conflictState;
            setConflictState(null);
            void executeTransfer(
              pending.operation,
              pending.sourcePaths,
              pending.destDir,
              'ask',
              pending.cutToken,
              resolutions
            );
          }}
          onCancel={() => setConflictState(null)}
        />
      )}

      {propertiesState && (
        <PropertiesModal
          item={propertiesState.item}
          properties={propertiesState.properties}
          loading={propertiesState.loading}
          error={propertiesState.error}
          checksum={propertiesState.checksum}
          checksumLoading={propertiesState.checksumLoading}
          onComputeChecksum={() => void handleComputeChecksum()}
          onToggleReadOnly={(next) => void handleToggleReadOnly(next)}
          onCopyPath={(p) => void handleCopyText(p, 'Copied path')}
          onRevealInExplorer={(p) => void handleRevealInExplorer(p)}
          onOpenWindowsProperties={
            isWindowsApp ? (p) => void handleShellVerb([p], 'properties') : undefined
          }
          onClose={() => setPropertiesState(null)}
        />
      )}

      {search.isOpen && (
        <SearchResultsOverlay
          search={search}
          rootPath={directory.currentPath}
          rootDisplayName={directory.listing.displayName}
          onOpenItem={(item) => {
            search.close();
            void handleOpenItem(item);
          }}
          onOpenFileLocation={handleOpenSearchLocation}
          onContextMenuItem={(item, e) => openItemContextMenu(item, -1, e)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          ides={ides}
          scanningIdes={scanningIdes}
          onScanIdes={() => void scanIdes()}
          onUpdateSettings={(next) => void handleUpdateSettings(next)}
          onResetAllSettings={() => void handleResetAllSettings()}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <Toast toast={toast} />
    </div>
  );
};
