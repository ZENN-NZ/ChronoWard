import { M3_THEMES, applyM3ThemeToDocument } from './m3-color.js';
import { generateId, parseTicketNum, getTodayString, computeRotatedThemeId } from './utils.js';

const invoke = (cmd, args) => window.__TAURI__?.core?.invoke(cmd, args) ?? Promise.reject(new Error('Tauri core unavailable'));
const listen = (event, handler) => window.__TAURI__?.event?.listen(event, handler) ?? Promise.resolve(() => {});
const emit = (event, payload) => window.__TAURI__?.event?.emit(event, payload) ?? Promise.resolve();

const taskInput = document.getElementById('taskInput');
const projectSelect = document.getElementById('projectSelect');
const ticketInput = document.getElementById('ticketInput');
const hoursInput = document.getElementById('hoursInput');
const commitBtn = document.getElementById('commitBtn');
const statusMessage = document.getElementById('statusMessage');

let isSubmitting = false;
let isReadOnlyMode = false;

function setHudReadOnly(readOnly) {
  isReadOnlyMode = Boolean(readOnly);
  if (isReadOnlyMode) {
    commitBtn.disabled = true;
    statusMessage.textContent = 'Read-only emergency mode — logging disabled';
    statusMessage.style.color = 'var(--md-sys-color-error, #f86d6d)';
  } else {
    commitBtn.disabled = false;
  }
}

listen('emergency-mode', () => {
  setHudReadOnly(true);
});

// ---- M3 Theme Synchronization ----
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

function applyThemeFromSettings(settings) {
  if (!settings) return;
  const activeTheme = computeRotatedThemeId(M3_THEMES, settings);
  const m3Options = {
    customSeed: settings.customSeedEnabled ? settings.customSeedColor : null,
    seed: settings.customSeedEnabled ? settings.customSeedColor : undefined,
    schemeMode: settings.schemeMode || 'auto',
  };
  if (settings.schemeMode === 'dark') m3Options.isDark = true;
  if (settings.schemeMode === 'light') m3Options.isDark = false;
  applyM3ThemeToDocument(activeTheme, m3Options, document);
}

// Dynamically sync theme when changed from main window settings
listen('theme-updated', (evt) => {
  if (evt?.payload) {
    applyThemePayload(evt.payload);
  }
});

// Load minimal HUD config on initial startup (SEC-03)
(async function initHudTheme() {
  try {
    const config = await invoke('load_hud_config');
    if (config) {
      applyThemeFromSettings(config);
      if (config.hourIncrement) {
        hoursInput.step = config.hourIncrement;
      }
      setHudReadOnly(Boolean(config.readOnly));
    }
  } catch {
    // Non-fatal if invoked outside Tauri
  }
})();

function isValidTicket(val) {
  return parseTicketNum(val).isValid;
}

ticketInput.addEventListener('input', () => {
  const val = ticketInput.value.trim();
  ticketInput.classList.toggle('ticket-invalid', !isValidTicket(val));
});

