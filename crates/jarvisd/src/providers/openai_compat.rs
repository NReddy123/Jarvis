use crate::providers::{
    ChatMessage, ModelProvider, ProviderResponse, ToolCallRequest, ToolSpec,
};
use anyhow::{anyhow, Context, Result};
use async_trait::async_trait;
use jarvis_core::config::OpenAiCompatConfig;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;

/// Direct OpenAI-compatible HTTP provider.
/// Works with OpenAI, Azure OpenAI, Gemini OpenAI-compat endpoints, and local Ollama.
pub struct OpenAiCompatProvider {
    cfg: OpenAiCompatConfig,
    client: Client,
}

impl OpenAiCompatProvider {
    pub fn new(cfg: OpenAiCompatConfig) -> Self {
        let client = Client::builder()
            .timeout(Duration::from_secs(90))
            .build()
            .expect("failed to build reqwest client");
        Self { cfg, client }
    }
}

#[async_trait]
impl ModelProvider for OpenAiCompatProvider {
    fn name(&self) -> &str {
        "openai_compat"
    }

    async fn complete(
        &self,
        model_override: Option<&str>,
        messages: &[ChatMessage],
        tools: &[ToolSpec],
    ) -> Result<ProviderResponse> {
        let api_key = std::env::var(&self.cfg.api_key_env).unwrap_or_default();
        if api_key.trim().is_empty() && !self.cfg.base_url.contains("localhost") && !self.cfg.base_url.contains("127.0.0.1") {
            return Err(anyhow!(
                "missing API key in env var `{}` for openai_compat provider",
                self.cfg.api_key_env
            ));
        }

        let model = model_override
            .unwrap_or(&self.cfg.model)
            .to_string();
        let endpoint = format!(
            "{}/chat/completions",
            self.cfg.base_url.trim_end_matches('/')
        );

        let wire_messages: Vec<Value> = messages
            .iter()
            .map(|m| {
                let content_val = if m.images.is_empty() {
                    json!(m.content)
                } else {
                    let mut parts = vec![json!({
                        "type": "text",
                        "text": m.content,
                    })];
                    for img_url in &m.images {
                        parts.push(json!({
                            "type": "image_url",
                            "image_url": { "url": img_url },
                        }));
                    }
                    json!(parts)
                };

                let mut obj = json!({
                    "role": m.role,
                    "content": content_val,
                });
                if let Some(id) = &m.tool_call_id {
                    obj["tool_call_id"] = json!(id);
                }
                if let Some(name) = &m.name {
                    obj["name"] = json!(name);
                }
                obj
            })
            .collect();

        let mut body = json!({
            "model": model,
            "messages": wire_messages,
        });

        if !tools.is_empty() {
            let wire_tools: Vec<Value> = tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters,
                        }
                    })
                })
                .collect();
            body["tools"] = json!(wire_tools);
        }

        let mut req = self.client.post(&endpoint).json(&body);
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key);
        }

        let resp = req
            .send()
            .await
            .with_context(|| format!("failed to call openai_compat endpoint {endpoint}"))?;

        let status = resp.status();
        let raw_text = resp.text().await?;
        if !status.is_success() {
            return Err(anyhow!(
                "openai_compat API error ({status}): {raw_text}"
            ));
        }

        let parsed: Value = serde_json::from_str(&raw_text)
            .context("failed to parse openai_compat JSON response")?;

        let msg = parsed
            .pointer("/choices/0/message")
            .ok_or_else(|| anyhow!("missing choices[0].message in response"))?;

        let content = msg
            .get("content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let mut tool_calls = Vec::new();
        if let Some(arr) = msg.get("tool_calls").and_then(|v| v.as_array()) {
            for item in arr {
                let id = item
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("call_0")
                    .to_string();
                let name = item
                    .pointer("/function/name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let raw_args = item
                    .pointer("/function/arguments")
                    .and_then(|v| v.as_str())
                    .unwrap_or("{}");
                let arguments: Value =
                    serde_json::from_str(raw_args).unwrap_or_else(|_| json!({ "raw": raw_args }));
                if !name.is_empty() {
                    tool_calls.push(ToolCallRequest {
                        id,
                        name,
                        arguments,
                    });
                }
            }
        }

        Ok(ProviderResponse {
            content,
            tool_calls,
            provider_name: self.name().to_string(),
            model,
        })
    }
}
