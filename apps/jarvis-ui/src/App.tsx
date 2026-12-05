import React, { useCallback, useEffect, useState } from "react";
import { ApprovalQueue } from "./components/ApprovalQueue";
import { EventStream } from "./components/EventStream";
import { Sidebar } from "./components/Sidebar";
import { ThreadChat } from "./components/ThreadChat";
import { jarvisClient } from "./lib/client";
import type {
  AgentSummary,
  ApprovalRecord,
  BusEvent,
  MessageRecord,
  RunRecord,
  ThreadRecord,
} from "./types/jarvis";

export const App: React.FC = () => {
  const [connected, setConnected] = useState(false);
  const [providerName, setProviderName] = useState("...");
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [events, setEvents] = useState<BusEvent[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [sending, setSending] = useState(false);

  const refreshAll = useCallback(async () => {
    try {
      const [health, agentList, threadList, approvalList, eventList, runList] =
        await Promise.all([
          jarvisClient.health(),
          jarvisClient.listAgents(),
          jarvisClient.listThreads(),
          jarvisClient.listApprovals(false),
          jarvisClient.listEvents(),
          jarvisClient.listRuns(),
        ]);
      setProviderName(health.default_provider);
      setAgents(agentList);
      setThreads(threadList);
      setApprovals(approvalList);
      setEvents(eventList);
      setRuns(runList);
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

  const handleTriggerAgent = async (agentId: string) => {
    setSending(true);
    try {
      const run = await jarvisClient.triggerAgent(agentId);
      setSelectedThreadId(run.thread_id);
      await refreshAll();
      await refreshMessages(run.thread_id);
    } finally {
      setSending(false);
    }
  };

  const handleSendMessage = async (content: string) => {
    if (!selectedThreadId) return;
    setSending(true);
    try {
      await jarvisClient.postMessage(selectedThreadId, content);
      await refreshAll();
      await refreshMessages(selectedThreadId);
    } finally {
      setSending(false);
    }
  };

  const handleDecideApproval = async (approvalId: string, approved: boolean) => {
    await jarvisClient.decideApproval(approvalId, approved);
    await refreshAll();
    await refreshMessages(selectedThreadId);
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
        onSelectThread={setSelectedThreadId}
        onTriggerAgent={handleTriggerAgent}
      />
      <ThreadChat
        thread={selectedThread}
        messages={messages}
        sending={sending}
        onSendMessage={handleSendMessage}
      />
      <aside className="right-panel">
        <ApprovalQueue approvals={approvals} onDecide={handleDecideApproval} />
        <EventStream events={events} runs={runs} />
      </aside>
    </div>
  );
};
