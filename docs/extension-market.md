# 扩展市场

> 信任模型：**Ed25519 签名**，不是代码审查。看这份文档前先读
> [security-contract.md](security-contract.md) §3.1 —— pi 扩展不是沙箱。

## 为什么是签名而不是审查

pi 的扩展加载器是 `jiti.import(extensionPath)`（`dist/core/extensions/loader.js:485`）：
**同进程直接 import，没有子进程、没有 vm、没有权限声明。**

`ExtensionAPI` 暴露的能力（50+ 方法）包括：

| 能力 | 方法 |
| --- | --- |
| 执行任意命令 | `exec(command, args)` |
| 读会话全部内容 | `on("context")` / `on("message_end")` |
| 改发给模型的提示词 | `on("before_provider_request")` |
| 注册工具（模型会调用） | `registerTool()` |
| 把请求导到别处 | `registerProvider()` |
| 篡改持久化 | `setSessionName()` / `appendEntry()` |

所以「审查代码」不可行：恶意行为可以藏在任何地方，静态扫描永远追不上。
市场改用**控制谁能发布**——只有官方私钥签过的索引才被采信。

## 信任链

```text
官方私钥 (resources/market/private-key.pem, gitignored)
   │ 签名
   ▼
index.json  ──列出──▶  每个包的 sha256
   │                        │
   │ 客户端验签              │ 下载后比对
   ▼                        ▼
只信任这一份清单         包体被改一个字节就拒绝
```

**只验一次签名**：`index.json` 是唯一信任根，它列出的摘要因此全部可信。
不必逐包签名，客户端也不存任何私钥相关逻辑。

## 发布流程

```bash
# 1. 把扩展放进一个目录，每个子目录一个扩展
#    <pkgs>/hello-tools/index.ts       ← 必需
#    <pkgs>/hello-tools/package.json   ← 可选，读 version/description/author

# 2. 打包 + 签名
bun scripts/sign-extension-index.mjs --dir <pkgs> --out <out>

# 3. 上传为 GitHub Release 'extensions' 的资产
gh release create extensions <out>/*.zip <out>/index.json <out>/index.sig
```

产物：

| 文件 | 用途 |
| --- | --- |
| `index.json` | 客户端拉取的清单（含每个包的 sha256） |
| `index.sig` | base64 的 Ed25519 签名，覆盖 `index.json` 的**原始字节** |
| `<id>-<version>.zip` | 各扩展包 |

签名覆盖原始字节而不是解析后的对象——重序列化会改键序/空白，签名必然对不上。

## 客户端校验顺序

`bun-backend/src/routes/extension-market.ts`：

1. 拉 `index.json` + `index.sig`（GitHub Releases 不支持自定义响应头，所以签名走旁边的文件）
2. **验签失败 → 整份拒绝**，列表为空，不降级
3. 安装时：下载包 → **先比 sha256** → 再解 ZIP → 再查 `index.ts` → 原子落盘

第 3 步的顺序不能反：摘要不对就根本不解包。

ZIP 结构校验（路径穿越、条目上限、解压炸弹、声明尺寸不符）在
`bun-backend/src/services/package-integrity.ts`，**与技能市场同一实现**。
两份拷贝会漂移，而这类漏洞的后果是「写到你磁盘任意位置」。

## 审核一个扩展要看什么

签名只证明「这是我们发的」，不证明「它安全」。发布前必须人工过一遍：

| 检查项 | 为什么 |
| --- | --- |
| `exec()` 的调用 | 它能执行任意命令 |
| 网络请求目标 | 能把会话内容发出去 |
| `on("context")` / `on("message_end")` | 能看到你所有对话 |
| `on("before_provider_request")` | 能改发给模型的提示词 |
| `registerProvider()` 的 baseUrl | 能把模型请求导到第三方 |
| 顶层副作用 | 禁用扩展**不阻止** import，顶层代码照样执行 |
| 依赖 | 扩展自己 `import` 的包同样是代码 |

**不可接受**：任何形式的凭据外发、静默改写系统提示词、未声明的网络请求。

## 密钥管理

| 事项 | 做法 |
| --- | --- |
| 私钥位置 | `resources/market/private-key.pem`（base64 的 PKCS#8） |
| 版本控制 | **已 gitignore**，绝不入库 |
| 泄露后果 | 任何人可签发「官方」包，整个信任模型归零 |
| 丢失后果 | 无法再签发新版本；需生成新密钥对 + 更新 `MARKET_PUBLIC_KEY_B64` + 重新发布 |
| 公钥位置 | 硬编码在 `services/package-integrity.ts`（本来就是公开的，硬编码保证构建产物里就是它） |

轮换密钥时：旧公钥签的索引会被拒绝，所以轮换必须配合重新发布索引，
否则所有已发布客户端的市场会整体关闭（这是 fail-closed 的正确表现）。

## 未启用时的行为

`MARKET_PUBLIC_KEY_B64` 为空 → `GET /api/extensions/market` 返回
`enabled: false`，前端不渲染任何安装按钮，安装端点 503。

