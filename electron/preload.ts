import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type {
  AppSettings,
  BubbleApi,
  ElevatedRequest,
  JobAction,
  ClipboardMode,
  ConflictPolicy,
  ConflictResolutions,
  ListDirectoryOptions,
  SearchQueryOptions,
  ShellVerb,
  UndoRecord,
  DetailsColumn,
  DriveCommand,
} from '../shared/types';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: BubbleApi = {
  listDirectory: (targetPath: string, options: ListDirectoryOptions) =>
    ipcRenderer.invoke('fs:list', targetPath, options),
  openFile: (filePath: string) => ipcRenderer.invoke('fs:openFile', filePath),
  revealInExplorer: (targetPath: string) => ipcRenderer.invoke('fs:reveal', targetPath),
  openInIde: (ideId: string, targetPath: string) => ipcRenderer.invoke('ide:open', ideId, targetPath),
  detectIdes: () => ipcRenderer.invoke('ide:detect'),
  pickExecutable: () => ipcRenderer.invoke('ide:pickExecutable'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: AppSettings) => ipcRenderer.invoke('settings:save', settings),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  resolvePathInput: (rawInput: string) => ipcRenderer.invoke('fs:resolvePath', rawInput),
  getKnownFolders: () => ipcRenderer.invoke('fs:knownFolders'),
  createFolder: (parentPath: string, name: string) =>
    ipcRenderer.invoke('fs:createFolder', parentPath, name),
  createFile: (parentPath: string, name: string, initialContent?: string) =>
    ipcRenderer.invoke('fs:createFile', parentPath, name, initialContent),
  renameItem: (targetPath: string, newName: string) =>
    ipcRenderer.invoke('fs:rename', targetPath, newName),
  copyItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => ipcRenderer.invoke('fs:copy', sourcePaths, destDir, conflictPolicy, resolutions),
  moveItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => ipcRenderer.invoke('fs:move', sourcePaths, destDir, conflictPolicy, resolutions),
  duplicateItems: (sourcePaths: string[]) => ipcRenderer.invoke('fs:duplicate', sourcePaths),
  trashItems: (targetPaths: string[]) => ipcRenderer.invoke('fs:trash', targetPaths),
  deleteItemsPermanent: (targetPaths: string[]) =>
    ipcRenderer.invoke('fs:deletePermanent', targetPaths),
  undoOperation: (record: UndoRecord) => ipcRenderer.invoke('fs:undo', record),
  compressToZip: (sourcePaths: string[], destZipPath?: string) =>
    ipcRenderer.invoke('fs:compressZip', sourcePaths, destZipPath),
  extractZip: (zipPath: string, destDir?: string, only?: string[]) =>
    ipcRenderer.invoke('fs:extractZip', zipPath, destDir, only),
  readFilePreview: (targetPath: string) => ipcRenderer.invoke('fs:preview', targetPath),
  getItemProperties: (targetPath: string) => ipcRenderer.invoke('fs:properties', targetPath),
  computeChecksum: (filePath: string) => ipcRenderer.invoke('fs:checksum', filePath),
  setReadOnly: (targetPath: string, readOnly: boolean) =>
    ipcRenderer.invoke('fs:setReadOnly', targetPath, readOnly),
  searchDirectory: (options: SearchQueryOptions) => ipcRenderer.invoke('fs:search', options),
  openTerminal: (targetPath: string) => ipcRenderer.invoke('shell:openTerminal', targetPath),
  openWithDialog: (filePath: string) => ipcRenderer.invoke('shell:openWith', filePath),
  openRecycleBin: () => ipcRenderer.invoke('shell:openRecycleBin'),
  writeClipboardText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
  watchDirectory: (targetPath: string) => ipcRenderer.invoke('fs:watch', targetPath),
  onDirectoryChanged: (callback) => subscribe('fs:changed', callback),
  claimLaunchTargets: () => ipcRenderer.invoke('app:claimLaunchTargets'),
  onOpenTargets: (callback) => subscribe('app:openTargets', callback),
  openNewWindow: (targetPath?: string) => ipcRenderer.invoke('window:new', targetPath),
  onSettingsChanged: (callback) => subscribe('settings:changed', callback),
  getFileManagerStatus: () => ipcRenderer.invoke('fileManager:status'),
  setFileManagerEnabled: (enabled: boolean) => ipcRenderer.invoke('fileManager:set', enabled),
  getItemDetails: (paths: string[], columns: DetailsColumn[]) => ipcRenderer.invoke('fs:details', paths, columns),
  listRecycleBin: () => ipcRenderer.invoke('recycleBin:list'),
  emptyRecycleBin: () => ipcRenderer.invoke('recycleBin:empty'),
  runDriveCommand: (command: DriveCommand, target: string, label?: string) => ipcRenderer.invoke('drive:command', command, target, label),
  connectShare: (targetPath: string) => ipcRenderer.invoke('network:connect', targetPath),
  setCloudPinned: (paths: string[], pinned: boolean) => ipcRenderer.invoke('fs:cloudPinned', paths, pinned),
  getThumbnail: (filePath: string, size: number) => ipcRenderer.invoke('fs:thumbnail', filePath, size),
  getFileIcon: (filePath: string) => ipcRenderer.invoke('fs:icon', filePath),
  cancelSearch: (searchId: number) => ipcRenderer.invoke('fs:cancelSearch', searchId),
  listArchive: (zipPath: string) => ipcRenderer.invoke('fs:listArchive', zipPath),
  openArchiveEntry: (zipPath: string, entryPath: string) => ipcRenderer.invoke('fs:openArchiveEntry', zipPath, entryPath),
  onSearchProgress: (callback) => subscribe('search:progress', callback),
  onJobsChanged: (callback) => subscribe('jobs:changed', callback),
  controlJob: (id: number, action: JobAction) => ipcRenderer.invoke('jobs:control', id, action),
  runElevated: (request: ElevatedRequest) => ipcRenderer.invoke('fs:elevated', request),
  createShortcuts: (targetPaths: string[]) => ipcRenderer.invoke('fs:createShortcuts', targetPaths),
  runShellVerb: (paths: string[], verb: ShellVerb) => ipcRenderer.invoke('shell:verb', paths, verb),
  showShellMenu: (paths: string[], isBackground?: boolean) => ipcRenderer.invoke('shell:menu', paths, isBackground),
  pasteClipboardImage: (destDir: string) => ipcRenderer.invoke('clipboard:pasteImage', destDir),
  clearClipboardFiles: (token: number) => ipcRenderer.invoke('clipboard:clearFiles', token),
  writeClipboardFiles: (paths: string[], mode: ClipboardMode) => ipcRenderer.invoke('clipboard:writeFiles', paths, mode),
  readClipboardFiles: () => ipcRenderer.invoke('clipboard:readFiles'),
  saveNewFile: (destDir: string, name: string, bytes: Uint8Array) => ipcRenderer.invoke('fs:saveNew', destDir, name, bytes),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  startDrag: (paths: string[]) => ipcRenderer.invoke('shell:startDrag', paths),
};

contextBridge.exposeInMainWorld('bubbleApi', api);
