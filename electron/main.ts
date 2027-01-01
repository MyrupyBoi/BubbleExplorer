import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import type { AppSettings, ListDirectoryOptions } from '../shared/types';
import { listDirectory, openFileDefault, revealInExplorer } from './fsService';
import { detectInstalledIdes, launchIde } from './ideService';
import { createDefaultSettings, loadSettings, saveSettings } from './settingsStore';

let mainWindow: BrowserWindow | null = null;
let currentSettings: AppSettings = createDefaultSettings();
let settingsFilePath = '';

function getSettingsPath(): string {
  if (!settingsFilePath) {
    settingsFilePath = path.join(app.getPath('userData'), 'settings.json');
  }
  return settingsFilePath;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1160,
    height: 780,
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
            height: 44,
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
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: 'Select IDE Executable',
      properties: ['openFile'],
      filters: [
        { name: 'Executables', extensions: ['exe', 'cmd', 'bat'] },
        { name: 'All Files', extensions: ['*'] },
      ],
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

  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
