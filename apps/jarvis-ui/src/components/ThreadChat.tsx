import React, { useEffect, useRef, useState } from "react";
import type { ApprovalDecisionPayload } from "../lib/client";
import type {
  A2ATaskRecord,
  ApprovalRecord,
  BusEvent,
  ClarificationRecord,
  ImageAttachment,
  MessageRecord,
  RunRecord,
  ThreadRecord,
} from "../types/jarvis";
import { ApprovalCard } from "./ApprovalCard";
import { ClarificationCard } from "./ClarificationCard";
import { LiveActivityCard } from "./LiveActivityCard";
import { MarkdownBody } from "./MarkdownBody";
import { ToolStepCard } from "./ToolStepCard";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface ThreadChatProps {
  thread: ThreadRecord | null;
  messages: MessageRecord[];
  pendingApprovals: ApprovalRecord[];
  pendingClarifications?: ClarificationRecord[];
  streamingText?: string | null;
  sending: boolean;
  activeRun?: RunRecord | null;
  liveTasks?: A2ATaskRecord[];
  liveEvents?: BusEvent[];
  cancelling?: boolean;
  onCancelRun?: (runId: string) => Promise<void>;
  onOpenThread?: (threadId: string) => void;
  onSendMessage: (
    threadId: string,
    content: string,
    dryRun?: boolean,
    attachments?: ImageAttachment[]
  ) => Promise<void>;
  onTriggerAgent: (agentId: string, dryRun?: boolean) => Promise<void>;
  onDecideApproval: (approvalId: string, payload: ApprovalDecisionPayload) => Promise<void>;
  onAnswerClarification?: (
    clarificationId: string,
    payload: { answer?: string; remember?: boolean; dismissed?: boolean }
  ) => Promise<void>;
  onNewChat?: (agentId: string) => Promise<void>;
  splitMode?: boolean;
  isSecondaryPane?: boolean;
  allThreads?: ThreadRecord[];
  onChangeThread?: (threadId: string) => void;
  onToggleSplit?: () => void;
  onCloseSplit?: () => void;
}

