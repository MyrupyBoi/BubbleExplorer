# ORCHESTRATOR.md — BubbleExplorer Engineering Handbook

This document is the authoritative architectural guide for AI orchestrators, coding agents, and future maintainers editing **BubbleExplorer**. Read this file before modifying features, keybinds, IPC contracts, or orbital visuals.

---

## 1. Product Overview & Core UX Invariants

**BubbleExplorer** is a standalone Windows desktop file explorer built with **Electron + React + TypeScript + Vite**.

Do **not** break these core invariants unless the user explicitly asks to change them:

1. **Always starts at `"This PC"`**: Every launch initializes `currentPath` to `THIS_PC_PATH` (`'__THIS_PC__'`), displaying all ready system drives orbiting the center `"This PC"` bubble. Do not persist the last-visited directory across restarts.
2. **Orbital / Radial Bubble Ring**: The active folder sits at the center; its children orbit around it. The **focused child bubble is always anchored at 12 o'clock** (`angleRad = -Math.PI / 2`), enlarged, and connected to the center bubble with a glowing beam.
3. **Scroll & Keyboard-First Navigation**:
   - Mouse scroll wheel (`WheelDown` / `WheelUp`) and arrow keys rotate the ring smoothly.
   - `Enter` dives into the focused drive/folder bubble (or opens the focused file with its default Windows app when files are shown).
   - `Shift+Enter` opens the target folder in the user's selected IDE (`focused` folder/drive with fallback to current folder, or always `current` center folder — configurable in Settings).
4. **Customizable Keybinds**: Every navigation, opening, and view action (including mouse wheel and mouse side buttons) must flow through `shared/keybinds.ts` and `src/hooks/useKeybinds.ts`. Never hardcode hotkeys inside components without checking `settings.keybinds`.
5. **Zero-Friction IDE Selection**: Built-in Windows IDE presets plus auto-detection (`LOCALAPPDATA`, `ProgramFiles`, `where.exe`) and custom `.exe`/command entries with native file picker support.

---

## 2. Tech Stack & Scripts

| Layer | Technology |
| --- | --- |
| Desktop shell | Electron 36 (`CommonJS` compiled to `dist-electron/`) |
| Renderer UI | React 19 + TypeScript 5.8 + Vite 6 + Lucide React |
| Testing | Vitest 3 (`tests/**/*.test.ts`, Node environment) |
| Persistence | JSON file at `%APPDATA%\BubbleExplorer\settings.json` |

### npm Scripts
- `npm run dev` — Starts Vite dev server on `:5173`, compiles Electron, and launches Electron with `VITE_DEV_SERVER_URL`.
- `npm run build` — Runs `build:renderer` (`dist/`) and `build:electron` (`dist-electron/`).
- `npm run build:renderer` — Vite production bundle (`base: './'`).
- `npm run build:electron` — `tsc -p tsconfig.electron.json`.
- `npm start` — Runs `npm run build && electron .`.
- `npm run typecheck` — Typechecks both `tsconfig.json` and `tsconfig.electron.json`.
- `npm test` — Runs `vitest run`.

> **Windows PowerShell note**: The workspace shell is Windows PowerShell 5.1. Do not use `&&` directly in PowerShell commands; use `;` and check `$LASTEXITCODE`. (Inside `package.json` npm scripts run via `cmd.exe`, where `&&` works.)

> **npm 12 install scripts**: `electron` and `esbuild` require postinstall scripts. If cloning fresh on npm 12+, run `npm install-scripts approve electron esbuild` and execute their `install.js` scripts so the Electron binary is downloaded.

---

## 3. Repository & Module Map

