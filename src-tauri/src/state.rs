/// state.rs — ChronoWard shared application state
///
/// AppState is initialised once at startup and injected into every Tauri
/// command via `tauri::State<'_, AppState>`. All mutable fields are wrapped
/// in `Mutex` so commands running concurrently (Tauri dispatches commands on
/// a thread pool) never race each other.
///
/// Design rules:
///   - No field is ever `unwrap()`-ed by callers without checking first.
///   - `Option<T>` fields are None until explicitly loaded — this forces
///     callers to handle "not yet initialised" rather than getting a silent
///     default that masks a load failure.
///   - AppState never touches disk directly — that's the crypto + commands
///     layers. AppState is pure in-memory cache + metadata.
use std::{path::PathBuf, sync::Mutex};

use secrecy::SecretVec;
use serde::{Deserialize, Serialize};
use tracing::debug;

use crate::crypto::KeychainStatus;

// ── Settings schema ───────────────────────────────────────────────────────────

/// Mirrors the settings object the renderer already expects.
/// All fields have serde defaults so partial JSON (e.g. missing new fields
/// after an upgrade) deserialises cleanly without error.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_theme")]
    pub theme: String,

    #[serde(default = "default_hour_increment")]
    pub hour_increment: f64,

    #[serde(default)]
    pub project_mode: bool,

    #[serde(default)]
    pub detailed_mode: bool,

    #[serde(default = "default_focus_times")]
    pub focus_times: Vec<String>,

    #[serde(default = "default_warning_time")]
    pub warning_time: String,

    #[serde(default = "default_min_hours_warning")]
    pub min_hours_warning: f64,

    #[serde(default = "default_auto_start")]
    pub auto_start: bool,

    #[serde(default = "default_overlay_position")]
    pub overlay_position: String,

    #[serde(default = "default_auto_rotate_theme")]
    pub auto_rotate_theme: bool,

    #[serde(default)]
    pub installed_at: Option<u64>,

    #[serde(default)]
    pub theme_base_offset: usize,
    #[serde(default = "default_scheme_mode")]
    pub scheme_mode: String,
    #[serde(default)]
    pub custom_seed_enabled: bool,
    #[serde(default = "default_custom_seed_color")]
    pub custom_seed_color: String,
    #[serde(default = "default_pomo_work_minutes")]
    pub pomo_work_minutes: u32,
    #[serde(default = "default_pomo_short_break_minutes")]
    pub pomo_short_break_minutes: u32,
    #[serde(default = "default_pomo_long_break_minutes")]
    pub pomo_long_break_minutes: u32,
    #[serde(default = "default_pomo_sessions_before_long_break")]
    pub pomo_sessions_before_long_break: u32,
    #[serde(default)]
    pub pomo_auto_start_breaks: bool,
    #[serde(default)]
    pub pomo_auto_start_work: bool,
    #[serde(default = "default_pomo_auto_log_work")]
    pub pomo_auto_log_work: bool,
    #[serde(default = "default_pomo_sound_enabled")]
    pub pomo_sound_enabled: bool,
}

fn default_auto_rotate_theme() -> bool {
    true
}

fn default_scheme_mode() -> String {
    "auto".to_string()
}

fn default_custom_seed_color() -> String {
    "#6750a4".to_string()
}

fn default_overlay_position() -> String {
    "top-right".to_string()
}

fn default_auto_start() -> bool {
    true
}

fn default_theme() -> String {
    "midnight".to_string()
}
fn default_hour_increment() -> f64 {
    0.5
}
fn default_focus_times() -> Vec<String> {
    vec![
        "11:00".to_string(),
        "14:00".to_string(),
        "16:00".to_string(),
    ]
}
fn default_warning_time() -> String {
    "16:30".to_string()
}
fn default_min_hours_warning() -> f64 {
    7.5
}
fn default_pomo_work_minutes() -> u32 {
    25
}
fn default_pomo_short_break_minutes() -> u32 {
    5
}
fn default_pomo_long_break_minutes() -> u32 {
    15
}
fn default_pomo_sessions_before_long_break() -> u32 {
    4
}
fn default_pomo_auto_log_work() -> bool {
    true
}
fn default_pomo_sound_enabled() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            hour_increment: default_hour_increment(),
            project_mode: false,
            detailed_mode: false,
            focus_times: default_focus_times(),
            warning_time: default_warning_time(),
            min_hours_warning: default_min_hours_warning(),
            auto_start: default_auto_start(),
            overlay_position: default_overlay_position(),
            auto_rotate_theme: default_auto_rotate_theme(),
            installed_at: None,
            theme_base_offset: 0,
            scheme_mode: default_scheme_mode(),
            custom_seed_enabled: false,
            custom_seed_color: default_custom_seed_color(),
            pomo_work_minutes: default_pomo_work_minutes(),
            pomo_short_break_minutes: default_pomo_short_break_minutes(),
            pomo_long_break_minutes: default_pomo_long_break_minutes(),
            pomo_sessions_before_long_break: default_pomo_sessions_before_long_break(),
            pomo_auto_start_breaks: false,
            pomo_auto_start_work: false,
            pomo_auto_log_work: default_pomo_auto_log_work(),
            pomo_sound_enabled: default_pomo_sound_enabled(),
        }
    }
}

