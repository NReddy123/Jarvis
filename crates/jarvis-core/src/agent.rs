use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkScope {
    None,
    Restricted,
    Open,
}

impl Default for NetworkScope {
    fn default() -> Self {
        Self::Restricted
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum FilesystemScope {
    ReadOnly,
    IsolatedWrite,
    FullAccess,
}

impl Default for FilesystemScope {
    fn default() -> Self {
        Self::ReadOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ExecutionMode {
    SandboxOnly,
    HostAllowed,
}

impl Default for ExecutionMode {
    fn default() -> Self {
        Self::SandboxOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TrustTier {
    AutoRun,
    Notify,
    RequireApproval,
}

impl Default for TrustTier {
    fn default() -> Self {
        Self::RequireApproval
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentPermissions {
    #[serde(default)]
    pub network: NetworkScope,
    #[serde(default)]
    pub filesystem: FilesystemScope,
    #[serde(default)]
    pub execution: ExecutionMode,
    /// Tools allowed to execute autonomously without human approval.
    #[serde(default)]
    pub auto_approve_tools: Vec<String>,
    /// Tools that always pause for explicit human approval.
    #[serde(default)]
    pub require_approval_tools: Vec<String>,
}

impl Default for AgentPermissions {
    fn default() -> Self {
        Self {
            network: NetworkScope::Restricted,
            filesystem: FilesystemScope::ReadOnly,
            execution: ExecutionMode::SandboxOnly,
            auto_approve_tools: Vec::new(),
            require_approval_tools: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum TriggerSpec {
    Cron {
        /// Standard 6-field cron expression (sec min hour dom month dow)
        expression: String,
    },
    Interval {
        /// Polling interval in seconds
        every_secs: u64,
    },
    Event {
        /// Subscribe to an internal event bus topic (e.g. "agent.completed")
        topic: String,
    },
    Manual,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentFrontmatter {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// Optional provider override ("openai_compat" or "copilot")
    #[serde(default)]
    pub provider: Option<String>,
    /// Optional model override
    #[serde(default)]
    pub model: Option<String>,
    /// Maximum tool-call loop steps per run
    #[serde(default = "default_max_steps")]
    pub max_steps: usize,
    #[serde(default)]
    pub triggers: Vec<TriggerSpec>,
    #[serde(default)]
    pub mcp_servers: Vec<String>,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub permissions: AgentPermissions,
}

fn default_version() -> String {
    "1.0.0".to_string()
}

fn default_enabled() -> bool {
    true
}

fn default_max_steps() -> usize {
    10
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDefinition {
    pub meta: AgentFrontmatter,
    pub instructions: String,
    pub source_path: PathBuf,
}

impl AgentDefinition {
    /// Parse an `AGENT.md` file formatted with YAML frontmatter delimited by `---`.
    pub fn from_markdown_file(path: &Path) -> Result<Self> {
        let raw = fs::read_to_string(path)
            .with_context(|| format!("failed to read agent file {}", path.display()))?;
        Self::from_markdown_str(&raw, path.to_path_buf())
    }

    pub fn from_markdown_str(raw: &str, source_path: PathBuf) -> Result<Self> {
        let normalized = raw.replace("\r\n", "\n");
        let trimmed = normalized.trim_start();
        if !trimmed.starts_with("---\n") {
            return Err(anyhow!(
                "AGENT.md at {} must start with YAML frontmatter (`---`)",
                source_path.display()
            ));
        }
        let rest = &trimmed[4..];
        let end_idx = rest.find("\n---\n").ok_or_else(|| {
            anyhow!(
                "AGENT.md at {} is missing closing frontmatter delimiter (`---`)",
                source_path.display()
            )
        })?;

        let yaml_block = &rest[..end_idx];
        let markdown_body = rest[end_idx + 5..].trim().to_string();

        let meta: AgentFrontmatter = serde_yaml::from_str(yaml_block).with_context(|| {
            format!(
                "failed to parse YAML frontmatter in {}",
                source_path.display()
            )
        })?;

        if meta.id.trim().is_empty() {
            return Err(anyhow!("agent id cannot be empty in {}", source_path.display()));
        }

        Ok(Self {
            meta,
            instructions: markdown_body,
            source_path,
        })
    }
}

/// Discover all `agents/<folder>/AGENT.md` files under `agents_dir`.
pub fn load_agents_from_dir(agents_dir: &Path) -> Result<Vec<AgentDefinition>> {
    let mut agents = Vec::new();
    if !agents_dir.exists() {
        return Ok(agents);
    }

    for entry in fs::read_dir(agents_dir)
        .with_context(|| format!("failed to read agents directory {}", agents_dir.display()))?
    {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            let candidate = path.join("AGENT.md");
            if candidate.exists() {
                agents.push(AgentDefinition::from_markdown_file(&candidate)?);
            }
        }
    }

    agents.sort_by(|a, b| a.meta.id.cmp(&b.meta.id));
    Ok(agents)
}
