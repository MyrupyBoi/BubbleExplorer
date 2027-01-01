# BubbleExplorer

An orbital, radial bubble file explorer for Windows built with **Electron + React + TypeScript + Vite**.

Every time you open BubbleExplorer, you start at the root **"This PC"** bubble with your drives orbiting around it. Scroll with your mouse wheel to rotate the ring, press **Enter** to dive into folders (or open files), and press **Shift+Enter** to launch the folder directly in your preferred IDE.

## Features

- **Orbital Bubble Ring**: Current folder sits in the center; drives, folders, and files orbit around it with the active item anchored at 12 o'clock.
- **Always Starts at "This PC"**: Instant access to all ready drives with free/total storage bars.
- **Scroll & Keyboard Navigation**: Smooth mouse-wheel accumulation (configurable sensitivity & invert option), arrow keys, breadcrumb trail, live quick filter (`/`), and parent-focus memory when backing out.
- **Instant IDE Launch (`Shift+Enter`)**: Auto-detects installed Windows IDEs (VS Code, VS Code Insiders, Cursor, Windsurf, Antigravity, Zed, WebStorm, IntelliJ IDEA, PyCharm, Visual Studio, Sublime Text, Windows Terminal) and supports adding custom executables with custom argument templates.
- **Fully Customizable Keybinds**: Rebind navigation, scrolling, file opening, IDE launching, and view toggles to keyboard combos, mouse wheel, or mouse side buttons — with live recording and conflict detection.
- **Folders-Only & Hidden Item Toggles**: Quickly strip away files to focus purely on project directories.

## Default Controls

| Action | Default Binding |
| --- | --- |
| Scroll next / previous bubble | `Scroll ↓` / `↓` and `Scroll ↑` / `↑` |
| Open folder / drive | `Enter` |
| Open file (default Windows app) | `Enter` |
| Open target folder in selected IDE | `Shift + Enter` |
| Open current center folder in IDE | `Ctrl + Shift + Enter` |
| Go up / parent bubble | `Backspace` / `Esc` |
| Return to "This PC" | `Home` |
| Reveal in File Explorer | `Ctrl + E` |
| Toggle folders only | `Ctrl + F` |
| Toggle hidden items | `Ctrl + H` |
| Quick filter | `/` |
| Open Settings | `Ctrl + ,` |

All bindings can be customized in **Settings → Keybinds**.

## Getting Started

```powershell
# Install dependencies (note: npm 12+ requires approving electron & esbuild scripts)
npm install

# Run in development mode (Vite HMR + Electron)
npm run dev

# Build and launch production app
npm start

# Typecheck and run unit tests
npm run typecheck
npm test
```

## Documentation for Agents & Contributors

See [ORCHESTRATOR.md](./ORCHESTRATOR.md) for the full architecture map, IPC contract, settings schema, orbital geometry guide, and step-by-step extension playbooks.
