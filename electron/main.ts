import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import type {
  AppSettings,
  ConflictPolicy,
  ConflictResolutions,
  ListDirectoryOptions,
  SearchQueryOptions,
  UndoRecord,
} from '../shared/types';
import { compressToZip, extractZip, listZipEntries } from './archiveService';
import {
  copyItems,
  createFile,
  createFolder,
  deleteItemsPermanent,
  duplicateItems,
  moveItems,
  renameItem,
  trashItems,
  undoOperation,
} from './fsOperations';
import {
  DirectoryWatcher,
  computeChecksum,
  getItemProperties,
  getKnownFolders,
  listDirectory,
  openFileDefault,
  openRecycleBin,
  readFilePreview,
  resolvePathInput,
  revealInExplorer,
  setReadOnly,
} from './fsService';
import { detectInstalledIdes, launchIde, openTerminal, openWithDialog } from './ideService';
import { getUserDataPath, writeClipboardText } from './platformShell';
import { disposeStaleBackups } from './replacedBackups';
import { searchDirectory } from './searchService';
import { createDefaultSettings, loadSettings, saveSettings } from './settingsStore';

let mainWindow: BrowserWindow | null = null;
let currentSettings: AppSettings = createDefaultSettings();
let settingsFilePath = '';
const directoryWatcher = new DirectoryWatcher(250);

