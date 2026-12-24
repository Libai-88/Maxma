param(
  [ValidateSet('mouse','hotkey','notepad-place','notepad-click-point','visible-windows','resize-main','close-window','esc','capture-screen')][string]$Mode = 'mouse',
  [double]$X = 0,
  [double]$Y = 0,
  [int]$Width = 160,
  [int]$Height = 160,
  [string]$OutFile = '',
  [string]$Button = 'left',
  [int]$ProcessId = 0,
  [int]$TargetPid = 0,
  [long]$TargetHwnd = 0
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Win32Native {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);
  public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out int pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
}
"@

function Get-FilteredWindows([int]$targetPid, [string]$excludeTitle) {
  $list = New-Object System.Collections.ArrayList
  $cb = [Win32Native+EnumWindowsProc]{
    param($hWnd, $lParam)
    if ([Win32Native]::IsWindowVisible($hWnd)) {
      $pidOut = 0
      [void][Win32Native]::GetWindowThreadProcessId($hWnd, [ref]$pidOut)
      $sb = New-Object Text.StringBuilder 256
      [void][Win32Native]::GetWindowText($hWnd, $sb, 256)
      $r = New-Object Win32Native+RECT
      [void][Win32Native]::GetWindowRect($hWnd, [ref]$r)
      [void]$list.Add(@{ hwnd = $hWnd.ToInt64(); pid = $pidOut; title = $sb.ToString(); area = (($r.Right - $r.Left) * ($r.Bottom - $r.Top)); left = $r.Left; top = $r.Top; width = ($r.Right - $r.Left); height = ($r.Bottom - $r.Top) })
    }
    return $true
  }
  [void][Win32Native]::EnumWindows($cb, [IntPtr]::Zero)
  $filtered = @($list | Where-Object { ($targetPid -eq 0 -or $_.pid -eq $targetPid) -and ($excludeTitle -eq '' -or $_.title -ne $excludeTitle) })
  return $filtered
}

[Console]::OutputEncoding = [Text.Encoding]::UTF8

