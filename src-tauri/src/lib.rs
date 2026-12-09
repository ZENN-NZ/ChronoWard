use std::path::PathBuf;

use tauri::{Emitter, Listener, Manager};
use tracing::{error, info, warn};
use tracing_subscriber::{fmt, EnvFilter};

mod commands;
mod crypto;
mod scheduler;
mod state;
mod tray;

use crypto::{probe_keychain, KeychainStatus};
use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("chronoward=info,warn")),
        )
        .init();

    info!("ChronoWard starting up");

    let data_dir = resolve_data_dir();
    ensure_data_dir(&data_dir);
    cleanup_temp_files(&data_dir);

    let encrypted_exists = check_encrypted_data_exists(&data_dir);
    let (keychain_status, crypto_key) = probe_keychain(encrypted_exists);

    let emergency = match &keychain_status {
        KeychainStatus::Unavailable(reason) => {
            warn!("Keychain unavailable: {reason}. Encrypted data exists: {encrypted_exists}");
            Some((reason.clone(), encrypted_exists))
        }
        KeychainStatus::Available { .. } => None,
    };

    let mut app_state = AppState::new(data_dir.clone(), keychain_status, crypto_key);
    if let Some((reason, encrypted_exists)) = emergency {
        app_state.set_emergency_mode(reason, encrypted_exists);
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Code, Modifiers, ShortcutState};
                    if event.state() == ShortcutState::Pressed
                        && shortcut.matches(Modifiers::CONTROL | Modifiers::SHIFT, Code::Space)
                    {
                        commands::window::toggle_hud(app);
                    }
                })
                .build(),
        )
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            commands::settings::load_settings,
            commands::settings::load_hud_config,
            commands::settings::save_settings,
            commands::sheets::load_sheets,
            commands::sheets::save_sheets,
            commands::timers::load_timers,
            commands::timers::save_timers,
            commands::csv::export_csv,
            commands::window::set_always_on_top,
            commands::window::set_warning_active,
            commands::window::is_warning_active,
            commands::window::show_window,
            commands::window::minimize_to_tray,
            commands::window::toggle_hud_cmd,
            commands::window::hide_hud_cmd,
            commands::window::update_overlay_timer,
            commands::window::get_overlay_timer_state,
        ])
        .setup(|app| {
            use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
            let shortcut_err = app
                .global_shortcut()
                .register(shortcut)
                .err()
                .map(|e| e.to_string());
            if let Some(ref err_msg) = shortcut_err {
                warn!("Failed to register global shortcut: {err_msg}");
            }

            // Set up tray — store the handle so it isn't dropped and disappears
            match tray::setup(app.handle()) {
                Ok(tray_icon) => {
                    app.manage(tray_icon);
                    info!("Tray icon registered");
                }
                Err(e) => error!("Failed to create system tray: {e}"),
            }

            // Show main window on startup — it starts hidden in conf so it can
            // also be used as the minimised-to-tray state. Show it explicitly here.
            if let Some(main) = app.get_webview_window("main") {
                // Small delay to ensure webview content is loaded before showing
                let main_clone = main.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    let _ = main_clone.show();
                    let _ = main_clone.set_focus();
                });
            }

            // Sync autostart state with the OS on startup (skip in read-only emergency mode).
            let app_handle_auto = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = app_handle_auto.state::<AppState>();
                if state.is_read_only() {
                    warn!("Read-only mode active — skipping OS autostart sync on startup");
                    return;
                }
                let settings = crate::commands::settings::load_settings_impl(&state)
                    .await
                    .unwrap_or_default();
                use tauri_plugin_autostart::ManagerExt;
                let manager = app_handle_auto.autolaunch();
                if settings.auto_start {
                    let _ = manager.enable();
                } else {
                    let _ = manager.disable();
                }
            });

            // warning-active → restore main unconditionally (handles minimized, hidden, and hides overlay)
            let app_handle2 = app.handle().clone();
            app.listen("warning-active", move |_| {
                tray::restore_main_window(&app_handle2);
                if let Some(main) = app_handle2.get_webview_window("main") {
                    let _ = main.request_user_attention(Some(tauri::UserAttentionType::Critical));
                }
            });

            // renderer-ready → emit emergency-mode or shortcut warning if needed
            let app_handle3 = app.handle().clone();
            app.listen("renderer-ready", move |_| {
                let state = app_handle3.state::<AppState>();
                if let Some(ref info) = state.emergency_mode {
                    let _ = app_handle3.emit("emergency-mode", info);
                    info!("Emitted emergency-mode event to renderer");
                }
                if let Some(ref err_msg) = shortcut_err {
                    let _ = app_handle3.emit("shortcut-registration-failed", err_msg);
                }
            });

            scheduler::spawn(app.handle().clone());
            info!("App setup complete");
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    commands::window::show_overlay(window.app_handle());
                }
            }
            tauri::WindowEvent::Resized(size) => {
                if window.label() == "main" && size.width == 0 && size.height == 0 {
                    let _ = window.unminimize();
                    let _ = window.hide();
                    commands::window::show_overlay(window.app_handle());
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("Error running ChronoWard");
}

fn resolve_data_dir() -> PathBuf {
    let base = dirs::data_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join(".local").join("share")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("ChronoWard").join("timesheet-data")
}

fn ensure_data_dir(dir: &PathBuf) {
    if !dir.exists() {
        if let Err(e) = std::fs::create_dir_all(dir) {
            error!("Failed to create data directory {:?}: {e}", dir);
            return;
        }
        info!("Created data directory: {:?}", dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = std::fs::Permissions::from_mode(0o700);
            if let Err(e) = std::fs::set_permissions(dir, perms) {
                warn!("Failed to set data directory permissions: {e}");
            }
        }
    }
}

fn check_encrypted_data_exists(data_dir: &std::path::Path) -> bool {
    for filename in &[
        "sheets.json",
        "sheets.json.bak",
        "timers.json",
        "timers.json.bak",
        "settings.json",
        "settings.json.bak",
    ] {
        let path = data_dir.join(filename);
        if path.exists() {
            if let Ok(content) = std::fs::read_to_string(&path) {
                if content.trim_start().starts_with("enc1:") {
                    return true;
                }
            }
        }
    }
    false
}

fn cleanup_temp_files(dir: &std::path::Path) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    let now = std::time::SystemTime::now();
    let max_age = std::time::Duration::from_secs(3600); // 1 hour

    for entry in entries.flatten() {
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.contains(".tmp.") {
                if let Ok(metadata) = entry.metadata() {
                    if let Ok(modified) = metadata.modified() {
                        if let Ok(age) = now.duration_since(modified) {
                            if age > max_age {
                                if let Err(e) = std::fs::remove_file(&path) {
                                    warn!("Failed to remove orphaned temp file {:?}: {e}", path);
                                } else {
                                    info!("Cleaned up orphaned temp file {:?}", path);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cleanup_temp_files_preserves_valid_data() {
        let temp_dir = std::env::temp_dir().join("chronoward_cleanup_test");
        let _ = std::fs::create_dir_all(&temp_dir);

        let valid_file = temp_dir.join("sheets.json");
        let _ = std::fs::write(&valid_file, "valid data");

        cleanup_temp_files(&temp_dir);

        assert!(valid_file.exists());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_cleanup_temp_files_deletes_expired_tmp_files() {
        let temp_dir = std::env::temp_dir().join("chronoward_cleanup_test_expired");
        let _ = std::fs::create_dir_all(&temp_dir);

        let old_tmp = temp_dir.join("sheets.json.tmp.12345");
        let file = std::fs::File::create(&old_tmp).unwrap();

        let two_hours_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        let _ = file.set_modified(two_hours_ago);
        drop(file);

        cleanup_temp_files(&temp_dir);

        assert!(!old_tmp.exists());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
