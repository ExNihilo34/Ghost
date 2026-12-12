// Ghost: change this PC's screen size (resolution) so it fits the device you're
// connecting from. Windows only. The change is temporary: Ghost puts the screen
// back when the device disconnects, and a restart of the PC puts it back too.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

// Talks to Windows' own screen settings. Prints JSON.
const SCRIPT = String.raw`
param([string]$Action = 'list', [string]$Device = '', [int]$Width = 0, [int]$Height = 0)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GhostDisp {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra; public int dmFields;
    public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight; public int dmDisplayFlags; public int dmDisplayFrequency;
    public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType; public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool EnumDisplayDevices(IntPtr lpDevice, uint iDevNum, ref DISPLAY_DEVICE dd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsEx")] public static extern int ResetDisplaySettings(string dev, IntPtr dm, IntPtr hwnd, uint flags, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsEx")] public static extern int ResetAllDisplaySettings(IntPtr dev, IntPtr dm, IntPtr hwnd, uint flags, IntPtr lParam);
}
"@
function New-DevMode { $dm = New-Object GhostDisp+DEVMODE; $dm.dmSize = [System.Runtime.InteropServices.Marshal]::SizeOf($dm); return $dm }
if ($Action -eq 'list') {
  $out = @()
  for ($i = 0; $i -lt 16; $i++) {
    $dd = New-Object GhostDisp+DISPLAY_DEVICE
    $dd.cb = [System.Runtime.InteropServices.Marshal]::SizeOf($dd)
    if (-not [GhostDisp]::EnumDisplayDevices([IntPtr]::Zero, $i, [ref]$dd, 0)) { break }
    if (($dd.StateFlags -band 1) -eq 0) { continue }   # not part of the desktop
    $cur = New-DevMode
    if (-not [GhostDisp]::EnumDisplaySettings($dd.DeviceName, -1, [ref]$cur)) { continue }
    $seen = @{}
    $modes = @()
    for ($m = 0; $m -lt 2000; $m++) {
      $dm = New-DevMode
      if (-not [GhostDisp]::EnumDisplaySettings($dd.DeviceName, $m, [ref]$dm)) { break }
      if ($dm.dmBitsPerPel -lt 32) { continue }
      $key = "$($dm.dmPelsWidth)x$($dm.dmPelsHeight)"
      if (-not $seen.ContainsKey($key)) { $seen[$key] = $true; $modes += @{ width = $dm.dmPelsWidth; height = $dm.dmPelsHeight } }
    }
    $out += @{ device = $dd.DeviceName; primary = (($dd.StateFlags -band 4) -ne 0); x = $cur.dmPositionX; y = $cur.dmPositionY; width = $cur.dmPelsWidth; height = $cur.dmPelsHeight; modes = $modes }
  }
  ConvertTo-Json -InputObject @{ ok = $true; displays = @($out) } -Depth 6 -Compress
  exit 0
}
if ($Action -eq 'reset') {
  # PowerShell would turn $null into an empty text, which Windows rejects, so "all screens" uses a real null pointer.
  if ($Device) { $r = [GhostDisp]::ResetDisplaySettings($Device, [IntPtr]::Zero, [IntPtr]::Zero, 0, [IntPtr]::Zero) }
  else { $r = [GhostDisp]::ResetAllDisplaySettings([IntPtr]::Zero, [IntPtr]::Zero, [IntPtr]::Zero, 0, [IntPtr]::Zero) }
  ConvertTo-Json -InputObject @{ ok = ($r -eq 0); code = $r } -Compress
  exit 0
}
if ($Action -eq 'set') {
  $cur = New-DevMode
  [void][GhostDisp]::EnumDisplaySettings($Device, -1, [ref]$cur)
  $best = $null
  for ($m = 0; $m -lt 2000; $m++) {
    $dm = New-DevMode
    if (-not [GhostDisp]::EnumDisplaySettings($Device, $m, [ref]$dm)) { break }
    if ($dm.dmPelsWidth -ne $Width -or $dm.dmPelsHeight -ne $Height -or $dm.dmBitsPerPel -lt 32) { continue }
    # Prefer the refresh rate in use now, else the highest.
    if ($null -eq $best -or $dm.dmDisplayFrequency -eq $cur.dmDisplayFrequency -or ($best.dmDisplayFrequency -ne $cur.dmDisplayFrequency -and $dm.dmDisplayFrequency -gt $best.dmDisplayFrequency)) { $best = $dm }
  }
  if ($null -eq $best) { ConvertTo-Json -InputObject @{ ok = $false; error = 'This screen has no such size.' } -Compress; exit 0 }
  $best.dmFields = 0x80000 -bor 0x100000 -bor 0x400000 -bor 0x40000   # width, height, frequency, colours
  $test = [GhostDisp]::ChangeDisplaySettingsEx($Device, [ref]$best, [IntPtr]::Zero, 2, [IntPtr]::Zero)   # 2 = only test
  if ($test -ne 0) { ConvertTo-Json -InputObject @{ ok = $false; code = $test; error = 'Windows refused this screen size.' } -Compress; exit 0 }
  $r = [GhostDisp]::ChangeDisplaySettingsEx($Device, [ref]$best, [IntPtr]::Zero, 0, [IntPtr]::Zero)      # 0 = for now, not saved
  ConvertTo-Json -InputObject @{ ok = ($r -eq 0); code = $r; width = $best.dmPelsWidth; height = $best.dmPelsHeight } -Compress
  exit 0
}
ConvertTo-Json -InputObject @{ ok = $false; error = 'Unknown action' } -Compress
`;

