use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};

/// Posts an Adaptive Card / MessageCard summary to a Microsoft Teams Incoming Webhook.
pub async fn send_teams_card(args: &Value) -> Result<Value> {
    let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Jarvis Notification");
    let summary = args
        .get("summary")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("missing `summary` parameter"))?;

    let webhook_url = args
        .get("webhook_url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .or_else(|| std::env::var("TEAMS_WEBHOOK_URL").ok())
        .ok_or_else(|| anyhow!("missing `webhook_url` argument and TEAMS_WEBHOOK_URL env var"))?;

    let payload = json!({
        "@type": "MessageCard",
        "@context": "http://schema.org/extensions",
        "themeColor": "0078D4",
        "summary": title,
        "sections": [{
            "activityTitle": title,
            "text": summary,
            "markdown": true
        }]
    });

    let client = reqwest::Client::new();
    let resp = client
        .post(&webhook_url)
        .json(&payload)
        .send()
        .await
        .context("failed to send Teams webhook request")?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("Teams webhook returned {status}: {body}"));
    }

    Ok(json!({ "sent": true, "status": status.as_u16() }))
}
