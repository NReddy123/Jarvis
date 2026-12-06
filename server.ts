import {
  GoogleGenAI,
  Type,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type Part,
} from "@google/genai";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import * as yaml from "js-yaml";
import { WebSocketServer, WebSocket } from "ws";

// ---------------------------------------------------------------------------
// Types matching apps/jarvis-ui/src/types/jarvis.ts and crates/jarvis-core
// ---------------------------------------------------------------------------

type TriggerSpec =
  | { type: "cron"; expression: string }
  | { type: "interval"; every_secs: number }
  | { type: "event"; topic: string }
  | { type: "manual" };

interface AgentPermissions {
  network?: string;
  filesystem?: string;
  execution?: string;
  auto_approve_tools: string[];
  require_approval_tools: string[];
}

interface AgentMeta {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  provider?: string;
  max_steps: number;
  triggers: TriggerSpec[];
  tools: string[];
  mcp_servers: string[];
  permissions: AgentPermissions;
}

interface AgentDefinition {
  meta: AgentMeta;
  runbook: string;
  raw: string;
}

interface AgentSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  provider: string;
  triggers: TriggerSpec[];
  tools: string[];
  mcp_servers: string[];
}

interface ThreadRecord {
  id: string;
  agent_id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface ImageAttachment {
  id: string;
  mime_type: string;
  data_url: string;
  label?: string;
  source?: "user_upload" | "playwright_screenshot";
}

interface MessageRecord {
  id: string;
  thread_id: string;
  role: string;
  content: string;
  tool_name?: string | null;
  tool_args?: unknown;
  attachments?: ImageAttachment[];
  created_at: string;
}

interface ApprovalRecord {
  id: string;
  run_id: string;
  thread_id: string;
  parent_thread_id?: string | null;
  correlation_id?: string | null;
  agent_id: string;
  tool_name: string;
  tool_args: unknown;
  original_args?: unknown;
  reason: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decision_note?: string | null;
  created_at: string;
  decided_at?: string | null;
}

interface StandingRule {
  id: string;
  agent_id: string;
  tool_name: string;
  scope: "agent_tool";
  created_at: string;
  expires_at: string;
  note?: string | null;
}

interface CorrelationContext {
  correlation_id: string;
  hop_count: number;
  causation_event_id: string | null;
}

interface BusEvent {
  id: string;
  topic: string;
  kind: string;
  agent_id: string | null;
  thread_id: string | null;
  run_id: string | null;
  correlation: CorrelationContext;
  payload: unknown;
  created_at: string;
}

interface RunRecord {
  id: string;
  agent_id: string;
  thread_id: string;
  correlation_id: string;
  parent_run_id?: string | null;
  hop_count: number;
  trigger_source: string;
  dry_run: boolean;
  prompt?: string | null;
  status:
    | "running"
    | "waiting_approval"
    | "waiting_input"
    | "waiting_auth"
    | "completed"
    | "canceled"
    | "failed";
  steps_taken: number;
  duration_ms?: number | null;
  error?: string | null;
  started_at: string;
  finished_at?: string | null;
}

interface ClarificationRecord {
  id: string;
  run_id: string;
  thread_id: string;
  parent_thread_id?: string | null;
  parent_run_id?: string | null;
  correlation_id: string;
  agent_id: string;
  agent_name: string;
  question: string;
  context?: string | null;
  options: string[];
  remember_key?: string | null;
  status: "pending" | "answered" | "dismissed";
  answer?: string | null;
  remembered?: boolean;
  created_at: string;
  answered_at?: string | null;
}

type A2ATaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed";

interface A2ATaskStep {
  id: string;
  label: string;
  status: "running" | "ok" | "err" | "waiting";
  tool_name?: string;
  started_at: string;
  finished_at?: string | null;
}

interface A2ATaskRecord {
  id: string;
  protocol: "a2a/1.0";
  correlation_id: string;
  parent_run_id: string | null;
  parent_thread_id: string | null;
  child_run_id: string | null;
  from_agent: string;
  to_agent: string;
  to_agent_name: string;
  target_thread_id: string;
  task: string;
  state: A2ATaskState;
  status_message: string;
  steps: A2ATaskStep[];
  pending_approval_id?: string | null;
  created_at: string;
  updated_at: string;
  finished_at?: string | null;
}

interface A2AAgentCard {
  id: string;
  name: string;
  description: string;
  version: string;
  protocolVersion: string;
  url: string;
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    stateTransitionHistory: boolean;
  };
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
  }>;
}

interface MemoryEntry {
  id: string;
  scope: string;
  key: string;
  value: string;
  embedding: number[] | null;
  embedding_model: string | null;
  created_at: string;
  updated_at: string;
}

interface McpIntegration {
  id: string;
  name: string;
  category: string;
  description: string;
  command: string;
  args: string[];
  enabled: boolean;
  status: "connected" | "ready" | "needs_config" | "disabled";
  last_checked_at: string | null;
  health_detail: string;
  env_vars: string[];
}

type TrustTier = "auto_run" | "notify" | "require_approval";

type PolicyDecision =
  | { kind: "allow"; matched_rule_id?: string }
  | { kind: "allow_with_notification" }
  | { kind: "require_approval"; reason: string };

// ---------------------------------------------------------------------------
// Configuration & Gemini Client
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT || 3000);
const GEMINI_MODEL = process.env.JARVIS_GEMINI_MODEL || "gemini-4-hydrogen";
const COPILOT_MODEL = process.env.JARVIS_COPILOT_MODEL || "gpt-4.1";
const EMBEDDING_MODEL = "gemini-embedding-2";
const RAW_DEFAULT_PROVIDER = (process.env.JARVIS_DEFAULT_PROVIDER || "").trim().toLowerCase();
const DEFAULT_PROVIDER: "copilot" | "gemini" =
  RAW_DEFAULT_PROVIDER === "copilot"
    ? "copilot"
    : RAW_DEFAULT_PROVIDER === "gemini"
      ? "gemini"
      : process.env.GEMINI_API_KEY?.trim()
        ? "gemini"
        : "copilot";
const PROVIDER_LABEL =
  DEFAULT_PROVIDER === "copilot"
    ? `copilot (${COPILOT_MODEL}${process.env.JARVIS_COPILOT_MOCK === "1" ? ", mock" : ""})`
    : `gemini (${GEMINI_MODEL})`;
const AGENTS_DIR = path.resolve(process.cwd(), "agents");
const MAX_EVENT_HOPS = 3;
const STARTED_AT = Date.now();
const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,60}$/;
const PLAYWRIGHT_MCP_ENABLED = process.env.JARVIS_PLAYWRIGHT_MCP === "true";
const CHROMIUM_PROFILE_DIR = process.env.JARVIS_CHROMIUM_PROFILE || "./data/chromium-profile";
const STATE_FILE_PATH = path.resolve(process.cwd(), "data/jarvis-state.json");
const SUBAGENT_TIMEOUT_MS = Number(process.env.JARVIS_SUBAGENT_TIMEOUT_MS || 45_000);

class RunCanceledError extends Error {
  constructor(message = "Execution canceled by user.") {
    super(message);
    this.name = "RunCanceledError";
  }
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof RunCanceledError) return true;
  if (err instanceof Error && (err.name === "AbortError" || err.name === "RunCanceledError")) {
    return true;
  }
  return false;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new RunCanceledError("Canceled by user.")
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error ? signal.reason : new RunCanceledError("Canceled by user.")
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;

function parseImageDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = dataUrl.trim().match(DATA_URL_RE);
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64 || base64.length > 12_000_000) return null;
  return { mimeType, base64 };
}

function sanitizeIncomingAttachments(raw: unknown): ImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const valid: ImageAttachment[] = [];
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const dataUrl = typeof obj.data_url === "string" ? obj.data_url : "";
    const parsed = parseImageDataUrl(dataUrl);
    if (!parsed) continue;
    valid.push({
      id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : crypto.randomUUID(),
      mime_type: parsed.mimeType,
      data_url: `data:${parsed.mimeType};base64,${parsed.base64}`,
      label: typeof obj.label === "string" ? obj.label.slice(0, 120) : undefined,
      source: obj.source === "playwright_screenshot" ? "playwright_screenshot" : "user_upload",
    });
  }
  return valid;
}

// ---------------------------------------------------------------------------
// Persistent Playwright MCP Stdio Client (active when JARVIS_PLAYWRIGHT_MCP=true)
// ---------------------------------------------------------------------------

interface McpCallResponse {
  text: string;
  images: ImageAttachment[];
  raw: unknown;
}

class PlaywrightMcpSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private nextId = 1;
  private initialized = false;
  private starting: Promise<void> | null = null;

  private async ensureReady(): Promise<void> {
    if (this.child && !this.child.killed && this.initialized) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      this.dispose();
      const child = spawn(
        "npx",
        ["-y", "@playwright/mcp@latest", "--user-data-dir", CHROMIUM_PROFILE_DIR],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      this.child = child;

      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) return;
        try {
          const msg = JSON.parse(trimmed) as { id?: number; result?: unknown; error?: { message?: string } };
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const entry = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              entry.resolve(msg.result);
            }
          }
        } catch {
          // ignore non-JSON stdout lines from npx
        }
      });

      child.on("exit", () => {
        this.initialized = false;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error("Playwright MCP process exited unexpectedly."));
        }
        this.pending.clear();
        this.child = null;
      });

      await this.sendRequest("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "jarvis-server", version: "0.2.0" },
      });
      this.sendNotification("notifications/initialized", {});
      this.initialized = true;
    })();

    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private sendNotification(method: string, params: unknown) {
    if (!this.child) return;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private sendRequest(method: string, params: unknown, timeoutMs = 45000): Promise<unknown> {
    if (!this.child) return Promise.reject(new Error("Playwright MCP process is not running."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Playwright MCP request \`${method}\` timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async callTool(name: string, args: Record<string, unknown>, label?: string): Promise<McpCallResponse> {
    await this.ensureReady();
    const raw = (await this.sendRequest("tools/call", { name, arguments: args })) as {
      content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
      isError?: boolean;
    };

    const textParts: string[] = [];
    const images: ImageAttachment[] = [];
    for (const block of raw?.content ?? []) {
      if (block.type === "text" && typeof block.text === "string") {
        textParts.push(block.text);
      } else if (block.type === "image" && typeof block.data === "string") {
        const mime = block.mimeType || "image/png";
        images.push({
          id: crypto.randomUUID(),
          mime_type: mime,
          data_url: `data:${mime};base64,${block.data}`,
          label: label || `${name} capture`,
          source: "playwright_screenshot",
        });
      }
    }

    if (raw?.isError) {
      throw new Error(textParts.join("\n") || `Playwright MCP tool \`${name}\` returned an error.`);
    }

    return { text: textParts.join("\n").trim(), images, raw };
  }

  dispose() {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;
    this.initialized = false;
  }
}

const playwrightMcp = new PlaywrightMcpSession();

// ---------------------------------------------------------------------------
// GitHub Copilot SDK Sidecar Client (JSON-RPC 2.0 over stdio)
// ---------------------------------------------------------------------------

interface CopilotBridgeMessage {
  role: string;
  content: string;
  images?: string[];
  name?: string | null;
  tool_call_id?: string | null;
}

interface CopilotBridgeToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface CopilotCompleteResult {
  content: string | null;
  tool_calls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  model?: string;
  mock?: boolean;
}

