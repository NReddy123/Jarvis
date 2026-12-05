use crate::runtime::AgentRuntime;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use jarvis_core::{
    ApprovalDecisionRequest, CorrelationContext, CreateMessageRequest, HealthResponse,
    TriggerAgentRequest,
};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tower_http::cors::{Any, CorsLayer};

#[derive(Debug, Deserialize)]
struct ApprovalQuery {
    #[serde(default)]
    pending_only: bool,
}

pub fn build_router(runtime: Arc<AgentRuntime>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    Router::new()
        .route("/api/health", get(health))
        .route("/api/agents", get(list_agents))
        .route("/api/agents/:id/trigger", post(trigger_agent))
        .route("/api/threads", get(list_threads))
        .route("/api/threads/:id/messages", get(list_messages).post(post_message))
        .route("/api/approvals", get(list_approvals))
        .route("/api/approvals/:id/decide", post(decide_approval))
        .route("/api/events", get(list_events))
        .route("/api/runs", get(list_runs))
        .route("/ws", get(ws_handler))
        .layer(cors)
        .with_state(runtime)
}

async fn health(State(rt): State<Arc<AgentRuntime>>) -> impl IntoResponse {
    let pending = rt.db.count_pending_approvals().unwrap_or(0);
    let resp = HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        default_provider: rt.providers.default_name().to_string(),
        loaded_agents: rt.list_agent_summaries().len(),
        pending_approvals: pending,
        uptime_secs: rt.started_at.elapsed().as_secs(),
    };
    Json(resp)
}

async fn list_agents(State(rt): State<Arc<AgentRuntime>>) -> impl IntoResponse {
    Json(rt.list_agent_summaries())
}

async fn trigger_agent(
    State(rt): State<Arc<AgentRuntime>>,
    Path(agent_id): Path<String>,
    Json(req): Json<TriggerAgentRequest>,
) -> impl IntoResponse {
    match rt
        .trigger_agent(
            &agent_id,
            req.prompt,
            req.thread_id,
            "manual",
            CorrelationContext::root(),
        )
        .await
    {
        Ok(run) => (StatusCode::OK, Json(json!(run))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_threads(State(rt): State<Arc<AgentRuntime>>) -> impl IntoResponse {
    match rt.db.list_threads() {
        Ok(threads) => (StatusCode::OK, Json(json!(threads))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_messages(
    State(rt): State<Arc<AgentRuntime>>,
    Path(thread_id): Path<String>,
) -> impl IntoResponse {
    match rt.db.list_messages(&thread_id, 200) {
        Ok(msgs) => (StatusCode::OK, Json(json!(msgs))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn post_message(
    State(rt): State<Arc<AgentRuntime>>,
    Path(thread_id): Path<String>,
    Json(req): Json<CreateMessageRequest>,
) -> impl IntoResponse {
    match rt.handle_user_reply(&thread_id, &req.content).await {
        Ok(run) => (StatusCode::OK, Json(json!(run))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_approvals(
    State(rt): State<Arc<AgentRuntime>>,
    Query(q): Query<ApprovalQuery>,
) -> impl IntoResponse {
    match rt.db.list_approvals(q.pending_only) {
        Ok(items) => (StatusCode::OK, Json(json!(items))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn decide_approval(
    State(rt): State<Arc<AgentRuntime>>,
    Path(approval_id): Path<String>,
    Json(req): Json<ApprovalDecisionRequest>,
) -> impl IntoResponse {
    match rt.resolve_approval(&approval_id, req.approved, req.note).await {
        Ok(record) => (StatusCode::OK, Json(json!(record))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_events(State(rt): State<Arc<AgentRuntime>>) -> impl IntoResponse {
    match rt.db.list_events(100) {
        Ok(events) => (StatusCode::OK, Json(json!(events))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_runs(State(rt): State<Arc<AgentRuntime>>) -> impl IntoResponse {
    match rt.db.list_runs(50) {
        Ok(runs) => (StatusCode::OK, Json(json!(runs))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(rt): State<Arc<AgentRuntime>>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws(socket, rt))
}

async fn handle_ws(socket: WebSocket, rt: Arc<AgentRuntime>) {
    let (mut sender, mut receiver) = socket.split();
    let mut bus_rx = rt.bus.subscribe();

    let forward_task = tokio::spawn(async move {
        while let Ok(event) = bus_rx.recv().await {
            if let Ok(text) = serde_json::to_string(&event) {
                if sender.send(Message::Text(text)).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }

    forward_task.abort();
}
