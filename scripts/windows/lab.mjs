// Temporary experiment for "Show in folder". Runs only on disposable runners.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
if (process.env.GITHUB_ACTIONS !== 'true') process.exit(2);
const helper = path.resolve('native/bin/bubble-helper.exe');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function call(cmd, args) {
  const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  return new Promise((resolve) => {
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.once('close', () => resolve(text.trim()));
    child.stdin.write(JSON.stringify({ id: 1, cmd, args }) + '\n');
    child.stdin.end();
  });
}
function show(file, children) {
  const script = `Add-Type -Namespace W -Name S -MemberDefinition '[DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern int SHParseDisplayName(string n, IntPtr c, out IntPtr p, uint i, out uint o); [DllImport("shell32.dll")] public static extern int SHOpenFolderAndSelectItems(IntPtr p, uint n, IntPtr a, uint f); [DllImport("shell32.dll", EntryPoint="SHOpenFolderAndSelectItems")] public static extern int Kids(IntPtr p, uint n, IntPtr[] a, uint f); [DllImport("shell32.dll")] public static extern IntPtr ILFindLastID(IntPtr p);'
    $p = [IntPtr]::Zero; $f = [IntPtr]::Zero; $o = 0
    [void][W.S]::SHParseDisplayName('${path.dirname(file)}', [IntPtr]::Zero, [ref]$f, 0, [ref]$o)
    [void][W.S]::SHParseDisplayName('${file}', [IntPtr]::Zero, [ref]$p, 0, [ref]$o)
    "ready"
    $t = Measure-Command { $script:r = ${children ? '[W.S]::Kids($f, 1, @([W.S]::ILFindLastID($p)), 0)' : '[W.S]::SHOpenFolderAndSelectItems($p, 0, [IntPtr]::Zero, 0)'} }
    "$([int]$t.TotalMilliseconds) $r"; Start-Sleep 3`;
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
  let text = '';
  const ready = new Promise((r) => child.stdout.on('data', (d) => ((text += d), text.includes('ready') && r())));
  const done = new Promise((r) => child.once('close', () => r(text.replace(/\s+/g, ' ').trim())));
  return { ready, done };
}
const folder = (name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'x.txt'), '');
  fs.writeFileSync(path.join(dir, 'y.txt'), '');
  return dir;
};
const real = folder('real');
spawn('explorer.exe', [real]);
await sleep(5000);
console.log('RESULT show with real window', await show(path.join(real, 'y.txt')).done);

const key = 'HKCU\\Software\\Classes\\Directory\\shell\\open\\command';
execFileSync('reg', ['add', key, '/ve', '/d', 'cmd.exe /c exit', '/f']);
const runs = [
  { control: true },
  { timeoutMs: 3000 },
  { timeoutMs: 3000, wait: 2500 },
  { timeoutMs: 15000, wait: 2500 },
  { timeoutMs: 15000, name: 'a & 100% ü 日本' },
  { timeoutMs: 15000, hwnd: true },
  { timeoutMs: 15000, pending: false },
  { timeoutMs: 15000, wait: 8000 },
];
await Promise.all(
  runs.map(async (run, i) => {
    const dir = folder(run.name ?? `run${i}`);
    const began = Date.now();
    const caller = show(path.join(dir, 'y.txt'), false);
    caller.done.then(() => console.log('RESULT done', JSON.stringify(run), Date.now() - began));
    await caller.ready;
    await sleep(run.wait ?? 700);
    const answer = run.control ? 'none' : call('shellWindow', { path: fs.realpathSync.native(dir), class: 0, ...run, hwnd: undefined });
    const [got, waited] = await Promise.all([answer, caller.done]);
    console.log('RESULT', JSON.stringify(run), 'caller', waited, got.replace(/"qi[^"]*",?/g, ''));
  })
);
execFileSync('reg', ['delete', 'HKCU\\Software\\Classes\\Directory\\shell\\open', '/f']);
