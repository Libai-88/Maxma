/**
 * lib/branchSummary.ts — 分支切换时是否生成摘要的单一判定（S6）。
 *
 * pi 的 `branchSummary.skipPrompt=true` 语义是“跳过询问并默认不摘要”，
 * 不是“默认摘要”。把判定抽出来，避免对话框和设置各解释一套。
 */

export function resolveBranchSummary(skipPrompt: boolean, summarize: boolean): boolean {
  return skipPrompt ? false : summarize
}
