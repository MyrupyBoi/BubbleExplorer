/** Sentinel path representing the root "This PC" bubble showing all system drives. */
export const THIS_PC_PATH = '__THIS_PC__';

/** Stands for the computers on the network. */
export const NETWORK_PATH = '__NETWORK__';

/** True for places that are not folders, so nothing can be created in or dropped on them. */
export function isVirtualPath(targetPath: string): boolean {
  return (
    targetPath === THIS_PC_PATH ||
    targetPath === NETWORK_PATH ||
    /^\\\\[^\\/]+\\?$/.test(targetPath)
  );
}

export type FsItemKind = 'drive' | 'folder' | 'file';

export interface DriveMeta {
  letter: string;
  label: string;
  driveType: string;
  format?: string;
  totalBytes?: number;
  freeBytes?: number;
  /** Removable, external or a disc, so it can be ejected. */
  isEjectable?: boolean;
  isNetwork?: boolean;
}

/** OneDrive and similar: only online, also on this PC, or always kept on this PC. */
export type CloudStatus = 'online' | 'local' | 'pinned';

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
  cloudStatus?: CloudStatus;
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
  /** Signing in to the server may help. */
  canSignIn?: boolean;
}

/** A folder to show in its own tab, optionally with one item focused. */
export interface LaunchTarget {
  path: string;
  focusPath?: string;
  /** Focus the item in the tab that is already open for this folder, instead of adding one. */
  reveal?: boolean;
}

export type ViewMode = 'orbit' | 'details' | 'grid';
export type SortField = 'name' | 'modified' | 'created' | 'size' | 'type';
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
  | 'newWindow'
  | 'showMoreOptions'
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

/** Columns of the details view that can be switched on. */
export const DETAILS_COLUMNS = [
  'created',
  'dimensions',
  'length',
  'dateTaken',
  'title',
  'authors',
  'artists',
  'album',
  'tags',
] as const;
export type DetailsColumn = (typeof DETAILS_COLUMNS)[number];

export interface FolderView {
  viewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
}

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
  /** Extra columns in the details view. */
  detailsColumns: DetailsColumn[];
  /** Remembers the view and sort order of each folder in `folderViews`. */
  rememberFolderViews: boolean;
  /** By path in lower case with forward slashes, in the order they were set. */
  folderViews: Record<string, FolderView>;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** Windows commands that the app may run on items. */
export type ShellVerb = 'properties' | 'print' | 'runas';

export interface ShellMenuResult extends ActionResult {
  /** A command that the app has to carry out itself, such as `rename` or `copy`. */
  verb?: string;
}

export type ClipboardMode = 'copy' | 'cut';

export interface ClipboardFiles {
  paths: string[];
  mode: ClipboardMode;
  /** There is a picture instead, which can be pasted as a new file. */
  hasImage: boolean;
  /** Changes whenever the clipboard does. */
  token: number;
}

export interface OpenFileResult extends ActionResult {
  /** Set instead of opening anything when the item is a folder or a shortcut to one. */
  navigateTo?: string;
}

export interface FileManagerStatus {
  /** False outside Windows and in development builds, which have no stable path to register. */
  supported: boolean;
  /** Read from the registry, never from a saved setting. */
  state: 'on' | 'off' | 'needsRepair';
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
  /** Path inside the transferred selection, e.g. `Photos\\2024\\a.jpg`. */
  displayPath: string;
  isDirectory: boolean;
  /** False when one side is a folder and the other is a file. */
  canReplace: boolean;
  sourceSizeBytes?: number;
  sourceModifiedMs?: number;
  destSizeBytes?: number;
  destModifiedMs?: number;
}

/** Answers for individual conflicts, keyed by `FileConflictItem.destPath`. */
export type ConflictResolutions = Record<string, Exclude<ConflictPolicy, 'ask'>>;

/** A file that a transfer replaced, and where it is kept until the undo entry expires. */
export interface ReplacedItem {
  originalPath: string;
  backupPath: string;
}

export interface TrashedItem {
  originalPath: string;
  /** Where the item is inside the Recycle Bin, or `null` if the OS did not say. */
  trashedPath: string | null;
}

export type UndoRecord =
  | { kind: 'create'; paths: string[] }
  | { kind: 'rename'; oldPath: string; newPath: string }
  | { kind: 'copy'; createdPaths: string[]; replaced?: ReplacedItem[] }
  | {
      kind: 'move';
      moves: Array<{ fromPath: string; toPath: string }>;
      replaced?: ReplacedItem[];
      /** Folders the move created, removed on undo if they end up empty. */
      createdDirs?: string[];
      /** Source folders the move emptied into an existing folder, recreated on undo. */
      removedDirs?: string[];
    }
  | { kind: 'trash'; items: TrashedItem[] }
  | { kind: 'irreversible' };

