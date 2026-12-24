import type { PutObjectInput } from "./maxma-object";
import type { PutObjectLinkInput } from "./object-link";
import type { UpdateAgentRunInput } from "./agent-run";

export type RuntimeEvent =
  | { id: string; type: "object.upsert"; sessionId: string; object: PutObjectInput }
  | { id: string; type: "object.link"; sessionId: string; link: PutObjectLinkInput }
  | { id: string; type: "run.update"; sessionId: string; runId: string; update: UpdateAgentRunInput };

export type RuntimeEventResult = { applied: boolean; duplicate: boolean };
