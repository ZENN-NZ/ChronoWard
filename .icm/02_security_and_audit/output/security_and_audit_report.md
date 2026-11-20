# Security & Dependency Audit Report

## Status: Approved & Enforced (Updated 2026-11-20 — Pass 4 Hardening Complete)

### 1. Cryptographic Safeguards & Persistence Hardening
- **AES-256-GCM Across All Stores (`OsRng`):** `sheets.json`, `timers.json`, and `settings.json` are all encrypted at rest using 256-bit AES-GCM with cryptographically secure 96-bit nonces generated directly via `rand::rngs::OsRng` (`enc1:` format).
- **Emergency Mode Read-Only Preservation (`SEC-01`):** `load_settings_impl` checks `state.is_read_only()` before quarantining or renaming files, and startup autostart sync skips mutations in read-only mode so encrypted `settings.json` is never lost during transient keychain outages (`test_sec01_read_only_mode_preserves_encrypted_settings`).
- **Pre-Probe Keychain-Loss Guard:** `lib.rs` checks `crypto::check_encrypted_data_exists(&data_dir)` prior to probing the OS keychain; if `keyring::Error::NoEntry` occurs while `enc1:` files exist on disk, `ensure_key_exists()` refuses to generate a replacement key and enters read-only emergency mode.
- **Downgrade Defense & Legacy `.bak` Re-Encryption (`SEC-04`, `SEC-05`):** Cold settings load and sheets `.bak` recovery/quarantine are serialized under `state.write_lock`, and recovered legacy plaintext `.bak` files are automatically re-encrypted on load (`test_sec04_sec05_concurrent_load_and_plaintext_bak_reencrypt`, `test_sec05_plaintext_bak_reencrypted_on_recovery`).
- **Backend Input Validation (`SEC-06`):** `Settings::sanitize()` clamps and whitelists all setting fields on load/save (`test_sec06_settings_sanitize_clamps_and_validates`), `OverlayTimerState::sanitize()` validates live overlay payloads, and `sanitize_export_date()` strictly enforces `YYYY-MM-DD` CSV filenames (`test_sec06_sanitize_export_date`).
- **Memory Key Caching (`SEC-08`):** Master key is generated directly into `secrecy::SecretVec<u8>` via `OsRng` and cached in `AppState`.

### 2. Least-Privilege Capabilities, Window ACLs & Strict CSP
- **Least-Privilege Capabilities (`SEC-03`):** Removed wildcard `core:default` and `core:event:default` from `src-tauri/capabilities/{main,hud,overlay}.json`. `overlay.json` is strictly listen-only for events.
- **Command-Level Window Label Checks (`SEC-03`):** All storage, export, settings (`load_settings` main-only; minimal read-only `load_hud_config` for HUD), and window/overlay commands enforce `window.label()` ACLs in Rust.
- **Strict CSP (`SEC-07`):** Extracted all inline `<style>` blocks into `src/hud.css` and `src/overlay.css`, removed all inline HTML `style=` attributes and JS `cssText` assignments, and enforced `default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'`.

### 3. Dependency Vulnerability Resolution (`SEC-02`)
- **RUSTSEC-2026-0386 (`tokio`):** Resolved. Upgraded to `tokio = "=1.54.1"` and trimmed features from `full` to `["rt-multi-thread", "macros", "sync", "time", "fs", "io-util"]`.
- **RUSTSEC-2026-0486 (`rustix`):** Resolved. Upgraded to `rustix 1.1.6` (and yanked `async-executor 1.14.0` upgraded to `1.14.1`).
- **RUSTSEC-2024-0374 (`event-listener`):** Resolved (`5.4.2`).
- **RUSTSEC-2024-0429 (`glib 0.18.5`):** Accepted exception for non-distributed Linux GTK dependency, documented in `.cargo/audit.toml` (`deny = ["unsound"]`) and `SECURITY.md`.
- **Verification Gate (`MAINT-02`):** `cargo audit --file src-tauri/Cargo.lock --deny unsound` exits `0` (0 denied vulnerabilities, 0 yanked crates) and `cargo clippy --all-targets -- -D warnings` exits `0` (0 warnings).
