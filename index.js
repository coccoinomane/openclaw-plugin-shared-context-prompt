import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { sendDurableMessageBatch } from "openclaw/plugin-sdk/channel-outbound";
import { resolveSendPolicy } from "openclaw/plugin-sdk/session-store-runtime";
import { createFeedback } from "./feedback.js";

const PLUGIN_ID = "shared-context-prompt";
const DEFAULT_SHARED_CONTEXT_DIR = path.join(os.homedir(), ".openclaw", "shared", "context");
const DEFAULT_FEEDBACK_MESSAGE = "📂 Shared context loaded";

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function resolveConfig(api) {
  const cfg = asObject(api.pluginConfig);
  return {
    dir: typeof cfg.dir === "string" && cfg.dir.trim() ? cfg.dir.trim() : DEFAULT_SHARED_CONTEXT_DIR,
    files: Array.isArray(cfg.files) ? cfg.files.filter((file) => typeof file === "string" && file.trim()).map((file) => file.trim()) : [],
    requireSoul: cfg.requireSoul !== false,
    feedback: typeof cfg.feedback === "string" && cfg.feedback.trim() ? cfg.feedback.trim() : DEFAULT_FEEDBACK_MESSAGE,
  };
}

function resolvePathMaybeRelative(baseDir, candidate) {
  return path.isAbsolute(candidate) ? candidate : path.resolve(baseDir, candidate);
}

function hasSoulFile(ctx, config) {
  if (!config.requireSoul) return true;
  const workspaceDir = typeof ctx.workspaceDir === "string" ? ctx.workspaceDir.trim() : "";
  if (!workspaceDir) return false;
  return fs.existsSync(path.join(workspaceDir, "SOUL.md"));
}

function listConfiguredFiles(config) {
  const dir = path.resolve(config.dir);
  if (!fs.existsSync(dir)) return [];

  const names = config.files.length
    ? config.files
    : fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".md")).sort((a, b) => a.localeCompare(b));

  return names
    .map((name) => resolvePathMaybeRelative(dir, name))
    .filter((filePath) => {
      try {
        return fs.statSync(filePath).isFile();
      } catch {
        return false;
      }
    });
}

function readSharedContextFiles(config) {
  return listConfiguredFiles(config)
    .map((filePath) => {
      const content = fs.readFileSync(filePath, "utf-8").trim();
      return content ? { path: filePath, name: path.basename(filePath), content } : null;
    })
    .filter(Boolean);
}

function buildSystemContext(files) {
  return files
    .map((file) => `<!-- shared-context-prompt:${file.name} -->\n${file.content}`)
    .join("\n\n");
}

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "Shared Context Prompt",
  description: "Injects shared markdown context into prompts using before_prompt_build.",
  register(api) {
    const feedback = createFeedback(api, sendDurableMessageBatch, resolveSendPolicy);
    api.on("before_prompt_build", async (event, ctx) => {
      const config = resolveConfig(api);
      if (!hasSoulFile(ctx, config)) return;
      const files = readSharedContextFiles(config);
      if (!files.length) return;
      const appendSystemContext = buildSystemContext(files);
      feedback.enqueue({
        sessionId: ctx.sessionId ?? event.sessionId, sessionKey: ctx.sessionKey,
        agentId: ctx.agentId, channel: ctx.channel, accountId: ctx.accountId,
        senderId: ctx.senderId, jobId: ctx.jobId, trigger: ctx.trigger,
        inputProvenance: ctx.inputProvenance,
      }, config.feedback);
      return { appendSystemContext };
    }, { timeoutMs: 5000 });
    api.on("gateway_stop", feedback.drain);
  },
});
