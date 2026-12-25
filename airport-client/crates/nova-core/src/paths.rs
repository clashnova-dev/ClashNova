//! Where a ClashNova shell keeps its files.

use std::path::PathBuf;

/// The identifier the released app is installed with; its directory holds the saved
/// subscriptions and settings.
pub const APP_ID: &str = "dev.airport.client";

/// The settings directory of the app installed as `app_id`: the one Tauri calls
/// `app_config_dir`, so a shell that takes over an identifier finds the existing files. Debug
/// builds honour `CLASHNOVA_CONFIG_DIR`, to be pointed at a scratch directory.
pub fn config_dir(app_id: &str) -> Result<PathBuf, String> {
    app_dir(dirs::config_dir(), app_id)
}

/// Tauri's `app_data_dir` for `app_id`, where the preference file lives. It is the settings
/// directory except on Linux. The debug override moves it along.
pub fn data_dir(app_id: &str) -> Result<PathBuf, String> {
    app_dir(dirs::data_dir(), app_id)
}

/// Where received files go until the user picks a folder. The debug override moves it too, so
/// that a test run never writes into the user's Downloads.
pub fn download_dir(app_id: &str) -> Option<PathBuf> {
    if cfg!(debug_assertions) && std::env::var_os("CLASHNOVA_CONFIG_DIR").is_some() {
        // Made here, as the system's own folder is there already: receiving does not create it.
        let folder = app_dir(None, app_id).ok()?.join("downloads");
        std::fs::create_dir_all(&folder).ok()?;
        return Some(folder);
    }
    dirs::download_dir()
}

fn app_dir(base: Option<PathBuf>, app_id: &str) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        if let Some(dir) = std::env::var_os("CLASHNOVA_CONFIG_DIR").filter(|dir| !dir.is_empty()) {
            return Ok(dir.into());
        }
    }
    base.map(|dir| dir.join(app_id))
        .ok_or_else(|| "native.appDirNotFound".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_identifier_has_its_own_directory() {
        if std::env::var_os("CLASHNOVA_CONFIG_DIR").is_some() {
            return;
        }
        let released = config_dir(APP_ID).unwrap();
        let other = config_dir("dev.airport.client.nsh").unwrap();
        assert!(released.ends_with(APP_ID));
        assert!(other.ends_with("dev.airport.client.nsh"));
        assert_eq!(released.parent(), other.parent());
        let data = data_dir(APP_ID).unwrap();
        assert!(data.ends_with(APP_ID));
        assert_eq!(data == released, !cfg!(target_os = "linux"));
    }
}
