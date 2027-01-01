import fs from 'node:fs/promises';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  type IpcMainInvokeEvent,
  type NativeImage,
  type WebContents,
} from 'electron';
import {
  THIS_PC_PATH,
  type AppSettings,
  type ClipboardMode,
  type ConflictPolicy,
  type ConflictResolutions,
  type ElevatedRequest,
  type JobAction,
  type JobKind,
  type JobStatus,
  type LaunchTarget,
  type ListDirectoryOptions,
  type SearchQueryOptions,
  type ShellVerb,
  type UndoRecord,
  type DetailsColumn,
  type DriveCommand,
} from '../shared/types';
import {
  cleanArchiveCopies,
  compressToZip,
  extractZip,
  listArchive,
  listZipEntries,
  openArchiveEntry,
} from './archiveService';
import {
  clearClipboardFiles,
  pasteClipboardImage,
  readClipboardFiles,
  writeClipboardFiles,
} from './fileClipboard';
import { describeItems, jobs, type Job } from './jobs';
import { FileManagerService, hasBackup } from './fileManagerService';
import {
  copyItems,
  createFile,
  createFolder,
  deleteItemsPermanent,
  duplicateItems,
  moveItems,
  renameItem,
  runElevated,
  saveNewFile,
  trashItems,
  undoOperation,
} from './fsOperations';
import {
  DirectoryWatcher,
  computeChecksum,
  getItemProperties,
  getKnownFolders,
  listDirectory,
  listDrives,
  openFileDefault,
  openRecycleBin,
  readFilePreview,
  resolvePathInput,
  revealInExplorer,
  setReadOnly,
} from './fsService';
import { detectInstalledIdes, launchIde, openTerminal, openWithDialog } from './ideService';
import {
  LaunchQueue,
  RESTORE_SWITCH,
  parseLaunchPaths,
  resolveLaunchTarget,
} from './launchArgs';
import { callIsolatedHelper, hasHelper } from './nativeHelper';
import { connectShare } from './networkService';
import { getUserDataPath, writeClipboardText } from './platformShell';
import { emptyRecycleBin, listRecycleBin } from './recycleBin';
import { disposeStaleBackups } from './replacedBackups';
import { searchDirectory } from './searchService';
import { createShortcuts, runShellVerb, showShellMenu } from './shellService';
import { getItemDetails } from './itemDetails';
import { getFileIcon, getThumbnail } from './thumbnails';
import { setCloudPinned } from './cloudFiles';
import { runDriveCommand } from './driveService';
import {
  createDefaultSettings,
  loadSettings,
  migrateSettingsFile,
  saveSettings,
} from './settingsStore';

interface ExplorerWindow {
  win: BrowserWindow;
  watcher: DirectoryWatcher;
  /** The folder the page asked to watch last. */
  wantedWatch?: string;
  launches: LaunchQueue;
}

const APP_ID = 'com.myrupyboi.bubbleexplorer';
/** Running searches, keyed by window and search id. */
const searches = new Map<string, AbortController>();

/** Every open window, keyed by its `webContents.id`. */
/** Windows that were told about a job and must hear when it ends. */
const showingJobs = new Set<number>();
const windows = new Map<number, ExplorerWindow>();
let lastFocusedId: number | null = null;
let currentSettings: AppSettings = createDefaultSettings();
let settingsFilePath = '';

function getSettingsPath(): string {
  if (!settingsFilePath) {
    settingsFilePath = path.join(getUserDataPath(), 'settings.json');
  }
  return settingsFilePath;
}

/**
 * Fixes the settings folder to `BubbleExplorer`, so a rename of the package can never lose it, and
 * brings over settings from the folder that builds before 1.1 used.
 */
