# Jarvis Architecture

## Design Principles

1. **Daemon-First, UI-Thin**: `jarvisd` is the single source of truth. `jarvis-ui` (Tauri v2 + React) is a thin client over `http://127.0.0.1:4789` (REST + WebSocket). You can close the desktop window, open multiple windows, or attach a CLI/mobile client without losing agent state.
2. **Single-Binary Durability (SQLite WAL + In-Process Bus)**: Instead of running external brokers (Redis/MQTT) on a personal workstation, `jarvisd` pairs an in-process `tokio::sync::broadcast` event bus with a durable SQLite WAL `events` table. All state (agents, threads, messages, approvals, traces, memory) lives in one portable `.db` file.
3. **Human-Readable Agent Definitions (`AGENT.md`)**: Agents are version-controlled Markdown files with strict YAML frontmatter validated into Rust structs (`jarvis-core::agent::AgentDefinition`) at load time.
4. **Defense-in-Depth Autonomy**:
   - **Tiered Trust Policy**: Every tool invocation is evaluated against the agent's declared permission boundary (`AutoRun`, `Notify`, `RequireApproval`).
   - **Loop & Budget Guardrails**: Every event carries a `correlation_id` and `hop_count`. Publishing beyond `max_event_hops` is blocked automatically, and every agent run enforces a `max_steps` ceiling.
   - **Ephemeral Docker Sandbox**: Generated Python scripts run inside a non-root container with `--network=none`, `--read-only`, memory/CPU caps, and automatic `--rm` cleanup.

## Workspace Layout

- `crates/jarvis-core`: Shared domain models, `AGENT.md` parser, `jarvis.toml` config, event types, API DTOs, and trust policy evaluator.
- `crates/jarvisd`: Headless daemon binary (CLI mode + Windows Service SCM integration), SQLite storage, event bus, cron/interval scheduler, model provider adapters (`openai_compat` + `copilot_sidecar`), MCP stdio client, Docker sandbox runner, Teams webhook notifier, and Axum REST/WebSocket API.
- `sidecars/copilot-bridge`: Lightweight Node/TypeScript JSON-RPC 2.0 stdio worker that wraps `@github/copilot-sdk` so `jarvisd` stays pure Rust while supporting Copilot subscriptions.
- `apps/jarvis-ui`: Tauri v2 + React + TypeScript desktop control plane with system tray support, agent sidebar, threaded chat, tiered approval queue, and live event/trace stream.
- `agents/`: Modular per-agent directories containing `AGENT.md` definitions.
- `docker/`: Pre-built isolated execution environments (`python-sandbox`) and Playwright MCP persistent profile notes.
- `scripts/`: Windows PowerShell scripts for development and Windows Service installation.

## API Surface (`jarvisd` on `127.0.0.1:4789`)

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Daemon health, active provider, and uptime |
| `GET` | `/api/agents` | List loaded `AGENT.md` definitions & status |
| `POST` | `/api/agents/:id/trigger` | Manually trigger an agent run |
| `GET` | `/api/threads` | List agent conversation threads |
| `GET` | `/api/threads/:id/messages` | Fetch threaded chat history |
| `POST` | `/api/threads/:id/messages` | Reply to an agent thread (triggers follow-up run) |
| `GET` | `/api/approvals` | List pending & historical approval gates |
| `POST` | `/api/approvals/:id/decide` | Approve or reject a paused tool action |
| `GET` | `/api/events` | Fetch recent durable event log entries |
| `GET` | `/api/runs` | Fetch recent agent execution runs & traces |
| `WS` | `/ws` | Real-time stream of bus events, messages, and approvals |
