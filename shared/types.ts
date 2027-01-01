/** Sentinel path representing the root "This PC" bubble showing all system drives. */
export const THIS_PC_PATH = '__THIS_PC__';

export type FsItemKind = 'drive' | 'folder' | 'file';

export interface DriveMeta {
  letter: string;
  label: string;
  driveType: string;
  format?: string;
  totalBytes?: number;
  freeBytes?: number;
}

export interface FsItem {
  name: string;
  path: string;
  kind: FsItemKind;
  extension?: string;
  sizeBytes?: number;
  modifiedMs?: number;
  createdMs?: number;
  isHidden?: boolean;
  isReadOnly?: boolean;
  isSymlink?: boolean;
  driveMeta?: DriveMeta;
}

export interface BreadcrumbItem {
  label: string;
  path: string;
}

export interface DirectoryListing {
  path: string;
  displayName: string;
  parentPath: string | null;
  breadcrumbs: BreadcrumbItem[];
  items: FsItem[];
  error?: string;
}

export type ViewMode = 'orbit' | 'details' | 'grid';
export type SortField = 'name' | 'modified' | 'size' | 'type';
export type SortDirection = 'asc' | 'desc';

export type KeybindAction =
  | 'scrollNext'
  | 'scrollPrev'
  | 'openFolder'
  | 'openFile'
  | 'openInIde'
  | 'openCurrentInIde'
  | 'goBack'
  | 'goRoot'
  | 'openInExplorer'
  | 'toggleFoldersOnly'
  | 'toggleHidden'
  | 'quickFilter'
  | 'openSettings'
  | 'navHistoryBack'
  | 'navHistoryForward'
  | 'focusAddressBar'
  | 'refreshDir'
  | 'newTab'
  | 'closeTab'
  | 'nextTab'
  | 'prevTab'
  | 'newFolder'
  | 'newFile'
  | 'renameItem'
  | 'copyItems'
  | 'cutItems'
  | 'pasteItems'
  | 'duplicateItems'
  | 'copyPath'
  | 'trashItems'
  | 'deletePermanent'
  | 'undoAction'
  | 'selectAll'
  | 'toggleSelectFocused'
  | 'compressZip'
  | 'showProperties'
  | 'openTerminal'
  | 'deepSearch'
  | 'togglePreview'
  | 'toggleQuickAccess'
  | 'viewOrbit'
  | 'viewDetails'
  | 'viewGrid';

export type KeybindCategory = 'Navigation' | 'Opening' | 'File Operations' | 'View & App';

export type ConflictGroup = 'global' | 'folder' | 'file';

export interface KeybindActionMeta {
  action: KeybindAction;
  label: string;
  description: string;
  category: KeybindCategory;
  conflictGroup: ConflictGroup;
}

export interface IdeConfig {
  id: string;
  name: string;
  executable: string;
  argsTemplate: string[];
  isCustom?: boolean;
  detected?: boolean;
  detectedPath?: string;
}

export type ShiftEnterTarget = 'focused' | 'current';
export type ScrollSensitivity = 'snappy' | 'balanced' | 'smooth';
export type AnimationSpeed = 'normal' | 'fast' | 'reduced';