fn is_valid_hhmm(s: &str) -> bool {
    let trimmed = s.trim();
    let mut parts = trimmed.splitn(2, ':');
    let Some(h_str) = parts.next() else {
        return false;
    };
    let Some(m_str) = parts.next() else {
        return false;
    };
    matches!(
        (h_str.parse::<u32>(), m_str.parse::<u32>()),
        (Ok(h), Ok(m)) if h <= 23 && m <= 59
    )
}

fn is_valid_hex_color(s: &str) -> bool {
    let hex = s.trim().strip_prefix('#').unwrap_or("");
    (hex.len() == 3 || hex.len() == 6) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

impl Settings {
    /// Clamps and validates all settings fields against `.icm/_config/data_schema.json`.
    pub fn sanitize(&mut self) {
        let valid_theme = !self.theme.is_empty()
            && self.theme.len() <= 32
            && self
                .theme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !valid_theme {
            self.theme = default_theme();
        }

        if !self.hour_increment.is_finite() || self.hour_increment < 0.01 || self.hour_increment > 24.0 {
            self.hour_increment = default_hour_increment();
        }

        if !self.min_hours_warning.is_finite() {
            self.min_hours_warning = default_min_hours_warning();
        } else {
            self.min_hours_warning = self.min_hours_warning.clamp(0.0, 24.0);
        }

        if !is_valid_hhmm(&self.warning_time) {
            self.warning_time = default_warning_time();
        } else {
            self.warning_time = self.warning_time.trim().to_string();
        }

        self.focus_times = self
            .focus_times
            .iter()
            .filter(|t| is_valid_hhmm(t))
            .take(10)
            .map(|t| t.trim().to_string())
            .collect();

        const VALID_POSITIONS: [&str; 6] = [
            "top-right",
            "top-left",
            "bottom-right",
            "bottom-left",
            "center-left",
            "center-right",
        ];
        if !VALID_POSITIONS.contains(&self.overlay_position.as_str()) {
            self.overlay_position = default_overlay_position();
        }

        const VALID_SCHEMES: [&str; 3] = ["auto", "dark", "light"];
        if !VALID_SCHEMES.contains(&self.scheme_mode.as_str()) {
            self.scheme_mode = default_scheme_mode();
        }

        if !is_valid_hex_color(&self.custom_seed_color) {
            self.custom_seed_color = default_custom_seed_color();
        } else {
            self.custom_seed_color = self.custom_seed_color.trim().to_string();
        }

        self.pomo_work_minutes = self.pomo_work_minutes.clamp(1, 180);
        self.pomo_short_break_minutes = self.pomo_short_break_minutes.clamp(1, 60);
        self.pomo_long_break_minutes = self.pomo_long_break_minutes.clamp(1, 90);
        self.pomo_sessions_before_long_break = self.pomo_sessions_before_long_break.clamp(1, 12);
    }
}

/// Minimal read-only configuration subset exposed to the Quick Capture HUD window.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudConfig {
    pub theme: String,
    pub theme_base_offset: usize,
    pub auto_rotate_theme: bool,
    pub installed_at: Option<u64>,
    pub scheme_mode: String,
    pub custom_seed_enabled: bool,
    pub custom_seed_color: String,
    pub hour_increment: f64,
    pub read_only: bool,
}

impl HudConfig {
    pub fn from_settings(s: &Settings, read_only: bool) -> Self {
        Self {
            theme: s.theme.clone(),
            theme_base_offset: s.theme_base_offset,
            auto_rotate_theme: s.auto_rotate_theme,
            installed_at: s.installed_at,
            scheme_mode: s.scheme_mode.clone(),
            custom_seed_enabled: s.custom_seed_enabled,
            custom_seed_color: s.custom_seed_color.clone(),
            hour_increment: s.hour_increment,
            read_only,
        }
    }
}