function toJsonSchema(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== "object") {
    return { type: "object", properties: {} };
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "type" && typeof v === "string") {
      out.type = v.toLowerCase();
    } else if (k === "properties" && v && typeof v === "object") {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = toJsonSchema(pv);
      }
      out.properties = props;
    } else if (k === "items" && v && typeof v === "object") {
      out.items = toJsonSchema(v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function resolveAgentProvider(agent?: AgentDefinition): {
  provider: "copilot" | "gemini";
  model: string;
} {
  const declared = agent?.meta.provider?.trim();
  if (declared) {
    const lower = declared.toLowerCase();
    if (lower.startsWith("copilot")) {
      const colonIdx = declared.indexOf(":");
      const parenMatch = declared.match(/\(([^),]+)/);
      const customModel =
        colonIdx !== -1
          ? declared.slice(colonIdx + 1).trim()
          : parenMatch
            ? parenMatch[1].trim()
            : "";
      return { provider: "copilot", model: customModel || COPILOT_MODEL };
    }
    if (lower.startsWith("gemini")) {
      const colonIdx = declared.indexOf(":");
      const parenMatch = declared.match(/\(([^),]+)/);
      const customModel =
        colonIdx !== -1
          ? declared.slice(colonIdx + 1).trim()
          : parenMatch
            ? parenMatch[1].trim()
            : "";
      return { provider: "gemini", model: customModel || GEMINI_MODEL };
    }
  }
  return DEFAULT_PROVIDER === "copilot"
    ? { provider: "copilot", model: COPILOT_MODEL }
    : { provider: "gemini", model: GEMINI_MODEL };
}

class CopilotSidecarClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<
    string,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      onDelta?: (delta: string) => void;
    }
  >();

  private resolveLaunchSpec(): { command: string; args: string[] } {
    const customCmd = process.env.JARVIS_COPILOT_SIDECAR_CMD?.trim();
    if (customCmd) {
      const customArgs = (process.env.JARVIS_COPILOT_SIDECAR_ARGS || "")
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      return { command: customCmd, args: customArgs };
    }

    const distEntry = path.resolve(process.cwd(), "sidecars/copilot-bridge/dist/index.js");
    if (fs.existsSync(distEntry)) {
      return { command: process.execPath, args: [distEntry] };
    }

    const srcEntry = path.resolve(process.cwd(), "sidecars/copilot-bridge/src/index.ts");
    if (!fs.existsSync(srcEntry)) {
      throw new Error(
        `Copilot sidecar entrypoint not found at ${srcEntry}. Build or restore sidecars/copilot-bridge.`
      );
    }

    const localTsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    if (fs.existsSync(localTsxCli)) {
      return { command: process.execPath, args: [localTsxCli, srcEntry] };
    }

    return {
      command: process.platform === "win32" ? "npx.cmd" : "npx",
      args: ["tsx", srcEntry],
    };
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }

    const spec = this.resolveLaunchSpec();
    const child = spawn(spec.command, spec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
      cwd: process.cwd(),
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: string | number | null;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { code?: number; message?: string };
        };

        if (msg.method === "copilot.delta" && msg.params) {
          const reqId = String(msg.params.request_id ?? "");
          const delta = typeof msg.params.delta === "string" ? msg.params.delta : "";
          const entry = this.pending.get(reqId);
          if (entry?.onDelta && delta) {
            entry.onDelta(delta);
          }
          return;
        }

        if (msg.id !== undefined && msg.id !== null) {
          const reqId = String(msg.id);
          const entry = this.pending.get(reqId);
          if (!entry) return;
          this.pending.delete(reqId);
          if (msg.error) {
            if (msg.error.code === -32800) {
              entry.reject(new RunCanceledError(msg.error.message || "Canceled by user."));
            } else {
              entry.reject(new Error(msg.error.message || "Copilot sidecar RPC error."));
            }
          } else {
            entry.resolve(msg.result);
          }
        }
      } catch {
        // ignore non-JSON diagnostic lines on stdout
      }
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString().trim();
      if (text) {
        console.warn(`[copilot-bridge] ${text}`);
      }
    });

    child.on("exit", (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      const err = new Error(
        `Copilot sidecar exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"}).`
      );
      for (const [, entry] of this.pending) {
        entry.reject(err);
      }
      this.pending.clear();
    });

    child.on("error", (err) => {
      if (this.child === child) {
        this.child = null;
      }
      for (const [, entry] of this.pending) {
        entry.reject(err instanceof Error ? err : new Error(String(err)));
      }
      this.pending.clear();
    });

    return child;
  }

  private sendRaw(payload: Record<string, unknown>): void {
    const child = this.ensureStarted();
    child.stdin.write(JSON.stringify(payload) + "\n");
  }

  async health(): Promise<Record<string, unknown>> {
    const id = `health-${crypto.randomUUID()}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Copilot sidecar health check timed out after 10s."));
      }, 10_000);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve((val ?? {}) as Record<string, unknown>);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      try {
        this.sendRaw({ jsonrpc: "2.0", id, method: "copilot.health", params: {} });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async complete(
    params: {
      model: string;
      system_instruction?: string;
      messages: CopilotBridgeMessage[];
      tools: CopilotBridgeToolSpec[];
      stream: boolean;
    },
    opts?: {
      signal?: AbortSignal;
      onDelta?: (delta: string) => void;
    }
  ): Promise<CopilotCompleteResult> {
    if (opts?.signal?.aborted) {
      throw opts.signal.reason instanceof Error
        ? opts.signal.reason
        : new RunCanceledError("Canceled by user.");
    }

    const id = crypto.randomUUID();
    return new Promise<CopilotCompleteResult>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (entry) {
          this.pending.delete(id);
        }
        try {
          if (this.child && !this.child.killed) {
            this.child.stdin.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: `cancel-${id}`,
                method: "copilot.cancel",
                params: { request_id: id },
              }) + "\n"
            );
          }
        } catch {
          // ignore write failures during cancellation
        }
        const reason =
          opts?.signal?.reason instanceof Error
            ? opts.signal.reason
            : new RunCanceledError("Execution canceled by user.");
        reject(reason);
      };

      if (opts?.signal) {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      const cleanup = () => {
        if (opts?.signal) {
          opts.signal.removeEventListener("abort", onAbort);
        }
      };

      this.pending.set(id, {
        onDelta: opts?.onDelta,
        resolve: (val) => {
          cleanup();
          const res = (val ?? {}) as Partial<CopilotCompleteResult>;
          resolve({
            content: typeof res.content === "string" ? res.content : null,
            tool_calls: Array.isArray(res.tool_calls) ? res.tool_calls : [],
            model: res.model,
            mock: res.mock,
          });
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });

      try {
        this.sendRaw({
          jsonrpc: "2.0",
          id,
          method: "copilot.complete",
          params,
        });
      } catch (err) {
        cleanup();
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(): void {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;
    this.pending.clear();
  }
}

const copilotSidecar = new CopilotSidecarClient();

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw new Error(
      "GEMINI_API_KEY is not configured in the server environment. Configure it in Settings > Secrets, or set JARVIS_DEFAULT_PROVIDER=copilot to use the GitHub Copilot SDK."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

// ---------------------------------------------------------------------------
// AGENT.md Parser, Loader & Hot Reload Watcher
// ---------------------------------------------------------------------------

function parseAgentMarkdown(raw: string, fallbackId?: string): AgentDefinition {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    throw new Error("AGENT.md must begin with YAML frontmatter enclosed by --- lines.");
  }

  const parsed = (yaml.load(match[1]) ?? {}) as Partial<AgentMeta>;
  const runbook = match[2].trim();
  const id = (parsed.id || fallbackId || "").trim();

  if (!AGENT_ID_PATTERN.test(id)) {
    throw new Error(
      `Invalid agent id "${id}". Use lowercase letters, numbers, and hyphens only (e.g. "release-tracker").`
    );
  }

  const meta: AgentMeta = {
    id,
    name: parsed.name || id,
    version: parsed.version || "1.0.0",
    description: parsed.description || "",
    enabled: parsed.enabled ?? true,
    provider: parsed.provider,
    max_steps: typeof parsed.max_steps === "number" ? Math.min(Math.max(parsed.max_steps, 1), 20) : 8,
    triggers: Array.isArray(parsed.triggers) && parsed.triggers.length > 0 ? parsed.triggers : [{ type: "manual" }],
    tools: Array.isArray(parsed.tools) ? parsed.tools : [],
    mcp_servers: Array.isArray(parsed.mcp_servers) ? parsed.mcp_servers : [],
    permissions: {
      network: parsed.permissions?.network,
      filesystem: parsed.permissions?.filesystem,
      execution: parsed.permissions?.execution,
      auto_approve_tools: Array.isArray(parsed.permissions?.auto_approve_tools)
        ? parsed.permissions.auto_approve_tools
        : [],
      require_approval_tools: Array.isArray(parsed.permissions?.require_approval_tools)
        ? parsed.permissions.require_approval_tools
        : [],
    },
  };

  return { meta, runbook, raw };
}

function loadAgentsFromDisk(dir: string): Map<string, AgentDefinition> {
  const map = new Map<string, AgentDefinition>();
  if (!fs.existsSync(dir)) return map;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const agentFile = path.join(dir, entry.name, "AGENT.md");
    if (!fs.existsSync(agentFile)) continue;

    try {
      const raw = fs.readFileSync(agentFile, "utf-8");
      const def = parseAgentMarkdown(raw, entry.name);
      map.set(def.meta.id, def);
    } catch (err) {
      console.warn(`[jarvis-server] Skipping invalid AGENT.md in ${entry.name}:`, err);
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Tool Declarations & Policy Evaluator
// ---------------------------------------------------------------------------

const ALL_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "playwright_check_page",
    description:
      "Read-only browser inspection via Playwright MCP using the persistent Chromium profile. Returns page status or waiting_for_auth if corporate SSO login is detected.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: "Target URL to inspect" },
        selector: { type: Type.STRING, description: "Optional CSS selector to read text from" },
      },
      required: ["url"],
    },
  },
  {
    name: "playwright_screenshot",
    description:
      "Navigate to a URL via Playwright MCP and capture a visual screenshot plus DOM accessibility snapshot so you can inspect form fields, errors, or UI state and ask clarifying questions before acting.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: "Target URL to navigate to and screenshot" },
        full_page: {
          type: Type.BOOLEAN,
          description: "Capture full scrollable page screenshot (default true)",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "playwright_submit_form",
    description:
      "Mutating browser action via Playwright MCP to fill and submit a web form (e.g., timesheet). Requires a live Playwright MCP browser connection and human approval. Never simulates submission.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: "Target form URL" },
        actions: {
          type: Type.ARRAY,
          description: "Ordered list of form fill/click actions",
          items: {
            type: Type.OBJECT,
            properties: {
              action: { type: Type.STRING, description: "Action type (fill, click, submit)" },
              selector: { type: Type.STRING, description: "CSS selector or field label" },
              value: { type: Type.STRING, description: "Optional value to enter" },
            },
          },
        },
      },
      required: ["url", "actions"],
    },
  },
  {
    name: "github_list_recent_prs",
    description:
      "Poll GitHub REST API for recent open pull requests and recent commits on a repository.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        repo: {
          type: Type.STRING,
          description: "owner/repo format (defaults to GITHUB_REVIEW_REPO or NReddy123/Jarvis)",
        },
        limit: { type: Type.INTEGER, description: "Max PRs to return (default 5)" },
      },
      required: ["repo"],
    },
  },
  {
    name: "teams_post_message",
    description:
      "Post a formatted card/message to Microsoft Teams via Incoming Webhook. Gated by approval unless auto-approved.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Card title" },
        summary: { type: Type.STRING, description: "Summary body of the Teams alert" },
        webhook_url: {
          type: Type.STRING,
          description: "Optional override; defaults to TEAMS_WEBHOOK_URL env var",
        },
      },
      required: ["title", "summary"],
    },
  },
  {
    name: "docker_run_python",
    description:
      "Execute a Python script inside an ephemeral, network-disabled, read-only Docker container.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        code: { type: Type.STRING, description: "Python 3 source code to run" },
      },
      required: ["code"],
    },
  },
  {
    name: "memory_write",
    description:
      "Store a persistent key/value fact in semantic cross-agent memory (indexed with Gemini embeddings).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: { type: Type.STRING, description: "Memory key" },
        value: { type: Type.STRING, description: "Memory value" },
      },
      required: ["key", "value"],
    },
  },
  {
    name: "memory_search",
    description:
      "Semantically search facts stored across all Jarvis agents using Gemini vector embeddings.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: "Natural-language search query" },
        scope: { type: Type.STRING, description: "Optional agent ID scope filter" },
        limit: { type: Type.INTEGER, description: "Maximum number of matches (default 5)" },
      },
      required: ["query"],
    },
  },
  {
    name: "get_workspace_digest",
    description:
      "Return a structured digest of recent runs, pending approvals, standing rules, and recent bus events across all Jarvis agents.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: "Max recent runs/events to include (default 10)" },
      },
    },
  },
  {
    name: "list_agents",
    description:
      "List all available specialist Jarvis agents with their IDs, descriptions, tools, and latest run statuses so the orchestrator can route tasks accurately.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "delegate_to_agent",
    description:
      "Delegate a task to a specialist Jarvis agent (e.g., github-reviewer, friday-timesheet, security-triage, daily-briefing), run it on the same workflow trace, and return its findings, tool outcomes, and any pending approvals.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        agent_id: {
          type: Type.STRING,
          description: "Target specialist agent ID (e.g. github-reviewer, friday-timesheet, security-triage, daily-briefing)",
        },
        task: {
          type: Type.STRING,
          description: "Clear instruction or question for the specialist agent to execute",
        },
        forward_attachments: {
          type: Type.BOOLEAN,
          description: "Forward the user's latest attached screenshot(s) from this chat to the specialist agent (default true)",
        },
      },
      required: ["agent_id", "task"],
    },
  },
  {
    name: "publish_bus_event",
    description:
      "Publish an event to the internal Jarvis event bus so downstream subscribed agents (e.g. security-triage on github.pr.flagged) automatically chain and react.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Event topic name (e.g. github.pr.flagged)" },
        payload: {
          type: Type.OBJECT,
          description: "Structured payload for downstream agents",
          properties: {
            summary: { type: Type.STRING, description: "Short summary of the event" },
            severity: { type: Type.STRING, description: "Optional severity level" },
            reference: { type: Type.STRING, description: "Optional PR/commit/URL reference" },
          },
        },
      },
      required: ["topic", "payload"],
    },
  },
  {
    name: "ask_user_question",
    description:
      "Pause the current run (A2A input-required) to ask the user a structured clarifying question directly in the chat window when required details, filters, project codes, or preferences are missing or ambiguous. Once the user answers, the run resumes automatically.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        question: {
          type: Type.STRING,
          description: "Clear, concise question for the user (1-2 sentences).",
        },
        context: {
          type: Type.STRING,
          description: "Optional brief reason explaining what you found so far and why this input is needed.",
        },
        options: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Optional 2-4 short quick-reply choices the user can tap on mobile.",
        },
        remember_key: {
          type: Type.STRING,
          description: "Optional short memory key (e.g. default_project_code or pr_filter_mode) if this preference can be saved for future runs.",
        },
      },
      required: ["question"],
    },
  },
];

function declaredRisk(toolName: string): TrustTier {
  switch (toolName) {
    case "ask_user_question":
    case "list_agents":
    case "delegate_to_agent":
    case "github_list_recent_prs":
    case "memory_read":
    case "memory_search":
    case "get_workspace_digest":
    case "playwright_check_page":
    case "playwright_screenshot":
    case "mcp_call_readonly":
      return "auto_run";
    case "docker_run_python":
    case "memory_write":
    case "publish_bus_event":
      return "notify";
    default:
      return "require_approval";
  }
}

// ---------------------------------------------------------------------------
// Jarvis Runtime State, Semantic Memory, Standing Rules & MCP Catalog
// ---------------------------------------------------------------------------

let agents = loadAgentsFromDisk(AGENTS_DIR);
const threads = new Map<string, ThreadRecord>();
const messagesByThread = new Map<string, MessageRecord[]>();
const approvals = new Map<string, ApprovalRecord>();
const clarifications = new Map<string, ClarificationRecord>();
const standingRules = new Map<string, StandingRule>();
const runs: RunRecord[] = [];
const events: BusEvent[] = [];
const memoryEntries: MemoryEntry[] = [];
const a2aTasks = new Map<string, A2ATaskRecord>();
const wsClients = new Set<WebSocket>();

interface ActiveRunEntry {
  controller: AbortController;
  run: RunRecord;
  parentRunId: string | null;
  childRunIds: Set<string>;
  a2aTask?: A2ATaskRecord;
}

const activeRuns = new Map<string, ActiveRunEntry>();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistState() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(STATE_FILE_PATH), { recursive: true });
      const trimmedMessages: Record<string, MessageRecord[]> = {};
      for (const [tid, list] of messagesByThread.entries()) {
        trimmedMessages[tid] = list.slice(-50).map((m) => ({
          ...m,
          attachments: m.attachments?.map((a) =>
            a.data_url.length > 600_000
              ? { ...a, data_url: "" }
              : a
          ).filter((a) => Boolean(a.data_url)),
        }));
      }
      const snapshot = {
        saved_at: new Date().toISOString(),
        threads: Array.from(threads.values()),
        messagesByThread: trimmedMessages,
        approvals: Array.from(approvals.values()).slice(0, 80),
        clarifications: Array.from(clarifications.values()).slice(0, 80),
        standingRules: Array.from(standingRules.values()),
        memoryEntries: memoryEntries.slice(0, 120),
      };
      fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(snapshot), "utf-8");
    } catch (err) {
      console.warn("[jarvis-server] Failed to persist state:", err);
    }
  }, 450);
}

function hydratePersistedState() {
  if (!fs.existsSync(STATE_FILE_PATH)) return;
  try {
    const raw = fs.readFileSync(STATE_FILE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as {
      threads?: ThreadRecord[];
      messagesByThread?: Record<string, MessageRecord[]>;
      approvals?: ApprovalRecord[];
      clarifications?: ClarificationRecord[];
      standingRules?: StandingRule[];
      memoryEntries?: MemoryEntry[];
    };
    for (const t of parsed.threads ?? []) {
      if (t && t.id && agents.has(t.agent_id)) {
        threads.set(t.id, t);
      }
    }
    for (const [tid, list] of Object.entries(parsed.messagesByThread ?? {})) {
      if (threads.has(tid) && Array.isArray(list)) {
        messagesByThread.set(tid, list);
      }
    }
    for (const ap of parsed.approvals ?? []) {
      if (ap && ap.id) approvals.set(ap.id, ap);
    }
    for (const cl of parsed.clarifications ?? []) {
      if (cl && cl.id) clarifications.set(cl.id, cl);
    }
    for (const rule of parsed.standingRules ?? []) {
      if (rule && rule.id && Date.parse(rule.expires_at) > Date.now()) {
        standingRules.set(rule.id, rule);
      }
    }
    for (const mem of parsed.memoryEntries ?? []) {
      if (mem && mem.id) memoryEntries.push(mem);
    }
  } catch (err) {
    console.warn("[jarvis-server] Skipping unreadable state file:", err);
  }
}

hydratePersistedState();

function buildAgentCard(agent: AgentDefinition, baseUrl = ""): A2AAgentCard {
  const isOrchestrator = agent.meta.id === "jarvis";
  const skills = isOrchestrator
    ? Array.from(agents.values())
        .filter((a) => a.meta.enabled && a.meta.id !== "jarvis")
        .map((a) => ({
          id: a.meta.id,
          name: a.meta.name,
          description: a.meta.description,
          tags: a.meta.tools,
        }))
    : [
        {
          id: agent.meta.id,
          name: agent.meta.name,
          description: agent.meta.description,
          tags: agent.meta.tools,
        },
      ];

  return {
    id: agent.meta.id,
    name: agent.meta.name,
    description: agent.meta.description,
    version: agent.meta.version,
    protocolVersion: "0.2.0",
    url: `${baseUrl}/api/a2a/rpc`,
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    skills,
  };
}

function emitA2ATaskUpdate(task: A2ATaskRecord, correlation: CorrelationContext) {
  task.updated_at = nowIso();
  a2aTasks.set(task.id, task);
  if (a2aTasks.size > 100) {
    const oldestKey = a2aTasks.keys().next().value;
    if (oldestKey) a2aTasks.delete(oldestKey);
  }
  publishEvent(
    `a2a.task.${task.id}`,
    "a2a_task_updated",
    task.to_agent,
    task.parent_thread_id ?? task.target_thread_id,
    task.child_run_id ?? task.parent_run_id,
    correlation,
    { task }
  );
}

function cancelRunTree(
  runId: string,
  reason = "Canceled by user."
): { canceled_run_ids: string[]; canceled_task_ids: string[] } {
  const canceledRunIds: string[] = [];
  const canceledTaskIds: string[] = [];
  const visited = new Set<string>();

  const abortRecursive = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);

    const entry = activeRuns.get(id);
    if (entry) {
      // Abort children first so cascading stop is immediate
      for (const childId of Array.from(entry.childRunIds)) {
        abortRecursive(childId);
      }
      // Also find any active run referencing this id as parentRunId
      for (const [otherId, other] of activeRuns.entries()) {
        if (other.parentRunId === id) {
          abortRecursive(otherId);
        }
      }

      if (!entry.controller.signal.aborted) {
        entry.controller.abort(new RunCanceledError(reason));
      }
      if (entry.run.status === "running") {
        entry.run.status = "canceled";
        entry.run.error = reason;
        entry.run.finished_at = nowIso();
        entry.run.duration_ms = Math.max(0, Date.now() - Date.parse(entry.run.started_at));
        canceledRunIds.push(entry.run.id);

        publishEvent(
          `agent.${entry.run.agent_id}.run`,
          "agent_run_canceled",
          entry.run.agent_id,
          entry.run.thread_id,
          entry.run.id,
          {
            correlation_id: entry.run.correlation_id,
            hop_count: entry.run.hop_count,
            causation_event_id: null,
          },
          { reason }
        );
      }
      if (entry.a2aTask && entry.a2aTask.state !== "completed" && entry.a2aTask.state !== "failed") {
        entry.a2aTask.state = "canceled";
        entry.a2aTask.status_message = reason;
        entry.a2aTask.finished_at = nowIso();
        for (const st of entry.a2aTask.steps) {
          if (st.status === "running") {
            st.status = "err";
            st.finished_at = nowIso();
          }
        }
        canceledTaskIds.push(entry.a2aTask.id);
        emitA2ATaskUpdate(entry.a2aTask, {
          correlation_id: entry.run.correlation_id,
          hop_count: entry.run.hop_count,
          causation_event_id: null,
        });
      }
    }
  };

  abortRecursive(runId);
  return { canceled_run_ids: canceledRunIds, canceled_task_ids: canceledTaskIds };
}

const mcpIntegrations: McpIntegration[] = [
  {
    id: "playwright",
    name: "Playwright Browser MCP",
    category: "Browser Automation",
    description: "Persistent Chromium session for visual screenshots, SSO/MFA portals, and gated form submissions.",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest", "--user-data-dir", CHROMIUM_PROFILE_DIR],
    enabled: true,
    status: PLAYWRIGHT_MCP_ENABLED ? "connected" : "needs_config",
    last_checked_at: null,
    health_detail: PLAYWRIGHT_MCP_ENABLED
      ? `Live Playwright MCP enabled (${CHROMIUM_PROFILE_DIR})`
      : "No live browser in cloud preview — attach screenshots in chat for Gemini Vision, or run locally with JARVIS_PLAYWRIGHT_MCP=true",
    env_vars: ["JARVIS_PLAYWRIGHT_MCP", "TIMESHEET_URL"],
  },
  {
    id: "github",
    name: "GitHub REST & PR Monitor",
    category: "Engineering",
    description: "Polls pull requests and commits over HTTPS without inbound webhooks.",
    command: "builtin",
    args: ["github_list_recent_prs"],
    enabled: true,
    status: process.env.GITHUB_TOKEN ? "connected" : "ready",
    last_checked_at: null,
    health_detail: process.env.GITHUB_TOKEN
      ? "Authenticated with GITHUB_TOKEN"
      : "Public repo polling ready (set GITHUB_TOKEN for private repos)",
    env_vars: ["GITHUB_TOKEN", "GITHUB_REVIEW_REPO"],
  },
  {
    id: "teams-webhook",
    name: "Microsoft Teams Webhook",
    category: "Notifications",
    description: "Posts gated alert cards and daily briefings to a Teams channel.",
    command: "builtin",
    args: ["teams_post_message"],
    enabled: true,
    status:
      process.env.TEAMS_WEBHOOK_URL && !process.env.TEAMS_WEBHOOK_URL.includes("your-webhook-url")
        ? "connected"
        : "needs_config",
    last_checked_at: null,
    health_detail: "Set TEAMS_WEBHOOK_URL for live delivery (dry-run preview otherwise)",
    env_vars: ["TEAMS_WEBHOOK_URL"],
  },
  {
    id: "docker-python",
    name: "Docker Python Sandbox",
    category: "Isolated Compute",
    description: "Runs untrusted Python calculations inside network-disabled containers.",
    command: "docker",
    args: ["run", "--rm", "--network=none", "--read-only", "jarvis-python-sandbox:latest"],
    enabled: false,
    status: "needs_config",
    last_checked_at: null,
    health_detail: "Requires local Docker Desktop runtime",
    env_vars: [],
  },
  {
    id: "google-workspace",
    name: "Google Workspace MCP",
    category: "Productivity",
    description: "Calendar schedule and Gmail triage feed for the Daily Morning Briefing.",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-gdrive"],
    enabled: false,
    status: "disabled",
    last_checked_at: null,
    health_detail: "Enable and configure OAuth credentials for local Workspace access",
    env_vars: ["GOOGLE_OAUTH_TOKEN"],
  },
  {
    id: "linear-jira",
    name: "Jira / Linear Issue Tracker",
    category: "Engineering",
    description: "Correlates PR findings with open sprint tickets and release blockers.",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-linear"],
    enabled: false,
    status: "disabled",
    last_checked_at: null,
    health_detail: "Enable to link PR alerts with issue trackers",
    env_vars: ["LINEAR_API_KEY"],
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function rootCorrelation(): CorrelationContext {
  return {
    correlation_id: crypto.randomUUID(),
    hop_count: 0,
    causation_event_id: null,
  };
}

function nextCorrelation(parent: CorrelationContext, causationEventId: string): CorrelationContext {
  return {
    correlation_id: parent.correlation_id,
    hop_count: parent.hop_count + 1,
    causation_event_id: causationEventId,
  };
}

function getActiveStandingRule(agentId: string, toolName: string): StandingRule | undefined {
  const now = Date.now();
  for (const rule of standingRules.values()) {
    if (
      rule.agent_id === agentId &&
      rule.tool_name === toolName &&
      Date.parse(rule.expires_at) > now
    ) {
      return rule;
    }
  }
  return undefined;
}

function evaluatePolicy(agent: AgentDefinition, toolName: string): PolicyDecision {
  const matchedRule = getActiveStandingRule(agent.meta.id, toolName);
  if (matchedRule) {
    return { kind: "allow", matched_rule_id: matchedRule.id };
  }

  const { require_approval_tools, auto_approve_tools } = agent.meta.permissions;
  if (require_approval_tools.includes(toolName) || require_approval_tools.includes("*")) {
    return {
      kind: "require_approval",
      reason: `Tool \`${toolName}\` is explicitly gated in AGENT.md`,
    };
  }
  if (auto_approve_tools.includes(toolName)) {
    return { kind: "allow" };
  }
  const risk = declaredRisk(toolName);
  if (risk === "auto_run") return { kind: "allow" };
  if (risk === "notify") return { kind: "allow_with_notification" };
  return {
    kind: "require_approval",
    reason: `Tool \`${toolName}\` modifies external or local state and requires approval`,
  };
}

