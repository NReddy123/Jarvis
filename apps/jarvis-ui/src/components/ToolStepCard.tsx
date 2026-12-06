import React, { useState } from "react";
import type { MessageRecord } from "../types/jarvis";

interface ToolStepCardProps {
  message: MessageRecord;
}

function summarizeToolOutcome(content: string): { status: "ok" | "err" | "dry"; summary: string } {
  const lower = content.toLowerCase();
  if (lower.includes('"dry_run": true') || lower.includes("[dry-run]")) {
    return { status: "dry", summary: "dry-run simulated" };
  }
  try {
    const parsed = JSON.parse(content) as { ok?: boolean; error?: string; result?: Record<string, unknown> };
    if (parsed.ok === false || parsed.error) {
      return { status: "err", summary: parsed.error ? parsed.error.slice(0, 80) : "failed" };
    }
    if (parsed.result && typeof parsed.result === "object") {
      if ("chained_agents" in parsed.result && Array.isArray(parsed.result.chained_agents)) {
        const chained = parsed.result.chained_agents as string[];
        return {
          status: "ok",
          summary: chained.length > 0 ? `chained → ${chained.join(", ")}` : "event published",
        };
      }
      if ("count" in parsed.result && typeof parsed.result.count === "number") {
        return { status: "ok", summary: `${parsed.result.count} memory matches` };
      }
      if ("saved" in parsed.result && parsed.result.saved) {
        return { status: "ok", summary: `saved ${String(parsed.result.key ?? "memory")}` };
      }
      if ("status" in parsed.result) {
        return { status: "ok", summary: String(parsed.result.status) };
      }
    }
    return { status: "ok", summary: "completed" };
  } catch {
    if (lower.includes("failed:")) return { status: "err", summary: "failed" };
    if (lower.includes("executed successfully")) return { status: "ok", summary: "approved & executed" };
    return { status: "ok", summary: "completed" };
  }
}

export const ToolStepCard: React.FC<ToolStepCardProps> = ({ message }) => {
  const [expanded, setExpanded] = useState(false);
  const outcome = summarizeToolOutcome(message.content);

  return (
    <div className={`tool-step tool-step-${outcome.status}`}>
      <button
        type="button"
        className="tool-step-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
      >
        <span className="tool-step-left">
          <span className="tool-chevron" aria-hidden="true">
            {expanded ? "▾" : "▸"}
          </span>
          <span className="tool-step-name">{message.tool_name ?? "tool_exec"}</span>
          <span className="tool-step-sep" aria-hidden="true">·</span>
          <span className={`tool-step-summary tool-summary-${outcome.status}`}>
            {outcome.summary}
          </span>
        </span>
        <span className="muted">{new Date(message.created_at).toLocaleTimeString()}</span>
      </button>

      {expanded && (
        <div className="tool-step-body">
          {message.tool_args !== undefined && message.tool_args !== null && (
            <div className="tool-step-section">
              <div className="tool-step-label">Input Arguments</div>
              <pre className="json-preview">{JSON.stringify(message.tool_args, null, 2)}</pre>
            </div>
          )}
          <div className="tool-step-section">
            <div className="tool-step-label">Output</div>
            <pre className="json-preview">{message.content}</pre>
          </div>
        </div>
      )}
    </div>
  );
};
