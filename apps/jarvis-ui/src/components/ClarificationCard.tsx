import React, { useState } from "react";
import type { ClarificationRecord } from "../types/jarvis";

interface ClarificationCardProps {
  item: ClarificationRecord;
  onAnswer: (
    clarificationId: string,
    payload: { answer?: string; remember?: boolean; dismissed?: boolean }
  ) => Promise<void>;
  onJumpToThread?: (threadId: string) => void;
}

export const ClarificationCard: React.FC<ClarificationCardProps> = ({
  item,
  onAnswer,
  onJumpToThread,
}) => {
  const [customReply, setCustomReply] = useState("");
  const [remember, setRemember] = useState(Boolean(item.remember_key));
  const [submitting, setSubmitting] = useState(false);

  const isBubbled = Boolean(item.parent_thread_id && item.parent_thread_id !== item.thread_id);

  const submitValue = async (answerText: string) => {
    const trimmed = answerText.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onAnswer(item.id, { answer: trimmed, remember });
      setCustomReply("");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onAnswer(item.id, { dismissed: true });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="clarification-card" role="region" aria-label={`Question from ${item.agent_name}`}>
      <div className="clarification-header">
        <div className="clarification-meta">
          <span className="clarification-kicker">Input needed</span>
          <span aria-hidden="true">·</span>
          <span className="muted">
            {isBubbled ? `via ${item.agent_name}` : item.agent_name}
          </span>
        </div>

        <div className="inline-actions">
          {isBubbled && onJumpToThread && (
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => onJumpToThread(item.thread_id)}
            >
              {item.agent_id} ↗
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={submitting}
            onClick={() => void handleDismiss()}
          >
            Skip
          </button>
        </div>
      </div>

      <p className="clarification-question">{item.question}</p>
      {item.context && <p className="clarification-context">{item.context}</p>}

      {item.options.length > 0 && (
        <div className="clarification-options">
          {item.options.map((opt) => (
            <button
              key={opt}
              type="button"
              className="clarification-option-btn"
              disabled={submitting}
              onClick={() => void submitValue(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      )}

      <form
        className="clarification-reply-row"
        onSubmit={(e) => {
          e.preventDefault();
          void submitValue(customReply);
        }}
      >
        <input
          type="text"
          value={customReply}
          onChange={(e) => setCustomReply(e.target.value)}
          placeholder="Or type a custom answer..."
          disabled={submitting}
        />
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting || !customReply.trim()}
        >
          {submitting ? "Resuming..." : "Reply"}
        </button>
      </form>

      <label className="clarification-remember">
        <input
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
          disabled={submitting}
        />
        <span>Remember my preference for future runs</span>
      </label>
    </div>
  );
};