/**
 * The screen size that fits a device best: closest shape (width ÷ height) first,
 * then closest to the device's own pixel count, never tiny.
 * @param {{width:number,height:number}[]} modes
 * @param {{width:number,height:number}} target the device's screen, in pixels
 */
function bestFit(modes, target) {
  const tw = Math.max(target.width, target.height);       // a PC screen is used sideways
  const th = Math.min(target.width, target.height);
  if (!(tw > 0 && th > 0)) return null;
  const want = tw / th;
  const usable = (modes || []).filter((m) => m.width >= 1024 && m.height >= 600 && m.width >= m.height);
  let best = null;
  let bestScore = Infinity;
  for (const m of usable) {
    const shape = Math.abs(Math.log((m.width / m.height) / want));            // 0 = same shape
    const size = Math.abs(Math.log((m.width * m.height) / Math.max(tw * th, 1280 * 720)));
    const score = shape * 8 + size;
    if (score < bestScore) { bestScore = score; best = m; }
  }
  return best ? { width: best.width, height: best.height } : null;
}

/** A short, tidy list of sizes for a menu: biggest first, no near-duplicates, at most `max`. */
function menuModes(modes, max = 8) {
  const list = (modes || []).filter((m) => m.width >= 1024 && m.height >= 600 && m.width >= m.height)
    .sort((a, b) => b.width * b.height - a.width * a.height || b.width - a.width);
  if (list.length <= max) return list;
  const out = [];
  for (let i = 0; i < max; i++) out.push(list[Math.round((i * (list.length - 1)) / (max - 1))]);
  return out.filter((m, i, a) => a.indexOf(m) === i);
}

function createDisplayModes({ dir = os.tmpdir(), log = () => {}, run } = {}) {
  let scriptFile = null;
  const changed = new Set();      // devices Ghost changed and should put back

  function ensureScript() {
    if (scriptFile && fs.existsSync(scriptFile)) return scriptFile;
    fs.mkdirSync(dir, { recursive: true });
    scriptFile = path.join(dir, 'ghost-display.ps1');
    fs.writeFileSync(scriptFile, SCRIPT);
    return scriptFile;
  }

  const exec = run || ((args) => new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'Only on Windows.' });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ensureScript(), ...args],
      { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) { log(`Screen size helper failed: ${err.message}`); return resolve({ ok: false, error: 'Windows didn’t answer.' }); }
        try { resolve(JSON.parse(String(stdout).trim().split(/\r?\n/).pop())); }
        catch { resolve({ ok: false, error: 'Windows gave an answer Ghost didn’t understand.' }); }
      });
  }));

  return {
    supported: process.platform === 'win32' || !!run,
    /** → { ok, displays: [{ device, primary, x, y, width, height, modes }] } */
    list: () => exec(['-Action', 'list']),
    async set(device, width, height) {
      const res = await exec(['-Action', 'set', '-Device', String(device), '-Width', String(Math.round(width)), '-Height', String(Math.round(height))]);
      if (res && res.ok) { changed.add(String(device)); log(`Screen ${device} set to ${res.width}×${res.height} for the connected device`); }
      return res;
    },
    async reset(device) {
      const res = await exec(['-Action', 'reset', '-Device', String(device)]);
      if (res && res.ok) changed.delete(String(device));
      return res;
    },
    /** Puts back every screen Ghost changed. */
    async restoreAll() {
      for (const device of [...changed]) {
        const res = await exec(['-Action', 'reset', '-Device', device]);
        if (res && res.ok) log(`Screen ${device} put back to its normal size`);
        changed.delete(device);
      }
    },
    hasChanges: () => changed.size > 0,
    isChanged: (device) => changed.has(String(device))
  };
}

module.exports = { createDisplayModes, bestFit, menuModes };
