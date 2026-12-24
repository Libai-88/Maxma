export type ObjectGraphMode = "off" | "shadow" | "on";

export function graphMode(): ObjectGraphMode {
  const value = (process.env.MAXMA_OBJECT_GRAPH ?? "shadow").trim().toLowerCase();
  if (value === "off" || value === "false" || value === "0") return "off";
  if (value === "on" || value === "true" || value === "1") return "on";
  return "shadow";
}

export function graphEnabled(): boolean { return graphMode() !== "off"; }
