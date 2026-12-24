//! The login entry of the Tauri shell. Its autostart plugin registered the app its own way, under
//! the product's name; the shell that replaces it registers differently and takes the entry over.

#[cfg(not(windows))]
use std::path::{Path, PathBuf};

const NAME: &str = "ClashNova";

/// Removes the entry, and says whether there was one.
#[cfg(not(windows))]
pub fn remove() -> Result<bool, String> {
    let Some(home) = std::env::var_os("HOME").filter(|home| !home.is_empty()) else {
        return Ok(false);
    };
    let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    remove_file(&entry(Path::new(&home), config))
}

#[cfg(target_os = "macos")]
fn entry(home: &Path, _config: Option<PathBuf>) -> PathBuf {
    home.join("Library/LaunchAgents")
        .join(format!("{NAME}.plist"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn entry(home: &Path, config: Option<PathBuf>) -> PathBuf {
    config
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
        .join("autostart")
        .join(format!("{NAME}.desktop"))
}

#[cfg(not(windows))]
fn remove_file(path: &Path) -> Result<bool, String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
    }
}

/// Removes the entry, and says whether there was one.
#[cfg(windows)]
pub fn remove() -> Result<bool, String> {
    const RUN: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let reg = |verb: &str, extra: &[&str]| {
        let mut command = std::process::Command::new("reg.exe");
        command.args([verb, RUN, "/v", NAME]).args(extra);
        crate::process::hide_console(&mut command)
            .output()
            .map_err(|error| error.to_string())
    };
    // `query` fails when there is no such value.
    if !reg("query", &[])?.status.success() {
        return Ok(false);
    }
    let removed = reg("delete", &["/f"])?;
    if !removed.status.success() {
        return Err(String::from_utf8_lossy(&removed.stderr).trim().to_string());
    }
    Ok(true)
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    #[test]
    fn removes_only_its_own_entry_and_says_whether_there_was_one() {
        let home = tempfile::tempdir().unwrap();
        let own = entry(home.path(), None);
        let other = own.with_file_name("Other.plist");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        std::fs::write(&own, "old").unwrap();
        std::fs::write(&other, "theirs").unwrap();
        assert!(remove_file(&own).unwrap());
        assert!(!remove_file(&own).unwrap());
        assert!(other.exists());
    }
}
