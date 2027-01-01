import { useCallback, useMemo, useRef, useState } from 'react';
import { THIS_PC_PATH, type ViewMode } from '../../shared/types';

export interface ExplorerTab {
  id: string;
  title: string;
  path: string;
  history: string[];
  historyIndex: number;
  viewMode?: ViewMode;
}

export function deriveTabTitle(targetPath: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  if (targetPath === THIS_PC_PATH) return 'This PC';
  const cleaned = targetPath.replace(/[\\/]+$/, '');
  if (!cleaned) {
    return targetPath.startsWith('/') ? '/' : 'This PC';
  }
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? targetPath;
}

export function useExplorerTabs(defaultViewMode: ViewMode) {
  const nextIdRef = useRef(2);
  const [tabs, setTabs] = useState<ExplorerTab[]>([
    {
      id: 'tab-1',
      title: 'This PC',
      path: THIS_PC_PATH,
      history: [THIS_PC_PATH],
      historyIndex: 0,
    },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('tab-1');

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const canGoBack = activeTab.historyIndex > 0;
  const canGoForward = activeTab.historyIndex < activeTab.history.length - 1;
  const activeViewMode = activeTab.viewMode ?? defaultViewMode;

  const selectTab = useCallback((tabId: string) => {
    setActiveTabId(tabId);
  }, []);

  const openNewTab = useCallback((initialPath: string = THIS_PC_PATH, title?: string): string => {
    const id = `tab-${nextIdRef.current++}`;
    const tab: ExplorerTab = {
      id,
      title: deriveTabTitle(initialPath, title),
      path: initialPath,
      history: [initialPath],
      historyIndex: 0,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(id);
    return id;
  }, []);

  const closeTab = useCallback(
    (tabId: string): ExplorerTab | null => {
      let nextActive: ExplorerTab | null = null;
      setTabs((prev) => {
        if (prev.length <= 1) {
          nextActive = prev[0];
          return prev;
        }
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx === -1) return prev;
        const remaining = prev.filter((t) => t.id !== tabId);
        if (tabId === activeTabId) {
          const fallbackIdx = Math.min(idx, remaining.length - 1);
          nextActive = remaining[fallbackIdx];
          setActiveTabId(nextActive.id);
        }
        return remaining;
      });
      return nextActive;
    },
    [activeTabId]
  );

  const cycleTab = useCallback(
    (delta: 1 | -1): ExplorerTab | null => {
      if (tabs.length <= 1) return null;
      const idx = tabs.findIndex((t) => t.id === activeTab.id);
      const nextIdx = (idx + delta + tabs.length) % tabs.length;
      const target = tabs[nextIdx];
      setActiveTabId(target.id);
      return target;
    },
    [tabs, activeTab.id]
  );

  const recordNavigation = useCallback(
    (targetPath: string, title?: string, tabIdOverride?: string) => {
      const targetTabId = tabIdOverride ?? activeTabId;
      const resolvedTitle = deriveTabTitle(targetPath, title);
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== targetTabId) return tab;
          const currentHistoryPath = tab.history[tab.historyIndex];
          if (currentHistoryPath === targetPath) {
            if (tab.title === resolvedTitle && tab.path === targetPath) return tab;
            return { ...tab, path: targetPath, title: resolvedTitle };
          }
          const truncated = tab.history.slice(0, tab.historyIndex + 1);
          truncated.push(targetPath);
          // Cap history depth to keep state compact across long sessions.
          const MAX_HISTORY = 100;
          const nextHistory =
            truncated.length > MAX_HISTORY
              ? truncated.slice(truncated.length - MAX_HISTORY)
              : truncated;
          return {
            ...tab,
            path: targetPath,
            title: resolvedTitle,
            history: nextHistory,
            historyIndex: nextHistory.length - 1,
          };
        })
      );
    },
    [activeTabId]
  );

  const syncActiveTabMeta = useCallback(
    (targetPath: string, title?: string) => {
      const resolvedTitle = deriveTabTitle(targetPath, title);
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== activeTabId) return tab;
          if (tab.path === targetPath && tab.title === resolvedTitle) return tab;
          const nextHistory = [...tab.history];
          nextHistory[tab.historyIndex] = targetPath;
          return {
            ...tab,
            path: targetPath,
            title: resolvedTitle,
            history: nextHistory,
          };
        })
      );
    },
    [activeTabId]
  );

  const stepHistory = useCallback(
    (delta: -1 | 1): string | null => {
      const nextIndex = activeTab.historyIndex + delta;
      if (nextIndex < 0 || nextIndex >= activeTab.history.length) {
        return null;
      }
      const nextPath = activeTab.history[nextIndex];
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== activeTab.id) return tab;
          return {
            ...tab,
            path: nextPath,
            title: deriveTabTitle(nextPath),
            historyIndex: nextIndex,
          };
        })
      );
      return nextPath;
    },
    [activeTab]
  );

  const setActiveTabViewMode = useCallback(
    (mode: ViewMode) => {
      setTabs((prev) =>
        prev.map((tab) => (tab.id === activeTabId ? { ...tab, viewMode: mode } : tab))
      );
    },
    [activeTabId]
  );

  return {
    tabs,
    activeTabId,
    activeTab,
    activeViewMode,
    canGoBack,
    canGoForward,
    selectTab,
    openNewTab,
    closeTab,
    cycleTab,
    recordNavigation,
    syncActiveTabMeta,
    stepHistory,
    setActiveTabViewMode,
  };
}
