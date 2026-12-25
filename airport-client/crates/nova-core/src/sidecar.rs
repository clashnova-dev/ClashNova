//! Finds the helper programs shipped with the app.

use crate::message::{msg, text};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static SHELL_DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();

/// Where the running shell keeps the helpers it ships, for the lookups that are not handed a
/// directory (starting the core, installing the network service). Set once, before the first use.
pub fn set_resource_dirs(dirs: Vec<PathBuf>) {
    let _ = SHELL_DIRS.set(dirs);
}

/// Looks beside the running executable, then in the shell's own resource directories. Releases
/// only ever run an installed helper, never one found on PATH.
pub fn resolve(name: &str, resource_dirs: &[PathBuf]) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|err| err.to_string())?;
    let dir = exe.parent().ok_or("native.appDirNotFound")?;
    let suffix = if cfg!(windows) { ".exe" } else { "" };
    let filename = format!("{name}{suffix}");
    let triple_name = format!("{name}-{}{suffix}", env!("AIRPORT_TARGET"));
    let in_dir = |dir: &Path| [dir.join(&filename), dir.join(&triple_name)];
    let mut candidates = in_dir(dir).to_vec();
    let shell_dirs = SHELL_DIRS.get().map(Vec::as_slice).unwrap_or_default();
    candidates.extend(
        resource_dirs
            .iter()
            .chain(shell_dirs)
            .flat_map(|dir| in_dir(dir)),
    );
    // The source-tree fallback is development-only.
    if cfg!(debug_assertions) {
        candidates.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../src-tauri/binaries")
                .join(&triple_name),
        );
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| msg("native.sidecarMissing", &[("name", text(name))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_helper_in_a_resource_directory_and_reports_a_missing_one() {
        let dir = tempfile::tempdir().unwrap();
        let suffix = if cfg!(windows) { ".exe" } else { "" };
        let helper = dir.path().join(format!("helper-under-test{suffix}"));
        std::fs::write(&helper, b"").unwrap();
        let dirs = [dir.path().to_path_buf()];
        assert_eq!(resolve("helper-under-test", &dirs).unwrap(), helper);
        assert!(resolve("helper-under-test", &[])
            .unwrap_err()
            .contains("native.sidecarMissing"));

        set_resource_dirs(dirs.to_vec());
        assert_eq!(resolve("helper-under-test", &[]).unwrap(), helper);
    }
}
