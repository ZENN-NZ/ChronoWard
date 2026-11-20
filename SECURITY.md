# Security Architecture & Data Protection Policy — ChronoWard 2.0

## High-Level Overview

ChronoWard is engineered as a **local-first, fully offline computational prosthesis**. Data sovereignty, zero telemetry, and hardware-backed encryption at rest are fundamental architectural requirements. No data is ever transmitted to remote servers — all records exist strictly on your local workstation.

---

## Security Model & Data Protection

| Storage File | Protection Model | Encryption Control |
| :--- | :--- | :--- |
| `sheets.json` | AES-256-GCM Encrypted | Hardware-backed OS Keychain key (`com.chronoward.app`) |
| `timers.json` | AES-256-GCM Encrypted | Hardware-backed OS Keychain key (`com.chronoward.app`) |
| `settings.json` | AES-256-GCM Encrypted | Hardware-backed OS Keychain key (`com.chronoward.app`) |

### Encryption Architecture
- **Authenticated Encryption**: AES-256-GCM with cryptographically secure 96-bit random nonces generated directly from `rand::rngs::OsRng` per write transaction.
- **Hardware Key Storage**: Master 256-bit keys are generated via `OsRng`, reside in OS keychains (Windows DPAPI, macOS Keychain, Linux `libsecret` via `keyring v3`), and never touch unencrypted disk storage.
- **Zero-IPC Memory Caching**: Master key is safely cached in application state memory using `secrecy::SecretVec<u8>`, preventing OS IPC overhead during rapid timer ticks and typing.
- **Payload Sentinel & Guard**: Files use an `enc1:` header sentinel; corrupted or invalid sentinels trigger safe rejection, `.bak` fallback recovery (with automatic re-encryption of legacy plaintext `.bak` files), and timestamped quarantine.
- **Unix Permissions**: On Unix systems, data directories (`~/.local/share/ChronoWard/timesheet-data/`) are restricted to `0700` (owner-only access).

---

## Core Security & Concurrency Controls

### 🔒 1. Command-Level Downgrade Attack Prevention
- **Keychain Initialization Guard**: The Rust backend (`crypto.rs` & `state.rs`) tracks keychain creation state (`is_new_key`).
- **Strict Downgrade Enforcement**: If an established OS Keychain key exists on the system, loading unencrypted plaintext files is strictly blocked across all storage commands (`load_sheets`, `load_timers`, `load_settings`), neutralizing unauthorized downgrade attacks.
- **Read-Only Preservation**: When the app boots in Emergency Read-Only Mode (`is_read_only()`), `load_settings` never quarantines or renames encrypted `settings.json` and startup skips OS autostart mutations.

### 🛡️ 2. File Concurrency, Atomic Writes & Backend Input Validation
- **Thread-Safe Serialization**: File writes and cold-load recovery/quarantine paths are serialized under an asynchronous lock (`tokio::sync::Mutex<()>`) in `AppState`, preventing concurrent TOCTOU races across simultaneous saves and startup hydration.
- **Atomic Disk Writes**: Save transactions write to unique nanosecond-timestamped `.tmp` files prior to atomic renaming, keeping a `.bak` backup copy and preventing partial file corruption.
- **Backend Input Sanitization**: `Settings::sanitize()` clamps and whitelists all setting fields on load/save, `OverlayTimerState::sanitize()` validates overlay pill payloads, and `export_csv` strictly validates export dates (`YYYY-MM-DD`) to prevent path traversal in suggested filenames.
- **Orphaned File Purging**: Automatic startup routines clean up leftover temporary files (`.tmp.*`) older than 1 hour.
- **Corrupt File Quarantine**: Unrecoverable damaged data files are isolated to `<filename>.corrupt.<timestamp>` while preserving safe application recovery.

### 📊 3. CSV Formula Injection Neutralization
- **Export Cell Sanitization**: `sanitizeCsvCell()` inspects export fields for formula trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`) and prepends a single quote `'` to neutralize formula execution in spreadsheet software.
- **Type Preservation**: Uses nullish coalescing logic (`val ?? ''`) to preserve legitimate numeric `0` and boolean `false` values without data loss.

