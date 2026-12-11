// MaxmaHere.exe —— 便携包的图形启动器（.NET Framework 4.x / WinForms）
//
// 为什么要有它：包里只有一个 .bat 时，用户看到的是一个脚本窗口，像半成品；
// .bat 的失败方式（闪退、编码、pause）也很难给非技术用户解释。这个 exe 做三件事：
//   1) 首次启动把 bun.exe.xz 解到 data\runtime（带进度条）
//   2) 启动自检（必需文件、写入、磁盘、运行时 SHA-256、端口归属），失败给中文对话框
//   3) 隐藏地跑后端、自动打开浏览器；窗口上有「打开界面 / 日志 / 停止」
//
// 判定口径与 tools\precheck.ps1 一致：必需文件清单都读 tools\required-files.txt，
// 不再各自硬编码（.bat 仍是备用入口，两条路读同一份清单）。
//
// 编译（构建脚本调用，无需 SDK）：
//   csc /nologo /target:winexe /codepage:65001 /optimize+ /out:MaxmaHere.exe MaxmaHere.cs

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
    internal sealed class LauncherForm : Form
    {
        private readonly string _root;
        private readonly int _port;
        private readonly Label _status;
        private readonly ProgressBar _bar;
        private readonly Button _open;
        private readonly Button _logs;
        private readonly Button _stop;
        private Process _server;

        public LauncherForm()
        {
            _root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            int parsedPort;
            _port = int.TryParse(Environment.GetEnvironmentVariable("MAXMA_API_PORT"), out parsedPort) && parsedPort > 0
                ? parsedPort
                : 8000;

            Text = "MaxmaHere";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 210);
            Font = new Font("Microsoft YaHei UI", 9f);

            _status = new Label { AutoSize = false, Bounds = new Rectangle(18, 18, 424, 52), Text = "正在准备…" };
            _bar = new ProgressBar { Bounds = new Rectangle(18, 78, 424, 12), Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 0 };
            _open = new Button { Text = "打开界面", Bounds = new Rectangle(18, 110, 120, 32), Enabled = false };
            _logs = new Button { Text = "打开日志", Bounds = new Rectangle(150, 110, 100, 32) };
            _stop = new Button { Text = "停止并退出", Bounds = new Rectangle(258, 110, 120, 32) };
            var hint = new Label
            {
                Bounds = new Rectangle(18, 156, 424, 42),
                ForeColor = SystemColors.GrayText,
                Text = "首次启动会解压内置运行时（几秒）。数据、会话、凭据都在本目录 data\\ 内。",
            };

            _open.Click += (s, e) => OpenUi();
            _logs.Click += (s, e) => OpenFolder(Path.Combine(_root, "data", "logs"));
            _stop.Click += (s, e) => Close();
            FormClosing += (s, e) => StopServer();

            Controls.AddRange(new Control[] { _status, _bar, _open, _logs, _stop, hint });
            Shown += (s, e) => ThreadPool.QueueUserWorkItem(_ => StartAll());
        }

        // ---- 启动流程（后台线程；UI 通过 Invoke 更新） --------------------------

        private void StartAll()
        {
            try
            {
                // 已有健康实例：直接开浏览器，退出。
                if (IsHealthy())
                {
                    Ui(() => { _status.Text = "已经有一个 MaxmaHere 在运行，正在打开浏览器…"; });
                    OpenUi();
                    Ui(Close);
                    return;
                }

                string missing;
                if (!EnsureRuntime(out missing))
                {
                    Fail(missing);
                    return;
                }

                if (!Preflight(out missing))
                {
                    Fail(missing);
                    return;
                }

                Ui(() => { _status.Text = "正在启动 MaxmaHere…"; _bar.Style = ProgressBarStyle.Marquee; _bar.MarqueeAnimationSpeed = 30; });
                StartServer();
                Thread.Sleep(1200);
                OpenUi();
                Ui(() =>
                {
                    _status.Text = "MaxmaHere 正在运行：" + Url();
                    _bar.MarqueeAnimationSpeed = 0;
                    _bar.Style = ProgressBarStyle.Continuous;
                    _open.Enabled = true;
                    _stop.Text = "停止并退出";
                });
            }
            catch (Exception ex)
            {
                Fail("启动过程出错：" + ex.Message);
            }
        }

        /// <summary>解压运行时。返回 false 时 missing 里是可读原因。</summary>
        private bool EnsureRuntime(out string reason)
        {
            reason = null;
            string xz = Path.Combine(_root, "bun.exe.xz");
            string runtimeDir = Path.Combine(_root, "data", "runtime");
            string bun = Path.Combine(runtimeDir, "bun.exe");
            string stamp = Path.Combine(runtimeDir, ".xz-stamp");
            if (!File.Exists(xz)) return true; // 没有 .xz：可能是「裸 bun.exe」布局，交给 Preflight 判

            long xzSize = new FileInfo(xz).Length;
            string old = File.Exists(stamp) ? File.ReadAllText(stamp).Trim() : "";
            if (File.Exists(bun) && old == xzSize.ToString()) return true;

            Ui(() => _status.Text = "首次启动：正在解压内置运行时（约 100 MB，几秒）…");
            Directory.CreateDirectory(runtimeDir);
            string xzTool = Path.Combine(_root, "tools", "xz.exe");
            if (!File.Exists(xzTool)) { reason = "缺少 tools\\xz.exe，压缩包解压不完整，请重新解压整个包。"; return false; }

            string tmp = bun + ".tmp";
            using (var proc = new Process())
            {
                proc.StartInfo = new ProcessStartInfo(xzTool, "-d -c \"" + xz + "\"")
                {
                    CreateNoWindow = true, UseShellExecute = false,
                    RedirectStandardOutput = true, RedirectStandardError = true,
                };
                proc.Start();
                using (var outStream = File.Create(tmp))
                {
                    proc.StandardOutput.BaseStream.CopyTo(outStream);
                }
                string err = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                if (proc.ExitCode != 0 || !File.Exists(tmp) || new FileInfo(tmp).Length < 80L * 1024 * 1024)
                {
                    try { File.Delete(tmp); } catch { }
                    reason = "解压运行时失败（可能被杀毒软件拦截或文件损坏）。\n\n" +
                             (string.IsNullOrWhiteSpace(err) ? "" : err.Trim() + "\n\n") +
                             "处理：删除 data\\runtime 后重试；仍失败就重新解压整个压缩包。";
                    return false;
                }
            }
            if (File.Exists(bun)) File.Delete(bun);
            File.Move(tmp, bun);
            File.WriteAllText(stamp, xzSize.ToString());
            return true;
        }

        private bool Preflight(out string reason)
        {
            reason = null;
            Ui(() => _status.Text = "正在自检…");
            foreach (var rel in RequiredFiles())
            {
                if (!File.Exists(Path.Combine(_root, rel)))
                {
                    reason = "解压不完整，缺少文件：" + rel + "\n\n请重新解压整个压缩包（不要只解压部分文件）。";
                    return false;
                }
            }

            try
            {
                string probe = Path.Combine(_root, "data", ".write-test");
                Directory.CreateDirectory(Path.Combine(_root, "data"));
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
            }
            catch
            {
                reason = "无法写入 data 目录。请把包解压到可写位置（不要放在 Program Files 或只读目录）。";
                return false;
            }

            var drive = new DriveInfo(Path.GetPathRoot(Path.Combine(_root, "data")));
            if (drive.IsReady && drive.AvailableFreeSpace < 200L * 1024 * 1024)
            {
                reason = "磁盘剩余空间不足 200 MB（当前 " + (drive.AvailableFreeSpace / 1024 / 1024) + " MB），请换一个空间足够的盘。";
                return false;
            }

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
                    reason = "运行时校验清单内容异常：tools\\runtime-manifest.txt";
                    return false;
                }
                string got = Sha256(bun);
                if (!string.Equals(got, want, StringComparison.OrdinalIgnoreCase))
                {
                    reason = "运行时文件校验失败（通常是杀毒软件删除或截断了它）。\n\n" +
                             "处理：删除 data\\runtime 整个目录，重新启动会自动解压。";
                    return false;
                }
            }

            if (PortBusy())
            {
                string owner = PortOwner();
                reason = "端口 " + _port + " 被「" + owner + "」占用，MaxmaHere 不会去关别的程序。\n\n" +
                         "改用其他端口：命令行执行  set MAXMA_API_PORT=8123  后重新启动。";
                return false;
            }
            return true;
        }

        private void StartServer()
        {
            string bun = Path.Combine(_root, "data", "runtime", "bun.exe");
            if (!File.Exists(bun)) bun = Path.Combine(_root, "bun.exe");
            var psi = new ProcessStartInfo(bun, "run \"" + Path.Combine(_root, "server.js") + "\"")
            {
                WorkingDirectory = _root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            psi.EnvironmentVariables["MAXMA_BUNDLE_DIR"] = _root;
            psi.EnvironmentVariables["MAXMA_EXE_DIR"] = _root;
            psi.EnvironmentVariables["MAXMA_DATA_DIR"] = Path.Combine(_root, "data");
            psi.EnvironmentVariables["PI_CODING_AGENT_DIR"] = Path.Combine(_root, "data", "pi");
            psi.EnvironmentVariables["MAXMA_ENV"] = "production";
            psi.EnvironmentVariables["MAXMA_API_PORT"] = _port.ToString();
            psi.EnvironmentVariables["MAXMA_BUN_PORT"] = _port.ToString();

            Directory.CreateDirectory(Path.Combine(_root, "data", "logs"));
            string logPath = Path.Combine(_root, "data", "logs", "server.log");
            var log = new StreamWriter(new FileStream(logPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite), Encoding.UTF8) { AutoFlush = true };
            log.WriteLine("===== {0:yyyy-MM-dd HH:mm:ss} start =====", DateTime.Now);

            _server = new Process { StartInfo = psi, EnableRaisingEvents = true };
            _server.OutputDataReceived += (s, e) => { if (e.Data != null) lock (log) log.WriteLine(e.Data); };
            _server.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (log) log.WriteLine(e.Data); };
            _server.Exited += (s, e) =>
            {
                lock (log) log.WriteLine("===== server exited =====");
                Ui(() =>
                {
                    _status.Text = "MaxmaHere 已停止。详见 data\\logs\\server.log";
                    _open.Enabled = false;
                    _bar.MarqueeAnimationSpeed = 0;
                });
            };
            _server.Start();
            _server.BeginOutputReadLine();
            _server.BeginErrorReadLine();
        }

        private void StopServer()
        {
            try
            {
                if (_server != null && !_server.HasExited)
                {
                    // 用 taskkill /T 连子进程一起收：直接 Kill 会留下 bun 的孙进程。
                    Process.Start(new ProcessStartInfo("taskkill", "/PID " + _server.Id + " /T /F")
                    { CreateNoWindow = true, UseShellExecute = false }).WaitForExit(4000);
                }
            }
            catch { }
        }

        // ---- 工具 -------------------------------------------------------------

        private string Url() { return "http://127.0.0.1:" + _port + "/"; }

        private void OpenUi()
        {
            try { Process.Start(new ProcessStartInfo(Url()) { UseShellExecute = true }); } catch { }
        }

        private void OpenFolder(string path)
        {
            try { Directory.CreateDirectory(path); Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); } catch { }
        }

        private bool IsHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(Url() + "api/health");
                req.Timeout = 1500;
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

        private IEnumerable<string> RequiredFiles()
        {
            string list = Path.Combine(_root, "tools", "required-files.txt");
            if (File.Exists(list))
            {
                foreach (var line in File.ReadAllLines(list))
                {
                    var t = line.Trim();
                    if (t.Length > 0 && !t.StartsWith("#")) yield return t;
                }
                yield break;
            }
            // 清单缺失时的兜底：与 precheck.ps1 的默认清单保持一致。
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
                foreach (var b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        private void Ui(Action action)
        {
            try { if (IsHandleCreated) Invoke(action); else action(); }
            catch { }
        }

        private void Fail(string reason)
        {
            Ui(() =>
            {
                _status.Text = "自检失败";
                _bar.MarqueeAnimationSpeed = 0;
                MessageBox.Show(this, reason + "\n\n日志：data\\logs\\server.log", "MaxmaHere 无法启动",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            });
        }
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
