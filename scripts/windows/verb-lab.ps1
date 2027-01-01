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
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Sh {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct SEI { public int cbSize; public uint fMask; public IntPtr hwnd; public string lpVerb; public string lpFile; public string lpParameters; public string lpDirectory; public int nShow; public IntPtr hInstApp; public IntPtr lpIDList; public string lpClass; public IntPtr hkeyClass; public uint dwHotKey; public IntPtr hIcon; public IntPtr hProcess; }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool ShellExecuteEx(ref SEI i);
  public static string Run(string verb, string file) { var i = new SEI(); i.cbSize = Marshal.SizeOf(i); i.fMask = 0x400 | 0x100; i.lpVerb = verb; i.lpFile = file; i.nShow = 1; bool ok = ShellExecuteEx(ref i); return ok ? "ok" : "err " + Marshal.GetLastWin32Error(); }
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void WinE() { keybd_event(0x5B,0,0,UIntPtr.Zero); keybd_event(0x45,0,0,UIntPtr.Zero); keybd_event(0x45,0,2,UIntPtr.Zero); keybd_event(0x5B,0,2,UIntPtr.Zero); }
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHParseDisplayName(string n, IntPtr b, out IntPtr pidl, uint a, out uint o);
  [DllImport("shell32.dll")] static extern int SHOpenFolderAndSelectItems(IntPtr pidl, uint c, IntPtr a, uint f);
  public static int Select(string p) { IntPtr pidl; uint o; int hr = SHParseDisplayName(p, IntPtr.Zero, out pidl, 0, out o); if (hr != 0) return hr; return SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0); }
}
"@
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
function Windows-Open { try { @((New-Object -ComObject Shell.Application).Windows()).Count } catch { -1 } }
function Close-Windows { try { foreach ($w in @((New-Object -ComObject Shell.Application).Windows())) { $w.Quit() } } catch {} }
function Probe($name, [scriptblock]$act) {
  Remove-Item $log -ErrorAction SilentlyContinue; $before = Windows-Open
  $r = & $act; $deadline = (Get-Date).AddSeconds(5)
  while (-not (Test-Path $log) -and (Get-Date) -lt $deadline -and (Windows-Open) -le $before) { Start-Sleep -Milliseconds 200 }
  Start-Sleep -Milliseconds 300
  $got = if (Test-Path $log) { 'OURS ' + ((Get-Content -Encoding utf8 $log) -join ' // ') } elseif ((Windows-Open) -gt $before) { 'EXPLORER' } else { 'nothing' }
  "  {0,-34} {1,-8} {2}" -f $name, $r, $got
  Close-Windows
}
$configs = [ordered]@{
  'baseline' = {};
  'custom default verb' = { Set-Verb Directory BubbleExplorer $true; Set-Verb Drive BubbleExplorer $true };
  'open override' = { Set-Verb Directory open $false; Set-Verb Drive open $false };
  'open override + default' = { Set-Verb Directory open $true; Set-Verb Drive open $true };
  'custom default + open override' = { Set-Verb Directory BubbleExplorer $true; Set-Verb Drive BubbleExplorer $true; Set-Verb Directory open $false; Set-Verb Drive open $false };
}
foreach ($n in $configs.Keys) {
  Clear-Lab; & $configs[$n]; "== $n"
  Probe 'ShellExecute default verb folder' { [Sh]::Run($null, $folder) }
  Probe 'ShellExecute open folder' { [Sh]::Run('open', $folder) }
  Probe 'ShellExecute explore folder' { [Sh]::Run('explore', $folder) }
  Probe 'ShellExecute default verb C:\' { [Sh]::Run($null, 'C:\') }
  Probe 'ShellExecute open C:\' { [Sh]::Run('open', 'C:\') }
  Probe 'cmd start folder' { & cmd.exe /c start '""' "$folder"; '' }
  Probe 'explorer.exe folder' { Start-Process explorer.exe "`"$folder`""; '' }
  Probe 'SHOpenFolderAndSelectItems' { [Sh]::Select((Join-Path $folder 'f.txt')) }
}
Clear-Lab
"== Win+E"
Probe 'Win+E baseline' { [Sh]::WinE(); '' }
New-Item -Force $winE | Out-Null; Set-Item $winE "`"$rec`""; New-ItemProperty -Force $winE -Name DelegateExecute -Value '' | Out-Null
Probe 'Win+E with CLSID override' { [Sh]::WinE(); '' }
Probe 'explorer.exe without arguments' { Start-Process explorer.exe; '' }
Set-Item $winE "`"$rec`" `"%1`" --win-e"
Probe 'Win+E override with %1' { [Sh]::WinE(); '' }
Clear-Lab
