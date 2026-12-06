use crate::providers::{
    ChatMessage, ModelProvider, ProviderResponse, ToolCallRequest, ToolSpec,
};
use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use jarvis_core::config::CopilotSidecarConfig;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use uuid::Uuid;

/// JSON-RPC 2.0 over stdio bridge to `sidecars/copilot-bridge` (Node/TypeScript Copilot SDK worker).
pub struct CopilotSidecarProvider {
    cfg: CopilotSidecarConfig,
}

impl CopilotSidecarProvider {
    pub fn new(cfg: CopilotSidecarConfig) -> Self {
        Self { cfg }
    }
}

#[async_trait]
impl ModelProvider for CopilotSidecarProvider {
    fn name(&self) -> &str {
        "copilot"
    }

    async fn complete(
        &self,
        model_override: Option<&str>,
        messages: &[ChatMessage],
        tools: &[ToolSpec],
    ) -> Result<ProviderResponse> {
        let model = model_override.unwrap_or(&self.cfg.model).to_string();

        let mut cmd = Command::new(&self.cfg.command);
        cmd.args(&self.cfg.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if self.cfg.mock_mode {
            cmd.env("JARVIS_COPILOT_MOCK", "1");
        }

        let mut child = cmd.spawn().with_context(|| {
            format!(
                "failed to spawn Copilot SDK sidecar (`{} {:?}`). Run `npm run build` in sidecars/copilot-bridge.",
                self.cfg.command, self.cfg.args
            )
        })?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("failed to open sidecar stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("failed to open sidecar stdout"))?;

        let rpc_id = Uuid::new_v4().to_string();
        let request = json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "method": "copilot.complete",
            "params": {
                "model": model,
                "messages": messages,
                "tools": tools,
                "stream": false,
            }
        });

        let mut line = serde_json::to_string(&request)?;
        line.push('\n');
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;
        drop(stdin);

        let mut reader = BufReader::new(stdout).lines();
        let mut parsed: Option<Value> = None;
        while let Some(raw_line) = reader.next_line().await? {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let frame: Value = serde_json::from_str(trimmed)
                .context("invalid JSON-RPC payload from Copilot sidecar")?;
            // Skip JSON-RPC streaming notifications (e.g. method === "copilot.delta")
            if frame.get("id").and_then(|v| v.as_str()) == Some(rpc_id.as_str()) {
                parsed = Some(frame);
                break;
            }
        }

        let _ = child.wait().await;

        let parsed = parsed.ok_or_else(|| {
            anyhow!("Copilot sidecar closed stdout without a matching JSON-RPC response")
        })?;

        if let Some(err) = parsed.get("error") {
            return Err(anyhow!("Copilot sidecar error: {err}"));
        }

        let result = parsed
            .get("result")
            .ok_or_else(|| anyhow!("missing `result` in Copilot sidecar JSON-RPC response"))?;

        let content = result
            .get("content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let tool_calls: Vec<ToolCallRequest> = result
            .get("tool_calls")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();

        Ok(ProviderResponse {
            content,
            tool_calls,
            provider_name: self.name().to_string(),
            model,
        })
    }
}
