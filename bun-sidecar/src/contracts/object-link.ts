export type ObjectRelation = "derived_from" | "uses_material" | "produced_by" | "reviewed_by" | "supersedes" | "related_to" | "contains" | "references";
export type ObjectLinkKind = ObjectRelation | (string & {});

export interface ObjectLink {
  id: string;
  sessionId: string;
  fromId: string;
  fromObjectId: string;
  fromType: string;
  toId: string;
  toObjectId: string;
  toType: string;
  relation: ObjectLinkKind;
  kind: ObjectLinkKind;
  createdAt: number;
  runId?: string;
  metadata: Record<string, unknown>;
}

export interface PutObjectLinkInput {
  id?: string;
  sessionId: string;
  fromId?: string;
  fromType?: string;
  toId?: string;
  toType?: string;
  relation?: ObjectLinkKind;
  runId?: string;
  fromObjectId?: string;
  toObjectId?: string;
  kind?: ObjectLinkKind;
  metadata?: Record<string, unknown>;
}
