import React, { useState } from "react";
import { jarvisClient } from "../lib/client";
import type { AgentSummary, MemoryRecord, MemorySearchMatch } from "../types/jarvis";

interface MemoryPanelProps {
  agents: AgentSummary[];
  memories: MemoryRecord[];
  onRefresh: () => Promise<void>;
}

export const MemoryPanel: React.FC<MemoryPanelProps> = ({
  agents,
  memories,
  onRefresh,
}) => {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MemorySearchMatch[] | null>(null);

  const [scope, setScope] = useState("workspace");
  const [keyInput, setKeyInput] = useState("");
  const [valueInput, setValueInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || searching) return;
    setSearching(true);
    setError(null);
    try {
      const res = await jarvisClient.searchMemory(query.trim());
      setSearchResults(res.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim() || !valueInput.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await jarvisClient.saveMemory(scope, keyInput.trim(), valueInput.trim());
      setKeyInput("");
      setValueInput("");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    await jarvisClient.deleteMemory(id);
    if (searchResults) {
      setSearchResults(searchResults.filter((m) => m.entry.id !== id));
    }
    await onRefresh();
  };

  return (
    <div className="workspace-view">
      <div className="view-header">
        <div>
          <h2>Semantic Cross-Agent Memory</h2>
          <p className="muted">
            Facts indexed with Gemini embeddings (<code>gemini-embedding-2</code>) so every agent and the Daily Briefing recall context across threads.
          </p>
        </div>
      </div>

      <form className="studio-generator" onSubmit={handleSearch}>
        <input
          type="text"
          placeholder="Search semantic memory (e.g., timesheet status, PR security blockers, team rules)..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={searching || !query.trim()}>
          {searching ? "Searching..." : "Semantic Search"}
        </button>
        {searchResults && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setSearchResults(null);
              setQuery("");
            }}
          >
            Clear
          </button>
        )}
      </form>

      {error && <div className="feedback-banner feedback-err">{error}</div>}

      {searchResults && (
        <section className="memory-section">
          <div className="section-label">
            SEMANTIC MATCHES ({searchResults.length})
          </div>
          {searchResults.length === 0 ? (
            <div className="empty-hint">No matching memories found yet.</div>
          ) : (
            <div className="memory-grid">
              {searchResults.map((match) => (
                <div key={match.entry.id} className="memory-card">
                  <div className="memory-card-top">
                    <strong>{match.entry.key}</strong>
                    <span className="muted">
                      score {(match.score * 100).toFixed(1)}% · {match.mode}
                    </span>
                  </div>
                  <div className="meta-line">
                    <span>scope: {match.entry.scope}</span>
                    <span>·</span>
                    <span>{new Date(match.entry.updated_at).toLocaleString()}</span>
                  </div>
                  <p className="memory-value">{match.entry.value}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <form className="memory-add-form" onSubmit={handleSave}>
        <div className="section-label">ADD CROSS-AGENT FACT</div>
        <div className="memory-form-row">
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="workspace">workspace (shared)</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.id}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Key (e.g., review_policy)"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
          />
          <input
            type="text"
            placeholder="Value (e.g., All PRs touching auth require security-triage sign-off)"
            value={valueInput}
            onChange={(e) => setValueInput(e.target.value)}
            className="grow-input"
          />
          <button
            type="submit"
            className="btn-secondary"
            disabled={saving || !keyInput.trim() || !valueInput.trim()}
          >
            {saving ? "Indexing..." : "Save & Embed"}
          </button>
        </div>
      </form>

      <section className="memory-section">
        <div className="section-label">ALL STORED MEMORIES ({memories.length})</div>
        {memories.length === 0 ? (
          <div className="empty-state-box">
            No memories saved yet. Add a fact above or run an agent that uses <code>memory_write</code>.
          </div>
        ) : (
          <div className="memory-grid">
            {memories.map((m) => (
              <div key={m.id} className="memory-card">
                <div className="memory-card-top">
                  <strong>{m.key}</strong>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => handleDelete(m.id)}
                  >
                    Remove
                  </button>
                </div>
                <div className="meta-line">
                  <span>scope: {m.scope}</span>
                  <span>·</span>
                  <span>
                    {m.embedding_model
                      ? `${m.embedding_model} (${m.embedding_dims ?? 0}d)`
                      : "lexical index"}
                  </span>
                </div>
                <p className="memory-value">{m.value}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
