use anyhow::{anyhow, Context, Result};
use jarvis_core::JarvisConfig;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/// Lightweight stdio JSON-RPC 2.0 MCP client.
/// Performs MCP `initialize` handshake followed by `tools/call`.
pub async fn invoke_mcp_tool(
    cfg: &JarvisConfig,
    server_name: &str,
    tool_name: &str,
    arguments: Value,
) -> Result<Value> {
    let server = cfg
        .mcp_servers
        .iter()
        .find(|s| s.name == server_name && s.enabled)
        .ok_or_else(|| {
            anyhow!(
                "MCP server `{server_name}` is not configured or enabled in jarvis.toml"
            )
        })?;

    let mut child = Command::new(&server.command)
        .args(&server.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| {
            format!(
                "failed to launch MCP server `{server_name}` (`{} {:?}`)",
                server.command, server.args
            )
        })?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| anyhow!("failed to open MCP stdin"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("failed to open MCP stdout"))?;

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "jarvisd", "version": "0.1.0" }
        }
    });
    let init_notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": arguments
        }
    });

    for msg in [&init_req, &init_notif, &call_req] {
        let mut line = serde_json::to_string(msg)?;
        line.push('\n');
        stdin.write_all(line.as_bytes()).await?;
    }
    stdin.flush().await?;
    drop(stdin);

    let mut lines = BufReader::new(stdout).lines();
    let mut call_result: Option<Value> = None;

    while let Some(line) = lines.next_line().await? {
        if let Ok(val) = serde_json::from_str::<Value>(&line) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                if let Some(err) = val.get("error") {
                    let _ = child.kill().await;
                    return Err(anyhow!("MCP `{server_name}.{tool_name}` error: {err}"));
                }
                call_result = val.get("result").cloned();
                break;
            }
        }
    }

    let _ = child.kill().await;

    let result = call_result.unwrap_or_else(|| {
        json!({
            "status": "no_response",
            "server": server_name,
            "tool": tool_name
        })
    });

    // Detect corporate SSO / MFA redirect hints for the Timesheet agent
    let serialized = result.to_string().to_lowercase();
    if serialized.contains("login.microsoftonline.com")
        || serialized.contains("sign in to your account")
        || serialized.contains("two-factor")
    {
        return Ok(json!({
            "waiting_for_auth": true,
            "message": "SSO or MFA login screen detected in Playwright profile. Please sign in manually in the persistent Chromium profile and reply to resume.",
            "raw": result
        }));
    }

    Ok(result)
}
