export type ObjectReferenceKind = 'material' | 'object'

export interface ObjectReference {
  kind: ObjectReferenceKind
  id: string
  summary?: Record<string, unknown>
}

export interface ToolReceipt {
  runId?: string
  researchId?: string
  references: ObjectReference[]
}
