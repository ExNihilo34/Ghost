//! Windows: the screen through Desktop Duplication, mouse and keyboard through SendInput.
use super::{Capture, Got, Local, Screen, View, draw_pointer, tray_picture};
use crate::host::displaymode::Mode;
use crate::host::input::{Button, Hands};
use crate::host::keymap::Key;
use crate::host::net::Card;
use crate::host::{Hub, Look, Pick, Power};
use crate::log;
use crate::util::Locked;
use std::cell::RefCell;
use std::os::windows::io::AsRawSocket;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use windows::Win32::Devices::Display::*;
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
use windows::Win32::NetworkManagement::IpHelper::*;
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::Networking::WinSock::{AF_INET, SIO_UDP_CONNRESET, SOCKADDR_IN, SOCKET, WSAIoctl};
use windows::Win32::Security::Cryptography::*;
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
use windows::Win32::System::Power::*;
use windows::Win32::System::Registry::*;
use windows::Win32::System::RemoteDesktop::*;
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::System::SystemInformation::*;
use windows::Win32::System::Threading::*;
use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, w};

pub const NAME: &str = "win32";
pub const HAS_SOUND: bool = true;
const APP_ID: &str = "com.ghost.desktop";
pub use super::sound::listen;

pub fn prepare() {
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);      // so --version and errors show when started from one
        let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(APP_ID));
    }
}
/// Windows takes back free memory by itself.
pub fn tidy() {}
/// Windows lets only the program in use bring another one to the front, unless it says others may.
pub fn let_others_focus() { let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) }; }
fn text(b: &[u16]) -> String { String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]) }
fn e(e: impl std::fmt::Display) -> String { e.to_string() }
fn folder(id: &windows::core::GUID) -> Option<PathBuf> {
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        windows::Win32::System::Com::CoTaskMemFree(Some(p.0.cast()));
        s.map(PathBuf::from)
    }
}
fn home() -> PathBuf { std::env::home_dir().unwrap_or_else(|| "C:\\".into()) }
pub fn app_data() -> PathBuf { std::env::var_os("APPDATA").map(PathBuf::from).or_else(|| folder(&FOLDERID_RoamingAppData)).unwrap_or_else(|| home().join("AppData\\Roaming")) }
pub fn downloads() -> PathBuf { folder(&FOLDERID_Downloads).unwrap_or_else(|| home().join("Downloads")) }
pub fn hostname() -> String {
    let mut b = [0u16; 256];
    let mut n = b.len() as u32;
    match unsafe { GetComputerNameExW(ComputerNamePhysicalDnsHostname, Some(PWSTR(b.as_mut_ptr())), &mut n) } { Ok(()) => text(&b), Err(_) => std::env::var("COMPUTERNAME").unwrap_or_default() }
}
fn reg_text(key: PCWSTR, name: PCWSTR) -> Option<String> {
    let mut b = [0u16; 256];
    let mut n = size_of_val(&b) as u32;
    unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key, name, RRF_RT_REG_SZ, None, Some(b.as_mut_ptr().cast()), Some(&mut n)) }.is_ok().then(|| text(&b))
}
pub fn os_version() -> String { format!("10.0.{}", reg_text(w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"), w!("CurrentBuildNumber")).unwrap_or_default()) }
pub fn self_path() -> std::io::Result<PathBuf> { std::env::current_exe() }
/// Installed by its installer (which puts its uninstaller next to the program), not just unpacked somewhere.
pub fn is_installed() -> bool { std::env::current_exe().is_ok_and(|p| p.with_file_name("Uninstall Ghost.exe").exists()) }
pub fn set_login_item(on: bool) -> Result<(), String> {
    if !is_installed() || crate::util::testing() { return Ok(()) }
    let run = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    unsafe {
        if on {
            let v = HSTRING::from(format!("\"{}\" --hidden", self_path().map_err(e)?.display()));
            let v: Vec<u16> = v.iter().copied().chain([0]).collect();
            RegSetKeyValueW(HKEY_CURRENT_USER, run, w!("Ghost"), REG_SZ.0, Some(v.as_ptr().cast()), v.len() as u32 * 2).ok().map_err(e)
        } else {
            match RegDeleteKeyValueW(HKEY_CURRENT_USER, run, w!("Ghost")) { ERROR_FILE_NOT_FOUND => Ok(()), r => r.ok().map_err(e) }
        }
    }
}
thread_local! { static FINE: RefCell<Option<FineClock>> = const { RefCell::new(None) } }
struct FineClock;
impl Drop for FineClock { fn drop(&mut self) { unsafe { timeEndPeriod(1); } } }
/// For the thread that streams: goes first, with a clock that ticks every millisecond. Ends with the thread.
pub fn hurry_thread() {
    unsafe { let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL); timeBeginPeriod(1); }
    FINE.with(|f| *f.borrow_mut() = Some(FineClock));
}
/// Without this, one device that went away makes the whole socket fail.
pub fn quiet_udp(s: &socket2::Socket) {
    let (off, mut n) = (0u32, 0u32);
    unsafe { WSAIoctl(SOCKET(s.as_raw_socket() as usize), SIO_UDP_CONNRESET, Some((&raw const off).cast()), 4, None, 0, &mut n, None, None); }
}

pub fn cards() -> Vec<Card> {
    let mut size = 32 * 1024u32;
    let mut out = vec![];
    unsafe {
        let mut buf: Vec<u64> = vec![];
        for _ in 0..3 {
            buf.resize(size as usize / 8 + 1, 0);
            match GetAdaptersAddresses(AF_INET.0 as u32, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER, None, Some(buf.as_mut_ptr().cast()), &mut size) {
                0 => break,
                111 => continue,        // it needs more room
                _ => return out,
            }
        }
        let mut p = buf.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        while let Some(a) = p.as_ref() {
            p = a.Next;
            if a.OperStatus != IfOperStatusUp { continue }
            let mac = (a.PhysicalAddressLength == 6).then(|| a.PhysicalAddress[..6].try_into().unwrap());
            let mut u = a.FirstUnicastAddress;
            while let Some(x) = u.as_ref() {
                u = x.Next;
                let Some(sa) = x.Address.lpSockaddr.cast::<SOCKADDR_IN>().as_ref().filter(|s| s.sin_family == AF_INET) else { continue };
                let mask = u32::MAX.checked_shl(32 - x.OnLinkPrefixLength.min(32) as u32).unwrap_or(0);
                out.push(Card { name: a.FriendlyName.to_string().unwrap_or_default(), ip: u32::from_be(sa.sin_addr.S_un.S_addr).into(), mask: mask.into(), mac });
            }
        }
    }
    out
}

// ---------- how this computer is doing ----------
fn ticks(f: FILETIME) -> u64 { (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64 }
pub fn cpu_times() -> Option<(u64, u64)> {
    let (mut i, mut k, mut u) = Default::default();
    unsafe { GetSystemTimes(Some(&mut i), Some(&mut k), Some(&mut u)) }.ok()?;
    Some((ticks(i), ticks(k) + ticks(u)))
}
pub fn memory() -> (u64, u64) {
    let mut m = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    let _ = unsafe { GlobalMemoryStatusEx(&mut m) };
    (m.ullTotalPhys - m.ullAvailPhys, m.ullTotalPhys)
}
pub fn disk_space() -> Option<(u64, u64)> {
    let (mut free, mut total) = (0, 0);
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(home().as_path()), Some(&mut free), Some(&mut total), None) }.ok()?;
    Some((free, total))
}
pub fn uptime() -> u64 { unsafe { GetTickCount64() / 1000 } }
pub fn local(ms: u64) -> Local {
    let t = ms * 10_000 + 116_444_736_000_000_000;
    let (mut utc, mut o) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    unsafe {
        let _ = FileTimeToSystemTime(&FILETIME { dwLowDateTime: t as u32, dwHighDateTime: (t >> 32) as u32 }, &mut utc);
        if SystemTimeToTzSpecificLocalTime(None, &utc, &mut o).is_err() { o = utc }
    }
    Local { year: o.wYear.into(), month: o.wMonth.into(), day: o.wDay.into(), hour: o.wHour.into(), minute: o.wMinute.into() }
}

// ---------- screens ----------
pub fn screens() -> Vec<Screen> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        unsafe {
            let mut i = MONITORINFOEXW::default();
            i.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(m, (&raw mut i).cast()).as_bool() {
                let r = i.monitorInfo.rcMonitor;
                (*(list.0 as *mut Vec<Screen>)).push(Screen { id: text(&i.szDevice), label: String::new(), primary: i.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0, x: r.left, y: r.top, width: (r.right - r.left) as u32, height: (r.bottom - r.top) as u32 });
            }
        }
        true.into()
    }
    let mut list: Vec<Screen> = vec![];
    unsafe { let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&raw mut list as isize)); }
    let names = monitor_names();
    for s in &mut list { if let Some((_, n)) = names.iter().find(|n| n.0 == s.id) { s.label = n.clone() } }
    list
}
/// What each screen calls itself ("DELL U2723QE").
fn monitor_names() -> Vec<(String, String)> {
    unsafe {
        let (mut np, mut nm) = (0, 0);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm).is_err() { return vec![] }
        let (mut paths, mut modes) = (vec![DISPLAYCONFIG_PATH_INFO::default(); np as usize], vec![DISPLAYCONFIG_MODE_INFO::default(); nm as usize]);
        if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, paths.as_mut_ptr(), &mut nm, modes.as_mut_ptr(), None).is_err() { return vec![] }
        paths.iter().take(np as usize).filter_map(|p| {
            let mut s = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            s.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, size: size_of_val(&s) as u32, adapterId: p.sourceInfo.adapterId, id: p.sourceInfo.id };
            let mut t = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            t.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, size: size_of_val(&t) as u32, adapterId: p.targetInfo.adapterId, id: p.targetInfo.id };
            (DisplayConfigGetDeviceInfo(&mut s.header) == 0 && DisplayConfigGetDeviceInfo(&mut t.header) == 0).then(|| (text(&s.viewGdiDeviceName), text(&t.monitorFriendlyDeviceName)))
        }).collect()
    }
}
fn devmode() -> DEVMODEW { DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() } }
fn all_modes(id: &HSTRING) -> Vec<DEVMODEW> {
    (0..).map_while(|n| { let mut m = devmode(); unsafe { EnumDisplaySettingsExW(id, ENUM_DISPLAY_SETTINGS_MODE(n), &mut m, ENUM_DISPLAY_SETTINGS_FLAGS(0)) }.as_bool().then_some(m) }).filter(|m| m.dmBitsPerPel == 32).collect()
}
pub fn modes(s: &Screen) -> Option<Vec<Mode>> {
    let mut l: Vec<Mode> = all_modes(&HSTRING::from(&s.id)).iter().map(|m| Mode { width: m.dmPelsWidth, height: m.dmPelsHeight }).collect();
    l.sort_by_key(|m| (m.width, m.height));
    l.dedup();
    Some(l)
}
/// For now only: nothing is saved, so restarting the computer always brings the usual size back.
pub fn set_mode(id: &str, to: Mode) -> Result<(), String> {
    let name = HSTRING::from(id);
    let mut m = all_modes(&name).into_iter().filter(|m| (m.dmPelsWidth, m.dmPelsHeight) == (to.width, to.height)).max_by_key(|m| m.dmDisplayFrequency).ok_or("That screen doesn’t offer this size.")?;
    m.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | DM_BITSPERPEL;
    for how in [CDS_TEST, CDS_TYPE(0)] {
        let r = unsafe { ChangeDisplaySettingsExW(&name, Some(&m), None, how, None) };
        if r != DISP_CHANGE_SUCCESSFUL { return Err(format!("Windows refused this size ({}).", r.0)) }
    }
    Ok(())
}
pub fn reset_mode(id: &str) -> Result<(), String> {
    let r = unsafe { ChangeDisplaySettingsExW(&HSTRING::from(id), None, None, CDS_TYPE(0), None) };
    if r == DISP_CHANGE_SUCCESSFUL { Ok(()) } else { Err(format!("Windows answered {}", r.0)) }
}

