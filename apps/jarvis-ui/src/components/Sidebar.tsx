import React, { useMemo, useState } from "react";
import type {
  AgentSummary,
  ApprovalRecord,
  RunRecord,
  ThreadRecord,
  TriggerSpec,
} from "../types/jarvis";

interface SidebarProps {
  agents: AgentSummary[];
  threads: ThreadRecord[];
  runs: RunRecord[];
  approvals: ApprovalRecord[];
  selectedThreadId: string | null;
  connected: boolean;
  providerName: string;
  onSelectThread: (threadId: string) => void;
  onTriggerAgent: (agentId: string, dryRun?: boolean) => void;
  onOpenStudio: () => void;
  onOpenPalette: () => void;
}

function formatTrigger(t: TriggerSpec): string {
  switch (t.type) {
    case "cron":
      return `cron ${t.expression}`;
    case "interval":
      return `every ${t.every_secs}s`;
    case "event":
      return `on ${t.topic}`;
    case "manual":
      return "manual";
  }
}

export const Sidebar: React.FC<SidebarProps> = ({
  agents,
  threads,
  runs,
  approvals,
  selectedThreadId,
  connected,
  providerName,
  onSelectThread,
  onTriggerAgent,
  onOpenStudio,
  onOpenPalette,
}) => {
  const [filter, setFilter] = useState("");

  const grouped = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? agents.filter(
          (a) =>
            a.name.toLowerCase().includes(q) ||
            a.id.toLowerCase().includes(q) ||
            a.description.toLowerCase().includes(q)
        )
      : agents;

    const orchestrators: AgentSummary[] = [];
    const needsAttention: AgentSummary[] = [];
    const activeRunning: AgentSummary[] = [];
    const readyScheduled: AgentSummary[] = [];

    for (const agent of filtered) {
      if (agent.id === "jarvis") {
        orchestrators.push(agent);
        continue;
      }

      const pendingCount = approvals.filter(
        (a) => a.agent_id === agent.id && a.status === "pending"
      ).length;
      const latestRun = runs.find((r) => r.agent_id === agent.id);

      if (
        pendingCount > 0 ||
        latestRun?.status === "waiting_approval" ||
        latestRun?.status === "waiting_input" ||
        latestRun?.status === "waiting_auth"
      ) {
        needsAttention.push(agent);
      } else if (latestRun?.status === "running") {
        activeRunning.push(agent);
      } else {
        readyScheduled.push(agent);
      }
    }

    return { orchestrators, needsAttention, activeRunning, readyScheduled };
  }, [agents, approvals, runs, filter]);

  const renderAgentCard = (agent: AgentSummary) => {
    const agentThreads = threads.filter((t) => t.agent_id === agent.id);
    const thread = agentThreads[0];
    const isSelected = agentThreads.some((t) => t.id === selectedThreadId);
    const latestRun = runs.find((r) => r.agent_id === agent.id);
    const pendingCount = approvals.filter(
      (a) => a.agent_id === agent.id && a.status === "pending"
    ).length;

    return (
      <div
        key={agent.id}
        className={`agent-card ${isSelected ? "active" : ""} ${pendingCount > 0 ? "needs-attention" : ""}`}
        onClick={() => thread && onSelectThread(thread.id)}
      >
        <div className="agent-card-header">
          <div className="agent-title-wrap">
            <span
              className={`state-dot ${
                pendingCount > 0
                  ? "state-warn"
                  : latestRun?.status === "running"
                    ? "state-running"
                    : latestRun?.status === "failed"
                      ? "state-err"
                      : "state-idle"
              }`}
            />
            <span className="agent-name">{agent.name}</span>
          </div>
          <div className="inline-actions">
            <button
              type="button"
              className="btn-ghost btn-xs"
              title="Test in dry-run mode"
              onClick={(e) => {
                e.stopPropagation();
                onTriggerAgent(agent.id, true);
              }}
            >
              Dry
            </button>
            <button
              type="button"
              className="btn-secondary-sm"
              title="Run agent now"
              onClick={(e) => {
                e.stopPropagation();
                onTriggerAgent(agent.id, false);
              }}
            >
              Run
            </button>
          </div>
        </div>

        <p className="agent-desc">{agent.description}</p>

        <div className="meta-line">
          {pendingCount > 0 && (
            <>
              <span className="status-text status-text-waiting_approval">
                {pendingCount} pending approval
              </span>
              <span>·</span>
            </>
          )}
          {latestRun && pendingCount === 0 && (
            <>
              <span className={`status-text status-text-${latestRun.status}`}>
                {latestRun.status}
              </span>
              <span>·</span>
            </>
          )}
          <span>{agent.triggers.map(formatTrigger).join(" · ")}</span>
        </div>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-row">
          <div className="brand-title">JARVIS</div>
          <div className="inline-actions">
            <button
              type="button"
              className="btn-ghost btn-xs"
              title="Command Palette (Cmd/Ctrl + K)"
              onClick={onOpenPalette}
            >
              ⌘K
            </button>
            <button type="button" className="btn-ghost btn-xs" onClick={onOpenStudio}>
              + New
            </button>
          </div>
        </div>
        <div className="brand-meta">
          <span className={`dot ${connected ? "online" : "offline"}`} />
          <span className="truncate">{connected ? providerName : "daemon offline"}</span>
        </div>
      </div>

      <div className="sidebar-search">
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter sessions..."
          aria-label="Filter agent sessions"
        />
      </div>

      <div className="sidebar-scroll">
        {grouped.orchestrators.length > 0 && (
          <div className="session-group">
            <div className="section-label">ORCHESTRATOR</div>
            <div className="agent-list">{grouped.orchestrators.map(renderAgentCard)}</div>
          </div>
        )}

        {grouped.needsAttention.length > 0 && (
          <div className="session-group">
            <div className="section-label section-label-warn">
              NEEDS ATTENTION ({grouped.needsAttention.length})
            </div>
            <div className="agent-list">{grouped.needsAttention.map(renderAgentCard)}</div>
          </div>
        )}

        {grouped.activeRunning.length > 0 && (
          <div className="session-group">
            <div className="section-label">RUNNING ({grouped.activeRunning.length})</div>
            <div className="agent-list">{grouped.activeRunning.map(renderAgentCard)}</div>
          </div>
        )}

        <div className="session-group">
          <div className="section-label">
            SPECIALISTS ({grouped.readyScheduled.length})
          </div>
          <div className="agent-list">
            {grouped.readyScheduled.map(renderAgentCard)}
            {agents.length === 0 && (
              <div className="empty-hint">
                No AGENT.md files loaded. Click <strong>+ New</strong> to create one.
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