function toolSpecsForAgent(agent: AgentDefinition): FunctionDeclaration[] {
  if (!agent.meta.tools.length) return ALL_TOOL_DECLARATIONS;
  return ALL_TOOL_DECLARATIONS.filter(
    (spec) =>
      spec.name &&
      (spec.name === "ask_user_question" ||
        agent.meta.tools.includes(spec.name) ||
        agent.meta.tools.includes("*"))
  );
}

function broadcastWsFrame(evt: BusEvent) {
  const serialized = JSON.stringify(evt);
  for (const client of wsClients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

function publishEvent(
  topic: string,
  kind: string,
  agentId: string | null,
  threadId: string | null,
  runId: string | null,
  correlation: CorrelationContext,
  payload: unknown
): BusEvent {
  const evt: BusEvent = {
    id: crypto.randomUUID(),
    topic,
    kind,
    agent_id: agentId,
    thread_id: threadId,
    run_id: runId,
    correlation,
    payload,
    created_at: nowIso(),
  };
  events.unshift(evt);
  if (events.length > 250) events.length = 250;

  broadcastWsFrame(evt);
  return evt;
}

function getOrCreateDefaultThread(agent: AgentDefinition): ThreadRecord {
  for (const t of threads.values()) {
    if (t.agent_id === agent.meta.id) {
      t.title = agent.meta.name;
      return t;
    }
  }
  const ts = nowIso();
  const thread: ThreadRecord = {
    id: crypto.randomUUID(),
    agent_id: agent.meta.id,
    title: agent.meta.name,
    status: "active",
    created_at: ts,
    updated_at: ts,
  };
  threads.set(thread.id, thread);
  messagesByThread.set(thread.id, []);
  return thread;
}

function syncDefaultThreads() {
  for (const agent of agents.values()) {
    getOrCreateDefaultThread(agent);
  }
}

syncDefaultThreads();

function reloadAgentsFromDisk(reason: string) {
  agents = loadAgentsFromDisk(AGENTS_DIR);
  syncDefaultThreads();
  publishEvent(
    "system.agents.reloaded",
    "agents_reloaded",
    null,
    null,
    null,
    rootCorrelation(),
    { reason, loaded_agents: agents.size, agent_ids: Array.from(agents.keys()) }
  );
}

// Live file watcher for ./agents hot reload
let watchDebounce: ReturnType<typeof setTimeout> | null = null;
if (fs.existsSync(AGENTS_DIR)) {
  try {
    fs.watch(AGENTS_DIR, { recursive: true }, (_eventType, filename) => {
      if (!filename || !filename.endsWith("AGENT.md")) return;
      if (watchDebounce) clearTimeout(watchDebounce);
      watchDebounce = setTimeout(() => {
        reloadAgentsFromDisk(`file_changed:${filename}`);
      }, 250);
    });
  } catch (err) {
    console.warn("[jarvis-server] fs.watch fallback (recursive unsupported):", err);
  }
}

function appendMessage(
  threadId: string,
  role: string,
  content: string,
  toolName?: string | null,
  toolArgs?: unknown,
  attachments?: ImageAttachment[]
): MessageRecord {
  const msg: MessageRecord = {
    id: crypto.randomUUID(),
    thread_id: threadId,
    role,
    content,
    tool_name: toolName ?? null,
    tool_args: toolArgs,
    attachments: attachments && attachments.length > 0 ? attachments : undefined,
    created_at: nowIso(),
  };
  const list = messagesByThread.get(threadId) ?? [];
  list.push(msg);
  messagesByThread.set(threadId, list);

  const thread = threads.get(threadId);
  if (thread) {
    thread.updated_at = msg.created_at;
  }
  schedulePersistState();
  return msg;
}

// ---------------------------------------------------------------------------
// Semantic Memory Helpers (gemini-embedding-2 + cosine similarity)
// ---------------------------------------------------------------------------

async function computeEmbedding(text: string): Promise<number[] | null> {
  if (!process.env.GEMINI_API_KEY?.trim()) return null;
  try {
    const ai = createGeminiClient();
    const res = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: [text],
    });
    const values = res.embeddings?.[0]?.values;
    return Array.isArray(values) && values.length > 0 ? values : null;
  } catch (err) {
    console.warn("[jarvis-server] Embedding call failed, falling back to lexical score:", err);
    return null;
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function lexicalSimilarity(query: string, text: string): number {
  const qTokens = new Set(
    query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1)
  );
  if (qTokens.size === 0) return 0;
  const target = text.toLowerCase();
  let hits = 0;
  for (const t of qTokens) {
    if (target.includes(t)) hits++;
  }
  return hits / qTokens.size;
}

async function upsertSemanticMemory(
  scope: string,
  key: string,
  value: string
): Promise<MemoryEntry> {
  const textToEmbed = `[${scope}] ${key}: ${value}`;
  const embedding = await computeEmbedding(textToEmbed);
  const ts = nowIso();

  const existing = memoryEntries.find((m) => m.scope === scope && m.key === key);
  if (existing) {
    existing.value = value;
    existing.embedding = embedding;
    existing.embedding_model = embedding ? EMBEDDING_MODEL : null;
    existing.updated_at = ts;
    schedulePersistState();
    return existing;
  }

  const entry: MemoryEntry = {
    id: crypto.randomUUID(),
    scope,
    key,
    value,
    embedding,
    embedding_model: embedding ? EMBEDDING_MODEL : null,
    created_at: ts,
    updated_at: ts,
  };
  memoryEntries.unshift(entry);
  schedulePersistState();
  return entry;
}

async function searchSemanticMemory(
  query: string,
  scope?: string,
  limit = 5
): Promise<Array<{ entry: Omit<MemoryEntry, "embedding">; score: number; mode: "vector" | "lexical" }>> {
  const candidates = scope
    ? memoryEntries.filter((m) => m.scope === scope)
    : memoryEntries;

  if (candidates.length === 0) return [];

  const queryVec = await computeEmbedding(query);

  const scored = candidates.map((m) => {
    const combined = `${m.scope} ${m.key} ${m.value}`;
    if (queryVec && m.embedding) {
      return {
        entry: {
          id: m.id,
          scope: m.scope,
          key: m.key,
          value: m.value,
          embedding_model: m.embedding_model,
          created_at: m.created_at,
          updated_at: m.updated_at,
        },
        score: Number(cosineSimilarity(queryVec, m.embedding).toFixed(4)),
        mode: "vector" as const,
      };
    }
    return {
      entry: {
        id: m.id,
        scope: m.scope,
        key: m.key,
        value: m.value,
        embedding_model: m.embedding_model,
        created_at: m.created_at,
        updated_at: m.updated_at,
      },
      score: Number(lexicalSimilarity(query, combined).toFixed(4)),
      mode: "lexical" as const,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, Math.min(limit, 20)));
}

// ---------------------------------------------------------------------------
// Multi-Agent Event Bus Chaining Dispatcher
// ---------------------------------------------------------------------------

function topicMatches(subscribedTopic: string, emittedTopic: string): boolean {
  if (subscribedTopic === "*" || subscribedTopic === emittedTopic) return true;
  if (subscribedTopic.endsWith(".*")) {
    const prefix = subscribedTopic.slice(0, -1);
    return emittedTopic.startsWith(prefix);
  }
  return false;
}

function dispatchSubscribedAgents(
  parentEvent: BusEvent,
  parentRunId: string,
  dryRun: boolean
): string[] {
  if (parentEvent.correlation.hop_count >= MAX_EVENT_HOPS) {
    publishEvent(
      "system.guardrail.max_hops",
      "guardrail_blocked",
      parentEvent.agent_id,
      parentEvent.thread_id,
      parentRunId,
      parentEvent.correlation,
      {
        topic: parentEvent.topic,
        hop_count: parentEvent.correlation.hop_count,
        max_hops: MAX_EVENT_HOPS,
      }
    );
    return [];
  }

  const triggeredIds: string[] = [];
  for (const candidate of agents.values()) {
    if (!candidate.meta.enabled) continue;
    if (candidate.meta.id === parentEvent.agent_id) continue;

    const hasMatch = candidate.meta.triggers.some(
      (t) => t.type === "event" && topicMatches(t.topic, parentEvent.topic)
    );
    if (!hasMatch) continue;

    triggeredIds.push(candidate.meta.id);
    const childCorrelation = nextCorrelation(parentEvent.correlation, parentEvent.id);
    const thread = getOrCreateDefaultThread(candidate);
    const prompt = `Chained event trigger on topic \`${parentEvent.topic}\` (hop ${childCorrelation.hop_count}/${MAX_EVENT_HOPS}) from agent \`${parentEvent.agent_id ?? "system"}\`.\nPayload:\n${JSON.stringify(parentEvent.payload, null, 2)}\n\nFollow your AGENT.md runbook.`;

    const msg = appendMessage(thread.id, "user", prompt);
    publishEvent(
      `thread.${thread.id}.message`,
      "message_posted",
      candidate.meta.id,
      thread.id,
      null,
      childCorrelation,
      { message: msg }
    );

    // Fire downstream chained agent asynchronously on the same correlation_id
    void executeRun(
      candidate,
      thread.id,
      `event:${parentEvent.topic}`,
      childCorrelation,
      { parentRunId, dryRun, prompt }
    );
  }

  return triggeredIds;
}

// ---------------------------------------------------------------------------
// Tool Execution
// ---------------------------------------------------------------------------

interface ToolExecutionOutput {
  data: unknown;
  attachments?: ImageAttachment[];
}

async function executeTool(
  agent: AgentDefinition,
  threadId: string,
  runId: string,
  correlation: CorrelationContext,
  toolName: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  signal?: AbortSignal
): Promise<ToolExecutionOutput> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new RunCanceledError();
  }
  switch (toolName) {
    case "github_list_recent_prs": {
      const configuredRepo = process.env.GITHUB_REVIEW_REPO?.trim();
      const rawRepo = typeof args.repo === "string" ? args.repo.trim() : "";
      const repo =
        rawRepo && rawRepo !== "your-org/your-repo" && rawRepo !== "GITHUB_REVIEW_REPO"
          ? rawRepo
          : configuredRepo && configuredRepo !== "your-org/your-repo"
            ? configuredRepo
            : "NReddy123/Jarvis";
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 20) : 5;

      const headers: Record<string, string> = {
        "User-Agent": "jarvisd/0.1",
        Accept: "application/vnd.github+json",
      };
      const token = process.env.GITHUB_TOKEN?.trim();
      if (token && !token.startsWith("ghp_your_token")) {
        headers.Authorization = `Bearer ${token}`;
      }

      const [prsResp, commitsResp] = await Promise.all([
        fetch(`https://api.github.com/repos/${repo}/pulls?state=open&per_page=${limit}`, {
          headers,
          signal,
        }),
        fetch(`https://api.github.com/repos/${repo}/commits?per_page=5`, { headers, signal }),
      ]);

      if (!prsResp.ok) {
        const text = await prsResp.text();
        throw new Error(`GitHub API error (${prsResp.status}) for ${repo}: ${text.slice(0, 300)}`);
      }

      const prsRaw = (await prsResp.json()) as Array<Record<string, unknown>>;
      const open_prs = prsRaw.map((pr) => ({
        number: pr.number,
        title: pr.title,
        author: (pr.user as Record<string, unknown> | undefined)?.login ?? "unknown",
        html_url: pr.html_url,
        updated_at: pr.updated_at,
        draft: pr.draft,
      }));

      let recent_commits: Array<Record<string, unknown>> = [];
      if (commitsResp.ok) {
        const commitsRaw = (await commitsResp.json()) as Array<Record<string, unknown>>;
        recent_commits = commitsRaw.map((c) => {
          const commitObj = (c.commit as Record<string, unknown> | undefined) ?? {};
          const authorObj = (commitObj.author as Record<string, unknown> | undefined) ?? {};
          return {
            sha: typeof c.sha === "string" ? c.sha.slice(0, 7) : "",
            message: commitObj.message,
            author: authorObj.name,
            date: authorObj.date,
          };
        });
      }

      return { data: { repo, open_prs, recent_commits } };
    }

    case "playwright_check_page": {
      const configuredUrl = process.env.TIMESHEET_URL?.trim();
      const requestedUrl = typeof args.url === "string" ? args.url.trim() : "";
      const targetUrl =
        requestedUrl && requestedUrl !== "TIMESHEET_URL"
          ? requestedUrl
          : configuredUrl || "https://timesheet.example.com";

      const weekStart = new Date();
      weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
      const weekLabel = weekStart.toISOString().slice(0, 10);

      if (PLAYWRIGHT_MCP_ENABLED) {
        const nav = await playwrightMcp.callTool("browser_navigate", { url: targetUrl });
        const snap = await playwrightMcp.callTool("browser_snapshot", {});
        const combined = `${nav.text}\n${snap.text}`.toLowerCase();
        const needsAuth =
          combined.includes("sign in") ||
          combined.includes("single sign-on") ||
          combined.includes("sso") ||
          combined.includes("two-factor") ||
          combined.includes("mfa");
        return {
          data: {
            url: targetUrl,
            browser_mcp_connected: true,
            status: needsAuth ? "waiting_for_auth" : "page_loaded",
            week_starting: weekLabel,
            snapshot_excerpt: snap.text.slice(0, 3500),
          },
          attachments: [...nav.images, ...snap.images],
        };
      }

      if (targetUrl.includes("example.com")) {
        return {
          data: {
            url: targetUrl,
            browser_mcp_connected: false,
            simulated_preview: true,
            status: "not_submitted",
            week_starting: weekLabel,
            note: "No live Playwright MCP browser is connected in this cloud preview (and TIMESHEET_URL is still the placeholder example.com). Ask the user to attach or paste a screenshot of their real timesheet page in chat for immediate Gemini Vision inspection, or run Jarvis locally with JARVIS_PLAYWRIGHT_MCP=true and TIMESHEET_URL configured.",
          },
        };
      }

      try {
        const resp = await fetch(targetUrl, { method: "HEAD", redirect: "follow" });
        return {
          data: {
            url: targetUrl,
            browser_mcp_connected: false,
            http_status: resp.status,
            status: resp.status === 401 || resp.status === 403 ? "waiting_for_auth" : "unreachable_for_dom_inspection",
            week_starting: weekLabel,
            note: "Only an HTTP HEAD check ran because no live Playwright MCP browser is connected in this environment. Attach a screenshot in chat for visual inspection, or run locally with JARVIS_PLAYWRIGHT_MCP=true.",
          },
        };
      } catch (err) {
        return {
          data: {
            url: targetUrl,
            browser_mcp_connected: false,
            status: "waiting_for_auth",
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    case "playwright_screenshot": {
      const configuredUrl = process.env.TIMESHEET_URL?.trim();
      const requestedUrl = typeof args.url === "string" ? args.url.trim() : "";
      const targetUrl =
        requestedUrl && requestedUrl !== "TIMESHEET_URL"
          ? requestedUrl
          : configuredUrl || "https://timesheet.example.com";
      const fullPage = typeof args.full_page === "boolean" ? args.full_page : true;

      if (!PLAYWRIGHT_MCP_ENABLED) {
        return {
          data: {
            captured: false,
            browser_mcp_connected: false,
            url: targetUrl,
            reason:
              "Playwright MCP browser is not connected in this cloud preview environment. The user can paste or attach a screenshot of the page directly in chat for immediate Gemini Vision analysis, or run Jarvis locally with JARVIS_PLAYWRIGHT_MCP=true.",
          },
        };
      }

      const nav = await playwrightMcp.callTool("browser_navigate", { url: targetUrl });
      const snap = await playwrightMcp.callTool("browser_snapshot", {});
      const shot = await playwrightMcp.callTool(
        "browser_take_screenshot",
        { fullPage },
        `Screenshot: ${targetUrl}`
      );
      const capturedImages = [...shot.images, ...nav.images, ...snap.images];
      return {
        data: {
          captured: capturedImages.length > 0,
          browser_mcp_connected: true,
          url: targetUrl,
          image_count: capturedImages.length,
          snapshot_excerpt: snap.text.slice(0, 3500),
          note:
            capturedImages.length > 0
              ? "Screenshot captured and attached as visual input. Inspect all fields, warnings, and missing inputs before proposing any submission."
              : "Navigated and captured DOM snapshot, but Playwright MCP did not return an image block.",
        },
        attachments: capturedImages,
      };
    }

    case "playwright_submit_form": {
      const configuredUrl = process.env.TIMESHEET_URL?.trim();
      const requestedUrl = typeof args.url === "string" ? args.url.trim() : "";
      const targetUrl =
        requestedUrl && requestedUrl !== "TIMESHEET_URL"
          ? requestedUrl
          : configuredUrl || "https://timesheet.example.com";
      const actions = Array.isArray(args.actions) ? args.actions : [];

      if (dryRun) {
        return {
          data: {
            submitted: false,
            executed: false,
            dry_run: true,
            browser_mcp_connected: PLAYWRIGHT_MCP_ENABLED,
            url: targetUrl,
            planned_actions_count: actions.length,
            planned_actions: actions,
            note: "Dry-Run mode: no browser form submission was executed.",
            timestamp: nowIso(),
          },
        };
      }

      // Strict non-simulation guard: NEVER fabricate submitted: true without a real Playwright MCP browser
      if (!PLAYWRIGHT_MCP_ENABLED) {
        return {
          data: {
            submitted: false,
            executed: false,
            simulated: false,
            browser_mcp_connected: false,
            url: targetUrl,
            planned_actions_count: actions.length,
            planned_actions: actions,
            error:
              "Form was NOT submitted because no live Playwright MCP browser is connected in this cloud preview environment. Run Jarvis locally with JARVIS_PLAYWRIGHT_MCP=true and TIMESHEET_URL pointing to your real portal (using your persistent Chromium SSO profile) to execute real submissions.",
            timestamp: nowIso(),
          },
        };
      }

      await playwrightMcp.callTool("browser_navigate", { url: targetUrl });
      const evalResult = await playwrightMcp.callTool("browser_evaluate", {
        function: `() => {
          const actions = ${JSON.stringify(actions)};
          const applied = [];
          for (const step of actions) {
            const el = step.selector ? document.querySelector(step.selector) : null;
            if (!el) {
              applied.push({ ...step, ok: false, error: "Element not found" });
              continue;
            }
            if (step.action === "fill") {
              el.focus();
              el.value = step.value ?? "";
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
              applied.push({ ...step, ok: true });
            } else if (step.action === "click" || step.action === "submit") {
              el.click();
              applied.push({ ...step, ok: true });
            } else {
              applied.push({ ...step, ok: false, error: "Unsupported action" });
            }
          }
          return { applied, title: document.title, url: window.location.href };
        }`,
      });
      const proofShot = await playwrightMcp.callTool(
        "browser_take_screenshot",
        { fullPage: true },
        `Post-submit verification: ${targetUrl}`
      );
      return {
        data: {
          submitted: true,
          executed: true,
          browser_mcp_connected: true,
          url: targetUrl,
          actions_applied: actions.length,
          evaluation_output: evalResult.text,
          proof_screenshot_captured: proofShot.images.length > 0,
          timestamp: nowIso(),
        },
        attachments: proofShot.images,
      };
    }

    case "teams_post_message": {
      const title = String(args.title ?? "Jarvis Alert");
      const summary = String(args.summary ?? "");
      if (dryRun) {
        return {
          data: {
            delivered: false,
            dry_run: true,
            reason: "Simulated Teams post in Dry-Run mode (no external request sent).",
            card: { title, summary },
          },
        };
      }

      const rawWebhook =
        (typeof args.webhook_url === "string" && args.webhook_url.trim()) ||
        process.env.TEAMS_WEBHOOK_URL?.trim() ||
        "";

      const isPlaceholder = !rawWebhook || rawWebhook.includes("your-webhook-url");
      if (isPlaceholder) {
        return {
          data: {
            delivered: false,
            dry_run: true,
            reason: "TEAMS_WEBHOOK_URL is not configured; approved payload logged cleanly.",
            card: { title, summary },
          },
        };
      }

      const resp = await fetch(rawWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          "@type": "MessageCard",
          "@context": "http://schema.org/extensions",
          summary: title,
          themeColor: "0076D7",
          title,
          text: summary,
        }),
      });
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`Teams webhook returned HTTP ${resp.status}: ${text.slice(0, 200)}`);
      }
      return { data: { delivered: true, status: resp.status, title } };
    }

    case "docker_run_python": {
      return {
        data: {
          executed: false,
          dry_run: dryRun,
          reason: "Docker sandbox is not available inside the cloud preview container. Run locally with Docker Desktop enabled.",
        },
      };
    }

    case "memory_write": {
      const key = String(args.key ?? "").trim();
      const value = String(args.value ?? "").trim();
      if (!key) throw new Error("missing `key` parameter");
      if (dryRun) {
        return { data: { saved: false, dry_run: true, scope: agent.meta.id, key, value } };
      }
      const saved = await upsertSemanticMemory(agent.meta.id, key, value);
      return {
        data: {
          saved: true,
          id: saved.id,
          scope: saved.scope,
          key: saved.key,
          embedded: Boolean(saved.embedding),
          embedding_model: saved.embedding_model,
        },
      };
    }

    case "memory_search": {
      const query = String(args.query ?? "").trim();
      if (!query) throw new Error("missing `query` parameter");
      const scope = typeof args.scope === "string" && args.scope.trim() ? args.scope.trim() : undefined;
      const limit = typeof args.limit === "number" ? args.limit : 5;
      const matches = await searchSemanticMemory(query, scope, limit);
      return { data: { query, scope: scope ?? "all", count: matches.length, matches } };
    }

    case "get_workspace_digest": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 25) : 10;
      const pendingApprovals = Array.from(approvals.values()).filter((a) => a.status === "pending");
      const activeRules = Array.from(standingRules.values()).filter(
        (r) => Date.parse(r.expires_at) > Date.now()
      );
      return {
        data: {
          generated_at: nowIso(),
          loaded_agents: Array.from(agents.values()).map((a) => ({
            id: a.meta.id,
            name: a.meta.name,
            triggers: a.meta.triggers,
          })),
          pending_approvals: pendingApprovals.map((a) => ({
            id: a.id,
            agent_id: a.agent_id,
            tool_name: a.tool_name,
            reason: a.reason,
            created_at: a.created_at,
          })),
          active_standing_rules: activeRules.length,
          recent_runs: runs.slice(0, limit).map((r) => ({
            id: r.id,
            agent_id: r.agent_id,
            status: r.status,
            trigger_source: r.trigger_source,
            dry_run: r.dry_run,
            steps_taken: r.steps_taken,
            error: r.error,
            started_at: r.started_at,
          })),
          recent_memory_count: memoryEntries.length,
        },
      };
    }

    case "list_agents": {
      const specialists = Array.from(agents.values())
        .filter((a) => a.meta.enabled && a.meta.id !== agent.meta.id)
        .map((a) => {
          const latestRun = runs.find((r) => r.agent_id === a.meta.id);
          const pendingCount = Array.from(approvals.values()).filter(
            (ap) => ap.agent_id === a.meta.id && ap.status === "pending"
          ).length;
          return {
            id: a.meta.id,
            name: a.meta.name,
            description: a.meta.description,
            tools: a.meta.tools,
            latest_run_status: latestRun?.status ?? "idle",
            pending_approvals: pendingCount,
          };
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      return { data: { count: specialists.length, specialists } };
    }

    case "delegate_to_agent": {
      const targetId = String(args.agent_id ?? "").trim();
      const task = String(args.task ?? "").trim();
      const forwardAttachments = args.forward_attachments !== false;

      if (!targetId || !task) {
        throw new Error("Both `agent_id` and `task` are required for delegate_to_agent.");
      }
      if (targetId === agent.meta.id) {
        throw new Error("An agent cannot delegate to itself.");
      }
      if (correlation.hop_count >= MAX_EVENT_HOPS) {
        throw new Error(`Delegation blocked: max hop limit (${MAX_EVENT_HOPS}) reached.`);
      }

      const target = agents.get(targetId);
      if (!target) {
        const available = Array.from(agents.keys())
          .filter((id) => id !== agent.meta.id)
          .join(", ");
        throw new Error(`Agent \`${targetId}\` not found. Available specialists: ${available}`);
      }
      if (!target.meta.enabled) {
        throw new Error(`Agent \`${targetId}\` is currently disabled.`);
      }

      // Forward screenshots from the caller thread's latest user message if present
      let forwardedImages: ImageAttachment[] | undefined;
      if (forwardAttachments) {
        const callerMsgs = messagesByThread.get(threadId) ?? [];
        const latestUserWithImg = [...callerMsgs]
          .reverse()
          .find((m) => m.role === "user" && m.attachments && m.attachments.length > 0);
        if (latestUserWithImg?.attachments?.length) {
          forwardedImages = latestUserWithImg.attachments;
        }
      }

      const targetThread = getOrCreateDefaultThread(target);
      const beforeCount = (messagesByThread.get(targetThread.id) ?? []).length;

      // Create formal A2A Task Envelope (submitted -> working -> completed|input-required|canceled|failed)
      const a2aTask: A2ATaskRecord = {
        id: crypto.randomUUID(),
        protocol: "a2a/1.0",
        correlation_id: correlation.correlation_id,
        parent_run_id: runId,
        parent_thread_id: threadId,
        child_run_id: null,
        from_agent: agent.meta.id,
        to_agent: target.meta.id,
        to_agent_name: target.meta.name,
        target_thread_id: targetThread.id,
        task,
        state: "submitted",
        status_message: `Dispatching to ${target.meta.name}...`,
        steps: [],
        pending_approval_id: null,
        created_at: nowIso(),
        updated_at: nowIso(),
        finished_at: null,
      };
      emitA2ATaskUpdate(a2aTask, correlation);

      const delegationEvt = publishEvent(
        `agent.${agent.meta.id}.delegated`,
        "agent_delegated",
        agent.meta.id,
        threadId,
        runId,
        correlation,
        {
          a2a_task_id: a2aTask.id,
          protocol: a2aTask.protocol,
          from_agent: agent.meta.id,
          to_agent: target.meta.id,
          target_thread_id: targetThread.id,
          task,
          forwarded_attachments: forwardedImages?.length ?? 0,
        }
      );

      const childCorrelation = nextCorrelation(correlation, delegationEvt.id);
      const delegatedMsg = appendMessage(
        targetThread.id,
        "user",
        `[A2A Task ${a2aTask.id.slice(0, 8)} from ${agent.meta.name}] ${task}`,
        null,
        undefined,
        forwardedImages
      );
      publishEvent(
        `thread.${targetThread.id}.message`,
        "message_posted",
        target.meta.id,
        targetThread.id,
        null,
        childCorrelation,
        { message: delegatedMsg }
      );

      const childRun = await executeRun(
        target,
        targetThread.id,
        `a2a:${agent.meta.id}`,
        childCorrelation,
        {
          parentRunId: runId,
          parentThreadId: threadId,
          dryRun,
          prompt: task,
          parentSignal: signal,
          timeoutMs: SUBAGENT_TIMEOUT_MS,
          a2aTask,
        }
      );

      const targetMsgs = messagesByThread.get(targetThread.id) ?? [];
      const newMsgs = targetMsgs.slice(beforeCount + 1);
      const assistantReplies = newMsgs
        .filter((m) => m.role === "assistant")
        .map((m) => m.content);
      const toolsUsed = newMsgs
        .filter((m) => m.role === "tool" && m.tool_name)
        .map((m) => m.tool_name as string);
      const capturedAttachments = newMsgs
        .filter((m) => m.role === "tool" && m.attachments && m.attachments.length > 0)
        .flatMap((m) => m.attachments ?? []);
      const childPendingApprovals = Array.from(approvals.values())
        .filter((ap) => ap.run_id === childRun.id && ap.status === "pending")
        .map((ap) => ({
          id: ap.id,
          tool_name: ap.tool_name,
          reason: ap.reason,
          tool_args: ap.tool_args,
        }));
      const childPendingClarifications = Array.from(clarifications.values())
        .filter((cl) => cl.run_id === childRun.id && cl.status === "pending")
        .map((cl) => ({
          id: cl.id,
          question: cl.question,
          context: cl.context,
          options: cl.options,
        }));

      return {
        data: {
          a2a_task_id: a2aTask.id,
          protocol: a2aTask.protocol,
          a2a_state: a2aTask.state,
          delegated_to: target.meta.id,
          agent_name: target.meta.name,
          target_thread_id: targetThread.id,
          run_id: childRun.id,
          status: childRun.status,
          steps_taken: childRun.steps_taken,
          duration_ms: childRun.duration_ms,
          tools_used: toolsUsed,
          pending_approvals: childPendingApprovals,
          pending_clarifications: childPendingClarifications,
          waiting_for_user_input: childPendingClarifications.length > 0,
          response:
            assistantReplies.join("\n\n").trim() ||
            childRun.error ||
            "(Specialist agent completed without text output.)",
        },
        attachments: capturedAttachments.length > 0 ? capturedAttachments : undefined,
      };
    }

    case "publish_bus_event": {
      const topic = String(args.topic ?? "custom.event").trim();
      const payload = args.payload ?? {};
      const evt = publishEvent(
        topic,
        "custom_topic",
        agent.meta.id,
        threadId,
        runId,
        correlation,
        payload
      );
      const chainedAgents = dispatchSubscribedAgents(evt, runId, dryRun);
      return {
        data: {
          published: true,
          event_id: evt.id,
          topic,
          hop_count: correlation.hop_count,
          chained_agents: chainedAgents,
        },
      };
    }

    default:
      throw new Error(`Unknown tool \`${toolName}\``);
  }
}