function getSettingsPath(): string {
  if (!settingsFilePath) {
    settingsFilePath = path.join(getUserDataPath(), 'settings.json');
  }
  return settingsFilePath;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 800,
    minWidth: 840,
    minHeight: 620,
    show: false,
    backgroundColor: '#000000',
    titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
    titleBarOverlay:
      process.platform === 'win32'
        ? {
            color: '#000000',
            symbolColor: '#a1a1aa',
            height: 40,
          }
        : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    directoryWatcher.dispose();
    mainWindow = null;
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('fs:list', (_event, targetPath: string, options: ListDirectoryOptions) =>
    listDirectory(targetPath, options)
  );

  ipcMain.handle('fs:openFile', (_event, filePath: string) => openFileDefault(filePath));

  ipcMain.handle('fs:reveal', (_event, targetPath: string) => revealInExplorer(targetPath));

  ipcMain.handle('ide:detect', () => detectInstalledIdes(currentSettings.customIdes));

  ipcMain.handle('ide:open', async (_event, ideId: string, targetPath: string) => {
    const ides = await detectInstalledIdes(currentSettings.customIdes);
    const chosen = ides.find((i) => i.id === ideId) ?? ides[0];
    if (!chosen) {
      return { ok: false, error: 'No IDE configured. Open Settings to select an IDE.' };
    }
    return launchIde(chosen, targetPath);
  });

  ipcMain.handle('ide:pickExecutable', async () => {
    const win = mainWindow ?? BrowserWindow.getFocusedWindow();
    const filters =
      process.platform === 'win32'
        ? [
            { name: 'Executables', extensions: ['exe', 'cmd', 'bat'] },
            { name: 'All Files', extensions: ['*'] },
          ]
        : [{ name: 'All Files', extensions: ['*'] }];

    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Select IDE Executable',
          properties: ['openFile'],
          filters,
        })
      : await dialog.showOpenDialog({
          title: 'Select IDE Executable',
          properties: ['openFile'],
          filters,
        });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('settings:get', () => currentSettings);

  ipcMain.handle('settings:save', (_event, nextSettings: AppSettings) => {
    currentSettings = saveSettings(getSettingsPath(), nextSettings);
    return currentSettings;
  });

  ipcMain.handle('settings:reset', () => {
    currentSettings = saveSettings(getSettingsPath(), createDefaultSettings());
    return currentSettings;
  });

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('fs:resolvePath', (_event, rawInput: string) => resolvePathInput(rawInput));

  ipcMain.handle('fs:knownFolders', () => getKnownFolders());

  ipcMain.handle('fs:createFolder', (_event, parentPath: string, name: string) =>
    createFolder(parentPath, name)
  );

  ipcMain.handle(
    'fs:createFile',
    (_event, parentPath: string, name: string, initialContent?: string) =>
      createFile(parentPath, name, initialContent)
  );

  ipcMain.handle('fs:rename', (_event, targetPath: string, newName: string) =>
    renameItem(targetPath, newName)
  );

  ipcMain.handle(
    'fs:copy',
    (
      _event,
      sourcePaths: string[],
      destDir: string,
      conflictPolicy?: ConflictPolicy,
      resolutions?: ConflictResolutions
    ) => copyItems(sourcePaths, destDir, conflictPolicy, resolutions)
  );

  ipcMain.handle(
    'fs:move',
    (
      _event,
      sourcePaths: string[],
      destDir: string,
      conflictPolicy?: ConflictPolicy,
      resolutions?: ConflictResolutions
    ) => moveItems(sourcePaths, destDir, conflictPolicy, resolutions)
  );

  ipcMain.handle('fs:duplicate', (_event, sourcePaths: string[]) => duplicateItems(sourcePaths));

  ipcMain.handle('fs:trash', (_event, targetPaths: string[]) => trashItems(targetPaths));

  ipcMain.handle('fs:deletePermanent', (_event, targetPaths: string[]) =>
    deleteItemsPermanent(targetPaths)
  );

  ipcMain.handle('fs:undo', (_event, record: UndoRecord) => undoOperation(record));

  ipcMain.handle('fs:compressZip', (_event, sourcePaths: string[], destZipPath?: string) =>
    compressToZip(sourcePaths, destZipPath)
  );

  ipcMain.handle('fs:extractZip', (_event, zipPath: string, destDir?: string) =>
    extractZip(zipPath, destDir)
  );

  ipcMain.handle('fs:preview', (_event, targetPath: string) =>
    readFilePreview(targetPath, listZipEntries)
  );

  ipcMain.handle('fs:properties', (_event, targetPath: string) => getItemProperties(targetPath));

  ipcMain.handle('fs:checksum', (_event, filePath: string) => computeChecksum(filePath));

  ipcMain.handle('fs:setReadOnly', (_event, targetPath: string, readOnly: boolean) =>
    setReadOnly(targetPath, readOnly)
  );

  ipcMain.handle('fs:search', (_event, options: SearchQueryOptions) => searchDirectory(options));

  ipcMain.handle('shell:openTerminal', (_event, targetPath: string) => openTerminal(targetPath));

  ipcMain.handle('shell:openWith', (_event, filePath: string) => openWithDialog(filePath));

  ipcMain.handle('shell:openRecycleBin', () => openRecycleBin());

  ipcMain.handle('clipboard:writeText', async (_event, text: string) => {
    try {
      await writeClipboardText(String(text ?? ''));
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to write to clipboard.',
      };
    }
  });

  ipcMain.handle('fs:watch', (_event, targetPath: string) => {
    directoryWatcher.watch(targetPath, (changedPath) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('fs:changed', changedPath);
      }
    });
  });
}

app.whenReady().then(async () => {
  const loaded = loadSettings(getSettingsPath());
  currentSettings = loaded.settings;

  // On first launch, auto-select the first detected IDE if VS Code isn't installed
  if (!loaded.existed) {
    try {
      const detected = await detectInstalledIdes(currentSettings.customIdes);
      const selected = detected.find((ide) => ide.id === currentSettings.selectedIdeId);
      if (!selected?.detected) {
        const firstDetected = detected.find((ide) => ide.detected);
        if (firstDetected) {
          currentSettings = saveSettings(getSettingsPath(), {
            ...currentSettings,
            selectedIdeId: firstDetected.id,
          });
        }
      }
    } catch {
      // Keep default fallback
    }
  }

  await disposeStaleBackups().catch(() => {});
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  directoryWatcher.dispose();
});

app.on('window-all-closed', () => {
  directoryWatcher.dispose();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
