pub mod agent;
pub mod config;
pub mod events;
pub mod policy;
pub mod protocol;

pub use agent::{
    AgentDefinition, AgentPermissions, ExecutionMode, FilesystemScope, NetworkScope, TriggerSpec,
    TrustTier,
};
pub use config::JarvisConfig;
pub use events::{BusEvent, CorrelationContext, EventKind};
pub use policy::{PolicyDecision, PolicyEvaluator};
pub use protocol::{
    AgentSummary, ApprovalDecisionRequest, ApprovalRecord, ApprovalStatus, CreateMessageRequest,
    HealthResponse, MessageRecord, RunRecord, RunStatus, ThreadRecord, TriggerAgentRequest,
};
