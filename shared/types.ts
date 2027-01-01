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
  isHidden?: boolean;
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
  | 'openSettings';

export type KeybindCategory = 'Navigation' | 'Opening' | 'View & App';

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
}

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export interface ListDirectoryOptions {
  foldersOnly: boolean;
  showHidden: boolean;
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
}
