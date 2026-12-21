# Nookdeck Windows helper: one long-lived PowerShell (5.1) process. Reads one JSON request per line on stdin,
# writes one JSON reply per line on stdout: {"id":N,"ok":true,"result":...} or {"id":N,"ok":false,"error":"..."}.
# Requests only ever carry plain data (never code); every command below is fixed.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName PresentationCore

Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
namespace PD {
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p);
    int GetChannelCount(out uint n);
    int SetMasterVolumeLevel(float l, ref Guid c); int SetMasterVolumeLevelScalar(float l, ref Guid c);
    int GetMasterVolumeLevel(out float l); int GetMasterVolumeLevelScalar(out float l);
    int SetChannelVolumeLevel(uint ch, float l, ref Guid c); int SetChannelVolumeLevelScalar(uint ch, float l, ref Guid c);
    int GetChannelVolumeLevel(uint ch, out float l); int GetChannelVolumeLevelScalar(uint ch, out float l);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid c); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Sequential)] struct PROPVARIANT { public ushort vt, r1, r2, r3; public IntPtr p1, p2; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint c);
    int GetAt(uint i, out PROPERTYKEY k);
    int GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    int OpenPropertyStore(int access, out IPropertyStore props);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out uint state);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    int GetCount(out uint c);
    int Item(uint i, out IMMDevice dev);
  }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { int EnumAudioEndpoints(int f, int s, out IMMDeviceCollection d); int GetDefaultAudioEndpoint(int f, int r, out IMMDevice d); }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom {}
  [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    int GetMixFormat(string id, out IntPtr p);
    int GetDeviceFormat(string id, int def, out IntPtr p);
    int ResetDeviceFormat(string id);
    int SetDeviceFormat(string id, IntPtr a, IntPtr b);
    int GetProcessingPeriod(string id, int def, out long a, out long b);
    int SetProcessingPeriod(string id, ref long a);
    int GetShareMode(string id, IntPtr m);
    int SetShareMode(string id, IntPtr m);
    int GetPropertyValue(string id, ref PROPERTYKEY k, out PROPVARIANT v);
    int SetPropertyValue(string id, ref PROPERTYKEY k, ref PROPVARIANT v);
    int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
    int SetEndpointVisibility(string id, [MarshalAs(UnmanagedType.Bool)] bool visible);
  }
  [ComImport, Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")] class PolicyConfigClientCom {}

  public static class AudioDevices {
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT p);
    static readonly PROPERTYKEY PKEY_FriendlyName = new PROPERTYKEY { fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 };

    static string FriendlyName(IMMDevice dev) {
      try {
        IPropertyStore store;
        if (dev.OpenPropertyStore(0, out store) != 0 || store == null) return "";
        PROPERTYKEY k = PKEY_FriendlyName;
        PROPVARIANT v;
        if (store.GetValue(ref k, out v) != 0) return "";
        try { return v.vt == 31 && v.p1 != IntPtr.Zero ? (Marshal.PtrToStringUni(v.p1) ?? "") : ""; }
        finally { PropVariantClear(ref v); }
      } catch { return ""; }
    }

    static void Collect(IMMDeviceEnumerator e, int flow, string kind, List<string> rows) {
      string defId = "";
      try { IMMDevice def; if (e.GetDefaultAudioEndpoint(flow, 0, out def) == 0 && def != null) def.GetId(out defId); } catch { }
      IMMDeviceCollection col;
      if (e.EnumAudioEndpoints(flow, 1 /* ACTIVE */, out col) != 0 || col == null) return;
      uint n;
      if (col.GetCount(out n) != 0) return;
      for (uint i = 0; i < n; i++) {
        IMMDevice dev;
        if (col.Item(i, out dev) != 0 || dev == null) continue;
        string id;
        if (dev.GetId(out id) != 0 || string.IsNullOrEmpty(id)) continue;
        string name = FriendlyName(dev);
        if (string.IsNullOrEmpty(name)) name = id;
        string isDef = string.Equals(id, defId, StringComparison.OrdinalIgnoreCase) ? "1" : "0";
        rows.Add(kind + "|" + isDef + "|" + id + "|" + name);
      }
    }

    public static string[] List() {
      var rows = new List<string>();
      var e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      Collect(e, 0 /* eRender */, "output", rows);
      Collect(e, 1 /* eCapture */, "input", rows);
      return rows.ToArray();
    }

    public static void SetDefault(string id) {
      if (string.IsNullOrEmpty(id)) throw new ArgumentException("audio device id is required");
      var cfg = (IPolicyConfig)(new PolicyConfigClientCom());
      Marshal.ThrowExceptionForHR(cfg.SetDefaultEndpoint(id, 0));
      try { cfg.SetDefaultEndpoint(id, 1); } catch { }
      try { cfg.SetDefaultEndpoint(id, 2); } catch { }
    }
  }

  public static class Audio {
    // 0x80070490 (ELEMENT_NOT_FOUND) = no default playback device (a server, a CI runner, an unplugged headset)
    public static bool Available() {
      try { var e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom()); IMMDevice d; return e.GetDefaultAudioEndpoint(0, 1, out d) == 0 && d != null; }
      catch { return false; }
    }
    static IAudioEndpointVolume Ep() {
      var e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
      Guid g = typeof(IAudioEndpointVolume).GUID; object o;
      Marshal.ThrowExceptionForHR(d.Activate(ref g, 23, IntPtr.Zero, out o));
      return (IAudioEndpointVolume)o;
    }
    public static float GetLevel() { float l; Ep().GetMasterVolumeLevelScalar(out l); return l; }
    public static bool GetMute() { bool m; Ep().GetMute(out m); return m; }
    public static void SetLevel(float l) { Guid g = Guid.Empty; Ep().SetMasterVolumeLevelScalar(l, ref g); }
    public static void SetMute(bool m) { Guid g = Guid.Empty; Ep().SetMute(m, ref g); }
  }

  // The default recording device (the Mic button and On Air). Apps record from the "console" default or the
  // "communications" default (Teams, Zoom); both are muted so every app gets silence.
  public static class Mic {
    static IAudioEndpointVolume Of(int role) {
      var e = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      IMMDevice d; if (e.GetDefaultAudioEndpoint(1, role, out d) != 0 || d == null) return null;
      Guid g = typeof(IAudioEndpointVolume).GUID; object o;
      if (d.Activate(ref g, 23, IntPtr.Zero, out o) != 0) return null;
      return (IAudioEndpointVolume)o;
    }
    public static bool Available() { try { return Of(0) != null; } catch { return false; } }
    public static bool GetMute() { bool m; Of(0).GetMute(out m); return m; }
    public static float GetLevel() { float l; Of(0).GetMasterVolumeLevelScalar(out l); return l; }
    public static void SetMute(bool m) {
      Guid g = Guid.Empty;
      Marshal.ThrowExceptionForHR(Of(0).SetMute(m, ref g));
      try { var c = Of(2); if (c != null) c.SetMute(m, ref g); } catch { }
    }
  }

  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public short bmPlanes, bmBitsPixel; public IntPtr bmBits; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct DIBSECTION { public BITMAP dsBm; public BITMAPINFOHEADER dsBmih; public int dsBitfields0, dsBitfields1, dsBitfields2; public IntPtr dshSection; public int dsOffset; }
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { int GetImage(SIZE size, int flags, out IntPtr phbm); }

  // Top-level windows and focus: a program started by a background process does not get the foreground by itself, and
  // SendInput goes to whatever window has it, so "open" must hand the focus to the new window before the next step types.
  public static class Win {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool f);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

    // "hwnd|pid|title" for every visible, titled, uncloaked, non-tool top-level window
    public static string[] List() {
      List<string> r = new List<string>();
      EnumWindows(delegate (IntPtr h, IntPtr l) {
        if (!IsWindowVisible(h)) return true;
        if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
        int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
        int n = GetWindowTextLength(h); if (n <= 0) return true;
        StringBuilder sb = new StringBuilder(n + 1); GetWindowText(h, sb, n + 1);
        uint pid; GetWindowThreadProcessId(h, out pid);
        r.Add(h.ToInt64() + "|" + pid + "|" + sb.ToString());
        return true;
      }, IntPtr.Zero);
      return r.ToArray();
    }
    public static long Foreground() { return GetForegroundWindow().ToInt64(); }
    // "pid|title" of the foreground window (the Camera button picks the meeting app from it)
    public static string FrontInfo() {
      IntPtr h = GetForegroundWindow(); if (h == IntPtr.Zero) return "";
      uint pid; GetWindowThreadProcessId(h, out pid);
      int n = GetWindowTextLength(h); StringBuilder sb = new StringBuilder(Math.Max(n, 0) + 1); if (n > 0) GetWindowText(h, sb, n + 1);
      return pid + "|" + sb.ToString();
    }
    public static bool Focus(long hwnd) {
      IntPtr h = new IntPtr(hwnd);
      if (IsIconic(h)) ShowWindow(h, 9);
      keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); // a pressed key lets this process take the foreground
      uint pid; uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      uint me = GetCurrentThreadId();
      bool attached = fg != 0 && fg != me && AttachThreadInput(me, fg, true);
      try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, fg, false); }
      return GetForegroundWindow() == h;
    }
  }
  public static class Shell {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr bc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory f);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
    [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int n, ref BITMAP b);
    [DllImport("gdi32.dll", EntryPoint = "GetObject")] static extern int GetDib(IntPtr h, int n, ref DIBSECTION d);

    // PNG bytes of the icon the shell shows for an item (an app in shell:AppsFolder, or a file path), px by px, keeping alpha.
    public static byte[] IconPng(string parsingName, int px) {
      Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
      IShellItemImageFactory f; SHCreateItemFromParsingName(parsingName, IntPtr.Zero, ref iid, out f);
      IntPtr h; SIZE s; s.cx = px; s.cy = px;
      Marshal.ThrowExceptionForHR(f.GetImage(s, 4 /* ICONONLY */ | 1 /* BIGGERSIZEOK */, out h));
      try {
        BITMAP b = new BITMAP(); GetObject(h, Marshal.SizeOf(typeof(BITMAP)), ref b);
        // The shell hands back a DIB section, normally bottom-up (positive biHeight): its first row in memory is the
        // bottom of the picture. Read it from the last row with a negative stride so the icon is not upside down.
        DIBSECTION d = new DIBSECTION();
        bool bottomUp = GetDib(h, Marshal.SizeOf(typeof(DIBSECTION)), ref d) == Marshal.SizeOf(typeof(DIBSECTION)) ? d.dsBmih.biHeight > 0 : true;
        IntPtr scan0 = bottomUp ? new IntPtr(b.bmBits.ToInt64() + (long)b.bmWidthBytes * (b.bmHeight - 1)) : b.bmBits;
        int stride = bottomUp ? -b.bmWidthBytes : b.bmWidthBytes;
        using (Bitmap src = new Bitmap(b.bmWidth, b.bmHeight, stride, PixelFormat.Format32bppArgb, scan0))
        using (Bitmap dst = new Bitmap(px, px, PixelFormat.Format32bppArgb))
        using (Graphics g = Graphics.FromImage(dst)) {
          g.Clear(Color.Transparent);
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(src, 0, 0, px, px);
          using (MemoryStream ms = new MemoryStream()) { dst.Save(ms, ImageFormat.Png); return ms.ToArray(); }
        }
      } finally { DeleteObject(h); }
    }
  }

  // External monitor brightness via DDC/CI (dxva2.dll).
  public static class Ddc {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct PHYSICAL_MONITOR {
      public IntPtr hPhysicalMonitor;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
      public string szPhysicalMonitorDescription;
    }
    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, IntPtr lprcMonitor, IntPtr dwData);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, out uint pdwNumberOfPhysicalMonitors);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, uint dwPhysicalMonitorArraySize, [Out] PHYSICAL_MONITOR[] pPhysicalMonitorArray);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool DestroyPhysicalMonitors(uint dwPhysicalMonitorArraySize, PHYSICAL_MONITOR[] pPhysicalMonitorArray);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetMonitorBrightness(IntPtr hMonitor, out uint pdwMinimumBrightness, out uint pdwCurrentBrightness, out uint pdwMaximumBrightness);
    [DllImport("dxva2.dll", SetLastError = true)] static extern bool SetMonitorBrightness(IntPtr hMonitor, uint dwNewBrightness);

    public static string[] List() {
      var list = new List<string>();
      int idx = 0;
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data) {
        uint count = 0;
        if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hMon, out count) || count == 0) return true;
        var arr = new PHYSICAL_MONITOR[count];
        if (!GetPhysicalMonitorsFromHMONITOR(hMon, count, arr)) return true;
        try {
          for (uint i = 0; i < count; i++) {
            uint mn = 0, cur = 0, mx = 0;
            if (GetMonitorBrightness(arr[i].hPhysicalMonitor, out mn, out cur, out mx) && mx > mn) {
              int pct = (int)Math.Round(((double)(cur - mn) / (double)(mx - mn)) * 100.0);
              string desc = string.IsNullOrWhiteSpace(arr[i].szPhysicalMonitorDescription) ? ("Monitor " + (idx + 1)) : arr[i].szPhysicalMonitorDescription.Trim();
              list.Add(idx + "|" + pct + "|" + desc.Replace("|", " "));
            }
            idx++;
          }
        } finally { DestroyPhysicalMonitors(count, arr); }
        return true;
      }, IntPtr.Zero);
      return list.ToArray();
    }

    public static bool Set(int targetIdx, int pct) {
      int idx = 0;
      bool done = false;
      int clamped = Math.Max(0, Math.Min(100, pct));
      EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data) {
        uint count = 0;
        if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hMon, out count) || count == 0) return true;
        var arr = new PHYSICAL_MONITOR[count];
        if (!GetPhysicalMonitorsFromHMONITOR(hMon, count, arr)) return true;
        try {
          for (uint i = 0; i < count; i++) {
            if (idx == targetIdx) {
              uint mn = 0, cur = 0, mx = 0;
              if (GetMonitorBrightness(arr[i].hPhysicalMonitor, out mn, out cur, out mx) && mx > mn) {
                uint val = mn + (uint)Math.Round(((double)clamped / 100.0) * (double)(mx - mn));
                done = SetMonitorBrightness(arr[i].hPhysicalMonitor, val);
              }
            }
            idx++;
          }
        } finally { DestroyPhysicalMonitors(count, arr); }
        return !done;
      }, IntPtr.Zero);
      return done;
    }
  }
}
"@ -ReferencedAssemblies System.Drawing

