use tauri::{Emitter, Manager, WebviewWindow};
use tracing::{debug, warn};

use crate::state::{AppState, OverlayTimerState};

const OVERLAY_ICON_W: f64 = 64.0;
const OVERLAY_ICON_H: f64 = 64.0;
const OVERLAY_PILL_H: f64 = 50.0;
const OVERLAY_PILL_MIN_W: f64 = 112.0;
const OVERLAY_PILL_MAX_W: f64 = 240.0;

/// Computes the tight logical window dimensions for the floating overlay.
/// When active, sizes dynamically to fit the countdown & phase label without excess whitespace.
pub fn overlay_dimensions(timer_state: &OverlayTimerState) -> (f64, f64) {
    if !timer_state.active {
        return (OVERLAY_ICON_W, OVERLAY_ICON_H);
    }
    let time_chars = timer_state.time_str.chars().count() as f64;
    let label_chars = timer_state.label.chars().count() as f64;
    // Pill chrome (padding + 30px icon + 7px dot + gaps + border + shadow breathing room) ≈ 80px
    let text_w = (time_chars * 10.2).max(label_chars * 6.8);
    let width = (80.0 + text_w).ceil().clamp(OVERLAY_PILL_MIN_W, OVERLAY_PILL_MAX_W);
    (width, OVERLAY_PILL_H)
}

fn position_and_size_overlay(
    app: &tauri::AppHandle,
    overlay: &WebviewWindow,
    timer_state: &OverlayTimerState,
) -> String {
    let position = {
        let state = app.state::<AppState>();
        let cache = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .as_ref()
            .map(|s| s.overlay_position.clone())
            .unwrap_or_else(|| "top-right".to_string())
    };

    let (logical_w, logical_h) = overlay_dimensions(timer_state);
    let _ = overlay.set_size(tauri::LogicalSize::new(logical_w, logical_h));

    let target_monitor = app
        .get_webview_window("main")
        .and_then(|m| m.current_monitor().ok().flatten())
        .or_else(|| overlay.current_monitor().ok().flatten())
        .or_else(|| overlay.primary_monitor().ok().flatten());

    if let Some(monitor) = target_monitor {
        let work_area = monitor.work_area();
        let scale = monitor.scale_factor();
        let win_w = (logical_w * scale) as i32;
        let win_h = (logical_h * scale) as i32;
        let margin = (12.0 * scale) as i32;

        let origin_x = work_area.position.x;
        let origin_y = work_area.position.y;
        let work_w = work_area.size.width as i32;
        let work_h = work_area.size.height as i32;

        let (x, y) = match position.as_str() {
            "top-left" => (origin_x + margin, origin_y + margin),
            "center-left" => (origin_x + margin, origin_y + (work_h - win_h) / 2),
            "bottom-left" => (origin_x + margin, origin_y + work_h - win_h - margin),
            "center-right" => (
                origin_x + work_w - win_w - margin,
                origin_y + (work_h - win_h) / 2,
            ),
            "bottom-right" => (
                origin_x + work_w - win_w - margin,
                origin_y + work_h - win_h - margin,
            ),
            _ => (origin_x + work_w - win_w - margin, origin_y + margin),
        };

        let _ = overlay.set_position(tauri::PhysicalPosition::new(x, y));
    }

    position
}

#[tauri::command]
pub fn set_warning_active(
    window: WebviewWindow,
    active: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized window for set_warning_active".to_string());
    }
    let state = app.state::<AppState>();
    let mut flag = state.warning_active.lock().unwrap_or_else(|e| e.into_inner());
    *flag = active;
    let _ = app.emit("warning-state-changed", active);
    debug!("set_warning_active: {active}");
    Ok(())
}

#[tauri::command]
pub fn is_warning_active(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<bool, String> {
    if !matches!(window.label(), "main" | "overlay") {
        return Err("Unauthorized window for is_warning_active".to_string());
    }
    let state = app.state::<AppState>();
    let flag = state.warning_active.lock().unwrap_or_else(|e| e.into_inner());
    Ok(*flag)
}

#[tauri::command]
pub fn set_always_on_top(
    window: WebviewWindow,
    value: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized window for set_always_on_top".to_string());
    }
    let main = get_main_window(&app)?;
    main.set_always_on_top(value)
        .map_err(|e| format!("Failed to set always-on-top: {e}"))?;
    debug!("set_always_on_top: {value}");
    Ok(())
}

#[tauri::command]
pub fn show_window(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    if !matches!(window.label(), "main" | "overlay") {
        return Err("Unauthorized window for show_window".to_string());
    }
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = overlay.hide();
    }
    let main = get_main_window(&app)?;
    main.show()
        .map_err(|e| format!("Failed to show window: {e}"))?;
    let _ = main.unminimize();
    main.set_focus()
        .map_err(|e| format!("Failed to focus window: {e}"))?;
    debug!("show_window called");
    Ok(())
}

