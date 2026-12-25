#!/usr/bin/env bash
# 核心逻辑模块的**行覆盖率**门槛（COV-PASS-001 的可执行版本）。
#
# 为什么单独成脚本：这段判据原来只存在于 `.github/workflows/sidecar.yml` 的一个
# `run: |` 块里，于是本地闸门 `scripts/verify-all-gates.sh` 根本没有覆盖率这一项——
# CI 与本地是两套口径。抽成脚本后两边调同一个实现，也就不会有"改了一处忘另一处"。
#
# 用法: scripts/check-core-coverage.sh <bun test --coverage 的输出文件> [阈值=65]
#
# 历史缺陷（这段判据前后被修过四次，都是"会发绿灯的死检查"）：
#   1. 名单是 OMP 时代的文件名（approval.ts 实名 approval-gate.ts、state.ts 已不存在），
#      grep 落空的项不报错 → 门槛只守住 events/mcp/model 三项。
#   2. `grep -v "tests\\"` 用了 Windows 分隔符，在 ubuntu runner 上什么都没排除。
#   3. 模式没有同时匹配 \ 与 /，换平台整体失效。
#   4. `[ "$COV" -lt 65 ]` 拿小数去比整数：bash 报 "integer expression expected" 并返回
#      **2**，在 if 里非 0 一律按"假"处理 → ::error:: 永不打印、恒 exit 0。
#      证据：run 43571147741 的日志里有 `bridge-pi.ts line coverage: 51.15%`，
#      作业结论却是 success。
#   5. 名单是一条**手工维护**的正则，于是 kernel 下新写的模块天然不受约束——
#      `session-catalog.ts`（169 行、19 处分叉）行覆盖 11%，却从未进过名单，
#      闸门一路绿灯。现在每个模块都必须被分类（见 CORE / DEBT），
#      新增文件不分类就红，这就是"名单漂移"的守卫。
#
# 因此本脚本除了判覆盖率，还先**自检判据本身**：判据写错时立刻红，而不是继续发绿灯。
set -u

COV_FILE="${1:-}"
THRESHOLD="${2:-65}"

if [ -z "$COV_FILE" ] || [ ! -f "$COV_FILE" ]; then
  echo "::error::用法: $0 <coverage.txt> [threshold]（未找到覆盖率输出文件: ${COV_FILE:-<空>}）"
  exit 2
fi

# awk 的 -v 传进来是字符串，"100.00" < "65" 会按字典序成立 —— 必须 +0 强制数值。
# 语义：低于阈值时返回 0（可被 if 直接吃），达标返回 1。
below() { awk -v c="$1" -v t="$2" 'BEGIN{ exit ((c+0) < (t+0)) ? 0 : 1 }'; }

if ! below "51.15" "$THRESHOLD"; then
  echo "::error::覆盖率判据自检失败：51.15% 未被判为低于 ${THRESHOLD}%（闸门形同虚设）"
  exit 1
fi
if below "90" "$THRESHOLD"; then
  echo "::error::覆盖率判据自检失败：90% 被判为低于 ${THRESHOLD}%（闸门误伤）"
  exit 1
fi
if below "100.00" "$THRESHOLD"; then
  echo "::error::覆盖率判据自检失败：100.00% 被判为低于 ${THRESHOLD}%（字符串比较未数值化）"
  exit 1
fi