# ---- WinRT (GlobalSystemMediaTransportControls) ----
$script:winrt = $false
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamReference, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  $script:winrt = $true
} catch { }

function Await($op, $type) {
  $t = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  try { if (-not $t.Wait(6000)) { throw 'timed out' } } catch [System.AggregateException] { throw $_.Exception.InnerException }
  $t.Result
}
function Get-Session {
  if (-not $script:winrt) { throw 'media session API is not available' }
  if (-not $script:mgr) { $script:mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]) }
  $script:mgr.GetCurrentSession()
}
$propsType = $null
if ($script:winrt) { $propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties] }

function Cmd-MediaRead {
  $s = Get-Session
  if (-not $s) { return $null }
  $p = Await ($s.TryGetMediaPropertiesAsync()) $propsType
  $pb = $s.GetPlaybackInfo(); $tl = $s.GetTimelineProperties()
  $status = $pb.PlaybackStatus.ToString()
  if ($status -eq 'Closed' -or (-not $p.Title -and -not $p.Artist)) { return $null }
  $pos = $tl.Position.TotalSeconds
  if ($status -eq 'Playing') { $pos += [Math]::Max(0, ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalSeconds) }
  $dur = $tl.EndTime.TotalSeconds - $tl.StartTime.TotalSeconds
  if ($dur -gt 0 -and $pos -gt $dur) { $pos = $dur }
  @{ app = $s.SourceAppUserModelId; title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
     playing = ($status -eq 'Playing'); position = [Math]::Round($pos, 1); duration = [Math]::Round([Math]::Max(0, $dur), 1) }
}

