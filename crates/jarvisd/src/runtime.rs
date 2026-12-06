use crate::bus::EventBus;
use crate::db::Database;
use crate::providers::{ChatMessage, ProviderRegistry};
use crate::tools::ToolRegistry;
use anyhow::{anyhow, Result};
use jarvis_core::{
    AgentDefinition, AgentSummary, ApprovalRecord, BusEvent, CorrelationContext, EventKind,
    JarvisConfig, PolicyDecision, PolicyEvaluator, RunRecord, RunStatus,
};
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Instant;
use tracing::{error, info, warn};

pub struct AgentRuntime {
    pub cfg: JarvisConfig,
    pub db: Arc<Database>,
    pub bus: Arc<EventBus>,
    pub providers: Arc<ProviderRegistry>,
    pub tools: Arc<ToolRegistry>,
    pub agents: RwLock<HashMap<String, AgentDefinition>>,
    pub started_at: Instant,
}

impl AgentRuntime {
    pub fn new(
        cfg: JarvisConfig,
        db: Arc<Database>,
        bus: Arc<EventBus>,
        agents_list: Vec<AgentDefinition>,
    ) -> Self {
        let providers = Arc::new(ProviderRegistry::from_config(&cfg.providers));
        let tools = Arc::new(ToolRegistry::new(cfg.clone(), db.clone(), bus.clone()));
        let mut map = HashMap::new();
        for a in agents_list {
            map.insert(a.meta.id.clone(), a);
        }
        Self {
            cfg,
            db,
            bus,
            providers,
            tools,
            agents: RwLock::new(map),
            started_at: Instant::now(),
        }
    }

    pub fn list_agent_summaries(&self) -> Vec<AgentSummary> {
        let guard = self.agents.read().expect("agents rwlock poisoned");
        let mut list: Vec<AgentSummary> = guard
            .values()
            .map(|a| AgentSummary {
                id: a.meta.id.clone(),
                name: a.meta.name.clone(),
                version: a.meta.version.clone(),
                description: a.meta.description.clone(),
                enabled: a.meta.enabled,
                provider: a
                    .meta
                    .provider
                    .clone()
                    .unwrap_or_else(|| self.providers.default_name().to_string()),
                triggers: a.meta.triggers.clone(),
                tools: a.meta.tools.clone(),
                mcp_servers: a.meta.mcp_servers.clone(),
            })
            .collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        list
    }

    pub fn get_agent(&self, agent_id: &str) -> Result<AgentDefinition> {
        let guard = self.agents.read().expect("agents rwlock poisoned");
        guard
            .get(agent_id)
            .cloned()
            .ok_or_else(|| anyhow!("agent `{agent_id}` not found"))
    }

    pub async fn trigger_agent(
        &self,
        agent_id: &str,
        prompt: Option<String>,
        thread_id: Option<String>,
        trigger_source: &str,
        correlation: CorrelationContext,
    ) -> Result<RunRecord> {
        let agent = self.get_agent(agent_id)?;
        let thread = match thread_id {
            Some(tid) => self
                .db
                .get_thread(&tid)?
                .ok_or_else(|| anyhow!("thread `{tid}` not found"))?,
            None => self
                .db
                .get_or_create_default_thread(&agent.meta.id, &agent.meta.name)?,
        };

        let trigger_prompt = prompt.unwrap_or_else(|| {
            format!(
                "Proactive `{trigger_source}` trigger fired for agent `{}`. Follow your AGENT.md runbook and report status.",
                agent.meta.name
            )
        });

        let user_msg = self
            .db
            .append_message(&thread.id, "user", &trigger_prompt, None, None)?;

        let _ = self.bus.publish(BusEvent::new(
            format!("thread.{}.message", thread.id),
            EventKind::MessagePosted,
            Some(agent.meta.id.clone()),
            Some(thread.id.clone()),
            None,
            correlation.clone(),
            json!({ "message": user_msg }),
        ));

        self.execute_run(&agent, &thread.id, trigger_source, correlation)
            .await
    }

    pub async fn handle_user_reply(&self, thread_id: &str, content: &str) -> Result<RunRecord> {
        let thread = self
            .db
            .get_thread(thread_id)?
            .ok_or_else(|| anyhow!("thread `{thread_id}` not found"))?;
        let agent = self.get_agent(&thread.agent_id)?;
        let correlation = CorrelationContext::root();

        let msg = self
            .db
            .append_message(thread_id, "user", content, None, None)?;
        let _ = self.bus.publish(BusEvent::new(
            format!("thread.{thread_id}.message"),
            EventKind::MessagePosted,
            Some(agent.meta.id.clone()),
            Some(thread_id.to_string()),
            None,
            correlation.clone(),
            json!({ "message": msg }),
        ));

        self.execute_run(&agent, thread_id, "user_reply", correlation)
            .await
    }