// ---------------------------------------------------------------------------
// Agent Execution Loop powered by @google/genai
// ---------------------------------------------------------------------------

function buildSystemInstruction(agent: AgentDefinition, dryRun: boolean): string {
  const scopedMemories = memoryEntries.filter((m) => m.scope === agent.meta.id).slice(0, 10);
  const memBlock =
    scopedMemories.length > 0
      ? scopedMemories.map((m) => `- ${m.key}: ${m.value}`).join("\n")
      : "(empty)";

  const rosterBlock =
    agent.meta.tools.includes("delegate_to_agent") || agent.meta.tools.includes("*")
      ? [
          "",
          "## Available Specialist Agents",
          ...Array.from(agents.values())
            .filter((a) => a.meta.enabled && a.meta.id !== agent.meta.id)
            .sort((a, b) => a.meta.id.localeCompare(b.meta.id))
            .map(
              (a) =>
                `- \`${a.meta.id}\` (${a.meta.name}): ${a.meta.description} [tools: ${a.meta.tools.join(", ")}]`
            ),
        ].join("\n")
      : "";

  return [
    `You are Jarvis agent "${agent.meta.name}" (id: ${agent.meta.id}).`,
    `Current UTC time: ${nowIso()}.`,
    dryRun
      ? "MODE: DRY-RUN EVALUATION. Mutating tools are simulated without side effects so the user can safely test this runbook."
      : "MODE: LIVE EXECUTION.",
    `Configured defaults: GITHUB_REVIEW_REPO=${process.env.GITHUB_REVIEW_REPO || "NReddy123/Jarvis"}, TIMESHEET_URL=${process.env.TIMESHEET_URL || "https://timesheet.example.com"}, PLAYWRIGHT_MCP_CONNECTED=${PLAYWRIGHT_MCP_ENABLED}.`,
    rosterBlock,
    "",
    "## Recent Agent Memory",
    memBlock,
    "",
    "## AGENT.md Runbook",
    agent.runbook,
    "",
    "## Execution Guidelines & Vision Policy",
    "- Follow your runbook step-by-step using the provided function tools.",
    "- You have native **Multimodal Vision**: whenever the user attaches or pastes a screenshot, or `playwright_screenshot` captures one, inspect all visible UI elements, form fields, filled/blank values, warnings, error messages, diffs, or logs.",
    "- If a screenshot shows missing, ambiguous, or required fields (such as unlogged hours, blank project codes, unclear selections, or warning banners), or if a task is genuinely ambiguous (e.g. which repo, project code, or PR filter to use), call the `ask_user_question` tool with 2-4 concise tap options so an interactive question card appears right in chat. Do NOT ask unnecessary questions when defaults or context already make the user's intent clear.",
    "- If a delegated specialist returns `waiting_for_user_input: true` with `pending_clarifications`, briefly let the user know the interactive question card is ready below so they can reply in one tap without repeating the entire form.",
    "- **Strict Truthfulness**: NEVER claim a form was submitted, an external message was delivered, or a browser mutation succeeded unless the tool output explicitly returns `submitted: true`, `delivered: true`, or `executed: true`. If a tool returns `browser_mcp_connected: false` or `submitted: false`, honestly report that it was NOT executed and explain what is required.",
    "- Keep responses concise, structured, and actionable for the control-plane chat UI.",
    "- When calling a gated tool (e.g. teams_post_message or playwright_submit_form), call the tool directly so the Jarvis Policy Evaluator can pause it in the Approval Queue (or simulate it in Dry-Run mode).",
  ].join("\n");
}

