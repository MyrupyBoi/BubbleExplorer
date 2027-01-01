import { useCallback, useEffect, useRef, useState } from 'react';
import type { FsItem, SearchKind, SearchQueryOptions } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';

const DAY_MS = 86_400_000;
const MB = 1024 * 1024;

export const DATE_FILTERS = {
  day: { label: 'Last 24 hours', days: 1 },
  week: { label: 'Last 7 days', days: 7 },
  month: { label: 'Last 30 days', days: 30 },
  year: { label: 'Last 12 months', days: 365 },
} as const;

export const SIZE_FILTERS = {
  small: { label: 'Under 1 MB', minBytes: undefined, maxBytes: MB },
  medium: { label: '1 to 100 MB', minBytes: MB, maxBytes: 100 * MB },
  large: { label: '100 MB to 1 GB', minBytes: 100 * MB, maxBytes: 1024 * MB },
  huge: { label: 'Over 1 GB', minBytes: 1024 * MB, maxBytes: undefined },
} as const;

export interface SearchFilters {
  kind: SearchKind | '';
  date: keyof typeof DATE_FILTERS | '';
  size: keyof typeof SIZE_FILTERS | '';
}

const NO_FILTERS: SearchFilters = { kind: '', date: '', size: '' };

export function toSearchOptions(
  filters: SearchFilters,
  now: number
): Pick<SearchQueryOptions, 'kind' | 'modifiedAfter' | 'minBytes' | 'maxBytes'> {
  const size = filters.size ? SIZE_FILTERS[filters.size] : undefined;
  return {
    kind: filters.kind || undefined,
    modifiedAfter: filters.date ? now - DATE_FILTERS[filters.date].days * DAY_MS : undefined,
    minBytes: size?.minBytes,
    maxBytes: size?.maxBytes,
  };
}

export interface DeepSearchScope {
  rootPath: string;
  showHidden: boolean;
  foldersOnly: boolean;
}

interface SearchState {
  results: FsItem[];
  scanned: number;
  loading: boolean;
  truncated: boolean;
  error?: string;
}

const IDLE: SearchState = { results: [], scanned: 0, loading: false, truncated: false };

/** Ids stay unique across tabs and searches of this window. */
let lastSearchId = 0;

export function useDeepSearch({ rootPath, showHidden, foldersOnly }: DeepSearchScope) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const [state, setState] = useState<SearchState>(IDLE);
  const activeIdRef = useRef(0);

  const stop = useCallback(() => {
    if (activeIdRef.current) void bubbleApi.cancelSearch(activeIdRef.current).catch(() => {});
    activeIdRef.current = 0;
  }, []);

  useEffect(
    () =>
      bubbleApi.onSearchProgress(({ searchId, matches, scanned }) => {
        if (searchId !== activeIdRef.current) return;
        setState((current) => ({
          ...current,
          scanned,
          results: matches.length > 0 ? [...current.results, ...matches] : current.results,
        }));
      }),
    []
  );

  const run = useCallback(
    async (text: string, nextFilters: SearchFilters = filters) => {
      stop();
      if (!text.trim()) {
        setState(IDLE);
        return;
      }
      const searchId = ++lastSearchId;
      activeIdRef.current = searchId;
      setState({ ...IDLE, loading: true });
      const result = await bubbleApi
        .searchDirectory({
          searchId,
          rootPath,
          query: text.trim(),
          showHidden,
          foldersOnly,
          ...toSearchOptions(nextFilters, Date.now()),
        })
        .catch((err: unknown) => ({
          ok: false,
          matches: [],
          truncated: false,
          error: err instanceof Error ? err.message : 'Search failed.',
        }));
      if (searchId !== activeIdRef.current) return;
      activeIdRef.current = 0;
      setState((current) => ({
        results: result.matches,
        scanned: current.scanned,
        loading: false,
        truncated: result.truncated,
        error: result.ok ? undefined : (result.error ?? 'Search failed.'),
      }));
    },
    [filters, foldersOnly, rootPath, showHidden, stop]
  );

  const changeFilters = useCallback(
    (next: SearchFilters) => {
      setFilters(next);
      void run(query, next);
    },
    [query, run]
  );

  /** Ends the search and keeps what it found so far. */
  const cancel = useCallback(() => {
    stop();
    setState((current) => ({ ...current, loading: false }));
  }, [stop]);

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => {
    cancel();
    setIsOpen(false);
  }, [cancel]);

  // Results of another folder would be misleading.
  useEffect(() => {
    stop();
    setState(IDLE);
  }, [rootPath, stop]);

  return { ...state, isOpen, query, filters, setQuery, changeFilters, run, cancel, open, close };
}
