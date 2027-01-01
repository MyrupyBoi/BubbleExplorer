import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { THIS_PC_PATH, type AppSettings, type FsItem, type IdeConfig, type KeybindAction } from '../shared/types';
import { cloneDefaultKeybinds } from '../shared/keybinds';
import { useDirectory } from './hooks/useDirectory';
import { useKeybinds } from './hooks/useKeybinds';
import { TitleBar } from './components/TitleBar';
import { BubbleOrbit } from './components/BubbleOrbit';
import { ActionHud } from './components/ActionHud';
import { SettingsModal } from './components/SettingsModal';
import { Toast, type ToastMessage } from './components/Toast';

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
};

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [ides, setIdes] = useState<IdeConfig[]>([]);
  const [scanningIdes, setScanningIdes] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const filterInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  const scanIdes = useCallback(async () => {
    setScanningIdes(true);
    try {
      const detected = await window.bubbleApi.detectIdes();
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
        const [loadedSettings, detectedIdes] = await Promise.all([
          window.bubbleApi.getSettings(),
          window.bubbleApi.detectIdes(),
        ]);
        if (!active) return;
        setSettings(loadedSettings);
        setIdes(detectedIdes);
      } catch (err) {
        if (active) {
          showToast('error', err instanceof Error ? err.message : 'Failed to load settings.');
        }
      } finally {
        if (active) setSettingsLoaded(true);
      }
    })();
    return () => {
      active = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [showToast]);

  const activeIde = useMemo(
    () => ides.find((i) => i.id === settings.selectedIdeId) ?? ides[0],
    [ides, settings.selectedIdeId]
  );

  const directory = useDirectory({
    foldersOnly: settings.foldersOnly,
    showHidden: settings.showHidden,
  });

  const handleUpdateSettings = useCallback(
    async (next: AppSettings) => {
      setSettings(next);
      try {
        const saved = await window.bubbleApi.saveSettings(next);
        setSettings(saved);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not save settings.');
      }
    },
    [showToast]
  );

  const handleResetAllSettings = useCallback(async () => {
    try {
      const reset = await window.bubbleApi.resetSettings();
      setSettings(reset);
      showToast('info', 'Settings reset to defaults.');
      void scanIdes();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not reset settings.');
    }
  }, [showToast, scanIdes]);

  const handleOpenItem = useCallback(
    async (item: FsItem | null) => {
      if (!item) return;
      if (item.kind === 'folder' || item.kind === 'drive') {
        directory.navigateTo(item.path, 'in');
        return;
      }
      const res = await window.bubbleApi.openFile(item.path);
      if (!res.ok) {
        showToast('error', res.error ?? 'Could not open file.');
      }
    },
    [directory, showToast]
  );

  const handleOpenInIde = useCallback(
    async (forceCurrent = false) => {
      let targetPath = '';
      let targetLabel = '';

      if (forceCurrent || settings.shiftEnterTarget === 'current') {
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
        } else {
          showToast('info', 'Select a drive or folder to open in your IDE.');
          return;
        }
      }

      const ideName = activeIde?.name ?? 'IDE';
      const result = await window.bubbleApi.openInIde(settings.selectedIdeId, targetPath);
      if (result.ok) {
        showToast('success', `Opening "${targetLabel}" in ${ideName}`);
        if (settings.minimizeOnIdeOpen) {
          window.setTimeout(() => {
            void window.bubbleApi.minimizeWindow();
          }, 220);
        }
      } else {
        showToast('error', result.error ?? `Failed to launch ${ideName}.`);
      }
    },
    [activeIde, directory.currentPath, directory.listing.displayName, directory.selectedItem, settings, showToast]
  );

  const handleRevealInExplorer = useCallback(async () => {
    const target =
      directory.selectedItem?.path ??
      (directory.currentPath !== THIS_PC_PATH ? directory.currentPath : null);
    if (!target) {
      showToast('info', 'Select a drive or folder to reveal.');
      return;
    }
    const res = await window.bubbleApi.revealInExplorer(target);
    if (!res.ok) {
      showToast('error', res.error ?? 'Could not reveal item in File Explorer.');
    }
  }, [directory.currentPath, directory.selectedItem, showToast]);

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
            // If user bound distinct keys for openFolder vs openFile, respect them;
            // if both share the same key (like Enter), open whichever kind is focused.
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
          } else {
            directory.goBack();
          }
          break;
        case 'goRoot':
          directory.goRoot();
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
      }
    },
    [
      directory,
      handleOpenInIde,
      handleOpenItem,
      handleRevealInExplorer,
      handleUpdateSettings,
      settings,
    ]
  );

  useKeybinds({
    keybinds: settings.keybinds,
    invertScroll: settings.invertScroll,
    scrollSensitivity: settings.scrollSensitivity,
    disabled: settingsOpen,
    onAction: handleAction,
  });

  if (!settingsLoaded) {
    return <div className="boot-screen" aria-label="Loading BubbleExplorer" />;
  }

  return (
    <div className="app-shell">
      <TitleBar
        breadcrumbs={directory.listing.breadcrumbs}
        filterQuery={directory.filterQuery}
        onFilterChange={directory.setFilterQuery}
        filterInputRef={filterInputRef}
        foldersOnly={settings.foldersOnly}
        onToggleFoldersOnly={() =>
          void handleUpdateSettings({ ...settings, foldersOnly: !settings.foldersOnly })
        }
        showHidden={settings.showHidden}
        onToggleHidden={() =>
          void handleUpdateSettings({ ...settings, showHidden: !settings.showHidden })
        }
        onNavigateBreadcrumb={(targetPath) => {
          if (targetPath === directory.currentPath) return;
          const isRootOrAncestor =
            targetPath === THIS_PC_PATH ||
            directory.currentPath.toLowerCase().startsWith(targetPath.toLowerCase());
          directory.navigateTo(targetPath, isRootOrAncestor ? 'out' : 'in');
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <BubbleOrbit
        currentPath={directory.currentPath}
        currentDisplayName={directory.listing.displayName}
        parentPath={directory.listing.parentPath}
        items={directory.filteredItems}
        selectedIndex={directory.selectedIndex}
        maxVisibleBubbles={settings.maxVisibleBubbles}
        animationSpeed={settings.animationSpeed}
        transitionDirection={directory.transitionDirection}
        transitionToken={directory.transitionToken}
        loading={directory.loading}
        error={directory.listing.error}
        filterQuery={directory.filterQuery}
        onSelectIndex={directory.selectIndex}
        onOpenItem={(item) => void handleOpenItem(item)}
        onGoBack={directory.goBack}
      />

      <ActionHud
        keybinds={settings.keybinds}
        selectedItem={directory.selectedItem}
        currentPath={directory.currentPath}
        currentDisplayName={directory.listing.displayName}
        activeIde={activeIde}
        shiftEnterTarget={settings.shiftEnterTarget}
        onOpenIde={() => void handleOpenInIde(false)}
        onOpenFocused={() => void handleOpenItem(directory.selectedItem)}
        onGoBack={directory.goBack}
        onOpenSettings={() => setSettingsOpen(true)}
      />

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
