//! The keyboard shortcuts the user chose, in the file both shells read.
use crate::storage;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::ErrorKind, path::Path};

const FILE: &str = "shortcuts.json";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub enabled: bool,
    pub show_window: String,
    pub toggle_connection: String,
    pub toggle_route: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            show_window: "CommandOrControl+Shift+A".into(),
            toggle_connection: "CommandOrControl+Shift+X".into(),
            toggle_route: "CommandOrControl+Shift+M".into(),
        }
    }
}

/// The modifiers and key of an accelerator such as `Control+Alt+KeyA`, in one spelling.
fn parse(accelerator: &str) -> Option<(Vec<&'static str>, String)> {
    let mut parts: Vec<&str> = accelerator.split('+').map(str::trim).collect();
    let key = parts.pop()?.to_ascii_uppercase();
    let key = key
        .strip_prefix("KEY")
        .or_else(|| key.strip_prefix("DIGIT"))
        .filter(|rest| rest.len() == 1)
        .unwrap_or(&key)
        .to_owned();
    let letter_or_digit = key.len() == 1 && key.chars().all(|c| c.is_ascii_alphanumeric());
    let function = key
        .strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n));
    if !letter_or_digit && !function {
        return None;
    }
    let mut modifiers = Vec::new();
    for part in parts {
        modifiers.push(match part.to_ascii_uppercase().as_str() {
            "COMMANDORCONTROL" | "CMDORCTRL" if cfg!(target_os = "macos") => "super",
            "COMMANDORCONTROL" | "CMDORCTRL" | "CONTROL" | "CTRL" => "control",
            "SUPER" | "COMMAND" | "CMD" => "super",
            "ALT" | "OPTION" => "alt",
            "SHIFT" => "shift",
            _ => return None,
        });
    }
    modifiers.sort_unstable();
    modifiers.dedup();
    Some((modifiers, key))
}

/// Refuses what could not be registered: an unknown key, one without Control, Alt or Super, and
/// the same combination for two actions. An empty entry is an action without a shortcut.
pub fn validate(config: &Config) -> Result<(), String> {
    let mut seen = HashSet::new();
    for text in [
        &config.show_window,
        &config.toggle_connection,
        &config.toggle_route,
    ] {
        if text.is_empty() {
            continue;
        }
        if text.len() > 100 {
            return Err("native.shortcutInvalid".into());
        }
        let (modifiers, key) = parse(text).ok_or("native.shortcutInvalid")?;
        if !modifiers.iter().any(|m| *m != "shift") {
            return Err("native.shortcutNeedsModifier".into());
        }
        if !seen.insert((modifiers, key)) {
            return Err("native.shortcutDuplicate".into());
        }
    }
    Ok(())
}

/// What was saved, or the defaults where nothing was.
pub fn load(dir: &Path) -> Result<Config, String> {
    match std::fs::read(dir.join(FILE)) {
        Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "native.shortcutsConfigInvalid".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Config::default()),
        Err(_) => Err("native.shortcutsSettingsUnreadable".into()),
    }
}

pub fn save(dir: &Path, config: &Config) -> Result<(), String> {
    validate(config)?;
    storage::write_private(
        &dir.join(FILE),
        &serde_json::to_vec(config).map_err(|_| "native.shortcutsSaveFailed")?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_duplicate_and_bare_shortcuts() {
        let mut config = Config::default();
        assert!(validate(&config).is_ok());
        config.toggle_route = config.show_window.clone();
        assert_eq!(validate(&config), Err("native.shortcutDuplicate".into()));
        config.toggle_route = "Shift+KeyA".into();
        assert_eq!(
            validate(&config),
            Err("native.shortcutNeedsModifier".into())
        );
        config.toggle_route = "Control+Space".into();
        assert_eq!(validate(&config), Err("native.shortcutInvalid".into()));
        config.toggle_route = "".into();
        assert!(validate(&config).is_ok());
    }

    #[test]
    fn the_same_key_spelled_two_ways_is_a_duplicate() {
        let config = Config {
            show_window: "Control+Alt+KeyA".into(),
            toggle_connection: "Alt+Control+A".into(),
            ..Config::default()
        };
        assert_eq!(validate(&config), Err("native.shortcutDuplicate".into()));
    }

    #[test]
    fn what_is_saved_is_what_loads() {
        let dir = std::env::temp_dir().join(format!("shortcuts-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load(&dir), Ok(Config::default()));
        let config = Config {
            enabled: true,
            toggle_route: "".into(),
            ..Config::default()
        };
        save(&dir, &config).unwrap();
        assert_eq!(load(&dir), Ok(config));
        std::fs::write(dir.join(FILE), b"{}").unwrap();
        assert_eq!(load(&dir), Err("native.shortcutsConfigInvalid".into()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