export interface UndoResult extends ActionResult {
  /** What is still left to undo after a partial failure. Absent when retrying can't help. */
  remainingRecord?: UndoRecord;
}

export interface TrashResult extends ActionResult {
  needsAdmin?: boolean;
  cancelled?: boolean;
  /** Items left alone because their drive has no Recycle Bin. Ask before erasing them. */
  notRecyclable?: string[];
  undoRecord?: UndoRecord;
}

/** Archives that can be listed and extracted. Windows itself opens those that are not ZIP. */
export const ARCHIVE_EXTENSION =
  /\.(zip|7z|rar|tar|tgz|tbz2?|txz|tar\.(gz|bz2|xz|zst)|cab|iso)$/i;

export interface ArchiveEntry {
  path: string;
  sizeBytes: number;
  isDirectory: boolean;
}

/** What was typed: a folder, a file, or (with neither) something Windows has opened itself. */
export interface ResolvedPath extends ActionResult {
  path?: string;
  filePath?: string;
}

export type DriveCommand = 'eject' | 'format' | 'rename' | 'map' | 'disconnect';

export interface RecycledItem {
  originalPath: string;
  trashedPath: string;
  sizeBytes: number;
  deletedMs: number;
  isDirectory: boolean;
}

export interface RecycleBinListing extends ActionResult {
  items: RecycledItem[];
}

export interface ArchiveListing extends ActionResult {
  entries: ArchiveEntry[];
}

export type JobKind = 'copy' | 'move' | 'duplicate' | 'trash' | 'delete' | 'undo' | 'compress' | 'extract';

/** `elevate` continues with the Windows administrator prompt. */
export type JobAction = 'pause' | 'resume' | 'cancel' | 'retry' | 'skip' | 'skipAll' | 'elevate';

export interface JobProblem {
  path: string;
  message: string;
  /** Programs that have the file open. */
  lockers: string[];
  canElevate: boolean;
}

export interface JobStatus {
  id: number;
  kind: JobKind;
  label: string;
  /** `waiting` means that `problem` needs an answer. */
  state: 'queued' | 'running' | 'paused' | 'waiting';
  startedAt: number;
  itemsDone: number;
  itemsTotal?: number;
  bytesDone: number;
  /** Missing while the size is still being counted, or when it can't be known. */
  bytesTotal?: number;
  bytesPerSecond: number;
  secondsLeft?: number;
  currentPath?: string;
  problem?: JobProblem;
}

/** One change that Windows carries out after its administrator prompt. */
export type ElevatedRequest =
  | { operation: 'copy' | 'move'; paths: string[]; destination: string; names?: Array<string | null> }
  | { operation: 'rename'; paths: [string]; name: string }
  | { operation: 'newFolder'; paths: [string]; name: string }
  | { operation: 'delete'; paths: string[] };

export interface ElevatedResult extends ActionResult {
  cancelled?: boolean;
}

export interface TransferResult {
  ok: boolean;
  error?: string;
  /** The user stopped it. What was finished until then is in `undoRecord`. */
  cancelled?: boolean;
  skippedCount?: number;
  /** Windows denied access, so `runElevated` may help. */
  needsAdmin?: boolean;
  /** Part of it was done by Windows as administrator, which this app can't undo. */
  elevated?: boolean;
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
    | 'trash'
    | 'network';
}