export interface AppSettings {
  version: number;
  selectedIdeId: string;
  customIdes: IdeConfig[];
  keybinds: Record<KeybindAction, string[]>;
  foldersOnly: boolean;
  showHidden: boolean;
  shiftEnterTarget: ShiftEnterTarget;
  minimizeOnIdeOpen: boolean;
  invertScroll: boolean;
  scrollSensitivity: ScrollSensitivity;
  maxVisibleBubbles: number;
  animationSpeed: AnimationSpeed;
  defaultViewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
  showPreviewPane: boolean;
  showQuickAccess: boolean;
  showStatusBar: boolean;
  pinnedFolders: BreadcrumbItem[];
  recentFolders: BreadcrumbItem[];
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export interface ListDirectoryOptions {
  foldersOnly: boolean;
  showHidden: boolean;
}

export type ConflictPolicy = 'ask' | 'replace' | 'keepBoth' | 'skip';

export interface FileConflictItem {
  sourcePath: string;
  destPath: string;
  name: string;
  isDirectory: boolean;
}

export type UndoRecord =
  | { kind: 'create'; paths: string[] }
  | { kind: 'rename'; oldPath: string; newPath: string }
  | { kind: 'copy'; createdPaths: string[] }
  | { kind: 'move'; moves: Array<{ fromPath: string; toPath: string }> };

export interface TransferResult {
  ok: boolean;
  error?: string;
  createdPaths: string[];
  conflicts?: FileConflictItem[];
  undoRecord?: UndoRecord;
}

export interface KnownFolderEntry {
  id: string;
  label: string;
  path: string;
  icon:
    | 'thispc'
    | 'home'
    | 'desktop'
    | 'downloads'
    | 'documents'
    | 'pictures'
    | 'music'
    | 'videos'
    | 'trash';
}

export interface FilePreviewData {
  ok: boolean;
  kind: 'text' | 'image' | 'archive' | 'binary' | 'folder' | 'drive' | 'error';
  text?: string;
  truncated?: boolean;
  dataUrl?: string;
  mimeType?: string;
  archiveEntries?: Array<{ path: string; sizeBytes: number; isDirectory: boolean }>;
  childCount?: number;
  error?: string;
}

export interface ItemProperties {
  name: string;
  path: string;
  kind: FsItemKind;
  extension?: string;
  sizeBytes: number;
  fileCount?: number;
  folderCount?: number;
  createdMs?: number;
  modifiedMs?: number;
  accessedMs?: number;
  isReadOnly: boolean;
  isHidden: boolean;
  isSymlink: boolean;
  driveMeta?: DriveMeta;
}

export interface SearchQueryOptions {
  rootPath: string;
  query: string;
  showHidden: boolean;
  foldersOnly: boolean;
  maxResults?: number;
}

export interface SearchResult {
  ok: boolean;
  matches: FsItem[];
  truncated: boolean;
  error?: string;
}

export interface BubbleApi {
  listDirectory: (targetPath: string, options: ListDirectoryOptions) => Promise<DirectoryListing>;
  openFile: (filePath: string) => Promise<ActionResult>;
  revealInExplorer: (targetPath: string) => Promise<ActionResult>;
  openInIde: (ideId: string, targetPath: string) => Promise<ActionResult>;
  detectIdes: () => Promise<IdeConfig[]>;
  pickExecutable: () => Promise<string | null>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (settings: AppSettings) => Promise<AppSettings>;
  resetSettings: () => Promise<AppSettings>;
  minimizeWindow: () => Promise<void>;
  resolvePathInput: (rawInput: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
  getKnownFolders: () => Promise<KnownFolderEntry[]>;
  createFolder: (parentPath: string, name: string) => Promise<TransferResult>;
  createFile: (
    parentPath: string,
    name: string,
    initialContent?: string
  ) => Promise<TransferResult>;
  renameItem: (targetPath: string, newName: string) => Promise<TransferResult>;
  copyItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy
  ) => Promise<TransferResult>;
  moveItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy
  ) => Promise<TransferResult>;
  duplicateItems: (sourcePaths: string[]) => Promise<TransferResult>;
  trashItems: (targetPaths: string[]) => Promise<ActionResult>;
  deleteItemsPermanent: (targetPaths: string[]) => Promise<ActionResult>;
  undoOperation: (record: UndoRecord) => Promise<ActionResult>;
  compressToZip: (sourcePaths: string[], destZipPath?: string) => Promise<TransferResult>;
  extractZip: (zipPath: string, destDir?: string) => Promise<TransferResult>;
  readFilePreview: (targetPath: string) => Promise<FilePreviewData>;
  getItemProperties: (
    targetPath: string
  ) => Promise<{ ok: boolean; properties?: ItemProperties; error?: string }>;
  computeChecksum: (filePath: string) => Promise<{ ok: boolean; sha256?: string; error?: string }>;
  setReadOnly: (targetPath: string, readOnly: boolean) => Promise<ActionResult>;
  searchDirectory: (options: SearchQueryOptions) => Promise<SearchResult>;
  openTerminal: (targetPath: string) => Promise<ActionResult>;
  openWithDialog: (filePath: string) => Promise<ActionResult>;
  openRecycleBin: () => Promise<ActionResult>;
  writeClipboardText: (text: string) => Promise<ActionResult>;
  watchDirectory: (targetPath: string) => Promise<void>;
  onDirectoryChanged: (callback: (changedPath: string) => void) => () => void;
}
