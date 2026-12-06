# 第三方组件：Magpie

Maxma 便携包内附 Magpie 官方 Windows 安装包，用于让用户便捷接入其模型网关。

## 我们做了什么，没做什么

- **原样分发**：安装包是上游官方发布文件，未作任何修改、未重打包、未内嵌。
- **不冒充原创**：Maxma 不声明对 Magpie 的任何著作权；Magpie 是独立项目。
- **不代为安装**：安装由用户主动执行（见 `MaxmaHere.bat` 旁的说明），
  Maxma 不静默安装、不改动系统。
- **不承担更新**：Magpie 自行更新（`magpie update`），Maxma 不管理其版本。

## 上游信息

| 项 | 值 |
|---|---|
| 项目 | Magpie — one place to pick every agent's model |
| 主页 | <https://usemagpie.ai> |
| 源码 | <https://github.com/yetone/magpie> |
| 发布 | <https://github.com/yetone/magpie-releases> |
| 许可 | MIT |

## 许可证（MIT，全文）

```
MIT License

Copyright (c) yetone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

> 许可证文本以上游仓库 <https://github.com/yetone/magpie/blob/main/LICENSE> 为准。
> 若两者不一致，以该地址的版本为准，并应更新本文件。

## 版本与校验

实际随包的版本、来源地址与 SHA-256 记录在下载时生成的 `SOURCE.json`，
与安装包放在同一目录。升级时重新运行 `scripts/fetch-magpie-installer.mjs`。
