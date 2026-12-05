import React from "react";
import type { BusEvent, RunRecord } from "../types/jarvis";

interface EventStreamProps {
  events: BusEvent[];
  runs: RunRecord[];
}

export const EventStream: React.FC<EventStreamProps> = ({ events, runs }) => {
  return (
    <section className="panel-section grow">
      <div className="section-label">RECENT RUNS ({runs.length})</div>
      <div className="run-list">
        {runs.slice(0, 6).map((r) => (
          <div key={r.id} className="run-row">
            <span className={`status-pill status-${r.status}`}>{r.status}</span>
            <span className="run-agent">{r.agent_id}</span>
            <span className="muted">
              {r.trigger_source} · {r.steps_taken} steps
            </span>
          </div>
        ))}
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