### 🪟 4. Least-Privilege Process Isolation & Strict CSP Boundary
- **Least-Privilege Capabilities**: Main (`main.json`), Quick Capture HUD (`hud.json`), and Overlay (`overlay.json`) windows declare explicit minimal permissions without wildcard `core:default` or `core:event:default`. The overlay webview is strictly listen-only for events, and `hud` only accesses minimal read-only `HudConfig` (`load_hud_config`).
- **Window-Label IPC ACLs**: Sensitive Rust IPC commands validate `window.label()` to enforce per-window authorization boundaries.
- **Global Shortcuts**: System-wide keybindings (`Ctrl+Shift+Space`) are registered and handled directly in native Rust space via `tauri-plugin-global-shortcut`.
- **Strict Content Security Policy (CSP)**: Zero `'unsafe-inline'` in both scripts and styles, plus `connect-src 'none'` to enforce webview network isolation:

```http
default-src 'self';
script-src 'self';
style-src 'self';
font-src 'self';
img-src 'self' data:;
connect-src 'none';
frame-src 'none';
object-src 'none'
```

---

## Emergency Protections & Error Resiliency

- **Emergency Read-Only Mode**: If the OS Keychain becomes unreachable on boot while encrypted files exist, ChronoWard enters **Emergency Read-Only Mode** (disabling all mutating controls across Main and HUD windows while keeping historical date viewing available) without quarantining or destroying encrypted files.
- **Mid-Session Protection**: If keychain access or decryption fails mid-session, write operations are blocked (`WRITE_BLOCKED_EMERGENCY_MODE`) to prevent unencrypted disk leaks or data loss.
- **Mutex Panic Protection**: State locks utilize safe unwrapping handlers (`unwrap_or_else`) to eliminate thread lock poisoning cascades.

---

## Threat Model Summary

| Threat Vector | Mitigation Strategy | Status |
| :--- | :--- | :--- |
| **Local Disk Inspection** | AES-256-GCM hardware key encryption at rest (`OsRng`) | Protected |
| **Plaintext Downgrade** | Hardware key state checking (`is_new_key`) & command routing | Protected |
| **XSS / Inline Injection** | Strict `script-src 'self'; style-src 'self'` CSP + `escHtml()` | Protected |
| **Cross-Window Privilege Escalation** | Explicit least-privilege capabilities + Rust `window.label()` ACLs | Protected |
| **Formula Injection** | Automatic CSV field sanitization with formula trigger escaping | Protected |
| **Save & Recovery Race Conditions** | Async `write_lock` serialization + atomic `.tmp`/`.bak` pipeline | Protected |
| **Network Data Leaks** | Webview CSP network block (`connect-src 'none'`) | Protected |

---

## Supported Versions

| Version | Status | Security Maintenance |
| :--- | :--- | :--- |
| **2.x (Current)** | ✅ Active | Fully Supported |
| **1.x** | ⚡ Maintenance | Critical Security Patches Only |
| **< 1.3** | ❌ Deprecated | End of Life |

---

## Temporary Dependency Advisory Exception

`RUSTSEC-2024-0429` applies to `glib 0.18.5`, which enters the dependency graph through Tauri's Linux WebKit/GTK support. The current Tauri and WebKit crate releases do not provide a compatible upgrade to the patched `glib 0.20` line.

This advisory is temporarily accepted because ChronoWard is not currently distributed for Linux. Windows releases do not load this Linux GTK dependency. The exception does not permit suppressing the advisory from audit output or publishing a Linux build while it remains unresolved.

- **Accepted:** 2026-08-24
- **Last Verified (`cargo audit --deny unsound`):** 2026-11-20 (0 denied vulnerabilities, 0 yanked crates; `tokio 1.54.1` and `rustix 1.1.6` patched)
- **Review trigger:** Before any Linux release, or when Tauri provides a compatible patched dependency path
- **Required action:** Re-run `cargo audit --deny unsound`, upgrade to the maintained dependency path, and complete Linux-specific testing before distribution

---

## Reporting Vulnerabilities

To report a security vulnerability, please open a report via GitHub [Security Advisories](../../security/advisories/new) or contact the project maintainers directly.

Initial response SLA: **48 hours**.