if ($Mode -eq 'mouse') {
  [void][Win32Native]::SetThreadDpiAwarenessContext([IntPtr](-4))
  [Win32Native]::SetCursorPos([int][Math]::Round($X), [int][Math]::Round($Y)) | Out-Null
  Start-Sleep -Milliseconds 80
  $cp = New-Object Win32Native+POINT
  [void][Win32Native]::GetCursorPos([ref]$cp)
  Start-Sleep -Milliseconds 60
  $down = if ($Button -eq 'right') { 0x08 } else { 0x02 }
  $up = if ($Button -eq 'right') { 0x10 } else { 0x04 }
  [Win32Native]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 35
  [Win32Native]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 100
  $fg = [Win32Native]::GetForegroundWindow()
  $pidOut = 0
  [void][Win32Native]::GetWindowThreadProcessId($fg, [ref]$pidOut)
  $procName = ''
  try { $procName = (Get-Process -Id $pidOut -ErrorAction Stop).ProcessName } catch {}
  Write-Output (@{ ok = $true; cursorX = $cp.X; cursorY = $cp.Y; foregroundPid = $pidOut; foregroundProcess = $procName; foregroundHwnd = $fg.ToInt64() } | ConvertTo-Json -Compress)
} elseif ($Mode -eq 'hotkey') {
  [Win32Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [Win32Native]::keybd_event(0x4D, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [Win32Native]::keybd_event(0x4D, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 20
  [Win32Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Write-Output '{"ok":true,"key":"Alt+M"}'
} elseif ($Mode -eq 'notepad-place') {
  [void][Win32Native]::SetThreadDpiAwarenessContext([IntPtr](-4))
  Start-Sleep -Milliseconds 200
  $p = if ($TargetPid -gt 0) { Get-Process -Id $TargetPid -ErrorAction SilentlyContinue } else { Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
  if ($p -and $p.MainWindowHandle -ne 0) {
    [Win32Native]::SetWindowPos($p.MainWindowHandle, [IntPtr](-1), [int]$X, [int]$Y, 1200, 800, 0x0040) | Out-Null
    Start-Sleep -Milliseconds 150
    [Win32Native]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  }
  $nPid = if ($p) { $p.Id } else { 0 }
  $nHwnd = if ($p) { $p.MainWindowHandle.ToInt64() } else { 0 }
  Write-Output (@{ ok = ($nHwnd -ne 0); pid = $nPid; hwnd = $nHwnd } | ConvertTo-Json -Compress)
} elseif ($Mode -eq 'notepad-click-point') {
  [void][Win32Native]::SetThreadDpiAwarenessContext([IntPtr](-4))
  $p = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
  if (-not $p -or $p.MainWindowHandle -eq 0) {
    $p = Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
  }
  if (-not $p -or $p.MainWindowHandle -eq 0) {
    Write-Output '{"ok":false,"reason":"no-notepad-hwnd"}'
  } else {
    $h = $p.MainWindowHandle
    [void][Win32Native]::ShowWindow($h, 9)
    [void][Win32Native]::SetWindowPos($h, [IntPtr](-1), 80, 80, 1100, 760, 0x0040)
    Start-Sleep -Milliseconds 250
    $r = New-Object Win32Native+RECT
    [void][Win32Native]::GetWindowRect($h, [ref]$r)
    $cands = @(@(($r.Left + 260), ($r.Top + 300)), @(($r.Left + 460), ($r.Top + 420)), @(($r.Left + 160), ($r.Top + 480)))
    $hit = $false
    $fg = [IntPtr]::Zero
    $procName = ''
    $cx = 0; $cy = 0
    foreach ($pt in $cands) {
      $cx = [int]$pt[0]; $cy = [int]$pt[1]
      [void][Win32Native]::SetForegroundWindow($h)
      [void][Win32Native]::SetCursorPos($cx, $cy)
      Start-Sleep -Milliseconds 80
      [Win32Native]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
      [Win32Native]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 150
      $fg = [Win32Native]::GetForegroundWindow()
      $pidOut = 0
      [void][Win32Native]::GetWindowThreadProcessId($fg, [ref]$pidOut)
      $procName = ''
      try { $procName = (Get-Process -Id $pidOut -ErrorAction Stop).ProcessName } catch {}
      if ($procName.ToLower() -eq 'notepad') { $hit = $true; break }
    }
    Write-Output (@{ ok = $hit; targetPid = $p.Id; clickX = $cx; clickY = $cy; hwnd = $h.ToInt64(); foregroundPid = $pidOut; foregroundProcess = $procName; foregroundHwnd = $fg.ToInt64() } | ConvertTo-Json -Compress)
  }
} elseif ($Mode -eq 'resize-main') {
  $wins = @(Get-FilteredWindows $TargetPid '' | Sort-Object -Property area -Descending)
  if ($wins.Count -gt 0) {
    $w = $wins[0]
    [Win32Native]::SetWindowPos([IntPtr]$w.hwnd, [IntPtr]::Zero, ($w.left + 30), ($w.top + 20), ($w.width - 100), ($w.height - 80), 0) | Out-Null
    Start-Sleep -Milliseconds 400
    Write-Output (@{ ok = $true; hwnd = $w.hwnd; before = @{ width = $w.width; height = $w.height } } | ConvertTo-Json -Compress)
  } else {
    Write-Output '{"ok":false,"count":0}'
  }
} elseif ($Mode -eq 'close-window') {
  [Win32Native]::PostMessage([IntPtr]$TargetHwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  Start-Sleep -Milliseconds 300
  Write-Output '{"ok":true}'
} elseif ($Mode -eq 'esc') {
  [Win32Native]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [Win32Native]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
  Write-Output '{"ok":true,"key":"Esc"}'
} elseif ($Mode -eq 'capture-screen') {
  [void][Win32Native]::SetThreadDpiAwarenessContext([IntPtr](-4))
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap $Width, $Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $sz = New-Object System.Drawing.Size $Width, $Height
  $g.CopyFromScreen([int][Math]::Round($X), [int][Math]::Round($Y), 0, 0, $sz)
  $bmp.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
  $x2 = $Width - 3
  $y2 = $Height - 3
  $cx = [int]($Width / 2)
  $cy = [int]($Height / 2)
  $h1 = $bmp.GetPixel(2, 2).ToArgb().ToString('x8')
  $h2 = $bmp.GetPixel($x2, 2).ToArgb().ToString('x8')
  $h3 = $bmp.GetPixel(2, $y2).ToArgb().ToString('x8')
  $h4 = $bmp.GetPixel($x2, $y2).ToArgb().ToString('x8')
  $hm = $bmp.GetPixel($cx, $cy).ToArgb().ToString('x8')
  $g.Dispose()
  $bmp.Dispose()
  Write-Output (@{ ok = $true; path = $OutFile; c1 = $h1; c2 = $h2; c3 = $h3; c4 = $h4; center = $hm } | ConvertTo-Json -Compress)
} elseif ($Mode -eq 'visible-windows') {
  $wins = @(Get-FilteredWindows $TargetPid '')
  Write-Output (ConvertTo-Json -InputObject $wins -Compress)
}