function attachmentsToGeminiParts(attachments?: ImageAttachment[]): NonNullable<Content["parts"]> {
  if (!attachments || attachments.length === 0) return [];
  const parts: NonNullable<Content["parts"]> = [];
  for (const att of attachments) {
    const parsed = parseImageDataUrl(att.data_url);
    if (!parsed) continue;
    parts.push({
      inlineData: {
        mimeType: parsed.mimeType,
        data: parsed.base64,
      },
    });
  }
  return parts;
}

function buildConversationContents(threadId: string): Content[] {
  const history = messagesByThread.get(threadId) ?? [];
  const contents: Content[] = [];
  for (const m of history.slice(-30)) {
    const imageParts = attachmentsToGeminiParts(m.attachments);
    if (m.role === "user") {
      contents.push({
        role: "user",
        parts: [{ text: m.content }, ...imageParts],
      });
    } else if (m.role === "assistant") {
      contents.push({ role: "model", parts: [{ text: m.content }] });
    } else if (m.role === "tool") {
      contents.push({
        role: "user",
        parts: [
          { text: `[Tool result from ${m.tool_name ?? "tool"}]\n${m.content}` },
          ...imageParts,
        ],
      });
    }
  }
  return contents;
}

function buildCopilotMessages(threadId: string): CopilotBridgeMessage[] {
  const history = messagesByThread.get(threadId) ?? [];
  const out: CopilotBridgeMessage[] = [];
  for (const m of history.slice(-30)) {
    const images =
      m.attachments && m.attachments.length > 0
        ? m.attachments.map((a) => a.data_url).filter(Boolean)
        : undefined;
    if (m.role === "user") {
      out.push({ role: "user", content: m.content, images });
    } else if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.content });
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        name: m.tool_name ?? "tool",
        content: m.content,
        images,
      });
    }
  }
  return out;
}

interface ExecuteRunOptions {
  parentRunId?: string | null;
  parentThreadId?: string | null;
  dryRun?: boolean;
  prompt?: string | null;
  parentSignal?: AbortSignal;
  timeoutMs?: number;
  a2aTask?: A2ATaskRecord;
  preAllocatedRun?: RunRecord;
}

function allocateRunRecord(
  agent: AgentDefinition,
  threadId: string,
  triggerSource: string,
  correlation: CorrelationContext,
  opts?: ExecuteRunOptions
): RunRecord {
  const run: RunRecord = {
    id: crypto.randomUUID(),
    agent_id: agent.meta.id,
    thread_id: threadId,
    correlation_id: correlation.correlation_id,
    parent_run_id: opts?.parentRunId ?? null,
    hop_count: correlation.hop_count,
    trigger_source: triggerSource,
    dry_run: Boolean(opts?.dryRun),
    prompt: opts?.prompt ?? null,
    status: "running",
    steps_taken: 0,
    duration_ms: null,
    error: null,
    started_at: nowIso(),
    finished_at: null,
  };
  runs.unshift(run);
  if (runs.length > 150) runs.length = 150;
  return run;
}

function startRunAsync(
  agent: AgentDefinition,
  threadId: string,
  triggerSource: string,
  correlation: CorrelationContext,
  opts?: ExecuteRunOptions
): RunRecord {
  const preAllocatedRun = allocateRunRecord(agent, threadId, triggerSource, correlation, opts);
  void executeRun(agent, threadId, triggerSource, correlation, {
    ...opts,
    preAllocatedRun,
  });
  return preAllocatedRun;
}

