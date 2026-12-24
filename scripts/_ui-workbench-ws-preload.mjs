import path from "node:path";
import { deckReadTool } from "../bun-sidecar/src/tools/deck.ts";
import { canvasReadTool } from "../bun-sidecar/src/tools/canvas.ts";

const key = process.env.DRIVE_R13_WS_KEY;
const dataDir = process.env.MAXMA_DATA_DIR;
if (!key || !dataDir || process.env.MAXMA_BUN_HOST !== "127.0.0.1"
    || process.env.MAXMA_AGENT_STORE_DB !== path.join(dataDir, "agent-store.db")) {
  throw new Error("R13 WS preload requires the isolated loopback backend");
}

// The harness supplies the command event sink; real backend WS handlers still own upgrade and broker replies.
const serve = Bun.serve.bind(Bun);
Bun.serve = (options) => {
  const original = options.websocket;
  if (!original) return serve(options);
  const sockets = new Map();
  const pending = new Map();
  const started = new Set();
  return serve({ ...options, websocket: {
    ...original,
    open(ws) {
      original.open?.(ws);
      if (ws.data?.sessionId) sockets.set(ws, ws.data.sessionId);
    },
    close(ws, ...args) {
      sockets.delete(ws);
      original.close?.(ws, ...args);
    },
    message(ws, raw) {
      let message;
      try { message = JSON.parse(String(raw)); } catch { /* Delegate malformed frames unchanged. */ }
      if (message?.type !== "r13_read_tools" || message.key !== key) {
        const requestId = message?.payload?.request_id;
        const expected = pending.get(requestId);
        if (expected?.ws === ws && message.type === `${expected.surface}_agent_result`) {
          expected.command.reply = message.payload.error ? "error" : (message.payload.result != null ? "ok" : "missing-result");
          pending.delete(requestId);
        }
        return original.message(ws, raw);
      }
      const sessionId = sockets.get(ws);
      const surface = message.surface;
      if (!sessionId || !["deck", "canvas"].includes(surface) || started.has(surface)) return;
      started.add(surface);
      const peers = [...sockets].filter(([peer, sid]) => peer !== ws && sid === sessionId).map(([peer]) => peer);
      const commands = [];
      const send = (payload) => ws.send(JSON.stringify({ type: "r13_tool_probe_result", payload }));
      if (peers.length !== 1) {
        send({ surface, error: `Expected one renderer session socket, got ${peers.length}` });
        return;
      }
      const tool = (surface === "deck" ? deckReadTool : canvasReadTool)({ sessionId, sendEvent(sid, event) {
        if (sid !== sessionId || event.type !== `${surface}_command`) throw new Error("Unexpected tool event");
        const { action, request_id: requestId, args } = event.payload;
        const researchIds = (args?.operations ?? []).flatMap((op) => (op.findings ?? []).map((finding) => finding.researchId));
        const command = { action, requestId, researchIds, reply: "missing" };
        commands.push(command);
        pending.set(requestId, { ws: peers[0], surface, command });
        peers[0].send(JSON.stringify(event));
      } });
      void (async () => {
        let result;
        // The earlier headless child may have acknowledged a record only in SQLite, not in this process.
        for (let i = 0; i < 2; i++) {
          const reply = await tool.execute(`r13-online-${surface}-${i}`, {});
          result = JSON.parse(reply.content[0].text);
          if (!result.ok || commands.some(({ researchIds }) => researchIds.includes(message.researchId))) break;
        }
        send({ surface, tool: tool.name, commands, result });
      })().catch((error) => send({ surface, error: String(error), commands }));
    },
  } });
};