/// The pointer's shape: a pixel without alpha but with colour turns what is under it around.
#[derive(Default)]
struct Pointer { px: Vec<u32>, w: usize, at: (i32, i32), shown: bool }

struct Dup { ctx: ID3D11DeviceContext, dup: IDXGIOutputDuplication, copy: ID3D11Texture2D, size: (u32, u32), pic: Vec<u8>, p: Pointer, drawn: Option<RECT>, base: Vec<u8> }
fn duplicate(s: &Screen) -> Result<Dup, String> {
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(e)?;
        for a in (0..).map_while(|i| factory.EnumAdapters1(i).ok()) {
            for o in (0..).map_while(|i| a.EnumOutputs(i).ok()) {
                let d = o.GetDesc().map_err(e)?;
                if text(&d.DeviceName) != s.id { continue }
                if !matches!(d.Rotation, DXGI_MODE_ROTATION_IDENTITY | DXGI_MODE_ROTATION_UNSPECIFIED) { return Err("this screen is turned on its side".into()) }
                let (mut dev, mut ctx) = (None, None);
                D3D11CreateDevice(&a, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).map_err(e)?;
                let (dev, ctx) = (dev.ok_or("no graphics device")?, ctx.ok_or("no graphics device")?);
                let dup = o.cast::<IDXGIOutput1>().map_err(e)?.DuplicateOutput(&dev).map_err(e)?;
                let f = dup.GetDesc().ModeDesc;
                if (f.Width, f.Height) != (s.width, s.height) { return Err("the screen's size just changed".into()) }
                let t = D3D11_TEXTURE2D_DESC { Width: s.width, Height: s.height, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0 };
                let mut copy = None;
                dev.CreateTexture2D(&t, None, Some(&mut copy)).map_err(e)?;
                // Until Windows draws this screen again (it doesn't while the monitor is off), the older way knows what is on it.
                let base = gdi(s).and_then(|mut g| { g.pointer = false; g.look(Duration::ZERO)?; Ok(std::mem::take(&mut g.last)) }).unwrap_or_else(|_| vec![0; s.width as usize * s.height as usize * 4]);
                return Ok(Dup { ctx, dup, copy: copy.ok_or("no room for the picture")?, size: (s.width, s.height), pic: base.clone(), p: Pointer::default(), drawn: None, base });
            }
        }
        Err("this screen isn't connected to a graphics card".into())
    }
}
impl Dup {
    fn pointer(&mut self, size: u32) -> windows::core::Result<()> {
        let mut raw = vec![0u8; size as usize];
        let (mut n, mut i) = (0, DXGI_OUTDUPL_POINTER_SHAPE_INFO::default());
        unsafe { self.dup.GetFramePointerShape(size, raw.as_mut_ptr().cast(), &mut n, &mut i)? };
        let (w, h, pitch) = (i.Width as usize, i.Height as usize, i.Pitch as usize);
        self.p.w = w;
        self.p.px = if i.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME.0 as u32 {
            let bit = |x: usize, y: usize| raw.get(y * pitch + x / 8).is_some_and(|b| b & (0x80 >> (x % 8)) != 0);
            (0..h / 2 * w).map(|k| { let (x, y) = (k % w, k / w); match (bit(x, y), bit(x, y + h / 2)) { (false, false) => 0xff00_0000, (false, true) => 0xffff_ffff, (true, false) => 0, (true, true) => 0x00ff_ffff } }).collect()
        } else {
            let masked = i.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR.0 as u32;
            (0..h * w).map(|k| {
                let at = k / w * pitch + k % w * 4;
                let v = raw.get(at..at + 4).map_or(0, |b| u32::from_le_bytes(b.try_into().unwrap()));
                if masked { return if v >> 24 == 0 { v | 0xff00_0000 } else { v & 0x00ff_ffff } }
                let a = v >> 24;
                (0..3).fold(a << 24, |o, c| o | ((v >> (8 * c) & 255) * a / 255) << (8 * c))
            }).collect()
        };
        Ok(())
    }
    /// Takes the clean picture (all of it, or the part under the old pointer) and draws the pointer on it.
    /// The clean picture is `base` until Windows has handed out a real one.
    fn compose(&mut self, all: bool) -> Result<(), String> {
        let (w, h) = (self.size.0 as i32, self.size.1 as i32);
        let area = if all { Some(RECT { left: 0, top: 0, right: w, bottom: h }) } else { self.drawn };
        if let Some(r) = area && !self.base.is_empty() {
            for y in r.top..r.bottom {
                let row = y as usize * w as usize * 4;
                let part = row + r.left as usize * 4..row + r.right as usize * 4;
                self.pic[part.clone()].copy_from_slice(&self.base[part]);
            }
        } else if let Some(r) = area {
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                self.ctx.Map(&self.copy, 0, D3D11_MAP_READ, 0, Some(&mut m)).map_err(e)?;
                let n = (r.right - r.left).max(0) as usize * 4;
                for y in r.top..r.bottom {
                    let to = (y as usize * w as usize + r.left as usize) * 4;
                    std::ptr::copy_nonoverlapping(m.pData.cast::<u8>().add(y as usize * m.RowPitch as usize + r.left as usize * 4), self.pic[to..to + n].as_mut_ptr(), n);
                }
                self.ctx.Unmap(&self.copy, 0);
            }
        }
        self.drawn = None;
        if self.p.shown && self.p.w > 0 {
            let at = self.p.at;
            draw_pointer(&mut self.pic, w as usize * 4, self.size, at, &self.p.px, self.p.w);
            let r = RECT { left: at.0.clamp(0, w), top: at.1.clamp(0, h), right: (at.0 + self.p.w as i32).clamp(0, w), bottom: (at.1 + (self.p.px.len() / self.p.w) as i32).clamp(0, h) };
            if r.right > r.left && r.bottom > r.top { self.drawn = Some(r) }
        }
        Ok(())
    }
}
impl Capture for Dup {
    fn look(&mut self, wait: Duration) -> Result<Got, String> {
        let (mut i, mut res) = (DXGI_OUTDUPL_FRAME_INFO::default(), None);
        let end = Instant::now() + wait;
        loop {
            let left = end.saturating_duration_since(Instant::now()).as_millis() as u32;
            match unsafe { self.dup.AcquireNextFrame(left, &mut i, &mut res) } {
                Err(x) if x.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(Got::Same),
                Err(x) => return Err(e(x)),
                Ok(()) => {}
            }
            let mut change = || -> windows::core::Result<(bool, bool)> {
                let mut moved = false;
                if i.LastMouseUpdateTime != 0 {
                    self.p.shown = i.PointerPosition.Visible.as_bool();
                    if self.p.shown { self.p.at = (i.PointerPosition.Position.x, i.PointerPosition.Position.y) }
                    moved = true;
                }
                if i.PointerShapeBufferSize > 0 { self.pointer(i.PointerShapeBufferSize)?; moved = true }
                // What comes first often carries no picture yet, only the pointer: all of it is black.
                let fresh = i.LastPresentTime != 0;
                if fresh && let Some(r) = &res { unsafe { self.ctx.CopyResource(&self.copy, &r.cast::<ID3D11Texture2D>()?) }; self.base = Vec::new() }
                Ok((fresh, moved))
            };
            let r = change();
            res = None;
            unsafe { let _ = self.dup.ReleaseFrame(); }
            let (fresh, moved) = r.map_err(e)?;
            if fresh || moved { self.compose(fresh)?; return Ok(Got::New) }
        }
    }
    fn view(&self) -> View<'_> { View { data: &self.pic, stride: self.size.0 as usize * 4, width: self.size.0, height: self.size.1 } }
}

