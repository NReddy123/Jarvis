import type {
  AgentSummary,
  ApprovalRecord,
  BusEvent,
  HealthResponse,
  MessageRecord,
  RunRecord,
  ThreadRecord,
} from "../types/jarvis";

const DEFAULT_BASE = "http://127.0.0.1:4789";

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

  triggerAgent(agentId: string, prompt?: string, threadId?: string): Promise<RunRecord> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/trigger`, {
      method: "POST",
      body: JSON.stringify({ prompt, thread_id: threadId }),
    });
  }

  listThreads(): Promise<ThreadRecord[]> {
    return this.request("/api/threads");
  }

  listMessages(threadId: string): Promise<MessageRecord[]> {
    return this.request(`/api/threads/${encodeURIComponent(threadId)}/messages`);
  }

  postMessage(threadId: string, content: string): Promise<RunRecord> {
    return this.request(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ content }),
    });
  }

  listApprovals(pendingOnly = false): Promise<ApprovalRecord[]> {
    return this.request(`/api/approvals?pending_only=${pendingOnly}`);
  }

  decideApproval(
    approvalId: string,
    approved: boolean,
    note?: string
  ): Promise<ApprovalRecord> {
    return this.request(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      body: JSON.stringify({ approved, note }),
    });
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
