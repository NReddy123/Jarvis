use anyhow::{anyhow, Context, Result};
use jarvis_core::config::DockerConfig;
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

/// Executes untrusted Python code inside an ephemeral, network-disabled, read-only Docker container.
pub async fn run_python(cfg: &DockerConfig, code: &str) -> Result<Value> {
    if !cfg.enabled {
        return Err(anyhow!("Docker sandbox execution is disabled in jarvis.toml"));
    }

    let mut child = Command::new("docker")
        .args([
            "run",
            "--rm",
            "-i",
            "--network=none",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=64m",
            "--memory",
            &cfg.memory_limit,
            "--cpus",
            &cfg.cpu_limit,
            "--pids-limit=64",
            "--cap-drop=ALL",
            &cfg.python_image,
            "python3",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("failed to spawn docker command; verify Docker Desktop is running")?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(code.as_bytes()).await?;
        stdin.flush().await?;
    }

    let output = tokio::time::timeout(
        Duration::from_secs(cfg.timeout_secs),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| anyhow!("Docker Python execution timed out after {}s", cfg.timeout_secs))??;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();

    Ok(json!({
        "exit_code": output.status.code().unwrap_or(-1),
        "stdout": stdout,
        "stderr": stderr,
    }))
}
