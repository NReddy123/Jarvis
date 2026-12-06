# Jarvis

Jarvis is a personal AI agent control plane featuring a master orchestrator (`jarvis`) that delegates work to specialist agents over the **Agent-to-Agent (A2A)** protocol, with human-in-the-loop approvals, live token streaming, interactive clarifying questions, multimodal Vision, voice input, and persistent local state.

---

## Workstation Setup (GitHub Copilot SDK)

Jarvis supports running **100% on the GitHub Copilot SDK** via the local stdio sidecar (`sidecars/copilot-bridge`) with **no Gemini or third-party AI API key required**.

### Prerequisites

- **Node.js 20.6+** (or 22+)
- **GitHub Copilot CLI / Copilot subscription** authenticated on your workstation (or a `GITHUB_TOKEN` with Copilot access)

### 1. Install Dependencies

Install packages in both the workspace root and the Copilot SDK sidecar:

```bash
# 1. Install root server & UI dependencies
npm install

# 2. Install and build the GitHub Copilot SDK sidecar
cd sidecars/copilot-bridge
npm install
npm run build
cd ../..
```

> **Note:** If you skip `npm run build` in `sidecars/copilot-bridge`, Jarvis automatically falls back to running `sidecars/copilot-bridge/src/index.ts` via `tsx`, as long as `npm install` has been run inside `sidecars/copilot-bridge`.

### 2. Configure Environment (`.env`)

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Set the Copilot SDK provider variables in `.env`:

```env
JARVIS_DEFAULT_PROVIDER=copilot
JARVIS_COPILOT_MODEL=gpt-4.1
JARVIS_COPILOT_MOCK=0

# Optional if you are already signed into the GitHub Copilot CLI;
# also used by the GitHub Reviewer agent for higher API rate limits & private repos.
GITHUB_TOKEN=ghp_your_token_here
```

> When `GEMINI_API_KEY` is not set, Jarvis automatically defaults to `copilot`. You can also override the provider per agent by setting `provider: copilot:gpt-4.1` (or `provider: gemini`) in any `agents/<id>/AGENT.md` frontmatter.

### 3. Start Jarvis

Run the full-stack server + React UI on port `3000`:

**macOS / Linux (Bash/Zsh):**
```bash
npx tsx --env-file=.env server.ts
```

**Windows (PowerShell):**
```powershell
npx tsx --env-file=.env server.ts
```

*(Alternatively, export the variables in your shell and run `npm run dev`.)*

Open **http://localhost:3000** in your browser.

### 4. Verify Copilot SDK Sidecar Health

Check the active provider and sidecar capabilities at any time:

```bash
curl http://localhost:3000/api/providers/health
```

Expected response:

```json
{
  "default_provider": "copilot",
  "provider_label": "copilot (gpt-4.1)",
  "gemini_configured": false,
  "copilot_model": "gpt-4.1",
  "copilot_mock": false,
  "copilot_sidecar": {
    "ok": true,
    "mock_mode": false,
    "model": "gpt-4.1",
    "capabilities": {
      "streaming": true,
      "tools": true,
      "vision_attachments": true,
      "cancellation": true,
      "concurrent_requests": true
    },
    "active_requests": 0
  }
}
```

### 5. Offline / Mock Verification (No Copilot Login Needed)

To smoke-test the full sidecar pipe (streaming, tool loop, clarifications, Vision attachments, and mid-flight cancel) offline:

```bash
JARVIS_DEFAULT_PROVIDER=copilot JARVIS_COPILOT_MOCK=1 npm run dev
```

---

## Copilot SDK Feature Parity

Everything built into Jarvis works identically through `sidecars/copilot-bridge` (JSON-RPC 2.0 over stdio):

| Capability | How It Works with Copilot SDK |
| --- | --- |
| **Live Word-by-Word Streaming** | Subscribes to `assistant.message_delta` and streams `copilot.delta` notifications into `/ws` (`assistant_stream_delta`). |
| **Tool Calling & Approval Queue** | Registers only Jarvis's allowed tools (`availableTools` locked so built-in Copilot CLI shell/file tools cannot bypass Jarvis policies). Tool calls return to Jarvis's control plane for policy gating and Approval Queue cards. |
| **Parallel A2A Sub-Agents** | Reuses a persistent shared `CopilotClient` with concurrent multiplexed JSON-RPC request handling so `delegate_to_agent` fans out in parallel via `Promise.all`. |
| **Interactive Clarifications** | Supports `ask_user_question` to pause execution, render an inline Clarification card in chat, save the answer to long-term memory, and resume automatically. |
| **Multimodal Vision** | Materializes attached screenshots (chat uploads or Playwright MCP captures) to ephemeral temp files, attaches them via `session.sendAndWait({ attachments })`, and deletes the temp files immediately after completion. |
| **Mid-Flight Cancellation** | Clicking **Stop** sends `copilot.cancel` over stdio to abort the active Copilot session and cascade cancellation across parent and child A2A runs. |
| **Agent Studio Generation** | `POST /api/agents/generate` uses the active Copilot SDK provider when `JARVIS_DEFAULT_PROVIDER=copilot`. |

---

## Alternative Providers & Rust Daemon

- **Gemini (`@google/genai`)**: Set `JARVIS_DEFAULT_PROVIDER=gemini` and `GEMINI_API_KEY=...` (optional `JARVIS_GEMINI_MODEL`).
- **Rust Daemon (`crates/jarvisd`)**: `crates/jarvisd/src/providers/copilot_sidecar.rs` talks to the same `sidecars/copilot-bridge` sidecar protocol and handles `copilot.delta` notifications cleanly.

---

## Optional Integrations

Configure these in `.env` as needed:

| Variable | Purpose |
| --- | --- |
| `GITHUB_TOKEN` | Higher GitHub API rate limits, private repository PR/commit inspection, and Copilot SDK auth |
| `GITHUB_REVIEW_REPO` | Default `owner/repo` for the GitHub Code Reviewer agent |
| `TIMESHEET_URL` | Corporate timesheet portal URL for the Friday Timesheet agent |
| `JARVIS_PLAYWRIGHT_MCP=true` | Enables live local browser automation + screenshots via `@playwright/mcp` |
| `JARVIS_CHROMIUM_PROFILE` | Persistent Chromium profile directory (`./data/chromium-profile`) for authenticated browser sessions |
| `TEAMS_WEBHOOK_URL` | Microsoft Teams Incoming Webhook URL for posting alerts (always gated by Approval Queue) |

---

## Project Layout

- `server.ts` — Express + WebSocket control plane, A2A protocol endpoints (`/.well-known/agent.json`, `/api/a2a/*`), policy/approval engine, and Copilot SDK / Gemini provider routing
- `apps/jarvis-ui/` — React + TypeScript + Tailwind UI (live streaming chat, real-time A2A activity tree, Clarification & Approval cards, Agent Studio, Integrations, Memory, voice input)
- `sidecars/copilot-bridge/` — Persistent Node.js JSON-RPC 2.0 sidecar wrapping `@github/copilot-sdk`
- `agents/` — Hot-reloaded `AGENT.md` definitions (`jarvis`, `github-reviewer`, `friday-timesheet`, `daily-briefing`, `security-triage`)
- `crates/` — Rust/Tauri core & daemon (`jarvisd`) workspace