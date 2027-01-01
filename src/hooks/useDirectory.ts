import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { THIS_PC_PATH, type DirectoryListing, type FsItem } from '../../shared/types';
import { wrapIndex } from '../utils/orbitLayout';

export type TransitionDirection = 'in' | 'out' | 'none';

const INITIAL_LISTING: DirectoryListing = {
  path: THIS_PC_PATH,
  displayName: 'This PC',
  parentPath: null,
  breadcrumbs: [{ label: 'This PC', path: THIS_PC_PATH }],
  items: [],
};

export interface UseDirectoryOptions {
  foldersOnly: boolean;
  showHidden: boolean;
}

export function useDirectory({ foldersOnly, showHidden }: UseDirectoryOptions) {
  const [currentPath, setCurrentPath] = useState<string>(THIS_PC_PATH);
  const [listing, setListing] = useState<DirectoryListing>(INITIAL_LISTING);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [transitionDirection, setTransitionDirection] = useState<TransitionDirection>('none');
  const [transitionToken, setTransitionToken] = useState<number>(0);

  const lastSelectedByParentRef = useRef<Map<string, string>>(new Map());
  const requestIdRef = useRef<number>(0);
  const pendingFocusPathRef = useRef<string | null>(null);
  const currentPathRef = useRef<string>(THIS_PC_PATH);
  currentPathRef.current = currentPath;

  const filteredItems = useMemo<FsItem[]>(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return listing.items;
    return listing.items.filter((item) => item.name.toLowerCase().includes(q));
  }, [listing.items, filterQuery]);

  const selectedItem = filteredItems[selectedIndex] ?? null;

  const loadPath = useCallback(
    async (
      targetPath: string,
      direction: TransitionDirection,
      focusChildPath?: string | null
    ) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      pendingFocusPathRef.current = focusChildPath ?? null;

      try {
        const result = await window.bubbleApi.listDirectory(targetPath, {
          foldersOnly,
          showHidden,
        });

        if (requestId !== requestIdRef.current) return;

        setListing(result);
        setCurrentPath(result.path);
        setFilterQuery('');

        if (direction !== 'none') {
          setTransitionDirection(direction);
          setTransitionToken((t) => t + 1);
        }

        const focusTarget = pendingFocusPathRef.current;
        if (focusTarget) {
          const idx = result.items.findIndex(
            (item) => item.path.toLowerCase() === focusTarget.toLowerCase()
          );
          setSelectedIndex(idx >= 0 ? idx : 0);
        } else {
          setSelectedIndex(0);
        }
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setListing({
          path: targetPath,
          displayName: targetPath === THIS_PC_PATH ? 'This PC' : targetPath,
          parentPath: targetPath === THIS_PC_PATH ? null : THIS_PC_PATH,
          breadcrumbs: [{ label: 'This PC', path: THIS_PC_PATH }],
          items: [],
          error: err instanceof Error ? err.message : 'Failed to load directory.',
        });
        setSelectedIndex(0);
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [foldersOnly, showHidden]
  );

  // Initial load always starts at "This PC"
  useEffect(() => {
    void loadPath(currentPathRef.current, 'none', selectedItem?.path ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foldersOnly, showHidden]);

  // Keep selectedIndex within bounds when filter changes
  useEffect(() => {
    if (filteredItems.length === 0) {
      if (selectedIndex !== 0) setSelectedIndex(0);
      return;
    }
    if (selectedIndex >= filteredItems.length) {
      setSelectedIndex(0);
    }
  }, [filteredItems.length, selectedIndex]);

  const stepSelection = useCallback(
    (delta: number) => {
      if (filteredItems.length === 0) return;
      setSelectedIndex((prev) => wrapIndex(prev + delta, filteredItems.length));
    },
    [filteredItems.length]
  );

  const selectIndex = useCallback(
    (idx: number) => {
      if (filteredItems.length === 0) return;
      setSelectedIndex(wrapIndex(idx, filteredItems.length));
    },
    [filteredItems.length]
  );

  const navigateTo = useCallback(
    (targetPath: string, direction: TransitionDirection = 'in') => {
      if (direction === 'in' && currentPathRef.current !== targetPath) {
        lastSelectedByParentRef.current.set(currentPathRef.current, targetPath);
      }
      const focusHint =
        direction === 'out' ? lastSelectedByParentRef.current.get(targetPath) ?? null : null;
      void loadPath(targetPath, direction, focusHint);
    },
    [loadPath]
  );

  const goBack = useCallback(() => {
    if (!listing.parentPath) return;
    const childWeLeft = listing.path;
    lastSelectedByParentRef.current.set(listing.parentPath, childWeLeft);
    void loadPath(listing.parentPath, 'out', childWeLeft);
  }, [listing.parentPath, listing.path, loadPath]);

  const goRoot = useCallback(() => {
    if (listing.path === THIS_PC_PATH) return;
    void loadPath(THIS_PC_PATH, 'out', null);
  }, [listing.path, loadPath]);

  const refresh = useCallback(() => {
    void loadPath(currentPathRef.current, 'none', selectedItem?.path ?? null);
  }, [loadPath, selectedItem?.path]);

  return {
    currentPath,
    listing,
    filteredItems,
    selectedIndex,
    selectedItem,
    filterQuery,
    setFilterQuery,
    loading,
    transitionDirection,
    transitionToken,
    stepSelection,
    selectIndex,
    navigateTo,
    goBack,
    goRoot,
    refresh,
  };
}
