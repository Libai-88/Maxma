export function filterNextPrompts(input: unknown, answer: string, question: string): string[] {
  if (!Array.isArray(input)) return []
  const normalize = (text: string) => text.toLowerCase().replace(/[\s，。！？,.!?*_]+/g, '')
  const body = normalize(answer)
  const seen = new Set([normalize(question)])
  const items: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    const key = normalize(text)
    if (key.length < 3 || text.length > 100 || seen.has(key) || body.includes(key)) continue
    if (/[|｜\n\r`]|^[#>*+-]|^\d+[.)、]|^[:=—_ ]+$|^!?(?:\[.*\])\(/.test(text)) continue
    if (!/[\p{L}]/u.test(text)) continue
    seen.add(key)
    items.push(text)
    if (items.length === 3) break
  }
  return items
}
