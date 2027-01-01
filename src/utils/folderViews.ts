import type { AppSettings, FolderView } from '../../shared/types';

export const MAX_FOLDER_VIEWS = 300;

const keyOf = (folderPath: string): string =>
  folderPath.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();

/** How a folder is shown: what was chosen for it, or else what is used everywhere. */
export function getFolderView(
  settings: AppSettings,
  folderPath: string,
  viewMode: FolderView['viewMode']
): FolderView {
  const common = { viewMode, sortBy: settings.sortBy, sortDirection: settings.sortDirection };
  if (!settings.rememberFolderViews) return common;
  return settings.folderViews[keyOf(folderPath)] ?? common;
}

/** Remembers how one folder is shown. The folders used longest ago are forgotten first. */
export function withFolderView(
  settings: AppSettings,
  folderPath: string,
  view: FolderView
): AppSettings {
  const key = keyOf(folderPath);
  const others = Object.entries(settings.folderViews).filter(([folder]) => folder !== key);
  return {
    ...settings,
    folderViews: Object.fromEntries([...others.slice(1 - MAX_FOLDER_VIEWS), [key, view]]),
  };
}
