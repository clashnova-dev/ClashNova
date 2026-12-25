//! Runtime-owned rule cache. Call only after validating the client configuration.
use serde_json::{json, Value};
use std::path::Path;

/// Remote rule sets otherwise block every core start on a fresh download. The
/// directory is chosen by the host/service, never accepted from a subscription.
pub fn configure(config: &mut Value, directory: &Path) {
    if !config["route"]["rule_set"]
        .as_array()
        .is_some_and(|sets| sets.iter().any(|set| set["type"] == "remote"))
    {
        return;
    }
    if !config["experimental"].is_object() {
        config["experimental"] = json!({});
    }
    config["experimental"]["cache_file"] = json!({
        "enabled": true,
        "path": directory.join("rule-cache.db"),
        "store_fakeip": false,
        "store_dns": false
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_uses_host_directory_and_preserves_controller() {
        let root = std::env::temp_dir().join("clashnova-rule-cache-test");
        let mut config = json!({
            "route": {"rule_set": [{"type":"remote", "tag":"cn"}]},
            "experimental": {"clash_api":{"secret":"test-secret"}, "cache_file":{"path":"untrusted"}}
        });
        configure(&mut config, &root);
        assert_eq!(
            config["experimental"]["cache_file"]["path"],
            json!(root.join("rule-cache.db"))
        );
        assert_eq!(config["experimental"]["clash_api"]["secret"], "test-secret");
        assert_eq!(config["experimental"]["cache_file"]["store_dns"], false);
        assert_eq!(config["experimental"]["cache_file"]["store_fakeip"], false);
    }

    #[test]
    fn profiles_without_remote_rules_do_not_open_a_cache() {
        for mut config in [json!({}), json!({"route":{"rule_set":[]}})] {
            configure(&mut config, Path::new("unused"));
            assert!(config["experimental"].is_null());
        }
    }
}
