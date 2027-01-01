param([string]$Config)
# Disposable-VM experiment: which registrations make Windows open folders in another program?
# Refuses to run anywhere but a CI runner because it edits HKCU.
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Only run this on a disposable CI runner.' }
$ErrorActionPreference = 'Continue'
$lab = Join-Path $env:RUNNER_TEMP 'verb lab'
New-Item -ItemType Directory -Force $lab | Out-Null
$rec = Join-Path $lab 'rec.exe'
$log = Join-Path $lab 'log.txt'
Add-Type -OutputType WindowsApplication -OutputAssembly $rec -TypeDefinition @"
using System; using System.IO;
public class Rec { public static void Main(string[] a) {
  var d = AppDomain.CurrentDomain.BaseDirectory;
  File.AppendAllText(Path.Combine(d, "log.txt"), "argv=[" + string.Join("|", a) + "] raw=" + Environment.CommandLine + Environment.NewLine); } }
"@
$probe = Join-Path $lab 'probe.exe'
Add-Type -OutputType ConsoleApplication -OutputAssembly $probe -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class Sh {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct SEI { public int cbSize; public uint fMask; public IntPtr hwnd; public string lpVerb; public string lpFile; public string lpParameters; public string lpDirectory; public int nShow; public IntPtr hInstApp; public IntPtr lpIDList; public string lpClass; public IntPtr hkeyClass; public uint dwHotKey; public IntPtr hIcon; public IntPtr hProcess; }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ShellExecuteEx(ref SEI i);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHParseDisplayName(string n, IntPtr b, out IntPtr pidl, uint a, out uint o);
  [DllImport("shell32.dll")] static extern int SHOpenFolderAndSelectItems(IntPtr pidl, uint c, IntPtr a, uint f);
  [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr r, uint f);
  [STAThread] public static int Main(string[] a) {
    CoInitializeEx(IntPtr.Zero, 2);
    if (a[0] == "wine") { keybd_event(0x5B,0,0,UIntPtr.Zero); keybd_event(0x45,0,0,UIntPtr.Zero); keybd_event(0x45,0,2,UIntPtr.Zero); keybd_event(0x5B,0,2,UIntPtr.Zero); return 0; }
    if (a[0] == "select") { IntPtr pidl; uint o; int hr = SHParseDisplayName(a[1], IntPtr.Zero, out pidl, 0, out o); return hr != 0 ? hr : SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0); }
    var i = new SEI(); i.cbSize = Marshal.SizeOf(i); i.fMask = 0x400 | 0x100; i.lpVerb = a[0] == "default" ? null : a[0]; i.lpFile = a[1]; i.nShow = 1;
    return ShellExecuteEx(ref i) ? 0 : Marshal.GetLastWin32Error(); } }
