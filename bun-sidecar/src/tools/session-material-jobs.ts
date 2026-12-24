const activeJobs = new Map<string, Set<AbortController>>();

export function startSessionMaterialJob(sessionId: string): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const jobs = activeJobs.get(sessionId) ?? new Set<AbortController>();
  jobs.add(controller);
  activeJobs.set(sessionId, jobs);
  return {
    signal: controller.signal,
    release() {
      jobs.delete(controller);
      if (jobs.size === 0 && activeJobs.get(sessionId) === jobs) activeJobs.delete(sessionId);
    },
  };
}

export function cancelSessionMaterialJobs(sessionId: string): void {
  for (const controller of activeJobs.get(sessionId) ?? []) controller.abort(new Error("会话已删除"));
  activeJobs.delete(sessionId);
}
