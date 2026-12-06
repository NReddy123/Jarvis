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

export interface AgentRawResponse {
  id: string;
  raw: string;
  meta: AgentSummary & { max_steps?: number };
  runbook?: string;
}

export interface ThreadRecord {
  id: string;
  agent_id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ImageAttachment {
  id: string;
  mime_type: string;
  data_url: string;
  label?: string;
  source?: "user_upload" | "playwright_screenshot";
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  role: string;
  content: string;
  tool_name?: string | null;
  tool_args?: unknown;
  attachments?: ImageAttachment[];
  created_at: string;
}

export interface ApprovalRecord {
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

export interface StandingRule {
  id: string;
  agent_id: string;
  tool_name: string;
  scope: "agent_tool";
  created_at: string;
  expires_at: string;
  note?: string | null;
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
  parent_run_id?: string | null;
  hop_count?: number;
  trigger_source: string;
  dry_run?: boolean;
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

export interface ClarificationRecord {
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

export type A2ATaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed";

export interface A2ATaskStep {
  id: string;
  label: string;
  status: "running" | "ok" | "err" | "waiting";
  tool_name?: string;
  started_at: string;
  finished_at?: string | null;
}

export interface A2ATaskRecord {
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

export interface A2AAgentCard {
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

export interface CorrelationTrace {
  correlation_id: string;
  started_at: string;
  max_hop: number;
  run_count: number;
  runs: RunRecord[];
  events: BusEvent[];
}

export interface MemoryRecord {
  id: string;
  scope: string;
  key: string;
  value: string;
  embedding_model: string | null;
  embedding_dims?: number;
  created_at: string;
  updated_at: string;
}

export interface MemorySearchMatch {
  entry: MemoryRecord;
  score: number;
  mode: "vector" | "lexical";
}

export interface McpIntegration {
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

export interface EvaluatorMetrics {
  total_runs: number;
  completed: number;
  failed: number;
  waiting_approval: number;
  dry_runs: number;
  avg_duration_ms: number;
  approval_rate_pct: number | null;
  decided_approvals: number;
  semantic_memories: number;
  active_standing_rules: number;
  per_agent: Array<{
    agent_id: string;
    name: string;
    total_runs: number;
    completed: number;
    failed: number;
    avg_steps: number;
  }>;
}
