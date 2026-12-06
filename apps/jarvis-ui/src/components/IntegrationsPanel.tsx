import React, { useState } from "react";
import { jarvisClient } from "../lib/client";
import type { EvaluatorMetrics, McpIntegration, RunRecord } from "../types/jarvis";

interface IntegrationsPanelProps {
  integrations: McpIntegration[];
  metrics: EvaluatorMetrics | null;
  runs: RunRecord[];
  replayingRunId: string | null;
  onRefresh: () => Promise<void>;
  onReplayRun: (runId: string) => Promise<void>;
}

export const IntegrationsPanel: React.FC<IntegrationsPanelProps> = ({
  integrations,
  metrics,
  runs,
  replayingRunId,
  onRefresh,
  onReplayRun,
}) => {
  const [checkingId, setCheckingId] = useState<string | null>(null);

  const handleToggle = async (item: McpIntegration) => {
    await jarvisClient.toggleMcpIntegration(item.id, !item.enabled);
    await onRefresh();
  };

  const handleCheck = async (id: string) => {
    setCheckingId(id);
    try {
      await jarvisClient.checkMcpIntegration(id);
      await onRefresh();
    } finally {
      setCheckingId(null);
    }
  };

  return (
    <div className="workspace-view">
      <div className="view-header">
        <div>
          <h2>MCP Integrations & Run Evaluators</h2>
          <p className="muted">
            Manage connected tool servers, run live health probes, and evaluate agent performance with dry-run replays.
          </p>
        </div>
      </div>

      {metrics && (
        <section className="eval-summary-row">
          <div className="eval-metric">
            <span className="muted">Total Runs</span>
            <strong>{metrics.total_runs}</strong>
          </div>
          <div className="eval-metric">
            <span className="muted">Completed / Failed</span>
            <strong>
              {metrics.completed} / {metrics.failed}
            </strong>
          </div>
          <div className="eval-metric">
            <span className="muted">Dry Runs</span>
            <strong>{metrics.dry_runs}</strong>
          </div>
          <div className="eval-metric">
            <span className="muted">Avg Latency</span>
            <strong>
              {metrics.avg_duration_ms > 0
                ? `${(metrics.avg_duration_ms / 1000).toFixed(1)}s`
                : "—"}
            </strong>
          </div>
          <div className="eval-metric">
            <span className="muted">Approval Rate</span>
            <strong>
              {metrics.approval_rate_pct !== null
                ? `${metrics.approval_rate_pct}% (${metrics.decided_approvals})`
                : "—"}
            </strong>
          </div>
        </section>
      )}

      <section className="memory-section">
        <div className="section-label">MCP & TOOL INTEGRATIONS ({integrations.length})</div>
        <div className="mcp-grid">
          {integrations.map((item) => (
            <div key={item.id} className="mcp-card">
              <div className="mcp-card-top">
                <div>
                  <strong>{item.name}</strong>
                  <div className="meta-line">
                    <span>{item.category}</span>
                    <span>·</span>
                    <span className={`status-text status-mcp-${item.status}`}>
                      {item.status.replace("_", " ")}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className={item.enabled ? "btn-secondary" : "btn-ghost"}
                  onClick={() => handleToggle(item)}
                >
                  {item.enabled ? "Enabled" : "Disabled"}
                </button>
              </div>
              <p className="agent-desc">{item.description}</p>
              <div className="mcp-health">{item.health_detail}</div>
              <div className="mcp-footer">
                <span className="muted">
                  {item.env_vars.length > 0 ? `Env: ${item.env_vars.join(", ")}` : `Cmd: ${item.command}`}
                </span>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={checkingId === item.id}
                  onClick={() => handleCheck(item.id)}
                >
                  {checkingId === item.id ? "Checking..." : "Test Connection"}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="memory-section">
        <div className="section-label">RUN EVALUATOR & DRY-RUN REPLAY ({runs.length})</div>
        {runs.length === 0 ? (
          <div className="empty-state-box">
            No runs recorded yet. Trigger an agent to benchmark steps, latency, and dry-run replay accuracy.
          </div>
        ) : (
          <div className="eval-table">
            {runs.slice(0, 15).map((r) => (
              <div key={r.id} className="eval-row">
                <div className="eval-row-main">
                  <strong>{r.agent_id}</strong>
                  <span className={`status-text status-text-${r.status}`}>{r.status}</span>
                  <span className="muted">
                    {r.trigger_source} · {r.steps_taken} steps
                    {typeof r.duration_ms === "number" ? ` · ${(r.duration_ms / 1000).toFixed(1)}s` : ""}
                    {r.dry_run ? " · dry run" : ""}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={replayingRunId === r.id}
                  onClick={() => onReplayRun(r.id)}
                >
                  {replayingRunId === r.id ? "Replaying..." : "Replay (Dry Run)"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
