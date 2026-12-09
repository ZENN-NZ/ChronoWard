# ChronoWard 2.0 — Full Code Review Report (`UI/Dev` Branch, ICM Stage 06 Pass 4)

**Target Branch:** `UI/Dev` at commit `378980d` (`origin/UI/Dev`, working tree clean)
**Diff Baseline:** `dev` at commit `296668e` (24 files changed; `+4,802` / `-1,629` lines)
**ICM Stage:** `06_code_review` (Pass 4 — Full Codebase + M3/Pomodoro Redesign Audit)
**Review Scope:** Security & Cryptography, Core Features & Functions, Claims vs. Reality (Feature & Doc Parity), Material Design 3 UI/UX & Accessibility, and Maintenance/Test Architecture
**Review Date:** 2026-11-20

> [!IMPORTANT]
> This review uncovered **2 Critical** and **10 High** findings across security, M3 theming, emergency-mode handling, and Pomodoro state logic that were missed by existing unit tests (`27/27` JS and `28/28` Rust passing). Notably, CSS inheritance shadowing on `<body class="theme-*">` disables runtime M3 Custom Seed Color and Dark/Light Scheme Mode switching in WebView2 (`UI-01`), `load_settings_impl` destructively quarantines encrypted `settings.json` during emergency read-only boot (`SEC-01`), and `cargo audit --deny unsound` fails with two denied unsound Rust advisories (`SEC-02`).

---

## 1. Executive Summary & Live Verification Results

### 1.1 Automated Checks Executed (Read-Only)

