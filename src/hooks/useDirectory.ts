import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  THIS_PC_PATH,
  type DirectoryListing,
  type FsItem,
  type LaunchTarget,
  type SortDirection,
  type SortField,
} from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { deriveTabTitle } from './useExplorerTabs';
import { wrapIndex } from '../utils/orbitLayout';
import { filterFsItems, sortFsItems } from '../utils/sortAndFilter';

export type TransitionDirection = 'in' | 'out' | 'none';

const INITIAL_LISTING: DirectoryListing = {
  path: THIS_PC_PATH,
  displayName: 'This PC',
  parentPath: null,
  breadcrumbs: [{ label: 'This PC', path: THIS_PC_PATH }],
  items: [],
};

function normalizeComparePath(p: string): string {
  return p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
}

export interface LoadPathOptions {
  direction?: TransitionDirection;
  focusPath?: string | null;
  clearFilter?: boolean;
  clearSelection?: boolean;
}

export interface UseDirectoryOptions {
  foldersOnly: boolean;
  showHidden: boolean;
  /** How the items of a folder are sorted. */
  getSort: (folderPath: string) => { sortBy: SortField; sortDirection: SortDirection };
  /** Opened on mount. Defaults to "This PC". */
  initialTarget?: LaunchTarget;
  onListingLoaded?: (listing: DirectoryListing, isNavigation: boolean) => void;
}

