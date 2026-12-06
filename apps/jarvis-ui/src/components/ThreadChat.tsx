import React, { useState } from "react";
import type { MessageRecord, ThreadRecord } from "../types/jarvis";

interface ThreadChatProps {
  thread: ThreadRecord | null;
  messages: MessageRecord[];
  sending: boolean;
  onSendMessage: (content: string, dryRun?: boolean) => Promise<void>;
  onTriggerAgent: (agentId: string, dryRun?: boolean) => Promise<void>;
}

export const ThreadChat: React.FC<ThreadChatProps> = ({
  thread,
  messages,
  sending,
  onSendMessage,
  onTriggerAgent,
}) => {
  const [draft, setDraft] = useState("");
  const [dryRunMode, setDryRunMode] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft("");
    await onSendMessage(text, dryRunMode);
  };

  if (!thread) {
    return (
      <div className="chat-pane-inner empty-center">
        <p>Select an agent on the left to inspect its thread or trigger a run.</p>
      </div>
    );
  }

  return (
    <div className="chat-pane-inner">
      <header className="chat-header">
        <div>
          <h2>{thread.title}</h2>
          <span className="muted">
            Agent: {thread.agent_id} · {thread.status}
          </span>
        </div>
        <div className="inline-actions">
          <button
            type="button"
            className="btn-ghost"
            disabled={sending}
            onClick={() => onTriggerAgent(thread.agent_id, true)}
          >
            Dry Run
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={sending}
            onClick={() => onTriggerAgent(thread.agent_id, false)}
          >
            {sending ? "Running..." : "Run Agent"}
          </button>
        </div>
      </header>

      <div className="message-list">
        {messages.map((m) => (
          <div key={m.id} className={`msg msg-${m.role}`}>
            <div className="msg-meta">
              <strong>{m.role === "tool" ? `tool:${m.tool_name ?? "exec"}` : m.role}</strong>
              <span>{new Date(m.created_at).toLocaleTimeString()}</span>
            </div>
            <pre className="msg-body">{m.content}</pre>
          </div>
        ))}
        {messages.length === 0 && (
          <div className="empty-hint">
            No messages yet. Click <strong>Run Agent</strong>, try <strong>Dry Run</strong>, or send an instruction below.
          </div>
        )}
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
          placeholder="Reply to agent, confirm an action, or issue an instruction..."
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
