use crate::agent::{AgentDefinition, TrustTier};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PolicyDecision {
    Allow,
    AllowWithNotification,
    RequireApproval { reason: String },
    Deny { reason: String },
}

pub struct PolicyEvaluator;

impl PolicyEvaluator {
    /// Evaluate whether an agent may execute `tool_name` autonomously or must pause for approval.
    pub fn evaluate(
        agent: &AgentDefinition,
        tool_name: &str,
        declared_risk: TrustTier,
    ) -> PolicyDecision {
        // Explicit deny/gate list always wins
        if agent
            .meta
            .permissions
            .require_approval_tools
            .iter()
            .any(|t| t == tool_name || t == "*")
        {
            return PolicyDecision::RequireApproval {
                reason: format!("Tool `{tool_name}` is explicitly gated in AGENT.md"),
            };
        }

        // Explicit auto-approve list allows low/medium tools without interruption
        if agent
            .meta
            .permissions
            .auto_approve_tools
            .iter()
            .any(|t| t == tool_name)
        {
            return PolicyDecision::Allow;
        }

        match declared_risk {
            TrustTier::AutoRun => PolicyDecision::Allow,
            TrustTier::Notify => PolicyDecision::AllowWithNotification,
            TrustTier::RequireApproval => PolicyDecision::RequireApproval {
                reason: format!(
                    "Tool `{tool_name}` modifies external or local state and requires approval"
                ),
            },
        }
    }
}
