import type { SourceRef } from "./source-ref";

export type MaxmaObjectType = "material" | "research" | "deck" | "canvas" | "task" | "memory" | "file";
export type MaxmaObjectKind = MaxmaObjectType | (string & {});
export type ObjectCreator = "user" | "agent" | "system";

export interface MaxmaObject {
  id: string;
  type: MaxmaObjectType;
  kind: MaxmaObjectKind;
  sessionId: string | null;
  projectId?: string;
  title: string;
  summary: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  createdBy: ObjectCreator;
  status?: string;
  sourceRef: SourceRef | null;
  metadata: Record<string, unknown>;
}

export type MaxmaObjectIndex = MaxmaObject;

export interface PutObjectInput {
  id?: string;
  type?: MaxmaObjectType;
  kind?: MaxmaObjectKind;
  sessionId?: string | null;
  projectId?: string;
  title?: string;
  summary?: string;
  revision?: number;
  createdBy?: ObjectCreator;
  status?: string;
  sourceRef?: SourceRef | null;
  metadata?: Record<string, unknown>;
  createdAt?: number;
  updatedAt?: number;
}

export interface ObjectListOptions {
  type?: MaxmaObjectType;
  kind?: MaxmaObjectKind;
  limit?: number;
  before?: { updatedAt: number; id: string };
}