#[tauri::command]
pub fn minimize_to_tray(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized window for minimize_to_tray".to_string());
    }
    let main = get_main_window(&app)?;
    main.hide()
        .map_err(|e| format!("Failed to hide window: {e}"))?;
    show_overlay(&app);
    debug!("minimize_to_tray called");
    Ok(())
}

#[tauri::command]
pub fn update_overlay_timer(
    window: WebviewWindow,
    mut payload: OverlayTimerState,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized window for update_overlay_timer".to_string());
    }
    payload.sanitize();
    let size_changed = {
        let state = app.state::<AppState>();
        let mut guard = state.overlay_timer.lock().unwrap_or_else(|e| e.into_inner());
        let changed = overlay_dimensions(&guard) != overlay_dimensions(&payload);
        *guard = payload.clone();
        changed
    };
    if size_changed {
        if let Some(overlay) = app.get_webview_window("overlay") {
            let pos = position_and_size_overlay(&app, &overlay, &payload);
            let _ = app.emit("overlay-position-changed", pos);
        }
    }
    let _ = app.emit("overlay-timer-updated", &payload);
    Ok(())
}

#[tauri::command]
pub fn get_overlay_timer_state(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<OverlayTimerState, String> {
    if !matches!(window.label(), "main" | "overlay") {
        return Err("Unauthorized window for get_overlay_timer_state".to_string());
    }
    let state = app.state::<AppState>();
    let guard = state.overlay_timer.lock().unwrap_or_else(|e| e.into_inner());
    Ok(guard.clone())
}

pub fn show_overlay(app: &tauri::AppHandle) {
    if let Some(overlay) = app.get_webview_window("overlay") {
        let timer_state = {
            let state = app.state::<AppState>();
            let guard = state.overlay_timer.lock().unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };
        let position = position_and_size_overlay(app, &overlay, &timer_state);
        let _ = overlay.set_shadow(false);
        let _ = overlay.show();
        let _ = overlay.set_always_on_top(true);
        let _ = app.emit("overlay-position-changed", position);
        let _ = app.emit("overlay-timer-updated", &timer_state);
        let _ = app.emit("overlay-shown", ());
    } else {
        warn!("Overlay window not found");
    }
}

#[tauri::command]
pub fn toggle_hud_cmd(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unauthorized window for toggle_hud_cmd".to_string());
    }
    toggle_hud(&app);
    Ok(())
}

#[tauri::command]
pub fn hide_hud_cmd(window: WebviewWindow, app: tauri::AppHandle) -> Result<(), String> {
    if !matches!(window.label(), "main" | "hud") {
        return Err("Unauthorized window for hide_hud_cmd".to_string());
    }
    if let Some(hud) = app.get_webview_window("hud") {
        let _ = hud.hide();
    }
    Ok(())
}

pub fn toggle_hud(app: &tauri::AppHandle) {
    if let Some(hud) = app.get_webview_window("hud") {
        let is_visible = hud.is_visible().unwrap_or(false);
        if is_visible {
            let _ = hud.hide();
        } else {
            let _ = hud.center();
            let _ = hud.show();
            let _ = hud.set_focus();
            let _ = app.emit("hud-opened", ());
        }
    } else {
        warn!("HUD window not found");
    }
}



fn get_main_window(app: &tauri::AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_overlay_dimensions_scale_with_text() {
        let idle = OverlayTimerState::default();
        assert_eq!(overlay_dimensions(&idle), (64.0, 64.0));

        let focus = OverlayTimerState {
            active: true,
            running: true,
            mode: "pomodoro-work".to_string(),
            label: "FOCUS".to_string(),
            time_str: "14:44".to_string(),
        };
        let short_break = OverlayTimerState {
            active: true,
            running: true,
            mode: "pomodoro-short".to_string(),
            label: "SHORT BREAK".to_string(),
            time_str: "05:00".to_string(),
        };
        let long_timer = OverlayTimerState {
            active: true,
            running: true,
            mode: "timer".to_string(),
            label: "TIMER".to_string(),
            time_str: "01:23:45".to_string(),
        };

        let (w_focus, h_focus) = overlay_dimensions(&focus);
        let (w_break, _) = overlay_dimensions(&short_break);
        let (w_long, _) = overlay_dimensions(&long_timer);

        assert_eq!(h_focus, OVERLAY_PILL_H);
        assert!(w_focus < 145.0, "Short focus pill should stay compact, got {w_focus}");
        assert!(w_break > w_focus, "Longer label should expand pill width ({w_break} > {w_focus})");
        assert!(w_long > w_focus, "HH:MM:SS timer should expand pill width ({w_long} > {w_focus})");
    }
}
