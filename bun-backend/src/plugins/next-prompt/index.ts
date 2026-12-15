import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/**
 * 下一轮提示建议（"AI 自动填充"）。
 *
 * 一轮答完之后，替用户想三句**他自己会接着说**的话，点一下进输入框。
 * 与 task-brief 的区别：brief 是在开轮前澄清需求，这个是在收轮后铺垫下一轮；
 * 两者都用 `runtime.completeSimple` 单独发一次小请求，都不进对话历史。
 *
 * 三条硬约束：
 * - 建议必须是**用户口吻的下一句**，不是助手在推销（"我还可以…"一律不要）；
 * - 必须贴着刚才这一问一答，泛泛的"再详细一点"只在兜底模板里出现；
 * - 生成失败绝不阻塞：调用方拿不到就用 `fallbackSuggestions()`，永不抛给前端。
 */

export interface NextPromptInput {
  question: string;
  answer: string;
}

export type NextPromptSource = "model" | "fallback";

export interface NextPromptResult {
  suggestions: string[];
  source: NextPromptSource;
}

const SYSTEM_PROMPT = `你是 Maxma 的输入补全器。刚才用户问了一句、助手答完了，你的任务是替用户想 3 句他接下来最可能输入的话，用来做输入框上方的一键填充。

规则：
- 每句都是**用户的口吻**，是用户会打出来的下一句；不要出现"我（助手）可以…""需要我…"这类推销。
- 必须紧接着刚才这一问一答往下走：要么追问细节，要么换角度，要么落到执行（"把它写成脚本""按这个改一版"）。
- 每条 6—18 个汉字，不带编号、不带引号、不带 emoji、句末不加句号。
- 三条之间不要同义反复；至少一条要"能直接执行"，至少一条要"能追问细节"。
- 如果刚才那轮是工具执行（有命令、文件、报错），优先给"再看/再跑/改一下"这类能落到动作上的话。
- 只返回一个 JSON 对象，不要 Markdown 代码围栏，格式：{"suggestions":["第一句","第二句","第三句"]}`;

function responseText(content: Array<{ type: string; text?: string }>): string {
  return content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("").trim();
}

/** 把模型输出洗成"能直接放进输入框"的短语；洗不干净就返回空，交给兜底。 */
function cleanSuggestion(raw: string): string | null {
  let text = raw.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, "").trim();
  text = text.replace(/^["'“”‘’「『]+|["'“”‘’」』]+$/g, "").trim();
  text = text.replace(/[。.！!？?；;]+$/g, "").trim();
  if (text.length < 2 || text.length > 40) return null;
  if (/^(需要我|我还可以|要不要我|还有什么)/.test(text)) return null;
  return text;
}

function parseSuggestions(raw: string): string[] {
  const normalized = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    // 模型偶尔会多写一句解释。取第一个 {...} 再试一次，失败就交兜底。
    const match = normalized.match(/\{[\s\S]*\}/);
    if (!match) return parseLines(normalized);
    try {
      parsed = JSON.parse(match[0]);
    } catch {
      return parseLines(normalized);
    }
  }
  const list = (parsed as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return parseLines(normalized);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const text = cleanSuggestion(item);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= 3) break;
  }
  // JSON 合法但只洗出一句（模型偷懒/多写了推销句）时，行切分常常还能救回两条。
  if (out.length < 2) {
    for (const extra of parseLines(normalized)) {
      if (out.includes(extra)) continue;
      out.push(extra);
      if (out.length >= 3) break;
    }
  }
  return out;
}

/**
 * 没有 JSON 时的兜底：模型经常直接给三行纯文本。
 *
 * 只收"整行就是一句候选"的行——带标点结尾的长句、明显是解释的口吻都洗不掉就丢，
 * 宁可少给一条也不要往输入框里塞半句话。
 */
function parseLines(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const text = cleanSuggestion(line);
    if (!text || out.includes(text)) continue;
    // 行切分比 JSON 更容易混进"好的，以下三条建议："这类过渡句：
    // 冒号结尾的一定是引子；以"好的/以下/下面/三条"开头的也是。
    if (/[：:]$/.test(text)) continue;
    if (/^(好的|以下是|下面是|三条|这是)/.test(text)) continue;
    if (/[，,：:、]/.test(text) && text.length > 20) continue;
    out.push(text);
    if (out.length >= 3) break;
  }
  return out;
}

/** 兜底模板：模型不可用/超时/输出洗不干净时用，保证 chips 不会永远空着。 */
export function fallbackSuggestions(question: string): string[] {
  const q = question.slice(0, 400);
  const explain = /为什么|什么是|怎么理解|区别|原理|解释|含义/.test(q);
  const act = /执行|运行|调用|命令|文件|脚本|部署|安装|跑一下|生成/.test(q);
  if (act) return ["再跑一遍看结果", "把输出整理成表格", "改成可以复用的脚本"];
  if (explain) return ["举个具体例子", "它和替代方案的区别", "什么时候不该用它"];
  return ["再展开讲讲", "换成更短的版本", "有什么容易踩的坑"];
}

async function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error("next-prompt timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function createNextPrompts(
  input: NextPromptInput,
  model: Model<Api>,
  runtime: Pick<ModelRuntime, "completeSimple">,
  budgetMs = 20_000,
): Promise<NextPromptResult> {
  const request = [
    `用户这一轮问的是：\n${input.question.slice(0, 2000) || "（无文本，可能是工具触发）"}`,
    `助手回答的正文（可能被截断）：\n${input.answer.slice(0, 1200) || "（本轮没有正文）"}`,
  ].join("\n\n");

  // 实测同一个模型约有 1/3 的概率不按 JSON 回（或者只给一条、混进推销句）。
  // 更常见的是 `stopReason=length` + 正文为空：spark-x2.6 这类推理模型会先把
  // 预算花在思考上，300 token 根本轮不到正文。所以 maxTokens 给足 1500，
  // 同时用 20s 硬预算兜底：适配器响应取消就中止上游请求，不响应也按时回落模板。
  const deadline = Date.now() + Math.max(1, budgetMs);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    const controller = new AbortController();
    try {
      const response = await withDeadline(
        runtime.completeSimple(
          model,
          {
            systemPrompt:
              attempt === 0
                ? SYSTEM_PROMPT
                : `${SYSTEM_PROMPT}\n\n注意：上一次回复不合格。这一次只输出一个 JSON 对象，一行，不要任何解释或前后缀。`,
            messages: [{ role: "user", content: request, timestamp: Date.now() }],
          },
          {
            temperature: attempt === 0 ? 0.7 : 0.4,
            maxTokens: 1500,
            signal: controller.signal,
          },
        ),
        remainingMs,
        () => controller.abort(),
      );
      const suggestions = parseSuggestions(responseText(response.content));
      if (suggestions.length >= 2) return { suggestions: suggestions.slice(0, 3), source: "model" };
    } catch {
      // 上游报错也走重试；两次都失败才落兜底。
    }
  }
  return { suggestions: fallbackSuggestions(input.question), source: "fallback" };
}
