import React, { useState } from "react";
import type { ApprovalDecisionPayload } from "../lib/client";
import type { ApprovalRecord } from "../types/jarvis";

interface ApprovalCardProps {
  item: ApprovalRecord;
  variant?: "inline" | "compact";
  onDecide: (approvalId: string, payload: ApprovalDecisionPayload) => Promise<void>;
  onJumpToThread?: (threadId: string) => void;
}

export const ApprovalCard: React.FC<ApprovalCardProps> = ({
  item,
  variant = "compact",
  onDecide,
  onJumpToThread,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftJson, setDraftJson] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggleEdit = () => {
    if (editing) {
      setEditing(false);
      setJsonError(null);
    } else {
      setDraftJson(JSON.stringify(item.tool_args, null, 2));
      setJsonError(null);
      setEditing(true);
    }
  };

  const handleDecision = async (approved: boolean, remember24h = false) => {
    setJsonError(null);
    let editedArgs: Record<string, unknown> | undefined;

    if (approved && editing) {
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

    setBusy(true);
    try {
      await onDecide(item.id, {
        approved,
        edited_args: editedArgs,
        grant_rule:
          approved && remember24h
            ? { scope: "agent_tool", ttl_hours: 24 }
            : { scope: "once" },
      });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const isBubbled = Boolean(item.parent_thread_id && item.parent_thread_id !== item.thread_id);

  return (
    <div className={`approval-card ${variant === "inline" ? "approval-card-inline" : ""}`}>
      <div className="approval-header">
        <div className="inline-actions">
          <span className="approval-kicker">
            {isBubbled ? "SUB-AGENT APPROVAL REQUIRED" : "APPROVAL REQUIRED"}
          </span>
          <span className="tool-tag">{item.tool_name}</span>
          {isBubbled && <span className="approval-delegated-via">via {item.agent_id}</span>}
        </div>
        <div className="inline-actions">
          {onJumpToThread && (
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => onJumpToThread(item.thread_id)}
            >
              {item.agent_id} ↗
            </button>
          )}
          {!onJumpToThread && !isBubbled && <span className="muted">{item.agent_id}</span>}
          <button type="button" className="btn-ghost btn-xs" onClick={toggleEdit}>
            {editing ? "Cancel Edit" : "Edit JSON"}
          </button>
        </div>
      </div>

      <p className="approval-reason">{item.reason}</p>

      {editing ? (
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
        <pre className="json-preview">{JSON.stringify(item.tool_args, null, 2)}</pre>
      )}

      <div className="btn-row">
        <button
          type="button"
          className="btn-approve"
          disabled={busy}
          onClick={() => handleDecision(true, false)}
        >
          {busy ? "Executing..." : editing ? "Save & Approve" : "Approve"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => handleDecision(true, true)}
        >
          Approve & Allow 24h
        </button>
        <button
          type="button"
          className="btn-reject"
          disabled={busy}
          onClick={() => handleDecision(false, false)}
        >
          Reject
        </button>
      </div>
    </div>
  );
};