/// The older way, for computers without a graphics driver (and screens turned on their side).
struct Gdi { screen: HDC, mem: HDC, bmp: HBITMAP, old: HGDIOBJ, bits: *mut u8, last: Vec<u8>, s: Screen, pointer: bool }
fn gdi(s: &Screen) -> Result<Gdi, String> {
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: s.width as i32, biHeight: -(s.height as i32), biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
        let mut bits = std::ptr::null_mut();
        let bmp = CreateDIBSection(Some(screen), &info, DIB_RGB_COLORS, &mut bits, None, 0).map_err(e)?;
        let old = SelectObject(mem, bmp.into());
        Ok(Gdi { screen, mem, bmp, old, bits: bits.cast(), last: vec![], s: s.clone(), pointer: true })
    }
}
impl Capture for Gdi {
    fn look(&mut self, wait: Duration) -> Result<Got, String> {
        let end = Instant::now() + wait;
        loop {
            let s = &self.s;
            unsafe {
                BitBlt(self.mem, 0, 0, s.width as i32, s.height as i32, Some(self.screen), s.x, s.y, SRCCOPY | CAPTUREBLT).map_err(e)?;
                let mut c = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
                if self.pointer && GetCursorInfo(&mut c).is_ok() && c.flags == CURSOR_SHOWING {
                    let mut i = ICONINFO::default();
                    if GetIconInfo(c.hCursor.into(), &mut i).is_ok() {
                        let _ = DrawIconEx(self.mem, c.ptScreenPos.x - s.x - i.xHotspot as i32, c.ptScreenPos.y - s.y - i.yHotspot as i32, c.hCursor.into(), 0, 0, 0, None, DI_NORMAL);
                        let _ = DeleteObject(i.hbmMask.into());
                        if !i.hbmColor.is_invalid() { let _ = DeleteObject(i.hbmColor.into()); }
                    }
                }
                let _ = GdiFlush();
                let now = std::slice::from_raw_parts(self.bits, s.width as usize * s.height as usize * 4);
                if self.last != now { self.last.clear(); self.last.extend_from_slice(now); return Ok(Got::New) }
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() { return Ok(Got::Same) }
            std::thread::sleep(left.min(Duration::from_millis(15)));
        }
    }
    fn view(&self) -> View<'_> { View { data: &self.last, stride: self.s.width as usize * 4, width: self.s.width, height: self.s.height } }
}
impl Drop for Gdi { fn drop(&mut self) { unsafe { SelectObject(self.mem, self.old); let _ = DeleteObject(self.bmp.into()); let _ = DeleteDC(self.mem); ReleaseDC(None, self.screen); } } }

pub fn capture(s: &Screen) -> Result<Box<dyn Capture>, String> {
    static SAID: Mutex<String> = Mutex::new(String::new());
    light_up();
    match duplicate(s) {
        Ok(d) => Ok(Box::new(d)),
        Err(e) => {
            let mut said = SAID.get();
            if *said != e { log!("The fast way to read the screen isn't available ({e}); using the older one"); *said = e }
            Ok(Box::new(gdi(s)?))
        }
    }
}

// ---------- mouse and keyboard ----------
/// The key's place on the keyboard (0xe0.. for the extra ones), or Windows' own number for the few keys that need it.
enum Code { Scan(u16), Vk(VIRTUAL_KEY) }
fn keycode(k: Key) -> Option<Code> {
    use Code::*;
    Some(match k {
        "Escape" => Scan(1), "Minus" => Scan(12), "Equal" => Scan(13), "Backspace" => Scan(14), "Tab" => Scan(15), "BracketLeft" => Scan(26), "BracketRight" => Scan(27), "Enter" => Scan(28), "ControlLeft" => Scan(29),
        "Semicolon" => Scan(39), "Quote" => Scan(40), "Backquote" => Scan(41), "ShiftLeft" => Scan(42), "Backslash" => Scan(43), "Comma" => Scan(51), "Period" => Scan(52), "Slash" => Scan(53), "ShiftRight" => Scan(54),
        "NumpadMultiply" => Scan(55), "AltLeft" => Scan(56), "Space" => Scan(57), "CapsLock" => Scan(58), "ScrollLock" => Scan(70), "Numpad7" => Scan(71), "Numpad8" => Scan(72), "Numpad9" => Scan(73), "NumpadSubtract" => Scan(74),
        "Numpad4" => Scan(75), "Numpad5" => Scan(76), "Numpad6" => Scan(77), "NumpadAdd" => Scan(78), "Numpad1" => Scan(79), "Numpad2" => Scan(80), "Numpad3" => Scan(81), "Numpad0" => Scan(82), "NumpadDecimal" => Scan(83),
        "IntlBackslash" => Scan(86), "F11" => Scan(87), "F12" => Scan(88), "NumpadEnter" => Scan(0xe01c), "ControlRight" => Scan(0xe01d), "NumpadDivide" => Scan(0xe035), "PrintScreen" => Scan(0xe037), "AltRight" => Scan(0xe038),
        "Home" => Scan(0xe047), "ArrowUp" => Scan(0xe048), "PageUp" => Scan(0xe049), "ArrowLeft" => Scan(0xe04b), "ArrowRight" => Scan(0xe04d), "End" => Scan(0xe04f), "ArrowDown" => Scan(0xe050), "PageDown" => Scan(0xe051),
        "Insert" => Scan(0xe052), "Delete" => Scan(0xe053), "MetaLeft" => Scan(0xe05b), "MetaRight" => Scan(0xe05c), "ContextMenu" => Scan(0xe05d),
        "NumLock" => Vk(VK_NUMLOCK), "Pause" => Vk(VK_PAUSE), "AudioVolumeMute" => Vk(VK_VOLUME_MUTE), "AudioVolumeDown" => Vk(VK_VOLUME_DOWN), "AudioVolumeUp" => Vk(VK_VOLUME_UP),
        "MediaTrackNext" => Vk(VK_MEDIA_NEXT_TRACK), "MediaTrackPrevious" => Vk(VK_MEDIA_PREV_TRACK), "MediaStop" => Vk(VK_MEDIA_STOP), "MediaPlayPause" => Vk(VK_MEDIA_PLAY_PAUSE),
        _ => {
            if let Some(d) = k.strip_prefix("Digit") { Scan(match d.parse::<u16>().ok()? { 0 => 11, n => n + 1 }) }
            else if let Some(l) = k.strip_prefix("Key") {
                let c = l.bytes().next()?;
                let row = |s: &str, from: u16| s.bytes().position(|b| b == c).map(|i| from + i as u16);
                Scan(row("QWERTYUIOP", 16).or(row("ASDFGHJKL", 30)).or(row("ZXCVBNM", 44))?)
            } else { match k.strip_prefix('F')?.parse::<u16>().ok()? { n @ 1..=10 => Scan(58 + n), n @ 13..=24 => Vk(VIRTUAL_KEY(VK_F13.0 + n - 13)), _ => return None } }
        }
    })
}
struct WinHands;
pub fn hands() -> Result<Box<dyn Hands>, String> { Ok(Box::new(WinHands)) }
fn send(i: &[INPUT]) { unsafe { SendInput(i, size_of::<INPUT>() as i32); } }
fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT { INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } } } }
fn keyboard(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT { INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } } }
impl Hands for WinHands {
    fn move_to(&mut self, x: i32, y: i32) {
        let m = |i| unsafe { GetSystemMetrics(i) } as i64;
        // In 65536ths of the whole desktop, rounded up so that Windows lands on exactly this pixel.
        let part = |v: i32, from: i64, size: i64| (((v as i64 - from) * 65536 + size - 1) / size.max(1)) as i32;
        send(&[mouse(part(x, m(SM_XVIRTUALSCREEN), m(SM_CXVIRTUALSCREEN)), part(y, m(SM_YVIRTUALSCREEN), m(SM_CYVIRTUALSCREEN)), 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)]);
    }
    fn button(&mut self, b: Button, down: bool) {
        // Windows can have the buttons swapped (for left-handed people); what is sent here is the physical one.
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
        let b = match b { Button::Left if swapped => Button::Right, Button::Right if swapped => Button::Left, b => b };
        send(&[mouse(0, 0, 0, match (b, down) {
            (Button::Left, true) => MOUSEEVENTF_LEFTDOWN, (Button::Left, false) => MOUSEEVENTF_LEFTUP, (Button::Right, true) => MOUSEEVENTF_RIGHTDOWN, (Button::Right, false) => MOUSEEVENTF_RIGHTUP,
            (Button::Middle, true) => MOUSEEVENTF_MIDDLEDOWN, (Button::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        })]);
    }
    fn scroll(&mut self, dx: i32, dy: i32) {
        if dy != 0 { send(&[mouse(0, 0, -dy * WHEEL_DELTA as i32, MOUSEEVENTF_WHEEL)]) }
        if dx != 0 { send(&[mouse(0, 0, dx * WHEEL_DELTA as i32, MOUSEEVENTF_HWHEEL)]) }
    }
    fn key(&mut self, k: Key, down: bool) -> bool {
        let up = if down { KEYBD_EVENT_FLAGS(0) } else { KEYEVENTF_KEYUP };
        match keycode(k) {
            Some(Code::Scan(s)) => send(&[keyboard(VIRTUAL_KEY(0), s & 0xff, KEYEVENTF_SCANCODE | up | if s > 0xff { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) })]),
            Some(Code::Vk(v)) => send(&[keyboard(v, unsafe { MapVirtualKeyW(v.0 as u32, MAPVK_VK_TO_VSC) } as u16, up)]),
            None => return false,
        }
        true
    }
    fn text(&mut self, t: &str) {
        let all: Vec<INPUT> = t.encode_utf16().flat_map(|u| [keyboard(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE), keyboard(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]).collect();
        for part in all.chunks(200) { send(part) }
    }
}
pub fn clipboard_stamp() -> Option<u32> { Some(unsafe { GetClipboardSequenceNumber() }) }

// ---------- the desktop ----------
pub fn lock_screen() { if let Err(e) = unsafe { LockWorkStation() } { log!("Lock: {e}") } }
fn shell(file: &str, args: Option<&str>) {
    let args = args.map(HSTRING::from);
    unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(file), args.as_ref().map_or(PCWSTR::null(), |a| PCWSTR(a.as_ptr())), None, SW_SHOWNORMAL); }
}
pub fn open_url(url: &str) { if url.starts_with("https://") { shell(url, None) } }
pub fn open_folder(p: &Path) { shell(&p.to_string_lossy(), None) }
pub fn pick_files(device: &str) -> Option<Vec<PathBuf>> {
    let title = format!("Send files to {device}");
    // Ghost has no window of its own in this process, so Windows would open the question behind the others.
    let t = HSTRING::from(&title);
    std::thread::spawn(move || for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(100));
        unsafe {
            let Ok(h) = FindWindowW(None, &t) else { continue };
            send(&[keyboard(VK_MENU, 0, KEYBD_EVENT_FLAGS(0)), keyboard(VK_MENU, 0, KEYEVENTF_KEYUP)]);
            let _ = SetForegroundWindow(h);
            return;
        }
    });
    Some(rfd::FileDialog::new().set_title(title).set_directory(home()).pick_files().unwrap_or_default())
}
/// `show`: a file to show when the message is clicked; otherwise Ghost's window opens.
pub fn notify(title: &str, body: &str, show: Option<&Path>) {
    use tauri_winrt_notification::Toast;
    let file = show.map(|p| p.to_string_lossy().into_owned());
    let t = Toast::new(APP_ID).title(title).text1(body).on_activated(move |_| {
        match &file { Some(f) => shell("explorer.exe", Some(&format!("/select,\"{f}\""))), None => { let _ = super::start_self(&[]); } }
        Ok(())
    });
    if let Err(e) = t.show() { log!("Notification: {e}") }
}
/// Windows shows notifications only from programs it knows by name.
fn introduce() {
    let key = HSTRING::from(format!("Software\\Classes\\AppUserModelId\\{APP_ID}"));
    let set = |name: PCWSTR, v: &str| {
        let v: Vec<u16> = v.encode_utf16().chain([0]).collect();
        unsafe { let _ = RegSetKeyValueW(HKEY_CURRENT_USER, &key, name, REG_SZ.0, Some(v.as_ptr().cast()), v.len() as u32 * 2); }
    };
    set(w!("DisplayName"), "Ghost");
    if let Some(i) = std::env::current_exe().ok().map(|p| p.with_file_name("icon.png")).filter(|p| p.exists()) { set(w!("IconUri"), &i.to_string_lossy()) }
}

