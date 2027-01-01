# BubbleExplorer Full File Explorer Roadmap

This roadmap specifies the architecture, contracts, module ownership, design tokens, and verification criteria required for **BubbleExplorer** to serve as a full-featured replacement for the default Windows File Explorer while preserving its obsidian-and-purple orbital identity.

---

## Core Invariants (Must Not Regress)

1. **Starts at `"This PC"` (`THIS_PC_PATH`)** on every launch without a folder path, with ready drives orbiting the center bubble.
2. **Orbital 6-o'clock focus**: Focused child sits directly below the parent bubble (`angleRad = Math.PI / 2`), scaled up, connected by a glowing purple beam, while upper-hemisphere bubbles sit behind the top fade veil (`zIndex < 28`).
3. **Keybind-first architecture**: All keyboard, wheel, and mouse side-button shortcuts flow through `shared/keybinds.ts` and `src/hooks/useKeybinds.ts`.
4. **Strict IPC isolation**: Renderer accesses host OS capabilities solely through `window.bubbleApi` (`BubbleApi` in `shared/types.ts`). No `nodeIntegration` in the renderer.
5. **Windows-first with safe cross-platform runtime**: Full PowerShell / drive-letter / `win32` shell behavior stays intact while `electron/platformShell.ts` and the Vite dev bridge enable safe Node/Vitest/browser execution on Linux/macOS/Windows.

---

## The 7 Pillars

### Pillar 1 — File & Folder CRUD, Clipboard, Conflicts, Trash, Undo & Live Watcher
- Create new folder (`Ctrl+Shift+N`) and create new file (`Ctrl+N`) with inline validation and collision-safe defaults.
- Rename in place (`F2`) selecting filename stem (preserving extension).
- Clipboard operations: Copy (`Ctrl+C`), Cut (`Ctrl+X`), Paste (`Ctrl+V`), Duplicate (`Ctrl+D`), Copy Path (`Ctrl+Shift+C`).
- Conflict resolution modal/flow supporting `replace`, `keepBoth`, `skip`, and `ask` (`ConflictPolicy` / `FileConflictItem`).
- Safe Trash / Recycle Bin delete (`Delete`) via `platformShell.trashItem` and confirmed permanent delete (`Shift+Delete`).
- Undo stack (`Ctrl+Z`) covering `create`, `rename`, `copy`, and `move` operations (`UndoRecord`).
- Live directory watcher (`fs.watch`) emitting debounced `fs:changed` events plus manual Refresh (`F5` / `Ctrl+R`).

### Pillar 2 — Multi-Tab Browsing, History Stack, Address Bar & Quick Access
- Multi-tab strip supporting New Tab (`Ctrl+T`), Close Tab (`Ctrl+W`), Next Tab (`Ctrl+Tab`), Previous Tab (`Ctrl+Shift+Tab`), keeping at least one tab open.
- Per-tab Back / Forward / Up navigation history (`Alt+ArrowLeft`, `MouseBack`, `Alt+ArrowRight`, `MouseForward`, `Backspace`/`Escape`).
- Editable Address Bar (`Ctrl+L`, `Alt+D`, `F4`) with `%ENV_VAR%` and `~` expansion via `resolvePathInput`.
- Collapsible Quick Access Sidebar (`Ctrl+B`) listing System Locations (`This PC`, `Home`, `Desktop`, `Downloads`, `Documents`, `Pictures`, `Music`, `Videos`, `Recycle Bin`), user Pinned Folders, and capped Recent Folders (max 8, case-insensitive dedupe).

### Pillar 3 — View Modes & Universal Sorting
- **Orbital Ring View (`Ctrl+1`)**: Preserves the 6-o'clock bottom focus, top fade veil, and deterministic black/purple tint distribution (`none`, `soft`, `deep`).
- **Details Table View (`Ctrl+2`)**: Sortable multi-column table (`Name`, `Date Modified`, `Type`, `Size`) with selection checkboxes/states and inline metadata.
- **Grid / Tiles View (`Ctrl+3`)**: Responsive tile layout with icons and image thumbnails where supported.
- Universal sorting across all views by `name`, `modified`, `size`, or `type` in `asc` or `desc` direction (persisted in `AppSettings`, folders grouped cleanly before files).

### Pillar 4 — Multi-Selection, Context Menu & Drag-and-Drop
- Multi-selection state supporting `Ctrl+Click` toggle, `Shift+Click` contiguous range, `Ctrl+A` select all, and `Space` toggle focused item.
- Obsidian-purple viewport-clamped Context Menu (`ContextMenu.tsx`) adapting actions for blank space, single/multiple items, folders, drives, files, and `.zip` archives.
- Internal drag-and-drop (moving/copying items onto folders, sidebar entries, or breadcrumbs) and external OS file drops.