| Check / Command | Scope | Result | Key Observations |
| :--- | :--- | :---: | :--- |
| `npm test` (`node --test`) | `tests/utils.test.js` (11), `tests/timers.test.js` (6), `tests/m3-color.test.js` (10) | **PASS (27/27)** | Pure unit logic passes, but tests mock `document` and never evaluate `src/styles.css` cascade or real CSS token pairs. |
| `cargo test --manifest-path src-tauri/Cargo.toml` | `chronoward-lib` unit & integration tests | **PASS (28/28)** | `.icm/` documentation inaccurately reports `27/27`. No tests cover `load_settings_impl` in emergency mode or `EmergencyModeInfo` JSON keys. |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets` | Rust workspace & tests | **2 Warnings** | Two `clippy::collapsible_if` warnings at [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L64-L68) and [scheduler.rs](file:///c:/Projects/ChronoWard/src-tauri/src/scheduler.rs#L115-L120). |
| `cargo audit --file src-tauri/Cargo.lock --deny unsound` | 531 Cargo crate dependencies | **FAIL (exit 1)** | **2 denied `unsound` advisories** (`RUSTSEC-2026-0386` in `tokio 1.53.0`; `RUSTSEC-2026-0486` in `rustix 1.1.4`), **1 yanked** (`async-executor 1.14.0`), and **10 unmaintained** crates (including `chrono 0.4.45` `RUSTSEC-2026-0543`), beyond ignored `RUSTSEC-2024-0429` (`glib 0.18.5`). |
| `npm audit --json` | 14 NPM dependencies | **PASS (0 vulns)** | `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, and `@tauri-apps/cli` have 0 advisories. |
| Static CSS vs. `m3-color.js` Drift Script | All 10 `.theme-*` blocks in [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L129-L715) vs. [m3-color.js](file:///c:/Projects/ChronoWard/src/m3-color.js) | **DRIFT FOUND** | Static CSS blocks diverge from `m3-color.js` across 5 themes (`aurora`: 1 diff; `ember`: 31 diffs; `forest`: 31 diffs; `rose`: 18 diffs; `steel`: 30 diffs) and override `<html>.style` via CSS inheritance shadowing. |
| WCAG 2.1 AA Contrast Matrix | 10 themes × Dark/Light × 18 real CSS pairs + 6 custom seeds | **1 PAIR FAILS AA** | Core `X / on-X` pairs pass `>= 4.5:1`, but placeholder text (`--md-sys-color-outline` on `--md-sys-color-surface-container-highest`) drops to **`3.45:1`** (and `3.85:1` on `surface-container`) in Light mode (worst: `light/obsidian`). |
| Tauri ACL Manifest Audit | [acl-manifests.json](file:///c:/Projects/ChronoWard/src-tauri/gen/schemas/acl-manifests.json) & [capabilities/](file:///c:/Projects/ChronoWard/src-tauri/capabilities/main.json) | **OVER-PRIVILEGED** | `core:default` includes `core:event:default`, `core:window:default`, `core:webview:default`, `core:app:default`, `core:path:default`, `core:image:default`, `core:resources:default`, `core:menu:default`, `core:tray:default`; `core:event:default` already grants `allow-listen`, `allow-unlisten`, `allow-emit`, `allow-emit-to`. |

---

### 1.2 Findings Breakdown

**By Severity:** **Critical:** 2 | **High:** 10 | **Medium:** 13 | **Low:** 4 | **Total:** **29**

**By Category:**

| Category | Code | Critical | High | Medium | Low | Total |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Security, Crypto & Data Integrity | `SEC` | 1 | 2 | 4 | 1 | **8** |
| UI, Material Design 3 & Accessibility | `UI` | 1 | 3 | 3 | 0 | **7** |
| Core Features, State & Correctness | `FUNC` | 0 | 5 | 4 | 0 | **9** |
| Feature Parity & Documentation Drift | `DOC` | 0 | 0 | 2 | 1 | **3** |
| Code Hygiene, Dead Code & Tests | `MAINT` | 0 | 0 | 0 | 2 | **2** |
| **Total** | | **2** | **10** | **13** | **4** | **29** |

**By T-Shirt Size** *(Rubric: **XS** <30m, **S** 30m–2h, **M** 2–6h, **L** 0.5–2d, **XL** 2d+)*:
- **XS:** 2 (`UI-04`, `SEC-08`)
- **S:** 18 (`SEC-01`, `SEC-04`, `SEC-05`, `SEC-06`, `UI-01`, `UI-02`, `UI-03`, `UI-06`, `UI-07`, `FUNC-01`, `FUNC-02`, `FUNC-05`, `FUNC-06`, `FUNC-07`, `FUNC-08`, `FUNC-09`, `DOC-03`, `MAINT-01`)
- **M:** 8 (`SEC-02`, `SEC-03`, `SEC-07`, `UI-05`, `FUNC-03`, `FUNC-04`, `DOC-02`, `MAINT-02`)
- **L:** 1 (`DOC-01` — or **XS** if scoped to documentation alignment only; `DOC-02` is similarly **XS** if doc-only)
- **Total:** **29**

---

## 2. Detailed Findings by Domain

### 2.1 Security, Cryptography & Data Integrity (`SEC`)

#### `SEC-01` — `load_settings_impl` Destructively Quarantines Valid Encrypted `settings.json` in Emergency Read-Only Mode & Re-Enables OS Autostart
- **Severity:** Critical | **T-Shirt Size:** S | **Phase:** 1
- **Files:** [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L23-L102), [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L123-L134)
- **Evidence:** Unlike `load_sheets_impl` ([sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L57-L64)) and `load_timers_impl` ([timers.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/timers.rs#L30-L33)), `load_settings_impl` performs no `state.is_read_only()` or `state.emergency_mode.is_some()` check. When the OS keychain is unavailable (`crypto_key = None`), `try_load_settings_file` fails decryption, and line 69 executes `tokio::fs::rename(&path, &quarantine)`—moving valid encrypted `settings.json` aside—then tries `.json.bak`, fails again, and falls back to `Settings::default()`. Immediately afterward, the startup task in [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L126-L133) reads `settings.auto_start` (which defaults to `true` via `default_auto_start()`) and calls `manager.enable()`.
- **Impact:** Violates ChronoWard's read-only emergency-mode invariant ("no disk mutations when keychain unavailable"). Destructively renames a valid encrypted `settings.json` into a quarantine file on boot, resets user preferences to defaults, and silently re-enables OS autostart even if the user explicitly disabled it.
- **Recommended Fix:**
  1. At the top of `load_settings_impl`, if `state.is_read_only()` is true, avoid any `rename`, `copy`, or `atomic_write`: return `Settings::default()` immediately if disk files use `enc1:` (only reading legacy plaintext if `!raw.trim().starts_with("enc1:")`).
  2. In `lib.rs`, skip `autolaunch().enable()/disable()` synchronization when `state.is_read_only()` is true.
  3. Add a Rust regression test asserting `load_settings_impl` leaves encrypted `settings.json` intact on disk when keychain is unavailable.

#### `SEC-02` — `cargo audit --deny unsound` Fails with 2 Denied Unsound Advisories, 1 Yanked, and 10 Unmaintained Crates
- **Severity:** High | **T-Shirt Size:** M | **Phase:** 1
- **Files:** [Cargo.toml](file:///c:/Projects/ChronoWard/src-tauri/Cargo.toml#L34), [Cargo.toml](file:///c:/Projects/ChronoWard/src-tauri/Cargo.toml#L56-L61), [Cargo.lock](file:///c:/Projects/ChronoWard/src-tauri/Cargo.lock), [audit.toml](file:///c:/Projects/ChronoWard/.cargo/audit.toml)
- **Evidence:** Running `cargo audit --file src-tauri/Cargo.lock --deny unsound` exits with code `1` (`error: 2 denied warnings found! warning: 11 allowed warnings found`):
  - **Denied (`unsound`):** `RUSTSEC-2026-0386` (`tokio 1.53.0` — "`AsyncFd::new` and related constructors violate I/O safety"; directly pinned `=1.53.0` with `features = ["full"]`), and `RUSTSEC-2026-0486` (`rustix 1.1.4` — "xattr functions mark unwritten bytes as initialized when given a zero-length buffer").
  - **Yanked:** `async-executor 1.14.0` (transitive via `zbus 5.18.0` / `tauri-plugin-single-instance`).
  - **Unmaintained (10 warnings):** `chrono 0.4.45` (`RUSTSEC-2026-0543`, directly pinned `=0.4.45`), `proc-macro-error 1.0.4` (`RUSTSEC-2024-0370`), `unic-char-property`/`unic-char-range`/`unic-common`/`unic-ucd-ident`/`unic-ucd-version 0.9.0`, and `zbus_names 4.3.4`/`zvariant 5.13.1`/`zvariant_derive 5.13.1`, plus ignored `RUSTSEC-2024-0429` (`glib 0.18.5`).
- **Impact:** Directly violates [security_policy.md](file:///c:/Projects/ChronoWard/.icm/_config/security_policy.md#L41) (`cargo audit` must pass with `--deny unsound`) and exposes the binary to memory/I/O-safety soundness bugs and a yanked crate.
- **Recommended Fix:**
  1. Upgrade `tokio` in `Cargo.toml` to a patched `1.x` version without `RUSTSEC-2026-0386` and tighten `features` from `"full"` to the minimal required set (`["rt-multi-thread", "macros", "sync", "time", "fs", "io-util"]`).
  2. Run `cargo update -p rustix -p async-executor` (and update Tauri plugin versions if needed) to clear `RUSTSEC-2026-0486` and the yanked crate.
  3. Re-run `cargo audit --deny unsound` as a hard release gate; schedule migration off direct `chrono` usage to `jiff` or `time`.

#### `SEC-03` — Over-Privileged Multi-Window Capabilities & Missing Rust `window.label()` ACL Checks
- **Severity:** High | **T-Shirt Size:** M | **Phase:** 2
- **Files:** [main.json](file:///c:/Projects/ChronoWard/src-tauri/capabilities/main.json), [hud.json](file:///c:/Projects/ChronoWard/src-tauri/capabilities/hud.json), [overlay.json](file:///c:/Projects/ChronoWard/src-tauri/capabilities/overlay.json), [window.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/window.rs#L6-L135), [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L19)
- **Evidence:**
  1. [acl-manifests.json](file:///c:/Projects/ChronoWard/src-tauri/gen/schemas/acl-manifests.json) shows `"core:default"` expands to `core:path:default`, `core:event:default`, `core:window:default`, `core:webview:default`, `core:app:default`, `core:image:default`, `core:resources:default`, `core:menu:default`, and `core:tray:default`, and `"core:event:default"` already grants `allow-listen`, `allow-unlisten`, `allow-emit`, `allow-emit-to`. Thus `hud.json` and `overlay.json` both hold full `core:event:default` and window/webview/tray defaults—allowing `overlay` to emit `hud-entry-added` and `hud` to listen to any event.
  2. None of the 7 commands in [window.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/window.rs#L6-L135) (`set_warning_active`, `is_warning_active`, `set_always_on_top`, `show_window`, `minimize_to_tray`, `toggle_hud_cmd`, `hide_hud_cmd`) check `window.label()`.
  3. `load_settings` ([settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L19)) has no `window.label()` check and exposes the entire `Settings` payload to `overlay` as well as `hud`.
- **Impact:** Breaks the least-privilege multi-window isolation guarantee claimed in `README.md`, `CHANGELOG.md`, and `.icm/_config/architecture_spec.md`. Any compromise in `overlay` or `hud` can manipulate main window visibility, `alwaysOnTop`, warning state, and emit arbitrary inter-window events.
- **Recommended Fix:**
  1. Replace `"core:default"` and `"core:event:default"` in `hud.json` and `overlay.json` with explicit granular permissions (`core:event:allow-emit` + `core:event:allow-listen` only where needed, scoped if supported; drop tray/menu/window creation permissions).
  2. Add `window: tauri::WebviewWindow` and enforce strict `window.label()` checks on every command in `window.rs` (`set_warning_active`, `set_always_on_top`, `minimize_to_tray`, `toggle_hud_cmd` -> `"main"`; `hide_hud_cmd` -> `"hud"` or `"main"`; `show_window`, `is_warning_active` -> `"overlay"` or `"main"`).
  3. Restrict `load_settings` to `"main"` and provide a minimal read-only `load_hud_config` command (`hourIncrement`, theme/M3 fields only) for `"hud"`.

#### `SEC-04` — Startup Race Condition on `load_settings_impl` & Unserialized `.json.bak` Recovery Copies
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 2
- **Files:** [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L124-L134), [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L23-L102), [sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L70-L112), [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L57-L66)
- **Evidence:** On boot, `lib.rs` spawns an async task calling `load_settings_impl`, while `app.js` and `hud.js` simultaneously invoke `load_settings`. Before `state.settings` is populated, all three tasks pass the cache check and race through file reading, legacy plaintext re-encryption, corrupt quarantine (`fs::rename`), and backup copy (`fs::copy`). Additionally, `sheets.rs` lines 71, 99, and 157 copy `.bak` to primary without acquiring `state.write_lock`.
- **Impact:** Concurrent boot callers can collide on `settings.json` re-encryption or quarantine the same file twice under Windows file-locking semantics (`ERROR_SHARING_VIOLATION`), potentially falling back to defaults.
- **Recommended Fix:** Acquire `state.write_lock` (or a dedicated `init_settings_lock`) around cold loads, migrations, quarantine renames, and `.bak` restoration, re-checking the in-memory cache immediately after acquiring the lock.

#### `SEC-05` — Recovered Legacy Plaintext `.json.bak` Files Are Not Re-Encrypted & Misleading `quarantinedTo` Warning
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 2
- **Files:** [sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L30-L38), [sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L70-L112), [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L71-L93)
- **Evidence:**
  1. When `sheets.json` or `settings.json` is restored from `.json.bak` during a first-run keychain initialization (`is_new_key == true`), `try_recover_from_bak` / `try_load_settings_file` discards `needs_reencrypt` and copies raw `.bak` bytes directly onto the primary path (`tokio::fs::copy(&bak_path, &path)`). If `.bak` held legacy plaintext JSON, the primary file remains plaintext on disk; on the next launch (`is_new_key == false`), `crypto::decrypt` rejects it as an `"Insecure downgrade attack"`.
  2. When primary `sheets.json` is missing and restored from `.bak`, [sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L76-L77) returns `"warning": "CORRUPT_DATA_QUARANTINED"` with `"quarantinedTo": bak_path`, causing [app.js](file:///c:/Projects/ChronoWard/src/app.js#L214-L216) to falsely warn the user that their backup path was quarantined as corrupt data.
- **Impact:** First-run backup recovery from legacy plaintext locks out the user on subsequent restart; missing-file backup recovery displays alarming false quarantine warnings.
- **Recommended Fix:** Whenever recovered backup content came from `WasPlaintext`, encrypt it via `state.encrypt` and write via `atomic_write` (when `!state.is_read_only()`); return `"warning": "RECOVERED_FROM_BACKUP"` when recovering a missing primary file without quarantine.

#### `SEC-06` — Missing Backend Input Validation on `save_settings` & Unsanitized `export_csv` Filename
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 2
- **Files:** [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs#L107-L152), [csv.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/csv.rs#L26-L36), [state.rs](file:///c:/Projects/ChronoWard/src-tauri/src/state.rs#L28-L88)
- **Evidence:**
  1. `save_settings` trusts all frontend `Settings` fields without enforcing the bounds declared in [data_schema.json](file:///c:/Projects/ChronoWard/.icm/_config/data_schema.json#L43-L76): `hour_increment` could be `<= 0` or `NaN`, `min_hours_warning` outside `[0, 24]`, `pomo_work_minutes == 0`, `overlay_position` / `scheme_mode` outside their enums, or `custom_seed_color` non-hex.
  2. [csv.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/csv.rs#L35) constructs `format!("timesheet_{}.csv", payload.date)` without validating `payload.date` (`YYYY-MM-DD`), allowing path separators or special characters in the default dialog filename if compromised IPC input occurs.
- **Impact:** Invalid or corrupted settings persisted to `settings.json` can break division/timer math (`hour_increment = 0`) or desync enum UI state; unsanitized `payload.date` weakens defense-in-depth at the Rust boundary.
- **Recommended Fix:** Implement `Settings::sanitize(&mut self)` in `state.rs` and invoke it in both `load_settings_impl` and `save_settings`; validate `payload.date` against `^\d{4}-\d{2}-\d{2}$` in `csv.rs` (falling back to `"export"`).

#### `SEC-07` — CSP Allows `style-src 'unsafe-inline'` Due to Inline `<style>` & `style="..."` Usage
- **Severity:** Medium | **T-Shirt Size:** M | **Phase:** 4
- **Files:** [tauri.conf.json](file:///c:/Projects/ChronoWard/src-tauri/tauri.conf.json#L13), [hud.html](file:///c:/Projects/ChronoWard/src/hud.html#L8-L250), [overlay.html](file:///c:/Projects/ChronoWard/src/overlay.html#L5-L91), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L29-L367), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L521-L556)
- **Evidence:** `tauri.conf.json#L13` still permits `style-src 'self' 'unsafe-inline'`. Removing `'unsafe-inline'` currently breaks all styles in `hud.html` and `overlay.html` (embedded `<style>` tags) plus inline `style="..."` attributes in `index.html`, `app.js` (`renderThemeGrid`, `showToast`, `renderDateRangeTimesheets`), and `hud.html`.
- **Impact:** Increases CSS injection surface in any HTML template sink; departs from the strict `'self'` discipline applied to `script-src`.
- **Recommended Fix:** Move embedded `<style>` blocks into `src/hud.css` and `src/overlay.css`, replace inline `style="..."` / `.style.cssText` attributes with CSS classes (preserving CSSOM `element.style.setProperty` for dynamic M3 `--md-sys-color-*` values, which is CSP-safe under `style-src 'self'`), and tighten `tauri.conf.json` CSP to `style-src 'self'`.

#### `SEC-08` — Key & Nonce Generation Uses `thread_rng()` Instead of `OsRng` & Unwrapped Key Buffers
- **Severity:** Low | **T-Shirt Size:** XS | **Phase:** 2
- **Files:** [crypto.rs](file:///c:/Projects/ChronoWard/src-tauri/src/crypto.rs#L66-L110), [crypto.rs](file:///c:/Projects/ChronoWard/src-tauri/src/crypto.rs#L131-L132)
- **Evidence:** [security_policy.md](file:///c:/Projects/ChronoWard/.icm/_config/security_policy.md#L7) specifies *"OS-native CSPRNG"*, whereas `crypto.rs` calls `rand::thread_rng()` (userspace ChaCha20 seeded from OS) for both 256-bit key generation and 96-bit AES-GCM nonces, and `ensure_key_exists` returns a plain `Vec<u8>` before wrapping in `SecretVec<u8>` in `probe_keychain`.
- **Impact:** Minor cryptographic hygiene gap and brief non-zeroized key material lifetime in stack/heap moves.
- **Recommended Fix:** Use `rand::rngs::OsRng` directly for key and nonce generation, and return `SecretVec<u8>` directly from `generate_random_key()` and `ensure_key_exists()`.

---

### 2.2 User Interface, Material Design 3 & Accessibility (`UI`)

#### `UI-01` — CSS Custom Property Inheritance Shadowing Completely Breaks M3 Custom Seed Color, Dark/Light Scheme Mode, and Runtime HCT Engine
- **Severity:** Critical | **T-Shirt Size:** S | **Phase:** 1
- **Files:** [m3-color.js](file:///c:/Projects/ChronoWard/src/m3-color.js#L570-L595), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L129-L715), [hud.html](file:///c:/Projects/ChronoWard/src/hud.html#L7-L31)
- **Evidence:**
  1. `applyM3ThemeToDocument` ([m3-color.js](file:///c:/Projects/ChronoWard/src/m3-color.js#L573-L580)) sets all 50 `--md-sys-color-*` and legacy custom properties onto `document.documentElement.style` (`<html>`), and immediately sets `document.body.className = "theme-" + themeId`.
  2. [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L129-L715) defines all 50 static custom properties directly on `.theme-midnight`, `.theme-obsidian`, `.theme-aurora`, `.theme-ember`, `.theme-forest`, `.theme-rose`, `.theme-steel`, `.theme-void`, `.theme-neon`, and `.theme-light` (`<body>`).
  3. Because CSS custom properties set on a child (`<body>`) override inherited custom properties from its parent (`<html>`), **every single M3 variable generated by `m3-color.js` is shadowed and ignored** across `<body>` and all descendants in both `index.html` and `hud.html`!
  4. Furthermore, static CSS definitions have drifted from `m3-color.js` across 5 themes (`aurora`: 1 diff; `ember`: 31 diffs; `forest`: 31 diffs; `rose`: 18 diffs; `steel`: 30 diffs), so users see stale static CSS instead of the HCT tokens tested in `tests/m3-color.test.js`.
- **Impact:** Both flagship Stage 07 Material You features—**Color Scheme Mode (`Auto` / `Dark` / `Light`)** and **Custom M3 Seed Color**—produce **zero color changes** across the UI in the live app!
- **Recommended Fix:** Move only the default Midnight fallback tokens into `:root` (for instant pre-JS render without FOUC) and delete all `.theme-*` custom property blocks from `src/styles.css` (and remove duplicate `:root` color tokens from `hud.html`, or scope them to fallback only before `hud.js` loads). Add a regression check in `tests/m3-color.test.js` asserting `styles.css` does not redeclare `--md-sys-color-*` on `.theme-*`.

#### `UI-02` — Light Mode Broken for `Midnight`/`Obsidian` & Dark Mode Broken for `Light` Due to `<html>` vs. `<body>` Selector Mismatch
- **Severity:** High | **T-Shirt Size:** S | **Phase:** 1
- **Files:** [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L239-L275), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L846-L849), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1076-L1080), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L2374-L2378), [m3-color.js](file:///c:/Projects/ChronoWard/src/m3-color.js#L590-L593)
- **Evidence:** `applyM3ThemeToDocument` places `data-theme-mode="dark"|"light"` and `data-theme-material` on `<html>`, while `body.className` holds `theme-${themeId}`. In CSS, `:not([data-theme-mode="light"])` on `.theme-obsidian` tests `<body>` itself (which never has `data-theme-mode`), so `.theme-obsidian:not([data-theme-mode="light"]) .main-content` **always matches even in Light mode**—painting near-black `rgba(8, 1, 15, 0.94)` glass gradients under dark `#1c1b20` text! Conversely, `.theme-light .date-input::-webkit-calendar-picker-indicator` and `.theme-light .nav-btn:hover` always match `<body class="theme-light">` even when switched to Dark Scheme Mode, making native date/time picker icons invisible dark-on-dark.
- **Impact:** Switching `Midnight` or `Obsidian` to Light Scheme Mode creates unreadable dark-on-dark surfaces; switching `Light` to Dark Scheme Mode breaks hover layers and renders black picker icons invisible.
- **Recommended Fix:** Replace `.theme-midnight`/`.theme-obsidian` material selectors with `[data-theme-mode="dark"][data-theme-material="midnight-velvet"]` and `[data-theme-mode="dark"][data-theme-material="volcanic-glass"]` (matching `<html>` directly), and replace all `.theme-light ...` overrides with `[data-theme-mode="light"] ...`.

#### `UI-03` — All 7 Toggle Switches Inaccessible to Keyboard & Screen Readers (`display: none`) + Missing `:focus-visible` & Form Labels
- **Severity:** High | **T-Shirt Size:** S | **Phase:** 4
- **Files:** [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L949-L951), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L50-L65), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L207), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L345-L472)
- **Evidence:**
  1. `.toggle-switch input { display: none; }` hides every toggle checkbox from the accessibility tree and keyboard Tab order (`projectModeToggle`, `detailedModeToggle`, `settingCustomSeedToggle`, `settingAutoRotateTheme`, `settingProjectMode`, `settingDetailedMode`, `settingAutoStart`).
  2. Across 2,621 lines of `styles.css`, **only `.theme-swatch:focus-visible`** defines a keyboard focus ring; buttons, nav items, tabs, chips, and steppers have no `:focus-visible` outline.
  3. `#cleanSlateRingWrap` ([index.html](file:///c:/Projects/ChronoWard/src/index.html#L207)) is a clickable `<div>` with no `role="button"`, `tabindex="0"`, or key handler.
  4. Most Settings `<label class="setting-label">` elements (`settingOverlayPosition`, `settingIncrement`, `settingMinHours`, `settingWarningTime`, `focusTime1–3`, and toggles) lack `for="..."` attributes, and `#selectedDate` / `#selectAllCheck` lack `aria-label`s.
- **Impact:** Keyboard-only and screen-reader users cannot operate any toggle switch, interact with the Pomodoro ring, or identify settings controls reliably.
- **Recommended Fix:** Replace `display: none` with visually-hidden CSS (`position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none;`) and style `.toggle-switch input:focus-visible + .toggle-track` with a 2px `--md-sys-color-primary` outline; add universal `:focus-visible` indicators across interactive elements; make `#cleanSlateRingWrap` a `<button type="button">` (or keyboard-accessible role); add `for` and `aria-label` attributes.

#### `UI-04` — Missing `color-scheme: dark/light` and `<option>` Styling on Windows WebView2
- **Severity:** High | **T-Shirt Size:** XS | **Phase:** 4
- **Files:** [styles.css](file:///c:/Projects/ChronoWard/src/styles.css), [hud.html](file:///c:/Projects/ChronoWard/src/hud.html#L155-L168)
- **Evidence:** Neither `:root` nor `[data-theme-mode]` declares CSS `color-scheme: dark` / `color-scheme: light`, nor are `<select> option` elements styled.
- **Impact:** On Windows WebView2 (Chromium/Edge), native `<select>` dropdown popups, `<input type="date">` / `<input type="time">` popups, and native scrollbars ignore dark CSS tokens and flash bright white native OS menus—jarring in Dark/OLED themes and potentially showing light text on white option backgrounds.
- **Recommended Fix:** Set `:root[data-theme-mode="dark"] { color-scheme: dark; }` and `:root[data-theme-mode="light"] { color-scheme: light; }` in `styles.css`, and explicitly style `select option` with `background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface);`.

#### `UI-05` — Layout Overflow at `minWidth: 800×500`, Clipped Bottom-Row Context Menu & Startup Layout Shift
- **Severity:** Medium | **T-Shirt Size:** M | **Phase:** 4
- **Files:** [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1018-L1039), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1212-L1221), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1473-L1486), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1594-L1699), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1887-L1891), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L58), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L306-L317)
- **Evidence:**
  1. `styles.css` has zero `@media` breakpoints while [tauri.conf.json](file:///c:/Projects/ChronoWard/src-tauri/tauri.conf.json#L21-L22) enforces `minWidth: 800, minHeight: 500`. With a `220px` sidebar, only `580px` remains for `.main-content`.
  2. `.table-footer` (`height: 64px; flex-direction: row`) tries to fit 3 `.stat-chip` badges (`~330px`) + `.weekly-completion` (`~340px`), overflowing horizontally at `<960px` widths.
  3. View Timesheets `.view-header` (`height: 64px`) has wrapping date controls inside `.header-right`, causing wrapped buttons to clip vertically.
  4. `.table-container` uses `overflow-y: auto; overflow-x: auto;`, clipping `.row-dropdown` (`top: 100%`) whenever opened on the last row(s) of the sheet.
  5. `#detailedModeSidebarToggle` starts with `style="display:none;"` in HTML and is forced visible inside `applyDetailedMode()` on boot, causing a sidebar jump.
- **Impact:** Controls clip or require awkward horizontal scrolling at the app's minimum supported window size, and users cannot click `Duplicate`/`Delete` on the bottom row without scrolling inside the table.
- **Recommended Fix:** Replace fixed `height: 64px` on `.view-header`/`.table-footer` with `min-height: 64px; height: auto; flex-wrap: wrap; gap: 10px;`; add `@media (max-width: 960px)` rules (collapsing sidebar to a compact rail or wrapping footer/Pomodoro grid cleanly); flip `.row-dropdown` upward on lower rows (or render via viewport coordinates); remove initial `display:none` on `#detailedModeSidebarToggle`.

#### `UI-06` — Missing `prefers-reduced-motion`, Modal ARIA/Focus Trap & Light-Mode Placeholder Contrast (`3.45:1` < AA `4.5:1`)
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 4
- **Files:** [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1304-L1306), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1541-L1571), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1628-L1635), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L1966-L1968), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L482-L532)
- **Evidence:**
  1. Zero `@media (prefers-reduced-motion: reduce)` rules exist despite continuous infinite animations (`pulse-border` 2s infinite, `pulse-dot` 1s infinite).
  2. `#descModal` and `#shortcutsModal` lack `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, focus trapping, and focus restoration on close.
  3. Automated contrast testing shows placeholder text (`--md-sys-color-outline` on `--md-sys-color-surface-container-highest`) falls to **`3.45:1`** in Light mode (worst: `light/obsidian`), below WCAG 2.1 AA `4.5:1`.
  4. `.stat-label` inside tinted container chips uses `--md-sys-color-on-surface-variant` instead of matching `--md-sys-color-on-*-container` tokens, and selected rows (`tr.selected`) style text with `on-primary-container` while `.task-input` overrides it with `--md-sys-color-on-surface`.
- **Impact:** Fails WCAG AA placeholder contrast in Light schemes, ignores OS motion-reduction settings (an important neurodivergent/vestibular accessibility control), and traps screen-reader virtual cursors outside modals.
- **Recommended Fix:** Add `@media (prefers-reduced-motion: reduce)` disabling non-essential transitions/infinite pulses; use `--md-sys-color-on-surface-variant` (at >= 0.85 opacity) for placeholders; add `role="dialog" aria-modal="true"` + focus trap/restore to both modals; align `.stat-label` and `tr.selected input` with M3 `on-*-container` tokens.

#### `UI-07` — UX Friction: Hardcoded `"Today's Log"` Heading on Historical Dates, Destructive Delete Without Undo, HUD Polish & Custom Seed Swatch State
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 4
- **Files:** [index.html](file:///c:/Projects/ChronoWard/src/index.html#L85), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L480-L485), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L744-L753), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1125-L1162), [hud.html](file:///c:/Projects/ChronoWard/src/hud.html#L253-L291), [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L200-L206), [tauri.conf.json](file:///c:/Projects/ChronoWard/src-tauri/tauri.conf.json#L52)
- **Evidence:**
  1. Viewing historical or future dates in Sheet view keeps the static heading `"Today's Log"`, risking accidental logging on the wrong day, with no quick `"Jump to Today"` button (only `Alt+T`).
  2. Deleting single or bulk rows permanently erases tasks and active timers immediately with zero Undo snackbar or confirmation.
  3. In `hud.html`, `<select id="projectSelect">` has an unlabeled blank `<option value="" selected></option>`, there is no `✕` close button, pressing `Enter` inside `<select>` submits the form instead of committing the dropdown option, and the `640×320` HUD window leaves ~110px of dead vertical space below the footer.
  4. When Custom M3 Seed Color is enabled, the previous preset `.theme-swatch` remains visually highlighted `active`; and weekly completion chips look interactive yet aren't clickable.
- **Impact:** Everyday ADHD/executive-dysfunction friction: accidental wrong-day edits, irreversible deletions, awkward HUD keyboard navigation, and misleading active swatch states.
- **Recommended Fix:** Update `.view-title` dynamically (`"Today's Log"` vs. formatted date + `"Today"` chip); add 5-second M3 Snackbar Undo (or multi-delete confirm); refine HUD (`height: ~230`, label blank option `"Category (optional)"`, add `✕` close button, skip `Enter` submit when `e.target.tagName === 'SELECT'`); clear `.theme-swatch.active` when `customSeedEnabled` is true; make weekly chips jump to their date.

---

### 2.3 Core Features, State Management & Correctness (`FUNC`)

#### `FUNC-01` — `EmergencyModeInfo` IPC Field Mismatch (`encrypted_data_exists` vs. `encryptedDataExists`) Overwrites Banner & Incomplete UI Lockdown
- **Severity:** High | **T-Shirt Size:** S | **Phase:** 1
- **Files:** [state.rs](file:///c:/Projects/ChronoWard/src-tauri/src/state.rs#L181-L189), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L185-L212), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L315-L317), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L787-L789)
- **Evidence:**
  1. `EmergencyModeInfo` in `state.rs#L181` lacks `#[serde(rename_all = "camelCase")]`, so [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L151) emits `{ reason, encrypted_data_exists }` on `renderer-ready`, while `load_sheets_impl` ([sheets.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/sheets.rs#L62)) returns `{ code: "EMERGENCY_MODE", reason, encryptedDataExists }`. `init()` first calls `enterEmergencyMode` with `encryptedDataExists: true`, then `renderer-ready` fires `enterEmergencyMode` again with `encryptedDataExists === undefined`—**overwriting the banner text** to the non-encrypted fresh-install message!
  2. `enterEmergencyMode()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L206-L211)) does not disable `#projectModeToggle`, `#detailedModeToggle`, Settings inputs/swatches, `#pomoConfigPanel`, or `hud.html` submission, leaving controls editable in read-only mode (and `#selectedDate` disabled prevents viewing historical dates).
  3. `flushSheetsToDisk()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L787-L789)) catches `WRITE_BLOCKED_EMERGENCY_MODE` and passes `{ encryptedDataExists: true }` unconditionally, hiding corruption/decrypt reasons behind a fake keychain-unavailable banner.
- **Impact:** Users facing a critical keychain failure are shown the wrong recovery message; read-only lockdown leaks across Settings/Pomodoro/HUD; corruption write-protection misleads the user about its cause.
- **Recommended Fix:** Add `#[serde(rename_all = "camelCase")]` to `EmergencyModeInfo` (and unit test serialization); propagate real `code`/`reason` through `WriteBlockedError` into `enterEmergencyMode`; disable mutating Settings/mode/Pomodoro controls while keeping read-only date navigation functional; make `hud.js` inspect emergency/read-only state and show a clear read-only message.

#### `FUNC-02` — Negative Modulo Crash in Weekly Theme Rotation (`THEMES[-1].id`) & `saveSettings()` Reverts Active Rotated Theme
- **Severity:** High | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L88-L93), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L158-L164), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L278-L300), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L628), [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L33-L38)
- **Evidence:**
  1. Both [app.js](file:///c:/Projects/ChronoWard/src/app.js#L90-L92) and [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L35-L37) compute `THEMES[(baseOffset + W) % THEMES.length].id`. In JavaScript, `%` yields a negative index when `W < 0` (which happens if the system clock moves earlier than `settings.installedAt`), making `THEMES[-1]` `undefined` and throwing a fatal `TypeError` during `init()` that blanks the UI to `"Init Failed"`.
  2. In `saveSettings()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L628)), line 628 calls `applyTheme(settings.theme || currentActiveTheme, false)`. Because `settings.theme` stores only the Week-0/manual base theme, saving *any* setting (such as `hourIncrement` or `warningTime`) while auto-rotation is on a later week snaps the UI back to `settings.theme` and desyncs `hud.html`.
  3. Changing `settingSchemeMode` or `settingCustomSeed*` mutates in-memory `settings` and emits `theme-updated` without calling `save_settings`, whereas theme swatches and Pomodoro config auto-save—causing settings loss if the user switches views without clicking `Save Settings` (and desyncing `hud.html` when reopening via `hud-opened`).
- **Impact:** Clock drift crashes app startup; saving unrelated settings unexpectedly resets the weekly rotated theme; M3 scheme/seed toggles silently discard changes on restart.
- **Recommended Fix:** Extract a pure `computeRotatedThemeId(themes, installedAt, baseOffset, now)` helper in `utils.js` using `(((baseOffset + W) % len) + len) % len` (with `W >= 0` guard) shared by `app.js` and `hud.js`; recompute the active rotated theme in `saveSettings()` when `autoRotateTheme !== false`; decide and consistently apply immediate-save vs. dirty-badge semantics across all Appearance controls.

#### `FUNC-03` — Pomodoro Task Sync Corrupts Non-Prefixed Tasks, Encrypts & Fsyncs Disk on Every Keystroke, and Logs Phantom / Historical-Date / Inflated Hours
- **Severity:** High | **T-Shirt Size:** M | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L237), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1354-L1378), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1448-L1530), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1577-L1618), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L195-L201)
- **Evidence:**
  1. **Unthrottled Disk I/O + Task Mutation:** `cleanSlateCustomInput` triggers `syncCleanSlateTaskEditToRow()` on every `input` event (`app.js#L237`), immediately invoking `saveCurrentSheet()` (AES-256-GCM encryption + `.tmp` fsync + `.json.bak` copy) per keystroke! It also unconditionally rewrites any selected row into `[${proj}] ${taskDesc}`, stripping custom `[Tag]` prefixes not in the 5-item `<select>` and injecting `[General]` onto previously unprefixed tasks, or overwriting an intentionally cleared input with `"[General] Focus Session"`.
  2. **Phantom Time Logging:** In `cleanSlateLogFocus()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L1606-L1617)), if `unloggedSecs === 0` (before pressing Start, while on a Break, or right after auto-log finished), clicking `✓ Log to Sheet` falls into the `else` branch and logs a **full unworked `workMinutes` block** and adds it to `totalFocusSecsToday`.
  3. **Historical-Date Logging:** `ensureActiveFocusTaskRow()` and `logPomodoroSecondsToSheet()` write directly into `#timesheetBody` (`currentDate`), logging live Pomodoro focus time onto a past or future date if the user had navigated away from today.
  4. **Sprint Rounding Inflation:** `logPomodoroSecondsToSheet` applies `calculateRoundedHours` (`Math.ceil`) after every single session; running the built-in **ADHD Sprint (`15m`)** preset 4 times (`1.0h` real work) under the default `0.5h` increment logs **`2.0h`** (a 100% inflation).
- **Impact:** Severe disk wear during typing, silent mangling of user task names, accidental phantom hours logged on break clicks or wrong dates, and systematically inflated ADHD sprint totals.
- **Recommended Fix:**
  1. Debounce Pomodoro task sync (`300ms` + `blur`), add an optional blank `""` project option (preserving existing custom `[Tag]` prefixes or unprefixed task strings), and avoid mutating row tasks when the input is blank until start/log.
  2. Guard `cleanSlateLogFocus()` when `unloggedSecs <= 0` (disable button or require explicit `"Log 25m block anyway?"` confirmation instead of silent phantom logging).
  3. Target `getTodayString()` explicitly for Pomodoro logging (mutating `sheets[today]` if viewing another date, or prompting).
  4. Document/accumulate exact Pomodoro seconds per row or provide an exact-vs-increment rounding setting for short sprints.

#### `FUNC-04` — Pomodoro State Not Persisted, Daily Counters Never Reset at Midnight, Sidebar `🍅 Pomodoro` Doesn't Switch Views & Advertised Shortcuts Missing
- **Severity:** High | **T-Shirt Size:** M | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L150-L176), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1191-L1213), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1380-L1406), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L2012-L2021), [index.html](file:///c:/Projects/ChronoWard/src/index.html#L223-L225)
- **Evidence:**
  1. Clicking `#cleanSlateBtn` (`🍅 Pomodoro`) while viewing **View Timesheets** or **Settings** toggles `#cleanSlateContainer` inside `#view-timesheet` without calling `switchView('timesheet')`, making the button appear dead.
  2. Conversely, clicking `Edit Date ↵` in View Timesheets switches to `'timesheet'` without exiting `isCleanSlateMode`, hiding the timesheet table behind the Pomodoro card.
  3. `pomodoroState` lives solely in JS memory—restarting ChronoWard wipes a running/paused Pomodoro timer, `completedSessions`, and `totalFocusSecsToday`, and midnight rollover ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L150-L176)) never resets `completedSessions`/`totalFocusSecsToday` or refreshes `#cleanSlateTaskSelect`.
  4. Button `title` tooltips on `#pomoResetBtn` and `#pomoSkipBtn` ([index.html](file:///c:/Projects/ChronoWard/src/index.html#L223,L225)) advertise `(R)` and `(S)` keyboard shortcuts, neither of which is handled in `setupKeyboardShortcuts()` (nor documented in `#shortcutsModal`).
- **Impact:** Misleading sidebar navigation, broken `Edit Date ↵` flow, lost focus progress on restart, stale yesterday stats after midnight, and dead advertised shortcuts.
- **Recommended Fix:** Call `switchView('timesheet')` when activating Pomodoro from another view; exit `isCleanSlateMode` on `Edit Date ↵` and nav transitions; persist `pomodoro` state (including `statsDate`) inside `timers.json` and reset daily counters at midnight; implement `R`, `S`, `Space` (outside text inputs), and `Esc` inside Pomodoro mode and document them in `#shortcutsModal`.

#### `FUNC-05` — DST Midnight Regression in `shiftSelectedDate()` and `renderDateRangeTimesheets()`
- **Severity:** High | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1875-L1925), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L2117)
- **Evidence:** Despite v2.0.0 fixing DST midnight drift in [utils.js](file:///c:/Projects/ChronoWard/src/utils.js#L55-L77) (`T12:00:00`), `shiftSelectedDate()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L2117)) parses `new Date(currentDate + 'T00:00:00')` and `renderDateRangeTimesheets()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L1875-L1925)) parses `fromDate` at `T00:00:00` and `toDate` at `T23:59:59`, incrementing `curr` in `setDate(+1)` steps. On a fall-back DST transition day (25 hours), `(toDate - fromDate) / 86400000` is `366.04` for a 366-day range, triggering the `> 366` guard erroneously, while `curr` also drifts off midnight.
- **Impact:** `Alt+Left`/`Alt+Right` can skip or repeat a day on spring-forward DST boundaries in affected timezones, and valid 365/366-day annual range queries fail across DST transitions.
- **Recommended Fix:** Parse dates at fixed noon (`T12:00:00`) using shared `utils.js` helpers and compute day count via integer rounding on noon timestamps.

#### `FUNC-06` — Broken Idle Minimize Loop Spams `minimize_to_tray` Every 60s + Overlay/Warning/Focus Lifecycle Bugs
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L141-L147), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L2056-L2097), [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L138-L144), [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L171-L177), [scheduler.rs](file:///c:/Projects/ChronoWard/src-tauri/src/scheduler.rs#L91-L103), [window.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/window.rs#L60-L107)
- **Evidence:**
  1. `app.js#L143` checks `if (document.hidden && Date.now() - window.lastActivity > 60 * 1000)`—`document.hidden` is only `true` *after* the window is already hidden/minimized, so unfocused idle windows never auto-minimize, while an already-hidden window repeatedly invokes `minimize_to_tray` -> `show_overlay()` every 60 seconds indefinitely, resetting the overlay's 5s compact shrink timer!
  2. `warning-active` ([lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L138-L144)) and `focus-time-trigger` ([scheduler.rs](file:///c:/Projects/ChronoWard/src-tauri/src/scheduler.rs#L91-L103)) show `main` without hiding `overlay`; `scheduler.rs` omits `unminimize()` and unconditionally resets `set_always_on_top(false)` after 5s even if `warning_active` is true.
  3. `checkHoursWarning()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L2057)) exits early and calls `hideBanner()` whenever viewing a past date—suppressing today's end-of-day warning if the user is looking at yesterday's sheet—and `hideBanner()` fires `invoke('set_always_on_top', { value: false })` on every 150ms typing debounce even when no warning was active.
  4. `show_overlay` ([window.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/window.rs#L71)) calls `overlay.current_monitor()` on a hidden `overlay` window instead of falling back to `main`'s current monitor or `primary_monitor()`. `lib.rs#L172` relies solely on Windows' `Resized(0, 0)` hack for minimize-to-tray.
- **Impact:** Overlay widget pops back to full size every 60s while in tray; tray icon + overlay coexist with restored main window; today's hours alert disappears when browsing past dates.
- **Recommended Fix:** Track `window` focus/blur rather than `document.hidden` (only minimizing if currently visible/not hidden); route `warning-active` and `focus-time-trigger` restores through `tray::restore_main_window` (`unminimize` + hide overlay); check `state.warning_active` before clearing `always_on_top`; evaluate `checkHoursWarning()` against today's `sheets[getTodayString()]` (or live DOM when on today); guard `set_always_on_top(false)` inside `if (isWarningBannerActive)`; resolve overlay monitor from `main` -> `primary_monitor()`.

#### `FUNC-07` — Selection Bar Leaks Across Dates/Row Deletes & `0.25h` Quarter-Hour Precision Truncated to `.toFixed(1)`
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L413), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L744-L753), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1085-L1089), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1155-L1162), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1944-L1966), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L2079)
- **Evidence:**
  1. `loadSheetForDate()` clears `#timesheetBody` without resetting `#selectAllCheck.checked`, `#selectAllCheck.indeterminate`, or `#selectionActions`; switching dates with rows checked leaves the selection bar visible with `"Delete"` active. `deleteRow()` also omits `updateSelectionBar()` and leaves an empty 0-row table if the last row is deleted (whereas `loadSheetForDate` auto-inserts a blank row).
  2. Footer totals (`#regularHours`, `#overtimeHours`, `#footerTotal`), weekly chip tooltips, Date Range summary/day badges, and `#hoursWarningBanner` all format numbers with `.toFixed(1)`. When `hourIncrement` is `0.25h` (`15 min`), `0.25h` displays as `0.3h` and `0.75h` as `0.8h`, conflicting with the actual saved value (`0.25` / `0.75`).
