use crate::runtime::AgentRuntime;
use chrono::Utc;
use cron::Schedule;
use jarvis_core::{AgentDefinition, CorrelationContext, TriggerSpec};
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tracing::{error, info, warn};

/// Spawns cron, interval, and event-topic trigger loops for all enabled agents.
pub fn spawn_schedulers(
    agents: Vec<AgentDefinition>,
    runtime: Arc<AgentRuntime>,
    shutdown_rx: watch::Receiver<bool>,
) {
    for agent in agents {
        if !agent.meta.enabled {
            info!(agent_id = %agent.meta.id, "Agent disabled; skipping triggers");
            continue;
        }

        for trigger in agent.meta.triggers.clone() {
            match trigger {
                TriggerSpec::Cron { expression } => {
                    spawn_cron_trigger(
                        agent.meta.id.clone(),
                        expression,
                        runtime.clone(),
                        shutdown_rx.clone(),
                    );
                }
                TriggerSpec::Interval { every_secs } => {
                    spawn_interval_trigger(
                        agent.meta.id.clone(),
                        every_secs.max(15),
                        runtime.clone(),
                        shutdown_rx.clone(),
                    );
                }
                TriggerSpec::Event { topic } => {
                    spawn_event_trigger(
                        agent.meta.id.clone(),
                        topic,
                        runtime.clone(),
                        shutdown_rx.clone(),
                    );
                }
                TriggerSpec::Manual => {}
            }
        }
    }
}

fn spawn_cron_trigger(
    agent_id: String,
    expression: String,
    runtime: Arc<AgentRuntime>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let schedule = match Schedule::from_str(&expression) {
        Ok(s) => s,
        Err(err) => {
            error!(agent_id = %agent_id, expression = %expression, %err, "Invalid cron expression");
            return;
        }
    };

    tokio::spawn(async move {
        info!(agent_id = %agent_id, expression = %expression, "Cron trigger active");
        loop {
            let next = match schedule.upcoming(Utc).next() {
                Some(dt) => dt,
                None => break,
            };
            let wait_secs = (next - Utc::now()).num_seconds().max(1) as u64;
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(wait_secs)) => {
                    info!(agent_id = %agent_id, "Firing scheduled cron trigger");
                    let rt = runtime.clone();
                    let id = agent_id.clone();
                    tokio::spawn(async move {
                        if let Err(err) = rt.trigger_agent(&id, None, None, "cron", CorrelationContext::root()).await {
                            error!(agent_id = %id, %err, "Cron agent run failed");
                        }
                    });
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });
}

fn spawn_interval_trigger(
    agent_id: String,
    every_secs: u64,
    runtime: Arc<AgentRuntime>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        info!(agent_id = %agent_id, every_secs, "Interval polling trigger active");
        let mut ticker = tokio::time::interval(Duration::from_secs(every_secs));
        // Skip the immediate startup tick so the daemon finishes booting cleanly first
        ticker.tick().await;
        loop {
            tokio::select! {
                _ = ticker.tick() => {
                    info!(agent_id = %agent_id, "Firing interval polling trigger");
                    let rt = runtime.clone();
                    let id = agent_id.clone();
                    tokio::spawn(async move {
                        if let Err(err) = rt.trigger_agent(&id, None, None, "interval", CorrelationContext::root()).await {
                            error!(agent_id = %id, %err, "Interval agent run failed");
                        }
                    });
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });
}

fn spawn_event_trigger(
    agent_id: String,
    topic: String,
    runtime: Arc<AgentRuntime>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut bus_rx = runtime.bus.subscribe();
    tokio::spawn(async move {
        info!(agent_id = %agent_id, topic = %topic, "Event bus subscription active");
        loop {
            tokio::select! {
                recv = bus_rx.recv() => {
                    match recv {
                        Ok(event) if event.topic == topic => {
                            // Never let an agent trigger itself directly on the same correlation chain
                            if event.agent_id.as_deref() == Some(agent_id.as_str()) {
                                continue;
                            }
                            let next_corr = event.correlation.next_hop(&event.id);
                            let prompt = format!(
                                "Triggered by event `{}` (correlation {}):\n{}",
                                event.topic,
                                next_corr.correlation_id,
                                serde_json::to_string_pretty(&event.payload).unwrap_or_default()
                            );
                            let rt = runtime.clone();
                            let id = agent_id.clone();
                            tokio::spawn(async move {
                                if let Err(err) = rt.trigger_agent(&id, Some(prompt), None, "event_bus", next_corr).await {
                                    warn!(agent_id = %id, %err, "Event-triggered agent run skipped or failed");
                                }
                            });
                        }
                        Ok(_) => {}
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                            warn!(agent_id = %agent_id, skipped = n, "Event subscriber lagged");
                        }
                        Err(_) => break,
                    }
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    });
}
