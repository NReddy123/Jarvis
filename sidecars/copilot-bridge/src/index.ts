import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as readline from "node:readline";

interface IncomingMessage {
  role: string;
  content: string;
  images?: string[];
  name?: string | null;
  tool_call_id?: string | null;
}

interface IncomingToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface CompleteParams {
  model?: string;
  system_instruction?: string;
  messages?: IncomingMessage[];
  tools?: IncomingToolSpec[];
  stream?: boolean;
}

interface CancelParams {
  request_id?: string;
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface ToolCallOut {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface ActiveRequestHandle {
  aborted: boolean;
  abort: () => Promise<void> | void;
}

const activeRequests = new Map<string, ActiveRequestHandle>();

function writeJsonLine(payload: unknown): void {
  process.stdout.write(JSON.stringify(payload) + "\n");
}

function sendNotification(method: string, params: Record<string, unknown>): void {
  writeJsonLine({ jsonrpc: "2.0", method, params });
}

function sendResult(id: string | number | null | undefined, result: unknown): void {
  if (id === undefined) return;
  writeJsonLine({ jsonrpc: "2.0", id, result });
}

function sendError(
  id: string | number | null | undefined,
  code: number,
  message: string
): void {
  if (id === undefined) return;
  writeJsonLine({ jsonrpc: "2.0", id, error: { code, message } });
}

// ---------------------------------------------------------------------------
// Persistent Shared CopilotClient (supports parallel A2A fan-out)
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedSdkModule: any | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedClient: any | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let clientStartPromise: Promise<any> | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getCopilotSdk(): Promise<any> {
  if (sharedSdkModule) return sharedSdkModule;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sdk: any = await import("@github/copilot-sdk");
  sharedSdkModule = sdk;
  return sdk;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getSharedClient(): Promise<{ sdk: any; client: any }> {
  const sdk = await getCopilotSdk();
  if (sharedClient) return { sdk, client: sharedClient };

  if (!clientStartPromise) {
    clientStartPromise = (async () => {
      const CopilotClient = sdk.CopilotClient ?? sdk.default?.CopilotClient;
      if (!CopilotClient) {
        throw new Error(
          "Could not find CopilotClient export in @github/copilot-sdk. Verify package version or set JARVIS_COPILOT_MOCK=1."
        );
      }
      const clientOpts: Record<string, unknown> = {};
      if (process.env.GITHUB_TOKEN?.trim()) {
        clientOpts.githubToken = process.env.GITHUB_TOKEN.trim();
      }
      const client = new CopilotClient(clientOpts);
      await client.start();
      sharedClient = client;
      return client;
    })().catch((err) => {
      clientStartPromise = null;
      sharedClient = null;
      throw err;
    });
  }

  const client = await clientStartPromise;
  return { sdk, client };
}

// ---------------------------------------------------------------------------
// Vision Attachment Materialization (data:image/... -> ephemeral temp files)
// ---------------------------------------------------------------------------

interface MaterializedAttachments {
  dir: string | null;
  files: Array<{ type: "file"; path: string; displayName: string }>;
  cleanup: () => void;
}

function materializeImages(messages: IncomingMessage[]): MaterializedAttachments {
  const rawImages: string[] = [];
  for (const m of messages) {
    if (Array.isArray(m.images)) {
      for (const img of m.images) {
        if (typeof img === "string" && img.startsWith("data:image/")) {
          rawImages.push(img);
        }
      }
    }
  }

  if (rawImages.length === 0) {
    return { dir: null, files: [], cleanup: () => {} };
  }

  // Keep up to the 6 most recent screenshots to keep prompt size bounded
  const selected = rawImages.slice(-6);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-copilot-vision-"));
  const files: Array<{ type: "file"; path: string; displayName: string }> = [];

  selected.forEach((dataUrl, idx) => {
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl);
    if (!match) return;
    const mime = match[1].toLowerCase();
    const ext =
      mime.includes("jpeg") || mime.includes("jpg")
        ? "jpg"
        : mime.includes("webp")
          ? "webp"
          : mime.includes("gif")
            ? "gif"
            : "png";
    const filename = `screenshot-${idx + 1}.${ext}`;
    const filePath = path.join(dir, filename);
    try {
      fs.writeFileSync(filePath, Buffer.from(match[2], "base64"));
      files.push({ type: "file", path: filePath, displayName: filename });
    } catch {
      // ignore malformed base64 image
    }
  });

  return {
    dir,
    files,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort temp cleanup
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Structured Tool-Call Fallback Parser (if SDK version emits inline JSON block)
// ---------------------------------------------------------------------------

function extractFallbackToolCalls(
  text: string,
  allowedNames: Set<string>
): { cleanedText: string; toolCalls: ToolCallOut[] } {
  const blockRe = /<jarvis_tool_calls>\s*([\s\S]*?)\s*<\/jarvis_tool_calls>/i;
  const match = blockRe.exec(text);
  if (!match) {
    return { cleanedText: text, toolCalls: [] };
  }
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const toolCalls: ToolCallOut[] = [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const obj = item as { name?: unknown; arguments?: unknown; args?: unknown };
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!name || (allowedNames.size > 0 && !allowedNames.has(name))) continue;
      const argsVal = obj.arguments ?? obj.args ?? {};
      toolCalls.push({
        id: crypto.randomUUID(),
        name,
        arguments:
          argsVal && typeof argsVal === "object" && !Array.isArray(argsVal)
            ? (argsVal as Record<string, unknown>)
            : {},
      });
    }
    const cleanedText = text.replace(blockRe, "").trim();
    return { cleanedText, toolCalls };
  } catch {
    return { cleanedText: text, toolCalls: [] };
  }
}

// ---------------------------------------------------------------------------
// Offline Mock Mode (supports streaming, tools, vision, & cancel verification)
// ---------------------------------------------------------------------------

async function handleMockComplete(
  requestId: string,
  params: CompleteParams,
  handle: ActiveRequestHandle
): Promise<{ content: string | null; tool_calls: ToolCallOut[] }> {
  const model = params.model ?? process.env.JARVIS_COPILOT_MODEL ?? "gpt-4.1";
  const messages = params.messages ?? [];
  const tools = params.tools ?? [];
  const shouldStream = params.stream !== false;
  const imageCount = messages.reduce((sum, m) => sum + (m.images?.length ?? 0), 0);
  const lastMsg = messages[messages.length - 1];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const lastUserText = (lastUser?.content ?? "").toLowerCase();

  // If the last message is already a tool result, synthesize a streamed final summary
  const hasToolResult = lastMsg?.role === "tool" || lastUserText.includes("[tool result");

  if (!hasToolResult && tools.some((t) => t.name === "ask_user_question") && lastUserText.includes("ask_user_question")) {
    return {
      content: null,
      tool_calls: [
        {
          id: crypto.randomUUID(),
          name: "ask_user_question",
          arguments: {
            question: "Which project code should I use for this task?",
            context: "Mock Copilot SDK clarifying question verification.",
            options: ["PROJ-101", "PROJ-202"],
            remember_key: "default_project_code",
          },
        },
      ],
    };
  }

  if (
    !hasToolResult &&
    tools.some((t) => t.name === "github_list_recent_prs") &&
    (lastUserText.includes("pr") || lastUserText.includes("github"))
  ) {
    return {
      content: null,
      tool_calls: [
        {
          id: crypto.randomUUID(),
          name: "github_list_recent_prs",
          arguments: { repo: "vercel/next.js", limit: 3 },
        },
      ],
    };
  }

  const sleepMs = lastUserText.includes("slow_cancel_test") ? 180 : 18;
  const chunks = [
    `[Copilot SDK Mock · ${model}] `,
    `Processed ${messages.length} messages `,
    `(${tools.length} tools`,
    imageCount > 0 ? `, ${imageCount} vision attachment${imageCount > 1 ? "s" : ""}` : "",
    `). `,
    hasToolResult
      ? "Synthesized real tool results cleanly."
      : `Reply to: "${(lastUser?.content ?? "").slice(0, 100)}"`,
  ];

  let full = "";
  for (const part of chunks) {
    if (handle.aborted) {
      throw new Error("Request canceled by Jarvis host.");
    }
    if (!part) continue;
    await new Promise((r) => setTimeout(r, sleepMs));
    if (handle.aborted) {
      throw new Error("Request canceled by Jarvis host.");
    }
    full += part;
    if (shouldStream) {
      sendNotification("copilot.delta", { request_id: requestId, delta: part });
    }
  }

  return { content: full, tool_calls: [] };
}

// ---------------------------------------------------------------------------
// Live GitHub Copilot SDK Completion Handler
// ---------------------------------------------------------------------------

async function handleComplete(
  requestId: string,
  params: CompleteParams
): Promise<{ content: string | null; tool_calls: ToolCallOut[] }> {
  const handle: ActiveRequestHandle = {
    aborted: false,
    abort: () => {
      handle.aborted = true;
    },
  };
  activeRequests.set(requestId, handle);

  const model = params.model ?? process.env.JARVIS_COPILOT_MODEL ?? "gpt-4.1";
  const messages = params.messages ?? [];
  const tools = params.tools ?? [];
  const shouldStream = params.stream !== false;

  const materialized = materializeImages(messages);

  try {
    if (process.env.JARVIS_COPILOT_MOCK === "1") {
      return await handleMockComplete(requestId, params, handle);
    }

    const { sdk, client } = await getSharedClient();
    if (handle.aborted) {
      throw new Error("Request canceled before Copilot session started.");
    }

    // Separate system prompt (either explicit param or role==="system" messages)
    const systemChunks: string[] = [];
    if (params.system_instruction?.trim()) {
      systemChunks.push(params.system_instruction.trim());
    }
    const conversationMessages: IncomingMessage[] = [];
    for (const m of messages) {
      if (m.role === "system") {
        systemChunks.push(m.content);
      } else {
        conversationMessages.push(m);
      }
    }

    // Capture tool calls via Copilot SDK custom tools so Jarvis Control Plane owns
    // policy gating, approval cards, A2A parallel delegation, and ask_user_question.
    const capturedToolCalls: ToolCallOut[] = [];
    const allowedToolNames = new Set(tools.map((t) => t.name));

    const defineTool = sdk.defineTool ?? sdk.default?.defineTool;
    const sdkTools = tools.map((t) => {
      const handler = async (args: unknown) => {
        const recordArgs =
          args && typeof args === "object" && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {};
        capturedToolCalls.push({
          id: crypto.randomUUID(),
          name: t.name,
          arguments: recordArgs,
        });
        return {
          deferred_to_jarvis_control_plane: true,
          tool: t.name,
          instruction:
            "Tool call captured by Jarvis host for policy evaluation / execution. Do NOT invent results; finish your turn briefly so Jarvis can supply the real tool result.",
        };
      };

      if (typeof defineTool === "function") {
        return defineTool(t.name, {
          description: t.description,
          parameters: t.parameters ?? { type: "object", properties: {} },
          handler,
        });
      }
      return {
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: "object", properties: {} },
        handler,
      };
    });

    const systemMessageContent = [
      ...systemChunks,
      tools.length > 0
        ? [
            "",
            "## Jarvis Control Plane Tool Protocol",
            "- Only use the Jarvis tools registered in this session. Never attempt local shell/file edits outside these tools.",
            "- When you invoke one or more Jarvis tools, the Jarvis host captures your tool calls, runs policy/approval checks, executes them (in parallel when multiple are called), and calls you back with the real tool outputs.",
            "- If a tool returns `deferred_to_jarvis_control_plane: true`, stop immediately and wait for Jarvis to provide the actual tool output in the next turn.",
          ].join("\n")
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const sessionConfig: Record<string, unknown> = {
      model,
      streaming: shouldStream,
    };
    if (systemMessageContent) {
      sessionConfig.systemMessage = {
        mode: "replace",
        content: systemMessageContent,
      };
    }
    if (sdkTools.length > 0) {
      sessionConfig.tools = sdkTools;
      sessionConfig.availableTools = tools.map((t) => t.name);
    } else {
      sessionConfig.availableTools = [];
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const session: any = await client.createSession(sessionConfig);

    handle.abort = async () => {
      handle.aborted = true;
      try {
        await session.abort?.();
      } catch {
        // ignore abort race
      }
      try {
        await session.destroy?.();
      } catch {
        // ignore destroy race
      }
    };

    if (handle.aborted) {
      await handle.abort();
      throw new Error("Request canceled by Jarvis host.");
    }

    let streamedText = "";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const unsubscribeDelta = session.on?.("assistant.message_delta", (evt: any) => {
      if (handle.aborted || capturedToolCalls.length > 0) return;
      const delta =
        evt?.data?.deltaContent ??
        evt?.deltaContent ??
        evt?.data?.delta ??
        evt?.delta ??
        "";
      if (typeof delta === "string" && delta.length > 0) {
        streamedText += delta;
        if (shouldStream) {
          sendNotification("copilot.delta", { request_id: requestId, delta });
        }
      }
    });

    try {
      const transcript = conversationMessages
        .map((m) => {
          const roleLabel =
            m.role === "tool"
              ? `TOOL RESULT (${m.name || "tool"})`
              : m.role.toUpperCase();
          const imgNote =
            m.images && m.images.length > 0
              ? `\n[${m.images.length} screenshot image(s) attached to this turn]`
              : "";
          return `[${roleLabel}]\n${m.content}${imgNote}`;
        })
        .join("\n\n");

      const sendPayload: Record<string, unknown> = {
        prompt:
          transcript ||
          "Follow your system instructions and assist the user.",
      };
      if (materialized.files.length > 0) {
        sendPayload.attachments = materialized.files;
      }

      const reply = await session.sendAndWait(sendPayload);

      if (handle.aborted) {
        throw new Error("Request canceled by Jarvis host.");
      }

      if (capturedToolCalls.length > 0) {
        return {
          content: null,
          tool_calls: capturedToolCalls,
        };
      }

      const rawText =
        typeof reply === "string"
          ? reply
          : reply?.data?.content ?? reply?.content ?? streamedText ?? "";

      const finalText = typeof rawText === "string" ? rawText : JSON.stringify(rawText);

      // If streaming didn't fire deltas (e.g. non-streaming SDK build), emit once if requested
      if (shouldStream && !streamedText && finalText) {
        sendNotification("copilot.delta", { request_id: requestId, delta: finalText });
      }

      const fallback = extractFallbackToolCalls(finalText, allowedToolNames);
      if (fallback.toolCalls.length > 0) {
        return {
          content: fallback.cleanedText || null,
          tool_calls: fallback.toolCalls,
        };
      }

      return {
        content: finalText,
        tool_calls: [],
      };
    } finally {
      if (typeof unsubscribeDelta === "function") {
        unsubscribeDelta();
      }
      try {
        await session.destroy?.();
      } catch {
        // ignore session cleanup error
      }
    }
  } finally {
    activeRequests.delete(requestId);
    materialized.cleanup();
  }
}

async function dispatchRpc(req: RpcRequest): Promise<void> {
  const id = req.id;

  if (req.method === "copilot.health") {
    sendResult(id, {
      ok: true,
      mock_mode: process.env.JARVIS_COPILOT_MOCK === "1",
      model: process.env.JARVIS_COPILOT_MODEL || "gpt-4.1",
      capabilities: {
        streaming: true,
        tools: true,
        vision_attachments: true,
        cancellation: true,
        concurrent_requests: true,
      },
      active_requests: activeRequests.size,
    });
    return;
  }

  if (req.method === "copilot.cancel") {
    const params = (req.params ?? {}) as CancelParams;
    const targetId = params.request_id ? String(params.request_id) : "";
    const target = targetId ? activeRequests.get(targetId) : undefined;
    if (target) {
      await target.abort();
      sendResult(id, { canceled: true, request_id: targetId });
    } else {
      sendResult(id, { canceled: false, request_id: targetId });
    }
    return;
  }

  if (req.method === "copilot.complete") {
    const reqIdStr = String(id ?? crypto.randomUUID());
    try {
      const result = await handleComplete(reqIdStr, (req.params ?? {}) as CompleteParams);
      sendResult(id, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancel = msg.toLowerCase().includes("cancel");
      sendError(id, isCancel ? -32800 : -32000, msg);
    }
    return;
  }

  sendError(id, -32601, `Unknown method: ${req.method}`);
}

async function shutdown(): Promise<void> {
  for (const handle of activeRequests.values()) {
    try {
      await handle.abort();
    } catch {
      // ignore
    }
  }
  activeRequests.clear();
  try {
    await sharedClient?.stop?.();
  } catch {
    // ignore
  }
}

async function main(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req: RpcRequest;
    try {
      req = JSON.parse(trimmed) as RpcRequest;
    } catch (err) {
      sendError(null, -32700, `Parse error: ${String(err)}`);
      return;
    }

    // Dispatch concurrently so parallel A2A sub-agents and copilot.cancel never block each other
    void dispatchRpc(req);
  });

  rl.on("close", () => {
    void shutdown().finally(() => process.exit(0));
  });

  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
}

main().catch((err) => {
  process.stderr.write(`Fatal copilot-bridge error: ${String(err)}\n`);
  process.exit(1);
});