    pub async fn resolve_approval(
        &self,
        approval_id: &str,
        approved: bool,
        note: Option<String>,
    ) -> Result<ApprovalRecord> {
        let decided = self
            .db
            .decide_approval(approval_id, approved, note.clone())?
            .ok_or_else(|| anyhow!("approval `{approval_id}` not found or already decided"))?;

        let correlation = CorrelationContext::root();
        let _ = self.bus.publish(BusEvent::new(
            format!("approval.{}", decided.id),
            EventKind::ApprovalDecided,
            Some(decided.agent_id.clone()),
            Some(decided.thread_id.clone()),
            Some(decided.run_id.clone()),
            correlation.clone(),
            json!({
                "approval_id": decided.id,
                "approved": approved,
                "tool_name": decided.tool_name,
                "note": note,
            }),
        ));

        let agent = self.get_agent(&decided.agent_id)?;
        if approved {
            let exec_result = self
                .tools
                .execute(
                    &agent,
                    &decided.thread_id,
                    &decided.run_id,
                    &correlation,
                    &decided.tool_name,
                    &decided.tool_args,
                )
                .await;

            let summary = match exec_result {
                Ok(val) => format!(
                    "Approved tool `{}` executed successfully:\n```json\n{}\n```",
                    decided.tool_name,
                    serde_json::to_string_pretty(&val).unwrap_or_default()
                ),
                Err(err) => format!(
                    "Approved tool `{}` failed: {}",
                    decided.tool_name, err
                ),
            };

            let tool_msg = self.db.append_message(
                &decided.thread_id,
                "tool",
                &summary,
                Some(decided.tool_name.clone()),
                Some(decided.tool_args.clone()),
            )?;

            let _ = self.bus.publish(BusEvent::new(
                format!("thread.{}.message", decided.thread_id),
                EventKind::MessagePosted,
                Some(decided.agent_id.clone()),
                Some(decided.thread_id.clone()),
                Some(decided.run_id.clone()),
                correlation.clone(),
                json!({ "message": tool_msg }),
            ));

            // Resume agent so it can summarize the outcome for the user
            let _ = self
                .execute_run(&agent, &decided.thread_id, "approval_resumed", correlation)
                .await;
        } else {
            let reason_txt = note.unwrap_or_else(|| "Rejected by user".to_string());
            let reject_msg = self.db.append_message(
                &decided.thread_id,
                "assistant",
                &format!(
                    "Action `{}` was rejected ({reason_txt}). I will not execute it.",
                    decided.tool_name
                ),
                None,
                None,
            )?;
            let _ = self
                .db
                .update_run(&decided.run_id, RunStatus::Completed, 0, None);
            let _ = self.bus.publish(BusEvent::new(
                format!("thread.{}.message", decided.thread_id),
                EventKind::MessagePosted,
                Some(decided.agent_id.clone()),
                Some(decided.thread_id.clone()),
                Some(decided.run_id.clone()),
                correlation,
                json!({ "message": reject_msg }),
            ));
        }

        Ok(decided)
    }

    async fn execute_run(
        &self,
        agent: &AgentDefinition,
        thread_id: &str,
        trigger_source: &str,
        correlation: CorrelationContext,
    ) -> Result<RunRecord> {
        let mut run = self.db.create_run(
            &agent.meta.id,
            thread_id,
            &correlation.correlation_id,
            trigger_source,
        )?;

        let _ = self.bus.publish(BusEvent::new(
            format!("agent.{}.started", agent.meta.id),
            EventKind::AgentRunStarted,
            Some(agent.meta.id.clone()),
            Some(thread_id.to_string()),
            Some(run.id.clone()),
            correlation.clone(),
            json!({ "trigger_source": trigger_source }),
        ));

        let provider = match self.providers.resolve(agent.meta.provider.as_deref()) {
            Ok(p) => p,
            Err(err) => {
                let msg = err.to_string();
                let _ = self
                    .db
                    .update_run(&run.id, RunStatus::Failed, 0, Some(msg.clone()));
                run.status = RunStatus::Failed;
                run.error = Some(msg);
                return Ok(run);
            }
        };

        let tool_specs = self.tools.specs_for_agent(agent);
        let max_steps = agent
            .meta
            .max_steps
            .min(self.cfg.guardrails.default_max_steps)
            .max(1);

        for step in 1..=max_steps {
            run.steps_taken = step;
            let history = self.build_chat_messages(agent, thread_id)?;
            let response = match provider
                .complete(agent.meta.model.as_deref(), &history, &tool_specs)
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    error!(agent_id = %agent.meta.id, run_id = %run.id, %err, "Provider completion failed");
                    let err_str = err.to_string();
                    let _ = self.db.append_message(
                        thread_id,
                        "assistant",
                        &format!("Run failed calling provider `{}`: {err_str}", provider.name()),
                        None,
                        None,
                    );
                    let _ = self.db.update_run(
                        &run.id,
                        RunStatus::Failed,
                        step,
                        Some(err_str.clone()),
                    );
                    let _ = self.bus.publish(BusEvent::new(
                        format!("agent.{}.failed", agent.meta.id),
                        EventKind::AgentRunFailed,
                        Some(agent.meta.id.clone()),
                        Some(thread_id.to_string()),
                        Some(run.id.clone()),
                        correlation.clone(),
                        json!({ "error": err_str }),
                    ));
                    run.status = RunStatus::Failed;
                    run.error = Some(err_str);
                    return Ok(run);
                }
            };

