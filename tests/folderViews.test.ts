import { describe, expect, it } from 'vitest';
import { createDefaultSettings, mergeWithDefaults } from '../electron/settingsStore';
import type { FolderView } from '../shared/types';
import { getFolderView, MAX_FOLDER_VIEWS, withFolderView } from '../src/utils/folderViews';

const details: FolderView = { viewMode: 'details', sortBy: 'created', sortDirection: 'desc' };
const common: FolderView = { viewMode: 'orbit', sortBy: 'name', sortDirection: 'asc' };

describe('folder views', () => {
  it('uses the remembered view of a folder only while the setting is on', () => {
    const off = withFolderView(createDefaultSettings(), 'C:\\Photos\\', details);
    expect(getFolderView(off, 'C:\\Photos', 'orbit')).toEqual(common);
    const on = { ...off, rememberFolderViews: true };
    expect(getFolderView(on, 'c:/photos', 'orbit')).toEqual(details);
    expect(getFolderView(on, 'C:\\Photos\\2024', 'orbit')).toEqual(common);
  });

  it('forgets the oldest folders and survives a round trip through the settings file', () => {
    let settings = { ...createDefaultSettings(), rememberFolderViews: true };
    for (let i = 0; i <= MAX_FOLDER_VIEWS; i++) settings = withFolderView(settings, `/f${i}`, details);
    settings = withFolderView(settings, '/f1', common);
    const loaded = mergeWithDefaults(JSON.parse(JSON.stringify(settings)));
    expect(Object.keys(loaded.folderViews)).toHaveLength(MAX_FOLDER_VIEWS);
    expect(loaded.folderViews['/f0']).toBeUndefined();
    expect(Object.keys(loaded.folderViews).at(-1)).toBe('/f1');
  });

  it('drops invalid views and columns from the settings file', () => {
    const loaded = mergeWithDefaults({
      detailsColumns: ['length', 'nonsense', 'created', 'length'],
      folderViews: { '/a': details, '/b': { ...details, sortBy: 'nonsense' }, '/c': null },
    });
    expect(loaded.detailsColumns).toEqual(['created', 'length']);
    expect(loaded.folderViews).toEqual({ '/a': details });
    expect(loaded.rememberFolderViews).toBe(false);
  });
});