function Cmd-MediaArtwork($a) {
  $s = Get-Session
  if (-not $s) { return $null }
  $p = Await ($s.TryGetMediaPropertiesAsync()) $propsType
  if (-not $p.Thumbnail) { return $null }
  $rs = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($rs)
  $img = [System.Drawing.Image]::FromStream($stream)
  $max = [int]$a.max
  $r = [Math]::Min(1.0, $max / [double][Math]::Max($img.Width, $img.Height))
  $w = [Math]::Max(1, [int]($img.Width * $r)); $h = [Math]::Max(1, [int]($img.Height * $r))
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $w, $h); $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $img.Dispose(); $bmp.Dispose(); $stream.Dispose()
  'data:image/jpeg;base64,' + [Convert]::ToBase64String($ms.ToArray())
}

function Cmd-MediaControl($a) {
  $s = Get-Session
  if (-not $s) { return $false }
  switch ($a.op) {
    'play' { $null = Await ($s.TryPlayAsync()) ([bool]) }
    'playpause' { $null = Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
    'next' { $null = Await ($s.TrySkipNextAsync()) ([bool]) }
    'previous' { $null = Await ($s.TrySkipPreviousAsync()) ([bool]) }
    default { throw 'unknown media op' }
  }
  $true
}

function Cmd-MediaSeek($a) {
  $s = Get-Session
  if (-not $s) { return $false }
  $tl = $s.GetTimelineProperties()
  $pb = $s.GetPlaybackInfo()
  $pos = $tl.Position.TotalSeconds
  if ($pb.PlaybackStatus.ToString() -eq 'Playing') {
    $pos += [Math]::Max(0, ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalSeconds)
  }
  $target = [Math]::Max(0.0, $pos + [double]$a.delta)
  $dur = $tl.EndTime.TotalSeconds - $tl.StartTime.TotalSeconds
  if ($dur -gt 0 -and $target -gt $dur) { $target = $dur }
  $ticks = [int64][Math]::Round(($tl.StartTime.TotalSeconds + $target) * 10000000)
  $null = Await ($s.TryChangePlaybackPositionAsync($ticks)) ([bool])
  $true
}

function Cmd-VolumeGet {
  if (-not [PD.Audio]::Available()) { return $null }  # no audio device: the agent reports "unknown", never an error
  try { @{ level = [int][Math]::Round([PD.Audio]::GetLevel() * 100); muted = [PD.Audio]::GetMute() } } catch { $null }
}
function Cmd-VolumeSet($a) {
  if (-not [PD.Audio]::Available()) { throw "no audio device" }
  if ($null -ne $a.level) { [PD.Audio]::SetLevel([float]([Math]::Max(0, [Math]::Min(100, [double]$a.level)) / 100.0)) }
  if ($null -ne $a.muted) { [PD.Audio]::SetMute([bool]$a.muted) }
  $true
}

# On Air (FR-6): an app with LastUsedTimeStop = 0 under the consent store uses the mic or camera now. Packaged apps are
# keys named by package family; desktop apps are under NonPackaged with the exe path written with # for \.
function Cmd-CapInUse($cap) {
  $root = "HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$cap"
  $apps = @()
  if (-not (Test-Path $root)) { return , $apps }
  $keys = @(Get-ChildItem $root -ErrorAction SilentlyContinue)
  $np = Join-Path $root "NonPackaged"
  if (Test-Path $np) { $keys += @(Get-ChildItem $np -ErrorAction SilentlyContinue) }
  foreach ($k in $keys) {
    if ($k.PSChildName -eq "NonPackaged") { continue }
    $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
    if ($null -eq $p -or $null -eq $p.LastUsedTimeStop -or $null -eq $p.LastUsedTimeStart) { continue }
    if ([int64]$p.LastUsedTimeStop -eq 0 -and [int64]$p.LastUsedTimeStart -gt 0) { $apps += ([string]$k.PSChildName -replace "#", "\") }
  }
  , $apps
}
function Cmd-AvUsage { @{ mic = (Cmd-CapInUse "microphone"); camera = (Cmd-CapInUse "webcam") } }
function Cmd-MicGet {
  if (-not [PD.Mic]::Available()) { return $null }
  try { @{ muted = [PD.Mic]::GetMute(); level = [double][PD.Mic]::GetLevel() } } catch { $null }
}
function Cmd-MicSet($a) {
  if (-not [PD.Mic]::Available()) { throw "no recording device" }
  [PD.Mic]::SetMute([bool]$a.muted)
  $true
}
function Cmd-AudioList {
  $list = @()
  foreach ($row in [PD.AudioDevices]::List()) {
    $p = $row.Split('|', 4)
    if ($p.Length -lt 4) { continue }
    $list += @{ kind = [string]$p[0]; isDefault = ($p[1] -eq '1'); id = [string]$p[2]; name = [string]$p[3] }
  }
  , $list
}
function Cmd-AudioSet($a) {
  $id = [string]$a.id
  if (-not $id) { throw "audio device id is required" }
  [PD.AudioDevices]::SetDefault($id)
  $true
}
function Cmd-FrontApp {
  $i = [PD.Win]::FrontInfo()
  if (-not $i) { return $null }
  $p = $i.Split("|", 2)
  $name = ""
  try { $name = (Get-Process -Id ([int]$p[0]) -ErrorAction Stop).ProcessName + ".exe" } catch { }
  @{ id = $name; title = [string]$p[1] }
}

function Cmd-AppsList {
  $list = @()
  foreach ($a in (Get-StartApps)) { if ($a.Name -and $a.AppID) { $list += @{ name = [string]$a.Name; id = [string]$a.AppID } } }
  , $list
}
function Cmd-AppIcon($a) {
  $px = [int]$a.px
  [Convert]::ToBase64String([PD.Shell]::IconPng('shell:AppsFolder\' + [string]$a.appId, $px))
}
function Cmd-AppOpen($a) {
  Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\' + [string]$a.appId)
  $true
}

function Cmd-ImageResize($a) {
  $src = [Convert]::FromBase64String([string]$a.data)
  $ms = New-Object System.IO.MemoryStream (, $src)
  $img = [System.Drawing.Image]::FromStream($ms)
  $w = $img.Width; $h = $img.Height; $max = [int]$a.max
  if ([Math]::Max($w, $h) -gt $max) { $r = $max / [double][Math]::Max($w, $h); $w = [Math]::Max(1, [int]($w * $r)); $h = [Math]::Max(1, [int]($h * $r)) }
  $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $w, $h); $g.Dispose()
  $out = New-Object System.IO.MemoryStream
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $img.Dispose(); $bmp.Dispose()
  [Convert]::ToBase64String($out.ToArray())
}

function Cmd-NetCounters {
  $o = @{}
  foreach ($n in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($n.OperationalStatus -eq 'Up' -and $n.NetworkInterfaceType -ne 'Loopback' -and $n.NetworkInterfaceType -ne 'Tunnel') {
      $s = $n.GetIPv4Statistics()
      $o[$n.Name] = @{ rx = [double]$s.BytesReceived; tx = [double]$s.BytesSent }
    }
  }
  $o
}

# ---- GPU: utilisation from the 3D engine counters, memory from the adapter counters, NVIDIA temperature from nvidia-smi ----
$script:gpuStatic = $null
$script:gpuTemp = $null
$script:gpuTempAt = [DateTime]::MinValue
function Gpu-Static {
  # name and total VRAM of the adapter with the most memory; cached for the life of the helper
  $name = $null; $total = $null
  try {
    $best = $null
    foreach ($v in (Get-CimInstance Win32_VideoController -ErrorAction Stop)) {
      if (-not $v.Name -or $v.Name -match 'Basic|Remote|Virtual|Parsec|Mirage') { continue }
      if (-not $best -or [double]$v.AdapterRAM -gt [double]$best.AdapterRAM) { $best = $v }
    }
    if ($best) { $name = [string]$best.Name; if ($best.AdapterRAM -and [double]$best.AdapterRAM -gt 0) { $total = [double]$best.AdapterRAM } }
  } catch { }
  try {
    # Win32_VideoController.AdapterRAM is a 32-bit field (capped at 4 GB); the driver key holds the real 64-bit size
    $max = 0.0
    foreach ($k in (Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction Stop)) {
      $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
      if ($p -and $p.'HardwareInformation.qwMemorySize') { $q = [double]$p.'HardwareInformation.qwMemorySize'; if ($q -gt $max) { $max = $q } }
    }
    if ($max -gt 0) { $total = $max }
  } catch { }
  @{ name = $name; total = $total }
}
function Cmd-GpuRead {
  # one counter call for every engine type; the helper only returns the non-zero samples (the busiest adapter is worked out in
  # src/platform/win32/gpu.ts: per adapter and engine type the instances add up, then the max over engine types, like Task Manager)
  $engines = $null; $used = $null
  try {
    $engines = @()
    foreach ($s in (Get-Counter -Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop).CounterSamples) {
      if ([double]$s.CookedValue -gt 0) { $engines += , @([string]$s.InstanceName, [double]$s.CookedValue) }
    }
  } catch { $engines = $null }
  if ($null -eq $engines) { return $null }
  try {
    $m = (Get-Counter -Counter '\GPU Adapter Memory(*)\Dedicated Usage' -ErrorAction Stop).CounterSamples
    $bm = @{}
    foreach ($s in $m) { $luid = if ($s.InstanceName -match 'luid_(0x[0-9A-Fa-f]+_0x[0-9A-Fa-f]+)') { $Matches[1] } else { 'x' }; $bm[$luid] = [double]$bm[$luid] + [double]$s.CookedValue }
    foreach ($v in $bm.Values) { if ($null -eq $used -or $v -gt $used) { $used = $v } }
  } catch { }
  if (-not $script:gpuStatic) { $script:gpuStatic = Gpu-Static }
  $o = @{ engines = $engines }
  if ($null -ne $used) { $o['memUsed'] = $used }
  if ($script:gpuStatic.total) { $o['memTotal'] = $script:gpuStatic.total }
  if ($script:gpuStatic.name) { $o['name'] = $script:gpuStatic.name }
  if (([DateTime]::UtcNow - $script:gpuTempAt).TotalSeconds -ge 10) {
    $script:gpuTempAt = [DateTime]::UtcNow
    $script:gpuTemp = $null
    try {
      $smi = Get-Command nvidia-smi.exe -ErrorAction Stop
      $t = & $smi.Source --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1
      if ($t -match '^\s*(\d+)\s*$') { $script:gpuTemp = [int]$Matches[1] }
    } catch { }
  }
  if ($null -ne $script:gpuTemp) { $o['temp'] = $script:gpuTemp }
  $o
}

function Cmd-Processes {
  $list = @()
  foreach ($p in (Get-CimInstance Win32_PerfFormattedData_PerfProc_Process)) {
    if ($p.Name -eq '_Total' -or $p.Name -eq 'Idle') { continue }
    $list += @{ pid = [int]$p.IDProcess; name = ([string]$p.Name); cpu = [double]$p.PercentProcessorTime; mem = [double]$p.WorkingSet }
  }
  , $list
}

function Cmd-SoundDuration($a) {
  $p = New-Object System.Windows.Media.MediaPlayer
  $p.Open([Uri]([string]$a.path))
  $end = [DateTime]::UtcNow.AddSeconds(2)
  while (-not $p.NaturalDuration.HasTimeSpan -and [DateTime]::UtcNow -lt $end) { Start-Sleep -Milliseconds 40 }
  $ms = if ($p.NaturalDuration.HasTimeSpan) { [int]$p.NaturalDuration.TimeSpan.TotalMilliseconds } else { $null }
  $p.Close()
  $ms
}

function Win-Windows {
  $o = @()
  foreach ($l in [PD.Win]::List()) {
    $p = $l.Split('|', 3)
    $o += @{ hwnd = [int64]$p[0]; pid = [int]$p[1]; title = [string]$p[2] }
  }
  , $o
}

# After a program was started: wait for its new window (or, when it reused one, a window of the hinted process), then
# bring it to the foreground so the keys of the next macro step reach it.
function Cmd-WindowFocusNew($a) {
  $before = @{}
  foreach ($h in @($a.before)) { $before[[int64]$h] = $true }
  $hint = ([string]$a.hint).ToLowerInvariant()
  $ms = if ($a.ms) { [int]$a.ms } else { 4000 }
  $end = [DateTime]::UtcNow.AddMilliseconds($ms)
  $consoles = @('cmd', 'conhost', 'openconsole')
  $pick = $null
  $lastNew = $null # when the most recent new window appeared
  while ($true) {
    $all = Win-Windows
    $new = @($all | Where-Object { -not $before.ContainsKey($_.hwnd) })
    if ($new.Count) {
      # a splash screen or a console may come first: keep looking for a short while and prefer a real window
      if (-not $lastNew -or $new.Count -ne $script:seenNew) { $lastNew = [DateTime]::UtcNow; $script:seenNew = $new.Count }
      $real = @($new | Where-Object { $pn = ''; try { $pn = (Get-Process -Id $_.pid -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch { }; $consoles -notcontains $pn })
      $cand = if ($real.Count) { $real } else { $new }
      $pick = $cand[$cand.Count - 1]
      $quiet = ([DateTime]::UtcNow - $lastNew).TotalMilliseconds
      if ($quiet -gt $(if ($real.Count) { 600 } else { 2500 })) { break }
    } elseif ($hint -and [DateTime]::UtcNow -gt $end.AddMilliseconds(-1500)) {
      foreach ($w in $all) {
        $pn = ''
        try { $pn = (Get-Process -Id $w.pid -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch { }
        if ($pn -eq $hint -or $pn -eq ($hint -replace '\s', '') -or $w.title.ToLowerInvariant().Contains($hint)) { $pick = $w; break }
      }
      if ($pick) { break }
    }
    if ([DateTime]::UtcNow -gt $end) { break }
    Start-Sleep -Milliseconds 100
  }
  if (-not $pick) { return @{ hwnd = 0; title = ''; focused = $false } }
  Start-Sleep -Milliseconds 150 # let the window finish creating itself
  $ok = [PD.Win]::Focus([int64]$pick.hwnd)
  @{ hwnd = [int64]$pick.hwnd; title = [string]$pick.title; focused = [bool]$ok }
}

# Every listed window with its process exe name and path (the Camera button brings a meeting app forward: activateApp in win32.ts).
function Cmd-WindowOwners {
  $procs = @{}
  $o = @()
  foreach ($w in (Win-Windows)) {
    if (-not $procs.ContainsKey($w.pid)) {
      $n = ''; $p = ''
      try { $pr = Get-Process -Id $w.pid -ErrorAction Stop; $n = [string]$pr.ProcessName; try { $p = [string]$pr.Path } catch { } } catch { }
      $procs[$w.pid] = @($n, $p)
    }
    $pn = $procs[$w.pid]
    if (-not $pn[0]) { continue }
    $o += @{ hwnd = $w.hwnd; pid = $w.pid; exe = ($pn[0] + '.exe').ToLowerInvariant(); path = [string]$pn[1] }
  }
  , $o
}

function Cmd-DisplaysList {
  $out = @()
  try {
    $wmi = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightness -ErrorAction Stop)
    foreach ($m in $wmi) {
      if ($null -eq $m.CurrentBrightness) { continue }
      $id = 'wmi:' + [string]$m.InstanceName
      $out += @{ id = $id; name = 'Built-in Display'; brightness = [int]$m.CurrentBrightness; kind = 'builtin' }
    }
  } catch { }
  try {
    foreach ($line in [PD.Ddc]::List()) {
      $p = $line.Split('|', 3)
      if ($p.Length -lt 3) { continue }
      $out += @{ id = ('ddc:' + $p[0]); name = $p[2]; brightness = [int]$p[1]; kind = 'ddc' }
    }
  } catch { }
  , $out
}

function Cmd-DisplaysSet($a) {
  $id = [string]$a.id
  $lvl = [Math]::Max(0, [Math]::Min(100, [int][Math]::Round([double]$a.level)))
  if ($id.StartsWith('wmi:')) {
    $inst = $id.Substring(4)
    $methods = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop)
    $target = $methods | Where-Object { [string]$_.InstanceName -eq $inst } | Select-Object -First 1
    if (-not $target) { $target = $methods | Select-Object -First 1 }
    if (-not $target) { throw 'internal display not found' }
    $null = Invoke-CimMethod -InputObject $target -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$lvl }
    return $true
  }
  if ($id.StartsWith('ddc:')) {
    $idx = [int]$id.Substring(4)
    if (-not [PD.Ddc]::Set($idx, $lvl)) { throw 'could not set DDC/CI monitor brightness' }
    return $true
  }
  throw ('unknown display ' + $id)
}

function Handle($req) {
  switch ($req.cmd) {
    'ping' { return 'pong' }
    'media.read' { return Cmd-MediaRead }
    'media.artwork' { return Cmd-MediaArtwork $req }
    'media.control' { return Cmd-MediaControl $req }
    'media.seek' { return Cmd-MediaSeek $req }
    'volume.get' { return Cmd-VolumeGet }
    'volume.set' { return Cmd-VolumeSet $req }
    'displays.list' { return Cmd-DisplaysList }
    'displays.set' { return Cmd-DisplaysSet $req }
    'apps.list' { return Cmd-AppsList }
    'apps.icon' { return Cmd-AppIcon $req }
    'apps.open' { return Cmd-AppOpen $req }
    'image.resize' { return Cmd-ImageResize $req }
    'net.counters' { return Cmd-NetCounters }
    'gpu.read' { return Cmd-GpuRead }
    'proc.list' { return Cmd-Processes }
    'window.list' { return Win-Windows }
    'window.focusnew' { return Cmd-WindowFocusNew $req }
    'window.foreground' { return [PD.Win]::Foreground() }
    'window.owners' { return Cmd-WindowOwners }
    'window.focus' { return [PD.Win]::Focus([int64]$req.hwnd) }
    'sound.duration' { return Cmd-SoundDuration $req }
    'av.usage' { return Cmd-AvUsage }
    'mic.get' { return Cmd-MicGet }
    'mic.set' { return Cmd-MicSet $req }
    'audio-list' { return Cmd-AudioList }
    'audio-set' { return Cmd-AudioSet $req }
    'front.app' { return Cmd-FrontApp }
    default { throw ('unknown command ' + $req.cmd) }
  }
}

function Reply($id, $ok, $res, $err) {
  $o = [ordered]@{ id = $id; ok = $ok }
  if ($ok) { $o['result'] = $res } else { $o['error'] = $err }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

Reply 0 $true 'ready' $null
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = -1
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    Reply $id $true (Handle $req) $null
  } catch {
    Reply $id $false $null ([string]$_.Exception.Message)
  }
}