```
BubbleExplorer/
├── package.json                  # No "type": "module" so Electron CJS stays clean
├── tsconfig.json                 # Renderer + shared + tests (strict, bundler resolution)
├── tsconfig.electron.json        # Electron + shared -> dist-electron/ (CommonJS)
├── vite.config.ts                # Vite config (base: './', port 5173)
├── vitest.config.ts              # Vitest unit test config
├── index.html                    # CSP + #root mount
├── shared/
│   ├── types.ts                  # THIS_PC_PATH, FsItem, AppSettings, KeybindAction, BubbleApi
│   └── keybinds.ts               # DEFAULT_KEYBINDS, KEYBIND_ACTION_META, normalize/format/conflicts
├── electron/
│   ├── main.ts                   # BrowserWindow, titleBarOverlay, IPC handlers, first-run IDE detect
│   ├── preload.ts                # contextBridge exposing window.bubbleApi (typed BubbleApi)
│   ├── fsService.ts              # listDrives(), listDirectory(), openFileDefault(), revealInExplorer()
│   ├── ideService.ts             # Built-in presets, detectInstalledIdes(), buildLaunchArgs(), launchIde()
│   └── settingsStore.ts          # DEFAULT_SETTINGS, mergeWithDefaults(), atomic load/save
├── src/
│   ├── main.tsx                  # React root entry
│   ├── App.tsx                   # Top-level state orchestrator wiring hooks, UI, IPC, and toasts
│   ├── vite-env.d.ts             # Declares window.bubbleApi
│   ├── utils/
│   │   └── orbitLayout.ts        # Pure radial geometry & circular windowing math
│   ├── hooks/
│   │   ├── useDirectory.ts       # Boots at THIS_PC_PATH, parent focus memory, filter, transitions
│   │   └── useKeybinds.ts        # Global keyboard + wheel accumulator + mouse button dispatcher
│   ├── components/
│   │   ├── TitleBar.tsx          # Custom draggable header, breadcrumbs, filter pill, toggles
│   │   ├── BubbleOrbit.tsx       # Responsive orbital stage, SVG ring, center & orbiting bubbles
│   │   ├── ActionHud.tsx         # Live keybind hint bar showing exact IDE target folder
│   │   ├── KeybindRecorder.tsx   # Live capture pill for keys, wheel scroll, and mouse buttons
│   │   ├── SettingsModal.tsx     # Tabbed settings (IDE & Behavior, Keybinds, Navigation & Feel)
│   │   └── Toast.tsx             # Floating status banner
│   └── styles/
│       └── global.css            # Obsidian glassmorphic design system & spring animations
└── tests/
    ├── keybinds.test.ts          # Normalization, display formatting, conflict detection
    ├── orbitLayout.test.ts       # Modulo wrapping, 12 o'clock focus, virtualized ring
    ├── ideService.test.ts        # Arg template substitution & cmd.exe quoting
    └── settingsStore.test.ts     # Schema merging, clamping, custom IDE sanitization
```

---

## 4. IPC Contract (`electron/preload.ts` ↔ `electron/main.ts`)

All renderer-to-main calls go exclusively through `window.bubbleApi` (defined in `shared/types.ts` as `BubbleApi`). Security invariants:
- `contextIsolation: true`
- `nodeIntegration: false`
- Never expose raw `ipcRenderer` or Node modules to the renderer.

| `window.bubbleApi` method | IPC channel | Description |
| --- | --- | --- |
| `listDirectory(path, options)` | `fs:list` | Returns `DirectoryListing` (`THIS_PC_PATH` yields ready drives) |
| `openFile(filePath)` | `fs:openFile` | Opens file with Windows default app via `shell.openPath` |
| `revealInExplorer(targetPath)` | `fs:reveal` | Opens drive root or highlights item via `shell.showItemInFolder` |
| `openInIde(ideId, targetPath)` | `ide:open` | Resolves configured/detected IDE and spawns detached process |
| `detectIdes()` | `ide:detect` | Scans Windows paths + `where.exe` for presets & custom IDEs |
| `pickExecutable()` | `ide:pickExecutable` | Opens native Windows file picker for `.exe`/`.cmd`/`.bat` |
| `getSettings()` | `settings:get` | Returns in-memory `AppSettings` |
| `saveSettings(settings)` | `settings:save` | Sanitizes via `mergeWithDefaults` & atomically persists JSON |
| `resetSettings()` | `settings:reset` | Overwrites settings file with `createDefaultSettings()` |
| `minimizeWindow()` | `window:minimize` | Minimizes window (used when `minimizeOnIdeOpen` is enabled) |

---

## 5. Settings & Keybinds Architecture

- **Persistence path**: `path.join(app.getPath('userData'), 'settings.json')` (typically `%APPDATA%\BubbleExplorer\settings.json`).
- **Atomic writes**: `saveSettings()` writes to `settings.json.tmp` and renames into place.
- **Schema safety**: `mergeWithDefaults()` safely recovers from missing keys, removed actions, invalid enums, or corrupted JSON. `maxVisibleBubbles` is clamped to `[6, 14]`.
- **Canonical keybind format**:
  - Keyboard combos use modifier order: `Ctrl+Alt+Shift+Meta+<Key>` (single letters uppercased, space as `Space`).
  - Mouse/wheel tokens: `WheelDown`, `WheelUp`, `MouseBack`, `MouseForward`, `MiddleClick`.
- **Conflict detection**: `findKeybindConflicts()` flags duplicate bindings across overlapping actions. Actions in disjoint conflict groups (`'folder'` vs `'file'`) are **not** flagged, allowing both `openFolder` and `openFile` to share `Enter`.
- **Wheel smoothing**: `useKeybinds.ts` accumulates `deltaY` across ticks using thresholds (`snappy: 40`, `balanced: 85`, `smooth: 130`), applies `invertScroll`, enforces a `45ms` cooldown, and resets idle accumulators after `180ms`.

---

## 6. Orbital Geometry & Visual Tuning