### Pillar 5 — Deep Search, Preview/Inspector, Properties, ZIP Archives & OS Shell Actions
- Recursive Deep Search (`Ctrl+Shift+F`) with cancellation/result caps (`SearchQueryOptions` / `SearchResult`), hidden-item and folders-only toggles.
- Collapsible Preview / Inspector Pane (`Alt+P`) showing bounded text previews, image data URLs, archive entry listings, binary notices, folder child counts, and drive usage metadata (`FilePreviewData`).
- Properties Modal (`Alt+Enter`) showing recursive folder size/counts, timestamps, hidden/symlink flags, writable read-only toggle (`setReadOnly`), and on-demand SHA-256 checksum (`computeChecksum`).
- Built-in ZIP Compress (`Ctrl+Shift+Z`) & Extract using `node:zlib` (no external binary requirement).
- Open Terminal Here (`` Ctrl+` ``) and native Open With dialog (`openWithDialog`).

### Pillar 6 — Cross-Platform Runtime Safety & Vite Dev API Bridge
- `electron/platformShell.ts` detects Electron main APIs safely at runtime (`typeof el === 'object' && el !== null && Boolean(el.app)`) so plain Node/Vitest/Vite never crash on `require('electron')`.
- XDG/temp Trash fallback with unique collision-safe naming and `EXDEV` cross-device move support.
- Vite dev-server API middleware bridge (development/testing only) implementing `window.bubbleApi` over local HTTP endpoints so automated browser tests can exercise real filesystem workflows without Electron while production builds keep full Windows PowerShell/drive/`win32` shell behavior.

### Pillar 7 — Unified Obsidian-Purple Hover Hints & User-Perspective Testing
- Unified `Tooltip.tsx` component with obsidian-purple glass styling and live keybind cap badges synced from `settings.keybinds` across every toolbar button, sidebar row, view switcher, modal action, and status control.
- User-perspective end-to-end verification checklist (verified via `scripts/verify-ux.py` + Wave 3 live Playwright & Electron smoke audit):
  - [x] Launch opens at `"This PC"` with drives orbiting around center and focused item at 6 o'clock beneath the top fade veil.
  - [x] Create folder/file, rename (`F2` stem select + inline validation), duplicate (`Ctrl+D`), copy/cut/paste with Replace / Keep Both (`" - Copy"`) / Skip conflict handling, and undo (`Ctrl+Z`).
  - [x] Recycle Bin (`Delete`) and permanent delete (`Shift+Delete` with confirmation); external file change refreshes via `fs.watch` and manual `F5`.
  - [x] Open/switch/close multiple tabs, navigate Back/Forward/Up, edit address bar using `~` and `%USERPROFILE%`/`%HOME%`, pin/unpin Quick Access entries (deduplicated from Recent).
  - [x] Switch between Orbit (`Ctrl+1`), Details (`Ctrl+2`), and Grid (`Ctrl+3`) views and sort by Name, Modified, Size, and Type (asc/desc) with natural numbering and `object-fit: contain` thumbnails.
  - [x] Multi-select with `Ctrl+Click`, `Shift+Click`, `Ctrl+A`, `Space`; viewport-clamped context menu with keyboard arrow navigation; drag-and-drop moves/copies cleanly.
  - [x] Deep Search (`Ctrl+Shift+F`), Preview Pane (`Alt+P`) for text/image/zip/folder, Properties (`Alt+Enter`) with read-only toggle and wrapped SHA-256 hash + copy, ZIP compress/extract, Open Terminal Here.
  - [x] Hovering controls displays unified obsidian-purple tooltips reflecting customized keybinds with zero native `title` leaks.
  - [x] `npm run typecheck`, `npm test` (10/10 files, 75/75 tests), `npm run build`, and `python3 scripts/verify-ux.py` pass with zero errors.

### Wave 3 Polish Summary
- Fixed `PropertiesModal` SHA-256 overflow by constraining `.props-grid` children and wrapping full digest with a `Copy Hash` button.
- Reset unthemed white border on `.titlebar-brand` and added inline SVG purple-orb favicon in `index.html` to eliminate `/favicon.ico` 404 console errors.
- Fixed `960x660` breadcrumb truncation/overlap, compact Orbit stage sizing (`.is-compact-stage`), single-line `ActionHud`, and rebalanced `DetailsView` column widths.
- Fixed `ContextMenu` keyboard `ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter` focus navigation and widened menu to avoid label truncation.
- Repositioned `Toast` to bottom-right clear of the Address Bar and centered modals; fixed `PreviewPane` folder/ZIP spacing and `SearchResultsOverlay` key hint spacing.
- Changed `GridView` thumbnails to `object-fit: contain`, deduplicated pinned folders out of Quick Access `Recent`, softened `.orbit-top-fade` veil for readability, aligned `"Move to Recycle Bin"` wording, and eliminated all native `title=` attributes in favor of delegated `data-tooltip` hints.
- Added `tests/fileDialogs.test.ts` and self-cleaning Playwright E2E runner `scripts/verify-ux.py`.

### Pillar 8 — Default File Manager
- Installer, launch paths, single instance, the default-file-manager toggle, and the Windows features behind it. [TAKEOVER.md](./TAKEOVER.md) has the items and their status.

---

## Module Ownership Table

| Wave / Owner | Owned Files | Responsibilities |
| --- | --- | --- |
| Wave 0 (`foundation`) | `ROADMAP.md`, `electron/platformShell.ts`, `shared/types.ts`, `shared/keybinds.ts`, `electron/settingsStore.ts`, `electron/preload.ts`, `tests/keybinds.test.ts`, `tests/settingsStore.test.ts` (plus minimal compatibility edits to `src/App.tsx` `FALLBACK_SETTINGS` and `src/components/SettingsModal.tsx` `CATEGORIES`) | Branch setup, dependency verification, safe Electron/Node shell wrapper, shared contracts, 45 conflict-free keybinds, settings schema & sanitization |
| Wave 1 (Backend FS & Shell) | `electron/fsService.ts`, `electron/fsOpsService.ts` (or ops modules), `electron/zipService.ts`, `electron/watchService.ts`, `electron/main.ts`, `tests/fs*.test.ts`, `tests/zip*.test.ts` | Drive/directory listing, path expansion, known folders, CRUD, copy/move/conflict/undo, Trash/permanent delete, recursive search, preview, properties, SHA-256, ZIP compress/extract, `fs.watch`, terminal/open-with/recycle-bin/clipboard IPC handlers |
| Wave 1 (Vite Dev Bridge) | `vite.config.ts`, `dev/viteBubbleApiBridge.ts` (dev-only), `src/utils/browserApiFallback.ts` | Dev HTTP bridge exposing `BubbleApi` for automated live browser testing without Electron |
| Wave 1 (Core UI Primitives & Navigation) | `src/components/Tooltip.tsx`, `src/components/TabBar.tsx`, `src/components/AddressBar.tsx`, `src/components/QuickAccessSidebar.tsx`, `src/components/StatusBar.tsx`, `src/components/ContextMenu.tsx` | Unified tooltips with live keybind badges, tabs, editable address bar, sidebar, status bar, viewport-clamped black/purple context menu |
| Wave 1 (Views & Overlays) | `src/components/BubbleOrbit.tsx`, `src/components/DetailsView.tsx`, `src/components/GridView.tsx`, `src/components/PreviewPane.tsx`, `src/components/PropertiesModal.tsx`, `src/components/SearchOverlay.tsx`, `src/components/ConflictModal.tsx`, `src/components/ConfirmDialog.tsx`, `src/components/PromptDialog.tsx` | Orbit/Details/Grid views with sorting and multi-selection, inspector pane, properties/checksum modal, deep search, conflict & CRUD dialogs |
| Wave 2 (Integration & Polish) | `src/hooks/useTabs.ts`, `src/hooks/useSelection.ts`, `src/hooks/useClipboard.ts`, `src/hooks/useDirectory.ts`, `src/hooks/useKeybinds.ts`, `src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/TitleBar.tsx`, `src/components/ActionHud.tsx`, `src/styles/global.css` | Wire all 45 keybinds, IPC calls, watcher events, DnD, modals, tooltips, and obsidian-purple styling across the full application |

---

## IPC Contract

The current table is in [AGENTS.md](./AGENTS.md), section 4.

--- | --- | --- |
| `listDirectory(targetPath, options)` | `fs:list` | Returns `DirectoryListing` (`THIS_PC_PATH` lists ready drives) |
| `openFile(filePath)` | `fs:openFile` | Opens file with OS default app via `platformShell.openPath` |
| `revealInExplorer(targetPath)` | `fs:reveal` | Opens drive root or reveals item via `platformShell.showItemInFolder` |
| `openInIde(ideId, targetPath)` | `ide:open` | Resolves configured/detected IDE and launches detached process |
| `detectIdes()` | `ide:detect` | Scans presets and custom IDEs |
| `pickExecutable()` | `ide:pickExecutable` | Opens native file picker for IDE executable |
| `getSettings()` | `settings:get` | Returns current in-memory `AppSettings` |
| `saveSettings(settings)` | `settings:save` | Sanitizes via `mergeWithDefaults` and atomically writes JSON |
| `resetSettings()` | `settings:reset` | Resets settings file to `createDefaultSettings()` |
| `minimizeWindow()` | `window:minimize` | Minimizes the active BrowserWindow |
| `resolvePathInput(rawInput)` | `fs:resolvePath` | Expands `%ENV_VAR%` and `~`, validates target directory/path |
| `getKnownFolders()` | `fs:knownFolders` | Returns `KnownFolderEntry[]` (`This PC`, user libraries, `Recycle Bin`) |
| `createFolder(parentPath, name)` | `fs:createFolder` | Creates folder, returns `TransferResult` with `UndoRecord` |
| `createFile(parentPath, name, initialContent?)` | `fs:createFile` | Creates file, returns `TransferResult` with `UndoRecord` |
| `renameItem(targetPath, newName)` | `fs:rename` | Renames file/folder, returns `TransferResult` with `UndoRecord` |
| `copyItems(sourcePaths, destDir, conflictPolicy?)` | `fs:copy` | Copies items applying conflict policy (`ask`/`replace`/`keepBoth`/`skip`) |
| `moveItems(sourcePaths, destDir, conflictPolicy?)` | `fs:move` | Moves items applying conflict policy and returning undo moves |
| `duplicateItems(sourcePaths)` | `fs:duplicate` | Duplicates selected items with collision-safe suffixes |
| `trashItems(targetPaths)` | `fs:trash` | Moves items to Recycle Bin / XDG Trash |
| `deleteItemsPermanent(targetPaths)` | `fs:deletePermanent` | Permanently deletes files/folders |
| `undoOperation(record)` | `fs:undo` | Reverts `create`, `rename`, `copy`, or `move` undo record |
| `compressToZip(sourcePaths, destZipPath?)` | `fs:compressZip` | Compresses items into a `.zip` archive via `node:zlib` |
| `extractZip(zipPath, destDir?)` | `fs:extractZip` | Extracts `.zip` archive into target folder via `node:zlib` |
| `readFilePreview(targetPath)` | `fs:preview` | Returns bounded text/image/archive/folder/drive `FilePreviewData` |
| `getItemProperties(targetPath)` | `fs:properties` | Returns `ItemProperties` including recursive folder totals |
| `computeChecksum(filePath)` | `fs:checksum` | Streams file and returns hex SHA-256 checksum |
| `setReadOnly(targetPath, readOnly)` | `fs:setReadOnly` | Updates read-only permission bit/attribute |
| `searchDirectory(options)` | `fs:search` | Recursively searches filenames matching `SearchQueryOptions` |
| `openTerminal(targetPath)` | `shell:openTerminal` | Launches OS terminal at `targetPath` |
| `openWithDialog(filePath)` | `shell:openWith` | Opens native "Open With" picker for `filePath` |
| `openRecycleBin()` | `shell:openRecycleBin` | Opens OS Recycle Bin / Trash location |
| `writeClipboardText(text)` | `clipboard:writeText` | Writes text via `platformShell.writeClipboardText` |
| `watchDirectory(targetPath)` | `fs:watch` | Replaces active `fs.watch` target with debounced notifications |
| `onDirectoryChanged(callback)` | `fs:changed` (event) | Subscribes to watcher events; returns unsubscribe function |

---

## Black / Purple Theme Tokens

Canonical design palette mirrored from `src/styles/global.css`:

| Token Role | CSS Value | Hex / RGBA |
| --- | --- | --- |
| Primary Void Background | `--bg-void` | `#000000` |
| Deep Surface Background | `--bg-deep` | `#050507` |
| Obsidian Glass Surface | `--glass-bg` | `rgba(9,9,13,0.84)` |
| Primary Purple Accent | `--accent-purple` | `#a855f7` |
| Highlight Violet Accent | `--accent-violet` | `#c084fc` |
| Deep Purple Glow / Tint | `--accent-purple-deep` | `#581c87` |
| Success / Emerald Status | `--accent-emerald` | `#34d399` |
| Warning / Amber Status | `--accent-amber` | `#fbbf24` |
| Danger / Rose Status | `--accent-rose` | `#fb7185` |
