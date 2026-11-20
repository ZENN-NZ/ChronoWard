// ============================
// ChronoWard — api.js
// Tauri IPC Wrapper Layer
// ============================

const getTauri = () => window.__TAURI__ || { core: {}, event: {} };

async function safeInvoke(cmd, args) {
  const invoke = getTauri().core?.invoke;
  if (typeof invoke !== 'function') return undefined;
  return args === undefined ? await invoke(cmd) : await invoke(cmd, args);
}

export async function emitEvent(event, payload) {
  const emit = getTauri().event?.emit;
  if (typeof emit !== 'function') return;
  return payload === undefined ? await emit(event) : await emit(event, payload);
}

export async function loadSettings() {
  return await safeInvoke('load_settings');
}

export async function saveSettings(settings) {
  return await safeInvoke('save_settings', { settings });
}

export async function loadSheets() {
  return await safeInvoke('load_sheets');
}

export async function saveSheets(sheets) {
  return await safeInvoke('save_sheets', { sheets });
}

export async function loadTimers() {
  return await safeInvoke('load_timers');
}

export async function saveTimers(timers) {
  return await safeInvoke('save_timers', { timers });
}

export async function exportCsv(payload) {
  return await safeInvoke('export_csv', { payload });
}

export async function setWarningActive(active) {
  return await safeInvoke('set_warning_active', { active });
}

export async function setAlwaysOnTop(value) {
  return await safeInvoke('set_always_on_top', { value });
}

export async function minimizeToTray() {
  return await safeInvoke('minimize_to_tray');
}

export async function updateOverlayTimer(payload) {
  return await safeInvoke('update_overlay_timer', { payload });
}

export async function setupIPCListeners(store, onToast) {
  const listen = getTauri().event?.listen;
  if (typeof listen !== 'function') return;

  await listen('check-hours-warning', () => {
    store.emit('check-hours-warning');
  });

  await listen('focus-time-trigger', (event) => {
    if (onToast) onToast(`⏰ Focus reminder: ${event.payload}`);
  });

  await listen('emergency-mode', (event) => {
    store.isEmergencyMode = true;
    store.emit('emergency-mode', event.payload);
  });

  await listen('hud-entry-added', (event) => {
    store.emit('hud-entry-added', event.payload);
  });

  await listen('shortcut-registration-failed', () => {
    if (onToast) onToast('⚠ Global shortcut Ctrl+Shift+Space is in use by another app', 6000);
  });
}