`src/utils/orbitLayout.ts` holds all radial math as pure functions (no DOM dependencies):
- `computeOrbitSlots(totalItems, selectedIndex, maxVisible, radiusX, radiusY)`:
  - `offset === 0` (the focused item) is always placed at `-Math.PI / 2` (12 o'clock) with `scale: 1.16` and `zIndex: 50`.
  - If `totalItems <= maxVisible`, items are evenly distributed around `2π`.
  - If `totalItems > maxVisible`, a circular window of `maxVisible` items surrounds `selectedIndex`, gently tapering scale and opacity at the edges near 6 o'clock.
- `BubbleOrbit.tsx` measures the stage via `ResizeObserver` and derives responsive `radiusX` / `radiusY`.
- Bubbles are React-keyed by `item.path` so scrolling smoothly interpolates CSS `transform` and `opacity` using `--orbit-spring` (`cubic-bezier(0.22, 1, 0.36, 1)`).
- Transition speed classes (`speed-normal`, `speed-fast`, `speed-reduced`) live in `src/styles/global.css`.

---

## 7. Extension Playbooks

### A. Add a New Customizable Keybind Action
1. Add the union member to `KeybindAction` in `shared/types.ts`.
2. Add its default binding array to `DEFAULT_KEYBINDS` and metadata entry (label, description, category, conflictGroup) to `KEYBIND_ACTION_META` in `shared/keybinds.ts`.
3. Add the action to `orderedActions` inside `src/hooks/useKeybinds.ts` in appropriate priority order.
4. Handle the new `case` inside `handleAction` in `src/App.tsx`.
5. (Optional) Show a chip for it in `src/components/ActionHud.tsx`.
6. Update or add unit tests in `tests/keybinds.test.ts` and `tests/settingsStore.test.ts`.
   - `SettingsModal.tsx` renders all entries from `KEYBIND_ACTION_META` automatically — no modal edit needed.

### B. Add a New Built-in IDE Preset
1. Add an entry to `IDE_PRESET_DEFINITIONS` in `electron/ideService.ts` with `id`, `name`, `executable`, `argsTemplate` (using `{path}`), `commandNames`, and `candidatePaths()`.
2. Prefer real `.exe` install paths in `candidatePaths()` so `launchIde()` can use `shell: false` direct spawning.
3. Run `npm run typecheck && npm test && npm run build`.

### C. Add a New Persistent Setting
1. Add the field and type to `AppSettings` in `shared/types.ts`.
2. Set its default in `createDefaultSettings()` and validate/clamp it in `mergeWithDefaults()` in `electron/settingsStore.ts`.
3. Update `FALLBACK_SETTINGS` in `src/App.tsx`.
4. Add UI controls in `src/components/SettingsModal.tsx` and wire the behavior into `App.tsx`, hooks, or Electron main.
5. Add validation assertions in `tests/settingsStore.test.ts`.

### D. Modify Orbital Visuals or Transitions
1. Pure positioning/windowing changes → `src/utils/orbitLayout.ts` (update `tests/orbitLayout.test.ts`).
2. Center/orbit node markup or icons → `src/components/BubbleOrbit.tsx`.
3. Colors, glassmorphism, glow, or spring curves → `src/styles/global.css`.

---

## 8. Windows-Specific Gotchas

1. **Drive enumeration without `wmic`**: `wmic` is removed/deprecated on newer Windows builds. `electron/fsService.ts` uses `powershell.exe -NoProfile -NonInteractive` with `[System.IO.DriveInfo]::GetDrives()` and handles both single-object and array JSON output, plus a parallel `A:\`–`Z:\` `fs.access` fallback.
2. **Node 24 `spawn()` with `.cmd`/`.bat` shims**: Calling `spawn('foo.cmd', args, { shell: false })` throws `EINVAL` on Node 24+ on Windows. `electron/ideService.ts` uses `shell: false` only for direct `.exe` paths containing a path separator, and `shell: true` with `quoteShellArg()` for `.cmd`/`.bat` or bare command names.
3. **Permission-restricted folders (`EACCES` / `EPERM`)**: System directories like `System Volume Information` or `Recovery` must never crash navigation. `listDirectory()` returns an empty `items` array plus a friendly `error` string rendered inside `BubbleOrbit.tsx`.
4. **`dist-electron` path invariant**: Because `tsconfig.electron.json` has `"rootDir": "."` and includes both `electron/**/*` and `shared/**/*`, compiled files land at `dist-electron/electron/main.js` and `dist-electron/electron/preload.js`. Production HTML resolves via `path.join(__dirname, '../../dist/index.html')` inside `electron/main.ts`.
5. **Custom titlebar drag region**: `electron/main.ts` uses `titleBarStyle: 'hidden'` + `titleBarOverlay` on Windows. Interactive elements inside `.titlebar` must carry `.no-drag` (`-webkit-app-region: no-drag`), and right padding (`148px`) reserves space for native min/max/close buttons.
6. **File stat cap for instant scrolling**: `populateFileStats()` skips bulk `fs.stat()` when a directory contains more than `200` files so navigating huge folders (e.g., `Windows\System32` or `node_modules`) stays instantaneous.
