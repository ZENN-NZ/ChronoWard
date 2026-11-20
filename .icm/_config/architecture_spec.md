# Technical Architecture Specification — ChronoWard (Layer 3)

## 1. System Topology
ChronoWard uses a multi-window Tauri v2 architecture combining a privileged Rust core with three specialized WebView windows:

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         TAURI v2 RUST CORE                           │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────┐  │
│  │  crypto.rs   │  │   state.rs   │  │ scheduler.rs │  │ tray.rs  │  │
│  │ (AES-256-GCM │  │ (AppState +  │  │ (5s Ticker   │  │ (System  │  │
│  │  + Keychain) │  │  WriteLock)  │  │  & Focus)    │  │  Tray)   │  │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  └────┬─────┘  │
│         └─────────────────┴────────┬────────┴───────────────┘        │
│                                    │ IPC Commands & Events           │
└────────────────────────────────────┼─────────────────────────────────┘
                                     │
       ┌─────────────────────────────┼─────────────────────────────┐
       ▼                             ▼                             ▼
┌──────────────────────┐  ┌──────────────────────┐  ┌──────────────────────┐
│   Main Window        │  │   Quick Log HUD      │  │   Overlay Widget     │
│   (src/index.html)   │  │   (src/hud.html)     │  │   (src/overlay.html) │
│                      │  │   + src/hud.js/css   │  │   + overlay.js/css   │
│  ES6 Modular Core:   │  │  Zero-I/O Emitter:   │  │  Live Timer Pill &   │
│  - app.js            │  │  Emits               │  │  Auto-Shrinking Dock │
│  - state.js          │  │  'hud-entry-added'   │  │  (196x56 pill when   │
│  - api.js            │  │  Awaits timerId ack: │  │   active, 64x64->36  │
│  - timers.js         │  │  'hud-entry-saved' / │  │   when idle) on      │
│  - utils.js          │  │  'hud-entry-failed'  │  │  monitor work_area() │
│  - m3-color.js       │  │  Syncs M3 theme via  │  │  Syncs M3 theme via  │
│                      │  │  'theme-updated'     │  │  'theme-updated'     │
└──────────────────────┘  └──────────────────────┘  └──────────────────────┘
```

---

## 2. Rust Backend Modules (`src-tauri/src/`)
- **`main.rs` / `lib.rs`**: Application bootstrap, single-instance lock (`tauri-plugin-single-instance`), global shortcut registration (`Ctrl+Shift+Space`), orphaned `.tmp.*` file janitor (purges files > 1 hour old), and startup autostart sync via `load_settings_impl` (skipped in read-only emergency mode).
- **`crypto.rs`**:
  - Hardware keychain integration (`keyring` crate) with pre-probe `check_encrypted_data_exists()` guard so keychain loss never generates a new key over existing `enc1:` files.
  - Format: `enc1:<hex(12-byte OsRng nonce || AES-256-GCM ciphertext + 16-byte tag)>`.
  - Tracks `is_new_key` on startup to enforce anti-downgrade verification while permitting automatic first-run plaintext re-encryption.
- **`state.rs`**:
  - Holds `AppState`: `data_dir`, `keychain_status`, cached `crypto_key: Option<SecretVec<u8>>`, `emergency_mode`, `write_protected: AtomicBool`, cached `settings: Mutex<Option<Settings>>`, `warning_active: Mutex<bool>`, `overlay_timer: Mutex<OverlayTimerState>`, and `write_lock: tokio::sync::Mutex<()>`.
  - Defines `Settings` (validated via `Settings::sanitize()`), `HudConfig`, `EmergencyModeInfo` (camelCase), and `OverlayTimerState` (camelCase, sanitized).
- **`scheduler.rs`**:
  - Background `tokio` loop ticking every **5 seconds** (`INTERVAL_SECS = 5`).
  - Evaluates `warning_time` for daily hours alerts (emitting `check-hours-warning` at most once per minute without stealing window focus) and triggers configured `focus_times` slots once per day (hiding overlay, restoring main, and preserving `always_on_top` while a warning banner is active).
- **`commands/`**:
  - `sheets.rs`: `load_sheets`, `save_sheets` (`"main"` only, serialized under `write_lock`, with automatic `.json.bak` recovery and legacy plaintext `.bak` re-encryption).
  - `timers.rs`: `load_timers`, `save_timers` (`"main"` only, encrypted at rest; corrupt `timers.json` is quarantined without locking out `sheets.json`).
  - `settings.rs`: `load_settings` (`"main"` only), `load_hud_config` (`"main" | "hud"`, minimal read-only `HudConfig`), `save_settings` (`"main"` only, sanitized, encrypted at rest with `.json.bak` copy-before-rename `atomic_write`, read-only emergency guard, and OS autostart sync).
  - `csv.rs`: `export_csv` (`"main"` only, validates `date` as `YYYY-MM-DD`, runs native save file dialog inside `tokio::task::spawn_blocking`).
  - `window.rs`: `set_warning_active`, `is_warning_active`, `set_always_on_top`, `show_window`, `minimize_to_tray`, `update_overlay_timer`, `get_overlay_timer_state`, `show_overlay` (dynamic `196×56` pill vs `64×64` dock icon on active monitor `work_area()`), `toggle_hud_cmd`, `hide_hud_cmd` — all enforcing `window.label()` ACLs.

---

## 3. Frontend ES6 Modular Architecture (`src/`)
- **`state.js`**: `EventTarget`-backed reactive store (`store`) holding `sheets`, `timers`, `settings`, `currentDate`, `projectMode`, `detailedMode`, `isCleanSlateMode`, and `isEmergencyMode`. Emits `timers-changed` and `settings-changed`.
- **`api.js`**: Centralized Tauri IPC wrapper for all `invoke` and `emit`/`listen` calls.
- **`utils.js`**: Pure, side-effect-free utilities (`sanitizeCsvCell`, `escHtml`, `parseTicketNum`, `validateHudPayload`, `evaluateMidnightRollover`, `formatHours`, `computeRotatedThemeId`, `shiftDateStr`, `diffDaysInclusive`, `getWeekMonday`, `getWeekSunday`, `getWeekdayDates`, `dayAbbr`, `generateId`).
- **`timers.js`**:
  - Row timer interval management (`clearTimerInterval`), `calculateRoundedHours`, emergency-mode guards, and dynamic `hourIncrement` stepping clamped to `[0, 24]`.
  - **Pomodoro Focus Timer State Machine**: Pure, drift-free timestamp countdown engine with persistence hydration (`serializePomodoroState`, `hydratePomodoroState`, `resetPomodoroDailyStats`), sprint-safe hour rounding (`calculatePomodoroLogHours`), and draining SVG countdown ring math (`calculatePomodoroRingOffset`).
- **`m3-color.js`**: Material Design 3 (M3 / Material You) perceptual CIELAB LCH-based tonal color engine:
  - Converts Hex $\leftrightarrow$ sRGB $\leftrightarrow$ CIE XYZ (D65) $\leftrightarrow$ CIE $L^*a^*b^*$ / $L^*C^*h^\circ$ with binary-searched chroma gamut clipping.
  - Generates 6 tonal palettes (`primary`, `secondary`, `tertiary`, `neutral`, `neutralVariant`, `error`) across **29 `TONE_STEPS`** (`0`–`100`), supporting per-theme chroma overrides, custom `surfaceTones` (`midnight-velvet` vs `volcanic-glass`), and pure `Chroma = 0` for achromatic seeds (`C < 5`, e.g., `void`).
  - Generates 34 `--md-sys-color-*` semantic roles + 16 legacy CSS aliases (`--bg`, `--accent`, etc.) with verified WCAG AA contrast ($\ge 4.5:1$) across all 10 themes in both Dark and Light modes.
- **`app.js`**: Primary UI controller, DOM event orchestration, serialized save queue (`flushSheetsToDisk`), Pomodoro Focus UI & Web Audio chime synthesizer, live desktop overlay timer broadcast (`syncOverlayTimerState`), M3 theme/scheme/seed application, `theme-updated` IPC emitter, 5-second M3 Undo snackbars, modal focus trapping, midnight rollover handling, and keyboard shortcuts.
- **`hud.js`/`hud.css` & `overlay.js`/`overlay.css`**: Externalized strict-CSP controller scripts and stylesheets for `hud.html` (Quick Log HUD with M3 dynamic theme sync, read-only guard, and `timerId`-correlated ack cleanup) and `overlay.html` (live active-timer glassmorphic pill & auto-shrinking dock widget with M3 theme sync).