// ── Live Overlay Timer State (DOC-01 Option A) ───────────────────────────────

/// Snapshot of the currently active Pomodoro or row timer displayed in the floating desktop overlay pill.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OverlayTimerState {
    pub active: bool,
    pub running: bool,
    pub mode: String,
    pub label: String,
    pub time_str: String,
}

impl OverlayTimerState {
    pub fn sanitize(&mut self) {
        const VALID_MODES: [&str; 5] = [
            "idle",
            "pomodoro-work",
            "pomodoro-short",
            "pomodoro-long",
            "timer",
        ];
        if !VALID_MODES.contains(&self.mode.as_str()) {
            self.mode = if self.active {
                "timer".to_string()
            } else {
                "idle".to_string()
            };
        }
        self.label = self.label.trim().chars().take(24).collect();
        self.time_str = self.time_str.trim().chars().take(16).collect();
        if !self.active {
            self.running = false;
            self.mode = "idle".to_string();
            self.label.clear();
            self.time_str.clear();
        }
    }
}

// ── Emergency mode ────────────────────────────────────────────────────────────

/// Describes why the app is in emergency mode and what the user/IT should do.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmergencyModeInfo {
    /// Human-readable reason shown in the UI.
    pub reason: String,
    /// Whether any encrypted data files were found on disk.
    /// If false, the keychain failed but there's nothing to decrypt — the app
    /// can still start fresh (but won't save until the keychain is restored).
    pub encrypted_data_exists: bool,
}

// ── App-wide state ────────────────────────────────────────────────────────────

/// Central state container. Managed by Tauri and injected into commands.
pub struct AppState {
    /// Where all data files live. Set once at startup, never changes.
    pub data_dir: PathBuf,

    /// Keychain availability — checked once at startup.
    pub keychain_status: KeychainStatus,

    /// If Some, the app is in read-only emergency mode (Decision 1c-ii).
    /// Commands that would write data must check this first.
    pub emergency_mode: Option<EmergencyModeInfo>,

    /// Cached settings. None = not yet loaded from disk.
    /// Always populated by the time the main window is shown.
    pub settings: Mutex<Option<Settings>>,

    /// Tracks whether the hours warning banner is currently active.
    /// Set by the frontend via `set_warning_active` command, checked by the
    /// scheduler on each tick to decide whether to restore the window.
    pub warning_active: Mutex<bool>,

    /// Async lock to serialize disk writes across async Tauri command handlers.
    pub write_lock: tokio::sync::Mutex<()>,

    /// Cached encryption key retrieved from OS keychain at startup.
    pub crypto_key: Option<SecretVec<u8>>,

    /// Runtime flag to block all writes if a critical load fails (e.g. unrecoverable decrypt failure).
    pub write_protected: std::sync::atomic::AtomicBool,

    /// Latest active timer snapshot displayed in the floating desktop overlay pill.
    pub overlay_timer: Mutex<OverlayTimerState>,
}

impl AppState {
    /// Constructs the initial state. Called from `lib.rs` during app setup
    /// before any windows open, so keychain probe happens before any UI.
    pub fn new(
        data_dir: PathBuf,
        keychain_status: KeychainStatus,
        crypto_key: Option<SecretVec<u8>>,
    ) -> Self {
        debug!("AppState::new — data_dir: {:?}", data_dir);
        Self {
            data_dir,
            keychain_status,
            emergency_mode: None,
            settings: Mutex::new(None),
            warning_active: Mutex::new(false),
            write_lock: tokio::sync::Mutex::new(()),
            crypto_key,
            write_protected: std::sync::atomic::AtomicBool::new(false),
            overlay_timer: Mutex::new(OverlayTimerState::default()),
        }
    }

    /// Helper to encrypt using the cached key.
    pub fn encrypt(&self, plaintext: &str) -> anyhow::Result<String> {
        let key = self
            .crypto_key
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Encryption key unavailable"))?;
        crate::crypto::encrypt(plaintext, key)
    }

    /// Helper to decrypt using the cached key.
    pub fn decrypt(&self, stored: &str) -> anyhow::Result<crate::crypto::DecryptResult> {
        let is_new_key = matches!(
            self.keychain_status,
            KeychainStatus::Available { is_new_key: true }
        );
        crate::crypto::decrypt(stored, self.crypto_key.as_ref(), is_new_key)
    }

    /// Marks the app as being in emergency mode.
    /// This is called from `lib.rs` after determining the keychain is
    /// unavailable AND encrypted data exists on disk.
    pub fn set_emergency_mode(&mut self, reason: String, encrypted_data_exists: bool) {
        self.emergency_mode = Some(EmergencyModeInfo {
            reason,
            encrypted_data_exists,
        });
    }

