//! This offers one fixed operation, flushing the DNS cache. The IPC takes no command, path or
//! script.
use crate::message::{msg, text};
use std::{
    io::{Read, Seek, SeekFrom},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
static REPAIR_LOCK: Mutex<()> = Mutex::new(());

#[cfg(any(target_os = "macos", test))]
fn mac_command() -> Command {
    let mut command = Command::new("/usr/bin/osascript");
    command.args(["-e", "do shell script \"/usr/bin/dscacheutil -flushcache && /usr/bin/killall -HUP mDNSResponder\" with administrator privileges"]);
    command
}

#[cfg(windows)]
fn platform_command() -> Result<Command, String> {
    let root = std::env::var_os("SystemRoot").ok_or("native.windowsDirNotFound")?;
    let mut command = Command::new(
        std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    crate::hide_console(&mut command).args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command",
        "$ErrorActionPreference='Stop'; try { $p=Start-Process -FilePath \"$env:SystemRoot\\System32\\ipconfig.exe\" -ArgumentList '/flushdns' -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { Write-Error $_; exit 1 }"]);
    Ok(command)
}
#[cfg(target_os = "macos")]
fn platform_command() -> Result<Command, String> {
    Ok(mac_command())
}
#[cfg(target_os = "linux")]
fn platform_command() -> Result<Command, String> {
    let choices: &[(&str, &[&str])] = &[
        ("/usr/bin/resolvectl", &["flush-caches"]),
        ("/usr/bin/systemd-resolve", &["--flush-caches"]),
        ("/usr/sbin/nscd", &["-i", "hosts"]),
        ("/sbin/nscd", &["-i", "hosts"]),
    ];
    let (program, args) = choices
        .iter()
        .find(|(path, _)| std::path::Path::new(path).is_file())
        .ok_or("native.dnsRepairUnsupported")?;
    let mut command = Command::new("/usr/bin/pkexec");
    command.arg(program).args(*args);
    Ok(command)
}

fn execute(mut command: Command, timeout: Duration) -> Result<(), String> {
    // The output goes to a temporary file, or the authorising program's pipe would block. Only a
    // bounded amount of error text goes back to the UI.
    let mut output = tempfile::tempfile().map_err(|error| error.to_string())?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(output.try_clone().map_err(|error| error.to_string())?)
        .stderr(output.try_clone().map_err(|error| error.to_string())?)
        .spawn()
        .map_err(|error| msg("native.dnsRepairFailed", &[("error", text(error))]))?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                let _ = output.seek(SeekFrom::Start(0));
                let mut detail = String::new();
                let _ = output.take(4096).read_to_string(&mut detail);
                if detail.trim().is_empty() {
                    detail = status.to_string();
                }
                return Err(msg(
                    "native.dnsRepairFailed",
                    &[("error", text(detail.trim()))],
                ));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(msg("native.dnsRepairFailed", &[("error", text(error))]));
            }
            Ok(None) => {}
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("native.dnsRepairTimeout".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[tauri::command]
pub async fn flush_dns_cache() -> Result<(), String> {
    // Authorising may ask the user for a password, so the connection lock is not held and the TUN
    // heartbeat keeps going.
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = REPAIR_LOCK
            .try_lock()
            .map_err(|_| "native.connectionBusy")?;
        execute(platform_command()?, Duration::from_secs(120))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mac_repair_is_a_fixed_cache_only_command() {
        let command = mac_command();
        assert_eq!(command.get_program(), "/usr/bin/osascript");
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert!(args[1].contains("dscacheutil -flushcache && /usr/bin/killall -HUP mDNSResponder"));
        assert!(args[1].contains("with administrator privileges"));
        assert!(!args[1].contains("networksetup"));
    }
    #[test]
    #[cfg(unix)]
    fn action_errors_are_not_reported_as_success() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "echo permission-denied >&2; exit 1"]);
        let error = execute(command, Duration::from_secs(1)).unwrap_err();
        assert!(error.contains("native.dnsRepairFailed") && error.contains("permission-denied"));
        assert!(execute(Command::new("/usr/bin/true"), Duration::from_secs(1)).is_ok());
    }
    #[test]
    #[cfg(unix)]
    fn a_stalled_operation_is_bounded() {
        let mut command = Command::new("/bin/sleep");
        command.arg("2");
        assert_eq!(
            execute(command, Duration::from_millis(50)),
            Err("native.dnsRepairTimeout".into())
        );
    }
}