/// Switches on monitors that went dark by themselves. Asking to keep them on (below) doesn't do that,
/// and while they are off Windows draws nothing new: the picture would be black or stand still.
fn light_up() { unsafe { SetThreadExecutionState(ES_DISPLAY_REQUIRED); } }
static AWAKE: Mutex<(isize, bool, bool)> = Mutex::new((0, false, false));
pub fn keep_awake(system: bool, screen: bool) {
    if screen { light_up() }
    let mut a = AWAKE.get();
    unsafe {
        if a.0 == 0 {
            if !system && !screen { return }
            let mut why: Vec<u16> = "Ghost is sharing this PC\0".encode_utf16().collect();
            let c = REASON_CONTEXT { Version: 0, Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING, Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(why.as_mut_ptr()) } };
            match PowerCreateRequest(&c) { Ok(h) => a.0 = h.0 as isize, Err(e) => return log!("Keeping this PC awake failed: {e}") }
        }
        let h = HANDLE(a.0 as *mut _);
        for (want, have, kind) in [(system, a.1, PowerRequestSystemRequired), (screen, a.2, PowerRequestDisplayRequired)] {
            if want != have { let _ = if want { PowerSetRequest(h, kind) } else { PowerClearRequest(h, kind) }; }
        }
    }
    (a.1, a.2) = (system, screen);
}

