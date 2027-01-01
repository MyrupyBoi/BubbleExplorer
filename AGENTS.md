# AGENTS.md — BubbleExplorer Engineering Handbook

This document is the authoritative architectural guide for AI coding agents (Antigravity, Claude Code, etc.) and future maintainers editing **BubbleExplorer**. Read this file before modifying features, keybinds, IPC contracts, or orbital visuals.

---

## 1. Product Overview & Core UX Invariants

**BubbleExplorer** is a standalone Windows desktop file explorer built with **Electron + React + TypeScript + Vite**.

Do **not** break these core invariants unless the user explicitly asks to change them:

1. **Starts at `"This PC"` unless it is given a path**: A launch without a path initializes `currentPath` to `THIS_PC_PATH` (`'__THIS_PC__'`), displaying all ready system drives orbiting the center `"This PC"` bubble. A launch with a path (`BubbleExplorer.exe "C:\folder"`, which is how Windows opens folders after the takeover) opens that folder, or the parent folder with the file focused. Do not persist the last-visited directory across restarts.
2. **Orbital 6-o'clock Bottom Focus + Top Fade-to-Black Veil**: The active folder sits at the center; its children orbit around it. The **focused child bubble is always anchored directly below the parent at 6 o'clock** (`angleRad = Math.PI / 2`), enlarged (`scale: 1.16`), and connected to the center bubble with a glowing purple beam, while upper-hemisphere bubbles sit behind `.orbit-top-fade` (`zIndex < 28`) and fade to **fully invisible** (`opacity: 0`, non-interactive) by the time they are above the parent bubble. Scrolling **rolls bubbles along the ring** (never straight across it), and folders with fewer items than the ring holds **repeat them on both sides** so the ring looks endless (a lone item is shown once).
3. **Obsidian & Purple Theme Palette**: Preserve the strict black/purple glassmorphic theme (`#000000`, `#050507`, `rgba(9,9,13,0.84)`, `#a855f7`, `#c084fc`, `#581c87`, `#34d399`, `#fbbf24`, `#fb7185`) with zero unthemed white borders or scrollbars.
4. **Scroll & Keyboard-First Navigation**:
   - Mouse scroll wheel (`WheelDown` / `WheelUp`) and arrow keys rotate the ring smoothly in Orbit view (`captureWheel` is disabled in Details/Grid views so native scrolling works).
   - `Enter` dives into the focused drive/folder or opens the focused file with its default OS app.
   - `Shift+Enter` opens the target folder in the user's selected IDE (`focused` folder/drive with fallback to current containing folder, or always `current` center folder — configurable in Settings).