    /// Returns true if the app should refuse all write operations.
    pub fn is_read_only(&self) -> bool {
        self.emergency_mode.is_some()
            || self
                .write_protected
                .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Returns true if the keychain is available for encryption operations.
    pub fn keychain_available(&self) -> bool {
        matches!(self.keychain_status, KeychainStatus::Available { .. })
    }

    /// Path helpers — all data files are always resolved through here so
    /// there's one canonical place to change paths if needed.
    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn sheets_path(&self) -> PathBuf {
        self.data_dir.join("sheets.json")
    }

    pub fn timers_path(&self) -> PathBuf {
        self.data_dir.join("timers.json")
    }

    /// Returns a path for quarantining a corrupt file.
    /// Format: `sheets.json.corrupt.1705123456`
    pub fn quarantine_path(&self, filename: &str) -> PathBuf {
        let timestamp = chrono::Utc::now().timestamp();
        self.data_dir
            .join(format!("{}.corrupt.{}", filename, timestamp))
    }
}

// ── Write guard helper ────────────────────────────────────────────────────────

/// Returned by commands that attempt writes in emergency mode.
/// Serialises to a consistent error shape the renderer can pattern-match on.
#[derive(Debug, Serialize)]
pub struct WriteBlockedError {
    pub code: &'static str,
    pub message: String,
}

impl WriteBlockedError {
    pub fn new(reason: &str) -> Self {
        Self {
            code: "WRITE_BLOCKED_EMERGENCY_MODE",
            message: format!(
                "ChronoWard is in read-only emergency mode and cannot save data. \
                 Reason: {}. Please contact your IT administrator.",
                reason
            ),
        }
    }
}

/// Convenience macro used in command handlers to bail early if in emergency mode.
/// Usage:  `guard_write!(state)?;`
#[macro_export]
macro_rules! guard_write {
    ($state:expr) => {
        if let Some(ref info) = $state.emergency_mode {
            return Err(
                serde_json::to_string(&$crate::state::WriteBlockedError::new(&info.reason))
                    .unwrap_or_else(|_| "WRITE_BLOCKED_EMERGENCY_MODE".to_string()),
            );
        }
        if $state.write_protected.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(
                serde_json::to_string(&$crate::state::WriteBlockedError::new("Data corrupted or unreadable"))
                    .unwrap_or_else(|_| "WRITE_BLOCKED_EMERGENCY_MODE".to_string()),
            );
        }
    };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::KeychainStatus;
    use std::path::PathBuf;

    fn make_state(keychain: KeychainStatus) -> AppState {
        AppState::new(PathBuf::from("/tmp/chronoward-test"), keychain, None)
    }

    #[test]
    fn test_default_settings_are_valid() {
        let s = Settings::default();
        assert_eq!(s.theme, "midnight");
        assert_eq!(s.hour_increment, 0.5);
        assert_eq!(s.min_hours_warning, 7.5);
        assert_eq!(s.focus_times.len(), 3);
        assert!(s.auto_start);
    }

    #[test]
    fn test_settings_deserialise_with_missing_fields() {
        // Simulates loading a settings.json that predates a new field.
        let partial = r#"{"theme": "aurora"}"#;
        let s: Settings = serde_json::from_str(partial).unwrap();
        assert_eq!(s.theme, "aurora");
        // Missing fields fall back to defaults
        assert_eq!(s.hour_increment, 0.5);
        assert_eq!(s.warning_time, "16:30");
        assert!(s.auto_start);
    }

    #[test]
    fn test_is_read_only_when_emergency_mode_or_write_protected_set() {
        let mut state = make_state(KeychainStatus::Unavailable("test".to_string()));
        assert!(!state.is_read_only()); // not yet set

        state
            .write_protected
            .store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(state.is_read_only());

        state
            .write_protected
            .store(false, std::sync::atomic::Ordering::SeqCst);
        assert!(!state.is_read_only());

        state.set_emergency_mode("Keychain unavailable".to_string(), true);
        assert!(state.is_read_only());
    }

    #[test]
    fn test_keychain_available_reflects_status() {
        let avail = make_state(KeychainStatus::Available { is_new_key: false });
        assert!(avail.keychain_available());

        let unavail = make_state(KeychainStatus::Unavailable("locked".to_string()));
        assert!(!unavail.keychain_available());
    }

