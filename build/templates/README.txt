MaxmaHere 便携版 · 使用说明
==============================

这份说明对应刚下载的便携包。最常见的失败都发生在「解压」和「启动方式」两步，
启动器会先做一次自检，失败时会打印原因，并把详细日志写到 data\logs\precheck.log。

一、解压（最容易出错的一步）
1. 把压缩包复制到一个纯英文、非系统、有写入权限的目录，推荐：D:\MaxmaHere
   不建议：C:\Program Files、OneDrive 目录、以及压缩包自己所在的那层目录。
2. 右键压缩包 → 全部解压缩，目标路径选 D:\MaxmaHere。
   磁盘剩余空间请留够 200 MB 以上。
3. 解压完成后，目录里应该有：MaxmaHere.bat、server.js、tools、data、web 这几个文件和文件夹。
   如果解出来多套一层文件夹（例如里面有另一个同名文件夹），请从里面那个目录再启动。

二、启动
1. 双击 MaxmaHere.exe（推荐）。
   如果提示缺少 .NET Framework（极少见），改双击 MaxmaHere.bat，效果一样。
   不要双击 bun.exe、server.js、bun.exe.xz —— 那些文件不是入口，点了只会报错或没反应。
2. 首次启动会先把内置运行时解压到 data\runtime，稍等几秒，随后浏览器自动打开
   http://127.0.0.1:8000
3. 请保持这个命令窗口开着：关掉窗口等于停止 MaxmaHere。
4. 两个入口的日志文件名不同，排障时别找错：
   - MaxmaHere.bat（先跑 tools\precheck.ps1 自检）→ data\logs\precheck.log；
   - MaxmaHere.exe（图形启动器）→ data\logs\launcher.log（启动器自己）和
     data\logs\server.log（后端服务）。
   MaxmaHere.exe 没有数字签名，首次运行 Windows 可能弹 SmartScreen：
   点「更多信息」→「仍要运行」即可继续。这是未签名程序的默认提示，不是病毒拦截。

三、停止与改端口
- 双击 Stop MaxmaHere.bat：只结束 MaxmaHere 自己，不会动占用 8000 端口的其他程序。
- 如果 8000 被别的程序占用：在命令行执行  set MAXMA_API_PORT=8123 ，
  再双击 MaxmaHere.bat，浏览器会打开 http://127.0.0.1:8123。

四、启动失败怎么办
启动器打印的「自检失败：...」会指出具体原因，对照处理：
- 缺少文件 / 解压不完整：解压被中断，或杀毒软件跳过了部分文件。重新解压整个压缩包。
- 运行时文件校验失败：data\runtime\bun.exe 被杀毒软件截断或删除。删除 data\runtime
  整个目录，再双击 MaxmaHere.bat（会自动重新解压）。
- 端口 被 XXX 占用：按上面的方法换端口。
- 磁盘空间不足：换到剩余空间 200 MB 以上的盘，再重新解压。
- 无法写入 data：不要解压到 Program Files、OneDrive 等不可写位置，换到 D 盘等可写目录。

如果没有 bash（不影响使用）
--------------------------
命令执行会自动切到 PowerShell，Maxma 照常工作。想让 Agent 用 bash 语法，二选一：
- 命令行执行：winget install --id Git.Git -e --source winget
- 或下载官方安装包：https://git-scm.com/download/win
装完重启 MaxmaHere 即可。当前状态可在「设置 → 维护 → 命令执行环境」查看。

五、数据与卸载
会话记录、配置、登录凭据、插件数据全部存放在 data\ 目录内，不会写到系统目录。
想要彻底卸载，删掉整个解压目录即可。

六、要真正对话
启动后请在「模型」里选一个供应商（DeepSeek、OpenRouter、本地服务等）。

关于随包的 Magpie
----------------
本包内含 Magpie 桌面端（第三方开源项目，MIT 许可）。它是把各家 AI 服务的订阅与
API Key 汇总成本地网关的工具，装好后 Maxma 会自动识别，一条配置就能用上全部模型。

你不用做任何准备：首次启动 MaxmaHere 时会自动展开并拉起 Magpie，
它会出现自己的窗口与托盘图标，在那里登录/填入你的 AI 服务账号即可。
之后回到 Maxma，「模型渠道」页会自动出现 Magpie 渠道并同步模型列表。

- 如果你机器上本来就装了 Magpie 并且在运行，Maxma 会直接用你那一份，
  不会启动第二份，你的配置、订阅和用量历史都不受影响。
- 不想用 Magpie：设置环境变量 MAXMA_NO_MAGPIE=1 后再启动，或在「模型渠道」页停用它。
  不装/不用都不影响 Maxma 的其它渠道。
- Magpie 的版本、许可与来源记录在 resources\magpie\SOURCE.json，
  MIT 署名在 resources\magpie\THIRD-PARTY-NOTICE.md。
