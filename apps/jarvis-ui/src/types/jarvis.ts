export interface HealthResponse {
  status: string;
  version: string;
  default_provider: string;
  loaded_agents: number;
  pending_approvals: number;
  uptime_secs: number;
}

export type TriggerSpec =
  | { type: "cron"; expression: string }
  | { type: "interval"; every_secs: number }
  | { type: "event"; topic: string }
  | { type: "manual" };

export interface AgentSummary {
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

export interface ThreadRecord {
  id: string;
  agent_id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  role: string;
  content: string;
  tool_name?: string | null;
  tool_args?: unknown;
  created_at: string;
}

export interface ApprovalRecord {
  id: string;
  run_id: string;
  thread_id: string;
  agent_id: string;
  tool_name: string;
  tool_args: unknown;
  reason: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decision_note?: string | null;
  created_at: string;
  decided_at?: string | null;
}

export interface BusEvent {
  id: string;
  topic: string;
  kind: string;
  agent_id?: string | null;
  thread_id?: string | null;
  run_id?: string | null;
  correlation: {
    correlation_id: string;
    hop_count: number;
    causation_event_id?: string | null;
  };
  payload: unknown;
  created_at: string;
}

export interface RunRecord {
  id: string;
  agent_id: string;
  thread_id: string;
  correlation_id: string;
  trigger_source: string;
  status: "running" | "waiting_approval" | "waiting_auth" | "completed" | "failed";
  steps_taken: number;
  error?: string | null;
  started_at: string;
  finished_at?: string | null;
}
