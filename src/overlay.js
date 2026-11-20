import { applyM3ThemeToDocument } from './m3-color.js';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

let warningActive = false;
let timerActive = false;
let shrinkTimer = null;

const SHRINK_DELAY_MS = 5000;

const btn = document.getElementById('btn');
const timerTextEl = document.getElementById('overlayTimerText');
const timerLabelEl = document.getElementById('overlayTimerLabel');

function updatePosition(pos) {
  if (typeof pos === 'string' && pos.length > 0) {
    document.body.dataset.position = pos;
  }
}

function resetShrinkTimer() {
  if (shrinkTimer) clearTimeout(shrinkTimer);
  if (!warningActive && !timerActive) {
    shrinkTimer = setTimeout(() => {
      if (!warningActive && !timerActive) {
        document.body.classList.add('compact');
      }
    }, SHRINK_DELAY_MS);
  }
}

function updateWarningState(active) {
  warningActive = Boolean(active);
  document.body.classList.toggle('warning-active', warningActive);
  if (warningActive) {
    if (shrinkTimer) clearTimeout(shrinkTimer);
    document.body.classList.remove('compact');
  } else {
    resetShrinkTimer();
  }
}

function updateTimerState(payload) {
  const active = Boolean(payload && payload.active);
  const running = Boolean(payload && payload.running);
  const mode = (payload && typeof payload.mode === 'string' && payload.mode) || 'idle';
  const timeStr = (payload && typeof payload.timeStr === 'string' && payload.timeStr) || '00:00';
  const label = (payload && typeof payload.label === 'string' && payload.label) || 'TIMER';

  timerActive = active;
  document.body.classList.toggle('timer-active', active);
  document.body.classList.toggle('timer-running', active && running);
  document.body.dataset.timerMode = active ? mode : 'idle';

  if (active) {
    if (shrinkTimer) clearTimeout(shrinkTimer);
    document.body.classList.remove('compact');
    if (timerTextEl) timerTextEl.textContent = timeStr;
    if (timerLabelEl) timerLabelEl.textContent = label;
    btn.setAttribute('aria-label', `Restore ChronoWard — ${label} ${timeStr}`);
  } else {
    btn.setAttribute('aria-label', 'Restore ChronoWard');
    resetShrinkTimer();
  }
}

function applyThemePayload(themePayload) {
  if (!themePayload) return;
  const { themeId, customSeedEnabled, customSeedColor, schemeMode } = themePayload;
  const m3Options = {
    customSeed: customSeedEnabled ? customSeedColor : null,
    seed: customSeedEnabled ? customSeedColor : undefined,
    schemeMode: schemeMode || 'auto',
  };
  if (schemeMode === 'dark') m3Options.isDark = true;
  if (schemeMode === 'light') m3Options.isDark = false;
  applyM3ThemeToDocument(themeId || 'midnight', m3Options, document);
}

btn.addEventListener('click', () => {
  invoke('show_window').catch(console.error);
});

btn.addEventListener('mouseenter', () => {
  if (shrinkTimer) clearTimeout(shrinkTimer);
  document.body.classList.remove('compact');
});

btn.addEventListener('mouseleave', () => {
  if (!warningActive && !timerActive) {
    resetShrinkTimer();
  }
});

// Listen for Tauri IPC events
listen('overlay-shown', () => {
  Promise.all([
    invoke('is_warning_active').catch(() => false),
    invoke('get_overlay_timer_state').catch(() => null),
  ]).then(([active, timerState]) => {
    updateWarningState(active);
    if (timerState) updateTimerState(timerState);
  });
});

listen('overlay-timer-updated', (event) => {
  updateTimerState(event.payload);
});

listen('theme-updated', (event) => {
  if (event?.payload) {
    applyThemePayload(event.payload);
  }
});

listen('warning-state-changed', (event) => {
  const active = typeof event.payload === 'object' && event.payload !== null
    ? !!event.payload.active
    : !!event.payload;
  updateWarningState(active);
});

listen('overlay-position-changed', (event) => {
  const pos = typeof event.payload === 'string'
    ? event.payload
    : (event.payload && event.payload.position);
  updatePosition(pos);
});

// Initial load check
Promise.all([
  invoke('is_warning_active').catch(() => false),
  invoke('get_overlay_timer_state').catch(() => null),
]).then(([active, timerState]) => {
  updateWarningState(active);
  if (timerState) updateTimerState(timerState);
  else resetShrinkTimer();
});
