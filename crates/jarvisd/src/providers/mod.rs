pub mod copilot_sidecar;
pub mod openai_compat;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use jarvis_core::config::ProvidersConfig;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCallRequest {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderResponse {
    pub content: Option<String>,
    pub tool_calls: Vec<ToolCallRequest>,
    pub provider_name: String,
    pub model: String,
}

#[async_trait]
pub trait ModelProvider: Send + Sync {
    fn name(&self) -> &str;

    async fn complete(
        &self,
        model_override: Option<&str>,
        messages: &[ChatMessage],
        tools: &[ToolSpec],
    ) -> Result<ProviderResponse>;
}

pub struct ProviderRegistry {
    default_provider: String,
    providers: HashMap<String, Arc<dyn ModelProvider>>,
}

impl ProviderRegistry {
    pub fn from_config(cfg: &ProvidersConfig) -> Self {
        let mut providers: HashMap<String, Arc<dyn ModelProvider>> = HashMap::new();
        providers.insert(
            "openai_compat".to_string(),
            Arc::new(openai_compat::OpenAiCompatProvider::new(
                cfg.openai_compat.clone(),
            )),
        );
        providers.insert(
            "copilot".to_string(),
            Arc::new(copilot_sidecar::CopilotSidecarProvider::new(
                cfg.copilot.clone(),
            )),
        );
        Self {
            default_provider: cfg.default.clone(),
            providers,
        }
    }

    pub fn default_name(&self) -> &str {
        &self.default_provider
    }

    pub fn resolve(&self, override_name: Option<&str>) -> Result<Arc<dyn ModelProvider>> {
        let key = override_name.unwrap_or(&self.default_provider);
        self.providers
            .get(key)
            .cloned()
            .ok_or_else(|| anyhow!("unknown model provider `{key}`"))
    }
}
