import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLaunchArgs, detectInstalledIdes, quoteShellArg } from '../electron/ideService';

describe('ideService helpers', () => {
  it('substitutes {path} inside argsTemplate', () => {
    expect(buildLaunchArgs(['-d', '{path}'], 'D:\\My Projects\\App')).toEqual([
      '-d',
      'D:\\My Projects\\App',
    ]);
    expect(buildLaunchArgs(['--folder={path}', '--reuse-window'], 'C:\\Code')).toEqual([
      '--folder=C:\\Code',
      '--reuse-window',
    ]);
  });

  it('appends targetPath when {path} placeholder is missing or empty', () => {
    expect(buildLaunchArgs(['--new-window'], 'D:\\Repo')).toEqual(['--new-window', 'D:\\Repo']);
    expect(buildLaunchArgs([], 'D:\\Repo')).toEqual(['D:\\Repo']);
  });

  it('quotes shell args containing spaces or cmd metacharacters', () => {
    expect(quoteShellArg('D:\\Projects\\Simple')).toBe('D:\\Projects\\Simple');
    expect(quoteShellArg('D:\\My Projects\\App')).toBe('"D:\\My Projects\\App"');
    expect(quoteShellArg('C:\\Program Files\\VS Code\\Code.exe')).toBe(
      '"C:\\Program Files\\VS Code\\Code.exe"'
    );
    expect(quoteShellArg('folder&name')).toBe('"folder&name"');
  });
});

describe('Antigravity IDE detection', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bubble-ide-'));
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'Local'));
    vi.stubEnv('ProgramFiles', path.join(root, 'ProgramFiles'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function install(appName: string): string {
    const dir = path.join(root, 'Local', 'Programs', appName);
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, `${appName}.exe`);
    fs.writeFileSync(exe, '');
    return exe;
  }

  async function detectAntigravity() {
    return (await detectInstalledIdes([])).find((ide) => ide.id === 'antigravity');
  }

  it('picks the IDE executable when the agent app is installed alongside it', async () => {
    install('Antigravity');
    const ideExe = install('Antigravity IDE');
    const ide = await detectAntigravity();
    expect(ide?.name).toBe('Antigravity IDE');
    expect(ide?.detectedPath).toBe(ideExe);
  });

  it('never falls back to the agent app', async () => {
    const agentExe = install('Antigravity');
    const ide = await detectAntigravity();
    expect(ide?.detectedPath).not.toBe(agentExe);
    expect(['agy', 'antigravity']).not.toContain(ide?.executable);
  });
});
