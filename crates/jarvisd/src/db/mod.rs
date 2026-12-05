use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use jarvis_core::{
    ApprovalRecord, ApprovalStatus, BusEvent, CorrelationContext, EventKind, MessageRecord,
    RunRecord, RunStatus, ThreadRecord,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use uuid::Uuid;

const MIGRATION_001: &str = include_str!("migrations/001_initial.sql");

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).with_context(|| {
                    format!("failed to create database directory {}", parent.display())
                })?;
            }
        }

        let conn = Connection::open(path)
            .with_context(|| format!("failed to open SQLite database at {}", path.display()))?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;

        conn.execute_batch(MIGRATION_001)
            .context("failed to apply 001_initial.sql migration")?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn create_thread(&self, agent_id: &str, title: &str) -> Result<ThreadRecord> {
        let now = Utc::now();
        let record = ThreadRecord {
            id: Uuid::new_v4().to_string(),
            agent_id: agent_id.to_string(),
            title: title.to_string(),
            status: "active".to_string(),
            created_at: now,
            updated_at: now,
        };
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO threads (id, agent_id, title, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                record.id,
                record.agent_id,
                record.title,
                record.status,
                record.created_at.to_rfc3339(),
                record.updated_at.to_rfc3339(),
            ],
        )?;
        Ok(record)
    }

    pub fn get_or_create_default_thread(
        &self,
        agent_id: &str,
        default_title: &str,
    ) -> Result<ThreadRecord> {
        {
            let conn = self.conn.lock().expect("db mutex poisoned");
            let mut stmt = conn.prepare(
                "SELECT id, agent_id, title, status, created_at, updated_at
                 FROM threads
                 WHERE agent_id = ?1
                 ORDER BY updated_at DESC
                 LIMIT 1",
            )?;
            let existing = stmt
                .query_row(params![agent_id], |row| {
                    Ok(ThreadRecord {
                        id: row.get(0)?,
                        agent_id: row.get(1)?,
                        title: row.get(2)?,
                        status: row.get(3)?,
                        created_at: parse_dt(&row.get::<_, String>(4)?),
                        updated_at: parse_dt(&row.get::<_, String>(5)?),
                    })
                })
                .optional()?;
            if let Some(thread) = existing {
                return Ok(thread);
            }
        }
        self.create_thread(agent_id, default_title)
    }

    pub fn get_thread(&self, thread_id: &str) -> Result<Option<ThreadRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, title, status, created_at, updated_at
             FROM threads WHERE id = ?1",
        )?;
        let res = stmt
            .query_row(params![thread_id], |row| {
                Ok(ThreadRecord {
                    id: row.get(0)?,
                    agent_id: row.get(1)?,
                    title: row.get(2)?,
                    status: row.get(3)?,
                    created_at: parse_dt(&row.get::<_, String>(4)?),
                    updated_at: parse_dt(&row.get::<_, String>(5)?),
                })
            })
            .optional()?;
        Ok(res)
    }

    pub fn list_threads(&self) -> Result<Vec<ThreadRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, title, status, created_at, updated_at
             FROM threads
             ORDER BY updated_at DESC
             LIMIT 100",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ThreadRecord {
                id: row.get(0)?,
                agent_id: row.get(1)?,
                title: row.get(2)?,
                status: row.get(3)?,
                created_at: parse_dt(&row.get::<_, String>(4)?),
                updated_at: parse_dt(&row.get::<_, String>(5)?),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn append_message(
        &self,
        thread_id: &str,
        role: &str,
        content: &str,
        tool_name: Option<String>,
        tool_args: Option<Value>,
    ) -> Result<MessageRecord> {
        let now = Utc::now();
        let record = MessageRecord {
            id: Uuid::new_v4().to_string(),
            thread_id: thread_id.to_string(),
            role: role.to_string(),
            content: content.to_string(),
            tool_name,
            tool_args,
            created_at: now,
        };
        let tool_args_json = record
            .tool_args
            .as_ref()
            .map(|v| serde_json::to_string(v).unwrap_or_default());

        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO messages (id, thread_id, role, content, tool_name, tool_args_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                record.id,
                record.thread_id,
                record.role,
                record.content,
                record.tool_name,
                tool_args_json,
                record.created_at.to_rfc3339(),
            ],
        )?;
        conn.execute(
            "UPDATE threads SET updated_at = ?1 WHERE id = ?2",
            params![now.to_rfc3339(), thread_id],
        )?;
        Ok(record)
    }

    pub fn list_messages(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, thread_id, role, content, tool_name, tool_args_json, created_at
             FROM messages
             WHERE thread_id = ?1
             ORDER BY created_at ASC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![thread_id, limit as i64], |row| {
            let tool_args_str: Option<String> = row.get(5)?;
            let tool_args = tool_args_str.and_then(|s| serde_json::from_str(&s).ok());
            Ok(MessageRecord {
                id: row.get(0)?,
                thread_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                tool_name: row.get(4)?,
                tool_args,
                created_at: parse_dt(&row.get::<_, String>(6)?),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn create_run(
        &self,
        agent_id: &str,
        thread_id: &str,
        correlation_id: &str,
        trigger_source: &str,
    ) -> Result<RunRecord> {
        let now = Utc::now();
        let record = RunRecord {
            id: Uuid::new_v4().to_string(),
            agent_id: agent_id.to_string(),
            thread_id: thread_id.to_string(),
            correlation_id: correlation_id.to_string(),
            trigger_source: trigger_source.to_string(),
            status: RunStatus::Running,
            steps_taken: 0,
            error: None,
            started_at: now,
            finished_at: None,
        };
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO runs (id, agent_id, thread_id, correlation_id, trigger_source, status, steps_taken, started_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
            params![
                record.id,
                record.agent_id,
                record.thread_id,
                record.correlation_id,
                record.trigger_source,
                record.status.as_str(),
                record.started_at.to_rfc3339(),
            ],
        )?;
        Ok(record)
    }

    pub fn update_run(
        &self,
        run_id: &str,
        status: RunStatus,
        steps_taken: usize,
        error: Option<String>,
    ) -> Result<()> {
        let finished_at = match status {
            RunStatus::Completed | RunStatus::Failed => Some(Utc::now().to_rfc3339()),
            _ => None,
        };
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE runs
             SET status = ?1, steps_taken = ?2, error = ?3, finished_at = COALESCE(?4, finished_at)
             WHERE id = ?5",
            params![
                status.as_str(),
                steps_taken as i64,
                error,
                finished_at,
                run_id,
            ],
        )?;
        Ok(())
    }

    pub fn list_runs(&self, limit: usize) -> Result<Vec<RunRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, thread_id, correlation_id, trigger_source, status, steps_taken, error, started_at, finished_at
             FROM runs
             ORDER BY started_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let finished_str: Option<String> = row.get(9)?;
            Ok(RunRecord {
                id: row.get(0)?,
                agent_id: row.get(1)?,
                thread_id: row.get(2)?,
                correlation_id: row.get(3)?,
                trigger_source: row.get(4)?,
                status: RunStatus::from_db(&row.get::<_, String>(5)?),
                steps_taken: row.get::<_, i64>(6)?.max(0) as usize,
                error: row.get(7)?,
                started_at: parse_dt(&row.get::<_, String>(8)?),
                finished_at: finished_str.map(|s| parse_dt(&s)),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn create_approval(
        &self,
        run_id: &str,
        thread_id: &str,
        agent_id: &str,
        tool_name: &str,
        tool_args: Value,
        reason: &str,
    ) -> Result<ApprovalRecord> {
        let now = Utc::now();
        let record = ApprovalRecord {
            id: Uuid::new_v4().to_string(),
            run_id: run_id.to_string(),
            thread_id: thread_id.to_string(),
            agent_id: agent_id.to_string(),
            tool_name: tool_name.to_string(),
            tool_args,
            reason: reason.to_string(),
            status: ApprovalStatus::Pending,
            decision_note: None,
            created_at: now,
            decided_at: None,
        };
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO approvals (id, run_id, thread_id, agent_id, tool_name, tool_args_json, reason, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8)",
            params![
                record.id,
                record.run_id,
                record.thread_id,
                record.agent_id,
                record.tool_name,
                serde_json::to_string(&record.tool_args)?,
                record.reason,
                record.created_at.to_rfc3339(),
            ],
        )?;
        Ok(record)
    }

    pub fn decide_approval(
        &self,
        approval_id: &str,
        approved: bool,
        note: Option<String>,
    ) -> Result<Option<ApprovalRecord>> {
        let status = if approved {
            ApprovalStatus::Approved
        } else {
            ApprovalStatus::Rejected
        };
        let now = Utc::now();
        {
            let conn = self.conn.lock().expect("db mutex poisoned");
            let updated = conn.execute(
                "UPDATE approvals
                 SET status = ?1, decision_note = ?2, decided_at = ?3
                 WHERE id = ?4 AND status = 'pending'",
                params![status.as_str(), note, now.to_rfc3339(), approval_id],
            )?;
            if updated == 0 {
                return Ok(None);
            }
        }
        self.get_approval(approval_id)
    }

    pub fn get_approval(&self, approval_id: &str) -> Result<Option<ApprovalRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, run_id, thread_id, agent_id, tool_name, tool_args_json, reason, status, decision_note, created_at, decided_at
             FROM approvals WHERE id = ?1",
        )?;
        let res = stmt
            .query_row(params![approval_id], |row| {
                let args_str: String = row.get(5)?;
                let decided_str: Option<String> = row.get(10)?;
                Ok(ApprovalRecord {
                    id: row.get(0)?,
                    run_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    agent_id: row.get(3)?,
                    tool_name: row.get(4)?,
                    tool_args: serde_json::from_str(&args_str).unwrap_or(Value::Null),
                    reason: row.get(6)?,
                    status: ApprovalStatus::from_db(&row.get::<_, String>(7)?),
                    decision_note: row.get(8)?,
                    created_at: parse_dt(&row.get::<_, String>(9)?),
                    decided_at: decided_str.map(|s| parse_dt(&s)),
                })
            })
            .optional()?;
        Ok(res)
    }

    pub fn list_approvals(&self, only_pending: bool) -> Result<Vec<ApprovalRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = if only_pending {
            "SELECT id, run_id, thread_id, agent_id, tool_name, tool_args_json, reason, status, decision_note, created_at, decided_at
             FROM approvals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 100"
        } else {
            "SELECT id, run_id, thread_id, agent_id, tool_name, tool_args_json, reason, status, decision_note, created_at, decided_at
             FROM approvals ORDER BY created_at DESC LIMIT 100"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |row| {
            let args_str: String = row.get(5)?;
            let decided_str: Option<String> = row.get(10)?;
            Ok(ApprovalRecord {
                id: row.get(0)?,
                run_id: row.get(1)?,
                thread_id: row.get(2)?,
                agent_id: row.get(3)?,
                tool_name: row.get(4)?,
                tool_args: serde_json::from_str(&args_str).unwrap_or(Value::Null),
                reason: row.get(6)?,
                status: ApprovalStatus::from_db(&row.get::<_, String>(7)?),
                decision_note: row.get(8)?,
                created_at: parse_dt(&row.get::<_, String>(9)?),
                decided_at: decided_str.map(|s| parse_dt(&s)),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn count_pending_approvals(&self) -> Result<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM approvals WHERE status = 'pending'",
            [],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn insert_event(&self, event: &BusEvent) -> Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO events (id, topic, kind, agent_id, thread_id, run_id, correlation_id, hop_count, causation_event_id, payload_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                event.id,
                event.topic,
                serde_json::to_string(&event.kind)?.trim_matches('"'),
                event.agent_id,
                event.thread_id,
                event.run_id,
                event.correlation.correlation_id,
                event.correlation.hop_count as i64,
                event.correlation.causation_event_id,
                serde_json::to_string(&event.payload)?,
                event.created_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn list_events(&self, limit: usize) -> Result<Vec<BusEvent>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, topic, kind, agent_id, thread_id, run_id, correlation_id, hop_count, causation_event_id, payload_json, created_at
             FROM events
             ORDER BY created_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let kind_str: String = row.get(2)?;
            let kind: EventKind = serde_json::from_str(&format!("\"{kind_str}\""))
                .unwrap_or(EventKind::CustomTopic);
            let payload_str: String = row.get(9)?;
            Ok(BusEvent {
                id: row.get(0)?,
                topic: row.get(1)?,
                kind,
                agent_id: row.get(3)?,
                thread_id: row.get(4)?,
                run_id: row.get(5)?,
                correlation: CorrelationContext {
                    correlation_id: row.get(6)?,
                    hop_count: row.get::<_, i64>(7)?.clamp(0, 255) as u8,
                    causation_event_id: row.get(8)?,
                },
                payload: serde_json::from_str(&payload_str).unwrap_or(Value::Null),
                created_at: parse_dt(&row.get::<_, String>(10)?),
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_memory(&self, scope: &str, key: &str, value: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO memories (id, scope, key, value, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![Uuid::new_v4().to_string(), scope, key, value, now],
        )?;
        Ok(())
    }

    pub fn list_memories(&self, scope: &str) -> Result<Vec<(String, String)>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT key, value FROM memories WHERE scope = ?1 OR scope = 'global' ORDER BY updated_at DESC LIMIT 30",
        )?;
        let rows = stmt.query_map(params![scope], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }
}

fn parse_dt(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}
