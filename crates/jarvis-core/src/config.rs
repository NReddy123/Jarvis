use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JarvisConfig {
    #[serde(default)]
    pub daemon: DaemonConfig,
    #[serde(default)]
    pub guardrails: GuardrailsConfig,
    #[serde(default)]
    pub providers: ProvidersConfig,
    #[serde(default)]
    pub docker: DockerConfig,
    #[serde(default)]
    pub mcp_servers: Vec<McpServerConfig>,
}

impl Default for JarvisConfig {
    fn default() -> Self {
        Self {
            daemon: DaemonConfig::default(),
            guardrails: GuardrailsConfig::default(),
            providers: ProvidersConfig::default(),
            docker: DockerConfig::default(),
            mcp_servers: Vec::new(),
        }
    }
}

impl JarvisConfig {
    pub fn load(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = fs::read_to_string(path)
            .with_context(|| format!("failed to read config {}", path.display()))?;
        let mut cfg: JarvisConfig =
            toml::from_str(&raw).with_context(|| format!("invalid TOML in {}", path.display()))?;

        // Allow environment overrides for quick Windows setup
        if let Ok(default_provider) = std::env::var("JARVIS_DEFAULT_PROVIDER") {
            if !default_provider.trim().is_empty() {
                cfg.providers.default = default_provider;
            }
        }
        if let Ok(base_url) = std::env::var("JARVIS_OPENAI_BASE_URL") {
            if !base_url.trim().is_empty() {
                cfg.providers.openai_compat.base_url = base_url;
            }
        }
        if let Ok(model) = std::env::var("JARVIS_OPENAI_MODEL") {
            if !model.trim().is_empty() {
                cfg.providers.openai_compat.model = model;
            }
        }

        Ok(cfg)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DaemonConfig {
    #[serde(default = "default_bind_addr")]
    pub bind_addr: String,
    #[serde(default = "default_db_path")]
    pub db_path: String,
    #[serde(default = "default_agents_dir")]
    pub agents_dir: String,
    #[serde(default = "default_log_level")]
    pub log_level: String,
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            bind_addr: default_bind_addr(),
            db_path: default_db_path(),
            agents_dir: default_agents_dir(),
            log_level: default_log_level(),
        }
    }
}

fn default_bind_addr() -> String {
    "127.0.0.1:4789".to_string()
}

fn default_db_path() -> String {
    "./data/jarvis.db".to_string()
}

fn default_agents_dir() -> String {
    "./agents".to_string()
}

fn default_log_level() -> String {
    "info".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuardrailsConfig {
    #[serde(default = "default_max_hops")]
    pub max_event_hops: u8,
    #[serde(default = "default_max_steps")]
    pub default_max_steps: usize,
    #[serde(default = "default_approval_timeout")]
    pub approval_timeout_secs: u64,
}

impl Default for GuardrailsConfig {
    fn default() -> Self {
        Self {
            max_event_hops: default_max_hops(),
            default_max_steps: default_max_steps(),
            approval_timeout_secs: default_approval_timeout(),
        }
    }
}

fn default_max_hops() -> u8 {
    3
}

fn default_max_steps() -> usize {
    12
}

fn default_approval_timeout() -> u64 {
    86_400
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvidersConfig {
    #[serde(default = "default_provider_name")]
    pub default: String,
    #[serde(default)]
    pub openai_compat: OpenAiCompatConfig,
    #[serde(default)]
    pub copilot: CopilotSidecarConfig,
}

impl Default for ProvidersConfig {
    fn default() -> Self {
        Self {
            default: default_provider_name(),
            openai_compat: OpenAiCompatConfig::default(),
            copilot: CopilotSidecarConfig::default(),
        }
    }
}

fn default_provider_name() -> String {
    "openai_compat".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenAiCompatConfig {
    #[serde(default = "default_openai_base")]
    pub base_url: String,
    #[serde(default = "default_openai_model")]
    pub model: String,
    #[serde(default = "default_openai_key_env")]
    pub api_key_env: String,
}

impl Default for OpenAiCompatConfig {
    fn default() -> Self {
        Self {
            base_url: default_openai_base(),
            model: default_openai_model(),
            api_key_env: default_openai_key_env(),
        }
    }
}

fn default_openai_base() -> String {
    "https://api.openai.com/v1".to_string()
}

fn default_openai_model() -> String {
    "gpt-4o-mini".to_string()
}

fn default_openai_key_env() -> String {
    "JARVIS_OPENAI_API_KEY".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CopilotSidecarConfig {
    #[serde(default = "default_node_cmd")]
    pub command: String,
    #[serde(default = "default_copilot_args")]
    pub args: Vec<String>,
    #[serde(default = "default_copilot_model")]
    pub model: String,
    #[serde(default)]
    pub mock_mode: bool,
}

impl Default for CopilotSidecarConfig {
    fn default() -> Self {
        Self {
            command: default_node_cmd(),
            args: default_copilot_args(),
            model: default_copilot_model(),
            mock_mode: false,
        }
    }
}

fn default_node_cmd() -> String {
    "node".to_string()
}

fn default_copilot_args() -> Vec<String> {
    vec!["./sidecars/copilot-bridge/dist/index.js".to_string()]
}

fn default_copilot_model() -> String {
    "gpt-4.1".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DockerConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_python_image")]
    pub python_image: String,
    #[serde(default = "default_memory_limit")]
    pub memory_limit: String,
    #[serde(default = "default_cpu_limit")]
    pub cpu_limit: String,
    #[serde(default = "default_docker_timeout")]
    pub timeout_secs: u64,
}

impl Default for DockerConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            python_image: default_python_image(),
            memory_limit: default_memory_limit(),
            cpu_limit: default_cpu_limit(),
            timeout_secs: default_docker_timeout(),
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_python_image() -> String {
    "jarvis-python-sandbox:latest".to_string()
}

fn default_memory_limit() -> String {
    "512m".to_string()
}

fn default_cpu_limit() -> String {
    "1.0".to_string()
}

fn default_docker_timeout() -> u64 {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerConfig {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}