# 分级名单。名字一律取 kernel 树下的**文件名去掉 .ts**（`extensions/` 子目录同样按文件名）：
#   CORE —— 引擎边界上"改错了会静默出错"的模块，行覆盖必须 ≥ THRESHOLD。
#   DEBT —— 同样重要、但现在还没测到位。**各自带着只准升不准降的下限**，
#           写死在下面，任何一处覆盖率下滑都会立刻红（而不是"没进名单 = 免检"）。
#
# 2026-11-18 补：subagent（并发上限/超时/取消此前零测试，"超时"只写在描述里、代码不计时）、
# extensions（扩展过滤直接决定审批扩展是否被误伤）、session-catalog（会话目录的状态机）。
# 2026-12-08 补：bridge-pi.ts 按职责拆到 kernel/bridge/（体量棘轮）。七个新模块
# 都落在引擎边界上，且已由 bridge-pi-rpc / contract-snapshot 直接覆盖，
# 所以进 CORE 而不是 DEBT——它们不是"还没测到位"，而是本来就测得到。
# 2026-12-16 补：turn-metrics（回合度量落盘）实测行覆盖 87%，进 CORE。
# 2026-12-25 补：skills-prompt（技能目录紧凑渲染，成本审计 Task#37）实测行覆盖 100%，进 CORE。
CORE_NAMES="events approval-gate mcp model bridge-pi plan goal pi-session pi-contract skills tools
prompt request-telemetry project-paths subagent extensions maxma-approval maxma-blocker
extension-ui opencode-zen persona-prompt shell-health session-catalog extension-template
path-policy command-policy agent-audit maxma-path-policy maxma-rule-guard maxma-audit
task-graph maxma-hooks hook-types config runner audit capabilities.generated
shared interaction permission-write plan-goal session-lifecycle session-tree
settings-permission context-export at-files create-session packages session-rpc
subscribe project-trust prompt-images session-diagnostics session-import turn-metrics telemetry-relay
capability-registry skills-prompt"

# 2026-11-18 补：session-catalog 从 DEBT 升进 CORE。它此前是 DEBT（下限 11%），
# 而"重启后会话名还在吗"这条路径只能靠回读会话文件验证——补上
# `tests/session-catalog.test.ts` 后行覆盖 100%，没有理由继续留在债务名单里。
# 2026-12-07 补：四个 DEBT 模块此前覆盖全靠间接路径带出来，对平台敏感
# （Windows 上刚好压线，ubuntu CI 上更低，于是主分支长期红）。补了四份
# 直接测试后各自大幅提升，下限按新值收紧——棘轮只准升不准降。
#
# engine-info 取下限 77 而不是本地实测的 83.33：同一份测试在 ubuntu CI 上是
# 78.18%，差的是覆盖率插桩对少数分支的平台差异（不是逻辑缺陷——该模块唯一
# 真正未覆盖的是 `PI_PROVIDER_API_RENAMES` 的循环体，而那个数组当前为空，
# 是为将来 pi 改名预留的适配层）。下限按**两个平台都过**的实测值定，
# 仍然远高于原来的 34。
# 2026-12-13 补：shell-availability 是无 bash 降级的关键模块，但现有测试主要覆盖
# 纯函数分支；全量 suite 下实测 43.16%，先按 DEBT 记 42% 下限，补到 65% 再升 CORE。
# 2026-12-15 补：pi 桥按域拆分后的模块统一纳入分类。覆盖率已达门槛的进入 CORE，
# 其余三项按本机实测下限记入 DEBT，避免新模块免检。
DEBT="engine-info=77 kilo-free=98 plugin-models=98 session-catalog-rpc=98 shell-availability=42 model-auth=25 model-scope=1 runtime-host=58"

# 纯类型模块：没有可执行语句，bun 的覆盖率表根本不会列出它。
# 一旦它长出了运行时代码，就说明它该升到 CORE（脚本会在不同分支上报错）。
EXCLUDED="types permission-decision"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KERNEL_DIR="$REPO_ROOT/bun-sidecar/src/kernel"

TABLE=$(mktemp)
trap 'rm -f "$TABLE"' EXIT

# 覆盖率表的列序是 File | % Funcs | % Lines，第 3 列才是行覆盖。
#
# 路径分隔符：先用 tr 把 \ 统一成 /，之后所有正则里**不出现反斜杠**。
# 原因：`[\\/]` 在 POSIX awk 里是未定义行为——GNU awk 当作「反斜杠或斜杠」，
# 而 mawk / 部分 BSD awk / omp 内置 awk 1.32 会直接报
# `invalid regex "[\\\\": unterminated [`，于是整张表为空、
# 每个 CORE 项都被判成「未出现在覆盖率表」。同一段代码在 CI（ubuntu+gawk）
# 绿、在本地（mawk 系）红，就是这种跨 awk 差异。
tr '\\' '/' < "$COV_FILE" \
  | grep -E 'src/kernel/' | grep -vE 'tests/' \
  | awk -F'|' '{
      n=$1; sub(/^.*\//,"",n); gsub(/ /,"",n); sub(/\.ts$/,"",n);
      c=$3; gsub(/ /,"",c);
      if (n!="" && c!="") print n, c
    }' > "$TABLE"

