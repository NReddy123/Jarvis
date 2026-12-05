import React from "react";
import type { ApprovalRecord } from "../types/jarvis";

interface ApprovalQueueProps {
  approvals: ApprovalRecord[];
  onDecide: (approvalId: string, approved: boolean) => Promise<void>;
}

export const ApprovalQueue: React.FC<ApprovalQueueProps> = ({ approvals, onDecide }) => {
  const pending = approvals.filter((a) => a.status === "pending");

  return (
    <section className="panel-section">
      <div className="section-label">APPROVAL QUEUE ({pending.length})</div>
      {pending.length === 0 ? (
        <div className="empty-hint">No gated actions awaiting approval.</div>
      ) : (
        <div className="stack">
          {pending.map((item) => (
            <div key={item.id} className="approval-card">
              <div className="approval-header">
                <span className="tool-tag">{item.tool_name}</span>
                <span className="muted">{item.agent_id}</span>
              </div>
              <p className="approval-reason">{item.reason}</p>
              <pre className="json-preview">
                {JSON.stringify(item.tool_args, null, 2)}
              </pre>
              <div className="btn-row">
                <button
                  className="btn-approve"
                  onClick={() => onDecide(item.id, true)}
                >
                  Approve
                </button>
                <button
                  className="btn-reject"
                  onClick={() => onDecide(item.id, false)}
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
