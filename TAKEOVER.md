# Replacing File Explorer: work remaining

Handoff for the agent making BubbleExplorer a Windows user's default file manager. Read `AGENTS.md` first; its rules and playbooks apply here.

**Goal:** opening a folder or drive from the desktop, the Start menu, Win+E or another app opens it in BubbleExplorer, everyday file work never needs File Explorer, and turning the feature off (or uninstalling) restores Windows exactly.

## Starting point

Audited at commit `bfc7909`. Typecheck passes and all 83 unit tests pass on Linux. Nothing here has been run on Windows.

Each item is marked with how it is known:

- **[reproduced]**: run against the compiled code, and it failed as described
- **[code]**: read directly from the source
- **[verify]**: expected Windows behavior that must be confirmed on a real machine

`ROADMAP.md` marks the original 7 pillars as done. Those features exist, but the gaps below are not covered there.

## Progress

Each item below has a **Status** line: *done*, *done but untested on Windows*, or *blocked* with the reason. "Tested on Windows" means it ran on a `windows-latest` GitHub Actions runner (Windows Server), which is a disposable VM but not a Windows 10 or 11 desktop.

## Order of work

| Phase | What | Why this order |
| --- | --- | --- |
| 0 | Fix data-loss bugs | Must land before anyone relies on this app for their files |
| 1 | Packaging, launch paths, default-app toggle | The takeover itself |
| 2 | Work with other Windows apps | Without it, users go back to File Explorer daily |
| 3 | Finish everyday parity | Removes the remaining reasons to go back |

Do not ship the default-app toggle (1.4) before Phase 0 is finished.

---

## Phase 0: data-loss bugs

All are in `electron/fsOperations.ts`. Add a regression test for each in `tests/fsOperations.test.ts`.

### 0.1 Replacing a folder deletes its existing contents [reproduced]
- **Status:** done. Folders merge, conflicts are per file, and files are staged then swapped in. Two related losses were also fixed: same-named sources overwriting each other, and a replace removing the folder that holds its own source.
- **Now:** `replace` runs `fs.rm(finalDest, { recursive: true })` and then copies (line 417) or moves (line 533). Copying `Photos` over a `Photos` that contains `keep.txt` permanently deletes `keep.txt`. File Explorer merges the folders.
- **Also:** the old item is deleted before the new one is written, so a failed copy (full disk, locked file) loses both.
- **Change:** merge folders recursively and ask about conflicts per file. For files, write to a temporary name in the destination, then swap it in.
- **Done when:** unrelated files in the destination survive, and a copy that fails midway leaves the original intact.

### 0.2 Undoing a create or copy permanently deletes the result [reproduced]
- **Status:** done.
- **Now:** line 639 onward uses `fs.rm`. Create a file, write in it, press Ctrl+Z, and the work is gone.
- **Change:** send the items to the Recycle Bin.

### 0.3 Undoing a move overwrites newer files [reproduced]
- **Status:** done. The undo is refused and stays available for when the path is free.
- **Now:** line 684 moves the item back without checking whether something else now exists at the original path.
- **Change:** refuse, or return a conflict, when the original path is occupied.

### 0.4 Undo does not bring back replaced items [reproduced]
- **Status:** done. Replaced files are stashed on the same volume, restored on undo, and sent to the Recycle Bin at the next launch.
- **Now:** undoing a copy that used Replace removes the copy, and the original is already gone.
- **Change:** move replaced items to the Recycle Bin or a backup location recorded in the `UndoRecord`, and restore them on undo.

### 0.5 Undo for Recycle Bin deletes [code]
- **Status:** interim message done: Ctrl+Z after a delete says it can't be undone. Restore works where the Recycle Bin location is known, and on Windows it needs the native helper.
- **Now:** `trashItems` returns no `UndoRecord`, so Ctrl+Z after Delete undoes some *earlier* operation.
- **Change:** support restore. Electron has no restore API, so this needs a shell helper (see "Native helper"). Until then, make Ctrl+Z after a delete say it can't be undone.

---

## Phase 1: the takeover