    #[test]
    fn test_path_helpers_are_correct() {
        let state = make_state(KeychainStatus::Available { is_new_key: false });
        assert_eq!(
            state.sheets_path(),
            PathBuf::from("/tmp/chronoward-test/sheets.json")
        );
        assert!(state
            .quarantine_path("sheets.json")
            .to_string_lossy()
            .contains("sheets.json.corrupt."));
    }

    #[test]
    fn test_write_blocked_error_serialises() {
        let err = WriteBlockedError::new("keychain locked");
        let json = serde_json::to_string(&err).unwrap();
        assert!(json.contains("WRITE_BLOCKED_EMERGENCY_MODE"));
        assert!(json.contains("keychain locked"));
    }

    #[test]
    fn test_state_decrypt_blocks_plaintext_downgrade_when_key_preexists() {
        use secrecy::SecretVec;
        let key = SecretVec::new(vec![0u8; 32]);
        let state = AppState::new(
            PathBuf::from("/tmp/chronoward-test"),
            KeychainStatus::Available { is_new_key: false },
            Some(key),
        );
        let plaintext_payload = r#"{"2026-07-29": []}"#;
        let result = state.decrypt(plaintext_payload);
        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Insecure downgrade attack blocked"));
    }

    #[test]
    fn test_state_decrypt_allows_plaintext_migration_when_key_is_new() {
        use secrecy::SecretVec;
        let key = SecretVec::new(vec![0u8; 32]);
        let state = AppState::new(
            PathBuf::from("/tmp/chronoward-test"),
            KeychainStatus::Available { is_new_key: true },
            Some(key),
        );
        let plaintext_payload = r#"{"2026-07-29": []}"#;
        let result = state.decrypt(plaintext_payload).unwrap();
        assert!(result.needs_reencrypt());
        assert_eq!(result.into_plaintext(), plaintext_payload);
    }

    #[test]
    fn test_func01_emergency_mode_info_camel_case() {
        let info = EmergencyModeInfo {
            reason: "Keychain locked".to_string(),
            encrypted_data_exists: true,
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("\"encryptedDataExists\":true"));
        assert!(!json.contains("encrypted_data_exists"));
    }

    #[test]
    fn test_sec06_settings_sanitize_clamps_and_validates() {
        let mut s = Settings {
            theme: "../evil".to_string(),
            hour_increment: -5.0,
            min_hours_warning: 99.0,
            warning_time: "99:99".to_string(),
            focus_times: vec!["11:00".to_string(), "bad".to_string()],
            overlay_position: "floating-moon".to_string(),
            scheme_mode: "ultraviolet".to_string(),
            custom_seed_color: "not-a-color".to_string(),
            pomo_work_minutes: 0,
            pomo_short_break_minutes: 999,
            pomo_long_break_minutes: 0,
            pomo_sessions_before_long_break: 50,
            ..Settings::default()
        };
        s.sanitize();
        assert_eq!(s.theme, "midnight");
        assert_eq!(s.hour_increment, 0.5);
        assert_eq!(s.min_hours_warning, 24.0);
        assert_eq!(s.warning_time, "16:30");
        assert_eq!(s.focus_times, vec!["11:00".to_string()]);
        assert_eq!(s.overlay_position, "top-right");
        assert_eq!(s.scheme_mode, "auto");
        assert_eq!(s.custom_seed_color, "#6750a4");
        assert_eq!(s.pomo_work_minutes, 1);
        assert_eq!(s.pomo_short_break_minutes, 60);
        assert_eq!(s.pomo_long_break_minutes, 1);
        assert_eq!(s.pomo_sessions_before_long_break, 12);
    }

    #[test]
    fn test_doc01_overlay_timer_state_sanitize_and_camel_case() {
        let mut active = OverlayTimerState {
            active: true,
            running: true,
            mode: "invalid-mode".to_string(),
            label: "  DEEP FOCUS SESSION OVERFLOWING  ".to_string(),
            time_str: " 24:59 ".to_string(),
        };
        active.sanitize();
        assert_eq!(active.mode, "timer");
        assert!(active.label.chars().count() <= 24);
        assert_eq!(active.time_str, "24:59");
        let json = serde_json::to_string(&active).unwrap();
        assert!(json.contains("\"timeStr\":\"24:59\""));

        let mut idle = OverlayTimerState {
            active: false,
            running: true,
            mode: "pomodoro-work".to_string(),
            label: "FOCUS".to_string(),
            time_str: "10:00".to_string(),
        };
        idle.sanitize();
        assert!(!idle.running);
        assert_eq!(idle.mode, "idle");
        assert!(idle.label.is_empty());
        assert!(idle.time_str.is_empty());
    }
}