async function executeRun(
  agent: AgentDefinition,
  threadId: string,
  triggerSource: string,
  correlation: CorrelationContext,
  opts?: ExecuteRunOptions
): Promise<RunRecord> {
  const dryRun = Boolean(opts?.dryRun);
  const run =
    opts?.preAllocatedRun ??
    allocateRunRecord(agent, threadId, triggerSource, correlation, opts);
  const startedMs = Date.parse(run.started_at) || Date.now();

  // Hierarchical AbortController tree for cascading user cancellation + per-subagent timeout
  const controller = new AbortController();
  const entry: ActiveRunEntry = {
    controller,
    run,
    parentRunId: opts?.parentRunId ?? null,
    childRunIds: new Set<string>(),
    a2aTask: opts?.a2aTask,
  };
  activeRuns.set(run.id, entry);

  if (opts?.parentRunId) {
    const parentEntry = activeRuns.get(opts.parentRunId);
    parentEntry?.childRunIds.add(run.id);
  }

  const onParentAbort = () => {
    if (!controller.signal.aborted) {
      const reason =
        opts?.parentSignal?.reason instanceof Error
          ? opts.parentSignal.reason
          : new RunCanceledError("Parent orchestrator run was canceled.");
      controller.abort(reason);
    }
  };
  if (opts?.parentSignal) {
    if (opts.parentSignal.aborted) {
      onParentAbort();
    } else {
      opts.parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  if (opts?.timeoutMs && opts.timeoutMs > 0) {
    timeoutTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(
          new Error(`Sub-agent \`${agent.meta.name}\` timed out after ${Math.round(opts.timeoutMs! / 1000)}s.`)
        );
      }
    }, opts.timeoutMs);
  }

  if (opts?.a2aTask) {
    opts.a2aTask.child_run_id = run.id;
    opts.a2aTask.state = "working";
    opts.a2aTask.status_message = `${agent.meta.name} is working...`;
    emitA2ATaskUpdate(opts.a2aTask, correlation);
  }

  const resolvedProvider = resolveAgentProvider(agent);

  publishEvent(
    `agent.${agent.meta.id}.run`,
    "agent_run_started",
    agent.meta.id,
    threadId,
    run.id,
    correlation,
    {
      trigger_source: triggerSource,
      provider: resolvedProvider.provider,
      model: resolvedProvider.model,
      dry_run: dryRun,
      parent_run_id: opts?.parentRunId ?? null,
      a2a_task_id: opts?.a2aTask?.id ?? null,
    }
  );

  try {
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : new RunCanceledError();
    }

    const ai = resolvedProvider.provider === "gemini" ? createGeminiClient() : null;
    const systemInstruction = buildSystemInstruction(agent, dryRun);
    const declarations = toolSpecsForAgent(agent);
    const contents: Content[] =
      resolvedProvider.provider === "gemini" ? buildConversationContents(threadId) : [];
    const copilotMessages: CopilotBridgeMessage[] =
      resolvedProvider.provider === "copilot" ? buildCopilotMessages(threadId) : [];
    const copilotTools: CopilotBridgeToolSpec[] =
      resolvedProvider.provider === "copilot"
        ? declarations.map((d) => ({
            name: d.name ?? "unnamed_tool",
            description: d.description ?? "",
            parameters: toJsonSchema(d.parameters),
          }))
        : [];
    const maxSteps = Math.max(1, agent.meta.max_steps || 8);

    const emitStreamFrame = (fullText: string, delta: string, done: boolean, clear = false) => {
      broadcastWsFrame({
        id: crypto.randomUUID(),
        topic: `thread.${threadId}.stream`,
        kind: "assistant_stream_delta",
        agent_id: agent.meta.id,
        thread_id: threadId,
        run_id: run.id,
        correlation,
        payload: { delta, full_text: fullText, done, clear },
        created_at: nowIso(),
      });
    };

    for (let step = 1; step <= maxSteps; step++) {
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new RunCanceledError();
      }
      run.steps_taken = step;

      let streamedText = "";
      let lastBroadcastMs = 0;
      const rawParts: Part[] = [];
      const functionCalls: FunctionCall[] = [];

      if (resolvedProvider.provider === "copilot") {
        const copilotRes = await copilotSidecar.complete(
          {
            model: resolvedProvider.model,
            system_instruction: systemInstruction,
            messages: copilotMessages,
            tools: copilotTools,
            stream: true,
          },
          {
            signal: controller.signal,
            onDelta: (deltaText) => {
              if (!deltaText) return;
              streamedText += deltaText;
              const now = Date.now();
              if (now - lastBroadcastMs >= 45) {
                lastBroadcastMs = now;
                emitStreamFrame(dryRun ? `[DRY RUN] ${streamedText}` : streamedText, deltaText, false);
              }
            },
          }
        );

        if (copilotRes.tool_calls.length > 0) {
          for (const tc of copilotRes.tool_calls) {
            functionCalls.push({
              id: tc.id,
              name: tc.name,
              args: tc.arguments,
            });
          }
        }
        if (copilotRes.content && !streamedText) {
          streamedText = copilotRes.content;
        }
      } else {
        const stream = await raceWithAbort(
          ai!.models.generateContentStream({
            model: resolvedProvider.model,
            contents,
            config: {
              systemInstruction,
              tools: declarations.length > 0 ? [{ functionDeclarations: declarations }] : undefined,
            },
          }),
          controller.signal
        );

        const iterator = stream[Symbol.asyncIterator]();

        while (true) {
          if (controller.signal.aborted) {
            throw controller.signal.reason instanceof Error
              ? controller.signal.reason
              : new RunCanceledError();
          }
          const nextItem = await raceWithAbort(iterator.next(), controller.signal);
          if (nextItem.done) break;
          const chunk = nextItem.value;

          const chunkParts = chunk.candidates?.[0]?.content?.parts;
          if (Array.isArray(chunkParts) && chunkParts.length > 0) {
            for (const p of chunkParts) {
              rawParts.push(p);
            }
          }
          if (Array.isArray(chunk.functionCalls) && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) {
              functionCalls.push(fc);
            }
          }
          const deltaText = typeof chunk.text === "string" ? chunk.text : "";
          if (deltaText) {
            streamedText += deltaText;
            const now = Date.now();
            if (now - lastBroadcastMs >= 45) {
              lastBroadcastMs = now;
              emitStreamFrame(dryRun ? `[DRY RUN] ${streamedText}` : streamedText, deltaText, false);
            }
          }
        }
      }

      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new RunCanceledError();
      }

      const modelContent: Content | undefined =
        rawParts.length > 0 ? { role: "model", parts: rawParts } : undefined;

      if (functionCalls.length > 0 && (resolvedProvider.provider === "copilot" || modelContent)) {
        if (streamedText) {
          emitStreamFrame("", "", true, true);
        }
        if (resolvedProvider.provider === "gemini" && modelContent) {
          contents.push(modelContent);
        } else if (resolvedProvider.provider === "copilot") {
          copilotMessages.push({
            role: "assistant",
            content: `Invoking tools: ${functionCalls
              .map((fc) => `${fc.name ?? "tool"}(${JSON.stringify(fc.args ?? {})})`)
              .join(", ")}`,
          });
        }

        // Handle interactive user clarification tool (`ask_user_question` -> A2A input-required)
        const questionCall = functionCalls.find((fc) => fc.name === "ask_user_question");
        if (questionCall) {
          const qArgs = (questionCall.args ?? {}) as {
            question?: string;
            context?: string;
            options?: unknown;
            remember_key?: string;
          };
          const questionText =
            String(qArgs.question ?? "").trim() || "Could you clarify how you would like me to proceed?";
          const contextText = qArgs.context ? String(qArgs.context).trim() : null;
          const optionsList = Array.isArray(qArgs.options)
            ? qArgs.options
                .map((o) => String(o ?? "").trim())
                .filter(Boolean)
                .slice(0, 5)
            : [];
          const rememberKey = qArgs.remember_key ? String(qArgs.remember_key).trim() : null;

          const clarification: ClarificationRecord = {
            id: crypto.randomUUID(),
            run_id: run.id,
            thread_id: threadId,
            parent_thread_id: opts?.parentThreadId ?? null,
            parent_run_id: opts?.parentRunId ?? null,
            correlation_id: correlation.correlation_id,
            agent_id: agent.meta.id,
            agent_name: agent.meta.name,
            question: questionText,
            context: contextText,
            options: optionsList,
            remember_key: rememberKey,
            status: "pending",
            answer: null,
            remembered: false,
            created_at: nowIso(),
            answered_at: null,
          };
          clarifications.set(clarification.id, clarification);
          schedulePersistState();

          run.status = "waiting_input";
          run.duration_ms = Date.now() - startedMs;

          if (opts?.a2aTask) {
            opts.a2aTask.state = "input-required";
            opts.a2aTask.status_message = questionText;
            opts.a2aTask.steps.push({
              id: crypto.randomUUID(),
              label: `Waiting for input: ${questionText.slice(0, 56)}`,
              status: "waiting",
              tool_name: "ask_user_question",
              started_at: nowIso(),
              finished_at: null,
            });
            emitA2ATaskUpdate(opts.a2aTask, correlation);
          }

          const qNotice = appendMessage(
            threadId,
            "assistant",
            `${contextText ? `${contextText}\n\n` : ""}**Question:** ${questionText}`
          );

          publishEvent(
            `clarification.${clarification.id}`,
            "clarification_requested",
            agent.meta.id,
            opts?.parentThreadId ?? threadId,
            run.id,
            correlation,
            { clarification }
          );
          publishEvent(
            `thread.${threadId}.message`,
            "message_posted",
            agent.meta.id,
            threadId,
            run.id,
            correlation,
            { message: qNotice }
          );
          return run;
        }

        // Next check if any tool call requires human approval in live mode
        const gatedCall = !dryRun
          ? functionCalls.find((fc) => {
              const pol = evaluatePolicy(agent, fc.name ?? "unknown_tool");
              return pol.kind === "require_approval";
            })
          : undefined;

        if (gatedCall) {
          const toolName = gatedCall.name ?? "unknown_tool";
          const toolArgs = (gatedCall.args ?? {}) as Record<string, unknown>;
          const policy = evaluatePolicy(agent, toolName);
          const reason =
            policy.kind === "require_approval"
              ? policy.reason
              : `Tool \`${toolName}\` requires human approval.`;

          const approval: ApprovalRecord = {
            id: crypto.randomUUID(),
            run_id: run.id,
            thread_id: threadId,
            parent_thread_id: opts?.parentThreadId ?? null,
            correlation_id: correlation.correlation_id,
            agent_id: agent.meta.id,
            tool_name: toolName,
            tool_args: toolArgs,
            original_args: toolArgs,
            reason,
            status: "pending",
            decision_note: null,
            created_at: nowIso(),
            decided_at: null,
          };
          approvals.set(approval.id, approval);
          schedulePersistState();

          run.status = "waiting_approval";
          run.duration_ms = Date.now() - startedMs;

          if (opts?.a2aTask) {
            opts.a2aTask.state = "input-required";
            opts.a2aTask.status_message = `Waiting for your approval on ${toolName}`;
            opts.a2aTask.pending_approval_id = approval.id;
            opts.a2aTask.steps.push({
              id: crypto.randomUUID(),
              label: `Approval required: ${toolName}`,
              status: "waiting",
              tool_name: toolName,
              started_at: nowIso(),
              finished_at: null,
            });
            emitA2ATaskUpdate(opts.a2aTask, correlation);
          }

          const notice = appendMessage(
            threadId,
            "assistant",
            `Approval required before running \`${toolName}\`.\nReason: ${reason}\nReview, edit JSON arguments if needed, and Approve/Reject in the Approval Queue.`
          );

          publishEvent(
            `approval.${approval.id}`,
            "approval_requested",
            agent.meta.id,
            opts?.parentThreadId ?? threadId,
            run.id,
            correlation,
            { approval }
          );
          publishEvent(
            `thread.${threadId}.message`,
            "message_posted",
            agent.meta.id,
            threadId,
            run.id,
            correlation,
            { message: notice }
          );
          return run;
        }

        // Execute all auto-approved / delegation tool calls in PARALLEL (Promise.all)
        const parallelResults = await Promise.all(
          functionCalls.map(async (fc) => {
            const toolName = fc.name ?? "unknown_tool";
            const toolArgs = (fc.args ?? {}) as Record<string, unknown>;
            const policy = evaluatePolicy(agent, toolName);

            let taskStep: A2ATaskStep | null = null;
            if (opts?.a2aTask) {
              taskStep = {
                id: crypto.randomUUID(),
                label: `Calling ${toolName}`,
                status: "running",
                tool_name: toolName,
                started_at: nowIso(),
                finished_at: null,
              };
              opts.a2aTask.steps.push(taskStep);
              opts.a2aTask.status_message = `Running ${toolName}...`;
              emitA2ATaskUpdate(opts.a2aTask, correlation);
            }

            publishEvent(
              `tool.${toolName}`,
              "tool_call_started",
              agent.meta.id,
              threadId,
              run.id,
              correlation,
              {
                tool_name: toolName,
                args: toolArgs,
                dry_run: dryRun,
                standing_rule_id: policy.kind === "allow" ? policy.matched_rule_id : undefined,
              }
            );

            let toolResultPayload: Record<string, unknown>;
            let toolAttachments: ImageAttachment[] | undefined;
            try {
              const outcome = await raceWithAbort(
                executeTool(
                  agent,
                  threadId,
                  run.id,
                  correlation,
                  toolName,
                  toolArgs,
                  dryRun,
                  controller.signal
                ),
                controller.signal
              );
              toolAttachments = outcome.attachments;
              toolResultPayload = {
                ok: true,
                dry_run: dryRun,
                standing_rule_applied: policy.kind === "allow" ? Boolean(policy.matched_rule_id) : false,
                result: outcome.data,
              };
              if (taskStep && opts?.a2aTask) {
                taskStep.status = "ok";
                taskStep.finished_at = nowIso();
                emitA2ATaskUpdate(opts.a2aTask, correlation);
              }
            } catch (toolErr) {
              if (isAbortError(toolErr) || controller.signal.aborted) {
                if (taskStep && opts?.a2aTask) {
                  taskStep.status = "err";
                  taskStep.finished_at = nowIso();
                  emitA2ATaskUpdate(opts.a2aTask, correlation);
                }
                throw toolErr;
              }
              const errMsg = toolErr instanceof Error ? toolErr.message : String(toolErr);
              toolResultPayload = { ok: false, error: errMsg };
              if (taskStep && opts?.a2aTask) {
                taskStep.status = "err";
                taskStep.finished_at = nowIso();
                emitA2ATaskUpdate(opts.a2aTask, correlation);
              }
            }

            const toolMsg = appendMessage(
              threadId,
              "tool",
              JSON.stringify(toolResultPayload, null, 2),
              dryRun ? `${toolName} [dry-run]` : toolName,
              toolArgs,
              toolAttachments
            );

            publishEvent(
              `tool.${toolName}`,
              "tool_call_completed",
              agent.meta.id,
              threadId,
              run.id,
              correlation,
              {
                tool_name: toolName,
                ok: toolResultPayload.ok,
                dry_run: dryRun,
                attachment_count: toolAttachments?.length ?? 0,
              }
            );
            publishEvent(
              `thread.${threadId}.message`,
              "message_posted",
              agent.meta.id,
              threadId,
              run.id,
              correlation,
              { message: toolMsg }
            );

            const parts: NonNullable<Content["parts"]> = [
              {
                functionResponse: {
                  id: fc.id,
                  name: toolName,
                  response: toolResultPayload,
                },
              },
              ...attachmentsToGeminiParts(toolAttachments),
            ];
            const copilotToolMsg: CopilotBridgeMessage = {
              role: "tool",
              name: toolName,
              tool_call_id: fc.id ?? null,
              content: JSON.stringify(toolResultPayload, null, 2),
              images:
                toolAttachments && toolAttachments.length > 0
                  ? toolAttachments.map((a) => a.data_url).filter(Boolean)
                  : undefined,
            };
            return { parts, copilotToolMsg };
          })
        );

        if (resolvedProvider.provider === "gemini") {
          const responseParts = parallelResults.flatMap((r) => r.parts);
          contents.push({ role: "user", parts: responseParts });
        } else {
          for (const r of parallelResults) {
            copilotMessages.push(r.copilotToolMsg);
          }
        }
        continue;
      }

      const finalText = streamedText.trim() || "(Agent completed with no text output.)";
      const prefix = dryRun ? "[DRY RUN] " : "";
      emitStreamFrame(`${prefix}${finalText}`, "", true, true);
      const assistantMsg = appendMessage(threadId, "assistant", `${prefix}${finalText}`);
      run.status = "completed";
      run.duration_ms = Date.now() - startedMs;
      run.finished_at = nowIso();

      if (opts?.a2aTask) {
        opts.a2aTask.state = "completed";
        opts.a2aTask.status_message = `Completed in ${(run.duration_ms / 1000).toFixed(1)}s`;
        opts.a2aTask.finished_at = run.finished_at;
        emitA2ATaskUpdate(opts.a2aTask, correlation);
      }

      publishEvent(
        `thread.${threadId}.message`,
        "message_posted",
        agent.meta.id,
        threadId,
        run.id,
        correlation,
        { message: assistantMsg }
      );
      publishEvent(
        `agent.${agent.meta.id}.run`,
        "agent_run_completed",
        agent.meta.id,
        threadId,
        run.id,
        correlation,
        { steps_taken: run.steps_taken, duration_ms: run.duration_ms, dry_run: dryRun }
      );
      return run;
    }

    emitStreamFrame("", "", true, true);
    const budgetMsg = appendMessage(
      threadId,
      "assistant",
      `Run stopped after reaching the configured max step budget (${maxSteps} steps).`
    );
    run.status = "completed";
    run.duration_ms = Date.now() - startedMs;
    run.finished_at = nowIso();
    if (opts?.a2aTask) {
      opts.a2aTask.state = "completed";
      opts.a2aTask.status_message = "Reached max step budget";
      opts.a2aTask.finished_at = run.finished_at;
      emitA2ATaskUpdate(opts.a2aTask, correlation);
    }
    publishEvent(
      `thread.${threadId}.message`,
      "message_posted",
      agent.meta.id,
      threadId,
      run.id,
      correlation,
      { message: budgetMsg }
    );
    return run;
  } catch (err) {
    broadcastWsFrame({
      id: crypto.randomUUID(),
      topic: `thread.${threadId}.stream`,
      kind: "assistant_stream_delta",
      agent_id: agent.meta.id,
      thread_id: threadId,
      run_id: run.id,
      correlation,
      payload: { delta: "", full_text: "", done: true, clear: true },
      created_at: nowIso(),
    });
    const canceled = isAbortError(err) || controller.signal.aborted;
    const errMsg = err instanceof Error ? err.message : String(err);

    if (canceled) {
      if (run.status !== "canceled") {
        run.status = "canceled";
        run.error = errMsg;
        run.duration_ms = Date.now() - startedMs;
        run.finished_at = nowIso();
        publishEvent(
          `agent.${agent.meta.id}.run`,
          "agent_run_canceled",
          agent.meta.id,
          threadId,
          run.id,
          correlation,
          { reason: errMsg }
        );
      }
      if (opts?.a2aTask && opts.a2aTask.state !== "canceled") {
        opts.a2aTask.state = "canceled";
        opts.a2aTask.status_message = errMsg;
        opts.a2aTask.finished_at = nowIso();
        emitA2ATaskUpdate(opts.a2aTask, correlation);
      }
      const cancelMsg = appendMessage(
        threadId,
        "assistant",
        `*Stopped:* ${errMsg}`
      );
      publishEvent(
        `thread.${threadId}.message`,
        "message_posted",
        agent.meta.id,
        threadId,
        run.id,
        correlation,
        { message: cancelMsg }
      );
      return run;
    }

    run.status = "failed";
    run.error = errMsg;
    run.duration_ms = Date.now() - startedMs;
    run.finished_at = nowIso();

    if (opts?.a2aTask) {
      opts.a2aTask.state = "failed";
      opts.a2aTask.status_message = errMsg;
      opts.a2aTask.finished_at = run.finished_at;
      emitA2ATaskUpdate(opts.a2aTask, correlation);
    }

    const errorMsg = appendMessage(threadId, "assistant", `Run failed: ${errMsg}`);
    publishEvent(
      `thread.${threadId}.message`,
      "message_posted",
      agent.meta.id,
      threadId,
      run.id,
      correlation,
      { message: errorMsg }
    );
    publishEvent(
      `agent.${agent.meta.id}.run`,
      "agent_run_failed",
      agent.meta.id,
      threadId,
      run.id,
      correlation,
      { error: errMsg }
    );
    return run;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (opts?.parentSignal) {
      opts.parentSignal.removeEventListener("abort", onParentAbort);
    }
    if (opts?.parentRunId) {
      activeRuns.get(opts.parentRunId)?.childRunIds.delete(run.id);
    }
    activeRuns.delete(run.id);
  }
}

