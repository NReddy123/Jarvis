import React, { useEffect, useRef, useState } from "react";
import type { ApprovalDecisionPayload } from "../lib/client";
import type { ApprovalRecord, MessageRecord, ThreadRecord } from "../types/jarvis";
import { ApprovalCard } from "./ApprovalCard";
import { MarkdownBody } from "./MarkdownBody";
import { ToolStepCard } from "./ToolStepCard";

interface ThreadChatProps {
  thread: ThreadRecord | null;
  messages: MessageRecord[];
  pendingApprovals: ApprovalRecord[];
  sending: boolean;
  onSendMessage: (threadId: string, content: string, dryRun?: boolean) => Promise<void>;
  onTriggerAgent: (agentId: string, dryRun?: boolean) => Promise<void>;
  onDecideApproval: (approvalId: string, payload: ApprovalDecisionPayload) => Promise<void>;
  splitMode?: boolean;
  isSecondaryPane?: boolean;
  allThreads?: ThreadRecord[];
  onChangeThread?: (threadId: string) => void;
  onToggleSplit?: () => void;
  onCloseSplit?: () => void;
}

export const ThreadChat: React.FC<ThreadChatProps> = ({
  thread,
  messages,
  pendingApprovals,
  sending,
  onSendMessage,
  onTriggerAgent,
  onDecideApproval,
  splitMode = false,
  isSecondaryPane = false,
  allThreads = [],
  onChangeThread,
  onToggleSplit,
  onCloseSplit,
}) => {
  const [draft, setDraft] = useState("");
  const [dryRunMode, setDryRunMode] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, pendingApprovals.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!thread) return;
    const text = draft.trim();
    if (!text || sending) return;
    setDraft("");
    await onSendMessage(thread.id, text, dryRunMode);
  };

  if (!thread) {
    return (
      <div className="chat-pane-inner empty-center">
        <p>Select an agent session on the left to inspect its thread or trigger a run.</p>
      </div>
    );
  }

  return (
    <div className={`chat-pane-inner ${isSecondaryPane ? "secondary-pane" : ""}`}>
      <header className="chat-header">
        <div className="chat-header-title">
          {isSecondaryPane && allThreads.length > 0 && onChangeThread ? (
            <select
              className="split-thread-select"
              value={thread.id}
              onChange={(e) => onChangeThread(e.target.value)}
              aria-label="Select secondary split session"
            >
              {allThreads.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.agent_id})
                </option>
              ))}
            </select>
          ) : (
            <h2>{thread.title}</h2>
          )}
          <span className="muted">
            {thread.agent_id} · {messages.length} items
            {pendingApprovals.length > 0
              ? ` · ${pendingApprovals.length} pending approval`
              : ""}
          </span>
        </div>

        <div className="inline-actions">
          {!isSecondaryPane && onToggleSplit && (
            <button
              type="button"
              className={`btn-ghost btn-xs ${splitMode ? "btn-active-ghost" : ""}`}
              title="Compare two agent sessions side-by-side"
              onClick={onToggleSplit}
            >
              {splitMode ? "Close Split" : "Split View"}
            </button>
          )}
          {isSecondaryPane && onCloseSplit && (
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={onCloseSplit}
            >
              Close
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={sending}
            onClick={() => onTriggerAgent(thread.agent_id, true)}
          >
            Dry Run
          </button>
          <button
            type="button"
            className="btn-primary btn-xs-pad"
            disabled={sending}
            onClick={() => onTriggerAgent(thread.agent_id, false)}
          >
            {sending ? "Running..." : "Run"}
          </button>
        </div>
      </header>

      <div className="message-list">
        {messages.map((m) => {
          if (m.role === "tool") {
            return <ToolStepCard key={m.id} message={m} />;
          }
          return (
            <div key={m.id} className={`msg msg-${m.role}`}>
              <div className="msg-meta">
                <strong>{m.role === "user" ? "You" : thread.title}</strong>
                <span>{new Date(m.created_at).toLocaleTimeString()}</span>
              </div>
              {m.role === "assistant" ? (
                <MarkdownBody content={m.content} />
              ) : (
                <div className="msg-user-text">{m.content}</div>
              )}
            </div>
          );
        })}

        {pendingApprovals.map((approval) => (
          <ApprovalCard
            key={approval.id}
            item={approval}
            variant="inline"
            onDecide={onDecideApproval}
          />
        ))}

        {messages.length === 0 && pendingApprovals.length === 0 && (
          <div className="empty-state-box">
            No activity in this session yet. Click <strong>Run</strong>, try{" "}
            <strong>Dry Run</strong>, or type an instruction below.
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form className="chat-input-row" onSubmit={handleSubmit}>
        <label className="dry-run-toggle" title="Simulate mutating tools without side effects">
          <input
            type="checkbox"
            checked={dryRunMode}
            onChange={(e) => setDryRunMode(e.target.checked)}
          />
          <span>Dry run</span>
        </label>
        <input
          type="text"
          placeholder={`Message ${thread.title}...`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={sending}
        />
        <button type="submit" className="btn-primary" disabled={sending || !draft.trim()}>
          {sending ? "Running..." : "Send"}
        </button>
      </form>
    </div>
  );
};
