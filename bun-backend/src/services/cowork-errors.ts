/** Cowork 任务域的领域错误；路由层按 `code` 映射 400/404/409。 */
export class CoworkConflictError extends Error {
  readonly code = "COWORK_CONFLICT";
  constructor(message: string) {
    super(message);
    this.name = "CoworkConflictError";
  }
}

export class CoworkNotFoundError extends Error {
  readonly code = "COWORK_NOT_FOUND";
  constructor(message: string) {
    super(message);
    this.name = "CoworkNotFoundError";
  }
}

export class CoworkValidationError extends Error {
  readonly code = "COWORK_VALIDATION";
  constructor(message: string) {
    super(message);
    this.name = "CoworkValidationError";
  }
}

/** 把领域错误映射成 HTTP 响应；`fallbackStatus` 用于非领域错误（各路由域自行决定）。 */
export function coworkErrorResponse(
  c: { json: (body: unknown, status: number) => Response },
  err: unknown,
  fallbackStatus: number,
): Response {
  if (err instanceof CoworkNotFoundError) return c.json({ detail: err.message }, 404);
  if (err instanceof CoworkConflictError) return c.json({ detail: err.message }, 409);
  if (err instanceof CoworkValidationError) return c.json({ detail: err.message }, 400);
  return c.json({ detail: err instanceof Error ? err.message : String(err) }, fallbackStatus);
}
