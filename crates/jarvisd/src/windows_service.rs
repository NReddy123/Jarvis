//! Windows Service Control Manager (SCM) integration for `jarvisd`.
//! Compiled natively on Windows; provides a clear error on non-Windows hosts.

use anyhow::Result;
use std::path::PathBuf;

#[cfg(windows)]
pub fn run_as_windows_service(config_path: PathBuf) -> Result<()> {
    use std::ffi::OsString;
    use std::sync::OnceLock;
    use std::time::Duration;
    use tokio::sync::watch;
    use windows_service::service::{
        ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus,
        ServiceType,
    };
    use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
    use windows_service::{define_windows_service, service_dispatcher};

    static CONFIG_PATH: OnceLock<PathBuf> = OnceLock::new();
    let _ = CONFIG_PATH.set(config_path);

    define_windows_service!(ffi_service_main, jarvis_service_main);

    fn jarvis_service_main(_arguments: Vec<OsString>) {
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let status_handle = match service_control_handler::register(
            "JarvisDaemon",
            move |control_event| match control_event {
                ServiceControl::Stop | ServiceControl::Shutdown => {
                    let _ = shutdown_tx.send(true);
                    ServiceControlHandlerResult::NoError
                }
                ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
                _ => ServiceControlHandlerResult::NotImplemented,
            },
        ) {
            Ok(h) => h,
            Err(_) => return,
        };

        let _ = status_handle.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: ServiceState::Running,
            controls_accepted: ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::default(),
            process_id: None,
        });

        let cfg_path = CONFIG_PATH
            .get()
            .cloned()
            .unwrap_or_else(|| PathBuf::from("jarvis.toml"));

        let rt = tokio::runtime::Runtime::new().expect("failed to build tokio runtime");
        let _ = rt.block_on(crate::run_daemon(cfg_path, shutdown_rx));

        let _ = status_handle.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: ServiceState::Stopped,
            controls_accepted: ServiceControlAccept::empty(),
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::default(),
            process_id: None,
        });
    }

    service_dispatcher::start("JarvisDaemon", ffi_service_main)?;
    Ok(())
}

#[cfg(not(windows))]
pub fn run_as_windows_service(_config_path: PathBuf) -> Result<()> {
    anyhow::bail!("Windows Service mode is only supported on Windows; use `jarvisd run` instead.")
}
