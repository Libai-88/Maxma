/** Find the first turn that crosses a reading line in the viewport. */
export function findTurnAtLine(items: NodeListOf<HTMLElement>, line: number): number {
  let low = 0
  let high = items.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (items[middle].getBoundingClientRect().bottom > line) high = middle
    else low = middle + 1
  }
  return Math.min(low, items.length - 1)
}
