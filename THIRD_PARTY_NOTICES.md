# Third-party notices

## dsh-meme

- Upstream: https://github.com/yyh-001/dsh-meme
- Version ported: 0.1.85
- License: MIT
- Ported files: `bun-shared/dsh-meme/memes.ts` (core pack/index/search logic; `node:sqlite` changed to `bun:sqlite`, DSH tool/IM layers removed)
- Upstream copyright: Copyright (c) 2026 Selfloom contributors

The MIT license text is reproduced in `bun-shared/dsh-meme/LICENSE`.

## Office preview

Workbench 的只读 Office 预览使用以下 npm 包，均为运行时动态加载：

- `docx-preview` 0.4.1 — Apache-2.0，https://github.com/VolodymyrBaydalka/docxjs
- `read-excel-file` 9.3.20 — MIT，https://gitlab.com/catamphetamine/read-excel-file
- `pptx-preview` 1.0.7 — ISC；npm 发布包可免费用于个人与商业项目，上游源码不随包提供。https://www.npmjs.com/package/pptx-preview

`pptx-preview` 自身依赖 `jszip`、`lodash`、`echarts`、`tslib`、`uuid`，其许可证随各自 npm 包分发。

## Office generation

- `pptxgenjs` 4.0.1 — MIT，https://github.com/gitbrent/PptxGenJS
- `fflate` 0.8.3 — MIT，https://github.com/101arrowz/fflate
- 用途：`bun-sidecar/src/tools/pptx.ts` 生成原生可编辑 PPTX（文本框、形状、演讲者备注），不生成图片幻灯片；
  `sanitizePptxPackage` 用 fflate 重打包并移除 `[Content_Types].xml` 中指向缺失部件的 Override。
- 依赖：`jszip`、`image-size`、`https`，许可证随各自 npm 包分发。

## Presentation templates

工作台「演示」面板的内置模板来自 ppt-master 的手写版式系统：

- Upstream: https://github.com/hugohe3/ppt-master
- License: MIT
- Upstream copyright: Copyright (c) 2025-2026 Hugo He
- Source path: `skills/ppt-master/templates/layouts/`
- Vendored files: `dev_docs/deck-template-source/` 下的版式结构稿
  （`report_core` 13 页、`presentation_core` 20 页、`presentation_core_43` 16 页）
- 用途：`scripts/gen-deck-templates.mjs` 把这些 SVG 结构稿编译成
  `web/src/lib/deckTemplates/*.json` 与 `bun-sidecar/src/tools/deck-templates.json`，
  作为演示面板的模板画廊数据。

上游许可证原文见 `dev_docs/deck-template-source/LICENSE-ppt-master.txt`。

只使用版式结构稿（几何 + 占位符），未引入该项目的 Python 运行时代码。


## 本地语音识别（whisper.cpp）

- Upstream: https://github.com/ggml-org/whisper.cpp
- Version locked: b5907 (`whisper-bin-x64.zip` 官方预编译，SHA-256 `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b`)
- Model: `ggml-base-q5_1.bin`（HF revision `5359861c739e955e79d9a303bcbc70fb988958b1`，SHA-256 `422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898`）
- License: MIT，Copyright (c) 2023-2026 The ggml authors
- 随包路径：`resources/maxma/whisper/`（含 `LICENSE.whisper.cpp`）

## 本地中文朗读（Piper TTS）

- Upstream: https://github.com/rhasspy/piper
- Version locked: release `2023.11.14-2` `piper_windows_amd64.zip`（SHA-256 `f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea`）
- Voice model: `zh_CN-huayan-medium`（来自 `rhasspy/piper-voices`，SHA-256 `9929917bf8cabb26fd528ea44d3a6699c11e87317a14765312420be230be0f3d`）
- License: MIT，Copyright (c) 2022 Michael Hansen（Piper 源码与声库模型卡均为 MIT；`piper_phonemize` 内含 espeak-ng 数据，espeak-ng 为 GPL-3.0 构建期预编译依赖，仅作为独立可执行子进程调用）
- 随包路径：`resources/maxma/tts/`（含 `LICENSE.piper.md`）

## 上游参考移植（Opensky）

- Upstream: https://github.com/saadkamal/opensky
- Commit locked: `20b21ac1b82d2a05b92a70ff3d1d26b76f81ac3a`（v0.9.12）
- License: MIT
- 借鉴/移植零件：`app/speech.js`（`Room` 底噪自适应公式，移植至 `desktop/electron/voice-vad.cjs`）、`app/whisper.js`（`PackagedServer` 生命周期与随机 `--request-path`、相对模型路径防代码页问题，移植至 `desktop/electron/voice-whisper.cjs` 与 `scripts/prepare-voice-runtime.mjs`）、`app/controls/windows-helper.cs`（UIA 进程外隔离思路，见 `desktop/helper/UiaControls.cs`）

## 编码对标契约参考（OpenAI Codex）

- Upstream: https://github.com/openai/codex
- License: Apache-2.0
- 借鉴范围（未修改任何上游仓库代码）：`codex-rs/core/src/tools/handlers/shell_spec.rs` 的 `exec_command`/`write_stdin` 参数命名与交互语义（落到 `bun-sidecar/src/tools/terminal.ts`）、`codex-rs/core/assets/tools/apply_patch.lark` 补丁文法与匹配语义（落到 `bun-sidecar/src/tools/patch-parser.ts` 与 `apply-patch.ts`，文件头标注 `Ported/adapted from openai/codex (Apache-2.0)`）。

## ConPTY 创建参数参考（microsoft/node-pty）

- Upstream: https://github.com/microsoft/node-pty
- License: MIT，Copyright (c) 2012-2015, Christopher Jeffrey (https://github.com/chjj/)
- 参考零件：`src/win/conpty.cc` 中 ConPTY 子进程 `STARTUPINFOEX` 的 `dwFlags |= STARTF_USESTDHANDLES` 且 `hStdInput/hStdOutput/hStdError` 置空做法（避免 Windows 把宿主标准管道填给子进程导致串台），落于 `desktop/pty-host/PtyHost.cs`（文件头已注明）。