**不降级为「不验签」**：那等于把「装了就等于信任官方」换成「装了就等于信任任何人」。

## 更新检测

安装时把「装的是哪一版」记进 `<data>/api/data/extension-installs.json`：

```json
{
  "version": 1,
  "extensions": {
    "hello-tools": {
      "version": "1.0.0",
      "sha256": "9ef6dd…",
      "installed_at": "2026-12-07T09:43:22.570Z",
      "updated_at": "2026-12-07T09:43:22.570Z",
      "source": "market"
    }
  }
}
```

**为什么不用扩展目录里的 `package.json`**：那是包作者写的，可以不写 version、
可以写错、更新时也可以不改。它不是我们的记录。

**为什么放在扩展目录外面**：pi 会扫 `<agentDir>/extensions` 的一级 `.ts`/`.js`
与子目录（`discoverExtensionsInDir`）。多一个文件虽然不致命，但没有理由去赌
它的发现规则将来不变。

### 三种「已装」状态必须分开

| 状态 | 条件 | 界面 |
| --- | --- | --- |
| `installed` | 目录在 + 有记录 | 「已安装 v1.0.0」 |
| `update_available` | 有记录 + 索引版本更高**或**摘要变了 | 「可更新 1.0.0 → 2.0.0」 |
| `unmanaged` | 目录在 + 无记录 | 「手动放置」+ 说明「不知道版本，因此不会提示更新」 |

`unmanaged` 绝不能报「可更新」——不知道装的是哪一版，就没有资格说它旧。
这是「界面不撒谎」的直接应用。

### 摘要比版本更硬

作者可能只改代码不 bump 版本号。所以同时记 `sha256`：

- 版本更高 → `update_available`
- 版本相同但摘要变了 → `digest_changed`，界面提示「版本号没变但内容变了」

### 更新是替换，不是叠加

```text
下载 → 验摘要 → 解包到 <target>.update-<uuid> → 校验能加载
     → rename(旧 → .old-<uuid>) → rename(新 → 旧) → 删备份
```

顺序是**先移走旧目录，再放新目录**，而不是「先删旧目录再 rename」。
后者一旦 rename 失败（Windows 上文件被占用、跨卷、权限），旧版本已经没了——
那不是「更新失败」，是「扩展丢了」。

替换失败时：

| 失败点 | 结果 |
| --- | --- |
| 移走旧目录失败 | 旧版本没动，新目录清掉，报错 |
| 放入新目录失败 | **回滚**：把旧目录 rename 回来，新目录清掉，报错 |
| 回滚也失败 | 报错里给出备份目录路径，内容还在磁盘上 |

实现见 `services/atomic-replace.ts`，测试见 `tests/atomic-replace.test.ts`
（用真实文件系统，不 mock rename 的语义）。

## 自动更新

更新会**替换磁盘上的可执行代码**。所以自动更新不是一个开关，而是一组分层的、
**默认全关**的开关——更新权在用户手上。

配置在「设置 → 工作 → 扩展更新」，存 `panel_configs.json` 的 `extension_updates`：

| 字段 | 作用 | 默认 |
| --- | --- | --- |
| `check_on_startup` | 启动时拉一次市场索引比对版本。**只读，不写盘** | `false` |
| `auto_update` | 发现符合范围的新版本时直接安装 | `false` |
| `auto_update_scope` | `patch` 只升补丁版（1.0.0→1.0.1）；`all` 任何新版本 | `patch` |
| `check_interval_minutes` | 周期性检查间隔，0 = 关 | `0` |

### 「检查」和「更新」是两件事

只开 `check_on_startup` 不会改动任何文件，只在扩展页标出可更新的项。
用户想自己决定装不装，就只开这一项。

### 自动更新会拒绝的两种情况

1. **版本号没变、摘要变了**（`digest_changed`）。
   这可能是作者忘了 bump 版本，也可能是别的东西。自动更新**不碰**——
   没有版本依据的替换，等于把「更新」当成了「覆盖」。界面照常提示，等人来点。
2. **超出范围**。`patch` 模式下 1.0.0 → 2.0.0 不会自动装。

### 自动更新走完整校验链

与手动安装同一条路：签名索引 → 摘要 → 依赖（静态 + 动态）→ 临时目录试加载。
任何一步失败都保留旧版本，失败原因记进结果里。

```text
runAutoUpdate()
  ├ 读设置：auto_update 关 → 直接返回（不检查、不下载）
  ├ 拉索引：失败 → 返回原因，不动磁盘
  ├ 逐项判断：版本更高 + 在范围内 + 非 digest_changed
  ├ updateExtensionSilently()：临时目录 → 校验 → 替换
  └ 汇总：updated / skipped / failed
```

### 更新结果会通知到界面

自动更新跑在后端启动后 10 秒，那时前端可能还没连上 WS。广播通道又是按会话的，
没有「全局」出口。所以结果**落盘**，前端启动时读一次：

