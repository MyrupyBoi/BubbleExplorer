# BubbleExplorer

A full-featured Windows File Explorer replacement built with **Electron + React + TypeScript + Vite**, combining a signature black-and-purple **orbital bubble ring** with traditional **Details** and **Grid** views, multi-tab browsing, file management, previews, deep search, ZIP archives, and instant IDE launching.

When you launch BubbleExplorer yourself, you start at the root **"This PC"** hub with ready drives orbiting below the center bubble. Scroll with your mouse wheel or arrow keys to rotate the ring (focused item anchored at **6 o'clock** beneath a fade-to-black top veil), press **Enter** to dive into folders or open files, and press **Shift+Enter** to launch the folder directly in your preferred IDE.

## Features

- **Default File Manager (optional)**: **Settings → Windows** makes folders, drives and Win+E open in BubbleExplorer. It is off by default, changes only your own Windows account, and turning it off or uninstalling puts the previous settings back.
- **Works with Other Programs**: Drag files in and out, copy or cut here and paste there (and the other way round), paste a copied picture as a file, and open the full Windows menu with **Show More Options** (`Shift+F10`).
- **Multi-Tab Browsing & History**: Open, duplicate, switch, and close tabs (`Ctrl+T`, `Ctrl+W`, `Ctrl+Tab`, `Ctrl+Shift+Tab`), middle-click folders/breadcrumbs to open in new tabs, and step Back/Forward/Up (`Alt+←`, `Alt+→`, mouse side buttons, `Backspace`/`Esc`).
- **Editable Address Bar**: Click empty bar space or press `Ctrl+L` / `Alt+D` / `F4` to type a path, with `%ENV_VAR%` and `~`. A file opens in its usual program, `\\server` lists its shared folders, and `shell:` or `ms-settings:` addresses open in Windows.
- **Quick Access Sidebar (`Ctrl+B`)**: System locations (`This PC`, `Home`, `Desktop`, `Downloads`, `Documents`, `Pictures`, `Music`, `Videos`, `Recycle Bin`), pinned folders (deduplicated from Recent), and capped recent folders (max 8) with drag-and-drop move/copy targets.
- **Three View Modes & Universal Sorting**:
  - **Orbit (`Ctrl+1`)**: Signature radial bubble ring with **6 o'clock bottom focus**, glowing purple beam, bubbles that roll along the ring and fade fully out of view once scrolled above the parent, an endless ring that repeats items in small folders, deterministic obsidian/purple bubble tints, and responsive compact scaling for narrow windows.
  - **Details (`Ctrl+2`)**: Sortable multi-column table (`Name`, `Date Modified`, `Type`, `Size`) with natural alphanumeric sorting, checkboxes, inline flags, and drive capacity bars. Right-click the header for more columns, such as Date Created, Dimensions or Length.
  - **Grid (`Ctrl+3`)**: Responsive tiles with thumbnails of everything Windows can draw (pictures, videos, PDFs), selection checkboxes, and drive meters.
  - **Per folder**: **Settings → Navigation & Feel → Remember each folder's view** keeps a view and sort order for each folder.
- **Long Operations**: Copies, moves, deletes and archives show their progress, speed and time left. They can be paused, cancelled, retried file by file when a program has a file open, or continued with administrator rights.
- **Drives & Network**: New drives appear at once. Eject, rename or format them, browse computers and shared folders, sign in, and map network drives.
- **OneDrive**: See which files are only online, keep them on this device or free up space. Previews and thumbnails never download a file.
- **File & Folder CRUD**: New Folder (`Ctrl+Shift+N`), New File (`Ctrl+N`) with starter templates (`.txt`, `.md`, `.json`, `.ts`, `.ps1`, `.bat`), Rename (`F2`) with automatic stem selection (excluding extension) and live Windows filename validation (`<>:"/\|?*`, reserved DOS names).
- **Clipboard, Conflict Resolution & Undo**: Copy (`Ctrl+C`), Cut (`Ctrl+X` with dimmed `.is-cut` state and Status Bar clipboard pill), Paste (`Ctrl+V`), Duplicate (`Ctrl+D`), Copy Path (`Ctrl+Shift+C`), **Conflict Resolution modal** (`Replace Existing`, `Keep Both` with `" - Copy"` suffix, `Skip Conflicts`), and Undo stack (`Ctrl+Z`).
- **Recycle Bin & Permanent Delete**: Look into the Recycle Bin, restore, or empty it. Safe delete to Recycle Bin / OS Trash (`Delete`) and confirmed permanent deletion (`Shift+Delete`) showing file counts and total size.
- **Archives**: Create `.zip` archives (`Ctrl+Shift+Z`) of any size, browse inside them, open single files, and extract all or some. 7z, RAR and TAR files can be listed and extracted with the `tar` that comes with Windows. Entries that try to escape the target folder are refused.
- **Preview / Inspector Pane (`Alt+P`)**: Inspect bounded UTF-8 text files (up to 64 KB with copy-content action), images (with dimensions & MIME badge), `.zip` contents, folder item counts, binary notices, and drive capacity bars.
- **Recursive Deep Search (`Ctrl+Shift+F`)**: Search filenames and wildcards (`*.ts`, `report_??`) below a folder or on all drives, filter by type, date and size, and see results as they are found. Uses the Windows Search index where it covers the folder.
- **Properties & SHA-256 (`Alt+Enter`)**: Inspect recursive folder sizes and counts, timestamps, hidden/symlink flags, writable **Read-only** toggle, and on-demand streaming **SHA-256 checksum** with copy button.
- **Terminal, Open With & Instant IDE Launch**: Open Terminal Here (`` Ctrl+` ``), native Open With dialog, Reveal in File Explorer (`Ctrl+E`), and auto-detected Windows IDEs (VS Code, VS Code Insiders, Cursor, Windsurf, Antigravity IDE, Zed, WebStorm, IntelliJ IDEA, PyCharm, Visual Studio, Sublime Text, Windows Terminal) plus custom executables with `{path}` argument templates.
- **Multi-Selection & Context Menu**: `Ctrl+Click`, `Shift+Click`, `Ctrl+A`, and `Space` selection plus a viewport-clamped black/purple right-click context menu with keyboard arrow navigation and disabled-reason hints.
- **Unified Obsidian-Purple Hover Tooltips**: Delegated tooltips (`TooltipProvider`) across controls, inputs, tabs, views, and settings reflecting live customized keybinds — zero leaked native browser `title` boxes.
- **Live Directory Watcher & Customizable Keybinds**: Automatic `fs.watch` refresh (plus `F5` / `Ctrl+R`), 45 conflict-free customizable keybind actions (keyboard, wheel, and mouse side buttons), and live recording with conflict detection.

## Default Controls

| Category | Action | Default Binding |
| --- | --- | --- |
| Navigation | Scroll next / previous item | `Scroll ↓` / `↓` and `Scroll ↑` / `↑` |
| Navigation | Go up / parent bubble | `Backspace` / `Esc` |
| Navigation | Return to "This PC" | `Home` |
| Navigation | History back / forward | `Alt + ←` / `Mouse Back`, `Alt + →` / `Mouse Forward` |
| Navigation | Focus address bar | `Ctrl + L` / `Alt + D` / `F4` |
| Navigation | Refresh folder | `F5` / `Ctrl + R` |
| Navigation | New window | `Ctrl + Alt + N` |
| Navigation | New / Close tab | `Ctrl + T` / `Ctrl + W` |
| Navigation | Next / Previous tab | `Ctrl + Tab` / `Ctrl + Shift + Tab` |
| Opening | Open folder / drive / file | `Enter` |
| Opening | Open target folder in selected IDE | `Shift + Enter` |
| Opening | Open current folder in IDE | `Ctrl + Shift + Enter` |
| Opening | Reveal in File Explorer | `Ctrl + E` |
| Opening | Open Terminal Here | `` Ctrl + ` `` |
| File Operations | New folder / New file | `Ctrl + Shift + N` / `Ctrl + N` |
| File Operations | Rename item | `F2` |
| File Operations | Copy / Cut / Paste | `Ctrl + C` / `Ctrl + X` / `Ctrl + V` |
| File Operations | Duplicate / Copy path | `Ctrl + D` / `Ctrl + Shift + C` |
| File Operations | Move to Recycle Bin / Delete permanently | `Del` / `Shift + Del` |
| File Operations | Undo last operation | `Ctrl + Z` |
| File Operations | Select all / Toggle focused selection | `Ctrl + A` / `Space` |
| File Operations | Compress to ZIP | `Ctrl + Shift + Z` |
| File Operations | Windows menu (Show More Options) | `Shift + F10` |
| File Operations | Properties & SHA-256 | `Alt + Enter` |
| View & App | Toggle folders only / hidden items | `Ctrl + F` / `Ctrl + H` |
| View & App | Quick filter / Deep search | `/` / `Ctrl + Shift + F` |
| View & App | Toggle Preview Pane / Quick Access | `Alt + P` / `Ctrl + B` |
| View & App | Orbit / Details / Grid view | `Ctrl + 1` / `Ctrl + 2` / `Ctrl + 3` |
| View & App | Open Settings | `Ctrl + ,` |

All 45 bindings can be customized in **Settings → Keybinds**.

## Install on Windows

Run `BubbleExplorer-Setup-<version>.exe`, built by `npm run dist` or downloaded from a CI run. It installs for your account only and needs no administrator rights. The installer is not signed, so SmartScreen may show "Windows protected your PC": choose **More info → Run anyway**.

If folders ever stop opening, double-click `Restore File Explorer.reg` in `%LOCALAPPDATA%\Programs\bubble-explorer\resources`. It gives them back to File Explorer without needing the app.

## Getting Started

```powershell
# Install dependencies (note: npm 12+ requires approving electron & esbuild scripts)
npm install

# Run in development mode (Vite HMR + dev API bridge + Electron)
npm run dev

# Build and launch production app
npm start

# Typecheck and run unit tests (Vitest)
npm run typecheck
npm test

# Build renderer (dist/) and Electron main/preload (dist-electron/)
npm run build

# Build the Windows helper (needs Rust: https://rustup.rs). The app runs without it, with fewer features
npm run build:helper

# Build the installer into release/
npm run dist

# Test the real Electron app
npm run test:electron

# Run self-cleaning Playwright user-journey E2E verification (requires Python Playwright + Chrome)
python3 scripts/verify-ux.py
```

## Documentation for Agents & Contributors

- [AGENTS.md](./AGENTS.md) — Agent handbook (also loaded by Claude Code via CLAUDE.md): architecture map, 65-method IPC contract, `AppSettings` schema, `TooltipProvider` pattern, Vite dev bridge, `platformShell.ts` cross-platform rule, and extension playbooks.
- [TAKEOVER.md](./TAKEOVER.md) — Status of each item needed to replace File Explorer, and the checks to do by hand on Windows.
- [ROADMAP.md](./ROADMAP.md) — 7-pillar File Explorer replacement roadmap, theme tokens, and verification status.
