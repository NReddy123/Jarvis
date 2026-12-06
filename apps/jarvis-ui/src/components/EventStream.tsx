import React from "react";
import type { BusEvent, RunRecord } from "../types/jarvis";

interface EventStreamProps {
  events: BusEvent[];
  runs: RunRecord[];
  onReplayRun?: (runId: string) => void;
}

export const EventStream: React.FC<EventStreamProps> = ({
  events,
  runs,
  onReplayRun,
}) => {
  return (
    <section className="panel-section grow">
      <div className="section-label">RECENT RUNS ({runs.length})</div>
      <div className="run-list">
        {runs.slice(0, 6).map((r) => (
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
                className="btn-ghost"
                title="Replay this run in dry-run mode"
                onClick={() => onReplayRun(r.id)}
              >
                Replay
              </button>
            )}
          </div>
        ))}
        {runs.length === 0 && <div className="empty-hint">No runs yet.</div>}
      </div>

      <div className="section-label" style={{ marginTop: 14 }}>
        LIVE EVENT BUS ({events.length})
      </div>
      <div className="event-list">
        {events.slice(0, 30).map((evt) => (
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
      </div>
    </section>
  );
};
