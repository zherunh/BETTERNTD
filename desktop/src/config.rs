use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::util::random_token;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// UI port. 18424 by default.
    pub port: u16,
    /// Expose the UI on the LAN (phone / tablet).
    pub lan: bool,
    /// Access key required for non-loopback clients.
    pub token: String,
    /// Which address the launcher opens: "local" (127.0.0.1) or "lan" (this PC on the network).
    pub default_open: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 18424,
            lan: false,
            token: random_token(10),
            default_open: "local".into(),
        }
    }
}

impl Config {
    pub fn path(root: &Path) -> std::path::PathBuf {
        root.join("data").join("desktop.json")
    }

    pub fn load(root: &Path) -> Self {
        let path = Self::path(root);
        let mut cfg: Config = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if cfg.token.trim().len() < 6 {
            cfg.token = random_token(10);
        }
        if cfg.port == 0 {
            cfg.port = 18424;
        }
        if cfg.default_open != "lan" {
            cfg.default_open = "local".into();
        }
        cfg.save(root);
        cfg
    }

    pub fn save(&self, root: &Path) {
        let path = Self::path(root);
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(path, text);
        }
    }
}

pub type SharedConfig = Arc<Mutex<Config>>;