function pinUserDataFolder(): void {
  const override = process.env.BUBBLEEXPLORER_USER_DATA;
  const appData = app.getPath('appData');
  const folder = process.env.VITE_DEV_SERVER_URL ? 'BubbleExplorer-dev' : 'BubbleExplorer';
  const target = override ? path.resolve(override) : path.join(appData, folder);
  app.setPath('userData', target);
  if (!override) migrateSettingsFile(path.join(appData, 'bubble-explorer'), target);
}

/** A development build has no stable path, so registering it would leave folders broken later. */
function isFileManagerSupported(): boolean {
  return process.platform === 'win32' && app.isPackaged;
}

function createFileManagerService(): FileManagerService {
  return new FileManagerService(process.execPath, app.getPath('userData'));
}

/** Runs for the uninstaller: restores Windows without opening a window. */
async function restoreFileManagerAndExit(): Promise<void> {
  if (!isFileManagerSupported()) return app.exit(0);
  const service = createFileManagerService();
  const { state } = await service.status();
  const result = state === 'off' && !hasBackup(app.getPath('userData')) ? { ok: true } : await service.disable();
  app.exit(result.ok ? 0 : 1);
}

/** A plain sheet of paper, for when Windows has no icon to drag. `startDrag` refuses to go without. */
const FALLBACK_DRAG_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAQUlEQVR42mNgGAWDFawI/f6fmpgsB4iIyDyjBh51wKgDRh0w6oBRB4w6YNQBow4YdcCoA0YdMHQdMKAdk1FALwAA+6v6h9lyCigAAAAASUVORK5CYII=';

/** Lets the system take over a drag, so that other programs can receive the files. */
async function startFileDrag(sender: WebContents, paths: string[]): Promise<void> {
  const files = paths.map((file) => path.resolve(file));
  if (files.length === 0) return;
  let icon: NativeImage = nativeImage.createFromDataURL(FALLBACK_DRAG_ICON);
  try {
    // The mouse is already moving, so a slow icon is not worth waiting for.
    const found = await Promise.race([
      app.getFileIcon(files[0], { size: 'normal' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 120)),
    ]);
    if (found && !found.isEmpty()) icon = found;
  } catch {
    // Keep the plain icon.
  }
  if (!sender.isDestroyed()) sender.startDrag({ file: files[0], files, icon });
}

function windowFor(event: IpcMainInvokeEvent): ExplorerWindow | undefined {
  return windows.get(event.sender.id);
}

/** The window as a number, so that Windows dialogs from the helper can belong to it. */
function hwndOf(entry: ExplorerWindow | undefined): number {
  if (!entry || entry.win.isDestroyed()) return 0;
  const handle = entry.win.getNativeWindowHandle();
  return handle.length >= 8 ? Number(handle.readBigInt64LE()) : handle.readInt32LE();
}

let driveTimer: NodeJS.Timeout | undefined;

/** Windows reports every new or removed drive several times, so this waits for a quiet moment. */
function announceDriveChange(): void {
  clearTimeout(driveTimer);
  driveTimer = setTimeout(() => {
    for (const { win, watcher } of windows.values()) {
      if (win.isDestroyed()) continue;
      win.webContents.send('fs:changed', THIS_PC_PATH);
      const shown = watcher.watchedPath;
      if (!shown) continue;
      fs.access(path.parse(shown).root).catch(() => {
        if (!win.isDestroyed()) win.webContents.send('fs:changed', shown);
      });
    }
  }, 700);
}

