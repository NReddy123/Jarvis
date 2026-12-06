import type {
  A2AAgentCard,
  A2ATaskRecord,
  AgentRawResponse,
  AgentSummary,
  ApprovalRecord,
  BusEvent,
  ClarificationRecord,
  CorrelationTrace,
  EvaluatorMetrics,
  HealthResponse,
  ImageAttachment,
  McpIntegration,
  MemoryRecord,
  MemorySearchMatch,
  MessageRecord,
  RunRecord,
  StandingRule,
  ThreadRecord,
} from "../types/jarvis";

function resolveDefaultBase(): string {
  if (typeof window !== "undefined") {
    const isTauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
    if (!isTauri) {
      return window.location.origin;
    }
  }
  return "http://127.0.0.1:4789";
}

const DEFAULT_BASE = resolveDefaultBase();

export interface ApprovalDecisionPayload {
  approved: boolean;
  note?: string;
  edited_args?: Record<string, unknown>;
  grant_rule?: { scope: "once" | "agent_tool"; ttl_hours?: number };
}

export class JarvisClient {
  constructor(private readonly baseUrl: string = DEFAULT_BASE) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const resp = await fetch(`${this.baseUrl}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`HTTP ${resp.status}: ${text}`);
    }
    return (await resp.json()) as T;
  }

  health(): Promise<HealthResponse> {
    return this.request("/api/health");
  }

  listAgents(): Promise<AgentSummary[]> {
    return this.request("/api/agents");
  }

  getAgentRaw(agentId: string): Promise<AgentRawResponse> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/raw`);
  }

  generateAgent(description: string): Promise<AgentRawResponse> {
    return this.request("/api/agents/generate", {
      method: "POST",
      body: JSON.stringify({ description }),
    });
  }

  saveAgent(agentId: string, raw: string): Promise<{ saved: boolean; id: string; agent: AgentSummary | null }> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: "PUT",
      body: JSON.stringify({ raw }),
    });
  }

  deleteAgent(agentId: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: "DELETE",
    });
  }

  triggerAgent(
    agentId: string,
    prompt?: string,
    threadId?: string,
    dryRun = false,
    attachments?: ImageAttachment[]
  ): Promise<RunRecord> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/trigger`, {
      method: "POST",
      body: JSON.stringify({ prompt, thread_id: threadId, dry_run: dryRun, attachments }),
    });
  }

  replayRun(runId: string, dryRun = true): Promise<RunRecord> {
    return this.request(`/api/runs/${encodeURIComponent(runId)}/replay`, {
      method: "POST",
      body: JSON.stringify({ dry_run: dryRun }),
    });
  }

  cancelRun(
    runId: string,
    reason?: string
  ): Promise<{
    run_id: string;
    status: string;
    canceled_run_ids: string[];
    canceled_task_ids: string[];
  }> {
    return this.request(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  }

  listA2ATasks(correlationId?: string): Promise<A2ATaskRecord[]> {
    const qs = correlationId ? `?correlation_id=${encodeURIComponent(correlationId)}` : "";
    return this.request(`/api/a2a/tasks${qs}`);
  }

  listA2AAgents(): Promise<A2AAgentCard[]> {
    return this.request("/api/a2a/agents");
  }

  listThreads(): Promise<ThreadRecord[]> {
    return this.request("/api/threads");
  }

  createThread(agentId: string, title?: string): Promise<ThreadRecord> {
    return this.request("/api/threads", {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId, title }),
    });
  }

  listMessages(threadId: string): Promise<MessageRecord[]> {
    return this.request(`/api/threads/${encodeURIComponent(threadId)}/messages`);
  }

  postMessage(
    threadId: string,
    content: string,
    dryRun = false,
    attachments?: ImageAttachment[]
  ): Promise<RunRecord> {
    return this.request(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ content, dry_run: dryRun, attachments }),
    });
  }

  listApprovals(pendingOnly = false): Promise<ApprovalRecord[]> {
    return this.request(`/api/approvals?pending_only=${pendingOnly}`);
  }

  decideApproval(
    approvalId: string,
    payload: ApprovalDecisionPayload
  ): Promise<ApprovalRecord> {
    return this.request(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  listClarifications(pendingOnly = false): Promise<ClarificationRecord[]> {
    return this.request(`/api/clarifications?pending_only=${pendingOnly}`);
  }

  answerClarification(
    clarificationId: string,
    payload: { answer?: string; remember?: boolean; dismissed?: boolean }
  ): Promise<{
    clarification: ClarificationRecord;
    memory_key: string | null;
    resumed_run: RunRecord | null;
  }> {
    return this.request(`/api/clarifications/${encodeURIComponent(clarificationId)}/answer`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  listStandingRules(): Promise<StandingRule[]> {
    return this.request("/api/rules");
  }

  revokeStandingRule(ruleId: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(`/api/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    });
  }

  listTraces(): Promise<CorrelationTrace[]> {
    return this.request("/api/traces");
  }

  listMemory(): Promise<MemoryRecord[]> {
    return this.request("/api/memory");
  }

  saveMemory(scope: string, key: string, value: string): Promise<MemoryRecord> {
    return this.request("/api/memory", {
      method: "POST",
      body: JSON.stringify({ scope, key, value }),
    });
  }

  searchMemory(
    query: string,
    scope?: string,
    limit = 8
  ): Promise<{ query: string; model: string; results: MemorySearchMatch[] }> {
    return this.request("/api/memory/search", {
      method: "POST",
      body: JSON.stringify({ query, scope, limit }),
    });
  }

  deleteMemory(id: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(`/api/memory/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  listMcpIntegrations(): Promise<McpIntegration[]> {
    return this.request("/api/mcp");
  }

  toggleMcpIntegration(id: string, enabled: boolean): Promise<McpIntegration> {
    return this.request(`/api/mcp/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
  }

  checkMcpIntegration(id: string): Promise<McpIntegration> {
    return this.request(`/api/mcp/${encodeURIComponent(id)}/check`, {
      method: "POST",
    });
  }

  getMetrics(): Promise<EvaluatorMetrics> {
    return this.request("/api/metrics");
  }

  listEvents(): Promise<BusEvent[]> {
    return this.request("/api/events");
  }

  listRuns(): Promise<RunRecord[]> {
    return this.request("/api/runs");
  }

  connectEventStream(
    onEvent: (event: BusEvent) => void,
    onStateChange?: (connected: boolean) => void
  ): () => void {
    const wsUrl = this.baseUrl.replace(/^http/, "ws") + "/ws";
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => onStateChange?.(true);
      ws.onclose = () => {
        onStateChange?.(false);
        if (!closed) {
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
      ws.onerror = () => ws?.close();
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as BusEvent;
          onEvent(parsed);
        } catch {
          // ignore malformed frames
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }
}

export const jarvisClient = new JarvisClient();