async function commitLog() {
  if (isSubmitting) return;
  if (isReadOnlyMode) {
    statusMessage.textContent = 'Read-only emergency mode — logging disabled';
    statusMessage.style.color = 'var(--md-sys-color-error, #f86d6d)';
    return;
  }

  const task = taskInput.value.trim();
  const project = projectSelect.value;
  const ticketNum = ticketInput.value.trim().toUpperCase();
  let hours = parseFloat(hoursInput.value) || 0;
  hours = Math.max(0, Math.min(24, hours)); // M6: Clamp hours

  if (!task) {
    statusMessage.textContent = 'Please enter a task description';
    statusMessage.style.color = 'var(--md-sys-color-error, #f86d6d)';
    taskInput.focus();
    return;
  }

  if (!isValidTicket(ticketNum)) {
    ticketInput.classList.add('ticket-invalid');
    statusMessage.textContent = 'Invalid ticket # (max 12 prefix chars + 12 digits)';
    statusMessage.style.color = 'var(--md-sys-color-error, #f86d6d)';
    ticketInput.focus();
    return;
  }

  statusMessage.textContent = 'Saving...';
  statusMessage.style.color = 'var(--md-sys-color-primary, #7c6df8)';
  isSubmitting = true;

  try {
    const todayStr = getTodayString();
    const taskText = project ? `[${project}] ${task}` : task;
    const newRow = {
      timerId: generateId(),
      task: taskText,
      hours: hours,
      ot: false,
      ticketNum: ticketNum,
      description: ''
    };

    // R-M4 / FUNC-09: await listener registration before emitting and correlate ack by timerId
    let resolveAck, rejectAck;
    const ackPromise = new Promise((resolve, reject) => {
      resolveAck = resolve;
      rejectAck = reject;
    });

    let timeoutId;
    let unsubscribeSuccess;
    let unsubscribeError;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (unsubscribeSuccess) { unsubscribeSuccess(); unsubscribeSuccess = null; }
      if (unsubscribeError) { unsubscribeError(); unsubscribeError = null; }
    };

    [unsubscribeSuccess, unsubscribeError] = await Promise.all([
      listen('hud-entry-saved', (evt) => {
        const matchesId = evt.payload?.timerId ? evt.payload.timerId === newRow.timerId : evt.payload?.date === todayStr;
        if (matchesId) {
          cleanup();
          resolveAck();
        }
      }),
      listen('hud-entry-failed', (evt) => {
        const matchesId = !evt.payload?.timerId || evt.payload.timerId === newRow.timerId;
        if (matchesId) {
          cleanup();
          rejectAck(new Error(evt.payload?.error || 'Save failed'));
        }
      }),
    ]);

    timeoutId = setTimeout(() => {
      cleanup();
      rejectAck(new Error('Timeout waiting for save acknowledgement'));
    }, 5000);

    await emit('hud-entry-added', { date: todayStr, row: newRow });
    await ackPromise;

    // Reset & dismiss
    taskInput.value = '';
    ticketInput.value = '';
    ticketInput.classList.remove('ticket-invalid');
    projectSelect.value = '';
    hoursInput.value = 0;
    statusMessage.textContent = 'Logged!';
    statusMessage.style.color = 'var(--md-sys-color-primary, #7c6df8)';
    setTimeout(async () => {
      await invoke('hide_hud_cmd');
      statusMessage.textContent = 'Ready';
      statusMessage.style.color = 'var(--md-sys-color-primary, #7c6df8)';
      isSubmitting = false;
    }, 300);

  } catch (err) {
    isSubmitting = false;
    console.error('HUD Commit Error:', err);
    const errMsg = typeof err === 'string' ? err : (err.message || JSON.stringify(err));
    statusMessage.textContent = `Failed: ${errMsg}`;
    statusMessage.style.color = 'var(--md-sys-color-error, #f86d6d)';
  }
}

commitBtn.addEventListener('click', commitLog);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target !== commitBtn) {
    commitLog();
  } else if (e.key === 'Escape') {
    invoke('hide_hud_cmd').catch(console.error);
  }
});

listen('hud-opened', async () => {
  taskInput.value = '';
  ticketInput.value = '';
  ticketInput.classList.remove('ticket-invalid');
  projectSelect.value = '';
  statusMessage.textContent = 'Ready';
  statusMessage.style.color = 'var(--md-sys-color-primary, #7c6df8)';
  setTimeout(() => taskInput.focus(), 50);

  try {
    const config = await invoke('load_hud_config');
    if (config) {
      if (config.hourIncrement) {
        hoursInput.step = config.hourIncrement;
      }
      applyThemeFromSettings(config);
      setHudReadOnly(Boolean(config.readOnly));
    }
  } catch (err) {
    console.error('Failed to load HUD config:', err);
  }
  hoursInput.value = 0;
});
