import React, { useEffect, useMemo, useState } from "react";
import type { A2ATaskRecord, A2ATaskState, BusEvent, RunRecord } from "../types/jarvis";

interface LiveActivityCardProps {
  activeRun: RunRecord;
  agentTitle: string;
  tasks: A2ATaskRecord[];
  threadEvents: BusEvent[];
  cancelling: boolean;
  onCancel: (runId: string) => void;
  onOpenThread?: (threadId: string) => void;
}

function formatStateLabel(state: A2ATaskState): string {
  switch (state) {
    case "submitted":
      return "queued";
    case "working":
      return "working";
    case "input-required":
      return "approval required";
    case "completed":
      return "completed";
    case "canceled":
      return "stopped";
    case "failed":
      return "failed";
  }
}

function stepGlyph(status: "running" | "ok" | "err" | "waiting"): string {
  switch (status) {
    case "running":
      return "⟳";
    case "ok":
      return "✓";
    case "waiting":
      return "⏸";
    case "err":
      return "✕";
  }
}

export const LiveActivityCard: React.FC<LiveActivityCardProps> = ({
  activeRun,
  agentTitle,
  tasks,
  threadEvents,
  cancelling,
  onCancel,
  onOpenThread,
}) => {
  const [elapsedMs, setElapsedMs] = useState(() =>
    Math.max(0, Date.now() - Date.parse(activeRun.started_at))
  );
  const [stopArmed, setStopArmed] = useState(false);

  useEffect(() => {
    setStopArmed(false);
    const guardTimer = window.setTimeout(() => setStopArmed(true), 650);
    return () => window.clearTimeout(guardTimer);
  }, [activeRun.id]);

  useEffect(() => {
    const startMs = Date.parse(activeRun.started_at);
    const update = () => setElapsedMs(Math.max(0, Date.now() - startMs));
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [activeRun.id, activeRun.started_at]);

  const correlatedTasks = useMemo(
    () =>
      tasks
        .filter(
          (t) =>
            t.correlation_id === activeRun.correlation_id &&
            t.child_run_id !== activeRun.id
        )
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [tasks, activeRun.correlation_id, activeRun.id]
  );

  const directToolSteps = useMemo(() => {
    if (correlatedTasks.length > 0) return [];
    const relevant = threadEvents
      .filter(
        (e) =>
          e.run_id === activeRun.id &&
          (e.kind === "tool_call_started" || e.kind === "tool_call_completed")
      )
      .slice()
      .reverse();

    const byTool = new Map<string, { id: string; tool: string; status: "running" | "ok" | "err" }>();
    for (const evt of relevant) {
      const payload = (evt.payload ?? {}) as { tool?: string; ok?: boolean };
      const toolName = payload.tool || "tool";
      if (evt.kind === "tool_call_started") {
        byTool.set(`${toolName}-${evt.id}`, {
          id: evt.id,
          tool: toolName,
          status: "running",
        });
      } else if (evt.kind === "tool_call_completed") {
        // mark latest matching running entry completed
        const entries = Array.from(byTool.entries()).reverse();
        const match = entries.find(([, val]) => val.tool === toolName && val.status === "running");
        if (match) {
          match[1].status = payload.ok === false ? "err" : "ok";
        } else {
          byTool.set(`${toolName}-${evt.id}`, {
            id: evt.id,
            tool: toolName,
            status: payload.ok === false ? "err" : "ok",
          });
        }
      }
    }
    return Array.from(byTool.values()).slice(-6);
  }, [correlatedTasks.length, threadEvents, activeRun.id]);

  const elapsedLabel = `${(elapsedMs / 1000).toFixed(1)}s`;
  const activeSubCount = correlatedTasks.filter(
    (t) => t.state === "submitted" || t.state === "working"
  ).length;

  const headline =
    correlatedTasks.length > 0
      ? activeSubCount > 1
        ? `${agentTitle} orchestrating ${activeSubCount} specialists in parallel`
        : activeSubCount === 1
          ? `${agentTitle} coordinating specialist execution`
          : `${agentTitle} synthesizing specialist results`
      : `${agentTitle} is working`;

  return (
    <div className="live-activity-card" role="status" aria-live="polite">
      <div className="live-activity-header">
        <div className="live-activity-title-row">
          <span className="live-pulse-dot" aria-hidden="true" />
          <div className="live-activity-titles">
            <strong className="live-activity-headline">{headline}</strong>
            <span className="muted">
              {correlatedTasks.length > 0 ? "a2a/1.0 · " : ""}
              {elapsedLabel}
              {activeRun.dry_run ? " · dry-run" : ""}
              {correlatedTasks.length > 0
                ? ` · ${correlatedTasks.length} sub-agent${correlatedTasks.length > 1 ? "s" : ""}`
                : ""}
            </span>
          </div>
        </div>

        <button
          type="button"
          className="btn-stop btn-xs"
          disabled={cancelling || !stopArmed}
          onClick={() => onCancel(activeRun.id)}
          title="Stop this run and all active sub-agents immediately"
        >
          {cancelling ? "Stopping..." : "■ Stop"}
        </button>
      </div>

      {correlatedTasks.length > 0 && (
        <div className="a2a-tree">
          {correlatedTasks.map((task) => (
            <div key={task.id} className={`a2a-node a2a-state-${task.state}`}>
              <div className="a2a-node-head">
                <div className="a2a-node-title">
                  <span className="a2a-branch" aria-hidden="true">
                    ↳
                  </span>
                  <strong>{task.to_agent_name}</strong>
                  <span className={`a2a-state-label a2a-label-${task.state}`}>
                    {formatStateLabel(task.state)}
                  </span>
                </div>
                {onOpenThread && (
                  <button
                    type="button"
                    className="btn-ghost btn-xs"
                    onClick={() => onOpenThread(task.target_thread_id)}
                    title={`Inspect ${task.to_agent_name} thread`}
                  >
                    Thread ↗
                  </button>
                )}
              </div>

              {task.status_message && (
                <div className="a2a-node-status">{task.status_message}</div>
              )}

              {task.steps.length > 0 && (
                <div className="a2a-step-list">
                  {task.steps.slice(-5).map((step) => (
                    <div key={step.id} className={`a2a-step-row a2a-step-${step.status}`}>
                      <span className="a2a-step-glyph" aria-hidden="true">
                        {stepGlyph(step.status)}
                      </span>
                      <span className="a2a-step-label">{step.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {correlatedTasks.length === 0 && directToolSteps.length > 0 && (
        <div className="a2a-step-list live-direct-steps">
          {directToolSteps.map((step) => (
            <div key={step.id} className={`a2a-step-row a2a-step-${step.status}`}>
              <span className="a2a-step-glyph" aria-hidden="true">
                {stepGlyph(step.status)}
              </span>
              <span className="a2a-step-label">
                {step.status === "running" ? `Calling ${step.tool}` : `Completed ${step.tool}`}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