/// Keeps a text so that only this Windows account on this computer can read it back.
pub const HAS_SPEAKER: bool = true;
pub fn protect(secret: &[u8]) -> Option<Vec<u8>> { crypt(secret, true) }
pub fn unprotect(kept: &[u8]) -> Option<Vec<u8>> { crypt(kept, false) }
fn crypt(v: &[u8], lock: bool) -> Option<Vec<u8>> {
    let (from, mut to) = (CRYPT_INTEGER_BLOB { cbData: v.len() as u32, pbData: v.as_ptr().cast_mut() }, CRYPT_INTEGER_BLOB::default());
    unsafe {
        if lock { CryptProtectData(&from, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut to).ok()? } else { CryptUnprotectData(&from, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut to).ok()? }
        let out = std::slice::from_raw_parts(to.pbData, to.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(to.pbData.cast())));
        Some(out)
    }
}
/// True when animations are switched off in Windows' settings.
pub fn reduced_motion() -> bool {
    let mut on = BOOL(1);
    let _ = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, Some((&raw mut on).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    !on.as_bool()
}

// ---------- keys Windows keeps for itself ----------
/// The Windows key, Alt+Tab and their like, caught for the computer on screen.
struct Caught { until: Option<Instant>, keys: Vec<(&'static str, bool)>, down: Vec<u32>, wake: Option<eframe::egui::Context>, thread: bool }
static CAUGHT: Mutex<Caught> = Mutex::new(Caught { until: None, keys: vec![], down: vec![], wake: None, thread: false });
unsafe extern "system" fn on_key(n: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if n == HC_ACTION as i32 {
        let k = unsafe { &*(lp.0 as *const KBDLLHOOKSTRUCT) };
        let down = matches!(wp.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        let held = |v: VIRTUAL_KEY| unsafe { GetAsyncKeyState(v.0 as i32) } < 0;
        let (alt, ctrl) = (k.flags.0 & LLKHF_ALTDOWN.0 != 0 || held(VK_MENU), held(VK_CONTROL));
        let code = match VIRTUAL_KEY(k.vkCode as u16) { VK_LWIN => Some("MetaLeft"), VK_RWIN => Some("MetaRight"), VK_TAB if alt => Some("Tab"), VK_ESCAPE if alt || ctrl => Some("Escape"), VK_F4 if alt => Some("F4"), VK_SPACE if alt => Some("Space"), _ => None };
        let mut c = CAUGHT.get();
        let ours = c.down.contains(&k.vkCode);
        // Only while the window keeps asking for it: should Ghost ever hang, Windows gets its keys back at once.
        if !ours && down && code.is_some() && c.until.is_some_and(|t| t > Instant::now()) { c.down.push(k.vkCode) } else if !ours { drop(c); return unsafe { CallNextHookEx(None, n, wp, lp) } }
        let code = code.unwrap_or(match VIRTUAL_KEY(k.vkCode as u16) { VK_TAB => "Tab", VK_ESCAPE => "Escape", VK_F4 => "F4", _ => "Space" });
        if !down { c.down.retain(|d| *d != k.vkCode) }
        c.keys.push((code, down));
        if let Some(w) = &c.wake { w.request_repaint() }
        return LRESULT(1);
    }
    unsafe { CallNextHookEx(None, n, wp, lp) }
}
/// Call it again and again while the keys should be caught. Ctrl+Alt+Del always stays with Windows.
pub fn catch_keys(on: Option<&eframe::egui::Context>) {
    let mut c = CAUGHT.get();
    c.until = on.map(|_| Instant::now() + Duration::from_millis(1500));
    let Some(ctx) = on else { return };
    if c.wake.is_none() { c.wake = Some(ctx.clone()) }
    if std::mem::replace(&mut c.thread, true) { return }
    std::thread::spawn(|| unsafe {
        if let Err(e) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), None, 0) { log!("The Windows key stays here: {e}"); return }
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).0 > 0 { DispatchMessageW(&m); }
    });
}
pub fn caught_keys() -> Vec<(&'static str, bool)> { std::mem::take(&mut CAUGHT.get().keys) }
pub const CATCHES_KEYS: bool = true;

// ---------- the icon by the clock, and what Windows tells programs ----------
const CHANGED: u32 = WM_APP + 1;
static WINDOW: AtomicIsize = AtomicIsize::new(0);
struct Desk { hub: Arc<Hub>, icon: Option<TrayIcon>, shown: Option<crate::host::Tray> }
thread_local! { static DESK: RefCell<Option<Desk>> = const { RefCell::new(None) } }
fn hub() -> Option<Arc<Hub>> { DESK.with(|d| d.borrow().as_ref().map(|d| d.hub.clone())) }

fn picture(look: Look) -> Option<Icon> { let (w, h, px) = tray_picture(look); Icon::from_rgba(px, w, h).ok() }
fn show_tray() {
    DESK.with(|d| {
        let mut d = d.borrow_mut();
        let Some(d) = d.as_mut() else { return };
        let t = d.hub.tray();
        if d.shown.as_ref() == Some(&t) { return }
        let m = Menu::new();
        let _ = m.append_items(&[&MenuItem::new(&t.title, false, None), &PredefinedMenuItem::separator()]);
        for i in t.menu() { let _ = match i { None => m.append(&PredefinedMenuItem::separator()), Some((label, p)) => m.append(&MenuItem::with_id(MenuId::new(format!("{p:?}")), label, true, None)) }; }
        match &d.icon {
            Some(i) => { i.set_menu(Some(Box::new(m))); let _ = i.set_tooltip(Some(format!("Ghost: {}", t.title))); if d.shown.as_ref().map(|s| s.look) != Some(t.look) { let _ = i.set_icon(picture(t.look)); } }
            None => {
                let mut b = TrayIconBuilder::new().with_menu(Box::new(m)).with_menu_on_left_click(false).with_tooltip(format!("Ghost: {}", t.title));
                if let Some(p) = picture(t.look) { b = b.with_icon(p) }
                d.icon = b.build().map_err(|e| log!("No icon by the clock: {e}")).ok();
            }
        }
        d.shown = Some(t);
    });
}
unsafe extern "system" fn on_message(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let tell = |p: Power| if let Some(h) = hub() { h.power(p) };
    match msg {
        CHANGED => show_tray(),
        WM_CLOSE => { if let Some(h) = hub() { h.quit() } return LRESULT(0) }
        WM_DISPLAYCHANGE => if let Some(h) = hub() { std::thread::spawn(move || h.displays_changed()); },
        WM_POWERBROADCAST => match wp.0 as u32 { PBT_APMSUSPEND => tell(Power::Sleep), PBT_APMRESUMEAUTOMATIC => tell(Power::Awake), _ => {} },
        WM_WTSSESSION_CHANGE => match wp.0 as u32 { WTS_SESSION_LOCK => tell(Power::Locked), WTS_SESSION_UNLOCK => tell(Power::Unlocked), _ => {} },
        WM_ENDSESSION if wp.0 != 0 => { tell(Power::Shutdown); std::thread::sleep(Duration::from_millis(200)) }
        _ => return unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
    if msg == WM_POWERBROADCAST { LRESULT(1) } else { LRESULT(0) }
}
pub fn main_loop(hub: &Arc<Hub>) {
    DESK.with(|d| *d.borrow_mut() = Some(Desk { hub: hub.clone(), icon: None, shown: None }));
    if is_installed() && !crate::util::testing() { introduce() }
    unsafe {
        let class = WNDCLASSW { lpfnWndProc: Some(on_message), lpszClassName: w!("GhostHost"), ..Default::default() };
        RegisterClassW(&class);
        match CreateWindowExW(WINDOW_EX_STYLE(0), w!("GhostHost"), w!("Ghost in the background"), WS_OVERLAPPED, 0, 0, 0, 0, None, None, None, None) {
            Ok(h) => { WINDOW.store(h.0 as isize, SeqCst); let _ = WTSRegisterSessionNotification(h, NOTIFY_FOR_THIS_SESSION); }
            Err(e) => log!("Windows won't tell Ghost about sleep and locking: {e}"),
        }
    }
    let h = hub.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |ev: MenuEvent| {
        let all = [Pick::Open, Pick::Pause, Pick::Resume, Pick::Update, Pick::Disconnect, Pick::Release, Pick::Quit];
        if let Some(p) = all.into_iter().find(|p| ev.id.0 == format!("{p:?}")) { h.picked(p) }
    })));
    let h = hub.clone();
    TrayIconEvent::set_event_handler(Some(move |ev| if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { h.picked(Pick::Open) }));
    show_tray();
    let h = hub.clone();
    std::thread::spawn(move || { let mut rx = h.watch(); while h.wait_changed(&mut rx) { tell_window(CHANGED) } });
    unsafe {
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).0 > 0 { let _ = TranslateMessage(&m); DispatchMessageW(&m); }
    }
    DESK.with(|d| if let Some(d) = d.borrow_mut().as_mut() { d.icon = None });
    loop { std::thread::park() }      // quit() ends the program
}
fn tell_window(msg: u32) {
    let h = WINDOW.load(SeqCst);
    if h != 0 { unsafe { let _ = PostMessageW(Some(HWND(h as *mut _)), msg, WPARAM(0), LPARAM(0)); } }
}
/// Takes the icon away; Windows would otherwise keep showing it until the mouse passes over it.
pub fn goodbye() {
    tell_window(WM_QUIT);
}