### 1.1 Windows installer
- **Now:** there is no packaging configuration, app icon or `.exe`. The app only runs through `npm start`. [code]
- **Change:** add a packager such as `electron-builder` with an NSIS per-user installer (no admin needed), a stable install path, an app icon, and `app.setAppUserModelId`.
- **Settings folder:** `package.json` has no `productName`, so Electron should be using `%APPDATA%\bubble-explorer`, not the `%APPDATA%\BubbleExplorer` that `AGENTS.md` documents. Adding `productName` can change the folder and lose settings. Pin the path or migrate the old file. [verify]
- **Electron version:** the lockfile has 36.9.5, and npm's current release is 45.8.3. Upgrade to a supported major version before distributing.
- **Code signing:** unsigned installers trigger SmartScreen warnings. Ask the owner whether to buy a certificate.
- **Done when:** a clean Windows machine without Node can install, run, upgrade and uninstall it.

### 1.2 Open a folder passed at launch
- **Now:** nothing reads `process.argv`. `useDirectory` and `useExplorerTabs` both start at `THIS_PC_PATH`. [code]
- **Change:** parse the path in `electron/main.ts`, validate it, and pass it to the renderer. If the path is a file, open its parent folder with the file focused.
- **Invariant:** `AGENTS.md` rule 1 says every launch starts at "This PC". Keep that for launches without a path, and update the rule to allow an explicit path. Do not persist the last folder.
- **Drive roots:** a registry command of `"%1"` with `C:\` becomes `"C:\"`, where `\"` is parsed as an escaped quote. The app may receive `C:"`. Handle and test this. [verify]
- **Also test:** spaces, `&`, `%`, Unicode, UNC paths, paths over 260 characters, missing folders, and disconnected drives.
- **Put the parser in a pure module** with unit tests, separate from `main.ts`.

### 1.3 Single instance and windows
- **Now:** each launch starts a separate process. Several processes would also overwrite each other's `settings.json`. [code]
- **Change:** use `app.requestSingleInstanceLock(additionalData)` and handle `second-instance`: open the folder in a new tab, then restore and focus the window. Send the path through `additionalData`, because Chromium can add to or reorder the forwarded `argv`.
- **Race:** queue paths that arrive before the renderer is ready. Opening several folders at once must produce a tab for each.
- **Multiple windows:** `main.ts` has one `mainWindow` and one `directoryWatcher`. Add a New Window action and make both per-window. `window:minimize`, dialogs and `fs:changed` must target the calling window.
- **Startup speed:** measure a cold launch. If it is noticeably slower than File Explorer, consider an optional tray/background mode. First paint currently waits for `settings:get` and `ide:detect`, and "This PC" starts `powershell.exe` with a 3-second timeout.

### 1.4 "Use as default file manager" toggle
Windows has no Default Apps entry for folders, so this uses per-user registry keys. Write only under `HKCU\Software\Classes`, never `HKLM`.

| Target | Key under `HKCU\Software\Classes` |
| --- | --- |
| Folders | `Directory\shell`, plus a command key |
| Drives | `Drive\shell`, plus a command key |
| Win+E | `CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command`, with the default value set to the exe and an empty `DelegateExecute` |

- **Pick the verb by testing [verify]:** either add a `BubbleExplorer` verb and make it the default, or override `open`. Programs that explicitly request `open` may ignore a custom default verb. Test double-click, Win+R, `start C:\folder`, and `shell.openPath` from another Electron app.
- **Win+E [verify]:** the key above comes from user reports about other file managers, not Microsoft documentation, and sources disagree on whether it is reliable. Test on current Windows 10 and 11. If it fails, offer a fallback and say so in the UI.
- **Do not override `Folder`.** It also covers virtual locations such as Control Panel.
- **Back up and restore:** save the previous values before writing. On disable, restore them, and only remove keys that still point to BubbleExplorer.
- **Uninstall must restore Windows first.** Leaving these keys behind can stop folders from opening at all. Put the cleanup in the uninstaller, and also ship a standalone `.reg` or script that works when the app won't start.
- **Upgrades:** keep the registered path valid. Detect and offer to repair a stale path.
- **UI state:** read the registry to show whether it is on, rather than trusting a saved setting.
- **Implementation:** put the logic in a new `electron/` service, with the key list and command strings built by pure functions that can be unit tested. Follow AGENTS.md playbook B for the new IPC methods. Return "unsupported" on other platforms and in dev builds.
- **Done when:** enable, disable, reboot, upgrade and uninstall all work on a clean Windows 10 and 11 VM, and a before/after registry export shows nothing left behind.

### 1.5 Keep "Reveal in File Explorer" from looping back
- **Now:** for a drive root, `revealInExplorer` (`electron/fsService.ts:428`) calls `openPath`, which opens the default handler. After takeover that is BubbleExplorer. [code]
- **Change:** start `explorer.exe` directly. Check every other `openPath` call that can receive a folder, including `.lnk` files that point to folders, which should navigate inside the app (`shell.readShortcutLink`).

---

## Phase 2: work with other Windows apps

### 2.1 Dropping files in from other apps is broken
- **Now:** `src/App.tsx:1235` reads `File.path`, which [Electron 32 removed](https://electronjs.org/blog/electron-32-0). On Electron 36 the drop fails with "OS file drops require running BubbleExplorer in Electron", even in Electron. [code]
- **Change:** expose [`webUtils.getPathForFile`](https://electronjs.org/docs/latest/api/web-utils) through `electron/preload.ts`. Respect Ctrl/Shift for copy or move; external drops always copy today.

### 2.2 Dragging files out to other apps
- **Now:** drags carry only an internal format and plain text, so dropping into an email, browser or the desktop does not transfer a file. [code]
- **Change:** use `webContents.startDrag({ files, icon })`. It replaces the HTML drag, so make sure internal drags still work.

### 2.3 Share the Windows clipboard
- **Now:** copy and cut live in React state (`src/App.tsx:175`). Files copied here can't be pasted elsewhere, and files copied elsewhere can't be pasted here. [code]
- **Change:** read and write `CF_HDROP` with `Preferred DropEffect` so cut and copy work both ways. Electron's clipboard API does not fully cover this, so expect to need the native helper.
- **Also:** let Ctrl+V save a clipboard image as a file.

### 2.4 Drag between drives should copy
- **Now:** internal drags always move unless Ctrl is held, in all three views. File Explorer copies when the drives differ. [code]
- **Change:** default to copy across volumes and move within one, with Shift forcing a move. Share one helper across the views, sidebar, breadcrumbs and tabs.

### 2.5 Windows context menu
- **Now:** the menu has only built-in entries, so 7-Zip, Defender scan, Send to, OneDrive, Share and similar are missing. [code]
- **Change:** add "Show more options", which opens the real shell menu (`IContextMenu`) through the native helper. Add Print, Run as administrator, and Create shortcut as first-class entries.

---

## Phase 3: everyday parity

### File operations
- **3.1 Progress and cancel:** copies, moves, deletes and ZIP jobs are single calls with no progress, cancel or pause. Add a job queue that reports bytes, speed and time left. Warn before quitting during a job. [code]
- **3.2 Partial failures:** a batch stops at the first error, and its `UndoRecord` is returned but the UI ignores it on failure (`executeTransfer`). Offer Retry, Skip and Skip all, and keep the undo entry. [code]
- **3.3 Administrator access:** protected folders only show "Access denied". Offer to retry with a UAC prompt for that one operation. Never run the whole app elevated. [code]
- **3.4 Files in use:** name the program holding the file (Restart Manager API).
- **3.5 Deletes on network or removable drives:** confirm what `shell.trashItem` does where there is no Recycle Bin, and ask before deleting permanently. [verify]

### Browsing
- **3.6 Hidden files:** only names starting with `.` or `$` count as hidden (`fsService.ts:338`, `:777`, `searchService.ts:15`). Read the Windows Hidden and System attributes, so `desktop.ini` and `AppData` behave correctly. [code]
- **3.7 Large folders:** sizes and dates load for only the first 250 files and 250 folders (`STAT_PASS_LIMIT`), so sorting by size or date is wrong beyond that. Details and Grid also render every row. Load metadata progressively and virtualize the lists. Test with 10,000 or more items. [code]
- **3.8 Drives:** "This PC" is not watched, so plugging in a USB drive needs a manual refresh. Add live updates, Eject, Format (open the Windows dialog), and rename drive. Check that the folder watcher doesn't block ejecting. [code] [verify]
- **3.9 Network:** `\\server\share` may work from the address bar, but there is no network browsing, sign-in prompt, or Map network drive. [verify]
- **3.10 Address bar:** it rejects file paths, and has no handling for `shell:` locations or `ms-settings:` links. Open files with their default app, and pass unsupported locations to `explorer.exe`. [code]
- **3.11 Real icons and thumbnails:** icons are generic categories. Use `app.getFileIcon` and `nativeImage.createThumbnailFromPath` to cover app icons, video and PDF. Grid currently loads each full image, up to 10 MB, as its thumbnail. [code]
- **3.12 OneDrive:** show cloud, synced and pinned status, add "Always keep on this device" and "Free up space", and make sure previews and thumbnails don't download online-only files. [verify]
- **3.13 Recycle Bin:** it opens in File Explorer. Add an in-app view with Restore and Empty. [code]

### Search, archives and properties
- **3.14 Search:** it matches names only, can't run from "This PC", stops at 400 results or 50,000 entries, and keeps running after it is closed. Add cancel, streaming results, and filters for date, size and type. Use the Windows Search index where available. [code]
- **3.15 Archives:** ZIPs are read fully into memory, ZIP64 is rejected, and there is no 7z, RAR or TAR. Stream ZIPs, support ZIP64, and allow browsing inside an archive. [code]
- **3.16 Properties:** add a button that opens the Windows dialog for Security, Sharing, Previous Versions and Details.

### Preferences
- **3.17 Per-folder view:** the view mode is per tab and the sort order is global. Remember both per folder, optionally. [code]
- **3.18 Extra columns:** let users choose Details columns such as Date created, Dimensions and Length.
- **3.19 Restore tabs (optional):** this conflicts with the "always start at This PC" rule. Ask the owner first, and leave it off by default.

---

## Native helper

Electron can't do all of this alone. Items 0.5, 2.3, 2.5, 3.3, 3.4, 3.8, 3.12, 3.13 and 3.16 need Windows shell APIs. Choose **one** approach before starting Phase 2:

- **Small bundled helper `.exe` (suggested):** a crash in a third-party shell extension can't take the app down, and Electron upgrades don't require a rebuild.
- **Node native addon:** faster calls, but it runs inside the app and must be rebuilt for each Electron version.

Either way, call it only from `electron/`, validate every path in the main process, and never build command strings from file names.

## What can't be replaced

Say this in the Settings UI so users aren't surprised.

- The desktop, taskbar and Start menu belong to `explorer.exe`. **Never kill it, or change the Winlogon `Shell` value.**
- Open and Save dialogs inside other apps remain Windows dialogs.
- "Show in folder" in many apps uses `SHOpenFolderAndSelectItems`, which may still open File Explorer. [verify]
- Control Panel and other virtual folders stay in File Explorer.

## Testing and docs

- Add CI on `windows-latest` for typecheck, unit tests, build and packaging. There is no CI today.
- `scripts/verify-ux.py` uses the browser bridge, so it can't cover launch paths, real drops, the clipboard or the registry. Add Playwright Electron tests for those.
- Test the registry work in a disposable VM or Windows Sandbox, never first on the owner's PC.
- With each change, update `AGENTS.md` (module map, IPC count, keybind count, invariants), `README.md` and `ROADMAP.md`.

## Questions for the owner

1. Should a folder opened from Windows appear in a new tab (suggested) or a new window?
2. Is a code-signing certificate worth paying for, or is a SmartScreen warning acceptable?
3. Is Windows 10 support needed, or only Windows 11?
4. Is a background/tray mode acceptable if it makes folders open faster?

## Finished when

On a clean Windows VM, install BubbleExplorer and turn on the toggle. Then:

- [ ] Double-clicking a desktop folder, opening a drive, and Win+E all open BubbleExplorer at the right place
- [ ] Opening a second folder adds a tab to the running window
- [ ] Files can be copied, pasted and dragged to and from other apps
- [ ] A 10 GB copy shows progress and can be cancelled without damaging anything
- [ ] Replace and Undo never lose a file (Phase 0 tests pass)
- [ ] A full day's use needs File Explorer only for the locations listed under "What can't be replaced"
- [ ] Turning the toggle off, or uninstalling while it is on, makes folders open in File Explorer again