export interface FilePreviewData {
  ok: boolean;
  kind: 'text' | 'image' | 'archive' | 'binary' | 'folder' | 'drive' | 'error';
  text?: string;
  truncated?: boolean;
  dataUrl?: string;
  mimeType?: string;
  archiveEntries?: ArchiveEntry[];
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

export type SearchKind =
  | 'folder'
  | 'document'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'code';

export interface SearchQueryOptions {
  /** Lets the window recognize its results and cancel the search. */
  searchId?: number;
  kind?: SearchKind;
  modifiedAfter?: number;
  minBytes?: number;
  maxBytes?: number;
  rootPath: string;
  query: string;
  showHidden: boolean;
  foldersOnly: boolean;
  maxResults?: number;
}

export interface SearchProgress {
  searchId: number;
  /** New matches since the last update. */
  matches: FsItem[];
  scanned: number;
}

export interface SearchResult {
  ok: boolean;
  matches: FsItem[];
  truncated: boolean;
  error?: string;
}

export interface BubbleApi {
  listDirectory: (targetPath: string, options: ListDirectoryOptions) => Promise<DirectoryListing>;
  openFile: (filePath: string) => Promise<OpenFileResult>;
  revealInExplorer: (targetPath: string) => Promise<ActionResult>;
  openInIde: (ideId: string, targetPath: string) => Promise<ActionResult>;
  detectIdes: () => Promise<IdeConfig[]>;
  pickExecutable: () => Promise<string | null>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (settings: AppSettings) => Promise<AppSettings>;
  resetSettings: () => Promise<AppSettings>;
  minimizeWindow: () => Promise<void>;
  resolvePathInput: (rawInput: string) => Promise<ResolvedPath>;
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
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => Promise<TransferResult>;
  moveItems: (
    sourcePaths: string[],
    destDir: string,
    conflictPolicy?: ConflictPolicy,
    resolutions?: ConflictResolutions
  ) => Promise<TransferResult>;
  duplicateItems: (sourcePaths: string[]) => Promise<TransferResult>;
  trashItems: (targetPaths: string[]) => Promise<TrashResult>;
  deleteItemsPermanent: (targetPaths: string[]) => Promise<ActionResult>;
  undoOperation: (record: UndoRecord) => Promise<UndoResult>;
  compressToZip: (sourcePaths: string[], destZipPath?: string) => Promise<TransferResult>;
  extractZip: (zipPath: string, destDir?: string, only?: string[]) => Promise<TransferResult>;
  readFilePreview: (targetPath: string) => Promise<FilePreviewData>;
  getItemProperties: (
    targetPath: string
  ) => Promise<{ ok: boolean; properties?: ItemProperties; error?: string }>;
  computeChecksum: (filePath: string) => Promise<{ ok: boolean; sha256?: string; error?: string }>;
  setReadOnly: (targetPath: string, readOnly: boolean) => Promise<ActionResult>;
  /** Resolves with all matches. They also arrive in parts through `onSearchProgress`. */
  searchDirectory: (options: SearchQueryOptions) => Promise<SearchResult>;
  onSearchProgress: (callback: (progress: SearchProgress) => void) => () => void;
  openTerminal: (targetPath: string) => Promise<ActionResult>;
  openWithDialog: (filePath: string) => Promise<ActionResult>;
  openRecycleBin: () => Promise<ActionResult>;
  writeClipboardText: (text: string) => Promise<ActionResult>;
  watchDirectory: (targetPath: string) => Promise<void>;
  onDirectoryChanged: (callback: (changedPath: string) => void) => () => void;
  /** Returns what this window was opened for. Later launches arrive through `onOpenTargets`. */
  claimLaunchTargets: () => Promise<LaunchTarget[]>;
  onOpenTargets: (callback: (targets: LaunchTarget[]) => void) => () => void;
  openNewWindow: (targetPath?: string) => Promise<void>;
  /** Fires when another window saved the settings. */
  onSettingsChanged: (callback: (settings: AppSettings) => void) => () => void;
  getFileManagerStatus: () => Promise<FileManagerStatus>;
  /** Makes BubbleExplorer the default for folders, drives and Win+E, or restores Windows. */
  setFileManagerEnabled: (enabled: boolean) => Promise<ActionResult>;
  getItemDetails: (
    paths: string[],
    columns: DetailsColumn[]
  ) => Promise<Array<Partial<Record<DetailsColumn, string>>>>;
  listRecycleBin: () => Promise<RecycleBinListing>;
  emptyRecycleBin: () => Promise<ActionResult>;
  runDriveCommand: (command: DriveCommand, target: string, label?: string) => Promise<ActionResult>;
  connectShare: (targetPath: string) => Promise<ActionResult>;
  setCloudPinned: (paths: string[], pinned: boolean) => Promise<ActionResult>;
  getThumbnail: (filePath: string, size: number) => Promise<string | null>;
  getFileIcon: (filePath: string) => Promise<string | null>;
  cancelSearch: (searchId: number) => Promise<void>;
  listArchive: (zipPath: string) => Promise<ArchiveListing>;
  openArchiveEntry: (zipPath: string, entryPath: string) => Promise<ActionResult>;
  /** The long operations of this window, whenever something about them changes. */
  onJobsChanged: (callback: (jobs: JobStatus[]) => void) => () => void;
  controlJob: (id: number, action: JobAction) => Promise<void>;
  runElevated: (request: ElevatedRequest) => Promise<ElevatedResult>;
  createShortcuts: (targetPaths: string[]) => Promise<TransferResult>;
  runShellVerb: (paths: string[], verb: ShellVerb) => Promise<ActionResult>;
  showShellMenu: (paths: string[], isBackground?: boolean) => Promise<ShellMenuResult>;
  pasteClipboardImage: (destDir: string) => Promise<TransferResult>;
  clearClipboardFiles: (token: number) => Promise<void>;
  writeClipboardFiles: (paths: string[], mode: ClipboardMode) => Promise<ClipboardFiles>;
  readClipboardFiles: () => Promise<ClipboardFiles>;
  saveNewFile: (destDir: string, name: string, bytes: Uint8Array) => Promise<TransferResult>;
  /** The path behind a dropped `File`, or an empty string if it is not a file on disk. */
  getPathForFile: (file: File) => string;
  /** Hands a drag over to the system. Resolves when it has ended. */
  startDrag: (paths: string[]) => Promise<void>;
}
