import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type {
  ClipboardMode,
  JobAction,
  JobKind,
  AppSettings,
  ConflictPolicy,
  ConflictResolutions,
  ListDirectoryOptions,
  SearchQueryOptions,
  UndoRecord,
} from './shared/types';
import { compressToZip, extractZip, listArchive, listZipEntries } from './electron/archiveService';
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
} from './electron/fsOperations';
import {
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
} from './electron/fsService';
import {
  detectInstalledIdes,
  launchIde,
  openTerminal,
  openWithDialog,
} from './electron/ideService';
import {
  clearClipboardFiles,
  pasteClipboardImage,
  readClipboardFiles,
  writeClipboardFiles,
} from './electron/fileClipboard';
import { getUserDataPath, writeClipboardText } from './electron/platformShell';
import { describeItems, jobs, type Job } from './electron/jobs';
import { createShortcuts } from './electron/shellService';
import { disposeStaleBackups } from './electron/replacedBackups';
import { listRecycleBin } from './electron/recycleBin';
import { getItemDetails } from './electron/itemDetails';
import { getFileIcon, getThumbnail } from './electron/thumbnails';
import { setCloudPinned } from './electron/cloudFiles';
import { searchDirectory } from './electron/searchService';
import { createDefaultSettings, loadSettings, saveSettings } from './electron/settingsStore';

const DEV_API_PREFIX = '/__bubble_dev_api/';

