import React, { useState } from "react";
import type { BusEvent, RunRecord } from "../types/jarvis";

interface EventStreamProps {
  events: BusEvent[];
  runs: RunRecord[];
  activeThreadId: string | null;
  activeAgentId: string | null;
  onReplayRun?: (runId: string) => void;
}

export const EventStream: React.FC<EventStreamProps> = ({
  events,
  runs,
  activeThreadId,
  activeAgentId,
  onReplayRun,
}) => {
  const [scope, setScope] = useState<"active" | "all">("active");

  const filteredRuns =
    scope === "active" && activeThreadId
      ? runs.filter((r) => r.thread_id === activeThreadId || r.agent_id === activeAgentId)
      : runs;

  const filteredEvents =
    scope === "active" && activeThreadId
      ? events.filter((e) => e.thread_id === activeThreadId || e.agent_id === activeAgentId)
      : events;

  return (
    <section className="panel-section grow">
      <div className="inspector-scope-row">
        <div className="section-label" style={{ marginBottom: 0 }}>
          INSPECTOR
        </div>
        <div className="segmented-mini" role="group" aria-label="Inspector scope">
          <button
            type="button"
            className={`seg-btn ${scope === "active" ? "active" : ""}`}
            onClick={() => setScope("active")}
          >
            This Session
          </button>
          <button
            type="button"
            className={`seg-btn ${scope === "all" ? "active" : ""}`}
            onClick={() => setScope("all")}
          >
            All ({runs.length})
          </button>
        </div>
      </div>

      <div className="section-label" style={{ marginTop: 10 }}>
        RUNS ({filteredRuns.length})
      </div>
      <div className="run-list">
        {filteredRuns.slice(0, 6).map((r) => (
          <div key={r.id} className="run-row">
            <div className="run-row-info">
              <div className="run-row-top">
                <span className="run-agent">{r.agent_id}</span>
                <span className={`status-text status-text-${r.status}`}>{r.status}</span>
              </div>
              <div className="muted">
                {r.trigger_source} · {r.steps_taken} steps
                {typeof r.hop_count === "number" && r.hop_count > 0 ? ` · hop ${r.hop_count}` : ""}
                {r.dry_run ? " · dry" : ""}
              </div>
            </div>
            {onReplayRun && (
              <button
                type="button"
                className="btn-ghost btn-xs"
                title="Replay this run in dry-run mode"
                onClick={() => onReplayRun(r.id)}
              >
                Replay
              </button>
            )}
          </div>
        ))}
        {filteredRuns.length === 0 && (
          <div className="empty-hint">
            {scope === "active" ? "No runs in this session yet." : "No runs yet."}
          </div>
        )}
      </div>

      <div className="section-label" style={{ marginTop: 14 }}>
        LIVE EVENT BUS ({filteredEvents.length})
      </div>
      <div className="event-list">
        {filteredEvents.slice(0, 30).map((evt) => (
          <div key={evt.id} className="event-row">
            <div className="event-top">
              <span className="event-topic">{evt.topic}</span>
              <span className="muted">hop {evt.correlation.hop_count}</span>
            </div>
            <div className="event-sub">
              <span>{evt.kind}</span>
              <span>{new Date(evt.created_at).toLocaleTimeString()}</span>
            </div>
          </div>
        ))}
        {filteredEvents.length === 0 && (
          <div className="empty-hint">No events in this scope yet.</div>
        )}
      </div>
    </section>
  );
};