            if response.tool_calls.is_empty() {
                let final_text = response
                    .content
                    .unwrap_or_else(|| "(no response text)".to_string());
                let msg = self
                    .db
                    .append_message(thread_id, "assistant", &final_text, None, None)?;
                let _ = self.db.update_run(&run.id, RunStatus::Completed, step, None);
                let _ = self.bus.publish(BusEvent::new(
                    format!("thread.{thread_id}.message"),
                    EventKind::MessagePosted,
                    Some(agent.meta.id.clone()),
                    Some(thread_id.to_string()),
                    Some(run.id.clone()),
                    correlation.clone(),
                    json!({ "message": msg }),
                ));
                let _ = self.bus.publish(BusEvent::new(
                    format!("agent.{}.completed", agent.meta.id),
                    EventKind::AgentRunCompleted,
                    Some(agent.meta.id.clone()),
                    Some(thread_id.to_string()),
                    Some(run.id.clone()),
                    correlation,
                    json!({ "steps": step }),
                ));
                run.status = RunStatus::Completed;
                return Ok(run);
            }

            // Evaluate and execute requested tool calls under tiered trust policy
            for call in response.tool_calls {
                let declared_risk = self.tools.declared_risk(&call.name);
                match PolicyEvaluator::evaluate(agent, &call.name, declared_risk) {
                    PolicyDecision::RequireApproval { reason } => {
                        let approval = self.db.create_approval(
                            &run.id,
                            thread_id,
                            &agent.meta.id,
                            &call.name,
                            call.arguments.clone(),
                            &reason,
                        )?;
                        let pause_msg = self.db.append_message(
                            thread_id,
                            "assistant",
                            &format!(
                                "Approval required before running `{}`.\nReason: {reason}\nUse the Approval Queue to approve or reject.",
                                call.name
                            ),
                            Some(call.name.clone()),
                            Some(call.arguments.clone()),
                        )?;
                        let _ = self
                            .db
                            .update_run(&run.id, RunStatus::WaitingApproval, step, None);
                        let _ = self.bus.publish(BusEvent::new(
                            format!("approval.requested.{}", agent.meta.id),
                            EventKind::ApprovalRequested,
                            Some(agent.meta.id.clone()),
                            Some(thread_id.to_string()),
                            Some(run.id.clone()),
                            correlation.clone(),
                            json!({ "approval": approval, "message": pause_msg }),
                        ));
                        run.status = RunStatus::WaitingApproval;
                        return Ok(run);
                    }
                    PolicyDecision::Deny { reason } => {
                        let _ = self.db.append_message(
                            thread_id,
                            "tool",
                            &format!("Tool `{}` denied by policy: {reason}", call.name),
                            Some(call.name.clone()),
                            Some(call.arguments.clone()),
                        )?;
                    }
                    PolicyDecision::Allow | PolicyDecision::AllowWithNotification => {
                        let _ = self.bus.publish(BusEvent::new(
                            format!("tool.{}.started", call.name),
                            EventKind::ToolCallStarted,
                            Some(agent.meta.id.clone()),
                            Some(thread_id.to_string()),
                            Some(run.id.clone()),
                            correlation.clone(),
                            json!({ "tool": call.name, "args": call.arguments }),
                        ));

                        let outcome = self
                            .tools
                            .execute(
                                agent,
                                thread_id,
                                &run.id,
                                &correlation,
                                &call.name,
                                &call.arguments,
                            )
                            .await;

                        match outcome {
                            Ok(val) => {
                                let waiting_auth = val
                                    .get("waiting_for_auth")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);

                                let content = serde_json::to_string_pretty(&val)
                                    .unwrap_or_else(|_| val.to_string());
                                let _ = self.db.append_message(
                                    thread_id,
                                    "tool",
                                    &content,
                                    Some(call.name.clone()),
                                    Some(call.arguments.clone()),
                                )?;

                                let _ = self.bus.publish(BusEvent::new(
                                    format!("tool.{}.completed", call.name),
                                    EventKind::ToolCallCompleted,
                                    Some(agent.meta.id.clone()),
                                    Some(thread_id.to_string()),
                                    Some(run.id.clone()),
                                    correlation.clone(),
                                    json!({ "tool": call.name, "waiting_for_auth": waiting_auth }),
                                ));

                                if waiting_auth {
                                    let _ = self.db.append_message(
                                        thread_id,
                                        "assistant",
                                        "Your browser session needs SSO/MFA sign-in. Please authenticate in the Playwright Chromium profile and reply `done` here so I can resume.",
                                        None,
                                        None,
                                    )?;
                                    let _ = self
                                        .db
                                        .update_run(&run.id, RunStatus::WaitingAuth, step, None);
                                    let _ = self.bus.publish(BusEvent::new(
                                        format!("agent.{}.waiting_auth", agent.meta.id),
                                        EventKind::AgentWaitingForAuth,
                                        Some(agent.meta.id.clone()),
                                        Some(thread_id.to_string()),
                                        Some(run.id.clone()),
                                        correlation,
                                        json!({ "tool": call.name }),
                                    ));
                                    run.status = RunStatus::WaitingAuth;
                                    return Ok(run);
                                }
                            }
                            Err(err) => {
                                warn!(tool = %call.name, %err, "Tool execution returned error");
                                let _ = self.db.append_message(
                                    thread_id,
                                    "tool",
                                    &format!("Tool `{}` error: {err}", call.name),
                                    Some(call.name.clone()),
                                    Some(call.arguments.clone()),
                                )?;
                            }
                        }
                    }
                }
            }
        }

        // Hit max_steps guardrail
        let err_msg = format!(
            "Run stopped after reaching max_steps guardrail ({max_steps})."
        );
        info!(agent_id = %agent.meta.id, run_id = %run.id, "{err_msg}");
        let _ = self
            .db
            .append_message(thread_id, "assistant", &err_msg, None, None);
        let _ = self
            .db
            .update_run(&run.id, RunStatus::Failed, max_steps, Some(err_msg.clone()));
        run.status = RunStatus::Failed;
        run.error = Some(err_msg);
        Ok(run)
    }

    fn build_chat_messages(
        &self,
        agent: &AgentDefinition,
        thread_id: &str,
    ) -> Result<Vec<ChatMessage>> {
        let memories = self.db.list_memories(&agent.meta.id)?;
        let memory_block = if memories.is_empty() {
            String::new()
        } else {
            let lines: Vec<String> = memories
                .into_iter()
                .map(|(k, v)| format!("- {k}: {v}"))
                .collect();
            format!("\n\n## Persistent Memory\n{}", lines.join("\n"))
        };

        let system_prompt = format!(
            "You are `{}` ({}), an autonomous agent running inside the Jarvis personal harness.\nYou support multimodal Vision: whenever a screenshot is attached or captured via `playwright_screenshot`, inspect all visible fields, warnings, and blank inputs, ask targeted clarifying questions before acting, and never claim a form was submitted unless the tool explicitly reports success.\n\n## Runbook\n{}{}",
            agent.meta.name, agent.meta.id, agent.instructions, memory_block
        );

        let mut msgs = vec![ChatMessage {
            role: "system".to_string(),
            content: system_prompt,
            images: Vec::new(),
            tool_call_id: None,
            name: None,
        }];

        for record in self.db.list_messages(thread_id, 40)? {
            let role = match record.role.as_str() {
                "user" | "assistant" | "system" => record.role,
                // Present persisted tool outputs cleanly as user/context records for cross-provider compatibility
                _ => "user".to_string(),
            };
            let (cleaned_content, images) = extract_embedded_images(&record.content);
            let content = if let Some(t) = record.tool_name {
                format!("[Tool output: {t}]\n{cleaned_content}")
            } else {
                cleaned_content
            };
            msgs.push(ChatMessage {
                role,
                content,
                images,
                tool_call_id: None,
                name: None,
            });
        }

        Ok(msgs)
    }
}

/// Extract `data:image/...;base64,...` strings from persisted message or JSON tool payloads
/// so multimodal vision models receive them as native `image_url` parts without bloating text tokens.
fn extract_embedded_images(raw: &str) -> (String, Vec<String>) {
    let mut images = Vec::new();
    if let Ok(mut parsed) = serde_json::from_str::<Value>(raw) {
        if let Some(url) = parsed
            .get("screenshot_data_url")
            .and_then(|v| v.as_str())
            .filter(|s| s.starts_with("data:image/"))
        {
            images.push(url.to_string());
            if let Some(obj) = parsed.as_object_mut() {
                obj.insert(
                    "screenshot_data_url".to_string(),
                    json!("[attached as multimodal image]"),
                );
            }
            let cleaned = serde_json::to_string_pretty(&parsed).unwrap_or_else(|_| raw.to_string());
            return (cleaned, images);
        }
    }
    (raw.to_string(), images)
}
