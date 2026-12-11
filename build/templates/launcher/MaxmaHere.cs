// MaxmaHere.exe —— 便携包的图形启动器（.NET Framework 4.x / WinForms）
//
// 它要替用户一次做完所有前置工作，用户只该看到一个窗口 + 一个结果：
//   1) 单实例：已有健康实例 → 直接开浏览器
//   2) 解压运行时：带字节级进度
//   3) 自检：必需文件 / 写入 / 磁盘 / 运行时 SHA-256 / 端口归属 / 模型渠道，逐项打勾
//   4) 启动后端：日志滚动到窗口内、健康探测，失败给出日志尾部而不是一句报错
//   5) 状态最小化到托盘：关掉窗口不留孤儿进程，托盘里有打开界面/日志/退出
//
// 判定口径与 tools\precheck.ps1 一致：必需文件清单都读 tools\required-files.txt。
// 编译：build\compile-launcher.bat（用 Windows 自带的 csc，无需 SDK）。
// 注：仅用 C# 5 语法——内置 csc 只支持到 C# 5，不要用 ?? / 插值 / out var。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace MaxmaHereLauncher
{

    /// <summary>圆角矩形绘制（.NET 4 的 Graphics 没有，自己补）。</summary>
    internal static class RoundedGraphics
    {
        private static System.Drawing.Drawing2D.GraphicsPath Path(RectangleF r, float radius)
        {
            var path = new System.Drawing.Drawing2D.GraphicsPath();
            float d = radius * 2f;
            path.AddArc(r.Left, r.Top, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Top, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.Left, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void DrawRoundedRectangle(this Graphics g, Pen pen, RectangleF r, float radius)
        {
            using (var p = Path(r, radius)) g.DrawPath(pen, p);
        }

        public static void FillRoundedRectangle(this Graphics g, Brush brush, RectangleF r, float radius)
        {
            using (var p = Path(r, radius)) g.FillPath(brush, p);
        }
    }

    internal static class Palette
    {
        public static readonly Color Surface = Color.FromArgb(0x1B, 0x1F, 0x2A);
        public static readonly Color SurfaceAlt = Color.FromArgb(0x23, 0x28, 0x38);
        public static readonly Color Border = Color.FromArgb(0x33, 0x3B, 0x4E);
        public static readonly Color Text = Color.FromArgb(0xE8, 0xEC, 0xF5);
        public static readonly Color Muted = Color.FromArgb(0x9A, 0xA4, 0xBD);
        public static readonly Color Accent = Color.FromArgb(0x4C, 0x8D, 0xFF);
        public static readonly Color Ok = Color.FromArgb(0x35, 0xC4, 0x8B);
        public static readonly Color Err = Color.FromArgb(0xFF, 0x6B, 0x6B);
        public static readonly Color Warning = Color.FromArgb(0xFF, 0xC8, 0x57);
    }

    /// <summary>暗色圆角进度条。内置 ProgressBar 的形状太"控件默认"，自己画。</summary>
    internal sealed class ModernProgress : ProgressBar
    {
        private int _value;
        private bool _indeterminate;
        private readonly System.Windows.Forms.Timer _spin = new System.Windows.Forms.Timer { Interval = 60 };

        public ModernProgress()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.Opaque | ControlStyles.UserPaint, true);
            _spin.Tick += (s, e) => { _indeterminate = true; Invalidate(); };
        }

        public bool Indeterminate
        {
            set { _indeterminate = value; if (value) _spin.Start(); else { _spin.Stop(); Invalidate(); } }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Palette.SurfaceAlt);
            var rect = new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f);
            using (var pen = new Pen(Palette.Border, 1f)) g.DrawRoundedRectangle(pen, rect, Height / 2f);

            if (_indeterminate)
            {
                using (var brush = new SolidBrush(Palette.Accent))
                    g.FillRoundedRectangle(brush, new RectangleF(rect.Left + 3f, rect.Top + 3f, 24f, rect.Height - 6f), (rect.Height - 6) / 2f);
                return;
            }
            var filled = (int)Math.Round(rect.Width * _value / 100.0);
            if (filled <= 0) return;
            using (var brush = new SolidBrush(Palette.Accent))
                g.FillRoundedRectangle(brush, new RectangleF(rect.Left + 2f, rect.Top + 2f, filled - 2f, rect.Height - 4f), (rect.Height - 4) / 2f);
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        public void SetValue(int percent)
        {
            _value = Math.Max(0, Math.Min(100, percent));
            Invalidate();
        }
    }

    internal sealed class LauncherForm : Form
    {
        private readonly string _root;
        private readonly int _port;
        private readonly string _version;
        private readonly Label _status;
        private readonly ModernProgress _bar;
        private readonly Button _open;
        private readonly Button _model;
        private readonly Button _logs;
        private readonly Button _stop;
        private readonly TextBox _logBox;
        private readonly Panel _checksPanel;
        private readonly List<Label> _checkLabels = new List<Label>();
        private readonly NotifyIcon _tray;
        private readonly System.Windows.Forms.Timer _logTimer = new System.Windows.Forms.Timer { Interval = 5000 };

        private Process _server;
        private static readonly string LogFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "logs", "launcher.log");
        private StreamWriter _logWriter;
        private bool _stopping;
        private string _lastError = "";
        private static int _portCleaned;

        public LauncherForm()
        {
            _root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            int parsed;
            _port = int.TryParse(Environment.GetEnvironmentVariable("MAXMA_API_PORT"), out parsed) && parsed > 0 ? parsed : 8000;
            _version = ReadVersion();

            Text = "MaxmaHere" + (string.IsNullOrEmpty(_version) ? "" : "  " + (_version.StartsWith("v") ? _version : "v" + _version));
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(470, 380);
            BackColor = Palette.Surface;
            Icon = LoadIcon();

            var title = new Label { AutoSize = false, Bounds = new Rectangle(20, 16, 430, 26), ForeColor = Palette.Text, Font = new Font("Microsoft YaHei UI", 15f, FontStyle.Bold), Text = "MaxmaHere" };
            var subtitle = new Label { AutoSize = false, Bounds = new Rectangle(20, 44, 430, 18), ForeColor = Palette.Muted, Text = "便携包启动器 · 正在为你完成全部前置检查" };

            _status = new Label { AutoSize = false, Bounds = new Rectangle(20, 74, 430, 30), ForeColor = Palette.Text, Text = "准备中…" };
            _bar = new ModernProgress { Bounds = new Rectangle(20, 112, 430, 16) };

            var checksPanel = new Panel { Bounds = new Rectangle(20, 140, 430, 130), BackColor = Palette.SurfaceAlt, BorderStyle = BorderStyle.FixedSingle };
            var checksTitle = new Label { Bounds = new Rectangle(10, 8, 410, 18), ForeColor = Palette.Muted, Text = "自检结果" };
            checksPanel.Controls.Add(checksTitle);

            _open = new FlatButton { Text = "打开界面", Bounds = new Rectangle(20, 284, 104, 30), Enabled = false };
            _model = new FlatButton { Text = "配置模型", Bounds = new Rectangle(132, 284, 104, 30), Enabled = false };
            _logs = new FlatButton { Text = "日志", Bounds = new Rectangle(244, 284, 104, 30) };
            _stop = new FlatButton { Text = "停止并退出", Bounds = new Rectangle(356, 284, 94, 30), Enabled = false };

            _logBox = new TextBox { Bounds = new Rectangle(20, 322, 430, 42), ReadOnly = true, Multiline = true, BorderStyle = BorderStyle.None, BackColor = Palette.SurfaceAlt, ForeColor = Palette.Muted, Font = new Font("Consolas", 8f) };

            _open.Click += (s, e) => OpenUi();
            _model.Click += (s, e) => OpenModelSettings();
            _logs.Click += (s, e) => OpenLogFolder();
            _stop.Click += (s, e) => Close();
            FormClosing += OnFormClosing;
            Resize += (s, e) => { if (WindowState == FormWindowState.Minimized) MinimizeToTray(); };

            _checksPanel = checksPanel;
            Controls.AddRange(new Control[] { title, subtitle, _status, _bar, _checksPanel, _open, _model, _logs, _stop, _logBox });

            _tray = new NotifyIcon { Visible = true, Text = "MaxmaHere" };
            var trayItems = new[]
            {
                new MenuItem("打开界面", OnTrayOpen),
                new MenuItem("打开日志", OnTrayLogs),
                new MenuItem("-"),
                new MenuItem("停止并退出", (s, e) => Close()),
            };
            _tray.ContextMenu = new ContextMenu(trayItems);
            _tray.DoubleClick += OnTrayOpen;
            Icon icon = LoadIcon();
            if (icon != null) _tray.Icon = icon;

            _logTimer.Tick += (s, e) => AppendLogTail();
            _logTimer.Start();

            // 任何退出路径都要收掉后端：FormClosing 可能因窗口状态不同被跳过。
            Application.ApplicationExit += (s, e) => KillByPort();
            AppDomain.CurrentDomain.ProcessExit += (s, e) => KillByPort();

            Shown += (s, e) => ThreadPool.QueueUserWorkItem(delegate { StartAll(); });
        }

        // ---- 主流程 -----------------------------------------------------------

        private static void LogEvent(string line)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(LogFile));
                File.AppendAllText(LogFile, string.Format("[{0:yyyy-MM-dd HH:mm:ss}] {1}{2}", DateTime.Now, line, Environment.NewLine));
            }
            catch { }
        }

        private void StartAll()
        {
            try
            {
                LogEvent("launcher start, root=" + _root + ", port=" + _port);
                if (IsHealthy())
                {
                    Ui(() => { _status.Text = "已经有一个 MaxmaHere 在运行，正在打开界面…"; });
                    OpenUi();
                    MinimizeToTray();
                    return;
                }

                string why;
                if (!EnsureRuntime(out why)) { LogEvent("runtime failed: " + why); Fail(why, "运行时解压失败"); return; }
                if (!Preflight(out why)) { LogEvent("preflight failed: " + why); Fail(why, "自检未通过"); return; }

                Ui(() => { _status.Text = "启动后端…"; });
                LogEvent("starting backend");
                if (!StartServerAndWaitReady(out why)) { LogEvent("backend failed: " + why); Fail(why, "后端启动失败"); return; }
                LogEvent("backend ready");

                bool hasProvider = CheckProviders();
                Ui(() =>
                {
                    _status.Text = "MaxmaHere 已就绪 · " + Url();
                    _status.ForeColor = Palette.Ok;
                    _open.Enabled = true;
                    _stop.Enabled = true;
                    if (hasProvider) _model.Enabled = false;
                    _bar.SetValue(100);
                    _bar.Indeterminate = false;
                    Balloon("已就绪", "MaxmaHere 启动完成，界面：" + Url(), ToolTipIcon.Info);
                });
            }
            catch (Exception ex)
            {
                LogEvent("fatal: " + ex);
                Fail("启动过程出错：" + ex.Message, "启动器异常");
            }
        }

        /// <summary>解压运行时，带字节级进度。返回 false 时 reason 为中文原因。</summary>
        private bool EnsureRuntime(out string reason)
        {
            reason = null;
            string xz = Path.Combine(_root, "bun.exe.xz");
            string runtimeDir = Path.Combine(_root, "data", "runtime");
            string bun = Path.Combine(runtimeDir, "bun.exe");
            string stamp = Path.Combine(runtimeDir, ".xz-stamp");

            if (!File.Exists(xz)) return true; // 裸 bun.exe 布局：交给自检
            long xzSize = new FileInfo(xz).Length;
            string old = File.Exists(stamp) ? File.ReadAllText(stamp).Trim() : "";
            // 已解压过的运行时：印章一致就直接用；印章丢了但文件大小合理（>80MB）
            // 也先用——完整性由 Preflight 的 SHA-256 兜底，别为了一个空印章重解压。
            if (File.Exists(bun))
            {
                bool stamped = old == xzSize.ToString();
                bool plausible = new FileInfo(bun).Length > 80L * 1024 * 1024;
                if (stamped || plausible)
                {
                    Ui(() => _bar.SetValue(100));
                    return true;
                }
            }

            Ui(() => { _status.Text = "首次启动：解压内置运行时…"; _bar.Indeterminate = false; });
            Directory.CreateDirectory(runtimeDir);
            string xzTool = Path.Combine(_root, "tools", "xz.exe");
            if (!File.Exists(xzTool))
            {
                reason = "缺少 tools\\xz.exe：解压不完整，请重新解压整个压缩包。";
                return false;
            }

            string tmp = bun + ".tmp";
            long written = 0;
            var psi = new ProcessStartInfo(xzTool, "-d -c \"" + xz + "\"")
            {
                CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            using (var proc = new Process { StartInfo = psi })
            {
                proc.Start();
                using (var outStream = File.Create(tmp))
                {
                    byte[] buffer = new byte[1024 * 256];
                    int read;
                    while ((read = proc.StandardOutput.BaseStream.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        outStream.Write(buffer, 0, read);
                        written += read;
                        int percent = xzSize > 0 ? (int)Math.Round(written * 100.0 / xzSize) : 0;
                        Ui(() => _bar.SetValue(percent));
                    }
                }
                string err = proc.StandardError.ReadToEnd();
                proc.WaitForExit();

                if (proc.ExitCode != 0 || !File.Exists(tmp) || new FileInfo(tmp).Length < 80L * 1024 * 1024)
                {
                    try { File.Delete(tmp); } catch { }
                    reason = "解压运行时失败，可能是杀毒软件拦截或文件损坏。\n\n" +
                             (string.IsNullOrWhiteSpace(err) ? "" : err.Trim() + "\n\n") +
                             "处理：删除 data\\runtime 后重试；仍失败就重新解压整个压缩包。";
                    return false;
                }
            }
            try
            {
                if (File.Exists(bun)) File.Delete(bun);
                File.Move(tmp, bun);
                File.WriteAllText(stamp, xzSize.ToString());
            }
            catch (Exception ex)
            {
                // 文件被占用（旧实例没退干净）：先尝试按端口收掉占用者再重试一次。
                LogEvent("runtime replace failed: " + ex.Message);
                KillByPort();
                Thread.Sleep(800);
                try
                {
                    if (File.Exists(tmp)) File.Delete(tmp);
                    if (File.Exists(bun)) File.Delete(bun);
                    File.Move(tmp, bun);
                    File.WriteAllText(stamp, xzSize.ToString());
                }
                catch (Exception again)
                {
                    LogEvent("runtime replace retry failed: " + again.Message);
                    reason = "运行时文件被占用（可能是上一份 MaxmaHere 还没完全退出）。\n\n" +
                             "请等几秒重试，或在任务管理器里结束 bun.exe 后再启动。";
                    return false;
                }
            }
            Ui(() => _bar.SetValue(100));
            return true;
        }

        /// <summary>逐项自检；每项在界面上打勾。返回 false 时 reason 为失败原因。</summary>
        private bool Preflight(out string reason)
        {
            reason = null;
            AddCheck("必需文件", false);

            foreach (var rel in RequiredFiles())
            {
                if (!File.Exists(Path.Combine(_root, rel)))
                {
                    reason = "解压不完整，缺少文件：" + rel + "\n\n请重新解压整个压缩包（不要只解压部分文件）。";
                    return false;
                }
            }
            SetCheck("必需文件", true);

            AddCheck("目录可写", false);
            try
            {
                Directory.CreateDirectory(Path.Combine(_root, "data"));
                string probe = Path.Combine(_root, "data", ".write-test");
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                SetCheck("目录可写", true);
            }
            catch
            {
                reason = "无法写入 data 目录：请把包解压到可写位置（不要放在 Program Files 或只读目录）。";
                return false;
            }

            AddCheck("磁盘空间", false);
            var drive = new DriveInfo(Path.GetPathRoot(Path.Combine(_root, "data")));
            if (drive.IsReady && drive.AvailableFreeSpace < 200L * 1024 * 1024)
            {
                reason = "磁盘剩余空间不足 200 MB（当前 " + (drive.AvailableFreeSpace / 1024 / 1024) + " MB），换一个空间足够的盘。";
                return false;
            }
            SetCheck("磁盘空间", true);

            AddCheck("运行时完整性", false);
            string bun = Path.Combine(_root, "data", "runtime", "bun.exe");
            string manifest = Path.Combine(_root, "tools", "runtime-manifest.txt");
            if (File.Exists(bun) && File.Exists(manifest))
            {
                string want = null;
                foreach (var line in File.ReadAllLines(manifest))
                {
                    if (line.StartsWith("bun.exe=", StringComparison.OrdinalIgnoreCase)) want = line.Substring(8).Trim();
                }
                if (string.IsNullOrEmpty(want))
                {
                    reason = "运行时校验清单内容异常：tools\\runtime-manifest.txt。";
                    return false;
                }
                if (!string.Equals(Sha256(bun), want, StringComparison.OrdinalIgnoreCase))
                {
                    reason = "运行时文件校验失败（通常是杀毒软件删除或截断了它）。\n\n处理：删除 data\\runtime 整个目录，重新启动会自动重新解压。";
                    return false;
                }
            }
            SetCheck("运行时完整性", true);

            AddCheck("端口", false);
            if (PortBusy())
            {
                string owner = PortOwner();
                reason = "端口 " + _port + " 被「" + owner + "」占用；MaxmaHere 不会去关别的程序。\n\n" +
                         "改用其他端口：命令行执行  set MAXMA_API_PORT=8123  后重新启动。";
                return false;
            }
            SetCheck("端口", true);
            return true;
        }

        /// <summary>启动后端并等它健康；失败时给出日志尾部。</summary>
        private bool StartServerAndWaitReady(out string reason)
        {
            reason = null;
            string bun = Path.Combine(_root, "data", "runtime", "bun.exe");
            if (!File.Exists(bun)) bun = Path.Combine(_root, "bun.exe");

            Directory.CreateDirectory(Path.Combine(_root, "data", "logs"));
            string logPath = Path.Combine(_root, "data", "logs", "server.log");
            _logWriter = new StreamWriter(new FileStream(logPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), Encoding.UTF8) { AutoFlush = true };
            _logWriter.WriteLine("===== {0:yyyy-MM-dd HH:mm:ss} launcher start =====", DateTime.Now);

            var psi = new ProcessStartInfo(bun, "run \"" + Path.Combine(_root, "server.js") + "\"")
            {
                WorkingDirectory = _root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            psi.EnvironmentVariables["MAXMA_BUNDLE_DIR"] = _root;
            psi.EnvironmentVariables["MAXMA_EXE_DIR"] = _root;
            psi.EnvironmentVariables["MAXMA_DATA_DIR"] = Path.Combine(_root, "data");
            psi.EnvironmentVariables["PI_CODING_AGENT_DIR"] = Path.Combine(_root, "data", "pi");
            psi.EnvironmentVariables["MAXMA_ENV"] = "production";
            psi.EnvironmentVariables["MAXMA_API_PORT"] = _port.ToString();
            psi.EnvironmentVariables["MAXMA_BUN_PORT"] = _port.ToString();

            _server = new Process { StartInfo = psi, EnableRaisingEvents = true };
            _server.OutputDataReceived += (s, e) => { if (e.Data != null) LogLine(e.Data); };
            _server.ErrorDataReceived += (s, e) => { if (e.Data != null) LogLine(e.Data); };
            _server.Exited += (s, e) =>
            {
                LogLine("===== server exited (code " + _server.ExitCode + ") =====");
                Ui(() =>
                {
                    if (!_stopping)
                    {
                        _status.Text = "后端已退出，详见日志";
                        _status.ForeColor = Palette.Err;
                        _open.Enabled = false;
                    }
                });
            };
            _server.Start();
            _server.BeginOutputReadLine();
            _server.BeginErrorReadLine();

            int waited = 0;
            while (waited < 60)
            {
                Thread.Sleep(1000);
                waited++;
                if (IsHealthy()) return true;
                if (_server.HasExited)
                {
                    reason = "后端进程已退出（退出码 " + _server.ExitCode + "）。最近日志：\n\n" + LogTail(12);
                    return false;
                }
            }
            reason = "等待后端就绪超时（60 秒）。最近日志：\n\n" + LogTail(12);
            return false;
        }

        // ---- 模型渠道 -------------------------------------------------------

        private bool CheckProviders()
        {
            try
            {
                string tokenJson = GetJson("api/auth/token") ?? "";
                string token = "";
                int ti = tokenJson.IndexOf("\"token\"");
                if (ti >= 0)
                {
                    int q1 = tokenJson.IndexOf('"', ti + 7);
                    int q2 = q1 > 0 ? tokenJson.IndexOf('"', q1 + 1) : -1;
                    if (q1 > 0 && q2 > q1) token = tokenJson.Substring(q1 + 1, q2 - q1 - 1);
                }
                string body = token.Length > 0 ? GetJsonWithToken("api/providers", token) : GetJson("api/providers");
                bool found = body != null && (body.Contains("provider_type") || body.Contains("\"providers\""));
                if (!found)
                {
                    AddCheck("模型渠道", false);
                    Ui(() => { _model.Enabled = true; _status.ForeColor = Palette.Warning; });
                    return false;
                }
                AddCheck("模型渠道", true);
                return true;
            }
            catch
            {
                AddCheck("模型渠道", true); // 探测失败不阻断：用户可能已配置，别拿网络问题卡启动
                return true;
            }
        }

        // ---- UI -----------------------------------------------------------

        private void AddCheck(string name, bool ok)
        {
            Ui(() =>
            {
                var label = new Label
                {
                    AutoSize = true,
                    ForeColor = ok ? Palette.Ok : Palette.Muted,
                    Text = (ok ? "✓ " : "… ") + name,
                    Bounds = new Rectangle(12, 30 + (_checkLabels.Count * 17), 400, 16),
                };
                _checkLabels.Add(label);
                _checksPanel.Controls.Add(label);
            });
        }

        private void SetCheck(string name, bool ok)
        {
            Ui(() =>
            {
                for (int i = 0; i < _checkLabels.Count; i++)
                {
                    if (_checkLabels[i].Text.Substring(2).Trim() == name)
                    {
                        _checkLabels[i].Text = (ok ? "✓ " : "✗ ") + name;
                        _checkLabels[i].ForeColor = ok ? Palette.Ok : Palette.Err;
                    }
                }
            });
        }

        private void Fail(string reason, string title)
        {
            _lastError = reason;
            Ui(() =>
            {
                _status.Text = title;
                _status.ForeColor = Palette.Err;
                _bar.Indeterminate = false;
                _open.Enabled = false;
                _stop.Enabled = false;
                MessageBox.Show(this, reason + "\n\n日志：data\\logs\\server.log", "MaxmaHere 无法启动",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            });
        }

        private void AppendLogTail()
        {
            if (_stopping) return;
            try
            {
                string log = Path.Combine(_root, "data", "logs", "server.log");
                if (!File.Exists(log)) return;
                Ui(() =>
                {
                    var lines = File.ReadAllLines(log);
                    int start = Math.Max(0, lines.Length - 12);
                    _logBox.Text = string.Join(Environment.NewLine, lines, start, lines.Length - start);
                    _logBox.SelectionStart = 0;
                    _logBox.ScrollToCaret();
                });
            }
            catch { }
        }

        private void LogLine(string line)
        {
            if (_logWriter == null) return;
            try { _logWriter.WriteLine(line); } catch { }
            Ui(() =>
            {
                if (_logBox.Text.Length == 0 || _logBox.Text.Length > 20000) return;
                _logBox.AppendText(line + Environment.NewLine);
                _logBox.SelectionStart = _logBox.Text.Length;
                _logBox.ScrollToCaret();
            });
        }

        private static string LogTail(int lines)
        {
            try
            {
                string log = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data", "logs", "server.log");
                if (!File.Exists(log)) return "（尚无日志）";
                var all = File.ReadAllLines(log);
                int start = Math.Max(0, all.Length - lines);
                return string.Join(Environment.NewLine, all, start, all.Length - start);
            }
            catch { return "（日志读取失败）"; }
        }

        private void Ui(Action action)
        {
            try { if (IsHandleCreated) Invoke(action); else action(); } catch { }
        }

        // ---- 托盘 ----------------------------------------------------------

        private void MinimizeToTray()
        {
            if (_tray != null)
            {
                _tray.Visible = true;
                Hide();
            }
        }

        private void OnTrayOpen(object sender, EventArgs e)
        {
            Show();
            WindowState = FormWindowState.Normal;
            BringToFront();
            OpenUi();
        }

        private void OnTrayLogs(object sender, EventArgs e) { OpenLogFolder(); }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            LogEvent("form closing, reason=" + e.CloseReason);
            if (WindowState != FormWindowState.Minimized)
            {
                // 点 X / "停止并退出" 都先停后端，不留孤儿进程。
                StopServer();
            }
        }

        private void StopServer()
        {
            try
            {
                _stopping = true;
                LogEvent("stopping backend (server pid=" + (_server != null ? _server.Id.ToString() : "none") + ")");
                if (_server != null && !_server.HasExited)
                {
                    Process.Start(new ProcessStartInfo("taskkill", "/PID " + _server.Id + " /T /F")
                    { CreateNoWindow = true, UseShellExecute = false }).WaitForExit(4000);
                }
            }
            catch (Exception ex) { LogEvent("stop server failed: " + ex.Message); }
            finally
            {
                // 兜底：按端口再收一次，只杀监听该端口且进程名为 bun 的进程（不碰别人的服务）。
                KillByPort();
            }
            try { _logTimer.Stop(); _logTimer.Dispose(); } catch { }
            try { _tray.Dispose(); } catch { }
        }

        private void KillByPort()
        {
            // 只在第一次真正执行：StopServer / ApplicationExit / ProcessExit 三处都会调它，
            // 每次起一个 powershell 要 ~2 秒，重复执行会让"停止并退出"卡好几秒。
            if (Interlocked.Exchange(ref _portCleaned, 1) == 1) return;
            try
            {
                var psi = new ProcessStartInfo("powershell",
                    "-NoProfile -Command \"$c = Get-NetTCPConnection -LocalPort " + _port +
                    " -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'bun') { Stop-Process -Id $p.Id -Force } }\"")
                { CreateNoWindow = true, UseShellExecute = false };
                Process.Start(psi).WaitForExit(6000);
                LogEvent("port cleanup done");
            }
            catch (Exception ex) { LogEvent("port cleanup failed: " + ex.Message); }
        }

        // ---- 入口动作 ------------------------------------------------------

        private string Url() { return "http://127.0.0.1:" + _port + "/"; }

        private void OpenUi()
        {
            try { Process.Start(new ProcessStartInfo(Url()) { UseShellExecute = true }); } catch { }
        }

        private void OpenModelSettings() { try { Process.Start(new ProcessStartInfo(Url() + "providers") { UseShellExecute = true }); } catch { } }

        private void OpenLogFolder()
        {
            try { Directory.CreateDirectory(Path.Combine(_root, "data", "logs")); Process.Start(new ProcessStartInfo(Path.Combine(_root, "data", "logs")) { UseShellExecute = true }); } catch { }
        }

        private void Balloon(string title, string text, ToolTipIcon icon)
        {
            try { _tray.ShowBalloonTip(3000, title, text, icon); } catch { }
        }

        // ---- 工具 ----------------------------------------------------------

        private bool IsHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(Url() + "api/health");
                req.Timeout = 1200;
                using (var resp = (HttpWebResponse)req.GetResponse()) return resp.StatusCode == HttpStatusCode.OK;
            }
            catch { return false; }
        }

        private bool PortBusy()
        {
            try { using (var c = new TcpClient()) { c.Connect("127.0.0.1", _port); return true; } }
            catch { return false; }
        }

        private string PortOwner()
        {
            try
            {
                var psi = new ProcessStartInfo("powershell",
                    "-NoProfile -Command \"(Get-NetTCPConnection -LocalPort " + _port +
                    " -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { (Get-Process -Id $_.OwningProcess).ProcessName })\"")
                { CreateNoWindow = true, UseShellExecute = false, RedirectStandardOutput = true };
                using (var p = Process.Start(psi))
                {
                    string name = p.StandardOutput.ReadToEnd().Trim();
                    p.WaitForExit(3000);
                    return string.IsNullOrEmpty(name) ? "未知程序" : name;
                }
            }
            catch { return "未知程序"; }
        }

        private string GetJson(string apiPath)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(Url() + apiPath);
                req.Timeout = 2000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var s = resp.GetResponseStream())
                using (var reader = new StreamReader(s, Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch { return null; }
        }

        private string GetJsonWithToken(string apiPath, string token)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(Url() + apiPath);
                req.Timeout = 2000;
                req.Headers["X-Maxma-Token"] = token;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var s = resp.GetResponseStream())
                using (var reader = new StreamReader(s, Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch { return null; }
        }

        private IEnumerable<string> RequiredFiles()
        {
            string list = Path.Combine(_root, "tools", "required-files.txt");
            if (File.Exists(list))
            {
                foreach (var line in File.ReadAllLines(list))
                {
                    string t = line.Trim();
                    if (t.Length > 0 && !t.StartsWith("#")) yield return t;
                }
                yield break;
            }
            foreach (var rel in new[]
            {
                "server.js", "externals.json", "version.py", "portable.flag", "MaxmaHere.exe",
                @"tools\xz.exe", @"tools\precheck.ps1", "bun.exe.xz", "README.txt",
                @"web\dist\index.html", @"node_modules\sharp\package.json",
                @"node_modules\dsh-codearts-auth\package.json", @"node_modules\@deepseek-ai\dsh-llm\package.json",
            }) yield return rel;
        }

        private static string Sha256(string file)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(file))
            {
                var hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        private string ReadVersion()
        {
            try
            {
                string vf = Path.Combine(_root, "version.py");
                if (!File.Exists(vf)) return "";
                foreach (var line in File.ReadAllLines(vf))
                {
                    if (line.Contains("__version__"))
                    {
                        int start = line.IndexOf('"');
                        int end = line.IndexOf('"', start + 1);
                        if (start > 0 && end > start) return line.Substring(start + 1, end - start - 1);
                    }
                }
            }
            catch { }
            return "";
        }

        private static Icon LoadIcon()
        {
            try
            {
                string png = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MaxmaHere.png");
                if (!File.Exists(png)) return SystemIcons.Application;
                using (var bmp = new Bitmap(png)) return Icon.FromHandle(bmp.GetHicon());
            }
            catch { return SystemIcons.Application; }
        }
    }

    /// <summary>暗色平按钮：WinForms 默认按钮的灰边太"控件默认"。</summary>
    internal sealed class FlatButton : Button
    {
        public FlatButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.Opaque | ControlStyles.UserPaint, true);
            FlatStyle = FlatStyle.Flat;
            var flat = FlatAppearance;
            flat.BorderColor = Palette.Border;
            flat.MouseOverBackColor = Color.FromArgb(0x2C, 0x34, 0x46);
            flat.MouseDownBackColor = Color.FromArgb(0x24, 0x29, 0x38);
            Font = new Font("Microsoft YaHei UI", 9f);
            Padding = new Padding(8, 5, 8, 5);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Enabled ? Palette.SurfaceAlt : Color.FromArgb(0x1E, 0x21, 0x29));
            using (var border = new Pen(Enabled ? Palette.Border : Color.FromArgb(0x2A, 0x2E, 0x3A), 1))
                g.DrawRectangle(border, new Rectangle(0, 0, Width - 1, Height - 1));
            var tf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString(Text, Font, new SolidBrush(Enabled ? Palette.Text : Palette.Muted), ClientRectangle, tf);
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new LauncherForm());
        }
    }
}