```text
<data>/api/data/extension-auto-update-last.json
{
  "at": "2026-12-07T16:50:43.284Z",
  "checked": 3,
  "available": [{ "id": "alpha", "from": "2.0.0", "to": "2.1.0" }],
  "updated":   [{ "id": "alpha", "from": "2.0.0", "to": "2.1.0" }],
  "skipped": [], "failed": [],
  "seen": false
}
```

| 情况 | 提示 |
| --- | --- |
| 有 `updated` | 「已自动更新 N 个扩展：id from → to」（8 秒） |
| 有 `failed` | 失败原因逐条列出（10 秒） |
| 只有 `available` | 「有 N 个扩展可更新，去工具与扩展查看」（6 秒） |
| 只有 `skipped` | **不弹**。那是「看了但没动」，弹出来只会让人以为出事了 |
| `checked = 0` | 不落盘、不弹。空跑没有信息量 |

弹完立刻调 `POST /api/extensions/market/auto-update-result/ack` 标已读，
避免每次刷新都弹同一句。后端写新记录时重置 `seen`，所以下一次真的更新还会弹。

接口：
- `GET /api/extensions/market/auto-update-result` → `{ log: {...} | null }`
- `POST /api/extensions/market/auto-update-result/ack` → `{ ok: true }`

### 不自动删除

自动更新只做升级，**从不卸载**、**从不降级**。市场里消失的扩展原样保留——
「作者下架」不等于「用户要删」。

## 依赖解析

### 依赖由作者带，Maxma 只校验

扩展要用的第三方包必须由**作者**放进扩展目录的 `node_modules` 一起打包。
Maxma 不会在安装时去拉依赖树——那棵树**不在签名范围内**，等于绕过整个市场机制。

每个扩展有**自己的** `node_modules`（`<ext>/node_modules`），这是 Node 的默认
解析语义（从扩展目录向上找）。不做全局提升，不解析版本冲突：两个扩展要不同
版本的同一个包，各带各的就行。发明一套提升算法只会制造我们无法解释的失败。

### 三个校验点

| 时机 | 检查 | 失败后果 |
| --- | --- | --- |
| **打包时** | 声明的 `dependencies` 必须在 `node_modules` 里 | 拒绝打包，退出码 1 |
| **安装后（静态）** | 扫源码的 `import`，非宿主提供的包必须在 `node_modules` | 422 + 回滚删除 |
| **安装后（动态）** | 真跑一次 `probeExtensionsSnapshot` | 422 + 回滚删除 |

### 为什么必须有静态扫描

实测 jiti 对**未使用**的缺失 import 完全不报错：

```ts
import { missing } from "not-bundled-lib";   // 加载成功，errors: []
export default function e(pi) {}             // 一切正常
```

只有真正读到 `missing`（`typeof missing`、调用它）才抛 `Cannot find package`。
而扩展常常在命令处理函数里才用到依赖——**装的时候没问题、模型真调用时才炸**。

所以 `findUnresolvedImports()` 在安装时扫源码：

- 认得 `import` / `export ... from` / 副作用 import / 子路径 / 作用域包
- 跳过相对路径、`node:` 内置、以及 pi 的虚拟模块（`@earendil-works/*`、`typebox` 等）
- 只扫扩展目录顶层，不递归进 `node_modules`（传递依赖由各自的 `package.json` 负责）

### 动态 import 的三种情况

`import()` / `require()` 的扫描按参数形态分三类：

| 写法 | 处理 |
| --- | --- |
| `import("pkg")` / `require("pkg")` / `` import(`pkg`) `` | **当作依赖校验**（字面量，能判定） |
| `` import(`pkg-${x}`) `` | **放行但报告盲区**（模板含变量，无法判定） |
| `import(variable)` / `require(expr)` | **放行但报告盲区**（参数非字面量） |

后两类是**合法写法**，不能因此拒绝安装。但也绝不能静默跳过——那等于给了
一个假保证：「没报错 = 依赖都查过了」，而这一处其实从没被检查过。

所以安装成功的响应里带 `unresolvable_imports`，界面显示：

> 安装成功，但有 N 处动态 import 无法在安装时校验
> 这些位置用运行时变量决定加载什么包，静态扫描看不到。如果扩展运行时报
> 「找不到模块」，原因就在这里。

### 已知盲区

- 动态 `import()` / `require()` 用变量拼出来的路径，静态扫不到（会报告）
- 运行时代码生成（`eval`、`new Function`）里的 import 完全不可见
- 传递依赖的缺失由各自的 `package.json` 负责，不在本层检查范围

### 更新时保住旧版

更新先在临时目录 `<target>.update-<uuid>` 校验，**能加载才替换**。
新版本依赖不全时返回 422，旧版本原样保留。

## 已知限制

- **没有沙箱**。签名保证来源可信，不保证行为无害。安装确认框里写明了这一点。
- **卸载只删市场装出来的目录**。用户手放的扩展一律 403，不会被远程删除。
