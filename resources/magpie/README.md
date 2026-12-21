# 随包组件：Magpie 桌面端

本目录内是 **Magpie 官方桌面应用本体**（`magpie-windows-amd64.exe`），原样分发，未作任何修改。
它是完整应用（窗口 + 托盘 + 快捷面板 + web 界面），不是安装程序——直接运行即可。

Magpie 是独立开源项目（MIT 许可），不是 Maxma 的一部分。它把你在各家 AI 服务上的
订阅与 API Key 汇总成一个本地网关，Maxma 能自动识别并接入，**一条配置就能用上
全部模型**，不必在 Maxma 里逐家填 Key。

> 上游：<https://usemagpie.ai> · 源码：<https://github.com/yetone/magpie>
> 许可与署名：见同目录 `THIRD-PARTY-NOTICE.md`

## 便携包里的行为

用户**不需要解压、不需要安装、不需要手动启动**。首次启动 MaxmaHere 时：

1. `desktop/electron/magpie-boot.cjs` 先探测本机 `127.0.0.1:3425`（并读取
   `~/.config/magpie/gateway.json` 里的自定义端口）。
2. 网关已在运行 → 直接沿用，什么都不做。你原有那份的配置、订阅、用量都不受影响。
3. 网关没跑但你装过 Magpie → 拉起**你自己那份**（配置在里面，版本通常更新）。
4. 都没有 → 用随包的 `tools\xz.exe` 把本目录的 `.xz` 解压到 `data\runtime\`
   （带尺寸戳缓存，只解一次），再以图形界面启动。

## 为什么用 xz 压缩

111 MB 的二进制占了整包近三成。压成 xz 后 36 MB，首次启动解压约 10 秒，
字节与官方包完全一致（解压结果 SHA-256 与 `SOURCE.json` 相符）。

`xz.exe` 与 `liblzma-5.dll` 必须**同目录**（Windows 先找 exe 所在目录），
构建脚本会一起拷进 `tools\`。

## 关闭 Magpie

- 临时：在「模型渠道」页停用该渠道。
- 整机关闭：启动前设 `MAXMA_NO_MAGPIE=1`，桌面壳不会探测也不会拉起。

不启用完全不影响 Maxma 使用，自带免费渠道照常可用。

## 出问题

- **看不到 Magpie 渠道**：确认 Magpie 在运行（托盘图标在），然后在「模型渠道」页点「同步」。
- **渠道出现但模型为空**：说明 Magpie 里还没配任何供应商，去它的界面里加一个。
- **解压失败**：确认 `resources\maxma\tools\xz.exe` 与 `liblzma-5.dll` 都在；
  日志见 `data\logs\desktop-backend.log` 中的 `[magpie-boot]` 行。

## 安全提示

安装包来自官方发布渠道，SHA-256 记录在同目录 `SOURCE.json`，可自行核对。
Windows 首次运行未签名程序可能弹 SmartScreen 提示，选择「更多信息 → 仍要运行」。