// ---------------------------------------------------------------------------
// Express + WebSocket Server + Vite Middleware
// ---------------------------------------------------------------------------

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "15mb" }));

  // Health
  app.get("/api/health", (_req, res) => {
    const pendingApprovals = Array.from(approvals.values()).filter(
      (a) => a.status === "pending"
    ).length;
    res.json({
      status: "ok",
      version: "0.2.0",
      default_provider: PROVIDER_LABEL,
      provider_kind: DEFAULT_PROVIDER,
      loaded_agents: agents.size,
      pending_approvals: pendingApprovals,
      uptime_secs: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  });

  // Provider & Copilot SDK Sidecar diagnostics
  app.get("/api/providers/health", async (_req, res) => {
    const result: Record<string, unknown> = {
      default_provider: DEFAULT_PROVIDER,
      provider_label: PROVIDER_LABEL,
      gemini_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      copilot_model: COPILOT_MODEL,
      copilot_mock: process.env.JARVIS_COPILOT_MOCK === "1",
    };
    try {
      result.copilot_sidecar = await copilotSidecar.health();
    } catch (err) {
      result.copilot_sidecar = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    res.json(result);
  });

  // List loaded agents
  app.get("/api/agents", (_req, res) => {
    const summaries: AgentSummary[] = Array.from(agents.values())
      .map((a) => ({
        id: a.meta.id,
        name: a.meta.name,
        version: a.meta.version,
        description: a.meta.description,
        enabled: a.meta.enabled,
        provider: a.meta.provider ?? PROVIDER_LABEL,
        triggers: a.meta.triggers,
        tools: a.meta.tools,
        mcp_servers: a.meta.mcp_servers,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    res.json(summaries);
  });

  // Get raw AGENT.md for Agent Studio
  app.get("/api/agents/:id/raw", (req, res) => {
    const agent = agents.get(req.params.id);
    if (!agent) {
      res.status(404).json({ error: `agent \`${req.params.id}\` not found` });
      return;
    }
    res.json({ id: agent.meta.id, raw: agent.raw, meta: agent.meta, runbook: agent.runbook });
  });

  // Generate an AGENT.md from natural language via active provider (Copilot SDK or Gemini)
  app.post("/api/agents/generate", async (req, res) => {
    const description = String((req.body as { description?: string })?.description ?? "").trim();
    if (!description) {
      res.status(400).json({ error: "Workflow description is required." });
      return;
    }

    try {
      const allowedTools = ALL_TOOL_DECLARATIONS.map((t) => t.name).join(", ");
      const prompt = [
        "Generate a valid Jarvis AGENT.md file for the user's requested automation.",
        `Available tools: ${allowedTools}`,
        "Rules:",
        "- Start directly with --- YAML frontmatter and end frontmatter with --- (NO markdown code fences around the output).",
        "- id must be lowercase kebab-case (e.g. release-monitor).",
        "- Include fields: id, name, version (\"1.0.0\"), description, enabled (true), max_steps (6), triggers (at least one trigger plus manual), mcp_servers, tools, permissions (network, filesystem, execution, auto_approve_tools, require_approval_tools).",
        "- Always place state-changing tools like teams_post_message or playwright_submit_form under require_approval_tools.",
        "- Follow the frontmatter with a clear Markdown runbook with numbered steps.",
        "",
        `User request: ${description}`,
      ].join("\n");

      let raw = "";
      if (DEFAULT_PROVIDER === "copilot") {
        const copilotRes = await copilotSidecar.complete({
          model: COPILOT_MODEL,
          messages: [{ role: "user", content: prompt }],
          tools: [],
          stream: false,
        });
        raw = (copilotRes.content ?? "").trim();
      } else {
        const ai = createGeminiClient();
        const response = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
        });
        raw = (response.text ?? "").trim();
      }

      // Strip accidental code fences if the model wrapped the file
      raw = raw.replace(/^```(?:markdown|yaml|md)?\r?\n/i, "").replace(/\r?\n```$/, "").trim();

      const parsed = parseAgentMarkdown(raw);
      res.json({ id: parsed.meta.id, raw: parsed.raw, meta: parsed.meta });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Save / Hot-reload AGENT.md to disk
  app.put("/api/agents/:id", (req, res) => {
    const requestedId = req.params.id.trim();
    if (!AGENT_ID_PATTERN.test(requestedId)) {
      res.status(400).json({
        error: "Invalid agent id. Use lowercase letters, numbers, and hyphens only.",
      });
      return;
    }

    const raw = String((req.body as { raw?: string })?.raw ?? "");
    if (!raw.trim()) {
      res.status(400).json({ error: "AGENT.md content is required." });
      return;
    }

    try {
      const parsed = parseAgentMarkdown(raw, requestedId);
      const targetId = parsed.meta.id;
      const agentFolder = path.resolve(AGENTS_DIR, targetId);
      if (!agentFolder.startsWith(AGENTS_DIR + path.sep)) {
        res.status(400).json({ error: "Invalid agent path." });
        return;
      }

      fs.mkdirSync(agentFolder, { recursive: true });
      fs.writeFileSync(path.join(agentFolder, "AGENT.md"), `${raw.trim()}\n`, "utf-8");

      reloadAgentsFromDisk(`studio_saved:${targetId}`);
      const saved = agents.get(targetId);
      res.json({
        saved: true,
        id: targetId,
        agent: saved
          ? {
              id: saved.meta.id,
              name: saved.meta.name,
              version: saved.meta.version,
              description: saved.meta.description,
              enabled: saved.meta.enabled,
              provider: saved.meta.provider ?? PROVIDER_LABEL,
              triggers: saved.meta.triggers,
              tools: saved.meta.tools,
              mcp_servers: saved.meta.mcp_servers,
            }
          : null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  // Delete an agent
  app.delete("/api/agents/:id", (req, res) => {
    const id = req.params.id.trim();
    if (!AGENT_ID_PATTERN.test(id)) {
      res.status(400).json({ error: "Invalid agent id." });
      return;
    }
    const agentFolder = path.resolve(AGENTS_DIR, id);
    if (!agentFolder.startsWith(AGENTS_DIR + path.sep) || !fs.existsSync(agentFolder)) {
      res.status(404).json({ error: `agent \`${id}\` not found` });
      return;
    }
    fs.rmSync(agentFolder, { recursive: true, force: true });
    reloadAgentsFromDisk(`studio_deleted:${id}`);
    res.json({ deleted: true, id });
  });

  // Trigger an agent run (live or dry_run)
  app.post("/api/agents/:id/trigger", async (req, res) => {
    const agent = agents.get(req.params.id);
    if (!agent) {
      res.status(404).json({ error: `agent \`${req.params.id}\` not found` });
      return;
    }

    const body = (req.body ?? {}) as {
      prompt?: string;
      thread_id?: string;
      dry_run?: boolean;
      sync?: boolean;
      attachments?: unknown;
    };
    const thread = body.thread_id
      ? threads.get(body.thread_id)
      : getOrCreateDefaultThread(agent);

    if (!thread) {
      res.status(404).json({ error: `thread \`${body.thread_id}\` not found` });
      return;
    }

    const dryRun = Boolean(body.dry_run);
    const attachments = sanitizeIncomingAttachments(body.attachments);
    const correlation = rootCorrelation();
    const triggerPrompt =
      body.prompt?.trim() ||
      `Proactive \`${dryRun ? "dry_run" : "manual"}\` trigger fired for agent \`${agent.meta.name}\`. Follow your AGENT.md runbook and report status.`;

    const userMsg = appendMessage(
      thread.id,
      "user",
      dryRun ? `[DRY RUN] ${triggerPrompt}` : triggerPrompt,
      null,
      undefined,
      attachments
    );
    publishEvent(
      `thread.${thread.id}.message`,
      "message_posted",
      agent.meta.id,
      thread.id,
      null,
      correlation,
      { message: userMsg }
    );

    if (body.sync === true) {
      const run = await executeRun(
        agent,
        thread.id,
        dryRun ? "dry_run" : "manual",
        correlation,
        { dryRun, prompt: triggerPrompt }
      );
      res.json(run);
      return;
    }

    const run = startRunAsync(
      agent,
      thread.id,
      dryRun ? "dry_run" : "manual",
      correlation,
      { dryRun, prompt: triggerPrompt }
    );
    res.status(202).json(run);
  });

  // Cancel an active run and cascade cancellation to all active child sub-agents
  app.post("/api/runs/:id/cancel", (req, res) => {
    const runId = req.params.id;
    const reason =
      String((req.body as { reason?: string })?.reason ?? "").trim() || "Stopped by user.";
    const targetRun = runs.find((r) => r.id === runId);
    if (!targetRun) {
      res.status(404).json({ error: `run \`${runId}\` not found` });
      return;
    }
    const result = cancelRunTree(runId, reason);
    res.json({
      run_id: runId,
      status: targetRun.status,
      ...result,
    });
  });

  // Standard A2A Discovery & Agent Cards
  app.get("/.well-known/agent.json", (req, res) => {
    const orchestrator = agents.get("jarvis") ?? Array.from(agents.values())[0];
    if (!orchestrator) {
      res.status(404).json({ error: "No agents loaded" });
      return;
    }
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    res.json(buildAgentCard(orchestrator, baseUrl));
  });

  app.get("/api/a2a/agents", (req, res) => {
    const baseUrl = `${req.protocol}://${req.get("host")}`;
    const cards = Array.from(agents.values())
      .filter((a) => a.meta.enabled)
      .sort((a, b) => (a.meta.id === "jarvis" ? -1 : b.meta.id === "jarvis" ? 1 : a.meta.id.localeCompare(b.meta.id)))
      .map((a) => buildAgentCard(a, baseUrl));
    res.json(cards);
  });

  app.get("/api/a2a/tasks", (req, res) => {
    const correlationId = typeof req.query.correlation_id === "string" ? req.query.correlation_id : null;
    const list = Array.from(a2aTasks.values())
      .filter((t) => (!correlationId ? true : t.correlation_id === correlationId))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    res.json(list);
  });

  // A2A JSON-RPC 2.0 endpoint (tasks/send, tasks/get, tasks/cancel)
  app.post("/api/a2a/rpc", async (req, res) => {
    const { id = null, method, params = {} } = (req.body ?? {}) as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };

    if (method === "tasks/get") {
      const taskId = String(params.id ?? "");
      const task = a2aTasks.get(taskId);
      if (!task) {
        res.json({ jsonrpc: "2.0", id, error: { code: -32001, message: `Task ${taskId} not found` } });
        return;
      }
      res.json({ jsonrpc: "2.0", id, result: task });
      return;
    }

    if (method === "tasks/cancel") {
      const taskId = String(params.id ?? "");
      const task = a2aTasks.get(taskId);
      if (!task) {
        res.json({ jsonrpc: "2.0", id, error: { code: -32001, message: `Task ${taskId} not found` } });
        return;
      }
      const targetRunId = task.child_run_id ?? task.parent_run_id;
      const canceled = targetRunId ? cancelRunTree(targetRunId, "Canceled via A2A tasks/cancel") : null;
      res.json({ jsonrpc: "2.0", id, result: { task: a2aTasks.get(taskId), canceled } });
      return;
    }

    if (method === "tasks/send") {
      const agentId = String(params.agent_id ?? "jarvis");
      const agent = agents.get(agentId);
      if (!agent) {
        res.json({ jsonrpc: "2.0", id, error: { code: -32602, message: `Agent ${agentId} not found` } });
        return;
      }
      const messageText = String(params.message ?? params.task ?? "").trim();
      if (!messageText) {
        res.json({ jsonrpc: "2.0", id, error: { code: -32602, message: "`message` is required" } });
        return;
      }
      const thread = getOrCreateDefaultThread(agent);
      const correlation = rootCorrelation();
      const userMsg = appendMessage(thread.id, "user", messageText);
      publishEvent(`thread.${thread.id}.message`, "message_posted", agent.meta.id, thread.id, null, correlation, {
        message: userMsg,
      });
      const task: A2ATaskRecord = {
        id: crypto.randomUUID(),
        protocol: "a2a/1.0",
        correlation_id: correlation.correlation_id,
        parent_run_id: null,
        parent_thread_id: null,
        child_run_id: null,
        from_agent: "external_a2a_client",
        to_agent: agent.meta.id,
        to_agent_name: agent.meta.name,
        target_thread_id: thread.id,
        task: messageText,
        state: "submitted",
        status_message: "Submitted via A2A RPC",
        steps: [],
        created_at: nowIso(),
        updated_at: nowIso(),
        finished_at: null,
      };
      emitA2ATaskUpdate(task, correlation);
      const run = startRunAsync(agent, thread.id, "a2a:rpc", correlation, {
        prompt: messageText,
        a2aTask: task,
      });
      task.child_run_id = run.id;
      res.json({ jsonrpc: "2.0", id, result: task });
      return;
    }

    res.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unsupported A2A method: ${method}` } });
  });

  // Replay an existing run (defaults to dry_run: true)
  app.post("/api/runs/:id/replay", async (req, res) => {
    const original = runs.find((r) => r.id === req.params.id);
    if (!original) {
      res.status(404).json({ error: `run \`${req.params.id}\` not found` });
      return;
    }
    const agent = agents.get(original.agent_id);
    if (!agent) {
      res.status(404).json({ error: `agent \`${original.agent_id}\` not found` });
      return;
    }

    const dryRun = (req.body as { dry_run?: boolean })?.dry_run ?? true;
    const thread = threads.get(original.thread_id) ?? getOrCreateDefaultThread(agent);
    const correlation = rootCorrelation();
    const replayPrompt =
      original.prompt ||
      `Replay of run ${original.id.slice(0, 8)} for agent \`${agent.meta.name}\`. Follow your current AGENT.md runbook.`;

    const userMsg = appendMessage(
      thread.id,
      "user",
      `[${dryRun ? "REPLAY DRY RUN" : "REPLAY"}] ${replayPrompt}`
    );
    publishEvent(
      `thread.${thread.id}.message`,
      "message_posted",
      agent.meta.id,
      thread.id,
      null,
      correlation,
      { message: userMsg }
    );

    const replayed = await executeRun(
      agent,
      thread.id,
      dryRun ? "replay_dry_run" : "replay",
      correlation,
      { dryRun, prompt: replayPrompt }
    );
    res.json(replayed);
  });

  // List threads
  app.get("/api/threads", (_req, res) => {
    const list = Array.from(threads.values()).sort((a, b) =>
      b.updated_at.localeCompare(a.updated_at)
    );
    res.json(list);
  });

  // Create a new chat thread for an agent
  app.post("/api/threads", (req, res) => {
    const body = (req.body ?? {}) as { agent_id?: string; title?: string };
    const agentId = String(body.agent_id ?? "").trim();
    const agent = agents.get(agentId);
    if (!agent) {
      res.status(404).json({ error: `agent \`${agentId}\` not found` });
      return;
    }

    const existingCount = Array.from(threads.values()).filter(
      (t) => t.agent_id === agent.meta.id
    ).length;
    const ts = nowIso();
    const thread: ThreadRecord = {
      id: crypto.randomUUID(),
      agent_id: agent.meta.id,
      title: body.title?.trim() || `${agent.meta.name} #${existingCount + 1}`,
      status: "active",
      created_at: ts,
      updated_at: ts,
    };
    threads.set(thread.id, thread);
    messagesByThread.set(thread.id, []);
    schedulePersistState();

    publishEvent(
      `thread.${thread.id}.created`,
      "thread_created",
      agent.meta.id,
      thread.id,
      null,
      rootCorrelation(),
      { thread }
    );
    res.status(201).json(thread);
  });

  // List messages in a thread
  app.get("/api/threads/:id/messages", (req, res) => {
    const list = messagesByThread.get(req.params.id) ?? [];
    res.json(list);
  });

  // Post a user message to a thread and run the agent
  app.post("/api/threads/:id/messages", async (req, res) => {
    const thread = threads.get(req.params.id);
    if (!thread) {
      res.status(404).json({ error: `thread \`${req.params.id}\` not found` });
      return;
    }
    const agent = agents.get(thread.agent_id);
    if (!agent) {
      res.status(404).json({ error: `agent \`${thread.agent_id}\` not found` });
      return;
    }

    const body = (req.body ?? {}) as {
      content?: string;
      dry_run?: boolean;
      sync?: boolean;
      attachments?: unknown;
    };
    const attachments = sanitizeIncomingAttachments(body.attachments);
    const rawContent = String(body.content ?? "").trim();
    const content =
      rawContent || (attachments.length > 0 ? "Please inspect the attached screenshot." : "");
    if (!content && attachments.length === 0) {
      res.status(400).json({ error: "message content or image attachment is required" });
      return;
    }

    const dryRun = Boolean(body.dry_run);
    const correlation = rootCorrelation();
    const msg = appendMessage(thread.id, "user", content, null, undefined, attachments);
    publishEvent(
      `thread.${thread.id}.message`,
      "message_posted",
      agent.meta.id,
      thread.id,
      null,
      correlation,
      { message: msg }
    );

    if (body.sync === true) {
      const run = await executeRun(agent, thread.id, "user_reply", correlation, {
        dryRun,
        prompt: content,
      });
      res.json(run);
      return;
    }

    const run = startRunAsync(agent, thread.id, "user_reply", correlation, {
      dryRun,
      prompt: content,
    });
    res.status(202).json(run);
  });

  // List approvals
  app.get("/api/approvals", (req, res) => {
    const pendingOnly = req.query.pending_only === "true";
    const list = Array.from(approvals.values())
      .filter((a) => (!pendingOnly ? true : a.status === "pending"))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    res.json(list);
  });

  // Decide an approval (supports edited_args + scoped standing rules)
  app.post("/api/approvals/:id/decide", async (req, res) => {
    const record = approvals.get(req.params.id);
    if (!record || record.status !== "pending") {
      res.status(400).json({ error: `approval \`${req.params.id}\` not found or already decided` });
      return;
    }

    const { approved, note, edited_args, grant_rule } = (req.body ?? {}) as {
      approved: boolean;
      note?: string;
      edited_args?: Record<string, unknown>;
      grant_rule?: { scope: "once" | "agent_tool"; ttl_hours?: number };
    };

    if (edited_args && typeof edited_args === "object") {
      record.tool_args = edited_args;
    }

    record.status = approved ? "approved" : "rejected";
    record.decision_note = note ?? null;
    record.decided_at = nowIso();

    let createdRule: StandingRule | null = null;
    if (approved && grant_rule?.scope === "agent_tool") {
      const ttlHours = Math.min(Math.max(Number(grant_rule.ttl_hours ?? 24), 1), 168);
      const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
      createdRule = {
        id: crypto.randomUUID(),
        agent_id: record.agent_id,
        tool_name: record.tool_name,
        scope: "agent_tool",
        created_at: nowIso(),
        expires_at: expiresAt,
        note: note ?? `Auto-approved for ${ttlHours}h from Approval Queue`,
      };
      standingRules.set(createdRule.id, createdRule);
    }

    const correlation = rootCorrelation();
    publishEvent(
      `approval.${record.id}`,
      "approval_decided",
      record.agent_id,
      record.thread_id,
      record.run_id,
      correlation,
      {
        approval_id: record.id,
        approved,
        tool_name: record.tool_name,
        edited: Boolean(edited_args),
        standing_rule_id: createdRule?.id ?? null,
        note: record.decision_note,
      }
    );

    const agent = agents.get(record.agent_id);
    const parentRun = runs.find((r) => r.id === record.run_id);

    if (agent && approved) {
      let summary: string;
      let toolAttachments: ImageAttachment[] | undefined;
      try {
        const outcome = await executeTool(
          agent,
          record.thread_id,
          record.run_id,
          correlation,
          record.tool_name,
          (record.tool_args ?? {}) as Record<string, unknown>,
          false
        );
        toolAttachments = outcome.attachments;
        const editNote = edited_args ? " (with edited arguments)" : "";
        const dataObj =
          outcome.data && typeof outcome.data === "object"
            ? (outcome.data as Record<string, unknown>)
            : null;
        const wasNotSubmitted = dataObj && dataObj.submitted === false;
        summary = wasNotSubmitted
          ? `Approved tool \`${record.tool_name}\`${editNote} did NOT submit (no live browser connection):\n${JSON.stringify(outcome.data, null, 2)}`
          : `Approved tool \`${record.tool_name}\`${editNote} executed successfully:\n${JSON.stringify(outcome.data, null, 2)}`;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        summary = `Approved tool \`${record.tool_name}\` failed: ${errMsg}`;
      }

      const toolMsg = appendMessage(
        record.thread_id,
        "tool",
        summary,
        record.tool_name,
        record.tool_args,
        toolAttachments
      );
      publishEvent(
        `thread.${record.thread_id}.message`,
        "message_posted",
        record.agent_id,
        record.thread_id,
        record.run_id,
        correlation,
        { message: toolMsg }
      );

      if (parentRun) {
        parentRun.status = "completed";
        parentRun.finished_at = nowIso();
      }
      schedulePersistState();

      await executeRun(agent, record.thread_id, "approval_resumed", correlation, {
        parentRunId: record.run_id,
      });

      // If this approval was bubbled into Jarvis from a sub-agent, sync outcome back to Jarvis chat
      if (record.parent_thread_id && record.parent_thread_id !== record.thread_id) {
        const bubbleMsg = appendMessage(
          record.parent_thread_id,
          "assistant",
          `**Approved sub-agent action** (\`${agent.meta.name}\` → \`${record.tool_name}\`):\n${summary}`
        );
        publishEvent(
          `thread.${record.parent_thread_id}.message`,
          "message_posted",
          "jarvis",
          record.parent_thread_id,
          record.run_id,
          correlation,
          { message: bubbleMsg }
        );
      }
    } else {
      const reasonTxt = note || "Rejected by user";
      const rejectMsg = appendMessage(
        record.thread_id,
        "assistant",
        `Action \`${record.tool_name}\` was rejected (${reasonTxt}). I will not execute it.`
      );
      if (parentRun) {
        parentRun.status = "completed";
        parentRun.finished_at = nowIso();
      }
      schedulePersistState();
      publishEvent(
        `thread.${record.thread_id}.message`,
        "message_posted",
        record.agent_id,
        record.thread_id,
        record.run_id,
        correlation,
        { message: rejectMsg }
      );
      if (record.parent_thread_id && record.parent_thread_id !== record.thread_id) {
        const bubbleReject = appendMessage(
          record.parent_thread_id,
          "assistant",
          `**Rejected sub-agent action** (\`${record.agent_id}\` → \`${record.tool_name}\`): ${reasonTxt}`
        );
        publishEvent(
          `thread.${record.parent_thread_id}.message`,
          "message_posted",
          "jarvis",
          record.parent_thread_id,
          record.run_id,
          correlation,
          { message: bubbleReject }
        );
      }
    }

    res.json({ ...record, created_rule: createdRule });
  });

  // Interactive Clarifying Questions (A2A input-required)
  app.get("/api/clarifications", (req, res) => {
    const pendingOnly = req.query.pending_only === "true";
    const list = Array.from(clarifications.values())
      .filter((c) => (!pendingOnly ? true : c.status === "pending"))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    res.json(list);
  });

  app.post("/api/clarifications/:id/answer", async (req, res) => {
    const record = clarifications.get(req.params.id);
    if (!record || record.status !== "pending") {
      res.status(400).json({ error: `clarification \`${req.params.id}\` not found or already answered` });
      return;
    }

    const body = (req.body ?? {}) as {
      answer?: string;
      remember?: boolean;
      dismissed?: boolean;
    };
    const dismissed = Boolean(body.dismissed);
    const answerText = String(body.answer ?? "").trim();
    const remember = Boolean(body.remember) && !dismissed && Boolean(answerText);

    if (!dismissed && !answerText) {
      res.status(400).json({ error: "`answer` is required unless `dismissed: true`" });
      return;
    }

    record.status = dismissed ? "dismissed" : "answered";
    record.answer = dismissed ? null : answerText;
    record.remembered = remember;
    record.answered_at = nowIso();
    schedulePersistState();

    const correlation: CorrelationContext = {
      correlation_id: record.correlation_id || crypto.randomUUID(),
      hop_count: 1,
      causation_event_id: null,
    };

    const pausedRun = runs.find((r) => r.id === record.run_id);
    if (pausedRun && pausedRun.status === "waiting_input") {
      pausedRun.status = "completed";
      pausedRun.finished_at = nowIso();
    }

    let savedMemoryKey: string | null = null;
    if (remember) {
      const slug =
        record.remember_key ||
        record.question
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 40) ||
        `pref_${Date.now()}`;
      savedMemoryKey = slug;
      await upsertSemanticMemory(
        record.agent_id,
        slug,
        `${record.question} => ${answerText}`
      );
      if (record.agent_id !== "jarvis") {
        await upsertSemanticMemory(
          "workspace",
          slug,
          `[${record.agent_name}] ${record.question} => ${answerText}`
        );
      }
    }

    publishEvent(
      `clarification.${record.id}`,
      "clarification_answered",
      record.agent_id,
      record.parent_thread_id ?? record.thread_id,
      record.run_id,
      correlation,
      {
        clarification_id: record.id,
        status: record.status,
        answer: record.answer,
        remembered: remember,
        memory_key: savedMemoryKey,
      }
    );

    const agent = agents.get(record.agent_id);
    let resumedRun: RunRecord | null = null;

    if (!dismissed && agent) {
      const replyMsg = appendMessage(
        record.thread_id,
        "user",
        `[Answer to "${record.question}"]: ${answerText}${remember ? " (Saved to memory for future runs)" : ""}`
      );
      publishEvent(
        `thread.${record.thread_id}.message`,
        "message_posted",
        record.agent_id,
        record.thread_id,
        record.run_id,
        correlation,
        { message: replyMsg }
      );

      // If bubbled into Jarvis chat, mirror the user's answer in Jarvis too
      const isBubbled = Boolean(
        record.parent_thread_id && record.parent_thread_id !== record.thread_id
      );
      if (isBubbled && record.parent_thread_id) {
        const mirrorUser = appendMessage(
          record.parent_thread_id,
          "user",
          `Answered **${record.agent_name}**: ${answerText}${remember ? " _(saved to memory)_" : ""}`
        );
        publishEvent(
          `thread.${record.parent_thread_id}.message`,
          "message_posted",
          "jarvis",
          record.parent_thread_id,
          record.run_id,
          correlation,
          { message: mirrorUser }
        );
      }

      const beforeCount = (messagesByThread.get(record.thread_id) ?? []).length;
      const preAllocatedRun = allocateRunRecord(agent, record.thread_id, "clarification_resumed", correlation, {
        parentRunId: record.run_id,
        parentThreadId: record.parent_thread_id ?? null,
        prompt: answerText,
      });
      resumedRun = preAllocatedRun;

      void executeRun(agent, record.thread_id, "clarification_resumed", correlation, {
        parentRunId: record.run_id,
        parentThreadId: record.parent_thread_id ?? null,
        prompt: answerText,
        preAllocatedRun,
      }).then((finished) => {
        if (isBubbled && record.parent_thread_id && finished.status === "completed") {
          const threadMsgs = messagesByThread.get(record.thread_id) ?? [];
          const latestAssistant = threadMsgs
            .slice(beforeCount)
            .filter((m) => m.role === "assistant")
            .map((m) => m.content)
            .join("\n\n")
            .trim();
          if (latestAssistant) {
            const syncMsg = appendMessage(
              record.parent_thread_id,
              "assistant",
              `**${record.agent_name}** resumed with your answer:\n\n${latestAssistant}`
            );
            publishEvent(
              `thread.${record.parent_thread_id}.message`,
              "message_posted",
              "jarvis",
              record.parent_thread_id,
              finished.id,
              correlation,
              { message: syncMsg }
            );
          }
        }
      });
    }

    res.status(202).json({
      clarification: record,
      memory_key: savedMemoryKey,
      resumed_run: resumedRun,
    });
  });

  // Standing approval rules
  app.get("/api/rules", (_req, res) => {
    const now = Date.now();
    const list = Array.from(standingRules.values())
      .filter((r) => Date.parse(r.expires_at) > now)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    res.json(list);
  });

  app.delete("/api/rules/:id", (req, res) => {
    const deleted = standingRules.delete(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: "Rule not found" });
      return;
    }
    schedulePersistState();
    res.json({ deleted: true, id: req.params.id });
  });

  // Semantic cross-agent memory endpoints
  app.get("/api/memory", (_req, res) => {
    const list = memoryEntries.map((m) => ({
      id: m.id,
      scope: m.scope,
      key: m.key,
      value: m.value,
      embedding_model: m.embedding_model,
      embedding_dims: m.embedding?.length ?? 0,
      created_at: m.created_at,
      updated_at: m.updated_at,
    }));
    res.json(list);
  });

  app.post("/api/memory", async (req, res) => {
    const body = (req.body ?? {}) as { scope?: string; key?: string; value?: string };
    const scope = String(body.scope || "workspace").trim();
    const key = String(body.key || "").trim();
    const value = String(body.value || "").trim();
    if (!key || !value) {
      res.status(400).json({ error: "Both `key` and `value` are required." });
      return;
    }
    const saved = await upsertSemanticMemory(scope, key, value);
    res.json({
      id: saved.id,
      scope: saved.scope,
      key: saved.key,
      value: saved.value,
      embedding_model: saved.embedding_model,
      embedding_dims: saved.embedding?.length ?? 0,
      created_at: saved.created_at,
      updated_at: saved.updated_at,
    });
  });

  app.post("/api/memory/search", async (req, res) => {
    const body = (req.body ?? {}) as { query?: string; scope?: string; limit?: number };
    const query = String(body.query || "").trim();
    if (!query) {
      res.status(400).json({ error: "`query` is required." });
      return;
    }
    const results = await searchSemanticMemory(query, body.scope, body.limit ?? 8);
    res.json({ query, model: EMBEDDING_MODEL, results });
  });

  app.delete("/api/memory/:id", (req, res) => {
    const idx = memoryEntries.findIndex((m) => m.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: "Memory entry not found" });
      return;
    }
    memoryEntries.splice(idx, 1);
    schedulePersistState();
    res.json({ deleted: true, id: req.params.id });
  });

  // Correlation Traces (Workflow DAG)
  app.get("/api/traces", (_req, res) => {
    const grouped = new Map<
      string,
      { correlation_id: string; started_at: string; runs: RunRecord[]; events: BusEvent[] }
    >();

    for (const r of runs) {
      const existing = grouped.get(r.correlation_id);
      if (existing) {
        existing.runs.push(r);
        if (r.started_at < existing.started_at) existing.started_at = r.started_at;
      } else {
        grouped.set(r.correlation_id, {
          correlation_id: r.correlation_id,
          started_at: r.started_at,
          runs: [r],
          events: [],
        });
      }
    }

    for (const evt of events) {
      const target = grouped.get(evt.correlation.correlation_id);
      if (target) {
        target.events.push(evt);
      }
    }

    const traces = Array.from(grouped.values())
      .map((t) => {
        t.runs.sort((a, b) => a.hop_count - b.hop_count || a.started_at.localeCompare(b.started_at));
        t.events.sort((a, b) => a.created_at.localeCompare(b.created_at));
        const maxHop = t.runs.reduce((m, r) => Math.max(m, r.hop_count), 0);
        return {
          correlation_id: t.correlation_id,
          started_at: t.started_at,
          max_hop: maxHop,
          run_count: t.runs.length,
          runs: t.runs,
          events: t.events.slice(-40),
        };
      })
      .sort((a, b) => b.started_at.localeCompare(a.started_at))
      .slice(0, 30);

    res.json(traces);
  });

  // MCP Marketplace & Live Health Checks
  app.get("/api/mcp", (_req, res) => {
    res.json(mcpIntegrations);
  });

  app.patch("/api/mcp/:id", (req, res) => {
    const item = mcpIntegrations.find((m) => m.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Integration not found" });
      return;
    }
    const { enabled } = (req.body ?? {}) as { enabled?: boolean };
    if (typeof enabled === "boolean") {
      item.enabled = enabled;
      item.status = enabled ? (item.status === "disabled" ? "ready" : item.status) : "disabled";
    }
    res.json(item);
  });

  app.post("/api/mcp/:id/check", async (req, res) => {
    const item = mcpIntegrations.find((m) => m.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Integration not found" });
      return;
    }
    item.last_checked_at = nowIso();

    if (!item.enabled) {
      item.status = "disabled";
      item.health_detail = "Integration is disabled.";
      res.json(item);
      return;
    }

    try {
      if (item.id === "github") {
        const resp = await fetch("https://api.github.com/rate_limit", {
          headers: {
            "User-Agent": "jarvisd/0.2",
            ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
          },
        });
        if (resp.ok) {
          const data = (await resp.json()) as { rate?: { remaining?: number; limit?: number } };
          item.status = "connected";
          item.health_detail = `GitHub API reachable (${data.rate?.remaining ?? "?"}/${data.rate?.limit ?? "?"} req remaining)`;
        } else {
          item.status = "needs_config";
          item.health_detail = `GitHub API returned HTTP ${resp.status}`;
        }
      } else if (item.id === "teams-webhook") {
        const url = process.env.TEAMS_WEBHOOK_URL?.trim();
        if (url && !url.includes("your-webhook-url")) {
          item.status = "connected";
          item.health_detail = "TEAMS_WEBHOOK_URL configured and ready";
        } else {
          item.status = "needs_config";
          item.health_detail = "TEAMS_WEBHOOK_URL not set (will dry-run approved cards)";
        }
      } else if (item.id === "playwright") {
        if (PLAYWRIGHT_MCP_ENABLED) {
          item.status = "connected";
          item.health_detail = `Playwright MCP enabled (${CHROMIUM_PROFILE_DIR})`;
        } else {
          item.status = "needs_config";
          item.health_detail =
            "Cloud preview has no live Chromium browser. Attach screenshots in chat for Vision, or run locally with JARVIS_PLAYWRIGHT_MCP=true";
        }
      } else {
        item.status = "needs_config";
        item.health_detail = `Configure ${item.env_vars.join(", ") || "local runtime"} to activate`;
      }
    } catch (err) {
      item.status = "needs_config";
      item.health_detail = err instanceof Error ? err.message : String(err);
    }

    res.json(item);
  });

  // Real Evaluator Metrics
  app.get("/api/metrics", (_req, res) => {
    const totalRuns = runs.length;
    const completed = runs.filter((r) => r.status === "completed").length;
    const failed = runs.filter((r) => r.status === "failed").length;
    const waiting = runs.filter((r) => r.status === "waiting_approval").length;
    const dryRuns = runs.filter((r) => r.dry_run).length;
    const durations = runs.map((r) => r.duration_ms).filter((d): d is number => typeof d === "number");
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;

    const decidedApprovals = Array.from(approvals.values()).filter(
      (a) => a.status === "approved" || a.status === "rejected"
    );
    const approvedCount = decidedApprovals.filter((a) => a.status === "approved").length;
    const approvalRate =
      decidedApprovals.length > 0
        ? Math.round((approvedCount / decidedApprovals.length) * 100)
        : null;

    const perAgent = Array.from(agents.values()).map((a) => {
      const aRuns = runs.filter((r) => r.agent_id === a.meta.id);
      const aCompleted = aRuns.filter((r) => r.status === "completed").length;
      return {
        agent_id: a.meta.id,
        name: a.meta.name,
        total_runs: aRuns.length,
        completed: aCompleted,
        failed: aRuns.filter((r) => r.status === "failed").length,
        avg_steps:
          aRuns.length > 0
            ? Number((aRuns.reduce((s, r) => s + r.steps_taken, 0) / aRuns.length).toFixed(1))
            : 0,
      };
    });

    res.json({
      total_runs: totalRuns,
      completed,
      failed,
      waiting_approval: waiting,
      dry_runs: dryRuns,
      avg_duration_ms: avgDurationMs,
      approval_rate_pct: approvalRate,
      decided_approvals: decidedApprovals.length,
      semantic_memories: memoryEntries.length,
      active_standing_rules: Array.from(standingRules.values()).filter(
        (r) => Date.parse(r.expires_at) > Date.now()
      ).length,
      per_agent: perAgent,
    });
  });

  // List events & runs
  app.get("/api/events", (_req, res) => {
    res.json(events.slice(0, 100));
  });

  app.get("/api/runs", (_req, res) => {
    res.json(runs.slice(0, 50));
  });

  // Serve frontend via Vite middleware in dev or static dist in production
  const uiRoot = path.resolve(process.cwd(), "apps/jarvis-ui");
  const distDir = path.join(uiRoot, "dist");
  const isProd = process.env.NODE_ENV === "production";

  if (!isProd) {
    const localViteEntry = path.join(uiRoot, "node_modules", "vite", "dist", "node", "index.js");
    const viteSpecifier = fs.existsSync(localViteEntry)
      ? pathToFileURL(localViteEntry).href
      : "vite";
    const { createServer: createViteServer } = (await import(viteSpecifier)) as {
      createServer: (config?: Record<string, unknown>) => Promise<{ middlewares: express.RequestHandler }>;
    };
    const vite = await createViteServer({
      root: uiRoot,
      configFile: path.join(uiRoot, "vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host || "localhost"}`);
    if (url.pathname === "/ws") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wsClients.add(ws);
        ws.on("close", () => wsClients.delete(ws));
        ws.on("error", () => wsClients.delete(ws));
      });
    } else {
      socket.destroy();
    }
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(
      `[jarvis-server] listening on http://0.0.0.0:${PORT} (${agents.size} agents loaded, provider=${PROVIDER_LABEL})`
    );
  });

  const cleanup = () => {
    copilotSidecar.dispose();
    playwrightMcp.dispose();
  };
  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
}

void startServer();
