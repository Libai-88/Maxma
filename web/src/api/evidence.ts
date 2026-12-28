import { request } from './index'

export type EvidenceLocation =
  | { kind: 'pdf'; page: number }
  | { kind: 'text' | 'docx'; start: number; end: number }
  | { kind: 'xlsx'; sheet: string; range: string; headerRow: number; keyColumn: string }

interface Passage { locator: EvidenceLocation; excerpt: string }
export interface EvidenceReference {
  id: string
  rootId: string
  path: string
  baseline: Passage
  current: Passage | null
  version: string
  reason: 'changed' | 'ambiguous' | 'unavailable' | null
  noticeVersion?: string
}

export type EvidencePreviewReference = Pick<EvidenceReference, 'id' | 'path' | 'version' | 'current'>

export interface EvidenceClaim {
  id: string
  text: string
  confirmed: boolean
  references: EvidenceReference[]
}

export interface EvidenceNotice {
  key: string
  rootId: string
  version: string
  path: string
  claimIds: string[]
}

export type OriginalSource =
  | { kind: 'pdf'; blob: Blob }
  | { kind: 'text' | 'docx'; first: number; lines: string[] }
  | { kind: 'xlsx'; columns: string[]; rows: { row: number; cells: string[] }[]; bounds: { left: number; right: number; top: number; bottom: number } }

function route(sessionId: string, suffix = '', extra: Record<string, string> = {}) {
  return `/evidence${suffix}?${new URLSearchParams({ session_id: sessionId, ...extra })}`
}

export const evidenceApi = {
  list: (sessionId: string, force = false, includeDeck = false) =>
    request<{ claims: EvidenceClaim[]; notices: EvidenceNotice[]; deckReview: { deckId: string; noticeKeys: string[] } | null }>(
      route(sessionId, '', { ...(force ? { reconcile: '1' } : {}), ...(includeDeck ? { include_deck: '1' } : {}) })),
  capturePdf: (sessionId: string, source: { rootId: string; path: string; page: number; quote: string; version: string }) =>
    request<{ id: string }>(route(sessionId, '/capture-pdf'), { method: 'POST', body: JSON.stringify(source) }),
  confirm: (sessionId: string, claim: EvidenceClaim) => request(route(sessionId, '/confirm'), {
    method: 'POST', body: JSON.stringify({ id: claim.id, versions: claim.references.map((ref) => ref.version) }),
  }),
  dismiss: (sessionId: string, key: string) => request(route(sessionId, '/dismiss'), {
    method: 'POST', body: JSON.stringify({ key }),
  }),
  source: (sessionId: string, claimId: string, ref: EvidencePreviewReference, signal: AbortSignal) => {
    const location = ref.current?.locator
    if (!location) throw new Error('来源无法定位')
    const url = route(sessionId, `/source/${encodeURIComponent(claimId)}/${encodeURIComponent(ref.id)}`, { version: ref.version })
    return request<OriginalSource>(url, { signal }, undefined, async (response) => location.kind === 'pdf'
      ? { kind: 'pdf', blob: await response.blob() }
      : { ...await response.json(), kind: location.kind })
  },
}
