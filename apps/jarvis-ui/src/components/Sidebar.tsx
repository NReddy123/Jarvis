import React from "react";
import type { AgentSummary, ThreadRecord, TriggerSpec } from "../types/jarvis";

interface SidebarProps {
  agents: AgentSummary[];
  threads: ThreadRecord[];
  selectedThreadId: string | null;
  connected: boolean;
  providerName: string;
  onSelectThread: (threadId: string) => void;
  onTriggerAgent: (agentId: string, dryRun?: boolean) => void;
  onOpenStudio: () => void;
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
  selectedThreadId,
  connected,
  providerName,
  onSelectThread,
  onTriggerAgent,
  onOpenStudio,
}) => {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-row">
          <div className="brand-title">JARVIS</div>
          <button type="button" className="btn-ghost" onClick={onOpenStudio}>
            + New Agent
          </button>
        </div>
        <div className="brand-meta">
          <span className={`dot ${connected ? "online" : "offline"}`} />
          <span>{connected ? `jarvisd · ${providerName}` : "daemon offline"}</span>
        </div>
      </div>

      <div className="section-label">AGENTS ({agents.length})</div>
      <div className="agent-list">
        {agents.map((agent) => {
          const thread = threads.find((t) => t.agent_id === agent.id);
          const isSelected = thread?.id === selectedThreadId;
          return (
            <div
              key={agent.id}
              className={`agent-card ${isSelected ? "active" : ""}`}
              onClick={() => thread && onSelectThread(thread.id)}
            >
              <div className="agent-card-header">
                <span className="agent-name">{agent.name}</span>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="btn-ghost"
                    title="Test in dry-run mode (mutating tools simulated)"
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
                {agent.triggers.map(formatTrigger).join(" · ")}
              </div>
            </div>
          );
        })}
        {agents.length === 0 && (
          <div className="empty-hint">
            No AGENT.md files loaded. Use <strong>+ New Agent</strong> to create one.
          </div>
        )}
      </div>
    </aside>
  );
};