function readJsonBody(req: IncomingMessage): Promise<{ args?: unknown[] }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const maxBytes = 8 * 1024 * 1024;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({ args: [] });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as { args?: unknown[] });
        } else {
          reject(new Error('Invalid JSON payload; expected an object with an args array.'));
        }
      } catch {
        reject(new Error('Malformed JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(body);
}

const runJob = <T,>(kind: JobKind, label: string, work: (job: Job) => Promise<T>): Promise<T> =>
  jobs.run({ kind, label }, work);

const searches = new Map<number, AbortController>();

const NEEDS_DESKTOP_APP = { ok: false, error: 'This needs the desktop app.' };

function createBubbleDevApiPlugin(): Plugin {
  const settingsFilePath = path.join(getUserDataPath(), 'settings.json');
  let devSettings: AppSettings = loadSettings(settingsFilePath).settings;

  const handlers: Record<string, (args: unknown[]) => Promise<unknown> | unknown> = {
    listDirectory: (args) =>
      listDirectory(args[0] as string, args[1] as ListDirectoryOptions),
    openFile: (args) => openFileDefault(args[0] as string),
    revealInExplorer: (args) => revealInExplorer(args[0] as string),
    detectIdes: () => detectInstalledIdes(devSettings.customIdes),
    openInIde: async (args) => {
      const ideId = args[0] as string;
      const targetPath = args[1] as string;
      const ides = await detectInstalledIdes(devSettings.customIdes);
      const chosen = ides.find((i) => i.id === ideId) ?? ides[0];
      if (!chosen) {
        return { ok: false, error: 'No IDE configured. Open Settings to select an IDE.' };
      }
      return launchIde(chosen, targetPath);
    },
    pickExecutable: () => null,
    getSettings: () => {
      devSettings = loadSettings(settingsFilePath).settings;
      return devSettings;
    },
    saveSettings: (args) => {
      devSettings = saveSettings(settingsFilePath, args[0] as AppSettings);
      return devSettings;
    },
    resetSettings: () => {
      devSettings = saveSettings(settingsFilePath, createDefaultSettings());
      return devSettings;
    },
    minimizeWindow: () => undefined,
    resolvePathInput: (args) => resolvePathInput(args[0] as string),
    getKnownFolders: () => getKnownFolders(),
    createFolder: (args) => createFolder(args[0] as string, args[1] as string),
    createFile: (args) =>
      createFile(args[0] as string, args[1] as string, args[2] as string | undefined),
    renameItem: (args) => renameItem(args[0] as string, args[1] as string),
    copyItems: (args) =>
      runJob('copy', `Copying ${describeItems(args[0] as string[])}`, (job) =>
        copyItems(
          args[0] as string[],
          args[1] as string,
          args[2] as ConflictPolicy | undefined,
          args[3] as ConflictResolutions | undefined,
          job
        )
      ),
    moveItems: (args) =>
      runJob('move', `Moving ${describeItems(args[0] as string[])}`, (job) =>
        moveItems(
          args[0] as string[],
          args[1] as string,
          args[2] as ConflictPolicy | undefined,
          args[3] as ConflictResolutions | undefined,
          job
        )
      ),
    duplicateItems: (args) =>
      runJob('duplicate', 'Duplicating', (job) => duplicateItems(args[0] as string[], job)),
    trashItems: (args) => trashItems(args[0] as string[]),
    deleteItemsPermanent: (args) =>
      runJob('delete', 'Permanently deleting', (job) => deleteItemsPermanent(args[0] as string[], job)),
    undoOperation: (args) => undoOperation(args[0] as UndoRecord),
    compressToZip: (args) =>
      runJob('compress', 'Compressing', (job) =>
        compressToZip(args[0] as string[], args[1] as string | undefined, job)
      ),
    extractZip: (args) =>
      runJob('extract', 'Extracting', (job) =>
        extractZip(args[0] as string, args[1] as string | undefined, job, args[2] as string[] | undefined)
      ),
    readFilePreview: (args) => readFilePreview(args[0] as string, listZipEntries),
    getItemProperties: (args) => getItemProperties(args[0] as string),
    computeChecksum: (args) => computeChecksum(args[0] as string),
    setReadOnly: (args) => setReadOnly(args[0] as string, Boolean(args[1])),
    searchDirectory: async (args) => {
      const options = args[0] as SearchQueryOptions;
      const abort = new AbortController();
      searches.set(options.searchId ?? 0, abort);
      try {
        return await searchDirectory(options, {
          signal: abort.signal,
          listRoots: async () => (await listDrives()).map((drive) => drive.path),
        });
      } finally {
        searches.delete(options.searchId ?? 0);
      }
    },
    openTerminal: (args) => openTerminal(args[0] as string),
    openWithDialog: (args) => openWithDialog(args[0] as string),
    openRecycleBin: () => openRecycleBin(),
    writeClipboardText: async (args) => {
      try {
        await writeClipboardText(String(args[0] ?? ''));
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to write to clipboard.',
        };
      }
    },
    watchDirectory: () => undefined,
    claimLaunchTargets: () => [],
    openNewWindow: () => undefined,
    getItemDetails: (args) => getItemDetails(args[0] as string[], args[1] as DetailsColumn[]),
    listRecycleBin: () => listRecycleBin(),
    emptyRecycleBin: () => NEEDS_DESKTOP_APP,
    runDriveCommand: () => NEEDS_DESKTOP_APP,
    connectShare: () => NEEDS_DESKTOP_APP,
    setCloudPinned: (args) => setCloudPinned(args[0] as string[], args[1] as boolean),
    getThumbnail: (args) => getThumbnail(args[0] as string, args[1] as number),
    getFileIcon: (args) => getFileIcon(args[0] as string),
    cancelSearch: (args) => searches.get(args[0] as number)?.abort(),
    listArchive: (args) => listArchive(args[0] as string),
    openArchiveEntry: () => NEEDS_DESKTOP_APP,
    listJobs: () => jobs.list(),
    controlJob: (args) => jobs.control(args[0] as number, args[1] as JobAction),
    runElevated: () => NEEDS_DESKTOP_APP,
    createShortcuts: (args) => createShortcuts(args[0] as string[]),
    runShellVerb: () => NEEDS_DESKTOP_APP,
    showShellMenu: () => NEEDS_DESKTOP_APP,
    pasteClipboardImage: (args) => pasteClipboardImage(args[0] as string),
    clearClipboardFiles: (args) => clearClipboardFiles(args[0] as number),
    writeClipboardFiles: (args) =>
      writeClipboardFiles(args[0] as string[], args[1] as ClipboardMode),
    readClipboardFiles: () => readClipboardFiles(),
    saveNewFile: () => ({ ...NEEDS_DESKTOP_APP, createdPaths: [] }),
    startDrag: () => undefined,
    getFileManagerStatus: () => ({ supported: false, state: 'off' }),
    setFileManagerEnabled: () => ({
      ok: false,
      error: 'This setting needs the installed Windows app.',
    }),
  };

  return {
    name: 'bubble-explorer-dev-api',
    apply: 'serve',
    async configureServer(server) {
      await disposeStaleBackups().catch(() => {});
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '';
        const pathname = rawUrl.split('?')[0];
        if (!pathname.startsWith(DEV_API_PREFIX)) {
          next();
          return;
        }

        const method = pathname.slice(DEV_API_PREFIX.length);
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed. Use POST.' });
          return;
        }

        if (!Object.prototype.hasOwnProperty.call(handlers, method)) {
          sendJson(res, 404, { error: `Unknown dev API method: ${method}` });
          return;
        }
        const handler = handlers[method];

        let args: unknown[];
        try {
          const body = await readJsonBody(req);
          if (body.args !== undefined && !Array.isArray(body.args)) {
            sendJson(res, 400, { error: 'Expected body.args to be an array.' });
            return;
          }
          args = body.args ?? [];
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : 'Invalid request body.',
          });
          return;
        }

        try {
          const result = await handler(args);
          if (result === undefined) {
            res.statusCode = 204;
            res.end();
            return;
          }
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 500, {
            error: err instanceof Error ? err.message : 'Internal dev API error.',
          });
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), createBubbleDevApiPlugin()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
