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
const shell = 'HKCU\\Software\\Classes\\Directory\\shell';
const log = path.join(root, 'handled.txt');
const command = `cmd.exe /d /c echo %1>>"${log}"`;
const handled = (dir) => fs.existsSync(log) && fs.readFileSync(log, 'latin1').toLowerCase().includes(path.basename(dir).toLowerCase());
async function round(label, runs) {
  await Promise.all(
    runs.map(async (run, i) => {
      const dir = folder(`${label}${i}`);
      const caller = show(path.join(dir, 'y.txt'), run.children);
      await caller.ready;
      await sleep(run.wait ?? 1000);
      const answer = run.control ? 'none' : call('shellWindow', { path: run.long ? fs.realpathSync.native(dir) : dir, hwnd: run.foreign ? hwnd : 0, timeoutMs: run.limit ?? 15000, pending: run.pending, again: run.again });
      const [got, waited] = await Promise.all([answer, caller.done]);
      console.log('RESULT', label, JSON.stringify(run), 'handled', handled(dir), 'caller', waited, got);
    })
  );
}
execFileSync('reg', ['add', `${shell}\\open\\command`, '/ve', '/d', command, '/f']);
execFileSync('reg', ['add', shell, '/ve', '/d', 'Lab', '/f']);
execFileSync('reg', ['add', `${shell}\\Lab\\command`, '/ve', '/d', command, '/f']);
const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', 'Add-Type -A System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Show(); [Console]::WriteLine($f.Handle.ToInt64()); [Windows.Forms.Application]::Run($f)']);
const hwnd = await new Promise((r) => form.stdout.once('data', (d) => r(Number(String(d).trim()))));
console.log('RESULT window', hwnd, root);
await round('verb', [{ wait: 1000 }, { wait: 3000 }, { wait: 3000, pending: true }, { wait: 3000, again: true }, { wait: 3000, again: true, pending: true, foreign: true }]);
form.kill();
execFileSync('reg', ['delete', `${shell}\\open`, '/f']);
execFileSync('reg', ['delete', shell, '/f']);
