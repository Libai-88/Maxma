const MATERIAL_ADDED = 'maxma:material-added'
let channel: BroadcastChannel | undefined

function dispatchMaterialAdded(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(MATERIAL_ADDED, { detail: sessionId }))
}

function getChannel(): BroadcastChannel | undefined {
  if (channel || typeof BroadcastChannel === 'undefined') return channel
  try {
    channel = new BroadcastChannel(MATERIAL_ADDED)
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string') dispatchMaterialAdded(data)
    }
  } catch {
    // 不支持跨窗口通知时，材料面板仍会在激活时刷新。
  }
  return channel
}

export function notifyMaterialAdded(sessionId: string): void {
  dispatchMaterialAdded(sessionId)
  try {
    getChannel()?.postMessage(sessionId)
  } catch {
    // 跨窗口通知不影响已保存的材料。
  }
}

export function subscribeMaterialAdded(sessionId: string, reload: () => void): () => void {
  const onAdded = (event: Event) => {
    if ((event as CustomEvent).detail === sessionId) reload()
  }
  window.addEventListener(MATERIAL_ADDED, onAdded)
  getChannel()
  return () => window.removeEventListener(MATERIAL_ADDED, onAdded)
}
