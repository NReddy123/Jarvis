use anyhow::{anyhow, Context, Result};
use jarvis_core::JarvisConfig;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/// Execute a single MCP tool call over stdio JSON-RPC 2.0.
pub async fn invoke_mcp_tool(
    cfg: &JarvisConfig,
    server_name: &str,
    tool_name: &str,
    arguments: Value,
) -> Result<Value> {
    let mut results = invoke_mcp_sequence(cfg, server_name, &[(tool_name, arguments)]).await?;
    Ok(results.pop().unwrap_or_else(|| {
        json!({
            "status": "no_response",
            "server": server_name,
            "tool": tool_name
        })
    }))
}

/// Execute an ordered sequence of MCP tool calls inside ONE stdio process session
/// (e.g., `browser_navigate` -> `browser_snapshot` -> `browser_take_screenshot`),
/// so browser state persists across steps without closing Chromium between calls.
pub async fn invoke_mcp_sequence(
    cfg: &JarvisConfig,
    server_name: &str,
    calls: &[(&str, Value)],
) -> Result<Vec<Value>> {
    let server = cfg
        .mcp_servers
        .iter()
        .find(|s| s.name == server_name && s.enabled)
        .ok_or_else(|| {
            anyhow!("MCP server `{server_name}` is not configured or enabled in jarvis.toml")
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
    let mut lines = BufReader::new(stdout).lines();

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "jarvisd", "version": "0.2.0" }
        }
    });
    let mut init_line = serde_json::to_string(&init_req)?;
    init_line.push('\n');
    stdin.write_all(init_line.as_bytes()).await?;
    stdin.flush().await?;

    // Wait for initialize response (id = 1)
    while let Some(line) = lines.next_line().await? {
        if let Ok(val) = serde_json::from_str::<Value>(&line) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(1) {
                if let Some(err) = val.get("error") {
                    let _ = child.kill().await;
                    return Err(anyhow!("MCP `{server_name}` initialize error: {err}"));
                }
                break;
            }
        }
    }

    let init_notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let mut notif_line = serde_json::to_string(&init_notif)?;
    notif_line.push('\n');
    stdin.write_all(notif_line.as_bytes()).await?;
    stdin.flush().await?;

    let mut outputs = Vec::with_capacity(calls.len());
    let mut next_id: i64 = 2;

    for (tool_name, arguments) in calls {
        let req_id = next_id;
        next_id += 1;

        let call_req = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {
                "name": tool_name,
                "arguments": arguments
            }
        });
        let mut line = serde_json::to_string(&call_req)?;
        line.push('\n');
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;

        let mut call_result: Option<Value> = None;
        while let Some(resp_line) = lines.next_line().await? {
            if let Ok(val) = serde_json::from_str::<Value>(&resp_line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(req_id) {
                    if let Some(err) = val.get("error") {
                        let _ = child.kill().await;
                        return Err(anyhow!("MCP `{server_name}.{tool_name}` error: {err}"));
                    }
                    call_result = val.get("result").cloned();
                    break;
                }
            }
        }

        let result = call_result.unwrap_or_else(|| {
            json!({
                "status": "no_response",
                "server": server_name,
                "tool": tool_name
            })
        });

        // Detect corporate SSO / MFA redirect hints
        let serialized = result.to_string().to_lowercase();
        if serialized.contains("login.microsoftonline.com")
            || serialized.contains("sign in to your account")
            || serialized.contains("two-factor")
        {
            outputs.push(json!({
                "waiting_for_auth": true,
                "message": "SSO or MFA login screen detected in Playwright profile. Please sign in manually in the persistent Chromium profile and reply to resume.",
                "raw": result
            }));
            break;
        }

        outputs.push(result);
    }

    drop(stdin);
    let _ = child.kill().await;
    Ok(outputs)
}