"@
function Act([string]$file, [string]$arguments) {
  $p = Start-Process -FilePath $file -ArgumentList $arguments -PassThru -WindowStyle Hidden
  if ($p.WaitForExit(6000)) { "rc=$($p.ExitCode)" } else { try { $p.Kill() } catch {}; 'HUNG' }
}
$folder = Join-Path $lab "a & b %TEMP% ünï"; New-Item -ItemType Directory -Force $folder | Out-Null
Set-Content (Join-Path $folder 'f.txt') 'x'
$C = 'HKCU:\Software\Classes'
$winE = "$C\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}\shell\opennewwindow\command"
"OS: $([Environment]::OSVersion.Version) session=$((Get-Process -Id $PID).SessionId) explorer=$((Get-Process explorer -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)/s$($_.SessionId)" }) -join ',')"
"HKCR Directory\shell default: '$((Get-Item 'Registry::HKEY_CLASSES_ROOT\Directory\shell').GetValue(''))'  Drive\shell: '$((Get-Item 'Registry::HKEY_CLASSES_ROOT\Drive\shell').GetValue(''))'"
function Clear-Lab { foreach ($k in "$C\Directory\shell","$C\Drive\shell","$C\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}") { Remove-Item -Recurse -Force $k -ErrorAction SilentlyContinue } }
function Set-Verb($class, $verb, $default) {
  New-Item -Force "$C\$class\shell\$verb\command" | Out-Null
  Set-Item "$C\$class\shell\$verb\command" "`"$rec`" `"%1`""
  if ($default) { Set-Item "$C\$class\shell" $verb }
}
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class Win { delegate bool P(IntPtr h, IntPtr l); [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static int Explorer(bool close) { int c = 0; EnumWindows((h, l) => { var s = new StringBuilder(64); GetClassName(h, s, 64); if (s.ToString() == "CabinetWClass") { c++; if (close) PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); } return true; }, IntPtr.Zero); return c; } }
"@
function Probe($name, [scriptblock]$act) {
  Remove-Item $log -ErrorAction SilentlyContinue; $before = [Win]::Explorer($false)
  $r = & $act; $deadline = (Get-Date).AddSeconds(4)
  while (-not (Test-Path $log) -and (Get-Date) -lt $deadline -and [Win]::Explorer($false) -le $before) { Start-Sleep -Milliseconds 150 }
  Start-Sleep -Milliseconds 250
  $got = if (Test-Path $log) { 'OURS ' + ((Get-Content -Encoding utf8 $log) -join ' // ') } elseif ([Win]::Explorer($false) -gt $before) { 'EXPLORER' } else { 'nothing' }
  Write-Host ("  {0,-34} {1,-8} {2}" -f $name, $r, $got)
  [void][Win]::Explorer($true); Start-Sleep -Milliseconds 300
}
$configs = [ordered]@{
  'baseline' = {};
  'custom default verb' = { Set-Verb Directory BubbleExplorer $true; Set-Verb Drive BubbleExplorer $true };
  'open override' = { Set-Verb Directory open $false; Set-Verb Drive open $false };
  'open override + default' = { Set-Verb Directory open $true; Set-Verb Drive open $true };
  'custom default + open override' = { Set-Verb Directory BubbleExplorer $true; Set-Verb Drive BubbleExplorer $true; Set-Verb Directory open $false; Set-Verb Drive open $false };
}
function Slow($name, [scriptblock]$act, [int]$wait = 20) {
  Remove-Item $log -ErrorAction SilentlyContinue; $before = [Win]::Explorer($false); $t = Get-Date
  $job = & $act; $seen = 'nothing'
  while (((Get-Date) - $t).TotalSeconds -lt $wait) {
    if (Test-Path $log) { $seen = 'OURS ' + ((Get-Content -Encoding utf8 $log) -join ' // '); break }
    if ([Win]::Explorer($false) -gt $before) { $seen = 'EXPLORER'; break }
    Start-Sleep -Milliseconds 100
  }
  $took = [int]((Get-Date) - $t).TotalMilliseconds
  [void]$job.WaitForExit(20000)
  Write-Host ("  {0,-34} caller={1} rc={2} first={3}ms {4}" -f $name, [int](($job.ExitTime - $t).TotalMilliseconds), $job.ExitCode, $took, $seen)
  [void][Win]::Explorer($true); Start-Sleep -Milliseconds 400
}
function Go([string]$file, [string]$arguments) { $p = Start-Process -FilePath $file -ArgumentList $arguments -PassThru -WindowStyle Hidden; $null = $p.Handle; $p }
Clear-Lab; & $configs[$Config]; Write-Host "== $Config (show in folder)"
$file = Join-Path $folder 'f.txt'
Slow 'select api #1' { Go $probe "select `"$file`"" }
Slow 'select api #2' { Go $probe "select `"$file`"" }
Slow 'explorer /select' { Go 'explorer.exe' "/select,`"$file`"" }
Slow 'explorer /select drive file' { Go 'explorer.exe' '/select,"C:\Windows\win.ini"' }
Slow 'explorer C:\' { Go 'explorer.exe' 'C:\' }
Slow 'explorer shell:RecycleBinFolder' { Go 'explorer.exe' 'shell:RecycleBinFolder' }
Clear-Lab
