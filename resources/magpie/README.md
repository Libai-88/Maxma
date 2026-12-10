# 可选组件：Magpie

本目录内是 **Magpie 官方安装包**（`magpie-windows-amd64.exe`），原样分发，未作任何修改。

Magpie 是独立开源项目（MIT 许可），不是 Maxma 的一部分。它把你在各家 AI 服务上的
订阅与 API Key 汇总成一个本地网关，Maxma 能自动识别并接入，**一条配置就能用上
全部模型**，不必在 Maxma 里逐家填 Key。

> 上游：<https://usemagpie.ai> · 源码：<https://github.com/yetone/magpie>
> 许可与署名：见同目录 `THIRD-PARTY-NOTICE.md`

## 要不要装

| 你的情况 | 建议 |
|---|---|
| 已经在用 Magpie | **不用装**，Maxma 会自动识别 |
| 想用多家模型但懒得逐个配 Key | 装，最省事 |
| 只用 Maxma 自带免费渠道 | **不用装**，自带渠道照常可用 |

不装完全不影响 Maxma 使用。

## 怎么装

1. 双击本目录里的 **`Install-Magpie.bat`**。
   （安装包是 xz 压缩的 `magpie-windows-amd64.exe.xz`——113MB 压到 36MB，占了
   整包近三成，所以不直接发原文件；脚本在首次运行时解压到 `data\runtime` 再启动，
   约 10 秒。解压出的就是官方原包，SHA-256 与 `SOURCE.json` 一致。）
2. 按提示完成安装，启动 Magpie，在它里面登录/填入你的 AI 服务账号。
3. 重启 Maxma（或打开 Maxma 的「模型渠道」页面点一次「同步」）。
4. Magpie 会作为一个渠道自动出现，模型列表随你在 Magpie 里的配置更新。

## 装完之后

- Maxma 检测的是本机 `127.0.0.1:3425`；你在 Magpie 里改过端口也能自动发现。
- Magpie 自己会更新，Maxma 不干预它的版本。
- 想卸载 Magpie：用它的卸载程序，或执行 `magpie uninstall`。Maxma 不受影响。

## 出问题

- **Maxma 里看不到 Magpie 渠道**：确认 Magpie 正在运行（托盘图标在），
  然后在「模型渠道」页点「同步」。仍未出现则重启 Maxma。
- **渠道出现但模型为空**：说明 Magpie 里还没配任何供应商，去 Magpie 里加一个。

## 安全提示

安装包来自官方发布渠道，SHA-256 记录在同目录 `SOURCE.json`，可自行核对。
Windows 首次运行未签名程序可能弹 SmartScreen 提示，选择「更多信息 → 仍要运行」。