const MAX_ATTACHMENTS = 4;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function readFileAsAttachment(file: File): Promise<ImageAttachment | null> {
  return new Promise((resolve) => {
    if (!SUPPORTED_IMAGE_TYPES.has(file.type) || file.size > MAX_FILE_BYTES) {
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl.startsWith("data:image/")) {
        resolve(null);
        return;
      }
      resolve({
        id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        mime_type: file.type,
        data_url: dataUrl,
        label: file.name || "Pasted screenshot",
        source: "user_upload",
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export const ThreadChat: React.FC<ThreadChatProps> = ({
  thread,
  messages,
  pendingApprovals,
  pendingClarifications = [],
  streamingText = null,
  sending,
  activeRun = null,
  liveTasks = [],
  liveEvents = [],
  cancelling = false,
  onCancelRun,
  onOpenThread,
  onSendMessage,
  onTriggerAgent,
  onDecideApproval,
  onAnswerClarification,
  onNewChat,
  splitMode = false,
  isSecondaryPane = false,
  allThreads = [],
  onChangeThread,
  onToggleSplit,
  onCloseSplit,
}) => {
  const [draft, setDraft] = useState("");
  const [dryRunMode, setDryRunMode] = useState(false);
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<ImageAttachment | null>(null);
  const [stopArmed, setStopArmed] = useState(false);
  const [isListening, setIsListening] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceBaseDraftRef = useRef<string>("");
  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const isBusy = sending || Boolean(activeRun);

  // Brief tap-guard prevents a fast double-tap on Send from immediately canceling the run
  useEffect(() => {
    if (!activeRun?.id) {
      setStopArmed(false);
      return;
    }
    setStopArmed(false);
    const timer = window.setTimeout(() => setStopArmed(true), 650);
    return () => window.clearTimeout(timer);
  }, [activeRun?.id]);

  // Stop voice recognition on unmount or thread switch
  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setIsListening(false);
    };
  }, [thread?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    messages.length,
    pendingApprovals.length,
    pendingClarifications.length,
    activeRun?.id,
    liveTasks.length,
    streamingText,
  ]);

  const toggleVoiceInput = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setIsListening(false);
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
      rec.interimResults = true;
      rec.continuous = false;
      voiceBaseDraftRef.current = draft.trim();

      rec.onresult = (event) => {
        let spoken = "";
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i]?.[0]?.transcript ?? "";
          if (piece) spoken += piece;
        }
        const prefix = voiceBaseDraftRef.current;
        setDraft(prefix ? `${prefix} ${spoken.trim()}` : spoken.trim());
      };

      rec.onerror = () => {
        recognitionRef.current = null;
        setIsListening(false);
      };

      rec.onend = () => {
        recognitionRef.current = null;
        setIsListening(false);
      };

      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
    }
  };

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxImage]);

  const addImageFiles = async (files: FileList | File[]) => {
    setAttachmentError(null);
    const list = Array.from(files);
    const imageFiles = list.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;

    const results = await Promise.all(imageFiles.map(readFileAsAttachment));
    const accepted = results.filter((a): a is ImageAttachment => a !== null);

    if (accepted.length < imageFiles.length) {
      setAttachmentError("Only PNG, JPEG, WEBP, or GIF images under 8 MB are supported.");
    }

    if (accepted.length > 0) {
      setPendingImages((prev) => [...prev, ...accepted].slice(0, MAX_ATTACHMENTS));
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await addImageFiles(e.target.files);
      e.target.value = "";
    }
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLInputElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files: File[] = [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      await addImageFiles(files);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await addImageFiles(e.dataTransfer.files);
    }
  };

  const removePendingImage = (id: string) => {
    setPendingImages((prev) => prev.filter((img) => img.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!thread || isBusy) return;
    const text = draft.trim();
    if (!text && pendingImages.length === 0) return;

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setIsListening(false);
    }

    const outgoingImages = pendingImages;
    setDraft("");
    setPendingImages([]);
    setAttachmentError(null);
    await onSendMessage(
      thread.id,
      text || "Please inspect this screenshot.",
      dryRunMode,
      outgoingImages.length > 0 ? outgoingImages : undefined
    );
  };

  if (!thread) {
    return (
      <div className="chat-pane-inner empty-center">
        <p>Select an agent session on the left to inspect its thread or trigger a run.</p>
      </div>
    );
  }

  return (
    <div
      className={`chat-pane-inner ${isSecondaryPane ? "secondary-pane" : ""} ${
        isDragging ? "chat-drop-active" : ""
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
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
          ) : (() => {
              const agentThreads = allThreads.filter((t) => t.agent_id === thread.agent_id);
              if (agentThreads.length > 1 && onChangeThread) {
                return (
                  <select
                    className="split-thread-select"
                    value={thread.id}
                    onChange={(e) => onChangeThread(e.target.value)}
                    aria-label="Switch chat window for this agent"
                  >
                    {agentThreads.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                );
              }
              return <h2>{thread.title}</h2>;
            })()}
          <span className="muted">
            {thread.agent_id} · {messages.length} items · Vision ready
            {pendingApprovals.length > 0
              ? ` · ${pendingApprovals.length} pending approval`
              : ""}
          </span>
        </div>

        <div className="inline-actions">
          {!isSecondaryPane && onNewChat && (
            <button
              type="button"
              className="btn-ghost btn-xs"
              title="Open a fresh chat window for this agent"
              disabled={sending}
              onClick={() => void onNewChat(thread.agent_id)}
            >
              + New Chat
            </button>
          )}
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
            <button type="button" className="btn-ghost btn-xs" onClick={onCloseSplit}>
              Close
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-xs"
            disabled={isBusy}
            onClick={() => onTriggerAgent(thread.agent_id, true)}
          >
            Dry Run
          </button>
          {activeRun && onCancelRun ? (
            <button
              key="header-stop-btn"
              type="button"
              className="btn-stop btn-xs-pad"
              disabled={cancelling || !stopArmed}
              onClick={() => void onCancelRun(activeRun.id)}
              title="Stop active run and all sub-agents"
            >
              {cancelling ? "Stopping..." : "■ Stop"}
            </button>
          ) : (
            <button
              key="header-run-btn"
              type="button"
              className="btn-primary btn-xs-pad"
              disabled={isBusy}
              onClick={() => onTriggerAgent(thread.agent_id, false)}
            >
              {isBusy ? "Running..." : "Run"}
            </button>
          )}
        </div>
      </header>

      {isDragging && (
        <div className="drop-overlay-banner">
          Drop screenshot here to inspect with Gemini Vision
        </div>
      )}

      <div className="message-list">
        {messages.map((m) => {
          if (m.role === "tool") {
            return (
              <ToolStepCard
                key={m.id}
                message={m}
                onPreviewImage={setLightboxImage}
              />
            );
          }
          return (
            <div key={m.id} className={`msg msg-${m.role}`}>
              <div className="msg-meta">
                <strong>{m.role === "user" ? "You" : thread.title}</strong>
                <span>{new Date(m.created_at).toLocaleTimeString()}</span>
              </div>
              {m.attachments && m.attachments.length > 0 && (
                <div className="msg-attachments">
                  {m.attachments.map((att) => (
                    <button
                      key={att.id}
                      type="button"
                      className="attachment-thumb-btn"
                      title="Click to zoom screenshot"
                      onClick={() => setLightboxImage(att)}
                    >
                      <img
                        src={att.data_url}
                        alt={att.label || "Attached screenshot"}
                        className="attachment-thumb-img"
                      />
                      {att.label && (
                        <span className="attachment-thumb-caption">{att.label}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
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
            onJumpToThread={
              approval.parent_thread_id && approval.parent_thread_id !== approval.thread_id
                ? onOpenThread
                : undefined
            }
          />
        ))}

        {pendingClarifications.map((clarification) => (
          <ClarificationCard
            key={clarification.id}
            item={clarification}
            onAnswer={
              onAnswerClarification ??
              (async () => {
                /* noop */
              })
            }
            onJumpToThread={onOpenThread}
          />
        ))}

        {streamingText && (
          <div className="msg msg-assistant msg-streaming" aria-live="polite">
            <div className="msg-meta">
              <strong>{thread.title}</strong>
              <span className="streaming-label">Streaming live</span>
            </div>
            <MarkdownBody content={streamingText} />
            <span className="stream-cursor" aria-hidden="true" />
          </div>
        )}

        {activeRun && (
          <LiveActivityCard
            activeRun={activeRun}
            agentTitle={thread.title}
            tasks={liveTasks}
            threadEvents={liveEvents}
            cancelling={cancelling}
            onCancel={(runId) => {
              if (onCancelRun) void onCancelRun(runId);
            }}
            onOpenThread={onOpenThread}
          />
        )}

        {messages.length === 0 &&
          pendingApprovals.length === 0 &&
          pendingClarifications.length === 0 &&
          !streamingText &&
          !activeRun && (
            <div className="empty-state-box">
              No activity in this session yet. Click <strong>Run</strong>, tap the microphone or
              attach a screenshot for visual inspection, or type an instruction below.
            </div>
          )}
        <div ref={bottomRef} />
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        {(pendingImages.length > 0 || attachmentError) && (
          <div className="pending-attachments-bar">
            {pendingImages.map((img) => (
              <div key={img.id} className="pending-attachment-chip">
                <img
                  src={img.data_url}
                  alt={img.label || "Pending screenshot"}
                  onClick={() => setLightboxImage(img)}
                />
                <span className="pending-attachment-label">{img.label || "Screenshot"}</span>
                <button
                  type="button"
                  className="pending-attachment-remove"
                  aria-label="Remove attached image"
                  onClick={() => removePendingImage(img.id)}
                >
                  ×
                </button>
              </div>
            ))}
            {attachmentError && <span className="attachment-error">{attachmentError}</span>}
          </div>
        )}

        <div className="chat-input-row">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="sr-only-input"
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="attach-btn"
            title="Attach screenshot or image (or paste with Ctrl/Cmd+V)"
            aria-label="Attach screenshot or image"
            disabled={isBusy || pendingImages.length >= MAX_ATTACHMENTS}
            onClick={() => fileInputRef.current?.click()}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
          </button>

          {speechSupported && (
            <button
              type="button"
              className={`attach-btn mic-btn ${isListening ? "listening" : ""}`}
              title={isListening ? "Stop voice input" : "Speak command to Jarvis"}
              aria-label={isListening ? "Stop voice input" : "Start voice input"}
              disabled={isBusy}
              onClick={toggleVoiceInput}
            >
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            </button>
          )}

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
            placeholder={
              isListening
                ? "Listening... speak your command"
                : activeRun
                  ? `${thread.title} is running — tap Stop to cancel...`
                  : `Message ${thread.title} or paste screenshot...`
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            disabled={isBusy}
          />
          {activeRun && onCancelRun ? (
            <button
              key="composer-stop-btn"
              type="button"
              className="btn-stop"
              disabled={cancelling || !stopArmed}
              onClick={() => void onCancelRun(activeRun.id)}
            >
              {cancelling ? "Stopping..." : "■ Stop"}
            </button>
          ) : (
            <button
              key="composer-send-btn"
              type="submit"
              className="btn-primary"
              disabled={isBusy || (!draft.trim() && pendingImages.length === 0)}
            >
              {isBusy ? "Running..." : "Send"}
            </button>
          )}
        </div>
      </form>

      {lightboxImage && (
        <div
          className="lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot preview"
          onClick={() => setLightboxImage(null)}
        >
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <span>{lightboxImage.label || "Screenshot"}</span>
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => setLightboxImage(null)}
              >
                Close (Esc)
              </button>
            </div>
            <img
              src={lightboxImage.data_url}
              alt={lightboxImage.label || "Full screenshot"}
              className="lightbox-img"
            />
          </div>
        </div>
      )}
    </div>
  );
};