5. **Customizable Keybinds**: All 45 navigation, opening, file operation, and view actions (including mouse wheel and mouse side buttons) must flow through `shared/keybinds.ts` and `src/hooks/useKeybinds.ts`. Never hardcode hotkeys inside components without checking `settings.keybinds`.
6. **Strict IPC Isolation**: Renderer calls host capabilities exclusively through `src/utils/bubbleApi.ts` (wrapping `window.bubbleApi` in Electron or the Vite dev bridge in serve mode). Never expose `ipcRenderer` or Node modules to the renderer (`contextIsolation: true`, `nodeIntegration: false`).
7. **Cross-Platform Runtime Safety (`electron/platformShell.ts`)**: Never write a top-level `import { app, shell, clipboard } from 'electron'` inside shared/service modules under `electron/`. In plain Node.js, Vitest, or Vite, `require('electron')` resolves to the binary path string instead of an API object; always go through `electron/platformShell.ts` (only `main.ts`, `preload.ts`, and `platformShell.ts`'s guarded dynamic `require('electron')` reference `'electron'`). Windows features that Electron lacks go through `electron/nativeHelper.ts`, which starts the bundled `bubble-helper.exe`; every caller needs a fallback for when it is missing (`hasHelper()`).
8. **The takeover never touches more than it must**: `fileManagerService.ts` writes only under `HKCU\Software\Classes`, is off by default, and restores the previous values exactly when turned off or uninstalled. Never override `Folder`, kill `explorer.exe`, or change the Winlogon `Shell` value. Test registry changes only on a disposable machine.
9. **Unified Delegated Hover Tooltips (`TooltipProvider`)**: Attach `data-tooltip` (and optional `data-tooltip-shortcut`, `data-tooltip-detail`, `data-tooltip-placement`) or spread `tooltipProps(...)` from `src/components/Tooltip.tsx`. Do **not** use native HTML `title=` attributes, which stack unthemed browser popups on top of BubbleExplorer's obsidian-purple tooltips.

---

## 2. Tech Stack & Scripts

| Layer | Technology |
| --- | --- |
| Desktop shell | Electron 45 (`CommonJS` compiled to `dist-electron/`) |
| Renderer UI | React 19 + TypeScript 5.8 + Vite 6 + Lucide React |
| Windows helper | Rust (`native/`, the `windows` crate) built to `native/bin/bubble-helper.exe` and shipped in `resources\` |
| Installer | electron-builder, one-click per-user NSIS (`electron-builder.yml`, `build/installer.nsh`), unsigned |
| Unit testing | Vitest 3 (`tests/**/*.test.ts`, Node environment) |
| E2E testing | Python Playwright (`scripts/verify-ux.py`, self-cleaning sandbox + Vite server); Playwright Electron (`scripts/verify-electron.mjs`); installed app on disposable Windows (`scripts/windows/verify-takeover.mjs`) |
| Persistence | JSON file at `path.join(getUserDataPath(), 'settings.json')` (`%APPDATA%\BubbleExplorer\settings.json` on Windows, `~/.config/BubbleExplorer/settings.json` on Linux) |

### npm & Verification Scripts
- `npm run dev` — Starts Vite dev server on `http://127.0.0.1:5173` (with serve-only dev API bridge), compiles Electron, and launches Electron with `VITE_DEV_SERVER_URL`.
- `npm run build` — Runs `build:renderer` (`dist/`) and `build:electron` (`dist-electron/`).
- `npm run build:renderer` — Vite production bundle (`base: './'`, dev middleware excluded).
- `npm run build:electron` — `tsc -p tsconfig.electron.json`.
- `npm start` — Runs `npm run build && electron .`.
- `npm run typecheck` — Typechecks both `tsconfig.json` and `tsconfig.electron.json`.
- `npm test` — Runs `vitest run`.
- `npm run build:helper` — Builds the Windows helper. Needs Rust; on Linux also the `x86_64-pc-windows-gnu` target and mingw-w64.
- `npm run dist` — Builds everything and the Windows installer into `release/`.
- `npm run test:electron` — Drives the real Electron app: launch paths, single instance, windows, clipboard, drops. On a headless Linux machine, run it under `xvfb-run -a`.
- `node scripts/windows/verify-takeover.mjs <setup.exe>` — Installs, toggles, upgrades and uninstalls, and compares the registry before and after. Refuses to run outside GitHub Actions or Windows Sandbox. Never work around that check.
- `python3 scripts/verify-ux.py` — Spawns an isolated Vite dev server with temporary `XDG_CONFIG_HOME` / `XDG_DATA_HOME`, executes the live user-journey E2E matrix at `1280x820` and `960x660` via headless Chrome/Playwright, and deletes all temp files on exit. Pass `--url http://127.0.0.1:5173` to reuse a running server or `--screenshots <dir>` to capture PNGs.

> **Windows PowerShell note**: Do not use `&&` directly in PowerShell 5.1; use `;` and check `$LASTEXITCODE`. (Inside `package.json`, npm scripts run via `cmd.exe`, where `&&` works.)

> **npm 12 install scripts**: `electron` and `esbuild` require postinstall scripts. If cloning fresh on npm 12+, approve them (`allowScripts` is configured in `package.json`) and execute their `install.js` scripts so the Electron binary is downloaded.

---

## 3. Repository & Module Map

```
BubbleExplorer/
├── package.json                      # No "type": "module" so Electron CJS stays clean
├── tsconfig.json                     # Renderer + shared + tests (strict, bundler resolution)
├── tsconfig.electron.json            # Electron + shared -> dist-electron/ (CommonJS)
├── vite.config.ts                    # Vite config + serve-only POST /__bubble_dev_api/:method bridge
├── vitest.config.ts                  # Vitest unit test config (tests/**/*.test.ts, Node env)
├── index.html                        # CSP (img-src 'self' data: blob:) + inline SVG purple-orb favicon
├── README.md                         # Feature overview, 45-action controls table, quick start
├── ROADMAP.md                        # 7-pillar File Explorer replacement roadmap & status
├── AGENTS.md                         # This handbook (shared instructions for all coding agents)
├── CLAUDE.md                         # Imports AGENTS.md for Claude Code
├── TAKEOVER.md                       # Status of each item needed to replace File Explorer, and manual Windows checks
├── electron-builder.yml              # Installer configuration
├── build/
│   ├── installer.nsh                 # Gives folders back to File Explorer on uninstall
│   └── restore-file-explorer.reg     # Shipped as resources\Restore File Explorer.reg, for when the app won't start
├── native/                           # bubble-helper.exe (Rust): one JSON request per line on stdin, answers on stdout
│   └── src/                          # protocol.rs (command list), clipboard, files, operations, shell_menu, shell_window, volumes, util
├── .github/workflows/ci.yml          # Windows: helper, tests, Electron E2E, installer, takeover on Server 2022/2025. Linux: tests, Electron E2E, UX suite
├── scripts/
│   ├── build-helper.mjs              # Builds native/ into native/bin/
│   ├── make-icon.mjs                 # Draws build/icon.*
│   ├── verify-electron.mjs           # E2E checks in the real Electron app
│   ├── windows/verify-takeover.mjs   # Installer and registry checks, disposable machines only
│   └── verify-ux.py                  # Self-cleaning Playwright E2E user-journey verifier
├── shared/
│   ├── types.ts                      # THIS_PC_PATH, FsItem, ViewMode, SortField, AppSettings, KeybindAction (45), BubbleApi (65)
│   └── keybinds.ts                   # DEFAULT_KEYBINDS, KEYBIND_ACTION_META, normalize/format/conflicts
├── electron/
│   ├── main.ts                       # BrowserWindow, titleBarOverlay (h:40), windows, single instance, launch paths, ipcMain handlers, per-window watchers
│   ├── preload.ts                    # contextBridge exposing window.bubbleApi (all 65 methods)
│   ├── platformShell.ts              # Guarded runtime wrapper for Electron app/shell/clipboard with Node/XDG fallbacks
│   ├── launchArgs.ts                 # Pure parser for launch paths (quotes, C:", switches) and LaunchQueue for paths that arrive early
│   ├── fileManagerService.ts         # Default-file-manager toggle: registry plan, backup, restore, repair, status
│   ├── regFile.ts                    # Reads and writes .reg text and exports
│   ├── nativeHelper.ts               # Starts bubble-helper.exe: callHelper (shared process), callIsolatedHelper (own process), HelperError
│   ├── fileClipboard.ts              # Files and pictures on the Windows clipboard, with an in-memory fallback
│   ├── shellService.ts               # Windows context menu, allowed shell verbs, shortcuts
│   ├── fsService.ts                  # Drives, listDirectory, resolvePathInput, getKnownFolders, openRecycleBin, readFilePreview, getItemProperties, computeChecksum, setReadOnly, DirectoryWatcher
│   ├── fsOperations.ts               # validateEntryName, createFolder/File, renameItem, copyItems, moveItems, duplicateItems, trashItems, deleteItemsPermanent, undoOperation
│   ├── transferEngine.ts             # Copy/move engine: folder merge, per-file conflicts, staged writes, cross-volume moves, undo records
│   ├── replacedBackups.ts            # Keeps files a transfer replaced until undo can't need them, then sends them to the Recycle Bin
│   ├── archiveService.ts             # crc32, streaming ZIP with ZIP64, Zip Slip guards, tar.exe for other formats
│   ├── searchService.ts              # Recursive search: wildcards, filters by type/date/size, streamed results, cancel
│   ├── windowsIndex.ts               # Queries the Windows Search index
│   ├── directoryReader.ts            # Lists a folder with sizes, dates, attributes and OneDrive status (helper, or fs as a fallback)
│   ├── jobs.ts                       # Long operations: progress, pause, cancel, retry questions
│   ├── fileCopy.ts                   # Copies one file with progress (helper, or streams as a fallback)
│   ├── networkService.ts             # Network paths, computers, shares, sign-in
│   ├── driveService.ts               # Eject, format, rename, map, disconnect
│   ├── recycleBin.ts                 # Reads and empties the Recycle Bin
│   ├── cloudFiles.ts                 # OneDrive: keep on this device, free up space
│   ├── thumbnails.ts                 # Icons and thumbnails from Windows
│   ├── itemDetails.ts                # Extra Details columns from the Windows property system
│   ├── ideService.ts                 # Built-in presets, detectInstalledIdes, buildLaunchArgs, quoteShellArg, launchIde, openTerminal, openWithDialog
│   └── settingsStore.ts              # createDefaultSettings, mergeWithDefaults, atomic loadSettings/saveSettings
├── src/
│   ├── main.tsx                      # React root entry
│   ├── App.tsx                       # Top-level orchestrator: tabs, watcher, clipboard/conflicts/undo, DnD, context menus, modals, TooltipProvider
│   ├── vite-env.d.ts                 # Declares window.bubbleApi
│   ├── utils/
│   │   ├── bubbleApi.ts              # Unified IPC client (window.bubbleApi in Electron, /__bubble_dev_api/:method in Vite serve)
│   │   ├── dragAndDrop.ts            # Copy or move rule, starting drags, reading drops from this app and others
│   │   ├── launchTargets.ts          # Folders that Windows asks this window to open
│   │   ├── platform.ts               # isWindowsApp
│   │   ├── orbitLayout.ts            # Pure radial geometry, 6 o'clock focus, endless repeating ring, deterministic purple tints
│   │   ├── folderViews.ts            # View and sort order per folder
│   │   └── sortAndFilter.ts          # Natural sorting, glob filtering, formatting, drag-and-drop guards, icon categories
│   ├── hooks/
│   │   ├── useDeepSearch.ts          # Search state, filters and streamed results
│   │   ├── useVirtualItems.ts        # Draws only the visible rows or tiles of long lists
│   │   ├── useItemDetails.ts         # Loads extra columns for the visible rows
│   │   ├── useDirectory.ts           # Boots at THIS_PC_PATH, parent focus memory, multi-select, filter, live fs:changed refresh
│   │   ├── useDropTargets.ts         # Drop handlers and highlight, shared by the views, sidebar, breadcrumbs and tabs
│   │   ├── useOrbitRing.ts           # Endless-ring position: rAF easing, scroll direction, rotate-to-clicked-slot
│   │   ├── useExplorerTabs.ts        # Multi-tab state, per-tab history stacks, view mode per tab
│   │   └── useKeybinds.ts            # Global keyboard + wheel accumulator + mouse button dispatcher (45 ordered actions)
│   ├── components/
│   │   ├── Tooltip.tsx               # Delegated TooltipProvider, Tooltip wrapper, tooltipProps() helper
│   │   ├── TitleBar.tsx              # Two-row header: tabs, Back/Forward/Up/Refresh, editable address bar, breadcrumbs, filter, deep search, view switcher, sort popover, toggles
│   │   ├── QuickAccessRail.tsx       # System Locations, Pinned Folders (deduped from Recent), Recent Folders (max 8) with DnD
│   │   ├── BubbleOrbit.tsx           # Responsive orbital stage (is-compact-stage), 6 o'clock hero pill, top fade veil, SVG beam
│   │   ├── DetailsView.tsx           # Sortable table (Name, Date Modified, Type, Size) with selection checkboxes & DnD
│   │   ├── GridView.tsx              # Tile cards with lazy-loaded image thumbnails (object-fit: contain) & DnD
│   │   ├── PreviewPane.tsx           # Debounced inspector: text, image, archive entries, folder counts, binary, drive meters
│   │   ├── ItemIcon.tsx              # Windows or category icon, and flags (link, read-only, OneDrive)
│   │   ├── JobsPanel.tsx             # Progress, pause, cancel and retry
│   │   ├── ArchiveModal.tsx          # Browses inside an archive
│   │   ├── RecycleBinModal.tsx       # Restore, delete, empty
│   │   ├── SignInButton.tsx          # Shown with errors of network places
│   │   ├── PropertiesModal.tsx       # Recursive folder size/counts, timestamps, Read-only toggle, wrapped SHA-256 + copy
│   │   ├── SearchResultsOverlay.tsx  # Recursive deep search modal with match highlighting & Open location
│   │   ├── FileDialogs.tsx           # CreateEntryModal (templates), RenameModal (stem select + validation), ConfirmDeleteModal, ConflictResolutionModal
│   │   ├── ContextMenu.tsx           # Viewport-clamped menu with Arrow/Home/End/Enter/Esc keyboard navigation
│   │   ├── ActionHud.tsx             # Single-line live keybind hint bar showing IDE target folder
│   │   ├── StatusBar.tsx             # Item/selection counts, selection bytes, clipboard pill, Undo, Properties, view/sort badge
│   │   ├── WindowsSettings.tsx       # Settings tab for the default-file-manager toggle
│   │   ├── KeybindRecorder.tsx       # Live capture pill for keys, wheel scroll, and mouse buttons
│   │   ├── SettingsModal.tsx         # Tabbed settings (IDE & Behavior, Keybinds, Navigation & Feel)
│   │   └── Toast.tsx                 # Bottom-right floating status banner clear of address bar and modals
│   └── styles/
│       └── global.css                # Obsidian-purple glassmorphic design system, dark scrollbars, responsive breakpoints (1040px/880px)
└── tests/
    ├── dataSafety.test.ts            # Data-loss regressions: merge, failed replace, undo, cross-volume moves, backups
    ├── dragAndDrop.test.ts           # Copy or move rule, drops from other programs
    ├── fileManagerService.test.ts    # Registry plan, backup, restore and repair against a fake registry
    ├── launchArgs.test.ts            # Launch path parsing and the launch queue
    ├── nativeHelper.test.ts          # The real helper; runs on Windows only
    ├── archiveModal.test.ts          # Folders inside archives
    ├── directoryReader.test.ts       # Attributes, hidden names, OneDrive status
    ├── folderViews.test.ts           # View per folder, and its place in the settings file
    ├── jobs.test.ts                  # Progress, pause, cancel, retry
    ├── networkService.test.ts        # Servers, shares, breadcrumbs
    ├── recycleBin.test.ts            # Info files, list, restore, delete
    ├── virtualItems.test.ts          # Which rows are drawn
    ├── shellService.test.ts          # Shortcuts and refused verbs
    ├── archiveService.test.ts        # ZIP compress/list/extract & Zip Slip traversal defense
    ├── fileDialogs.test.ts           # Client-side Windows filename validator edge cases
    ├── fsOperations.test.ts          # CRUD, copy/move conflicts, keepBoth, trash, undo
    ├── fsService.test.ts             # Listing, path expansion, properties, checksum, DirectoryWatcher
    ├── ideService.test.ts            # Arg template substitution, cmd.exe quoting, Antigravity IDE detection
    ├── keybinds.test.ts              # Normalization, display formatting, zero conflicts across 45 actions
    ├── orbitLayout.test.ts           # Modulo wrapping, 6 o'clock focus, endless ring, easing, top fade, tints
    ├── searchService.test.ts         # Recursive search, wildcards, hidden/foldersOnly, truncation
    ├── settingsStore.test.ts         # Schema merging, enum validation, pinned/recent sanitization
    └── sortAndFilter.test.ts         # Natural sort, filtering, byte/date formatting, DnD guards
```

---

## 4. IPC Contract (65 `BubbleApi` Methods: `electron/preload.ts` ↔ `electron/main.ts` ↔ `vite.config.ts`)

All renderer-to-main calls go through `src/utils/bubbleApi.ts` → `window.bubbleApi` (`BubbleApi` in `shared/types.ts`). The 59 request/response handlers, 5 event channels and 1 local method match 1:1 across `shared/types.ts`, `electron/preload.ts`, `electron/main.ts`, `vite.config.ts` (`POST /__bubble_dev_api/:method`), and `src/utils/bubbleApi.ts`:

| `window.bubbleApi` method | IPC channel | Description |
| --- | --- | --- |
| `listDirectory(targetPath, options)` | `fs:list` | Returns `DirectoryListing` (`THIS_PC_PATH` lists ready drives) |
| `openFile(filePath)` | `fs:openFile` | Opens file with OS default app. Folders and shortcuts to folders come back as `navigateTo`, so they open in the app |
| `revealInExplorer(targetPath)` | `fs:reveal` | Starts `explorer.exe` directly, so it still opens File Explorer after the takeover |
| `openInIde(ideId, targetPath)` | `ide:open` | Resolves configured/detected IDE and spawns detached process |
| `detectIdes()` | `ide:detect` | Scans Windows paths / `PATH` for presets & custom IDEs |
| `pickExecutable()` | `ide:pickExecutable` | Opens native file picker for IDE executable (`null` in Vite dev bridge) |
| `getSettings()` | `settings:get` | Returns in-memory `AppSettings` |
| `saveSettings(settings)` | `settings:save` | Sanitizes via `mergeWithDefaults` & atomically persists JSON |
| `resetSettings()` | `settings:reset` | Overwrites settings file with `createDefaultSettings()` |
| `minimizeWindow()` | `window:minimize` | Minimizes active BrowserWindow (no-op in Vite dev bridge) |
| `resolvePathInput(rawInput)` | `fs:resolvePath` | Expands `%ENV_VAR%` and `~`, validates target directory |
| `getKnownFolders()` | `fs:knownFolders` | Returns `KnownFolderEntry[]` (`This PC`, user libraries, `Recycle Bin`) |
| `createFolder(parentPath, name)` | `fs:createFolder` | Creates folder, returns `TransferResult` with `UndoRecord` |
| `createFile(parentPath, name, initialContent?)` | `fs:createFile` | Creates file with optional template content |
| `renameItem(targetPath, newName)` | `fs:rename` | Renames file/folder (supports case-only hop rename) |
| `copyItems(sourcePaths, destDir, conflictPolicy?, resolutions?)` | `fs:copy` | Copies and merges folders. `ask` returns one conflict per file; `resolutions` answers them by `destPath` |
| `moveItems(sourcePaths, destDir, conflictPolicy?, resolutions?)` | `fs:move` | Same rules as `copyItems`, with an `EXDEV` cross-volume fallback |
| `duplicateItems(sourcePaths)` | `fs:duplicate` | Duplicates items using `" - Copy"` collision-safe suffixes |
| `trashItems(targetPaths)` | `fs:trash` | Sends items to Recycle Bin / XDG Trash, returns a `trash` `UndoRecord`. Items on a drive without a Recycle Bin are left alone and listed in `notRecyclable` |
| `deleteItemsPermanent(targetPaths)` | `fs:deletePermanent` | Permanently removes files/folders |
| `undoOperation(record)` | `fs:undo` | Reverts an `UndoRecord`. On partial failure `remainingRecord` holds what is still undoable |
| `compressToZip(sourcePaths, destZipPath?)` | `fs:compressZip` | Compresses items into a `.zip` archive via `node:zlib` |
| `extractZip(zipPath, destDir?)` | `fs:extractZip` | Extracts `.zip` archive with Zip Slip path-traversal guards |
| `readFilePreview(targetPath)` | `fs:preview` | Returns bounded text/image/archive/folder/drive `FilePreviewData` |
| `getItemProperties(targetPath)` | `fs:properties` | Returns `ItemProperties` with recursive folder size & counts |
| `computeChecksum(filePath)` | `fs:checksum` | Streams file and returns hex SHA-256 digest |
| `setReadOnly(targetPath, readOnly)` | `fs:setReadOnly` | Toggles read-only permission bit/attribute |
| `searchDirectory(options)` | `fs:search` | Recursively searches filenames matching `SearchQueryOptions` |
| `openTerminal(targetPath)` | `shell:openTerminal` | Launches OS terminal rooted at `targetPath` |
| `openWithDialog(filePath)` | `shell:openWith` | Opens native "Open With" picker for `filePath` |
| `openRecycleBin()` | `shell:openRecycleBin` | Opens OS Recycle Bin / Trash |
| `writeClipboardText(text)` | `clipboard:writeText` | Writes text via `platformShell.writeClipboardText` |
| `watchDirectory(targetPath)` | `fs:watch` | Replaces active `DirectoryWatcher` target (debounced 250ms) |
| `onDirectoryChanged(callback)` | `fs:changed` (event) | Subscribes to watcher events; returns unsubscribe function (no-op in Vite dev bridge) |
| `claimLaunchTargets()` | `app:claimLaunchTargets` | The folders this window was asked to open before it was ready |
| `onOpenTargets(callback)` | `app:openTargets` (event) | Folders that Windows asks a running window to open in tabs |
| `openNewWindow(path?)` | `window:new` | Opens another window in the same process |
| `onSettingsChanged(callback)` | `settings:changed` (event) | Another window saved the settings |
| `getFileManagerStatus()` | `fileManager:status` | Reads the registry: whether the app is the default, off, or needs repair |
| `setFileManagerEnabled(on)` | `fileManager:set` | Turns the takeover on (with backup) or off (with restore) |
| `startDrag(paths)` | `shell:startDrag` | Hands a drag to the system, so other programs can receive the files |
| `getPathForFile(file)` | none (preload) | The path behind a dropped `File`, or `''` |
| `saveNewFile(parentPath, name, data)` | `fs:saveNew` | Saves dropped contents that have no path, such as a picture from a browser |
| `readClipboardFiles()` | `clipboard:readFiles` | Files on the clipboard, copied or cut, and whether it holds a picture |
| `writeClipboardFiles(paths, mode)` | `clipboard:writeFiles` | Copies or cuts files for any program to paste |
| `clearClipboardFiles(token)` | `clipboard:clearFiles` | Empties the clipboard, unless it has changed since `token` |
| `pasteClipboardImage(destDir)` | `clipboard:pasteImage` | Saves the copied picture as a PNG |
| `showShellMenu(paths, isBackground?)` | `shell:menu` | Opens the Windows context menu. Returns a `verb` that the app must carry out |
| `runShellVerb(paths, verb)` | `shell:verb` | Runs `properties`, `print` or `runas` |
| `createShortcuts(targetPaths)` | `fs:createShortcuts` | Creates a shortcut next to each item |
| `runElevated(request)` | `fs:elevated` | Repeats a refused operation through Windows, which asks for administrator rights |
| `controlJob(id, command)` | `jobs:control` | Pauses, resumes or cancels a job, or answers its retry question |
| `onJobsChanged(callback)` | `jobs:changed` (event) | The running jobs of this window, with progress |
| `listArchive(archivePath)` | `fs:listArchive` | Everything inside an archive |
| `openArchiveEntry(archivePath, entryPath)` | `fs:openArchiveEntry` | Opens a read-only copy of one file inside a ZIP |
| `cancelSearch()` | `fs:cancelSearch` | Stops this window's search |
| `onSearchProgress(callback)` | `search:progress` (event) | Results as they are found |
| `getFileIcon(filePath)` | `fs:icon` | The Windows icon as a data URL, or `null` |
| `getThumbnail(filePath, size)` | `fs:thumbnail` | A thumbnail from Windows, or `null`. Never downloads an online-only file |
| `getItemDetails(paths, columns)` | `fs:details` | Values for the extra Details columns |
| `setCloudPinned(paths, pinned)` | `fs:cloudPinned` | "Always keep on this device" or "Free up space" |
| `connectShare(targetPath)` | `network:connect` | Signs in to a server or share with the Windows password prompt |
| `runDriveCommand(command, target, label?)` | `drive:command` | `eject`, `format`, `rename`, `map` or `disconnect` |
| `listRecycleBin()` | `recycleBin:list` | What is in the Recycle Bin. Restore with `undoOperation({ kind: 'trash', items })` |
| `emptyRecycleBin()` | `recycleBin:empty` | Empties it on all drives |

---

## 5. Settings, Dev Bridge, Tooltips & Keybinds Architecture

### `AppSettings` Schema (`shared/types.ts` & `electron/settingsStore.ts`)
- Core fields: `version`, `selectedIdeId`, `customIdes`, `keybinds`, `foldersOnly`, `showHidden`, `shiftEnterTarget`, `minimizeOnIdeOpen`, `invertScroll`, `scrollSensitivity`, `maxVisibleBubbles` (clamped `[6, 14]`), `animationSpeed`.
- Explorer layout & navigation fields:
  - `defaultViewMode`: `'orbit' | 'details' | 'grid'` (default `'orbit'`)
  - `sortBy`: `'name' | 'modified' | 'created' | 'size' | 'type'` (default `'name'`)
  - `sortDirection`: `'asc' | 'desc'` (default `'asc'`)
  - `showPreviewPane`: `boolean` (default `false`)
  - `showQuickAccess`: `boolean` (default `true`)
  - `showStatusBar`: `boolean` (default `true`)
  - `pinnedFolders`: `BreadcrumbItem[]` (default `[]`, sanitized & deduped case-insensitively)
  - `detailsColumns`: extra Details columns, from `DETAILS_COLUMNS` (default `[]`)
  - `rememberFolderViews` (default `false`) and `folderViews`: view and sort order by folder, capped at 300. Read and write them through `src/utils/folderViews.ts`
  - `recentFolders`: `BreadcrumbItem[]` (default `[]`, sanitized, deduped case-insensitively, capped at `8`; pinned items are filtered out from Recent display in `QuickAccessRail.tsx`)
- Atomic persistence: `saveSettings()` writes `settings.json.tmp` and renames into place.

### Vite Dev API Bridge (`vite.config.ts`)
- Registered with `apply: 'serve'`, so production builds (`dist/`) contain zero server middleware or Node imports.
- Handles `POST /__bubble_dev_api/:method` with strict `Object.prototype.hasOwnProperty.call(handlers, method)` guard, `405` on non-POST, `404` on unknown methods, `400` on malformed JSON, `204` on `undefined` returns, and `8 MB` body cap.
- `src/utils/bubbleApi.ts` detects `isElectronRenderer()` and transparently routes calls either to `window.bubbleApi` or `fetch('/__bubble_dev_api/' + method, ...)`.

### Delegated Hover Hints (`src/components/Tooltip.tsx`)
- `<TooltipProvider />` mounts once inside `App.tsx` and attaches capturing listeners (`pointerover`, `pointerout`, `focusin`, `focusout`, `pointerdown`, `keydown`, `scroll`, `resize`) across the document.
- Reads `data-tooltip`, `data-tooltip-shortcut`, `data-tooltip-detail`, and `data-tooltip-placement` from the closest matching anchor, portals `.bubble-tooltip` to `document.body` (`z-index: 950`), auto-flips on tight edges, and clamps strictly inside the viewport (`8px` margin).
- Use `tooltipProps(label, shortcut?, detail?, placement?)` or `<Tooltip>` to emit attributes and matching `aria-label` without native `title=`.

### Keybinds (`shared/keybinds.ts` & `src/hooks/useKeybinds.ts`)
- Canonical keyboard order: `Ctrl+Alt+Shift+Meta+<Key>` (letters uppercased, space as `Space`, backtick as `` ` ``).
- Mouse/wheel tokens: `WheelDown`, `WheelUp`, `MouseBack`, `MouseForward`, `MiddleClick`.
- `findKeybindConflicts()` allows disjoint groups (`'folder'` vs `'file'`) to share `Enter` (`openFolder` / `openFile`) with zero conflicts across all 45 default actions.
- Wheel smoothing (`useKeybinds.ts`): accumulates `deltaY` against `snappy: 40`, `balanced: 85`, `smooth: 130`, applies `invertScroll`, `45ms` cooldown, `180ms` idle reset. Active only when `captureWheel` is `true` (Orbit view).

---

## 6. Orbital Geometry & Responsive Layout

- **Endless ring**: `useOrbitRing.ts` keeps an unbounded `target` slot and a fractional `position` that eases toward it with `requestAnimationFrame`; `BubbleOrbit.tsx` recomputes every slot from `position` each frame. Do not add CSS `transform`/`opacity` transitions to `.orbit-bubble`: they would cut across the ring.
  - Bubbles are keyed by `slot.virtualIndex`, not by path, because one item can occupy several slots. Repeats have `isRepeat` (`aria-hidden`, not tabbable, still clickable).
  - `useDirectory.ts` exposes `stepCount` (signed running total) so the ring knows the scroll direction; with two items the wrapped `selectedIndex` alone is ambiguous.
  - New `items` (navigation, filter, sort, refresh) snap the ring instead of rolling it.
- `src/utils/orbitLayout.ts` (pure, DOM-free):
  - `offset === 0` (focused item at rest) is always anchored directly beneath the parent at **`Math.PI / 2` (6 o'clock)** with `scale: 1.16`, `opacity: 1`, `zIndex: 50`.
  - Upper-hemisphere slots (`y < 0`) receive `zIndex < 28` so they glide behind `.orbit-top-fade` and emerge smoothly as the user scrolls.
  - Lower non-focused slots use `zIndex >= 30`.
  - `getOrbitOpacity()` reaches exactly `0` at the parent bubble's top edge (`y <= -parentRadius`); `BubbleOrbit.tsx` marks those slots `.is-out-of-view` (`visibility: hidden`). `PARENT_RADIUS*` constants there must match `.center-bubble` sizes in `global.css`.
  - `getBubblePurpleTint(key)` deterministically hashes paths to `'none'`, `'soft'`, or `'deep'`.
- `BubbleOrbit.tsx` measures the stage via `ResizeObserver`, derives `radiusX`/`radiusY`, and adds `.is-compact-stage` when `width < 680 || height < 480` so the focused pill, center bubble, and sibling orbs scale cleanly without overlapping even at `960x660` with both side panes open.
- CSS responsive breakpoints in `src/styles/global.css` (`1040px` and `880px`) tighten side panes, balance Details columns, keep the Address Bar breadcrumbs truncated cleanly before actions, and keep `.action-hud` on a single horizontal line.

---

## 7. Extension Playbooks

### A. Add a New Customizable Keybind Action
1. Add the union member to `KeybindAction` in `shared/types.ts`.
2. Add defaults to `DEFAULT_KEYBINDS` and metadata to `KEYBIND_ACTION_META` in `shared/keybinds.ts`.
3. Add the action to `ORDERED_ACTIONS` in `src/hooks/useKeybinds.ts` in modifier-specificity order.
4. Handle the `case` inside `handleAction` in `src/App.tsx`.
5. Update `tests/keybinds.test.ts` (and `README.md` controls table if user-facing). `SettingsModal.tsx` renders all `KEYBIND_ACTION_META` entries automatically.

### B. Add a New IPC Method
1. Add the signature to `BubbleApi` in `shared/types.ts`.
2. Forward via `ipcRenderer.invoke` (or `on`) in `electron/preload.ts`.
3. Register `ipcMain.handle` (or `webContents.send`) in `electron/main.ts`.
4. Add the matching dev handler in `vite.config.ts` (`createBubbleDevApiPlugin`).
5. Expose the wrapper method in `src/utils/bubbleApi.ts`.

### C. Add a New Persistent Setting
1. Add the field to `AppSettings` in `shared/types.ts`.
2. Add default & strict validation/clamping in `electron/settingsStore.ts`.
3. Update `FALLBACK_SETTINGS` in `src/App.tsx`.
4. Add controls (with `tooltipProps(...)`) in `src/components/SettingsModal.tsx`.
5. Add validation assertions in `tests/settingsStore.test.ts`.

---

## 8. Cross-Platform & Windows-Specific Gotchas

1. **Drive enumeration without `wmic`**: `electron/fsService.ts` uses `powershell.exe -NoProfile -NonInteractive` with `[System.IO.DriveInfo]::GetDrives()` plus a parallel `A:\`–`Z:\` `fs.access` fallback on Windows (and mounts `/` + `Home` on Linux/macOS).
2. **Node 24 `spawn()` with `.cmd`/`.bat` shims**: `electron/ideService.ts` uses `shell: false` only for direct executable paths containing a path separator, and `shell: true` with `quoteShellArg()` for `.cmd`/`.bat` or bare command names.
3. **Permission-restricted folders (`EACCES` / `EPERM`)**: `listDirectory()` returns an empty `items` array plus a friendly `error` string rendered cleanly inside all 3 views.
4. **Electron main/Node safety**: Always route `app`, `shell`, and `clipboard` calls through `electron/platformShell.ts`. Do not import `'electron'` at the top level of shared/service files.
5. **`dist-electron` path invariant**: `tsconfig.electron.json` compiles `electron/**/*` and `shared/**/*` with `"rootDir": "."` to `dist-electron/electron/main.js` and `dist-electron/electron/preload.js`. Production HTML resolves via `path.join(__dirname, '../../dist/index.html')`.
6. **Custom titlebar drag region**: `electron/main.ts` uses `titleBarStyle: 'hidden'` + `titleBarOverlay` (`height: 40`) on Windows. Interactive elements inside `.titlebar` carry `.no-drag`, and right padding (`148px`) reserves space for native min/max/close buttons.
7. **Zip Slip defense**: `electron/archiveService.ts` rejects null bytes, leading slashes, drive prefixes, backslash escapes, `..` traversal, symlink chains, and out-of-bounds targets before extracting any entry.
8. **Never lose a file**: all copies and moves go through `electron/transferEngine.ts`. Don't add `fs.rm` or `fs.cp` calls that can touch user data outside it. Replaced files are stashed in `.BubbleExplorer-replaced` on the same volume and restored by undo; undoing a create or copy uses the Recycle Bin. Every delete must push an undo entry (`irreversible` if it can't be undone), or Ctrl+Z would undo something older.
9. **Large folders**: always list through `readItems()` in `electron/directoryReader.ts`. The helper returns sizes, dates and attributes in one pass. Lists above 200 items draw only the visible rows (`useVirtualItems`).
10. **Long operations are jobs**: anything that copies, moves, deletes or packs files runs through `jobs.run()` in `electron/main.ts` and calls `checkpoint()`, `onBytes` and `onError` from its context, so it can be paused, cancelled and retried.
11. **Online-only files**: call `isOnlineOnly()` before reading the contents of a file nobody asked to open. Reading it downloads it.
12. **Places that aren't folders**: use `isVirtualPath()` (This PC, Network, `\\server`) before creating, pasting or dropping. `\\server` is not a folder for `fs`.
13. **Ejectable drives**: an open `fs.watch` keeps Windows from ejecting a drive, so `DirectoryWatcher` polls there. Don't keep other handles or working folders on them.
14. **"Show in folder"**: `native/src/shell_window.rs` registers a stand-in for a File Explorer window. `RegisterPending` must come before `Register`, or the calling program hangs for 20 seconds.
15. **Refreshing never cancels opening a folder**: inside `useDirectory.ts`, list the current folder again through `reload()`, not `loadPath(currentPathRef.current)`. While another folder is opening, `reload()` lists that one instead.
