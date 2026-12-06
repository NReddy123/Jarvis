import React, { useCallback, useEffect, useState } from "react";
import { ActivityRail, type WorkspaceTab } from "./components/ActivityRail";
import { AgentStudio } from "./components/AgentStudio";
import { ApprovalQueue } from "./components/ApprovalQueue";
import { CommandPalette } from "./components/CommandPalette";
import { EventStream } from "./components/EventStream";
import { IntegrationsPanel } from "./components/IntegrationsPanel";
import { MemoryPanel } from "./components/MemoryPanel";
import { Sidebar } from "./components/Sidebar";
import { ThreadChat } from "./components/ThreadChat";
import { TraceGraph } from "./components/TraceGraph";
import { jarvisClient, type ApprovalDecisionPayload } from "./lib/client";
import type {
  AgentSummary,
  ApprovalRecord,
  BusEvent,
  CorrelationTrace,
  EvaluatorMetrics,
  McpIntegration,
  MemoryRecord,
  MessageRecord,
  RunRecord,
  StandingRule,
  ThreadRecord,
} from "./types/jarvis";

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("chat");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [splitMode, setSplitMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [connected, setConnected] = useState(false);
  const [providerName, setProviderName] = useState("...");
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [secondaryThreadId, setSecondaryThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [secondaryMessages, setSecondaryMessages] = useState<MessageRecord[]>([]);

  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [rules, setRules] = useState<StandingRule[]>([]);
  const [events, setEvents] = useState<BusEvent[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [traces, setTraces] = useState<CorrelationTrace[]>([]);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [integrations, setIntegrations] = useState<McpIntegration[]>([]);
  const [metrics, setMetrics] = useState<EvaluatorMetrics | null>(null);
  const [sending, setSending] = useState(false);
  const [replayingRunId, setReplayingRunId] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [
        health,
        agentList,
        threadList,
        approvalList,
        ruleList,
        eventList,
        runList,
        traceList,
        memoryList,
        mcpList,
        metricsData,
      ] = await Promise.all([
        jarvisClient.health(),
        jarvisClient.listAgents(),
        jarvisClient.listThreads(),
        jarvisClient.listApprovals(false),
        jarvisClient.listStandingRules(),
        jarvisClient.listEvents(),
        jarvisClient.listRuns(),
        jarvisClient.listTraces(),
        jarvisClient.listMemory(),
        jarvisClient.listMcpIntegrations(),
        jarvisClient.getMetrics(),
      ]);
      setProviderName(health.default_provider);
      setAgents(agentList);
      setThreads(threadList);
      setApprovals(approvalList);
      setRules(ruleList);
      setEvents(eventList);
      setRuns(runList);
      setTraces(traceList);
      setMemories(memoryList);
      setIntegrations(mcpList);
      setMetrics(metricsData);
      setSelectedThreadId((prev) => prev ?? threadList[0]?.id ?? null);
      setSecondaryThreadId((prev) => {
        if (prev && threadList.some((t) => t.id === prev)) return prev;
        return threadList[1]?.id ?? threadList[0]?.id ?? null;
      });
    } catch {
      setConnected(false);
    }
  }, []);

  const refreshMessages = useCallback(async (threadId: string | null, isSecondary = false) => {
    if (!threadId) {
      if (isSecondary) setSecondaryMessages([]);
      else setMessages([]);
      return;
    }
    try {
      const list = await jarvisClient.listMessages(threadId);
      if (isSecondary) setSecondaryMessages(list);
      else setMessages(list);
    } catch {
      // ignore transient network errors
    }
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+K (Command Palette), Cmd/Ctrl+\ (Inspector)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setInspectorOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    void refreshAll();
    const disconnect = jarvisClient.connectEventStream(
      (evt) => {
        setEvents((prev) => [evt, ...prev].slice(0, 100));
        void refreshAll();
      },
      (isConnected) => {
        setConnected(isConnected);
        if (isConnected) {
          void refreshAll();
        }
      }
    );
    return disconnect;
  }, [refreshAll]);

  useEffect(() => {
    void refreshMessages(selectedThreadId, false);
  }, [selectedThreadId, events.length, refreshMessages]);

  useEffect(() => {
    if (splitMode) {
      void refreshMessages(secondaryThreadId, true);
    }
  }, [splitMode, secondaryThreadId, events.length, refreshMessages]);

  const handleSelectThread = (threadId: string) => {
    setSelectedThreadId(threadId);
    setActiveTab("chat");
  };

  const handleTriggerAgent = async (agentId: string, dryRun = false) => {
    setSending(true);
    try {
      const run = await jarvisClient.triggerAgent(agentId, undefined, undefined, dryRun);
      setSelectedThreadId(run.thread_id);
      setActiveTab("chat");
      await refreshAll();
      await refreshMessages(run.thread_id, false);
    } finally {
      setSending(false);
    }
  };

  const handleSendMessage = async (threadId: string, content: string, dryRun = false) => {
    setSending(true);
    try {
      await jarvisClient.postMessage(threadId, content, dryRun);
      await refreshAll();
      await refreshMessages(selectedThreadId, false);
      if (splitMode && secondaryThreadId) {
        await refreshMessages(secondaryThreadId, true);
      }
    } finally {
      setSending(false);
    }
  };

  const handleDecideApproval = async (
    approvalId: string,
    payload: ApprovalDecisionPayload
  ) => {
    await jarvisClient.decideApproval(approvalId, payload);
    await refreshAll();
    await refreshMessages(selectedThreadId, false);
    if (splitMode && secondaryThreadId) {
      await refreshMessages(secondaryThreadId, true);
    }
  };

  const handleRevokeRule = async (ruleId: string) => {
    await jarvisClient.revokeStandingRule(ruleId);
    await refreshAll();
  };

  const handleReplayRun = async (runId: string) => {
    setReplayingRunId(runId);
    try {
      const replayed = await jarvisClient.replayRun(runId, true);
      setSelectedThreadId(replayed.thread_id);
      await refreshAll();
      await refreshMessages(replayed.thread_id, false);
    } finally {
      setReplayingRunId(null);
    }
  };

  const handleStudioSaved = async (savedAgentId: string) => {
    await refreshAll();
    if (savedAgentId) {
      const updatedThreads = await jarvisClient.listThreads();
      const matched = updatedThreads.find((t) => t.agent_id === savedAgentId);
      if (matched) setSelectedThreadId(matched.id);
    }
  };

  const handleToggleSplit = () => {
    setSplitMode((prev) => {
      const next = !prev;
      if (next) {
        setActiveTab("chat");
        if (!secondaryThreadId || secondaryThreadId === selectedThreadId) {
          const alt = threads.find((t) => t.id !== selectedThreadId) ?? threads[0];
          if (alt) setSecondaryThreadId(alt.id);
        }
      }
      return next;
    });
  };

  const selectedThread = threads.find((t) => t.id === selectedThreadId) ?? null;
  const secondaryThread = threads.find((t) => t.id === secondaryThreadId) ?? null;
  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const primaryPending = pendingApprovals.filter((a) => a.thread_id === selectedThreadId);
  const secondaryPending = pendingApprovals.filter((a) => a.thread_id === secondaryThreadId);

  return (
    <div
      className={`shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${
        inspectorOpen ? "" : "inspector-collapsed"
      }`}
    >
      <ActivityRail
        activeTab={activeTab}
        pendingApprovalCount={pendingApprovals.length}
        inspectorOpen={inspectorOpen}
        sidebarOpen={sidebarOpen}
        onSelectTab={setActiveTab}
        onOpenPalette={() => setPaletteOpen(true)}
        onToggleInspector={() => setInspectorOpen((prev) => !prev)}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
      />

      {sidebarOpen && (
        <Sidebar
          agents={agents}
          threads={threads}
          runs={runs}
          approvals={approvals}
          selectedThreadId={selectedThreadId}
          connected={connected}
          providerName={providerName}
          onSelectThread={handleSelectThread}
          onTriggerAgent={handleTriggerAgent}
          onOpenStudio={() => setActiveTab("studio")}
          onOpenPalette={() => setPaletteOpen(true)}
        />
      )}

      <main className="center-column">
        <div className="workspace-body">
          {activeTab === "chat" && (
            <div className={`threads-stage ${splitMode ? "split-active" : ""}`}>
              <ThreadChat
                thread={selectedThread}
                messages={messages}
                pendingApprovals={primaryPending}
                sending={sending}
                onSendMessage={handleSendMessage}
                onTriggerAgent={handleTriggerAgent}
                onDecideApproval={handleDecideApproval}
                splitMode={splitMode}
                onToggleSplit={handleToggleSplit}
              />
              {splitMode && (
                <ThreadChat
                  thread={secondaryThread}
                  messages={secondaryMessages}
                  pendingApprovals={secondaryPending}
                  sending={sending}
                  onSendMessage={handleSendMessage}
                  onTriggerAgent={handleTriggerAgent}
                  onDecideApproval={handleDecideApproval}
                  isSecondaryPane
                  allThreads={threads}
                  onChangeThread={setSecondaryThreadId}
                  onCloseSplit={() => setSplitMode(false)}
                />
              )}
            </div>
          )}

          {activeTab === "approvals" && (
            <ApprovalQueue
              approvals={approvals}
              rules={rules}
              fullPage
              onDecide={handleDecideApproval}
              onRevokeRule={handleRevokeRule}
              onOpenThread={handleSelectThread}
            />
          )}

          {activeTab === "traces" && (
            <TraceGraph
              traces={traces}
              replayingRunId={replayingRunId}
              onReplayRun={handleReplayRun}
              onOpenThread={handleSelectThread}
            />
          )}

          {activeTab === "studio" && (
            <AgentStudio
              agents={agents}
              onSaved={handleStudioSaved}
              onOpenThread={handleSelectThread}
            />
          )}

          {activeTab === "memory" && (
            <MemoryPanel
              agents={agents}
              memories={memories}
              onRefresh={refreshAll}
            />
          )}

          {activeTab === "integrations" && (
            <IntegrationsPanel
              integrations={integrations}
              metrics={metrics}
              runs={runs}
              replayingRunId={replayingRunId}
              onRefresh={refreshAll}
              onReplayRun={handleReplayRun}
            />
          )}
        </div>
      </main>

      {inspectorOpen && (
        <aside className="right-panel">
          <div className="inspector-header">
            <span className="section-label" style={{ marginBottom: 0 }}>
              TRIAGE & TELEMETRY
            </span>
            <button
              type="button"
              className="btn-ghost btn-xs"
              title="Collapse Inspector (Cmd/Ctrl + \)"
              onClick={() => setInspectorOpen(false)}
            >
              Hide
            </button>
          </div>
          <ApprovalQueue
            approvals={approvals}
            rules={rules}
            onDecide={handleDecideApproval}
            onRevokeRule={handleRevokeRule}
            onOpenThread={handleSelectThread}
          />
          <EventStream
            events={events}
            runs={runs}
            activeThreadId={selectedThreadId}
            activeAgentId={selectedThread?.agent_id ?? null}
            onReplayRun={handleReplayRun}
          />
        </aside>
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        agents={agents}
        threads={threads}
        pendingApprovals={pendingApprovals}
        onNavigate={setActiveTab}
        onSelectThread={handleSelectThread}
        onTriggerAgent={handleTriggerAgent}
        onApproveNext={(id) => void handleDecideApproval(id, { approved: true })}
        onToggleInspector={() => setInspectorOpen((prev) => !prev)}
        onToggleSplitView={handleToggleSplit}
      />
    </div>
  );
};
