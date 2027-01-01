// Installs the packaged app, turns the default-file-manager setting on and off, upgrades and
// uninstalls, and checks that Windows ends up exactly as it started.
//
//   node scripts/windows/verify-takeover.mjs release\BubbleExplorer-Setup-<version>.exe
//
// It changes HKCU\Software\Classes, so it only runs on a GitHub Actions runner or in Windows Sandbox.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const disposable =
  process.env.GITHUB_ACTIONS === 'true' || os.userInfo().username === 'WDAGUtilityAccount';
if (process.platform !== 'win32' || !disposable) {
  console.error('Refusing to run: this needs a disposable Windows machine.');
  process.exit(2);
}

const setup = path.resolve(process.argv[2]);
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'bubble-explorer');
const exe = path.join(installDir, 'BubbleExplorer.exe');
const userData = path.join(process.env.APPDATA, 'BubbleExplorer');
const CLASSES = 'HKCU\\Software\\Classes';
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'bubble takeover & 100% ü-'));
const folders = ['one', 'two & three', 'vier 日本語', 'five'].map((name) => {
  const dir = path.join(sandbox, name);
  fs.mkdirSync(dir);
  return dir;
});
const env = { ...process.env };
delete env.BUBBLEEXPLORER_USER_DATA;
delete env.ELECTRON_RUN_AS_NODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, timeout = 20_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}. Last: ${last}`);
}

/** Everything under Software\Classes, without the caches Windows rewrites on its own. */
function snapshot() {
  const file = path.join(sandbox, 'export.reg');
  execFileSync('reg', ['export', CLASSES, file, '/y']);
  const text = fs.readFileSync(file, 'utf16le');
  return text
    .split(/\r?\n(?=\[)/)
    .filter((block) => !/^\[[^\]]*\\Classes\\Local Settings/i.test(block))
    .map((block) => block.trim())
    .sort()
    .join('\n\n');
}
const reg = (...args) => execFileSync('reg', args, { stdio: 'pipe' });
const powershell = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env,
  }).trim();

const runSetup = () => assert.equal(spawnSync(setup, ['/S'], { env }).status, 0, 'setup succeeds');
async function uninstall() {
  const uninstaller = path.join(installDir, 'Uninstall BubbleExplorer.exe');
  assert.equal(spawnSync(uninstaller, ['/S'], { env }).status, 0);
  // NSIS copies itself elsewhere and returns at once.
  await until(() => !fs.existsSync(exe) && !fs.existsSync(uninstaller), 'the uninstaller', 60_000);
  await sleep(1500);
}

const titles = (page) => page.locator('.tab-title').allTextContents();
async function launch(args = []) {
  const app = await electron.launch({ executablePath: exe, args, env, timeout: 60_000 });
  const page = await app.firstWindow();
  await until(async () => (await titles(page)).length > 0, 'the first tab');
  return { app, page };
}
async function setToggle(page, on) {
  await page.keyboard.press('Control+,');
  await page.getByRole('tab', { name: 'Windows' }).click();
  const box = page.getByRole('checkbox', { name: 'Default file manager' });
  await until(() => box.isEnabled(), 'the setting to load');
  assert.equal(await box.isChecked(), !on, `starts ${on ? 'off' : 'on'}`);
  await box.click();
  await until(async () => (await box.isEnabled()) && (await box.isChecked()) === on, 'the change');
  await page.keyboard.press('Escape');
}
const verbs = {
  'cmd start (default verb)': (dir) => spawn('cmd', ['/d', '/c', 'start', '""', `"${dir}"`], { env, windowsVerbatimArguments: true }),
  'Invoke-Item': (dir) => powershell(`Invoke-Item -LiteralPath '${dir.replaceAll("'", "''")}'`),
  'explicit open verb': (dir) =>
    powershell(`(New-Object -ComObject Shell.Application).ShellExecute('${dir.replaceAll("'", "''")}', '', '', 'open', 1)`),
};
/** What browsers and editors do for "Show in folder". Prints how long the caller was blocked. */
async function showInFolder(page, file) {
  fs.writeFileSync(path.join(path.dirname(file), 'another.txt'), '');
  fs.writeFileSync(file, '');
  const before = (await titles(page)).length;
  const script = `Add-Type -Namespace W -Name S -MemberDefinition '[DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern int SHParseDisplayName(string n, IntPtr c, out IntPtr p, uint i, out uint o); [DllImport("shell32.dll")] public static extern int SHOpenFolderAndSelectItems(IntPtr p, uint n, IntPtr a, uint f);'
    $p = [IntPtr]::Zero; $o = 0
    [void][W.S]::SHParseDisplayName('${file.replaceAll("'", "''")}', [IntPtr]::Zero, [ref]$p, 0, [ref]$o)
    $t = Measure-Command { $script:r = [W.S]::SHOpenFolderAndSelectItems($p, 0, [IntPtr]::Zero, 0) }
    "$([int]$t.TotalMilliseconds) $r"`;
  const output = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { env });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (text += chunk));
    child.once('error', reject);
    child.once('close', () => resolve(text.trim()));
  });
  console.log(`      show in folder: caller waited, result = ${output}`);
  await until(async () => (await titles(page)).length === before + 1, 'the folder of the shown file');
  await until(
    async () => (await page.locator('.orbit-bubble.is-focused').innerText()).includes('show me'),
    'the shown file to be focused'
  );
  const [waited, result] = output.split(/\s+/).map(Number);
  assert.equal(result, 0, 'the caller is told that it worked');
  assert.ok(waited < 8000, `the caller waited ${waited} ms`);
}
const appProcesses = () =>
  Number(powershell("@(Get-CimInstance Win32_Process -Filter \"Name='BubbleExplorer.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' }).Count"));

