import type {
  AppSettings,
  BubbleApi,
  ElevatedRequest,
  JobAction,
  JobStatus,
  ClipboardMode,
  ConflictPolicy,
  ConflictResolutions,
  ListDirectoryOptions,
  SearchQueryOptions,
  ShellVerb,
  UndoRecord,
  DetailsColumn,
  DriveCommand,
} from '../../shared/types';

/** Methods that push events instead of answering a request. They do nothing in a browser. */
type EventMethod =
  | 'onDirectoryChanged'
  | 'onJobsChanged'
  | 'onOpenTargets'
  | 'onSearchProgress'
  | 'onSettingsChanged';
type InvokeMethod = Exclude<keyof BubbleApi, EventMethod | 'getPathForFile'>;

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
  method: InvokeMethod | 'listJobs',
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

function invoke<K extends InvokeMethod>(
  method: K,
  ...args: Parameters<BubbleApi[K]>
): ReturnType<BubbleApi[K]> {
  const electronApi = getElectronApi();
  if (electronApi) {
    const fn = electronApi[method] as (...fnArgs: Parameters<BubbleApi[K]>) => ReturnType<BubbleApi[K]>;
    return fn(...args);
  }
  const answer = callDevApi(method, args) as ReturnType<BubbleApi[K]>;
  if (JOB_METHODS.has(method)) void pollDevJobs(answer as Promise<unknown>);
  return answer;
}

/** The dev bridge can't push events, so it is asked about progress while something is running. */
const JOB_METHODS: ReadonlySet<InvokeMethod> = new Set<InvokeMethod>([
  'copyItems',
  'moveItems',
  'duplicateItems',
  'deleteItemsPermanent',
  'compressToZip',
  'extractZip',
]);
const devJobListeners = new Set<(jobs: JobStatus[]) => void>();

async function pollDevJobs(until: Promise<unknown>): Promise<void> {
  let running = true;
  const stop = (): void => {
    running = false;
  };
  until.then(stop, stop);
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const jobs = running ? await callDevApi<JobStatus[]>('listJobs', []).catch(() => []) : [];
    for (const listener of devJobListeners) listener(jobs);
    if (!running) return;
  }
}

function subscribe<K extends EventMethod>(
  method: K,
  callback: Parameters<BubbleApi[K]>[0]
): () => void {
  const subscribeTo = getElectronApi()?.[method] as
    | ((cb: Parameters<BubbleApi[K]>[0]) => () => void)
    | undefined;
  return subscribeTo ? subscribeTo(callback) : () => {};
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
  extractZip: (zipPath: string, destDir?: string, only?: string[]) =>
    invoke('extractZip', zipPath, destDir, only),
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
  onDirectoryChanged: (callback) => subscribe('onDirectoryChanged', callback),
  claimLaunchTargets: () => invoke('claimLaunchTargets'),
  onOpenTargets: (callback) => subscribe('onOpenTargets', callback),
  openNewWindow: (targetPath?: string) => invoke('openNewWindow', targetPath),
  onSettingsChanged: (callback) => subscribe('onSettingsChanged', callback),
  getFileManagerStatus: () => invoke('getFileManagerStatus'),
  setFileManagerEnabled: (enabled: boolean) => invoke('setFileManagerEnabled', enabled),
  getItemDetails: (paths: string[], columns: DetailsColumn[]) => invoke('getItemDetails', paths, columns),
  listRecycleBin: () => invoke('listRecycleBin'),
  emptyRecycleBin: () => invoke('emptyRecycleBin'),
  runDriveCommand: (command: DriveCommand, target: string, label?: string) => invoke('runDriveCommand', command, target, label),
  connectShare: (targetPath: string) => invoke('connectShare', targetPath),
  setCloudPinned: (paths: string[], pinned: boolean) => invoke('setCloudPinned', paths, pinned),
  getThumbnail: (filePath: string, size: number) => invoke('getThumbnail', filePath, size),
  getFileIcon: (filePath: string) => invoke('getFileIcon', filePath),
  cancelSearch: (searchId: number) => invoke('cancelSearch', searchId),
  listArchive: (zipPath: string) => invoke('listArchive', zipPath),
  openArchiveEntry: (zipPath: string, entryPath: string) => invoke('openArchiveEntry', zipPath, entryPath),
  onSearchProgress: (callback) => subscribe('onSearchProgress', callback),
  onJobsChanged: (callback) => {
    if (isElectronRenderer()) return subscribe('onJobsChanged', callback);
    devJobListeners.add(callback);
    return () => devJobListeners.delete(callback);
  },
  controlJob: (id: number, action: JobAction) => invoke('controlJob', id, action),
  runElevated: (request: ElevatedRequest) => invoke('runElevated', request),
  createShortcuts: (targetPaths: string[]) => invoke('createShortcuts', targetPaths),
  runShellVerb: (paths: string[], verb: ShellVerb) => invoke('runShellVerb', paths, verb),
  showShellMenu: (paths: string[], isBackground?: boolean) => invoke('showShellMenu', paths, isBackground),
  pasteClipboardImage: (destDir: string) => invoke('pasteClipboardImage', destDir),
  clearClipboardFiles: (token: number) => invoke('clearClipboardFiles', token),
  writeClipboardFiles: (paths: string[], mode: ClipboardMode) => invoke('writeClipboardFiles', paths, mode),
  readClipboardFiles: () => invoke('readClipboardFiles'),
  saveNewFile: (destDir: string, name: string, bytes: Uint8Array) => invoke('saveNewFile', destDir, name, bytes),
  getPathForFile: (file: File) => getElectronApi()?.getPathForFile(file) ?? '',
  startDrag: (paths: string[]) => invoke('startDrag', paths),
};
