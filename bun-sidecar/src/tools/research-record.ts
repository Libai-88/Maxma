import type { SourceRef } from "../contracts/source-ref";

export type ResearchStatus = "reused" | "researched" | "partial" | "failed" | "cancelled";

export interface ResearchRequest {
  sessionId: string;
  task: string;
  needs: string[];
  includeImages?: boolean;
  imageQuery?: string;
  imageCount?: number;
  sourcePolicy?: {
    allowWeb: boolean;
    allowUserMaterials: boolean;
    requireVerifiedSource: boolean;
  };
}

export interface ResearchFindingRecord {
  kind: "fact" | "visual";
  question: string;
  finding: string;
  source: SourceRef;
  materialIds: string[];
  researchId: string;
  runId: string;
}

export interface ResearchResult {
  runId: string;
  researchId: string;
  status: ResearchStatus;
  matchedMaterialIds: string[];
  addedMaterialIds: string[];
  materialIds: string[];
  findings: ResearchFindingRecord[];
  sourceRefs?: SourceRef[];
  gaps: string[];
}