export function useDirectory({
  foldersOnly,
  showHidden,
  getSort,
  initialTarget,
  onListingLoaded,
}: UseDirectoryOptions) {
  const startPath = initialTarget?.path ?? THIS_PC_PATH;
  const [currentPath, setCurrentPath] = useState<string>(startPath);
  const [listing, setListing] = useState<DirectoryListing>(() =>
    startPath === THIS_PC_PATH
      ? INITIAL_LISTING
      : { ...INITIAL_LISTING, path: startPath, displayName: deriveTabTitle(startPath) }
  );
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [stepCount, setStepCount] = useState<number>(0);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [selectionAnchorIndex, setSelectionAnchorIndex] = useState<number | null>(null);
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [transitionDirection, setTransitionDirection] = useState<TransitionDirection>('none');
  const [transitionToken, setTransitionToken] = useState<number>(0);

  const lastSelectedByParentRef = useRef<Map<string, string>>(new Map());
  const requestIdRef = useRef<number>(0);
  /** The folder being opened, until it is listed. */
  const pendingLoadRef = useRef<{ path: string; options: LoadPathOptions } | null>(null);
  const pendingFocusPathRef = useRef<string | null>(null);
  const currentPathRef = useRef<string>(startPath);
  const selectedItemPathRef = useRef<string | null>(null);
  const initialFocusRef = useRef<string | null>(initialTarget?.focusPath ?? null);
  const onListingLoadedRef = useRef(onListingLoaded);
  const getSortRef = useRef(getSort);
  const filterQueryRef = useRef(filterQuery);

  currentPathRef.current = currentPath;
  onListingLoadedRef.current = onListingLoaded;
  getSortRef.current = getSort;
  filterQueryRef.current = filterQuery;

  const { sortBy, sortDirection } = getSort(listing.path);
  const sortedItems = useMemo<FsItem[]>(
    () => sortFsItems(listing.items, sortBy, sortDirection),
    [listing.items, sortBy, sortDirection]
  );

  const displayItems = useMemo<FsItem[]>(
    () => filterFsItems(sortedItems, filterQuery),
    [sortedItems, filterQuery]
  );

  const selectedItem = displayItems[selectedIndex] ?? null;
  selectedItemPathRef.current = selectedItem?.path ?? null;

  const loadPath = useCallback(
    async (targetPath: string, options: LoadPathOptions = {}) => {
      const {
        direction = 'none',
        focusPath = null,
        clearFilter = direction !== 'none',
        clearSelection = direction !== 'none',
      } = options;

      const requestId = ++requestIdRef.current;
      pendingLoadRef.current = { path: targetPath, options };
      setLoading(true);
      pendingFocusPathRef.current = focusPath;

      try {
        const result = await bubbleApi.listDirectory(targetPath, {
          foldersOnly,
          showHidden,
        });

        if (requestId !== requestIdRef.current) return result;

        setListing(result);
        setCurrentPath(result.path);
        currentPathRef.current = result.path;

        if (clearFilter) {
          setFilterQuery('');
        }
        if (clearSelection) {
          setSelectedPaths(new Set());
          setSelectionAnchorIndex(null);
        } else {
          // Prune any selected entries that no longer exist on disk.
          const present = new Set(result.items.map((item) => item.path));
          setSelectedPaths((prev) => {
            if (prev.size === 0) return prev;
            const next = new Set<string>();
            for (const p of prev) {
              if (present.has(p)) next.add(p);
            }
            return next.size === prev.size ? prev : next;
          });
        }

        if (direction !== 'none') {
          setTransitionDirection(direction);
          setTransitionToken((t) => t + 1);
        }

        const effectiveFilter = clearFilter ? '' : filterQueryRef.current;
        const sort = getSortRef.current(result.path);
        const nextDisplay = filterFsItems(
          sortFsItems(result.items, sort.sortBy, sort.sortDirection),
          effectiveFilter
        );

        const focusTarget = pendingFocusPathRef.current;
        if (focusTarget) {
          const targetKey = normalizeComparePath(focusTarget);
          const idx = nextDisplay.findIndex(
            (item) => normalizeComparePath(item.path) === targetKey
          );
          setSelectedIndex(idx >= 0 ? idx : 0);
        } else {
          setSelectedIndex(0);
        }

        onListingLoadedRef.current?.(result, direction !== 'none');
        return result;
      } catch (err) {
        if (requestId !== requestIdRef.current) return null;
        const fallback: DirectoryListing = {
          path: targetPath,
          displayName: targetPath === THIS_PC_PATH ? 'This PC' : targetPath,
          parentPath: targetPath === THIS_PC_PATH ? null : THIS_PC_PATH,
          breadcrumbs: [{ label: 'This PC', path: THIS_PC_PATH }],
          items: [],
          error: err instanceof Error ? err.message : 'Failed to load directory.',
        };
        setListing(fallback);
        setSelectedIndex(0);
        if (clearSelection) {
          setSelectedPaths(new Set());
          setSelectionAnchorIndex(null);
        }
        return fallback;
      } finally {
        if (requestId === requestIdRef.current) {
          pendingLoadRef.current = null;
          setLoading(false);
        }
      }
    },
    [foldersOnly, showHidden]
  );

  /** Lists the folder again. While another one is opening, that one is listed instead of cancelled. */
  const reload = useCallback(
    (focusPath: string | null) => {
      const pending = pendingLoadRef.current;
      if (pending && pending.path !== currentPathRef.current) {
        return loadPath(pending.path, pending.options);
      }
      return loadPath(currentPathRef.current, {
        direction: 'none',
        focusPath,
        clearFilter: false,
        clearSelection: false,
      });
    },
    [loadPath]
  );

  // Load initial path and re-fetch whenever filter visibility toggles change
  useEffect(() => {
    void reload(selectedItemPathRef.current ?? initialFocusRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foldersOnly, showHidden]);

  // Watch active directory for external filesystem mutations (Electron IPC)
  useEffect(() => {
    void bubbleApi.watchDirectory(currentPath).catch(() => {});
  }, [currentPath]);

  useEffect(() => {
    return bubbleApi.onDirectoryChanged((changedPath) => {
      const active = currentPathRef.current;
      if (!active) return;
      if (normalizeComparePath(changedPath) !== normalizeComparePath(active)) return;
      // The folder that is opening replaces this one anyway.
      if (pendingLoadRef.current && pendingLoadRef.current.path !== active) return;
      void reload(selectedItemPathRef.current);
    });
  }, [reload]);

  // Keep selectedIndex within bounds when filter or item list changes
  useEffect(() => {
    if (displayItems.length === 0) {
      if (selectedIndex !== 0) setSelectedIndex(0);
      return;
    }
    if (selectedIndex >= displayItems.length) {
      setSelectedIndex(0);
    }
  }, [displayItems.length, selectedIndex]);

  const stepSelection = useCallback(
    (delta: number) => {
      if (displayItems.length === 0) return;
      setSelectedIndex((prev) => wrapIndex(prev + delta, displayItems.length));
      setStepCount((prev) => prev + delta);
    },
    [displayItems.length]
  );

  const selectIndex = useCallback(
    (idx: number) => {
      if (displayItems.length === 0) return;
      const wrapped = wrapIndex(idx, displayItems.length);
      setSelectedIndex(wrapped);
      setSelectionAnchorIndex(wrapped);
    },
    [displayItems.length]
  );

  const clearSelection = useCallback(() => {
    setSelectedPaths(new Set());
    setSelectionAnchorIndex(null);
  }, []);

  const selectAll = useCallback(() => {
    setSelectedPaths(new Set(displayItems.map((item) => item.path)));
    if (displayItems.length > 0 && selectionAnchorIndex === null) {
      setSelectionAnchorIndex(selectedIndex);
    }
  }, [displayItems, selectedIndex, selectionAnchorIndex]);

  const toggleSelectAll = useCallback(() => {
    if (displayItems.length === 0) return;
    setSelectedPaths((prev) => {
      const allSelected = displayItems.every((item) => prev.has(item.path));
      if (allSelected) return new Set();
      return new Set(displayItems.map((item) => item.path));
    });
  }, [displayItems]);

  const toggleSelectFocused = useCallback(() => {
    const focused = displayItems[selectedIndex];
    if (!focused) return;
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(focused.path)) {
        next.delete(focused.path);
      } else {
        next.add(focused.path);
      }
      return next;
    });
    setSelectionAnchorIndex(selectedIndex);
  }, [displayItems, selectedIndex]);

  const handleItemClick = useCallback(
    (item: FsItem, index: number, e: React.MouseEvent) => {
      const isCheckbox =
        e.currentTarget instanceof HTMLElement &&
        e.currentTarget.getAttribute('role') === 'checkbox';
      const isToggleMod = e.ctrlKey || e.metaKey;

      setSelectedIndex(index);

      if (e.shiftKey) {
        const anchor = selectionAnchorIndex ?? selectedIndex;
        const start = Math.max(0, Math.min(anchor, index));
        const end = Math.min(displayItems.length - 1, Math.max(anchor, index));
        setSelectedPaths((prev) => {
          const next = isToggleMod ? new Set(prev) : new Set<string>();
          for (let i = start; i <= end; i++) {
            next.add(displayItems[i].path);
          }
          return next;
        });
        if (selectionAnchorIndex === null) {
          setSelectionAnchorIndex(anchor);
        }
        return;
      }

      if (isCheckbox || isToggleMod) {
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(item.path)) {
            next.delete(item.path);
          } else {
            next.add(item.path);
          }
          return next;
        });
        setSelectionAnchorIndex(index);
        return;
      }

      setSelectedPaths(new Set([item.path]));
      setSelectionAnchorIndex(index);
    },
    [displayItems, selectedIndex, selectionAnchorIndex]
  );

  const navigateTo = useCallback(
    (
      targetPath: string,
      direction: TransitionDirection = 'in',
      explicitFocusPath?: string | null
    ) => {
      if (direction === 'in' && currentPathRef.current !== targetPath) {
        lastSelectedByParentRef.current.set(currentPathRef.current, targetPath);
      }
      const focusHint =
        explicitFocusPath !== undefined
          ? explicitFocusPath
          : direction === 'out'
            ? (lastSelectedByParentRef.current.get(targetPath) ?? null)
            : null;
      return loadPath(targetPath, {
        direction,
        focusPath: focusHint,
        clearFilter: true,
        clearSelection: true,
      });
    },
    [loadPath]
  );

  const goBack = useCallback(() => {
    if (!listing.parentPath) return null;
    const childWeLeft = listing.path;
    lastSelectedByParentRef.current.set(listing.parentPath, childWeLeft);
    return loadPath(listing.parentPath, {
      direction: 'out',
      focusPath: childWeLeft,
      clearFilter: true,
      clearSelection: true,
    });
  }, [listing.parentPath, listing.path, loadPath]);

  const goRoot = useCallback(() => {
    if (listing.path === THIS_PC_PATH) return null;
    return loadPath(THIS_PC_PATH, {
      direction: 'out',
      focusPath: null,
      clearFilter: true,
      clearSelection: true,
    });
  }, [listing.path, loadPath]);

  const refresh = useCallback(
    (focusPathOverride?: string | null) =>
      reload(focusPathOverride !== undefined ? focusPathOverride : selectedItemPathRef.current),
    [reload]
  );

  return {
    currentPath,
    listing,
    sortedItems,
    displayItems,
    selectedIndex,
    stepCount,
    selectedItem,
    selectedPaths,
    setSelectedPaths,
    filterQuery,
    setFilterQuery,
    loading,
    transitionDirection,
    transitionToken,
    stepSelection,
    selectIndex,
    clearSelection,
    selectAll,
    toggleSelectAll,
    toggleSelectFocused,
    handleItemClick,
    loadPath,
    navigateTo,
    goBack,
    goRoot,
    refresh,
  };
}
