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
  A2ATaskRecord,
  AgentSummary,
  ApprovalRecord,
  BusEvent,
  ClarificationRecord,
  CorrelationTrace,
  EvaluatorMetrics,
  ImageAttachment,
  McpIntegration,
  MemoryRecord,
  MessageRecord,
  RunRecord,
  StandingRule,
  ThreadRecord,
} from "./types/jarvis";

function getViewportMode() {
  if (typeof window === "undefined") {
    return { isMobile: false, isCompact: false };
  }
  return {
    isMobile: window.innerWidth < 768,
    isCompact: window.innerWidth < 1100,
  };
}

export const App: React.FC = () => {
  const initialVp = getViewportMode();
  const [isMobile, setIsMobile] = useState(initialVp.isMobile);
  const [isCompact, setIsCompact] = useState(initialVp.isCompact);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>("chat");
  const [sidebarOpen, setSidebarOpen] = useState(!initialVp.isMobile);
  const [inspectorOpen, setInspectorOpen] = useState(!initialVp.isCompact);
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
  const [clarifications, setClarifications] = useState<ClarificationRecord[]>([]);
  const [streamingByThread, setStreamingByThread] = useState<Record<string, string>>({});
  const [rules, setRules] = useState<StandingRule[]>([]);
  const [events, setEvents] = useState<BusEvent[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [a2aTasks, setA2aTasks] = useState<A2ATaskRecord[]>([]);
  const [traces, setTraces] = useState<CorrelationTrace[]>([]);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [integrations, setIntegrations] = useState<McpIntegration[]>([]);
  const [metrics, setMetrics] = useState<EvaluatorMetrics | null>(null);
  const [sending, setSending] = useState(false);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [replayingRunId, setReplayingRunId] = useState<string | null>(null);

  // Sync responsive breakpoints on resize
  useEffect(() => {
    const mobileMq = window.matchMedia("(max-width: 767px)");
    const compactMq = window.matchMedia("(max-width: 1099px)");

    const sync = () => {
      const mobile = mobileMq.matches;
      const compact = compactMq.matches;
      setIsMobile(mobile);
      setIsCompact(compact);
      if (mobile) {
        setSidebarOpen(false);
        setInspectorOpen(false);
        setSplitMode(false);
      } else if (compact) {
        setInspectorOpen(false);
      }
    };

    mobileMq.addEventListener("change", sync);
    compactMq.addEventListener("change", sync);
    return () => {
      mobileMq.removeEventListener("change", sync);
      compactMq.removeEventListener("change", sync);
    };
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [
        health,
        agentList,
        threadList,
        approvalList,
        clarificationList,
        ruleList,
        eventList,
        runList,
        a2aTaskList,
        traceList,
        memoryList,
        mcpList,
        metricsData,
      ] = await Promise.all([
        jarvisClient.health(),
        jarvisClient.listAgents(),
        jarvisClient.listThreads(),
        jarvisClient.listApprovals(false),
        jarvisClient.listClarifications(false),
        jarvisClient.listStandingRules(),
        jarvisClient.listEvents(),
        jarvisClient.listRuns(),
        jarvisClient.listA2ATasks(),
        jarvisClient.listTraces(),
        jarvisClient.listMemory(),
        jarvisClient.listMcpIntegrations(),
        jarvisClient.getMetrics(),
      ]);
      setProviderName(health.default_provider);
      setAgents(agentList);
      setThreads(threadList);
      setApprovals(approvalList);
      setClarifications(clarificationList);
      setRules(ruleList);
      setEvents(eventList);
      setRuns(runList);
      setA2aTasks(a2aTaskList);
      setTraces(traceList);
      setMemories(memoryList);
      setIntegrations(mcpList);
      setMetrics(metricsData);
      setSelectedThreadId((prev) => {
        if (prev && threadList.some((t) => t.id === prev)) return prev;
        return threadList.find((t) => t.agent_id === "jarvis")?.id ?? threadList[0]?.id ?? null;
      });
      setSecondaryThreadId((prev) => {
        if (prev && threadList.some((t) => t.id === prev)) return prev;
        return (
          threadList.find((t) => t.agent_id !== "jarvis")?.id ??
          threadList[1]?.id ??
          threadList[0]?.id ??
          null
        );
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
      } else if (e.key === "Escape" && (isMobile || isCompact)) {
        if (inspectorOpen) setInspectorOpen(false);
        if (isMobile && sidebarOpen) setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMobile, isCompact, inspectorOpen, sidebarOpen]);

  useEffect(() => {
    void refreshAll();
    const disconnect = jarvisClient.connectEventStream(
      (evt) => {
        if (evt.kind === "assistant_stream_delta") {
          const tid = evt.thread_id;
          const payload = evt.payload as {
            full_text?: string;
            done?: boolean;
            clear?: boolean;
          } | null;
          if (tid && payload) {
            setStreamingByThread((prev) => {
              if (payload.clear || payload.done || !payload.full_text) {
                if (!(tid in prev)) return prev;
                const next = { ...prev };
                delete next[tid];
                return next;
              }
              return { ...prev, [tid]: payload.full_text };
            });
          }
          return;
        }

        if (
          evt.thread_id &&
          (evt.kind === "message_posted" ||
            evt.kind === "agent_run_completed" ||
            evt.kind === "agent_run_canceled" ||
            evt.kind === "agent_run_failed")
        ) {
          const tid = evt.thread_id;
          setStreamingByThread((prev) => {
            if (!(tid in prev)) return prev;
            const next = { ...prev };
            delete next[tid];
            return next;
          });
        }

        setEvents((prev) => [evt, ...prev].slice(0, 120));

        if (evt.kind === "a2a_task_updated") {
          const payload = evt.payload as { task?: A2ATaskRecord } | null;
          if (payload?.task) {
            const incoming = payload.task;
            setA2aTasks((prev) => {
              const idx = prev.findIndex((t) => t.id === incoming.id);
              if (idx === -1) return [incoming, ...prev];
              const next = prev.slice();
              next[idx] = incoming;
              return next;
            });
          }
        } else if (evt.kind === "clarification_requested") {
          const payload = evt.payload as { clarification?: ClarificationRecord } | null;
          if (payload?.clarification) {
            const incoming = payload.clarification;
            setClarifications((prev) => [
              incoming,
              ...prev.filter((c) => c.id !== incoming.id),
            ]);
          }
        }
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

  const handleSelectTab = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    if (isMobile) {
      setSidebarOpen(false);
      setInspectorOpen(false);
    }
  };

  const handleSelectThread = (threadId: string) => {
    setSelectedThreadId(threadId);
    setActiveTab("chat");
    if (isMobile) {
      setSidebarOpen(false);
      setInspectorOpen(false);
    }
  };

  const handleNewChat = async (agentId: string) => {
    const created = await jarvisClient.createThread(agentId);
    await refreshAll();
    setSelectedThreadId(created.id);
    setMessages([]);
    setActiveTab("chat");
  };

  const handleTriggerAgent = async (agentId: string, dryRun = false) => {
    setSending(true);
    if (isMobile) setSidebarOpen(false);
    try {
      const run = await jarvisClient.triggerAgent(agentId, undefined, undefined, dryRun);
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
      setSelectedThreadId(run.thread_id);
      setActiveTab("chat");
      void refreshAll();
      void refreshMessages(run.thread_id, false);
    } finally {
      setSending(false);
    }
  };

  const handleSendMessage = async (
    threadId: string,
    content: string,
    dryRun = false,
    attachments?: ImageAttachment[]
  ) => {
    setSending(true);
    try {
      const run = await jarvisClient.postMessage(threadId, content, dryRun, attachments);
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
      void refreshAll();
      void refreshMessages(selectedThreadId, false);
      if (splitMode && secondaryThreadId) {
        void refreshMessages(secondaryThreadId, true);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    setCancellingRunId(runId);
    try {
      await jarvisClient.cancelRun(runId, "Stopped by user.");
      await refreshAll();
      await refreshMessages(selectedThreadId, false);
      if (splitMode && secondaryThreadId) {
        await refreshMessages(secondaryThreadId, true);
      }
    } finally {
      setCancellingRunId(null);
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

  const handleAnswerClarification = async (
    clarificationId: string,
    payload: { answer?: string; remember?: boolean; dismissed?: boolean }
  ) => {
    const resp = await jarvisClient.answerClarification(clarificationId, payload);
    setClarifications((prev) =>
      prev.map((c) => (c.id === clarificationId ? resp.clarification : c))
    );
    if (resp.resumed_run) {
      const resumed = resp.resumed_run;
      setRuns((prev) => [resumed, ...prev.filter((r) => r.id !== resumed.id)]);
    }
    void refreshAll();
    void refreshMessages(selectedThreadId, false);
    if (splitMode && secondaryThreadId) {
      void refreshMessages(secondaryThreadId, true);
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
    if (isMobile) return;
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
  const primaryPending = pendingApprovals.filter(
    (a) => a.thread_id === selectedThreadId || a.parent_thread_id === selectedThreadId
  );
  const secondaryPending = pendingApprovals.filter(
    (a) => a.thread_id === secondaryThreadId || a.parent_thread_id === secondaryThreadId
  );
  const pendingClarifications = clarifications.filter((c) => c.status === "pending");
  const primaryClarifications = pendingClarifications.filter(
    (c) => c.thread_id === selectedThreadId || c.parent_thread_id === selectedThreadId
  );
  const secondaryClarifications = pendingClarifications.filter(
    (c) => c.thread_id === secondaryThreadId || c.parent_thread_id === secondaryThreadId
  );
  const primaryActiveRun =
    runs.find((r) => r.thread_id === selectedThreadId && r.status === "running") ?? null;
  const secondaryActiveRun =
    runs.find((r) => r.thread_id === secondaryThreadId && r.status === "running") ?? null;
  const primaryStreamingText = selectedThreadId ? streamingByThread[selectedThreadId] ?? null : null;
  const secondaryStreamingText = secondaryThreadId
    ? streamingByThread[secondaryThreadId] ?? null
    : null;

  const showDrawerScrim =
    (isMobile && (sidebarOpen || inspectorOpen)) || (isCompact && !isMobile && inspectorOpen);

  return (
    <div
      className={`shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${
        inspectorOpen ? "" : "inspector-collapsed"
      } ${isCompact ? "is-compact" : ""} ${isMobile ? "is-mobile" : ""}`}
    >
      {isMobile && (
        <header className="mobile-topbar">
          <button
            type="button"
            className="mobile-icon-btn"
            aria-label="Open agent sessions"
            onClick={() => {
              setInspectorOpen(false);
              setSidebarOpen((prev) => !prev);
            }}
          >
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>

          <div className="mobile-topbar-center">
            <span className={`dot ${connected ? "online" : "offline"}`} />
            <span className="mobile-topbar-title">
              {activeTab === "chat" && selectedThread ? selectedThread.title : "JARVIS"}
            </span>
          </div>

          <div className="inline-actions">
            <button
              type="button"
              className="mobile-icon-btn"
              aria-label="Command Palette"
              onClick={() => setPaletteOpen(true)}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
            <button
              type="button"
              className={`mobile-icon-btn ${inspectorOpen ? "active" : ""}`}
              aria-label="Toggle telemetry inspector"
              onClick={() => {
                setSidebarOpen(false);
                setInspectorOpen((prev) => !prev);
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="15" y1="3" x2="15" y2="21" />
              </svg>
            </button>
          </div>
        </header>
      )}

      {showDrawerScrim && (
        <div
          className="drawer-scrim"
          aria-hidden="true"
          onClick={() => {
            if (isMobile) setSidebarOpen(false);
            setInspectorOpen(false);
          }}
        />
      )}

      <ActivityRail
        activeTab={activeTab}
        pendingApprovalCount={pendingApprovals.length}
        inspectorOpen={inspectorOpen}
        sidebarOpen={sidebarOpen}
        isMobile={isMobile}
        onSelectTab={handleSelectTab}
        onOpenPalette={() => setPaletteOpen(true)}
        onToggleInspector={() => {
          if (isMobile) setSidebarOpen(false);
          setInspectorOpen((prev) => !prev);
        }}
        onToggleSidebar={() => {
          if (isMobile) setInspectorOpen(false);
          setSidebarOpen((prev) => !prev);
        }}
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
          onOpenStudio={() => handleSelectTab("studio")}
          onOpenPalette={() => setPaletteOpen(true)}
        />
      )}

      <main className="center-column">
        <div className="workspace-body">
          {activeTab === "chat" && (
            <div className={`threads-stage ${splitMode && !isMobile ? "split-active" : ""}`}>
              <ThreadChat
                thread={selectedThread}
                messages={messages}
                pendingApprovals={primaryPending}
                pendingClarifications={primaryClarifications}
                streamingText={primaryStreamingText}
                sending={sending}
                activeRun={primaryActiveRun}
                liveTasks={a2aTasks}
                liveEvents={events}
                cancelling={Boolean(primaryActiveRun && cancellingRunId === primaryActiveRun.id)}
                onCancelRun={handleCancelRun}
                onOpenThread={handleSelectThread}
                onSendMessage={handleSendMessage}
                onTriggerAgent={handleTriggerAgent}
                onDecideApproval={handleDecideApproval}
                onAnswerClarification={handleAnswerClarification}
                onNewChat={handleNewChat}
                allThreads={threads}
                onChangeThread={setSelectedThreadId}
                splitMode={splitMode}
                onToggleSplit={isMobile ? undefined : handleToggleSplit}
              />
              {splitMode && !isMobile && (
                <ThreadChat
                  thread={secondaryThread}
                  messages={secondaryMessages}
                  pendingApprovals={secondaryPending}
                  pendingClarifications={secondaryClarifications}
                  streamingText={secondaryStreamingText}
                  sending={sending}
                  activeRun={secondaryActiveRun}
                  liveTasks={a2aTasks}
                  liveEvents={events}
                  cancelling={Boolean(secondaryActiveRun && cancellingRunId === secondaryActiveRun.id)}
                  onCancelRun={handleCancelRun}
                  onOpenThread={handleSelectThread}
                  onSendMessage={handleSendMessage}
                  onTriggerAgent={handleTriggerAgent}
                  onDecideApproval={handleDecideApproval}
                  onAnswerClarification={handleAnswerClarification}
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
        onNavigate={handleSelectTab}
        onSelectThread={handleSelectThread}
        onTriggerAgent={handleTriggerAgent}
        onApproveNext={(id) => void handleDecideApproval(id, { approved: true })}
        onToggleInspector={() => setInspectorOpen((prev) => !prev)}
        onToggleSplitView={handleToggleSplit}
      />
    </div>
  );
};