- **Impact:** Stale bulk-selection UI across dates and inaccurate displayed totals for 15-minute increment users.
- **Recommended Fix:** Reset selection bar state inside `loadSheetForDate()` and call `updateSelectionBar()` inside `deleteRow()` (inserting a blank row if none remain, or showing an explicit empty-sheet prompt); introduce a `formatHours(val)` helper displaying `0.25` / `0.75` accurately (e.g., 2 decimals when `val * 10 % 1 !== 0`, else 1 decimal).

#### `FUNC-08` — Dual 12/12 Ticket Parser Diverges From Spec & Differs Between Main Sheet and HUD
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [utils.js](file:///c:/Projects/ChronoWard/src/utils.js#L35-L44), [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L78-L84), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L928-L938), [ticket_tracking_spec.md](file:///c:/Projects/ChronoWard/.icm/01_requirements_and_tickets/output/ticket_tracking_spec.md#L5-L10)
- **Evidence:**
  1. `parseTicketNum` uses `/^(.*?)(\d*)$/`, which accepts arbitrary punctuation and whitespace (`"!!! $$$ 123"` -> `isValid: true`) while **rejecting** a valid 12-character prefix with the spec's `-` delimiter (`"ABCDEFGHIJKL-123"` -> `prefix` is `"ABCDEFGHIJKL-"` of length 13 -> `isValid: false`), contradicting [ticket_tracking_spec.md](file:///c:/Projects/ChronoWard/.icm/01_requirements_and_tickets/output/ticket_tracking_spec.md#L6-L9) (`^([A-Za-z0-9_-]{1,12})-(\d{1,12})$`).
  2. `hud.js` duplicates `isValidTicket()` locally instead of importing `parseTicketNum()` from `utils.js`, and blocks submission on invalid tickets while the main table permits saving invalid tickets with only a red outline.
- **Impact:** Valid 12-character enterprise prefixes followed by a hyphen fail validation, invalid characters pass unchecked, and HUD vs. Main Sheet behave inconsistently.
- **Recommended Fix:** Import `parseTicketNum` and `generateId` from `utils.js` into `hud.js`; align `parseTicketNum` to enforce `[A-Za-z0-9_-]` characters and exclude a single separating `-` from the 12-char prefix count while preserving existing valid `tests/utils.test.js` cases (`INC0012345`, `DEV-12345`, numeric-only, alpha-only).

#### `FUNC-09` — Premature HUD Success Toast, Unhandled `exportCSV` / Clipboard Errors & Missing Save Before `Edit Date ↵`
- **Severity:** Medium | **T-Shirt Size:** S | **Phase:** 3
- **Files:** [api.js](file:///c:/Projects/ChronoWard/src/api.js#L56-L59), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L327-L361), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L734-L741), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1770-L1807), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L2012-L2045), [hud.js](file:///c:/Projects/ChronoWard/src/hud.js#L154-L159)
- **Evidence:**
  1. [api.js](file:///c:/Projects/ChronoWard/src/api.js#L58) displays `'⚡ Quick log entry added'` immediately on `hud-entry-added` arrival—even when `store.isEmergencyMode`, validation fails, or `save_sheets` fails.
  2. `hud.js#L155` matches `hud-entry-saved` solely on `evt.payload.date === todayStr` rather than `row.timerId`, and `app.js` does not call `refreshCleanSlateTaskOptions()` when a HUD row is added while Pomodoro mode is open.
  3. `exportCSV()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L1770-L1807)) calls `saveCurrentSheet()` without `await`, wraps `invoke('export_csv')` in no `try/catch` (`if (result.success)` throws on `undefined` or backend write error), and exports header-only CSVs on empty days without warning.
  4. `copyDescription()` and `.range-copy-task-btn` call `navigator.clipboard.writeText(...).then(...)` with no `.catch()`, silently dropping clipboard failures.
  5. `.jump-to-date-btn` (`Edit Date ↵`) switches `currentDate` without calling `saveCurrentSheet()` first, risking loss of unsaved edits.
- **Impact:** False success notifications, silent export/clipboard failures, stale Pomodoro dropdowns, and lost edits on `Edit Date ↵`.
- **Recommended Fix:** Emit the HUD confirmation toast from `app.js` only after `saveCurrentSheet()`/`flushSheetsToDisk()` returns `true`; include `timerId` in `hud-entry-saved`/`hud-entry-failed`; refresh Pomodoro task dropdown on HUD entry; `await saveCurrentSheet()` and add `try/catch` + empty-sheet handling in `exportCSV()`; add `.catch()` error toasts to clipboard handlers; call `saveCurrentSheet()` in `jump-to-date-btn`.

---

### 2.4 Feature Parity ("What It Says vs. What It Does") & Documentation (`DOC`)

#### `DOC-01` — Desktop Overlay Widget Does Not Display Active Timer or Hours (As Promised in `README.md`)
- **Severity:** Medium | **T-Shirt Size:** L *(or **XS** if aligned via docs)* | **Phase:** 5
- **Files:** [README.md](file:///c:/Projects/ChronoWard/README.md#L38-L39), [overlay.html](file:///c:/Projects/ChronoWard/src/overlay.html), [overlay.js](file:///c:/Projects/ChronoWard/src/overlay.js), [tauri.conf.json](file:///c:/Projects/ChronoWard/src-tauri/tauri.conf.json#L33-L47)
- **Evidence:** [README.md](file:///c:/Projects/ChronoWard/README.md#L38-L39) promises: *"Keep your active timer visible while working in other apps! ChronoWard includes a freestanding desktop overlay widget that stays on screen, supports customizable positions (Top Right, Bottom Left, etc.), and automatically shrinks after 5 seconds of inactivity..."*. In reality, `overlay.html` is a fixed `64×64` window displaying only `icon.png`—no timer, phase, task, or logged hours are ever sent to or rendered in the overlay.
- **Impact:** Significant expectation gap between product documentation and live desktop behavior.
- **Recommended Fix:** **Option A (Build Feature — Size L):** Broadcast active Pomodoro / row timer state over IPC and dynamically resize/expand the overlay into a compact glassmorphic pill showing the countdown when active, collapsing to the 36×36 dock icon when idle. **Option B (Align Docs — Size XS):** Rewrite `README.md` Section 5 to accurately describe the overlay as a quick-restore desktop dock icon with auto-shrink and warning glow.

#### `DOC-02` — "Visual Time Ring" Direction/Scope & Missing "Rest & Recharge" Framing vs. `README.md`
- **Severity:** Medium | **T-Shirt Size:** M *(or **XS** if aligned via docs)* | **Phase:** 5
- **Files:** [README.md](file:///c:/Projects/ChronoWard/README.md#L32-L33), [README.md](file:///c:/Projects/ChronoWard/README.md#L44-L45), [timers.js](file:///c:/Projects/ChronoWard/src/timers.js#L246-L252), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1927-L1934)
- **Evidence:**
  1. [README.md](file:///c:/Projects/ChronoWard/README.md#L32-L33) claims the Visual Time Ring operates *"around active timers"* and *"gently shrinks so you can visually sense time passing"*. In the codebase, row timers in Project Mode have no visual ring (only a pulsing dot + `HH:MM:SS`), and the Pomodoro SVG ring *fills up* from empty to full (`strokeDashoffset` `326.72 -> 0`, [timers.js](file:///c:/Projects/ChronoWard/src/timers.js#L250-L251)) rather than shrinking down.
  2. [README.md](file:///c:/Projects/ChronoWard/README.md#L44-L45) states *"Missing days are simply framed as **Rest & Recharge** periods"*, yet zero occurrences of `"Rest"` or `"Recharge"` exist anywhere in `src/` or `src-tauri/`. View Timesheets simply omits empty days or displays `"No timesheets logged between..."`.
- **Impact:** Two signature neurodivergent UX promises in `README.md` do not match actual app behavior.
- **Recommended Fix:** Either invert `calculatePomodoroRingOffset` so the ring shrinks/drains as time passes (and surface positive `"Rest & Recharge"` day badges/empty states in View Timesheets / weekly summary), or update `README.md` to match the implemented UX.

#### `DOC-03` — Widespread User Docs & ICM Metadata Drift Across `README.md`, `SECURITY.md`, `CHANGELOG.md`, and `.icm/`
- **Severity:** Low | **T-Shirt Size:** S | **Phase:** 5
- **Files:** [README.md](file:///c:/Projects/ChronoWard/README.md#L64-L92), [SECURITY.md](file:///c:/Projects/ChronoWard/SECURITY.md#L15-L49), [CHANGELOG.md](file:///c:/Projects/ChronoWard/CHANGELOG.md), [ROUTING.md](file:///c:/Projects/ChronoWard/.icm/ROUTING.md#L10), [06_code_review/CONTEXT.md](file:///c:/Projects/ChronoWard/.icm/06_code_review/CONTEXT.md#L21), [06_code_review/code_review_report.md](file:///c:/Projects/ChronoWard/.icm/06_code_review/output/code_review_report.md#L5-L13), [07_ui_m3_redesign/CONTEXT.md](file:///c:/Projects/ChronoWard/.icm/07_ui_m3_redesign/CONTEXT.md#L23), [m3_design_system_spec.md](file:///c:/Projects/ChronoWard/.icm/07_ui_m3_redesign/output/m3_design_system_spec.md#L17), [architecture_spec.md](file:///c:/Projects/ChronoWard/.icm/_config/architecture_spec.md#L49)
- **Evidence:**
  - `README.md`: Still calls `Ctrl+2` `"Import View"` (replaced in v2.0.0 by View Timesheets); omits M3 Dynamic Seed, Light/Dark Scheme Mode, and Pomodoro Focus Mode presets/controls; advertises Linux `.AppImage` / `.deb` builds despite the `RUSTSEC-2024-0429` Linux distribution hold in `SECURITY.md`.
  - `SECURITY.md`: Still lists `settings.json` as `"Plaintext / Encrypted"` (it is now encrypted at rest) and documents `script-src 'self' 'unsafe-inline'` (already tightened to `'self'`).
  - `CHANGELOG.md`: Stops at `2026-08-24` (`[2.0.5]`), omitting Pass 1/Pass 2 security remediations, `.json.bak` recovery, and the entire Material Design 3 + Pomodoro Focus redesign (`UI/Dev`).
  - `.icm/` artifacts: Claim `27/27` Rust tests (actual: **28/28**), `21` frontend tests in Stage 07 CONTEXT (actual: **27**), `24` tone steps in `m3_design_system_spec.md` (actual `TONE_STEPS`: **29**), `60s` scheduler loop in `architecture_spec.md` (actual `TICK_INTERVAL_SECS`: **5s**), `0 open issues` on `UI/Dev` in Stage 06 Pass 3, and Stage 06 `CONTEXT.md` still forbids running `cargo test` (`M1` already fixed); `m3-color.js` implements CIE $L^*C^*h^\circ$ rather than Google's CAM16-UCS HCT (worth noting accurately in technical specs).
- **Impact:** Misleads maintainers, reviewers, and users regarding shortcuts, platform support, security guarantees, and test status.
- **Recommended Fix:** Update `README.md`, `SECURITY.md`, `CHANGELOG.md`, and `.icm/` Layer 0–4 docs together at the end of remediation (Phase 5).

---

### 2.5 Code Hygiene, Dead Code & Test Architecture (`MAINT`)

#### `MAINT-01` — Dead Code, Bypassed `api.js` Layer, Redundant DOM Thrashing & `cargo clippy` Warnings
- **Severity:** Low | **T-Shirt Size:** S | **Phase:** 5
- **Files:** [app.js](file:///c:/Projects/ChronoWard/src/app.js#L21-L36), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1748-L1752), [app.js](file:///c:/Projects/ChronoWard/src/app.js#L1825-L1841), [api.js](file:///c:/Projects/ChronoWard/src/api.js#L8-L36), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L930-L940), [styles.css](file:///c:/Projects/ChronoWard/src/styles.css#L2240-L2303), [webview2-check.nsh](file:///c:/Projects/ChronoWard/src-tauri/nsis/webview2-check.nsh), [lib.rs](file:///c:/Projects/ChronoWard/src-tauri/src/lib.rs#L64), [scheduler.rs](file:///c:/Projects/ChronoWard/src-tauri/src/scheduler.rs#L115)
- **Evidence:**
  1. `app.js` defines its own `invoke`/`listen`/`emit` and ignores the `api.js` command wrappers (`loadSettings`, `saveSettings`, `loadSheets`, `saveSheets`, `loadTimers`, `saveTimers`).
  2. Unused/dead symbols and CSS: `FALLBACK_THEMES`, `rowCounter`, `#totalHoursDisplay` lookup, `#detailedModeHeaderToggle` fallback, empty `setupHoursWarning()`, duplicate `getMondayDate`/`formatDateForInput` (already in `utils.js`), unused `.project-mode-toggle`, `.weekly-day-chip.incomplete`, `.imported-file-card`/`.imported-table`/`.copy-task-btn` CSS rules, and unreferenced [webview2-check.nsh](file:///c:/Projects/ChronoWard/src-tauri/nsis/webview2-check.nsh).
  3. `updateCleanSlateView()` ([app.js](file:///c:/Projects/ChronoWard/src/app.js#L1748-L1752)) runs `renderPomodoroUI()` every 1s whenever any *row timer* ticks while Clean Slate is open, unnecessarily rebuilding Pomodoro cycle dots (`innerHTML = ''`).
  4. `cargo clippy --all-targets` emits 2 `clippy::collapsible_if` warnings (`lib.rs:64`, `scheduler.rs:115`).
- **Impact:** Unnecessary maintenance drift, dead code confusion, and wasted DOM churn.
- **Recommended Fix:** Route `app.js` IPC calls through `api.js`; remove dead JS/CSS/NSIS files (or wire `webview2-check.nsh` into `tauri.conf.json` if needed); decouple row timer updates from `renderPomodoroUI()`; collapse the two `if` blocks flagged by Clippy.

#### `MAINT-02` — Test Coverage Gaps That Allowed Critical CSS & Emergency-Mode Regressions Through Green Suites
- **Severity:** Low | **T-Shirt Size:** M | **Phase:** 5
- **Files:** [m3-color.test.js](file:///c:/Projects/ChronoWard/tests/m3-color.test.js), [timers.test.js](file:///c:/Projects/ChronoWard/tests/timers.test.js), [utils.test.js](file:///c:/Projects/ChronoWard/tests/utils.test.js), [settings.rs](file:///c:/Projects/ChronoWard/src-tauri/src/commands/settings.rs), [run_tests.ps1](file:///c:/Projects/ChronoWard/.icm/scripts/run_tests.ps1)
- **Evidence:** All 55 existing automated tests (`27` JS + `28` Rust) passed while `UI-01`, `UI-02`, `SEC-01`, `FUNC-01`, and `FUNC-02` were broken because: `m3-color.test.js` used a mock `doc` without checking `styles.css` variable shadowing or selector scopes; contrast tests checked only 2 of 18 CSS pairs (`primary/on-primary`, `surface/on-surface`) and didn't test Light mode across all themes; Rust tests covered `sheets.rs` emergency mode but not `load_settings_impl` or `EmergencyModeInfo` camelCase JSON keys; `.icm/scripts/run_tests.ps1` didn't invoke `cargo clippy` or `cargo audit`.
- **Impact:** Regressions in M3 CSS integration and backend read-only settings handling slip cleanly past CI/local test scripts.
- **Recommended Fix:** Add targeted regression tests for each Phase 1–3 fix and add `cargo clippy -- -D warnings` + `cargo audit --deny unsound` gates to `run_tests.ps1`.

---

## 3. Claims vs. Reality Matrix ("What It Says vs. What It Does")

| # | Claimed Behavior & Source | Actual Verified Behavior in `UI/Dev` | Status | Ref |
| :---: | :--- | :--- | :---: | :---: |
| 1 | **Custom M3 Seed Color & Dark/Light Scheme Mode** apply dynamic perceptual palettes across UI (Stage 07 spec, `index.html`) | Tokens written to `<html>.style` are **shadowed** by static `.theme-*` blocks on `<body>`; Scheme Mode and Custom Seed change **zero** colors; Light/Dark overrides break on `Midnight`/`Obsidian`/`Light`. | **Broken** | `UI-01`, `UI-02` |
| 2 | **Desktop Overlay Widget** keeps *"your active timer visible while working in other apps"* (`README.md`) | Renders only a static `64×64` `icon.png` launcher button; zero timer, task, or hours data is sent or displayed. | **Missing** | `DOC-01` |
| 3 | **Visual Time Ring** appears *"around active timers"* and *"gently shrinks"* (`README.md`) | Row timers in Project Mode have no ring (pulsing dot only); Pomodoro's ring *fills up* (`326.72 -> 0`) rather than shrinking. | **Partial / Divergent** | `DOC-02` |
| 4 | **Missing Days Framed as "Rest & Recharge"** (`README.md`) | Phrase does not exist anywhere in `src/` or `src-tauri/`; empty days are omitted or say *"No timesheets logged..."*. | **Missing** | `DOC-02` |
| 5 | **Pomodoro Focus Mode** provides zero-distraction single-card focus (`README.md`, Stage 07) | Switching views/dates or clicking `(R)`/`(S)` tooltips fails; task typing triggers per-keystroke disk encrypt+fsync & corrupts tags; manual log logs phantom blocks when `unloggedSecs == 0`; state lost on restart. | **Partial / Buggy** | `FUNC-03`, `FUNC-04` |
| 6 | **Emergency Read-Only Mode** prevents any data loss or disk mutation when keychain is unavailable (`SECURITY.md`, Stage 02) | `load_settings_impl` ignores `is_read_only()` and quarantines valid encrypted `settings.json`, then `lib.rs` re-enables OS autostart; `EmergencyModeInfo` field mismatch overwrites banner. | **Violated** | `SEC-01`, `FUNC-01` |
| 7 | **Multi-Window Capability Isolation** restricts each window to minimal IPC (`README.md`, `CHANGELOG.md`, `architecture_spec.md`) | `hud.json` & `overlay.json` inherit full `core:default` + `core:event:default` (`emit` + `listen` + window/tray defaults); 7 `window.rs` commands + `load_settings` omit `window.label()` ACLs. | **Over-Privileged** | `SEC-03` |
| 8 | **`cargo audit --deny unsound` Enforced** with only `RUSTSEC-2024-0429` accepted (`.icm/_config/security_policy.md`) | Fails with exit code `1`: 2 denied `unsound` advisories (`tokio 1.53.0`, `rustix 1.1.4`), 1 yanked (`async-executor`), 10 unmaintained (`chrono`, etc.). | **Failing** | `SEC-02` |
| 9 | **Dual 12/12 Ticket Validation** enforces `^([A-Za-z0-9_-]{1,12})-(\d{1,12})$` (Stage 01 spec) | Regex `/^(.*?)(\d*)$/` accepts punctuation/spaces and rejects 12-char prefix + `-`; duplicated with different save behavior in `hud.js` vs. `app.js`. | **Divergent** | `FUNC-08` |
| 10 | **Weekly Theme Auto-Rotation** seamlessly rotates 10 palettes every 7 days (`README.md`, `app.js`) | Works forward in time, but negative clock skew crashes `init()` (`THEMES[-1]`); clicking `Save Settings` reverts rotated theme to `settings.theme`. | **Buggy** | `FUNC-02` |
| 11 | **Keyboard Shortcuts & Tooltips** (`Ctrl+2` Import View in `README.md`; `R`/`S` in `index.html`) | `Ctrl+2` opens View Timesheets (Import View removed in v2.0.0); Pomodoro `(R)` Reset and `(S)` Skip shortcuts are not implemented. | **Stale / Missing** | `FUNC-04`, `DOC-03` |
| 12 | **Auto-Minimize on 1-Min Idle Unfocused** (`app.js#L141-L147`) | Checks `document.hidden` (already hidden), so unfocused windows never minimize while hidden windows spam `minimize_to_tray` + `show_overlay()` every 60s. | **Inverted Logic** | `FUNC-06` |
| 13 | **WCAG AA Contrast (>= 4.5:1) Guaranteed** Across All 10 M3 Themes (Stage 07 spec, `WORKSPACE.md`) | Core `X / on-X` pairs pass, but Light-mode placeholder text (`--md-sys-color-outline` on containers) drops to `3.45:1`–`3.89:1`, and 7 toggles + focus rings fail basic keyboard/ARIA accessibility. | **Partial** | `UI-03`, `UI-06` |
| 14 | **Perceptual HCT & 24 Tone Steps** (`m3_design_system_spec.md`) | Engine uses CIE $L^*C^*h^\circ$ (CIELAB) rather than CAM16-UCS HCT, and defines **29** `TONE_STEPS` rather than 24. | **Minor Drift** | `DOC-03` |
| 15 | **Scheduler 60-Second Loop** (`architecture_spec.md#L49`) | Actually runs every **5 seconds** (`TICK_INTERVAL_SECS = 5` in `scheduler.rs`), reading cached settings. | **Doc Drift** | `DOC-03` |
| 16 | **`SECURITY.md` Storage & CSP Specs** (`settings.json` "Plaintext / Encrypted"; `script-src 'self' 'unsafe-inline'`) | Code encrypts `settings.json` at rest (`enc1:`) and blocks `'unsafe-inline'` in `script-src` (`tauri.conf.json#L13`). Code is *more* secure than docs! | **Stale Doc** | `DOC-03` |
| 17 | **0.25h (15-min) Hour Increment Display Precision** (`index.html`, `timers.js`) | Underlying state stores `0.25`/`0.75`, but UI badges/totals format with `.toFixed(1)`, rounding `0.25h` to `0.3h` visually. | **Inaccurate UI** | `FUNC-07` |
| 18 | **Cross-Platform Linux Support & NSIS WebView2 Precheck** (`README.md`, `webview2-check.nsh`) | Linux builds are blocked by `RUSTSEC-2024-0429` (`SECURITY.md`); minimize-to-tray `Resized(0,0)` is Windows-specific; `webview2-check.nsh` is unused in `tauri.conf.json`. | **Stale / Dead** | `DOC-03`, `MAINT-01` |
| 19 | **Encrypted Backup Recovery & Legacy Plaintext Upgrade** (Stage 02, `sheets.rs`, `settings.rs`) | Works for primary files, but raw `fs::copy` from plaintext `.bak` skips re-encryption and triggers `CORRUPT_DATA_QUARANTINED` false warnings. | **Edge Bug** | `SEC-05` |
| 20 | **ICM Test & Review Counts (`27/27` Rust, `21` JS, `0 open issues` on `UI/Dev`)** (`.icm/`) | Actual counts: **28** Rust tests, **27** JS tests, and **29 open findings** identified in this Pass 4 audit. | **Stale ICM** | `DOC-03` |

---

## 4. Phased Remediation Roadmap & Dependency Graph

```mermaid
flowchart TD
    P1["Phase 1: P0 Blockers - Data Safety, Audit & Broken M3 UI (5 items: 2C, 3H | 4S, 1M)"]
    P2["Phase 2: Security Hardening & Persistence Atomicity (5 items: 1H, 3M, 1L | 1XS, 3S, 1M)"]
    P3["Phase 3: Core Functional, Pomodoro & State Correctness (8 items: 4H, 4M | 6S, 2M)"]
    P4["Phase 4: UI/UX Polish, WCAG AA Accessibility & Strict CSP (6 items: 2H, 4M | 1XS, 3S, 2M)"]
    P5["Phase 5: Feature Parity Decisions, Hygiene, Tests & Docs (5 items: 2M, 3L | 2S, 2M, 1L)"]

    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
```

### Phase 1 — P0 Blockers: Data Safety, Security Audit & Broken Flagship M3 Features
*Estimated Effort: ~1 day (5 items: 2 Critical, 3 High | 4 S, 1 M)*
*Why First:* Eliminates destructive data-quarantine risk, restores the `cargo audit` security gate, fixes IPC emergency-mode misrepresentation, and unblocks the broken Stage 07 M3 runtime color system.

| ID | Cat | Sev | Size | Target Files | Concrete Action & Exit Verification |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`SEC-01`** | `SEC` | Crit | **S** | `settings.rs`, `lib.rs` | Guard `load_settings_impl` against disk mutations when `state.is_read_only()`; skip OS autostart sync in read-only mode; add Rust regression test. |
| **`UI-01`** | `UI` | Crit | **S** | `styles.css`, `m3-color.js`, `hud.html` | Move Midnight defaults to `:root` and remove `.theme-*` static CSS variable blocks so `<html>.style` M3 tokens work in `index.html` and `hud.html`. |
| **`UI-02`** | `UI` | High | **S** | `styles.css` | Scope `midnight-velvet`/`volcanic-glass` rules to `[data-theme-mode="dark"][data-theme-material="..."]` and `.theme-light` overrides to `[data-theme-mode="light"]`. |
| **`FUNC-01`** | `FUNC` | High | **S** | `state.rs`, `app.js`, `hud.js` | Add `#[serde(rename_all = "camelCase")]` to `EmergencyModeInfo`; propagate true error reason on `WriteBlockedError`; disable Settings/Pomodoro/HUD mutations in read-only mode. |
| **`SEC-02`** | `SEC` | High | **M** | `Cargo.toml`, `Cargo.lock` | Upgrade `tokio` (`RUSTSEC-2026-0386`), trim `tokio` features from `"full"`, update `rustix` (`RUSTSEC-2026-0486`) & `async-executor`, verify `cargo audit --deny unsound` exits `0`. |

**Phase 1 Exit Gate:** `cargo audit --deny unsound` exits `0`; `cargo test` passes with new `SEC-01` + `FUNC-01` tests; live manual verification confirms Scheme Mode (`dark`/`light`/`auto`) and Custom Seed Color dynamically re-theme both `index.html` and `hud.html`.

---

### Phase 2 — Security Hardening & Persistence Atomicity
*Estimated Effort: ~1 day (5 items: 1 High, 3 Medium, 1 Low | 1 XS, 3 S, 1 M)*
*Why Second:* Hardens multi-window IPC boundaries and closes startup/recovery concurrency edge cases before feature edits.

| ID | Cat | Sev | Size | Target Files | Concrete Action & Exit Verification |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`SEC-03`** | `SEC` | High | **M** | `capabilities/*.json`, `window.rs`, `settings.rs` | Remove `core:default`/`core:event:default` from `hud.json` & `overlay.json`; enforce `window.label()` ACLs on all `window.rs` commands + scope `settings` exposure for `hud`. |
| **`SEC-04`** | `SEC` | Med | **S** | `settings.rs`, `sheets.rs` | Serialize cold `load_settings_impl` and `.bak` recovery writes under `state.write_lock`; re-check settings cache under lock. |
| **`SEC-05`** | `SEC` | Med | **S** | `sheets.rs`, `settings.rs`, `app.js` | Re-encrypt legacy plaintext recovered from `.json.bak` during load; emit `RECOVERED_FROM_BACKUP` warning when primary file was missing. |
| **`SEC-06`** | `SEC` | Med | **S** | `state.rs`, `settings.rs`, `csv.rs` | Add `Settings::sanitize()` clamping bounds & validating enums/hex; validate `YYYY-MM-DD` date strings in `export_csv`. |
| **`SEC-08`** | `SEC` | Low | **XS** | `crypto.rs` | Switch key & GCM nonce generation from `thread_rng()` to `OsRng`; return `SecretVec<u8>` directly from key helpers. |

**Phase 2 Exit Gate:** Unauthorized IPC calls from `hud`/`overlay` fail ACL checks; `cargo test` passes with startup-race, plaintext `.bak` re-encryption, and `Settings::sanitize()` tests.

---

### Phase 3 — Core Functional, Pomodoro & State Correctness
*Estimated Effort: ~2–2.5 days (8 items: 4 High, 4 Medium | 6 S, 2 M)*
*Why Third:* Fixes user-facing logic bugs across Pomodoro, weekly rotation, DST dates, idle/overlay lifecycle, ticket validation, and IPC error handling.

| ID | Cat | Sev | Size | Target Files | Concrete Action & Exit Verification |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`FUNC-02`** | `FUNC` | High | **S** | `utils.js`, `app.js`, `hud.js` | Add safe non-negative modulo `computeRotatedThemeId()`; stop `saveSettings()` from reverting rotated theme; unify Scheme/Seed persistence. |
| **`FUNC-03`** | `FUNC` | High | **M** | `app.js`, `index.html`, `timers.js` | Debounce Pomodoro task sync (300ms + blur), make project tag optional (preserve custom tags), guard phantom `unloggedSecs == 0` logging, target `getTodayString()`, refine sprint rounding. |
| **`FUNC-04`** | `FUNC` | High | **M** | `app.js`, `timers.js`, `index.html` | Switch to `'timesheet'` when opening Pomodoro; exit Clean Slate on `Edit Date ↵`; persist Pomodoro state/stats in `timers.json` with midnight reset; wire `R`/`S`/`Space`/`Esc` shortcuts. |
| **`FUNC-05`** | `FUNC` | High | **S** | `app.js`, `utils.js` | Replace `T00:00:00`/`T23:59:59` with fixed noon `T12:00:00` in `shiftSelectedDate()` and `renderDateRangeTimesheets()`. |
| **`FUNC-06`** | `FUNC` | Med | **S** | `app.js`, `lib.rs`, `scheduler.rs`, `window.rs` | Fix inverted `document.hidden` idle check; unify window restore via `tray::restore_main_window`; respect `warning_active` in `scheduler.rs`; evaluate today's warning on off-today views; fix monitor fallback. |
| **`FUNC-07`** | `FUNC` | Med | **S** | `app.js`, `utils.js` | Reset selection bar on date change & single-row delete; prevent 0-row empty table; add `formatHours()` preserving `0.25h` / `0.75h` precision. |
| **`FUNC-08`** | `FUNC` | Med | **S** | `utils.js`, `hud.js`, `app.js` | Share `parseTicketNum()`/`generateId()` with `hud.js`; align character class and separator `-` length rule to Dual 12/12 spec; unify validation behavior. |
| **`FUNC-09`** | `FUNC` | Med | **S** | `api.js`, `app.js`, `hud.js` | Show HUD toast only on confirmed save (match `timerId` ack); refresh Pomodoro task dropdown; `await` + `try/catch` in `exportCSV()`; add clipboard `.catch()`; save before `Edit Date ↵`. |

**Phase 3 Exit Gate:** `npm test` covers `computeRotatedThemeId`, `parseTicketNum` Dual 12/12 spec, DST noon date spans, and Pomodoro persistence/midnight reset; manual run verifies Pomodoro, HUD, and idle/overlay flows cleanly.

---

### Phase 4 — UI/UX Polish, WCAG AA Accessibility & Strict CSP
*Estimated Effort: ~1.5–2 days (6 items: 2 High, 4 Medium | 1 XS, 3 S, 2 M)*
*Why Fourth:* Builds accessible, responsive M3 UI components and locks down inline CSS once functional flows and markup are stable.

| ID | Cat | Sev | Size | Target Files | Concrete Action & Exit Verification |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`UI-04`** | `UI` | High | **XS** | `styles.css`, `hud.html` | Add `:root[data-theme-mode="dark"\|"light"]` `color-scheme` and themed `select option` styling for Windows WebView2. |
| **`UI-03`** | `UI` | High | **S** | `styles.css`, `index.html` | Make all 7 toggles visually-hidden + `:focus-visible`; add universal `:focus-visible` outlines; make `#cleanSlateRingWrap` keyboard-operable; bind `for`/`aria-label`. |
| **`UI-05`** | `UI` | Med | **M** | `styles.css`, `index.html` | Add responsive `@media (max-width: 960px)` layout, wrapping header/footer, upward-flipping bottom-row dropdowns, and remove startup `display:none` jump. |
| **`UI-06`** | `UI` | Med | **S** | `styles.css`, `index.html` | Add `prefers-reduced-motion: reduce`; raise Light-mode placeholder contrast to `>= 4.5:1`; add modal `role="dialog"` + focus traps; align container `on-*` colors. |
| **`UI-07`** | `UI` | Med | **S** | `index.html`, `app.js`, `hud.html`, `hud.js`, `tauri.conf.json` | Show dynamic date heading + `"Today"` chip; add Snackbar Undo on delete; compact HUD layout, label empty option, add `✕` close & guard `<select>` `Enter`; uncheck swatches on custom seed; clickable weekly chips. |
| **`SEC-07`** | `SEC` | Med | **M** | `tauri.conf.json`, `hud.html`, `overlay.html`, `index.html`, `app.js` | Externalize `hud.css`/`overlay.css`, replace inline `style="..."` with CSS classes, tighten CSP to `style-src 'self'`. |

**Phase 4 Exit Gate:** App passes keyboard-only navigation across every screen/modal, renders cleanly at `800×500`, maintains `>= 4.5:1` contrast across all themes & modes, and runs with zero CSP violations under `style-src 'self'`.

---

### Phase 5 — Feature Parity Decisions, Code Hygiene, Regression Gates & Docs Sync
*Estimated Effort: ~1–3 days depending on `DOC-01`/`DOC-02` decision (5 items: 2 Medium, 3 Low | 2 S, 2 M, 1 L)*
*Why Last:* Resolves product parity choices cleanly after core features stabilize, deletes dead code, locks in automated audit gates, and brings all docs & ICM layers up to exact truth before release tagging.

| ID | Cat | Sev | Size | Target Files | Concrete Action & Exit Verification |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`MAINT-01`** | `MAINT` | Low | **S** | `app.js`, `api.js`, `styles.css`, `lib.rs`, `scheduler.rs`, `nsis/` | Route `app.js` through `api.js`; decouple row timers from `renderPomodoroUI()`; remove dead JS/CSS/NSIS leftovers; fix 2 `clippy::collapsible_if` warnings. |
| **`MAINT-02`** | `MAINT` | Low | **M** | `tests/*.js`, `settings.rs`, `run_tests.ps1` | Add CSS-cascade/WCAG/emergency-settings regression tests; enforce `cargo clippy -- -D warnings` & `cargo audit --deny unsound` in `run_tests.ps1`. |
| **`DOC-01`** | `DOC` | Med | **L** *(or **XS**)* | `overlay.html`, `overlay.js`, `window.rs` *or* `README.md` | **Decision Gate:** Implement live active-timer overlay pill (`L`) **or** update `README.md` to describe the quick-restore dock icon (`XS`). |
| **`DOC-02`** | `DOC` | Med | **M** *(or **XS**)* | `timers.js`, `app.js` *or* `README.md` | **Decision Gate:** Invert ring to drain down + add `"Rest & Recharge"` empty-day framing (`M`) **or** update `README.md` (`XS`). |
| **`DOC-03`** | `DOC` | Low | **S** | `README.md`, `SECURITY.md`, `CHANGELOG.md`, `.icm/**` | Synchronize shortcuts, encryption/CSP docs, Linux advisory status, `CHANGELOG.md`, and `.icm/` test counts, tone counts, and Stage 05/06/07 records. |

**Phase 5 Exit Gate:** `.icm/scripts/run_tests.ps1` (including Clippy `-D warnings` and `cargo audit --deny unsound`) passes 100%, zero dead files remain, and `UI/Dev` is ready for Stage 05 merge & release tagging.

---

## 5. ICM Stage 06 Human Review Gate Checklist

Before executing Phase 1–5 remediations, triage the following product & release decisions:

- [ ] **Triage `DOC-01` (Desktop Overlay Widget):** Build the live active-timer overlay pill (`L`, Phase 5) or align `README.md` to match the existing icon-only dock (`XS`)?
- [ ] **Triage `DOC-02` (Visual Time Ring & Rest/Recharge Framing):** Invert the Pomodoro ring to drain down + add `"Rest & Recharge"` copy (`M`, Phase 5) or align `README.md` (`XS`)?
- [ ] **Triage `FUNC-03` (Pomodoro ADHD Sprint Rounding):** Should 15-minute sprints log exact fractional hours (e.g., `0.25h`) independently of `hourIncrement`, or follow `settings.hourIncrement` with a single cumulative round per task?
- [ ] **Triage Stage 05 Release Tag:** Given the scope of Material Design 3 + Pomodoro Focus Mode on `UI/Dev`, should the post-remediation release bump from `2.0.5` to `2.1.0` (Minor feature release) or ship as `2.0.5`?
- [ ] **Approve Phase 1–4 Findings:** Accept/defer/reject the 29 findings above to trigger Stage 03 rework & Stage 04 test expansion.