function createWindow(targets: LaunchTarget[] = []): ExplorerWindow {
  const anchor = lastFocusedId === null ? undefined : windows.get(lastFocusedId)?.win;
  const [x, y] = anchor && !anchor.isMaximized() ? anchor.getPosition() : [];
  const win = new BrowserWindow({
    width: 1220,
    height: 800,
    ...(x !== undefined && y !== undefined ? { x: x + 28, y: y + 28 } : {}),
    minWidth: 840,
    minHeight: 620,
    show: false,
    backgroundColor: '#000000',
    ...(app.isPackaged ? {} : { icon: path.join(__dirname, '../../build/icon.png') }),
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
      // The spell checker downloads dictionaries from the internet.
      spellcheck: false,
    },
  });
  const id = win.webContents.id;
  const entry: ExplorerWindow = {
    win,
    watcher: new DirectoryWatcher(250),
    launches: new LaunchQueue((incoming) => win.webContents.send('app:openTargets', incoming)),
  };
  entry.launches.push(targets);
  windows.set(id, entry);
  lastFocusedId = id;

  win.once('ready-to-show', () => win.show());
  win.on('focus', () => {
    lastFocusedId = id;
  });
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) entry.launches.reset();
  });
  let isAsking = false;
  win.on('close', (event) => {
    if (jobs.list(id).length === 0) return;
    event.preventDefault();
    if (isAsking) return;
    isAsking = true;
    void confirmStoppingJobs(win, id).finally(() => {
      isAsking = false;
    });
  });
  if (process.platform === 'win32') {
    const WM_DEVICECHANGE = 0x219;
    win.hookWindowMessage(WM_DEVICECHANGE, announceDriveChange);
  }
  win.on('closed', () => {
    showingJobs.delete(id);
    entry.watcher.dispose();
    windows.delete(id);
    if (lastFocusedId === id) lastFocusedId = [...windows.keys()].pop() ?? null;
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
  return entry;
}

/**
 * "Show in folder" in other programs opens the folder first, then looks for its window to select the
 * item in it. This answers as that window. Without it, those programs wait for 20 seconds.
 */
function answerShowInFolder(entry: ExplorerWindow, targets: LaunchTarget[]): void {
  if (!hasHelper()) return;
  const hwnd = hwndOf(entry);
  for (const target of targets) {
    if (target.path === THIS_PC_PATH || target.focusPath) continue;
    const request = { path: target.path, hwnd, timeoutMs: 10_000 };
    callIsolatedHelper<{ items: string[] }>('shellWindow', request)
      .then(({ items }) => {
        if (items.length === 0 || entry.win.isDestroyed()) return;
        entry.launches.push([{ path: target.path, focusPath: items[0], reveal: true }]);
      })
      .catch(() => {});
  }
}

/** Opens each path in a new tab of the window used last, or in a new window if there is none. */
async function openLaunchPaths(paths: string[]): Promise<void> {
  // Win+E and the Start menu pass no path: show "This PC".
  const targets: LaunchTarget[] =
    paths.length > 0 ? await Promise.all(paths.map(resolveLaunchTarget)) : [{ path: THIS_PC_PATH }];
  const entry = lastFocusedId === null ? undefined : windows.get(lastFocusedId);
  if (!entry) {
    answerShowInFolder(createWindow(targets), targets);
    return;
  }
  entry.launches.push(targets);
  answerShowInFolder(entry, targets);
  if (entry.win.isMinimized()) entry.win.restore();
  entry.win.show();
  entry.win.focus();
}

function applySettings(next: AppSettings, sender?: number): AppSettings {
  currentSettings = saveSettings(getSettingsPath(), next);
  // Each window saves the whole object, so the others need it or they would write back old values.
  for (const [id, { win }] of windows) {
    if (id !== sender) win.webContents.send('settings:changed', currentSettings);
  }
  return currentSettings;
}

/** On first launch, picks an installed IDE if VS Code is missing. Runs after the window is up. */
async function chooseFirstIde(): Promise<void> {
  const detected = await detectInstalledIdes(currentSettings.customIdes);
  const selected = detected.find((ide) => ide.id === currentSettings.selectedIdeId);
  const first = detected.find((ide) => ide.detected);
  if (!selected?.detected && first) {
    applySettings({ ...currentSettings, selectedIdeId: first.id });
  }
}

function runJob<T>(
  event: IpcMainInvokeEvent,
  kind: JobKind,
  label: string,
  work: (job: Job) => Promise<T>
): Promise<T> {
  return jobs.run({ kind, label, owner: event.sender.id }, work);
}

function publishJobs(): void {
  for (const [id, { win }] of windows) {
    const list = jobs.list(id);
    if (!win.isDestroyed() && (list.length > 0 || showingJobs.has(id))) {
      win.webContents.send('jobs:changed', list);
      win.setProgressBar(taskbarProgress(list));
    }
    if (list.length > 0) showingJobs.add(id);
    else showingJobs.delete(id);
  }
}

/** -1 hides the taskbar progress, and 2 shows it without an amount. */
function taskbarProgress(list: JobStatus[]): number {
  if (list.length === 0) return -1;
  const total = list.reduce((sum, job) => sum + (job.bytesTotal ?? Infinity), 0);
  if (!Number.isFinite(total) || total === 0) return 2;
  return Math.min(1, list.reduce((sum, job) => sum + job.bytesDone, 0) / total);
}

/** Closing a window stops its jobs, so that needs a yes. */
async function confirmStoppingJobs(win: BrowserWindow, id: number): Promise<void> {
  const [first, ...others] = jobs.list(id);
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'BubbleExplorer',
    message: others.length > 0 ? `${others.length + 1} operations are still running` : `${first.label}: still running`,
    detail: 'Closing now stops this. Files that are already finished stay as they are, and nothing is left half-written.',
    buttons: ['Keep Working', 'Stop and Close'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response !== 1 && jobs.list(id).length > 0) return;
  await jobs.cancelAll(id);
  if (!win.isDestroyed()) win.destroy();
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

  ipcMain.handle('ide:pickExecutable', async (event) => {
    const win = windowFor(event)?.win;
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

  ipcMain.handle('settings:save', (event, nextSettings: AppSettings) =>
    applySettings(nextSettings, event.sender.id)
  );

  ipcMain.handle('settings:reset', (event) =>
    applySettings(createDefaultSettings(), event.sender.id)
  );

  ipcMain.handle('window:minimize', (event) => {
    windowFor(event)?.win.minimize();
  });

  ipcMain.handle('window:new', (_event, targetPath?: string) => {
    createWindow(targetPath && targetPath !== THIS_PC_PATH ? [{ path: targetPath }] : []);
  });

  ipcMain.handle('fileManager:status', () =>
    isFileManagerSupported()
      ? createFileManagerService().status()
      : { supported: false, state: 'off' }
  );

  ipcMain.handle('fileManager:set', (_event, enabled: boolean) => {
    if (!isFileManagerSupported()) {
      return { ok: false, error: 'This setting needs the installed Windows app.' };
    }
    const service = createFileManagerService();
    return enabled ? service.enable() : service.disable();
  });

  ipcMain.handle('shell:startDrag', (event, paths: string[]) => startFileDrag(event.sender, paths));

  ipcMain.handle('fs:saveNew', (_event, destDir: string, name: string, bytes: Uint8Array) =>
    saveNewFile(destDir, name, bytes)
  );

  ipcMain.handle('clipboard:readFiles', () => readClipboardFiles());

  ipcMain.handle('clipboard:writeFiles', (_event, paths: string[], mode: ClipboardMode) =>
    writeClipboardFiles(paths, mode)
  );

  ipcMain.handle('clipboard:clearFiles', (_event, token: number) => clearClipboardFiles(token));

  ipcMain.handle('clipboard:pasteImage', (_event, destDir: string) => pasteClipboardImage(destDir));

  ipcMain.handle('shell:menu', (event, paths: string[], isBackground = false) =>
    showShellMenu(paths, isBackground, hwndOf(windowFor(event)))
  );

  ipcMain.handle('shell:verb', (event, paths: string[], verb: ShellVerb) =>
    runShellVerb(paths, verb, hwndOf(windowFor(event)))
  );

  ipcMain.handle('fs:createShortcuts', (_event, targetPaths: string[]) => createShortcuts(targetPaths));

  ipcMain.handle('fs:elevated', (event, request: ElevatedRequest) =>
    runElevated(request, hwndOf(windowFor(event)))
  );

  ipcMain.handle('jobs:control', (event, id: number, action: JobAction) =>
    jobs.control(id, action, event.sender.id)
  );

  ipcMain.handle('fs:openArchiveEntry', (_event, zipPath: string, entryPath: string) =>
    openArchiveEntry(zipPath, entryPath)
  );

  ipcMain.handle('fs:listArchive', (_event, zipPath: string) => listArchive(zipPath));

  ipcMain.handle('fs:cancelSearch', (event, searchId: number) =>
    searches.get(`${event.sender.id}:${searchId}`)?.abort()
  );

  ipcMain.handle('fs:icon', (_event, filePath: string) => getFileIcon(filePath));

  ipcMain.handle('fs:thumbnail', (_event, filePath: string, size: number) =>
    getThumbnail(filePath, size)
  );

  ipcMain.handle('fs:cloudPinned', (_event, paths: string[], pinned: boolean) =>
    setCloudPinned(paths, pinned)
  );

  ipcMain.handle('network:connect', (event, targetPath: string) =>
    connectShare(targetPath, hwndOf(windowFor(event)))
  );

  ipcMain.handle('drive:command', async (event, command: DriveCommand, target: string, label?: string) => {
    const hwnd = hwndOf(windowFor(event));
    const result = await runDriveCommand(command, target, { label, hwnd });
    if (result.ok) announceDriveChange();
    return result;
  });

  ipcMain.handle('recycleBin:empty', (event) => emptyRecycleBin(hwndOf(windowFor(event))));

  ipcMain.handle('recycleBin:list', () => listRecycleBin());

  ipcMain.handle('fs:details', (_event, paths: string[], columns: DetailsColumn[]) =>
    getItemDetails(paths, columns)
  );

  ipcMain.handle('app:claimLaunchTargets', (event) => windowFor(event)?.launches.claim() ?? []);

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
      event,
      sourcePaths: string[],
      destDir: string,
      conflictPolicy?: ConflictPolicy,
      resolutions?: ConflictResolutions
    ) =>
      runJob(event, 'copy', `Copying ${describeItems(sourcePaths)} to ${describeItems([destDir])}`, (job) =>
        copyItems(sourcePaths, destDir, conflictPolicy, resolutions, job)
      )
  );

  ipcMain.handle(
    'fs:move',
    (
      event,
      sourcePaths: string[],
      destDir: string,
      conflictPolicy?: ConflictPolicy,
      resolutions?: ConflictResolutions
    ) =>
      runJob(event, 'move', `Moving ${describeItems(sourcePaths)} to ${describeItems([destDir])}`, (job) =>
        moveItems(sourcePaths, destDir, conflictPolicy, resolutions, job)
      )
  );

  ipcMain.handle('fs:duplicate', (event, sourcePaths: string[]) =>
    runJob(event, 'duplicate', `Duplicating ${describeItems(sourcePaths)}`, (job) => duplicateItems(sourcePaths, job))
  );

  ipcMain.handle('fs:trash', (event, targetPaths: string[]) =>
    runJob(event, 'trash', `Deleting ${describeItems(targetPaths)}`, (job) => trashItems(targetPaths, job))
  );

  ipcMain.handle('fs:deletePermanent', (event, targetPaths: string[]) =>
    runJob(event, 'delete', `Permanently deleting ${describeItems(targetPaths)}`, (job) => deleteItemsPermanent(targetPaths, job))
  );

  ipcMain.handle('fs:undo', (event, record: UndoRecord) =>
    runJob(event, 'undo', 'Undoing', (job) => undoOperation(record, job))
  );

  ipcMain.handle('fs:compressZip', (event, sourcePaths: string[], destZipPath?: string) =>
    runJob(event, 'compress', `Compressing ${describeItems(sourcePaths)}`, (job) =>
      compressToZip(sourcePaths, destZipPath, job)
    )
  );

  ipcMain.handle('fs:extractZip', (event, zipPath: string, destDir?: string, only?: string[]) =>
    runJob(event, 'extract', `Extracting ${describeItems([zipPath])}`, (job) =>
      extractZip(zipPath, destDir, job, only)
    )
  );

  ipcMain.handle('fs:preview', (_event, targetPath: string) =>
    readFilePreview(targetPath, listZipEntries)
  );

  ipcMain.handle('fs:properties', (_event, targetPath: string) => getItemProperties(targetPath));

  ipcMain.handle('fs:checksum', (_event, filePath: string) => computeChecksum(filePath));

  ipcMain.handle('fs:setReadOnly', (_event, targetPath: string, readOnly: boolean) =>
    setReadOnly(targetPath, readOnly)
  );

  ipcMain.handle('fs:search', async (event, options: SearchQueryOptions) => {
    const { sender } = event;
    const { searchId = 0 } = options;
    const key = `${sender.id}:${searchId}`;
    const abort = new AbortController();
    const stop = (): void => abort.abort();
    searches.set(key, abort);
    sender.once('destroyed', stop);
    try {
      return await searchDirectory(options, {
        signal: abort.signal,
        listRoots: async () => (await listDrives()).map((drive) => drive.path),
        onMatches: (matches, scanned) => {
          if (!sender.isDestroyed()) sender.send('search:progress', { searchId, matches, scanned });
        },
      });
    } finally {
      searches.delete(key);
      if (!sender.isDestroyed()) sender.removeListener('destroyed', stop);
    }
  });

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

  ipcMain.handle('fs:watch', async (event, targetPath: string) => {
    const entry = windowFor(event);
    if (!entry) return;
    entry.watcher.dispose();
    entry.wantedWatch = targetPath;
    // The watcher looks at the folder synchronously. A network drive that is gone would block the app.
    const exists = await fs.access(targetPath).then(
      () => true,
      () => false
    );
    if (!exists || entry.wantedWatch !== targetPath || event.sender.isDestroyed()) return;
    entry.watcher.watch(targetPath, (changedPath) => {
      if (!event.sender.isDestroyed()) event.sender.send('fs:changed', changedPath);
    });
  });
}

async function start(): Promise<void> {
  app.setAppUserModelId(APP_ID);
  await app.whenReady();
  const loaded = loadSettings(getSettingsPath());
  currentSettings = loaded.settings;
  registerIpcHandlers();
  jobs.subscribe(publishJobs);

  const paths = parseLaunchPaths(process.argv, process.cwd(), app.isPackaged);
  const targets = await Promise.all(paths.map(resolveLaunchTarget));
  answerShowInFolder(createWindow(targets), targets);

  app.on('activate', () => {
    if (windows.size === 0) createWindow();
  });
  void cleanArchiveCopies();
  void disposeStaleBackups().catch(() => {});
  if (!loaded.existed) void chooseFirstIde().catch(() => {});
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

pinUserDataFolder();
// Chromium would otherwise look for updates to parts that this app doesn't use.
app.commandLine.appendSwitch('disable-component-update');

// Chromium adds to and reorders the argv it forwards, so the original goes along separately.
const launchInfo = { argv: process.argv, cwd: process.cwd() };
if (process.argv.includes(RESTORE_SWITCH)) {
  void restoreFileManagerAndExit();
} else if (!app.requestSingleInstanceLock(launchInfo)) {
  app.quit();
} else {
  app.on('second-instance', (_event, _argv, _cwd, additionalData) => {
    const { argv, cwd } = additionalData as typeof launchInfo;
    void app.whenReady().then(() => openLaunchPaths(parseLaunchPaths(argv, cwd, app.isPackaged)));
  });
  void start();
}
