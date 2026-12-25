//! A subscription's original text is stored apart from the running config. The file name is a
//! hash of the content: a path supplied by the subscription is never accepted.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path};

pub fn save(directory: &Path, data: &str) -> Result<(), String> {
    if data.len() > 16 * 1024 * 1024 {
        return Err("native.subscriptionListInvalid".into());
    }
    let profiles: Vec<Value> =
        serde_json::from_str(data).map_err(|_| "native.subscriptionListInvalid")?;
    let sources = directory.join("subscription-sources");
    let mut names = HashSet::new();
    for profile in &profiles {
        if let Some(source) = profile.get("sourceRaw") {
            let source = source.as_str().ok_or("native.subscriptionListInvalid")?;
            if source.len() > 2 * 1024 * 1024 {
                return Err("error.subscriptionTooLarge".into());
            }
            let name = format!("{:x}.source", Sha256::digest(source.as_bytes()));
            // Content addressing: a write of the new source file that fails cannot overwrite the
            // file belonging to the old subscription.
            crate::storage::write_private(&sources.join(&name), source.as_bytes())?;
            names.insert(name);
        }
    }
    crate::storage::write_private(&directory.join("subscriptions.json"), data.as_bytes())?;
    // The cleanup happens only after the manifest has been committed atomically, so a failure
    // leaves the saved subscriptions alone.
    if let Ok(entries) = std::fs::read_dir(sources) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let owned = name.strip_suffix(".source").is_some_and(|hash| {
                hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit())
            });
            if owned && !names.contains(&name) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_source_bytes_separately_from_converted_profile_and_survives_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let source = "# provider comment\r\nproxies: []\r\nrules: [MATCH,DIRECT]\r\n";
        let data =
            serde_json::json!([{"id":"second", "raw":"converted config", "sourceRaw":source}])
                .to_string();
        save(dir.path(), &data).unwrap();
        let files: Vec<_> = std::fs::read_dir(dir.path().join("subscription-sources"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(files.len(), 1);
        assert_eq!(std::fs::read(files[0].path()).unwrap(), source.as_bytes());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("subscriptions.json")).unwrap(),
            data
        );
        assert!(save(dir.path(), "invalid").is_err());
        assert_eq!(std::fs::read(files[0].path()).unwrap(), source.as_bytes());
        save(dir.path(), &data).unwrap();
        assert_eq!(
            std::fs::read_dir(dir.path().join("subscription-sources"))
                .unwrap()
                .count(),
            1
        );
        save(dir.path(), "[]").unwrap();
        assert!(!files[0].path().exists());
    }
}