async function check(name, run) {
  const began = Date.now();
  await run();
  console.log(`PASS  ${name} (${Date.now() - began} ms)`);
}

async function scenario(label) {
  const original = snapshot();
  await check(`${label}: installs per user, with the setting off`, async () => {
    runSetup();
    assert.ok(fs.existsSync(exe));
    assert.ok(fs.existsSync(path.join(installDir, 'resources', 'Restore File Explorer.reg')));
    assert.equal(snapshot(), original, 'installing changes no folder settings');
  });

  await check(`${label}: on, folders and drives open as tabs`, async () => {
    const { app, page } = await launch();
    await setToggle(page, true);
    for (const [name, open] of Object.entries(verbs)) {
      for (const dir of [folders[1], folders[2], 'C:\\']) {
        const before = (await titles(page)).length;
        open(dir);
        const title = path.basename(dir) || 'C:';
        await until(async () => {
          const now = await titles(page);
          return now.length === before + 1 && now.at(-1) === title;
        }, `${name} to open ${dir}`);
      }
    }
    await showInFolder(page, path.join(folders[0], 'show me.txt'));
    const before = (await titles(page)).length;
    spawn('explorer.exe', [], { env });
    await until(async () => (await titles(page)).length === before + 1, 'the Win+E handler');
    assert.equal((await titles(page)).at(-1), 'This PC');
    assert.equal(appProcesses(), 1, 'everything went to one process');
    await app.close();
  });

  await check(`${label}: a folder starts the app when it is closed`, async () => {
    verbs['cmd start (default verb)'](folders[0]);
    await until(() => appProcesses() === 1, 'the app to start');
    await sleep(2500);
    powershell("Get-Process BubbleExplorer | Where-Object MainWindowHandle -ne 0 | ForEach-Object { [void]$_.CloseMainWindow() }");
    await until(() => appProcesses() === 0, 'the app to close');
  });

  await check(`${label}: off restores the previous settings`, async () => {
    const { app, page } = await launch();
    await setToggle(page, false);
    await app.close();
    assert.equal(snapshot(), original);
  });

  await check(`${label}: an upgrade keeps the setting on`, async () => {
    const { app, page } = await launch();
    await setToggle(page, true);
    await app.close();
    const on = snapshot();
    assert.notEqual(on, original);
    runSetup();
    assert.equal(snapshot(), on);
    assert.ok(fs.existsSync(path.join(userData, 'settings.json')), 'settings are kept');
  });

  await check(`${label}: uninstalling while on restores the previous settings`, async () => {
    await uninstall();
    assert.equal(snapshot(), original);
    assert.ok(!fs.existsSync(installDir), 'the program folder is gone');
  });
}

async function scenarioBrokenApp() {
  await check('broken app: the uninstaller still gives folders back', async () => {
    runSetup();
    const { app, page } = await launch();
    await setToggle(page, true);
    await app.close();
    fs.rmSync(path.join(installDir, 'resources', 'app.asar'));
    await uninstall();
    assert.doesNotMatch(snapshot(), /BubbleExplorer/i);
  });
  await check('broken app: the shipped restore file is enough', async () => {
    runSetup();
    const { app, page } = await launch();
    await setToggle(page, true);
    await app.close();
    reg('import', path.join(installDir, 'resources', 'Restore File Explorer.reg'));
    assert.doesNotMatch(snapshot(), /BubbleExplorer/i);
    await uninstall();
    assert.doesNotMatch(snapshot(), /BubbleExplorer/i);
  });
}

async function measureStartup() {
  runSetup();
  const times = { 'This PC': [], folder: [] };
  for (const [kind, args] of [['This PC', []], ['folder', [folders[0]]]]) {
    fs.writeFileSync(path.join(folders[0], 'a file.txt'), 'x');
    for (let i = 0; i < 4; i += 1) {
      const began = Date.now();
      const { app, page } = await launch(args);
      await page.locator('.orbit-bubble.is-focused').waitFor();
      const items = Date.now() - began;
      const paint = await page.evaluate(
        () => performance.timeOrigin + (performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN)
      );
      times[kind].push(`paint ${Math.round(paint - began)} ms, contents ${items} ms`);
      await app.close();
      await until(() => appProcesses() === 0, 'the app to close');
    }
  }
  console.log('Cold launch:', JSON.stringify(times, null, 2));
  await uninstall();
}

try {
  await scenario('clean account');
  // An account that another program already customized, with a value type of its own.
  reg('add', `${CLASSES}\\Directory\\shell`, '/ve', '/d', 'OtherTool', '/f');
  reg('add', `${CLASSES}\\Directory\\shell\\OtherTool\\command`, '/ve', '/t', 'REG_EXPAND_SZ', '/d', '%SystemRoot%\\explorer.exe "%1"', '/f');
  reg('add', `${CLASSES}\\Drive\\shell\\open\\command`, '/ve', '/d', 'explorer.exe "%1"', '/f');
  await scenario('customized account');
  reg('delete', `${CLASSES}\\Directory\\shell\\OtherTool`, '/f');
  reg('delete', `${CLASSES}\\Directory\\shell`, '/ve', '/f');
  reg('delete', `${CLASSES}\\Drive\\shell`, '/f');
  await scenarioBrokenApp();
  await measureStartup();
  console.log('PASS: takeover');
} catch (err) {
  console.error('FAIL:', err);
  process.exitCode = 1;
}
process.exit();
