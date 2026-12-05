/**
 * routes/cowork-schedules.ts — M3-C 定时任务 REST。
 *
 * 只暴露本地调度器的配置面；实际触发由 CoworkScheduler 在应用进程内执行。
 */

import { Hono } from "hono";
import { coworkErrorResponse } from "../services/cowork-errors";

import {
  CoworkConflictError,
  CoworkNotFoundError,
  CoworkValidationError,
} from "../services/cowork-store";
import { CRON_PRESETS } from "../services/cowork-cron";
import type { CoworkScheduler } from "../services/cowork-scheduler";
import { trimText } from "../services/cowork-store-support";

export interface CoworkScheduleRoutesDeps {
  scheduler: () => CoworkScheduler;
  enabled: () => boolean;
}

export function createCoworkScheduleRoutes(deps: CoworkScheduleRoutesDeps): Hono {
  const app = new Hono();
  const getScheduler = () => deps.scheduler();

  app.use("/api/cowork/schedules", async (c, next) => {
    if (!deps.enabled()) return c.json({ detail: "Cowork 任务层未启用" }, 503);
    await next();
  });
  app.use("/api/cowork/schedules/*", async (c, next) => {
    if (!deps.enabled()) return c.json({ detail: "Cowork 任务层未启用" }, 503);
    await next();
  });

  app.get("/api/cowork/schedules", (c) => {
    return c.json({
      schedules: getScheduler().list(c.req.query("project_id") || undefined),
      running: getScheduler().running,
      presets: CRON_PRESETS,
      note: "定时任务只在 Maxma 应用运行时执行；应用关闭时不会运行。",
    });
  });

  app.post("/api/cowork/schedules", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const taskId = trimText(body.task_id, 200);
      if (!taskId) throw new CoworkValidationError("task_id 不能为空");
      const schedule = getScheduler().create({
        task_id: taskId,
        cron: trimText(body.cron, 200),
        timezone: trimText(body.timezone, 80) || "Asia/Shanghai",
        missed_policy: trimText(body.missed_policy, 20),
        enabled: body.enabled !== false,
      });
      return c.json({ schedule }, 201);
    } catch (err) {
      return coworkErrorResponse(c, err, 400);
    }
  });

  app.patch("/api/cowork/schedules/:id", async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const schedule = getScheduler().update(c.req.param("id"), {
        cron: body.cron === undefined ? undefined : trimText(body.cron, 200),
        timezone: body.timezone === undefined ? undefined : trimText(body.timezone, 80),
        missed_policy: body.missed_policy === undefined ? undefined : trimText(body.missed_policy, 20),
        enabled: body.enabled === undefined ? undefined : Boolean(body.enabled),
      });
      return c.json({ schedule });
    } catch (err) {
      return coworkErrorResponse(c, err, 400);
    }
  });

  app.delete("/api/cowork/schedules/:id", (c) => {
    try {
      getScheduler().remove(c.req.param("id"));
      return c.json({ ok: true });
    } catch (err) {
      return coworkErrorResponse(c, err, 400);
    }
  });

  return app;
}
