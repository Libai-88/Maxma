# xz (XZ Utils)

随 MaxmaHere 便携包分发，用途只有一个：把 `bun.exe` 压成 `bun.exe.xz`，
首次启动时解压回原样。

## 为什么需要它

`bun.exe` 是单文件运行时，94 MB，是便携包第二大项。

- **UPX 不可用**：Bun 用的 JavaScriptCore 引擎含自修改代码，UPX 压缩后
  二进制静默崩溃（`-9 --lzma` 报不出 `--version`，NRV 模式段错误）。
  这是引擎性质决定的，换参数也修不好。
- **xz 可用**：`-9` 压到 25 MB（27%），解压约 1.2 秒，字节完全一致。

## 为什么连 DLL 一起带

官方 Windows 版 `xz.exe` 是**动态链接** `liblzma-5.dll` 的，不是单文件。
2026-12-13 的 CI 实测：干净 Windows runner 上只带 `xz.exe` 会以
`0xC0000139`（ENTRYPOINT_NOT_FOUND）退出——本机之所以能跑，是因为
PATH 里有 MSYS2/Git 的 `liblzma-5.dll`，用户机器上未必有。
所以 `xz.exe` 与 `liblzma-5.dll` 必须**同目录**分发（Windows 会先找
exe 所在目录）；构建脚本会同时拷进 `tools\`，启动器与冒烟脚本都按
这个布局验。

## 为什么不自己实现解压

便携包不该要求用户预装解压工具。两个文件合计约 319 KB，随包携带后
用户无需任何外部依赖；自己写一个 xz 解码器不值得。

## 许可

XZ Utils 以 0BSD 发布（部分历史代码 LGPL-2.1+）。本仓库原样分发官方
二进制，未作修改，仅使用其解压功能。完整许可见上游发行包。

- 上游：<https://tukaani.org/xz/>
- 版本：5.8.3
- 文件：`xz.exe`（主程序）+ `liblzma-5.dll`（运行时依赖，同版本）
- 校验：见同目录 `SOURCE.json`
