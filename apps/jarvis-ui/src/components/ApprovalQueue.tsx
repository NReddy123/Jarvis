import React, { useState } from "react";
import type { ApprovalDecisionPayload } from "../lib/client";
import type { ApprovalRecord, StandingRule } from "../types/jarvis";

interface ApprovalQueueProps {
  approvals: ApprovalRecord[];
  rules: StandingRule[];
  onDecide: (approvalId: string, payload: ApprovalDecisionPayload) => Promise<void>;
  onRevokeRule: (ruleId: string) => Promise<void>;
}

export const ApprovalQueue: React.FC<ApprovalQueueProps> = ({
  approvals,
  rules,
  onDecide,
  onRevokeRule,
}) => {
  const pending = approvals.filter((a) => a.status === "pending");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftJson, setDraftJson] = useState<string>("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const startEdit = (item: ApprovalRecord) => {
    setEditingId(item.id);
    setDraftJson(JSON.stringify(item.tool_args, null, 2));
    setJsonError(null);
  };

  const handleDecision = async (
    item: ApprovalRecord,
    approved: boolean,
    remember24h = false
  ) => {
    setJsonError(null);
    let editedArgs: Record<string, unknown> | undefined;

    if (approved && editingId === item.id) {
      try {
        const parsed = JSON.parse(draftJson) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setJsonError("Tool arguments must be a JSON object.");
          return;
        }
        editedArgs = parsed as Record<string, unknown>;
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : "Invalid JSON");
        return;
      }
    }

    setSubmittingId(item.id);
    try {
      await onDecide(item.id, {
        approved,
        edited_args: editedArgs,
        grant_rule:
          approved && remember24h
            ? { scope: "agent_tool", ttl_hours: 24 }
            : { scope: "once" },
      });
      if (editingId === item.id) {
        setEditingId(null);
        setDraftJson("");
      }
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <section className="panel-section">
      <div className="section-label">APPROVAL QUEUE ({pending.length})</div>
      {pending.length === 0 ? (
        <div className="empty-hint">No gated actions awaiting approval.</div>
      ) : (
        <div className="stack">
          {pending.map((item) => {
            const isEditing = editingId === item.id;
            const busy = submittingId === item.id;
            return (
              <div key={item.id} className="approval-card">
                <div className="approval-header">
                  <span className="tool-tag">{item.tool_name}</span>
                  <div className="inline-actions">
                    <span className="muted">{item.agent_id}</span>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(item))}
                    >
                      {isEditing ? "Cancel Edit" : "Edit JSON"}
                    </button>
                  </div>
                </div>
                <p className="approval-reason">{item.reason}</p>

                {isEditing ? (
                  <>
                    <textarea
                      className="approval-json-editor"
                      value={draftJson}
                      onChange={(e) => setDraftJson(e.target.value)}
                      spellCheck={false}
                    />
                    {jsonError && <div className="error-inline">{jsonError}</div>}
                  </>
                ) : (
                  <pre className="json-preview">
                    {JSON.stringify(item.tool_args, null, 2)}
                  </pre>
                )}

                <div className="btn-row">
                  <button
                    type="button"
                    className="btn-approve"
                    disabled={busy}
                    onClick={() => handleDecision(item, true, false)}
                  >
                    {busy ? "Running..." : isEditing ? "Save & Approve" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="btn-reject"
                    disabled={busy}
                    onClick={() => handleDecision(item, false, false)}
                  >
                    Reject
                  </button>
                </div>
                <button
                  type="button"
                  className="btn-rule-grant"
                  disabled={busy}
                  onClick={() => handleDecision(item, true, true)}
                >
                  Approve & auto-allow for 24h
                </button>
              </div>
            );
          })}
        </div>
      )}

      {rules.length > 0 && (
        <div className="rules-block">
          <div className="section-label">STANDING RULES ({rules.length})</div>
          <div className="stack">
            {rules.map((r) => (
              <div key={r.id} className="rule-row">
                <div>
                  <div className="tool-tag">{r.tool_name}</div>
                  <div className="muted">
                    {r.agent_id} · expires {new Date(r.expires_at).toLocaleTimeString()}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onRevokeRule(r.id)}
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
