import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { THIS_PC_PATH, type ActionResult, type IdeConfig } from '../shared/types';

interface IdePresetDefinition extends IdeConfig {
  commandNames: string[];
  candidatePaths: () => string[];
}

function envPath(...segments: Array<string | undefined>): string | null {
  if (segments.some((s) => !s)) return null;
  return path.join(...(segments as string[]));
}

function compact(paths: Array<string | null>): string[] {
  return paths.filter((p): p is string => Boolean(p));
}

function findJetBrainsExecutables(productFolderPrefix: string, exeNames: string[]): string[] {
  const results: string[] = [];
  const roots = compact([
    envPath(process.env.LOCALAPPDATA, 'Programs'),
    envPath(process.env.LOCALAPPDATA, 'JetBrains', 'Toolbox', 'apps'),
    envPath(process.env.ProgramFiles, 'JetBrains'),
  ]);

  for (const root of roots) {
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!entry.name.toLowerCase().startsWith(productFolderPrefix.toLowerCase())) continue;
        for (const exe of exeNames) {
          results.push(path.join(root, entry.name, 'bin', exe));
        }
      }
    } catch {
      // Directory may not exist
    }
  }
  return results;
}

function findVisualStudioExecutables(): string[] {
  const results: string[] = [];
  const baseDirs = compact([
    envPath(process.env.ProgramFiles, 'Microsoft Visual Studio'),
    envPath(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio'),
  ]);
  const editions = ['Community', 'Professional', 'Enterprise', 'Preview', 'Insiders'];

  for (const base of baseDirs) {
    try {
      const years = fs.readdirSync(base, { withFileTypes: true });
      for (const year of years) {
        if (!year.isDirectory()) continue;
        for (const edition of editions) {
          results.push(path.join(base, year.name, edition, 'Common7', 'IDE', 'devenv.exe'));
        }
      }
    } catch {
      // Directory may not exist
    }
  }
  return results;
}

const IDE_PRESET_DEFINITIONS: IdePresetDefinition[] = [
  {
    id: 'vscode',
    name: 'VS Code',
    executable: 'code',
    argsTemplate: ['{path}'],
    commandNames: ['code'],
    candidatePaths: () =>
      compact([
        envPath(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
        envPath(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe'),
      ]),
  },
  {
    id: 'vscode-insiders',
    name: 'VS Code Insiders',
    executable: 'code-insiders',
    argsTemplate: ['{path}'],
    commandNames: ['code-insiders'],
    candidatePaths: () =>
      compact([
        envPath(
          process.env.LOCALAPPDATA,
          'Programs',
          'Microsoft VS Code Insiders',
          'Code - Insiders.exe'
        ),
        envPath(process.env.ProgramFiles, 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
      ]),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    executable: 'cursor',
    argsTemplate: ['{path}'],
    commandNames: ['cursor'],
    candidatePaths: () =>
      compact([
        envPath(process.env.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe'),
        envPath(process.env.ProgramFiles, 'Cursor', 'Cursor.exe'),
      ]),
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    executable: 'windsurf',
    argsTemplate: ['{path}'],
    commandNames: ['windsurf'],
    candidatePaths: () =>
      compact([
        envPath(process.env.LOCALAPPDATA, 'Programs', 'Windsurf', 'Windsurf.exe'),
        envPath(process.env.ProgramFiles, 'Windsurf', 'Windsurf.exe'),
      ]),
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    executable: 'agy',
    argsTemplate: ['{path}'],
    commandNames: ['agy', 'antigravity'],
    candidatePaths: () =>
      compact([
        envPath(process.env.LOCALAPPDATA, 'Programs', 'Antigravity', 'Antigravity.exe'),
        envPath(process.env.LOCALAPPDATA, 'Programs', 'antigravity', 'Antigravity.exe'),
        envPath(process.env.ProgramFiles, 'Antigravity', 'Antigravity.exe'),
      ]),
  },
  {
    id: 'zed',
    name: 'Zed',
    executable: 'zed',
    argsTemplate: ['{path}'],
    commandNames: ['zed'],
    candidatePaths: () =>
      compact([
        envPath(process.env.LOCALAPPDATA, 'Programs', 'Zed', 'Zed.exe'),
        envPath(process.env.ProgramFiles, 'Zed', 'Zed.exe'),
      ]),
  },
  {
    id: 'webstorm',
    name: 'WebStorm',
    executable: 'webstorm64.exe',
    argsTemplate: ['{path}'],
    commandNames: ['webstorm64', 'webstorm'],
    candidatePaths: () => findJetBrainsExecutables('WebStorm', ['webstorm64.exe']),
  },
  {
    id: 'intellij',
    name: 'IntelliJ IDEA',
    executable: 'idea64.exe',
    argsTemplate: ['{path}'],
    commandNames: ['idea64', 'idea'],
    candidatePaths: () => findJetBrainsExecutables('IntelliJ IDEA', ['idea64.exe']),
  },
  {
    id: 'pycharm',
    name: 'PyCharm',
    executable: 'pycharm64.exe',
    argsTemplate: ['{path}'],
    commandNames: ['pycharm64', 'pycharm'],
    candidatePaths: () => findJetBrainsExecutables('PyCharm', ['pycharm64.exe']),
  },
  {
    id: 'visualstudio',
    name: 'Visual Studio',
    executable: 'devenv.exe',
    argsTemplate: ['{path}'],
    commandNames: ['devenv'],
    candidatePaths: () => findVisualStudioExecutables(),
  },
  {
    id: 'sublime',
    name: 'Sublime Text',
    executable: 'subl',
    argsTemplate: ['{path}'],
    commandNames: ['subl'],
    candidatePaths: () =>
      compact([
        envPath(process.env.ProgramFiles, 'Sublime Text', 'sublime_text.exe'),
        envPath(process.env.ProgramFiles, 'Sublime Text 3', 'sublime_text.exe'),
      ]),
  },
  {
    id: 'wt',
    name: 'Windows Terminal',
    executable: 'wt.exe',
    argsTemplate: ['-d', '{path}'],
    commandNames: ['wt'],
    candidatePaths: () =>
      compact([envPath(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe')]),
  },
];

export const BUILTIN_IDE_PRESETS: IdeConfig[] = IDE_PRESET_DEFINITIONS.map(
  ({ id, name, executable, argsTemplate }) => ({
    id,
    name,
    executable,
    argsTemplate: [...argsTemplate],
  })
);

function findViaWhere(command: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'where.exe',
      [command],
      { windowsHide: true, timeout: 1500 },
      (error, stdout) => {
        if (error || !stdout) {
          resolve(null);
          return;
        }
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          resolve(null);
          return;
        }
        // Prefer real .exe over .cmd/.bat shims for safer direct spawn
        const exeLine = lines.find((l) => l.toLowerCase().endsWith('.exe'));
        resolve(exeLine ?? lines[0]);
      }
    );
  });
}

async function detectExecutable(candidatePaths: string[], commandNames: string[]): Promise<string | null> {
  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore permission errors
    }
  }

  for (const cmd of commandNames) {
    const found = await findViaWhere(cmd);
    if (found) return found;
  }

  return null;
}

export async function detectInstalledIdes(customIdes: IdeConfig[]): Promise<IdeConfig[]> {
  const presets = await Promise.all(
    IDE_PRESET_DEFINITIONS.map(async (preset): Promise<IdeConfig> => {
      const detectedPath = await detectExecutable(preset.candidatePaths(), preset.commandNames);
      return {
        id: preset.id,
        name: preset.name,
        executable: preset.executable,
        argsTemplate: [...preset.argsTemplate],
        detected: Boolean(detectedPath),
        detectedPath: detectedPath ?? undefined,
      };
    })
  );

  const customs = await Promise.all(
    customIdes.map(async (custom): Promise<IdeConfig> => {
      const hasPathSep = custom.executable.includes('\\') || custom.executable.includes('/');
      const detectedPath = hasPathSep
        ? fs.existsSync(custom.executable)
          ? custom.executable
          : null
        : await findViaWhere(custom.executable);
      return {
        ...custom,
        isCustom: true,
        detected: Boolean(detectedPath),
        detectedPath: detectedPath ?? undefined,
      };
    })
  );

  return [...presets, ...customs];
}

/**
 * Pure helper that substitutes `{path}` in every argument template entry.
 * If `{path}` is absent, appends `targetPath` at the end.
 */
export function buildLaunchArgs(argsTemplate: string[], targetPath: string): string[] {
  const normalized = targetPath;
  const cleanTemplate = argsTemplate.map((arg) => arg.trim()).filter(Boolean);
  if (cleanTemplate.length === 0) {
    return [normalized];
  }

  let replaced = false;
  const args = cleanTemplate.map((arg) => {
    if (arg.includes('{path}')) {
      replaced = true;
      return arg.replaceAll('{path}', normalized);
    }
    return arg;
  });

  if (!replaced) {
    args.push(normalized);
  }
  return args;
}

/**
 * Quotes an argument for safe invocation when spawning through `cmd.exe` (`shell: true`).
 */
export function quoteShellArg(arg: string): string {
  if (!/[\s"&|<>^()]/.test(arg)) {
    return arg;
  }
  return `"${arg.replaceAll('"', '\\"')}"`;
}

export function launchIde(ide: IdeConfig, targetPath: string): Promise<ActionResult> {
  if (!targetPath || targetPath === THIS_PC_PATH) {
    return Promise.resolve({
      ok: false,
      error: 'Navigate into a drive or folder before opening it in your IDE.',
    });
  }

  const resolvedTarget = path.resolve(targetPath);
  const execPath = ide.detectedPath || ide.executable;
  const args = buildLaunchArgs(ide.argsTemplate, resolvedTarget);
  const lowerExec = execPath.toLowerCase();
  const hasSeparator = execPath.includes('\\') || execPath.includes('/');
  const useDirectSpawn = hasSeparator && lowerExec.endsWith('.exe');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ActionResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const child = useDirectSpawn
        ? spawn(execPath, args, {
            shell: false,
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          })
        : spawn(quoteShellArg(execPath), args.map(quoteShellArg), {
            shell: true,
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          });

      child.once('error', (err) => {
        finish({
          ok: false,
          error: `Could not launch ${ide.name}: ${err.message}`,
        });
      });

      child.unref();
      // Give Node one brief tick to emit synchronous/immediate ENOENT/EINVAL errors
      setTimeout(() => finish({ ok: true }), 120);
    } catch (err) {
      finish({
        ok: false,
        error: `Could not launch ${ide.name}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });
}
