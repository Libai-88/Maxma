# desktop-e2e-form.ps1 — 真机端到端测试用的受控目标窗口（WinForms，单进程，自带自动关闭保险）。
# 输出一行：窗口句柄（十进制）。给 scripts/desktop-prefetch-e2e.mjs 与桌面端到端测试用作「可预期的前台目标」，
# 不依赖记事本/浏览器等用户程序，也不会留下垃圾窗口：脚本先把自己的控制台窗口藏掉，只留窗体。
# 注意：本文件必须带 UTF-8 BOM（Windows PowerShell 5.1 按 ANSI 读无 BOM 文件，中文会解析失败）。
param(
  [string]$Title = 'Maxma E2E Target',
  [int]$Width = 440,
  [int]$Height = 320,
  [int]$Left = 80,
  [int]$Top = 80,
  [int]$AutoCloseSeconds = 30
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class MaxmaE2eNative {
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
# 从 Node spawn 的 powershell.exe 会带一个控制台窗口：立刻藏掉，只让窗体出现。
try { $con = [MaxmaE2eNative]::GetConsoleWindow(); if ($con -ne [IntPtr]::Zero) { [void][MaxmaE2eNative]::ShowWindow($con, 0) } } catch { }
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = $Title
$form.ClientSize = New-Object System.Drawing.Size($Width, $Height)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point($Left, $Top)
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false

$send = New-Object System.Windows.Forms.Button
$send.Text = '发送'; $send.Location = New-Object System.Drawing.Point(24, 20); $send.Size = New-Object System.Drawing.Size(96, 32)
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = '取消'; $cancel.Location = New-Object System.Drawing.Point(132, 20); $cancel.Size = New-Object System.Drawing.Size(96, 32)
$draft = New-Object System.Windows.Forms.TextBox
$draft.Text = '草稿内容'; $draft.Location = New-Object System.Drawing.Point(24, 68); $draft.Size = New-Object System.Drawing.Size(360, 26); $draft.Name = '草稿框'
$tosend = New-Object System.Windows.Forms.Button
$tosend.Text = '发送'; $tosend.Location = New-Object System.Drawing.Point(300, 120); $tosend.Size = New-Object System.Drawing.Size(88, 30)
$remember = New-Object System.Windows.Forms.CheckBox
$remember.Text = '记住我'; $remember.Location = New-Object System.Drawing.Point(24, 120); $remember.Size = New-Object System.Drawing.Size(120, 24)
$status = New-Object System.Windows.Forms.Label
$status.Text = '状态：就绪'; $status.Location = New-Object System.Drawing.Point(24, 160); $status.Size = New-Object System.Drawing.Size(200, 24)

$form.Controls.AddRange(@($send, $cancel, $draft, $remember, $tosend, $status))

$form.Add_Shown({
  [Console]::Out.WriteLine($form.Handle.ToInt64())
  [Console]::Out.Flush()
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [Math]::Max(1000, $AutoCloseSeconds * 1000)
$timer.Add_Tick({ $timer.Stop(); $form.Close() })
$timer.Start()

[System.Windows.Forms.Application]::Run($form)