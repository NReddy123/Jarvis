import * as readline from "node:readline";

interface RpcRequest {
  jsonrpc: "2.0";
  id: string;
  method: string;
  params?: {
    model?: string;
    messages?: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; description: string; parameters: unknown }>;
  };
}

interface ToolCallOut {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * Dynamically loads `@github/copilot-sdk` when available and runs a completion session.
 * Supports `JARVIS_COPILOT_MOCK=1` so the sidecar protocol can be tested offline.
 */
async function handleComplete(
  params: NonNullable<RpcRequest["params"]>
): Promise<{ content: string | null; tool_calls: ToolCallOut[] }> {
  const model = params.model ?? "gpt-4.1";
  const messages = params.messages ?? [];
  const tools = params.tools ?? [];

  if (process.env.JARVIS_COPILOT_MOCK === "1") {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    return {
      content: `[Copilot SDK Mock · ${model}] Received ${messages.length} messages (${tools.length} tools). Last prompt: "${(lastUser?.content ?? "").slice(0, 120)}"`,
      tool_calls: [],
    };
  }

  // Dynamic import keeps startup fast and lets users swap SDK versions cleanly
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sdk: any = await import("@github/copilot-sdk");
  const CopilotClient = sdk.CopilotClient ?? sdk.default?.CopilotClient;
  if (!CopilotClient) {
    throw new Error(
      "Could not find CopilotClient export in @github/copilot-sdk. Verify package version or enable mock_mode in jarvis.toml."
    );
  }

  const client = new CopilotClient();
  await client.start();
  try {
    const session = await client.createSession({ model });
    const transcript = messages
      .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
      .join("\n\n");

    const prompt =
      tools.length > 0
        ? `${transcript}\n\nAvailable tools (respond normally or state which tool to invoke): ${tools
            .map((t) => t.name)
            .join(", ")}`
        : transcript;

    const reply = await session.sendAndWait({ prompt });
    const text =
      typeof reply === "string"
        ? reply
        : reply?.data?.content ?? reply?.content ?? JSON.stringify(reply);

    return {
      content: text,
      tool_calls: [],
    };
  } finally {
    await client.stop?.();
  }
}

async function main(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let req: RpcRequest;
    try {
      req = JSON.parse(trimmed) as RpcRequest;
    } catch (err) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: `Parse error: ${String(err)}` },
        }) + "\n"
      );
      continue;
    }

    if (req.method !== "copilot.complete") {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32601, message: `Unknown method: ${req.method}` },
        }) + "\n"
      );
      continue;
    }

    try {
      const result = await handleComplete(req.params ?? {});
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result,
        }) + "\n"
      );
    } catch (err) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : String(err),
          },
        }) + "\n"
      );
    }
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal copilot-bridge error: ${String(err)}\n`);
  process.exit(1);
});
