import type {
  AppSettings,
  BubbleApi,
  ConflictPolicy,
  ConflictResolutions,
  ListDirectoryOptions,
  SearchQueryOptions,
  UndoRecord,
} from '../../shared/types';

function getElectronApi(): BubbleApi | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const win = window as { bubbleApi?: BubbleApi };
  return win.bubbleApi;
}

/** Returns true when running inside Electron with the preload `window.bubbleApi` bridge. */
export function isElectronRenderer(): boolean {
  return Boolean(getElectronApi());
}

function trimTrailingUndefined(args: unknown[]): unknown[] {
  let end = args.length;
  while (end > 0 && args[end - 1] === undefined) {
    end -= 1;
  }
  return args.slice(0, end);
}

async function callDevApi<T>(
  method: Exclude<keyof BubbleApi, 'onDirectoryChanged'>,
  rawArgs: unknown[]
): Promise<T> {
  const args = trimTrailingUndefined(rawArgs);
  const response = await fetch(`/__bubble_dev_api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ args }),
  });

  if (!response.ok) {
    let message = `Dev API error (${response.status} ${response.statusText}) calling ${method}`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (payload && typeof payload.error === 'string' && payload.error.trim()) {
        message = payload.error;
      }
    } catch {
      // Ignore non-JSON error responses
    }
    throw new Error(message);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

function invoke<K extends Exclude<keyof BubbleApi, 'onDirectoryChanged'>>(
  method: K,
  ...args: Parameters<BubbleApi[K]>
): ReturnType<BubbleApi[K]> {
  const electronApi = getElectronApi();
  if (electronApi) {
    const fn = electronApi[method] as (...fnArgs: Parameters<BubbleApi[K]>) => ReturnType<BubbleApi[K]>;
    return fn(...args);
  }
  return callDevApi(method, args) as ReturnType<BubbleApi[K]>;
}

/**
 * Unified BubbleExplorer API client that delegates to Electron preload IPC when available,
 * and falls back to the Vite dev HTTP bridge (`POST /__bubble_dev_api/<method>`) in browsers.
 */
export const bubbleApi: BubbleApi = {
  listDirectory: (targetPath: string, options: ListDirectoryOptions) =>
    invoke('listDirectory', targetPath, options),
  openFile: (filePath: string) => invoke('openFile', filePath),
  revealInExplorer: (targetPath: string) => invoke('revealInExplorer', targetPath),
  openInIde: (ideId: string, targetPath: string) => invoke('openInIde', ideId, targetPath),
  detectIdes: () => invoke('detectIdes'),
  pickExecutable: () => invoke('pickExecutable'),
  getSettings: () => invoke('getSettings'),
  saveSettings: (settings: AppSettings) => invoke('saveSettings', settings),
  resetSettings: () => invoke('resetSettings'),
  minimizeWindow: () => invoke('minimizeWindow'),
  resolvePathInput: (rawInput: string) => invoke('resolvePathInput', rawInput),
  getKnownFolders: () => invoke('getKnownFolders'),
  createFolder: (parentPath: string, name: string) => invoke('createFolder', parentPath, name),
  createFile: (parentPath: string, name: string, initialContent?: string) =>
    invoke('createFile', parentPath, name, initialContent),
  renameItem: (targetPath: string, newName: string) => invoke('renameItem', targetPath, newName),
  copyItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => invoke('copyItems', sourcePaths, destDir, conflictPolicy, resolutions),
  moveItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => invoke('moveItems', sourcePaths, destDir, conflictPolicy, resolutions),
  duplicateItems: (sourcePaths: string[]) => invoke('duplicateItems', sourcePaths),
  trashItems: (targetPaths: string[]) => invoke('trashItems', targetPaths),
  deleteItemsPermanent: (targetPaths: string[]) => invoke('deleteItemsPermanent', targetPaths),
  undoOperation: (record: UndoRecord) => invoke('undoOperation', record),
  compressToZip: (sourcePaths: string[], destZipPath?: string) =>
    invoke('compressToZip', sourcePaths, destZipPath),
  extractZip: (zipPath: string, destDir?: string) => invoke('extractZip', zipPath, destDir),
  readFilePreview: (targetPath: string) => invoke('readFilePreview', targetPath),
  getItemProperties: (targetPath: string) => invoke('getItemProperties', targetPath),
  computeChecksum: (filePath: string) => invoke('computeChecksum', filePath),
  setReadOnly: (targetPath: string, readOnly: boolean) =>
    invoke('setReadOnly', targetPath, readOnly),
  searchDirectory: (options: SearchQueryOptions) => invoke('searchDirectory', options),
  openTerminal: (targetPath: string) => invoke('openTerminal', targetPath),
  openWithDialog: (filePath: string) => invoke('openWithDialog', filePath),
  openRecycleBin: () => invoke('openRecycleBin'),
  writeClipboardText: (text: string) => invoke('writeClipboardText', text),
  watchDirectory: (targetPath: string) => invoke('watchDirectory', targetPath),
  onDirectoryChanged: (callback: (changedPath: string) => void) => {
    const electronApi = getElectronApi();
    if (electronApi) {
      return electronApi.onDirectoryChanged(callback);
    }
    // In browser dev mode, avoid opening unsupported SSE connections that log 404 console errors.
    return () => {};
  },
};
