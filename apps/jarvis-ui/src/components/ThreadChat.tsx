import React, { useState } from "react";
import type { MessageRecord, ThreadRecord } from "../types/jarvis";

interface ThreadChatProps {
  thread: ThreadRecord | null;
  messages: MessageRecord[];
  sending: boolean;
  onSendMessage: (content: string) => Promise<void>;
}

export const ThreadChat: React.FC<ThreadChatProps> = ({
  thread,
  messages,
  sending,
  onSendMessage,
}) => {
  const [draft, setDraft] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setDraft("");
    await onSendMessage(text);
  };

  if (!thread) {
    return (
      <main className="chat-pane empty-center">
        <p>Select an agent on the left to inspect its thread or trigger a run.</p>
      </main>
    );
  }

  return (
    <main className="chat-pane">
      <header className="chat-header">
        <div>
          <h2>{thread.title}</h2>
          <span className="muted">Agent: {thread.agent_id}</span>
        </div>
        <span className="badge">{thread.status}</span>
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
            No messages yet. Click <strong>Run</strong> in the sidebar or send an instruction below.
          </div>
        )}
      </div>

      <form className="chat-input-row" onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="Reply to agent, approve next steps, or issue an instruction..."
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={sending}
        />
        <button type="submit" className="btn-primary" disabled={sending || !draft.trim()}>
          {sending ? "Running..." : "Send"}
        </button>
      </form>
    </main>
  );
};
