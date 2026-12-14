import { createHash } from "node:crypto";

function routeFor(ctx, entry) {
  if (!entry || entry.sessionId !== ctx.sessionId || entry.spawnedBy || entry.completionOwnerSessionKey ||
      entry.spawnDepth > 0 || entry.createdVia === "spawn" || entry.delivery?.kind !== "external") return;
  const route = entry.delivery.context;
  if (!route?.to || route.channel !== ctx.channel || (ctx.accountId && route.accountId !== ctx.accountId)) return;
  return { channel: route.channel, to: route.to, accountId: route.accountId, threadId: route.threadId };
}

export function createFeedback(api, send, resolvePolicy) {
  const pending = new Set();
  let store;
  async function notify(ctx, text) {
    const { sessionKey, sessionId, agentId, channel } = ctx;
    if (!sessionKey || !sessionId || !agentId || !channel || !ctx.senderId || ctx.jobId ||
        ["webchat", "internal", "cli"].includes(channel) || /(^|:)subagent:/i.test(sessionKey) ||
        (ctx.trigger && ctx.trigger !== "user") || (ctx.inputProvenance && ctx.inputProvenance.kind !== "external_user")) return;
    const read = () => api.runtime.agent.session.getSessionEntryAsync({ agentId, sessionKey, readConsistency: "latest" });
    const route = routeFor(ctx, await read());
    if (!route) return;
    const key = createHash("sha256").update(JSON.stringify([agentId, sessionKey, sessionId, route])).digest("hex");
    store ??= api.runtime.state.openKeyedStore({ namespace: "feedback", maxEntries: 2000, defaultTtlMs: 30 * 86400000 });
    if (!await store.registerIfAbsent(key, { status: "pending" })) return;
    let started = false;
    try {
      const entry = await read();
      const cfg = api.runtime.config.current();
      if (JSON.stringify(routeFor(ctx, entry)) !== JSON.stringify(route) ||
          resolvePolicy({ cfg, entry, sessionKey, channel, chatType: entry.chatType }) !== "allow") return;
      started = true;
      const result = await send({ cfg, ...route, silent: true, payloads: [{ text }] });
      await store.register(key, { status: result.status });
      if (result.status !== "sent") api.logger.warn("Shared context notice: " + result.status);
    } catch (error) {
      if (started) await store.register(key, { status: "unknown" });
      throw error;
    } finally {
      if (!started) await store.delete(key);
    }
  }
  return {
    enqueue(ctx, text) {
      const task = notify(ctx, text).catch(() => api.logger.warn("Shared context notice failed"));
      pending.add(task);
      void task.finally(() => pending.delete(task));
    },
    async drain() { await Promise.allSettled([...pending]); },
  };
}