# 判据自检：表为空说明解析链断了（路径写法变了、列序变了、awk 又吃了正则）。
# 没有这一条，空表会让 35 个 CORE 项各自报「文件名漂移」，掩盖真正的原因。
if [ ! -s "$TABLE" ]; then
  echo "::error::覆盖率表解析为空——检查 ${COV_FILE} 的路径写法/列序，或 awk 正则兼容性"
  exit 1
fi

cov_of() { awk -v k="$1" '$1==k{print $2; found=1} END{if(!found) exit 1}' "$TABLE"; }

FAIL=0

for name in $CORE_NAMES; do
  if ! cov=$(cov_of "$name"); then
    echo "::error::CORE 名单里的 ${name}.ts 未出现在覆盖率表（文件名漂移或已被删除）"
    FAIL=1
    continue
  fi
  echo "${name}.ts line coverage: ${cov}%"
  if below "$cov" "$THRESHOLD"; then
    echo "::error::${name}.ts coverage ${cov}% is below the ${THRESHOLD}% threshold"
    FAIL=1
  fi
done

for entry in $DEBT; do
  name="${entry%%=*}"
  floor="${entry#*=}"
  if ! cov=$(cov_of "$name"); then
    echo "::error::DEBT 名单里的 ${name}.ts 未出现在覆盖率表（文件名漂移或已被删除）"
    FAIL=1
    continue
  fi
  echo "${name}.ts line coverage: ${cov}%（DEBT 下限 ${floor}%）"
  if below "$cov" "$floor"; then
    echo "::error::${name}.ts coverage ${cov}% 低于既有下限 ${floor}%（覆盖率不得倒退）"
    FAIL=1
  fi
done

# types.ts 被列为"纯类型"：它若出现在覆盖率表里，说明长出了可执行代码，归类就错了。
if cov_of "types" >/dev/null; then
  echo "::error::types.ts 出现在覆盖率表里（已含可执行代码），应归入 CORE 而不是 EXCLUDED"
  FAIL=1
fi

# 漂移守卫：kernel 树下每个 .ts 都必须落在 CORE、DEBT 或 EXCLUDED 里。
# 没有这一条，新写的模块就是"免检"——历史第 5 条缺陷正是这样漏进来的。
ALL_NAMES=" $(printf '%s %s %s' "$CORE_NAMES" "$(printf '%s' "$DEBT" | sed 's/=[0-9]*//g')" "$EXCLUDED" | tr '\n' ' ') "
UNCLASSIFIED=""
for f in "$KERNEL_DIR"/*.ts "$KERNEL_DIR"/*/*.ts; do
  [ -e "$f" ] || continue
  n=$(basename "$f" .ts)
  case "$ALL_NAMES" in
    *" $n "*) ;;
    *) UNCLASSIFIED="$UNCLASSIFIED ${n}.ts" ;;
  esac
done
if [ -n "$UNCLASSIFIED" ]; then
  echo "::error::kernel 下有未分类模块:${UNCLASSIFIED}"
  echo "::error::请把它们加入 CORE（行覆盖 ≥ ${THRESHOLD}%）或 DEBT（写死当前下限），不要留成免检"
  FAIL=1
fi

if [ "$FAIL" = "0" ]; then
  echo "CORE 名单 $(echo $CORE_NAMES | wc -w | tr -d ' ') 项全部 ≥ ${THRESHOLD}%，DEBT $(echo $DEBT | wc -w | tr -d ' ') 项不低于各自下限，kernel 无未分类模块"
fi
exit "$FAIL"
