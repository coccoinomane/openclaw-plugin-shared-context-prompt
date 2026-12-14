import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin from "./index.js";
import { createFeedback } from "./feedback.js";

function fixture() {
  const ctx = { sessionKey: "agent:test:room", sessionId: "one", agentId: "test", channel: "example", accountId: "a", senderId: "human" };
  const route = { channel: "example", accountId: "a", to: "room", threadId: "topic" };
  const entry = { sessionId: "one", delivery: { kind: "external", context: route } };
  const rows = new Map(), sent = [], hooks = {};
  const api = {
    on: (name, fn) => { hooks[name] = fn; }, logger: { warn() {} },
    runtime: {
      agent: { session: { getSessionEntryAsync: async () => entry } }, config: { current: () => ({}) },
      state: { openKeyedStore: () => ({
        registerIfAbsent: async (k, v) => { if (rows.has(k)) return false; rows.set(k, v); return true; },
        register: async (k, v) => rows.set(k, v), delete: async k => rows.delete(k),
      }) },
    },
  };
  const handler = (status = "sent", policy = "allow") => createFeedback(api, async data => {
    sent.push(data);
    if (status === "unknown") throw Error("interrupted");
    return { status };
  }, () => policy);
  return { ctx, entry, route, rows, sent, hooks, api, handler };
}

test("inject configured or discovered files without outbound rewrite hooks", async t => {
  const { api, hooks, ctx } = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shared-context-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  api.pluginConfig = { dir, requireSoul: false };
  plugin.register(api);
  assert.deepEqual(Object.keys(hooks).sort(), ["before_prompt_build", "gateway_stop"]);
  let calls = 0;
  api.runtime.state.openKeyedStore = () => { calls++; throw Error("offline"); };
  const build = () => hooks.before_prompt_build({}, ctx);
  fs.writeFileSync(path.join(dir, "empty.md"), "  ");
  assert.equal(await build(), undefined);
  assert.equal(calls, 0);
  for (const name of ["beta.md", "alpha.md", "skip.txt"]) fs.writeFileSync(path.join(dir, name), name);
  assert.match((await build()).appendSystemContext, /alpha.md[\s\S]*beta.md/);
  api.pluginConfig.files = ["beta.md", "missing.md", "alpha.md"];
  assert.match((await build()).appendSystemContext, /beta.md[\s\S]*alpha.md/);
  await hooks.gateway_stop();
  assert.equal(calls, 2);
  api.pluginConfig.requireSoul = true;
  assert.equal(await build(), undefined);
});

test("one silent notice per session and route, including concurrent registrations", async () => {
  const { handler, sent, ctx, entry, route } = fixture();
  const a = handler(), b = handler();
  for (const h of [a, b, a]) h.enqueue(ctx, "ready");
  await Promise.all([a.drain(), b.drain()]);
  assert.deepEqual(sent, [{ cfg: {}, ...route, silent: true, payloads: [{ text: "ready" }] }]);
  entry.sessionId = "two";
  a.enqueue({ ...ctx, sessionId: "two" }, "ready");
  await a.drain();
  assert.equal(sent.length, 2);
});

for (const status of ["sent", "failed", "partial_failed", "suppressed", "unknown"]) {
  test("record " + status + " without blind replay", async () => {
    const { handler, rows, sent, ctx } = fixture();
    for (let i = 0; i < 2; i++) {
      const h = handler(status); h.enqueue(ctx, "ready"); await h.drain();
    }
    assert.equal(sent.length, 1);
    assert.deepEqual([...rows.values()], [{ status }]);
  });
}

test("skip internal, stale, child, mismatched and denied deliveries", async () => {
  const { handler, rows, sent, ctx, entry } = fixture();
  const h = handler();
  for (const change of [{ trigger: "cron" }, { trigger: "heartbeat" }, { sessionId: "old" },
    { channel: "webchat" }, { accountId: "other" }, { sessionKey: "agent:test:subagent:child" },
    { inputProvenance: { kind: "inter_session" } }, { senderId: undefined }]) h.enqueue({ ...ctx, ...change }, "ready");
  await h.drain();
  entry.spawnedBy = "parent"; h.enqueue(ctx, "ready"); await h.drain(); delete entry.spawnedBy;
  const denied = handler("sent", "deny"); denied.enqueue(ctx, "ready"); await denied.drain();
  assert.equal(rows.size, 0); assert.equal(sent.length, 0);
});

test("retry after an async session read fails before handoff", async () => {
  const { handler, api, entry, rows, sent, ctx } = fixture();
  const requests = [];
  api.runtime.agent.session.getSessionEntryAsync = async params => {
    requests.push(params);
    if (requests.length === 2) throw Error("session unavailable");
    return entry;
  };
  const h = handler();
  h.enqueue(ctx, "ready"); await h.drain();
  assert.equal(rows.size, 0);
  assert.equal(sent.length, 0);
  h.enqueue(ctx, "ready"); await h.drain();
  assert.equal(sent.length, 1);
  assert.equal(requests.length, 4);
  for (const params of requests) {
    assert.deepEqual(params, { agentId: ctx.agentId, sessionKey: ctx.sessionKey, readConsistency: "latest" });
  }
});

test("release reservation if thread changes before handoff", async () => {
  const { handler, api, entry, route, rows, sent, ctx } = fixture();
  let reads = 0;
  api.runtime.agent.session.getSessionEntryAsync = async () => { if (++reads === 2) route.threadId = "new"; return entry; };
  const h = handler(); h.enqueue(ctx, "ready"); await h.drain();
  assert.equal(rows.size, 0); assert.equal(sent.length, 0);
});
