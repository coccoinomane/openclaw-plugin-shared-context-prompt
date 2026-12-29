# OpenClaw Shared Context Prompt

> [!NOTE]
> I recommend using [Agent Guidance](https://docs.openclaw.ai/plugins/agent-guidance) instead of this plugin. It ships with OpenClaw and lets you choose which agents receive your shared instructions. After editing a shared file, run `openclaw plugins reload agent-guidance`.

Keep team conventions, terminology, and writing guidelines in one Markdown folder. OpenClaw adds them to each agent’s system prompt.

- Edit a file once. Agents pick up the change on their next turn.
- Load every Markdown file alphabetically or choose the files and their order.
- Get a quiet confirmation in chat without interrupting live progress updates.

## Install

Requires OpenClaw 2026.12.10 or later.

```bash
openclaw plugins install git:github.com/coccoinomane/openclaw-plugin-shared-context-prompt@v0.2.1
openclaw config set plugins.entries.shared-context-prompt.hooks.allowConversationAccess true
openclaw config set plugins.entries.shared-context-prompt.hooks.allowPromptModification true
mkdir -p ~/.openclaw/shared/context
```

Add a `.md` file to that folder and restart the gateway. By default, only workspaces with a `SOUL.md` file receive the context. Use trusted files only: their contents go to the model.

## Options

Under `plugins.entries.shared-context-prompt.config`, set `dir` to an absolute path or `files` to an ordered list such as `["glossary.md", "style.md"]`. Set `requireSoul` to `false` to include other workspaces. Use `feedback` to customize the once-per-session notice.
