import React, { useCallback, useEffect, useState } from "react";
import { AgentStudio } from "./components/AgentStudio";
import { ApprovalQueue } from "./components/ApprovalQueue";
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

type WorkspaceTab = "chat" | "traces" | "studio" | "memory" | "integrations";

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("chat");
  const [connected, setConnected] = useState(false);
  const [providerName, setProviderName] = useState("...");
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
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
    } catch {
      setConnected(false);
    }
  }, []);

  const refreshMessages = useCallback(async (threadId: string | null) => {
    if (!threadId) {
      setMessages([]);
      return;
    }
    try {
      const list = await jarvisClient.listMessages(threadId);
      setMessages(list);
    } catch {
      // ignore transient network errors while daemon restarts
    }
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
    void refreshMessages(selectedThreadId);
  }, [selectedThreadId, events.length, refreshMessages]);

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
      await refreshMessages(run.thread_id);
    } finally {
      setSending(false);
    }
  };

  const handleSendMessage = async (content: string, dryRun = false) => {
    if (!selectedThreadId) return;
    setSending(true);
    try {
      await jarvisClient.postMessage(selectedThreadId, content, dryRun);
      await refreshAll();
      await refreshMessages(selectedThreadId);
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
    await refreshMessages(selectedThreadId);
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
      await refreshMessages(replayed.thread_id);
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

  const selectedThread = threads.find((t) => t.id === selectedThreadId) ?? null;

  return (
    <div className="shell">
      <Sidebar
        agents={agents}
        threads={threads}
        selectedThreadId={selectedThreadId}
        connected={connected}
        providerName={providerName}
        onSelectThread={handleSelectThread}
        onTriggerAgent={handleTriggerAgent}
        onOpenStudio={() => setActiveTab("studio")}
      />

      <main className="center-column">
        <nav className="workspace-nav" aria-label="Workspace views">
          <button
            type="button"
            className={`nav-tab ${activeTab === "chat" ? "active" : ""}`}
            onClick={() => setActiveTab("chat")}
          >
            Threads
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === "traces" ? "active" : ""}`}
            onClick={() => setActiveTab("traces")}
          >
            Workflow Trace ({traces.length})
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === "studio" ? "active" : ""}`}
            onClick={() => setActiveTab("studio")}
          >
            Agent Studio
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === "memory" ? "active" : ""}`}
            onClick={() => setActiveTab("memory")}
          >
            Semantic Memory ({memories.length})
          </button>
          <button
            type="button"
            className={`nav-tab ${activeTab === "integrations" ? "active" : ""}`}
            onClick={() => setActiveTab("integrations")}
          >
            Integrations & Evals
          </button>
        </nav>

        <div className="workspace-body">
          {activeTab === "chat" && (
            <ThreadChat
              thread={selectedThread}
              messages={messages}
              sending={sending}
              onSendMessage={handleSendMessage}
              onTriggerAgent={handleTriggerAgent}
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
              onDryRun={(id) => handleTriggerAgent(id, true)}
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

      <aside className="right-panel">
        <ApprovalQueue
          approvals={approvals}
          rules={rules}
          onDecide={handleDecideApproval}
          onRevokeRule={handleRevokeRule}
        />
        <EventStream
          events={events}
          runs={runs}
          onReplayRun={handleReplayRun}
        />
      </aside>
    </div>
  );
};
