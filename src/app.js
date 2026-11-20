import {
  generateId,
  escHtml,
  sanitizeCsvCell,
  getTodayString,
  formatDate,
  getWeekMonday,
  getWeekSunday,
  dayAbbr,
  getWeekdayDates,
  parseTicketNum,
  validateHudPayload,
  evaluateMidnightRollover,
  formatHours,
  computeRotatedThemeId,
  shiftDateStr,
  diffDaysInclusive,
} from './utils.js';
import * as api from './api.js';
import { store } from './state.js';
import * as timersModule from './timers.js';
import { M3_THEMES, applyM3ThemeToDocument } from './m3-color.js';

// ---- State ----
let settings             = {};
let sheets               = {};
let timers               = {};
let currentDate          = '';
let projectMode          = false;
let detailedMode         = false;
let activeDescTimerId    = null;
let isCleanSlateMode     = false;    // Clean Slate Isolation Mode state

let dataChangeTimer = null;
const THEMES = M3_THEMES;



// ---- Init ----
async function init() {
  try {
  // Wire up event listeners BEFORE loading data
  setupStaticListeners();
  setupEventListeners();

  const loadedSettings = await api.loadSettings();
  store.settings = loadedSettings || {};
  settings = store.settings;
  const sheetsResult = await api.loadSheets();

  // Handle emergency mode (Decision 1c-ii)
  let pendingEmergencyInfo = null;
  if (sheetsResult.ok === false) {
    store.isEmergencyMode = true;
    pendingEmergencyInfo = sheetsResult;
    // Still load settings (they may be readable even in emergency mode)
    // and render a read-only view of whatever we have
    sheets = {};
    store.sheets = sheets;
  } else {
    sheets = sheetsResult.data || {};
    store.sheets = sheets;

    // Warn if corrupt data was quarantined or restored from backup
    if (sheetsResult.warning === 'CORRUPT_DATA_QUARANTINED') {
      showCorruptDataWarning(sheetsResult.quarantinedTo);
    } else if (sheetsResult.warning === 'RECOVERED_FROM_BACKUP') {
      showToast('ℹ Timesheet data restored from backup', 6000);
    }
  }

  const loadedTimers = await api.loadTimers();
  store.timers = loadedTimers || {};
  timers = store.timers;

  currentDate = getTodayString();
  store.currentDate = currentDate;
  document.getElementById('selectedDate').value = currentDate;

  const installedAt = settings.installedAt || Date.now();
  if (!settings.installedAt) {
    settings.installedAt = installedAt;
    if (!store.isEmergencyMode) {
      store.settings = settings;
      api.saveSettings(settings).catch(err => console.error(err));
    }
  }

  const activeTheme = computeRotatedThemeId(THEMES, settings);

  applyTheme(activeTheme, false);
  renderThemeGrid();
  applySettingsToUI();
  initPomodoroFromSettings();

  projectMode = settings.projectMode || false;
  store.projectMode = projectMode;
  document.getElementById('projectModeToggle').checked = projectMode;
  document.getElementById('settingProjectMode').checked = projectMode;
  applyProjectMode();

  detailedMode = settings.detailedMode || false;
  store.detailedMode = detailedMode;
  document.getElementById('detailedModeToggle').checked = detailedMode;
  document.getElementById('settingDetailedMode').checked = detailedMode;
  applyDetailedMode();

  loadSheetForDate(currentDate);
  if (pendingEmergencyInfo) {
    enterEmergencyMode(pendingEmergencyInfo);
  }
  restoreTimers();
  renderWeeklyCompletion();
  setupKeyboardShortcuts();

  document.getElementById('selectedDate').addEventListener('change', (e) => {
    if (!e.target.value) {
      e.target.value = currentDate;
      return;
    }
    saveCurrentSheet();
    currentDate = e.target.value;
    store.currentDate = currentDate;
    loadSheetForDate(currentDate);
    renderWeeklyCompletion();
  });

  let isWindowFocused = document.hasFocus();
  window.addEventListener('focus', () => { isWindowFocused = true; window.lastActivity = Date.now(); });
  window.addEventListener('blur',  () => { isWindowFocused = false; });

  document.addEventListener('mousemove', () => { window.lastActivity = Date.now(); });
  document.addEventListener('keydown',   () => { window.lastActivity = Date.now(); });
  document.addEventListener('click',     () => closeAllMenus());
  window.lastActivity = Date.now();

  // Tell main process we're ready — triggers emergency-mode event if needed
  await api.emitEvent('renderer-ready');

  // Idle detection (FUNC-06): if visible window has been unfocused & idle for >1 min, minimize to tray
  // Never fire while document.hidden is true (already hidden in tray) to avoid overlay spam.
  setInterval(() => {
    if (!isWindowFocused && !document.hidden && Date.now() - window.lastActivity > 60 * 1000) {
      window.lastActivity = Date.now();
      api.minimizeToTray().catch(() => {});
    }
  }, 10000);

  // Midnight rollover detection
  let lastKnownToday = getTodayString();
  setInterval(() => {
    const realToday = getTodayString();
    const rollover = evaluateMidnightRollover(lastKnownToday, realToday, currentDate);
    if (rollover.dayChanged) {
      lastKnownToday = rollover.nextKnownToday;

      // Recalculate weekly theme rotation on day change (safe non-negative modulo)
      if (settings.autoRotateTheme !== false) {
        const activeTheme = computeRotatedThemeId(THEMES, settings);
        applyTheme(activeTheme, false);
        renderThemeGrid();
      }

      // FUNC-04: Reset Pomodoro daily focus counters at midnight
      timersModule.resetPomodoroDailyStats(pomodoroState, realToday);
      persistPomodoroState();

      // If user was viewing the old "today", move them to the new today automatically
      if (rollover.shouldMoveCurrentDate && !store.isEmergencyMode) {
        saveCurrentSheet();
        currentDate = realToday;
        store.currentDate = currentDate;
        document.getElementById('selectedDate').value = currentDate;
        loadSheetForDate(currentDate);
        renderWeeklyCompletion();
      }

      if (isCleanSlateMode) {
        refreshCleanSlateTaskOptions();
      }
      renderPomodoroUI();
    }
  }, 60000);
  } catch (err) {
    console.error('Init failed:', err);
    document.body.innerHTML = `<div style="padding: 2rem; color: #ff5555; font-family: monospace;"><h2>Init Failed</h2><p>${escHtml(err.message || String(err))}</p></div>`;
  }
}

// ── Emergency mode UI ─────────────────────────────────────────────────────────

function enterEmergencyMode(info = {}) {
  store.isEmergencyMode = true;
  const normalized = info || {};
  const encryptedExists = normalized.encryptedDataExists ?? normalized.encrypted_data_exists ?? false;
  const banner = document.getElementById('emergencyModeBanner');
  if (banner) {
    banner.classList.remove('hidden');
    const msgEl = banner.querySelector('.emergency-text');
    if (msgEl) {
      if (normalized.code === 'DECRYPT_FAILED' || normalized.code === 'WRITE_PROTECTED') {
        msgEl.textContent = `Read-only mode: failed to decrypt your data. ` +
          `No data has been lost. Reason: ${normalized.reason || 'Unknown error'}`;
      } else {
        msgEl.textContent = encryptedExists
          ? `Read-only mode: your timesheet data is encrypted but the OS keychain is unavailable. ` +
            `No data has been lost. Contact your IT administrator to restore keychain access.`
          : `Read-only mode: the OS keychain is unavailable. ` +
            `Data cannot be saved until the keychain is restored.`;
      }
    }
  }

  // Disable all mutating UI (keep #selectedDate enabled so historical sheets can still be viewed read-only)
  document.querySelectorAll(
    '.btn-primary, .stepper-btn, .task-input, .hours-input, .ticket-input, .desc-btn, .ot-toggle, ' +
    '.timer-btn, .timer-stop-btn, .row-menu-btn, .row-checkbox, #selectAllCheck, #cleanSlateBtn, ' +
    '#deleteSelectedBtn, #projectModeToggle, #detailedModeToggle, ' +
    '#view-settings input, #view-settings select, #view-settings button, ' +
    '#cleanSlateContainer input, #cleanSlateContainer select, #cleanSlateContainer button'
  ).forEach(el => {
    el.disabled = true;
    el.title = 'Read-only: keychain unavailable or data write-protected';
  });
  document.querySelectorAll('.theme-swatch').forEach(el => {
    el.setAttribute('aria-disabled', 'true');
    el.classList.add('is-disabled-readonly');
  });
}

function showCorruptDataWarning(quarantinedPath) {
  showToast(`⚠ Corrupt data found and quarantined to: ${quarantinedPath}`, 8000);
}

// ── Static DOM event listeners (replaces inline onclick/onchange) ─────────────

function setupStaticListeners() {
  // Nav
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Timesheet header buttons
  document.getElementById('addRowBtn').addEventListener('click', () => addRow());
  document.getElementById('exportBtn').addEventListener('click', () => exportCSV());
  document.getElementById('deleteSelectedBtn').addEventListener('click', () => deleteCheckedRows());
  document.getElementById('jumpTodayBtn')?.addEventListener('click', () => jumpToToday());
  
  const cleanSlateBtn = document.getElementById('cleanSlateBtn');
  if (cleanSlateBtn) cleanSlateBtn.addEventListener('click', () => toggleCleanSlateMode());
  const exitCleanSlateBtn = document.getElementById('exitCleanSlateBtn');
  if (exitCleanSlateBtn) exitCleanSlateBtn.addEventListener('click', () => toggleCleanSlateMode());
  
  document.getElementById('cleanSlateTaskSelect')?.addEventListener('change', () => onCleanSlateTaskSelectChange());
  document.getElementById('cleanSlateCustomInput')?.addEventListener('input', () => syncCleanSlateTaskEditToRowDebounced());
  document.getElementById('cleanSlateCustomInput')?.addEventListener('blur', () => flushCleanSlateTaskEdit());
  document.getElementById('cleanSlateProjectSelect')?.addEventListener('change', () => flushCleanSlateTaskEdit());
  document.getElementById('cleanSlateStartPauseBtn')?.addEventListener('click', () => cleanSlateToggleTimer());
  const ringWrap = document.getElementById('cleanSlateRingWrap');
  if (ringWrap) {
    ringWrap.addEventListener('click', () => cleanSlateToggleTimer());
    ringWrap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        cleanSlateToggleTimer();
      }
    });
  }
  document.getElementById('cleanSlateLogBtn')?.addEventListener('click', () => cleanSlateLogFocus());
  document.getElementById('pomoResetBtn')?.addEventListener('click', () => onPomodoroReset());
  document.getElementById('pomoSkipBtn')?.addEventListener('click', () => onPomodoroSkip());
  document.getElementById('pomoConfigToggleBtn')?.addEventListener('click', () => togglePomodoroConfigPanel());

  document.querySelectorAll('.pomo-phase-tab').forEach(tab => {
    tab.addEventListener('click', () => onPomodoroPhaseTabClick(tab.dataset.pomoPhase));
  });
  document.querySelectorAll('.pomo-preset-chip').forEach(chip => {
    chip.addEventListener('click', () => applyPomodoroPreset(chip.dataset.pomoPreset));
  });
  ['pomoWorkMinsInput', 'pomoShortBreakMinsInput', 'pomoLongBreakMinsInput', 'pomoCyclesInput'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => onPomodoroConfigInputChanged());
  });
  ['pomoAutoStartBreaks', 'pomoAutoStartWork', 'pomoAutoLogWork', 'pomoSoundEnabled'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => onPomodoroConfigInputChanged());
  });

  // Project / Detailed mode toggles
  document.getElementById('projectModeToggle').addEventListener('change', () => toggleProjectMode());
  document.getElementById('detailedModeToggle').addEventListener('change', () => toggleDetailedMode());

  // Select all checkbox
  document.getElementById('selectAllCheck').addEventListener('change', (e) => toggleSelectAll(e.target));

  // Date Range Timesheet Viewer listeners
  document.getElementById('rangeFromDate')?.addEventListener('change', () => renderDateRangeTimesheets());
  document.getElementById('rangeToDate')?.addEventListener('change', () => renderDateRangeTimesheets());
  document.getElementById('rangeThisWeekBtn')?.addEventListener('click', () => setRangePreset('this-week'));
  document.getElementById('rangeThisMonthBtn')?.addEventListener('click', () => setRangePreset('this-month'));

  // Settings
  document.getElementById('saveSettingsBtn').addEventListener('click', () => saveSettings());
  document.getElementById('settingProjectMode').addEventListener('change', () => syncProjectModeFromSettings());
  document.getElementById('settingDetailedMode').addEventListener('change', () => syncDetailedModeFromSettings());

  // M3 Dynamic Color controls (FUNC-02: persist immediately so HUD & restarts stay in sync)
  let customSeedSaveTimer = null;
  const persistAppearanceChange = (debounced = false) => {
    if (store.isEmergencyMode) return;
    store.settings = settings;
    const doSave = () => api.saveSettings(settings).catch(err => console.error('save_settings failed:', err));
    if (debounced) {
      clearTimeout(customSeedSaveTimer);
      customSeedSaveTimer = setTimeout(doSave, 250);
    } else {
      doSave();
    }
  };
  const schemeModeEl = document.getElementById('settingSchemeMode');
  if (schemeModeEl) {
    schemeModeEl.addEventListener('change', (e) => {
      if (store.isEmergencyMode) return;
      settings.schemeMode = e.target.value;
      applyTheme(currentActiveTheme, false);
      persistAppearanceChange(false);
    });
  }
  const customSeedToggleEl = document.getElementById('settingCustomSeedToggle');
  if (customSeedToggleEl) {
    customSeedToggleEl.addEventListener('change', (e) => {
      if (store.isEmergencyMode) return;
      settings.customSeedEnabled = e.target.checked;
      applyTheme(currentActiveTheme, false);
      persistAppearanceChange(false);
    });
  }
  const customSeedColorEl = document.getElementById('settingCustomSeedColor');
  if (customSeedColorEl) {
    customSeedColorEl.addEventListener('input', (e) => {
      if (store.isEmergencyMode) return;
      settings.customSeedColor = e.target.value;
      if (settings.customSeedEnabled) {
        applyTheme(currentActiveTheme, false);
        persistAppearanceChange(true);
      }
    });
  }

  // Description modal
  document.getElementById('descModal').addEventListener('click', (e) => closeDescModal(e));
  document.getElementById('descCopyBtn').addEventListener('click', () => copyDescription());
  document.getElementById('descCloseBtn').addEventListener('click', () => closeDescModal());
}

// ── Event listeners (centralized via api.js & store) ───────────────────────

async function setupEventListeners() {
  store.on('check-hours-warning', () => {
    checkHoursWarning();
  });

  store.on('emergency-mode', (payload) => {
    enterEmergencyMode(payload);
  });

  store.on('settings-changed', (newSettings) => {
    settings = newSettings || {};
  });

  store.on('timers-changed', (newTimers) => {
    timers = newTimers || {};
  });

  store.on('hud-entry-added', async (payload) => {
    const reqTimerId = payload?.row?.timerId;
    if (store.isEmergencyMode) {
      api.emitEvent('hud-entry-failed', { error: 'Read-only mode', timerId: reqTimerId });
      return;
    }

    const validation = validateHudPayload(payload);
    if (!validation.isValid) {
      api.emitEvent('hud-entry-failed', { error: validation.error, timerId: reqTimerId });
      return;
    }
    const safeRow = validation.safeRow;

    if (currentDate === payload.date) {
      addRow(safeRow);
      onDataChange();
      const ok = await saveCurrentSheet();
      if (ok) {
        if (isCleanSlateMode) refreshCleanSlateTaskOptions();
        api.emitEvent('hud-entry-saved', { date: payload.date, timerId: safeRow.timerId });
        showToast('⚡ Quick log entry added');
      } else {
        api.emitEvent('hud-entry-failed', { error: lastSaveError || 'Failed to save timesheet', timerId: safeRow.timerId });
      }
    } else {
      if (!sheets[payload.date]) sheets[payload.date] = [];
      sheets[payload.date].push(safeRow);
      store.sheets = sheets;
      const ok = await flushSheetsToDisk();
      if (ok) {
        renderWeeklyCompletion();
        api.emitEvent('hud-entry-saved', { date: payload.date, timerId: safeRow.timerId });
        showToast('⚡ Quick log entry added');
      } else {
        api.emitEvent('hud-entry-failed', { error: lastSaveError || 'Failed to save timesheet', timerId: safeRow.timerId });
      }
    }
  });

  await api.setupIPCListeners(store, showToast);
}

// ---- Weekly completion helpers ----

// Compute total hours for a given date from sheets data
function getDayHours(dateStr) {
  const rows = sheets[dateStr] || [];
  let total = 0;
  rows.forEach(r => {
    total += r.hours || 0;
  });
  return total;
}

// Render the weekly completion banner in the footer
function renderWeeklyCompletion() {
  const container = document.getElementById('weeklyDays');
  const wrapper   = document.getElementById('weeklyCompletion');
  if (!container || !wrapper) return;

  const minHours  = settings.minHoursWarning ?? 7.5;

  // Get all weekday dates for the week containing currentDate (Mon-Fri)
  const weekdayDates = getWeekdayDates(currentDate);

  // Build chips for all 5 weekday dates
  const chips = [];

  weekdayDates.forEach(dateStr => {
    // For the currently active date, read from the DOM directly so chips update as hours are typed.
    // For other dates in the week, read from sheets.
    let hours;
    if (dateStr === currentDate) {
      hours = 0;
      document.querySelectorAll('#timesheetBody tr').forEach(tr => {
        hours += parseFloat(tr.querySelector('.hours-input')?.value) || 0;
      });
    } else {
      hours = getDayHours(dateStr);
    }
    const isComplete = hours >= minHours;

    const abbr = dayAbbr(dateStr);
    // Only turn green (completed class) if complete/filled out.
    // Otherwise keep it neutral (no completed or incomplete class).
    const isCurrent = dateStr === currentDate;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `weekly-day-chip${isComplete ? ' completed' : ''}${isCurrent ? ' is-current-day' : ''}`;
    chip.innerHTML = `<span>${abbr}</span><span class="chip-status"></span>`;
    chip.title = `${abbr} ${dateStr}: ${formatHours(hours)}h / ${formatHours(minHours)}h (Click to open)`;
    chip.setAttribute('aria-label', `${abbr} ${dateStr}, ${formatHours(hours)} of ${formatHours(minHours)} hours${isCurrent ? ', currently viewing' : ''}`);
    if (isCurrent) chip.setAttribute('aria-current', 'date');

    chip.addEventListener('click', () => {
      if (dateStr === currentDate) return;
      saveCurrentSheet();
      currentDate = dateStr;
      store.currentDate = currentDate;
      document.getElementById('selectedDate').value = currentDate;
      loadSheetForDate(currentDate);
      renderWeeklyCompletion();
    });

    chips.push(chip);
  });

  container.innerHTML = '';
  chips.forEach(c => container.appendChild(c));

  // Show the wrapper
  wrapper.classList.remove('hidden');
}

// ---- Theme ----
let currentActiveTheme = 'midnight';

function applyTheme(themeId, shouldSave = true) {
  if (!THEMES.find(t => t.id === themeId)) return;
  currentActiveTheme = themeId;

  const customSeedEnabled = Boolean(settings.customSeedEnabled);
  const customSeedColor = settings.customSeedColor || '#6750a4';
  const schemeMode = settings.schemeMode || 'auto';

  const m3Options = {
    customSeed: customSeedEnabled ? customSeedColor : null,
    seed: customSeedEnabled ? customSeedColor : undefined,
    schemeMode: schemeMode,
  };
  if (schemeMode === 'dark') m3Options.isDark = true;
  if (schemeMode === 'light') m3Options.isDark = false;

  if (typeof applyM3ThemeToDocument === 'function') {
    applyM3ThemeToDocument(themeId, m3Options, document);
  } else {
    document.body.className = `theme-${themeId}`;
  }

  // Broadcast theme update to secondary windows (Quick Capture HUD & Desktop Overlay)
  api.emitEvent('theme-updated', {
    themeId,
    customSeedEnabled,
    customSeedColor,
    schemeMode,
  }).catch(() => {});

  if (shouldSave) {
    const installedAt = settings.installedAt || Date.now();
    const W = Math.floor((Date.now() - installedAt) / (1000 * 3600 * 24 * 7));
    const K = THEMES.findIndex(t => t.id === themeId);
    let baseOffset = (K - W) % THEMES.length;
    if (baseOffset < 0) baseOffset += THEMES.length;

    settings.theme = themeId;
    settings.themeBaseOffset = baseOffset;
    if (!store.isEmergencyMode) {
      store.settings = settings;
      api.saveSettings(settings).catch(err => console.error('save_settings failed:', err));
    }
  }

  document.querySelectorAll('.theme-swatch').forEach(el => {
    const isActive = !customSeedEnabled && el.dataset.theme === themeId;
    el.classList.toggle('active', isActive);
    el.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });
}

function selectTheme(themeId) {
  if (store.isEmergencyMode) return;
  if (settings.customSeedEnabled) {
    settings.customSeedEnabled = false;
    const customSeedToggleEl = document.getElementById('settingCustomSeedToggle');
    if (customSeedToggleEl) customSeedToggleEl.checked = false;
  }
  applyTheme(themeId, true);
}

function renderThemeGrid() {
  const grid = document.getElementById('themeGrid');
  if (!grid) return;
  grid.innerHTML = '';
  const activeId = currentActiveTheme || settings.theme || 'midnight';
  const customSeedEnabled = Boolean(settings.customSeedEnabled);
  THEMES.forEach(theme => {
    const isActive = !customSeedEnabled && activeId === theme.id;
    const swatch = document.createElement('div');
    swatch.className = `theme-swatch${isActive ? ' active' : ''}${store.isEmergencyMode ? ' is-disabled-readonly' : ''}`;
    swatch.dataset.theme = theme.id;
    swatch.setAttribute('role', 'radio');
    swatch.setAttribute('aria-checked', isActive ? 'true' : 'false');
    swatch.setAttribute('aria-label', `${theme.name} theme`);
    swatch.setAttribute('tabindex', '0');
    if (store.isEmergencyMode) swatch.setAttribute('aria-disabled', 'true');
    swatch.addEventListener('click', () => selectTheme(theme.id));
    swatch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectTheme(theme.id);
      }
    });

    // Rich M3 3-tone HCT preview: Surface container base + Primary pill + Tertiary accent dot
    const preview = document.createElement('div');
    preview.className = 'swatch-preview';
    preview.style.setProperty('--swatch-bg', theme.colors[0]);

    // Primary tonal pill
    const primaryPill = document.createElement('div');
    primaryPill.className = 'swatch-primary-pill';
    primaryPill.title = 'Primary Tonal Accent';
    primaryPill.style.setProperty('--swatch-primary', theme.colors[1]);

    // Tertiary accent dot
    const tertiaryDot = document.createElement('div');
    tertiaryDot.className = 'swatch-tertiary-dot';
    tertiaryDot.title = 'Tertiary Accent Tone';
    tertiaryDot.style.setProperty('--swatch-tertiary', theme.colors[2]);

    preview.appendChild(primaryPill);
    preview.appendChild(tertiaryDot);

    const name = document.createElement('div');
    name.className = 'swatch-name';
    name.textContent = theme.name;

    swatch.appendChild(preview);
    swatch.appendChild(name);
    grid.appendChild(swatch);
  });
}

// ---- Settings ----
function applySettingsToUI() {
  document.getElementById('settingIncrement').value       = settings.hourIncrement   || 0.5;
  document.getElementById('settingMinHours').value        = settings.minHoursWarning ?? 7.5;
  document.getElementById('settingWarningTime').value     = settings.warningTime     || '16:30';
  document.getElementById('settingAutoStart').checked     = settings.autoStart ?? true;
  document.getElementById('settingOverlayPosition').value = settings.overlayPosition || 'top-right';
  const autoRotateEl = document.getElementById('settingAutoRotateTheme');
  if (autoRotateEl) autoRotateEl.checked = settings.autoRotateTheme !== false;
  const ft = settings.focusTimes || ['11:00', '14:00', '16:00'];
  document.getElementById('focusTime1').value = ft[0] || '11:00';
  document.getElementById('focusTime2').value = ft[1] || '14:00';
  document.getElementById('focusTime3').value = ft[2] || '16:00';
  const schemeModeEl = document.getElementById('settingSchemeMode');
  if (schemeModeEl) schemeModeEl.value = settings.schemeMode || 'auto';
  const customSeedToggleEl = document.getElementById('settingCustomSeedToggle');
  if (customSeedToggleEl) customSeedToggleEl.checked = Boolean(settings.customSeedEnabled);
  const customSeedColorEl = document.getElementById('settingCustomSeedColor');
  if (customSeedColorEl) customSeedColorEl.value = settings.customSeedColor || '#6750a4';
}

async function saveSettings() {
  if (store.isEmergencyMode) { showToast('⚠ Read-only mode — settings cannot be saved'); return; }

  settings.theme           = settings.theme || 'midnight';
  settings.hourIncrement   = parseFloat(document.getElementById('settingIncrement').value)   || 0.5;
  const parsedMinHours     = parseFloat(document.getElementById('settingMinHours').value);
  settings.minHoursWarning = !isNaN(parsedMinHours) ? Math.min(24, Math.max(0, parsedMinHours)) : 7.5;
  settings.warningTime     = document.getElementById('settingWarningTime').value             || '16:30';
  settings.overlayPosition = document.getElementById('settingOverlayPosition').value         || 'top-right';
  const autoRotateEl = document.getElementById('settingAutoRotateTheme');
  if (autoRotateEl) settings.autoRotateTheme = autoRotateEl.checked;
  settings.focusTimes      = [
    document.getElementById('focusTime1').value || '11:00',
    document.getElementById('focusTime2').value || '14:00',
    document.getElementById('focusTime3').value || '16:00',
  ];
  settings.autoStart = document.getElementById('settingAutoStart').checked;
  const schemeModeEl = document.getElementById('settingSchemeMode');
  if (schemeModeEl) settings.schemeMode = schemeModeEl.value;
  const customSeedToggleEl = document.getElementById('settingCustomSeedToggle');
  if (customSeedToggleEl) settings.customSeedEnabled = customSeedToggleEl.checked;
  const customSeedColorEl = document.getElementById('settingCustomSeedColor');
  if (customSeedColorEl) settings.customSeedColor = customSeedColorEl.value;
  settings.projectMode = document.getElementById('settingProjectMode').checked;
  projectMode = settings.projectMode;
  document.getElementById('projectModeToggle').checked = projectMode;
  applyProjectMode();

  settings.detailedMode = document.getElementById('settingDetailedMode').checked;
  detailedMode = settings.detailedMode;
  document.getElementById('detailedModeToggle').checked = detailedMode;
  applyDetailedMode();

  store.settings = settings;
  try {
    await api.saveSettings(settings);
    // FUNC-02: Preserve/recompute active rotated theme instead of reverting to stale settings.theme
    const activeTheme = computeRotatedThemeId(THEMES, settings);
    applyTheme(activeTheme, false);
    showToast('Settings saved ✓');
  } catch (err) {
    console.error('save_settings failed:', err);
    showToast(`⚠ Failed to save settings: ${err}`, 5000);
    return;
  }
  checkHoursWarning();
  renderWeeklyCompletion();
}

function syncProjectModeFromSettings() {
  projectMode = document.getElementById('settingProjectMode').checked;
  document.getElementById('projectModeToggle').checked = projectMode;
  applyProjectMode();
}

// ---- View switching ----
function switchView(viewId) {
  if (!['timesheet', 'timesheets-view', 'settings'].includes(viewId)) return;
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`view-${viewId}`).classList.add('active');
  document.querySelector(`[data-view="${viewId}"]`).classList.add('active');
  if (viewId === 'settings') renderThemeGrid();
  if (viewId === 'timesheet') renderWeeklyCompletion();
  if (viewId === 'timesheets-view') initDateRangeViewer();
}

// ---- Project Mode ----
function toggleProjectMode() {
  projectMode = document.getElementById('projectModeToggle').checked;
  document.getElementById('settingProjectMode').checked = projectMode;
  settings.projectMode = projectMode;
  applyProjectMode();
  if (!store.isEmergencyMode) api.saveSettings(settings).catch(err => console.error('save_settings failed:', err));
}

function applyProjectMode() {
  store.projectMode = projectMode;
  const timerCol = document.getElementById('timerColHeader');
  document.querySelectorAll('.timer-col-cell').forEach(c =>
    c.classList.toggle('hidden', !projectMode)
  );
  timerCol.classList.toggle('hidden', !projectMode);
}

function toggleDetailedMode() {
  detailedMode = document.getElementById('detailedModeToggle').checked;
  document.getElementById('settingDetailedMode').checked = detailedMode;
  settings.detailedMode = detailedMode;
  applyDetailedMode();
  if (!store.isEmergencyMode) api.saveSettings(settings).catch(err => console.error('save_settings failed:', err));
}

function applyDetailedMode() {
  store.detailedMode = detailedMode;
  document.getElementById('detailedColHeader').classList.toggle('hidden', !detailedMode);
  document.getElementById('descColHeader').classList.toggle('hidden', !detailedMode);
  document.querySelectorAll('.ticket-col-cell').forEach(c => c.classList.toggle('hidden', !detailedMode));
  document.querySelectorAll('.desc-col-cell').forEach(c => c.classList.toggle('hidden', !detailedMode));
}

function syncDetailedModeFromSettings() {
  detailedMode = document.getElementById('settingDetailedMode').checked;
  document.getElementById('detailedModeToggle').checked = detailedMode;
  applyDetailedMode();
}

let lastModalTriggerEl = null;

function restoreModalFocus() {
  if (lastModalTriggerEl && typeof lastModalTriggerEl.focus === 'function' && document.contains(lastModalTriggerEl)) {
    lastModalTriggerEl.focus();
  }
  lastModalTriggerEl = null;
}

function trapModalTabKey(e, modalEl) {
  if (e.key !== 'Tab' || !modalEl) return;
  const focusables = Array.from(
    modalEl.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  ).filter(el => el.offsetParent !== null);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
      e.preventDefault();
      last.focus();
    }
  } else if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
    e.preventDefault();
    first.focus();
  }
}

function openDescModal(timerId) {
  const tr = document.querySelector(`tr[data-timer-id="${timerId}"]`);
  if (!tr) return;
  lastModalTriggerEl = document.activeElement;
  activeDescTimerId = timerId;
  const btn = tr.querySelector('.desc-btn');
  const desc = btn?.dataset.desc || '';
  const textarea = document.getElementById('descModalTextarea');
  textarea.readOnly = false;
  textarea.value = desc;
  document.getElementById('descModal').classList.remove('hidden');
  setTimeout(() => textarea.focus(), 50);
}

function closeDescModal(e) {
  if (e && e.target !== document.getElementById('descModal')) return;
  saveDescModal();
  document.getElementById('descModal').classList.add('hidden');
  activeDescTimerId = null;
  restoreModalFocus();
}

function saveDescModal() {
  if (!activeDescTimerId) return;
  const tr = document.querySelector(`tr[data-timer-id="${activeDescTimerId}"]`);
  if (!tr) return;
  const text = document.getElementById('descModalTextarea').value;
  const btn = tr.querySelector('.desc-btn');
  if (btn) {
    btn.dataset.desc = text;
    btn.textContent = text.length > 0 ? '📝' : '＋';
    btn.classList.toggle('has-desc', text.length > 0);
    btn.title = text.length > 0 ? 'Edit description' : 'Add description';
  }
  saveCurrentSheet();
}

function copyDescription() {
  const text = document.getElementById('descModalTextarea').value;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.getElementById('descCopyBtn');
    btn.textContent = '✓ Copied';
    setTimeout(() => { btn.textContent = '⧉ Copy'; }, 1500);
  }).catch(() => {
    showToast('⚠ Failed to copy description to clipboard');
  });
}

// ---- Sheet management ----
function updateTimesheetViewHeader(date) {
  const titleEl = document.getElementById('timesheetViewTitle');
  const jumpBtn = document.getElementById('jumpTodayBtn');
  const isToday = date === getTodayString();
  if (titleEl) {
    if (isToday) {
      titleEl.textContent = "Today's Log";
    } else {
      const d = new Date(`${date}T12:00:00`);
      titleEl.textContent = isNaN(d.getTime())
        ? date
        : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    }
  }
  if (jumpBtn) {
    jumpBtn.classList.toggle('hidden', isToday);
  }
}

function loadSheetForDate(date) {
  updateTimesheetViewHeader(date);
  document.getElementById('timesheetBody').innerHTML = '';
  // FUNC-07: Reset bulk selection bar when switching dates
  const selectAllCheck = document.getElementById('selectAllCheck');
  if (selectAllCheck) {
    selectAllCheck.checked = false;
    selectAllCheck.indeterminate = false;
  }
  document.getElementById('selectionActions')?.classList.add('hidden');
  const rows = sheets[date] || [];
  if (rows.length === 0) addRow();
  else rows.forEach(r => addRow(r));
  updateTotals();
  checkHoursWarning();
  restoreTimers();
}

let isSaving = false;
let savePending = false;
let pendingSaveWaiters = [];
let lastSaveError = null;

async function flushSheetsToDisk() {
  if (store.isEmergencyMode) {
    lastSaveError = 'Read-only mode';
    return false;
  }

  if (isSaving) {
    savePending = true;
    return new Promise(resolve => {
      pendingSaveWaiters.push(resolve);
    });
  }

  isSaving = true;
  let ok = false;
  try {
    do {
      savePending = false;
      await api.saveSheets(sheets);
      ok = true;
      lastSaveError = null;
    } while (savePending && !store.isEmergencyMode);
  } catch (err) {
    ok = false;
    lastSaveError = typeof err === 'string' ? err : (err?.message || String(err));
    console.error('save_sheets failed:', err);
    showToast(`⚠ Save failed: ${lastSaveError}`, 5000);
    if (lastSaveError.includes('WRITE_BLOCKED_EMERGENCY_MODE')) {
      let parsedReason = lastSaveError;
      try {
        const parsed = JSON.parse(lastSaveError);
        if (parsed?.message) parsedReason = parsed.message;
      } catch { /* raw string fallback */ }
      const isCorruption = parsedReason.toLowerCase().includes('corrupted') || parsedReason.toLowerCase().includes('unreadable');
      enterEmergencyMode(isCorruption
        ? { code: 'WRITE_PROTECTED', reason: parsedReason }
        : { encryptedDataExists: true, reason: parsedReason });
    }
  } finally {
    isSaving = false;
    const waiters = pendingSaveWaiters.splice(0);
    waiters.forEach(resolve => resolve(ok));
  }
  return ok;
}

async function saveCurrentSheet() {
  if (store.isEmergencyMode) return false;
  sheets[currentDate] = collectRows();
  store.sheets = sheets;
  return await flushSheetsToDisk();
}

function collectRows() {
  const rows = [];
  document.querySelectorAll('#timesheetBody tr').forEach(tr => {
    let hours = parseFloat(tr.querySelector('.hours-input')?.value) || 0;
    hours = Math.max(0, Math.min(24, hours));
    
    const task = tr.querySelector('.task-input')?.value || '';
    const ticketNum = tr.querySelector('.ticket-input')?.value || '';
    const description = tr.querySelector('.desc-btn')?.dataset.desc || '';
    const timerId = tr.dataset.timerId;
    const hasActiveOrPausedTimer = Boolean(
      timerId && timers[timerId] && (timers[timerId].running || timers[timerId].elapsed > 0)
    );
    
    // Skip entirely blank rows unless a timer is active/paused on this row
    if (hours === 0 && !task.trim() && !ticketNum.trim() && !description.trim() && !hasActiveOrPausedTimer) {
      return;
    }
    
    rows.push({
      timerId,
      task,
      hours,
      ot:          tr.querySelector('.ot-toggle')?.classList.contains('active') || false,
      ticketNum,
      description,
    });
  });
  return rows;
}

// ---- Row management ----
function addRow(data = null, insertAfterEl = null) {
  const timerId = data?.timerId || generateId();
  const tbody   = document.getElementById('timesheetBody');
  const tr      = document.createElement('tr');

  tr.dataset.timerId = timerId;
  tr.className = 'row-new';

  const task        = data?.task        || '';
  const hours       = data?.hours       || 0;
  const ot          = data?.ot          || false;
  const otActive    = ot ? ' active' : '';
  const ticketNum   = data?.ticketNum   || '';
  const description = data?.description || '';
  const hasDesc     = description.length > 0;

  // ── col-select ──
  const tdSelect = document.createElement('td');
  tdSelect.className = 'col-select';
  const rowCheckbox = document.createElement('input');
  rowCheckbox.type = 'checkbox';
  rowCheckbox.className = 'row-checkbox';
  rowCheckbox.setAttribute('aria-label', 'Select row');
  rowCheckbox.addEventListener('change', () => onRowCheck(rowCheckbox));
  tdSelect.appendChild(rowCheckbox);
  tr.appendChild(tdSelect);

  // ── col-task ──
  const tdTask = document.createElement('td');
  tdTask.className = 'col-task';
  const taskInput = document.createElement('input');
  taskInput.type = 'text';
  taskInput.className = 'task-input';
  taskInput.placeholder = 'Describe your work…';
  taskInput.value = task;
  taskInput.setAttribute('aria-label', 'Task description');
  taskInput.addEventListener('input', () => onDataChangeDebounced());
  taskInput.addEventListener('blur', () => saveCurrentSheet());
  tdTask.appendChild(taskInput);
  tr.appendChild(tdTask);

  // ── col-hours ──
  const tdHours = document.createElement('td');
  tdHours.className = 'col-hours';
  const stepper = document.createElement('div');
  stepper.className = 'hours-stepper';
  stepper.setAttribute('role', 'group');
  stepper.setAttribute('aria-label', 'Hours');
  const btnMinus = document.createElement('button');
  btnMinus.className = 'stepper-btn';
  btnMinus.setAttribute('aria-label', 'Decrease hours');
  btnMinus.textContent = '−';
  btnMinus.addEventListener('click', () => stepHours(timerId, -1));
  const hoursInput = document.createElement('input');
  hoursInput.type = 'number';
  hoursInput.className = 'hours-input';
  hoursInput.value = hours;
  hoursInput.min = 0;
  hoursInput.max = 24;
  hoursInput.step = settings.hourIncrement || 0.5;
  hoursInput.setAttribute('aria-label', 'Hours worked');
  hoursInput.addEventListener('input', () => onDataChangeDebounced());
  hoursInput.addEventListener('blur', () => {
    let clamped = parseFloat(hoursInput.value) || 0;
    clamped = Math.min(24, Math.max(0, clamped));
    hoursInput.value = clamped;
    onDataChange();
    saveCurrentSheet();
  });
  const btnPlus = document.createElement('button');
  btnPlus.className = 'stepper-btn';
  btnPlus.setAttribute('aria-label', 'Increase hours');
  btnPlus.textContent = '+';
  btnPlus.addEventListener('click', () => stepHours(timerId, 1));
  stepper.appendChild(btnMinus);
  stepper.appendChild(hoursInput);
  stepper.appendChild(btnPlus);
  tdHours.appendChild(stepper);
  tr.appendChild(tdHours);

  // ── col-detailed (ticket) ──
  const tdTicket = document.createElement('td');
  tdTicket.className = 'col-detailed ticket-col-cell' + (detailedMode ? '' : ' hidden');
  const ticketInput = document.createElement('input');
  ticketInput.type = 'text';
  ticketInput.className = 'ticket-input';
  ticketInput.placeholder = 'e.g. 12345';
  ticketInput.value = ticketNum;
  ticketInput.maxLength = 25;
  ticketInput.setAttribute('aria-label', 'Ticket number');
  const validateTicket = (input) => {
    const { isValid } = parseTicketNum(input.value);
    input.classList.toggle('ticket-invalid', !isValid);
  };
  validateTicket(ticketInput);
  ticketInput.addEventListener('input', () => {
    validateTicket(ticketInput);
    onDataChangeDebounced();
  });
  ticketInput.addEventListener('blur', () => saveCurrentSheet());
  tdTicket.appendChild(ticketInput);
  tr.appendChild(tdTicket);

  // ── col-desc ──
  const tdDesc = document.createElement('td');
  tdDesc.className = 'col-desc desc-col-cell' + (detailedMode ? '' : ' hidden');
  const descBtn = document.createElement('button');
  descBtn.className = 'desc-btn' + (hasDesc ? ' has-desc' : '');
  descBtn.dataset.desc = description;
  descBtn.dataset.timerId = timerId;
  descBtn.setAttribute('aria-label', 'Open description');
  descBtn.title = hasDesc ? 'Edit description' : 'Add description';
  descBtn.textContent = hasDesc ? '📝' : '＋';
  descBtn.addEventListener('click', () => openDescModal(timerId));
  tdDesc.appendChild(descBtn);
  tr.appendChild(tdDesc);

  // ── col-timer ──
  const tdTimer = document.createElement('td');
  tdTimer.className = 'col-timer timer-col-cell' + (projectMode ? '' : ' hidden');
  const timerCell = document.createElement('div');
  timerCell.className = 'timer-cell';
  const timerBtn = document.createElement('button');
  timerBtn.className = 'timer-btn';
  timerBtn.dataset.timerId = timerId;
  timerBtn.setAttribute('aria-label', 'Start timer');
  timerBtn.addEventListener('click', () => toggleTimer(timerId));
  const timerDot = document.createElement('span');
  timerDot.className = 'timer-dot';
  timerDot.setAttribute('aria-hidden', 'true');
  const timerDisplay = document.createElement('span');
  timerDisplay.className = 'timer-display';
  timerDisplay.id = `timer-display-${timerId}`;
  timerDisplay.textContent = '00:00:00';
  timerBtn.appendChild(timerDot);
  timerBtn.appendChild(timerDisplay);
  const timerStopBtn = document.createElement('button');
  timerStopBtn.className = 'timer-stop-btn hidden';
  timerStopBtn.id = `timer-stop-${timerId}`;
  timerStopBtn.setAttribute('aria-label', 'Stop timer and log hours');
  timerStopBtn.title = 'Stop & add hours';
  timerStopBtn.textContent = '■';
  timerStopBtn.addEventListener('click', () => stopTimer(timerId));
  timerCell.appendChild(timerBtn);
  timerCell.appendChild(timerStopBtn);
  tdTimer.appendChild(timerCell);
  tr.appendChild(tdTimer);

  // ── col-ot ──
  const tdOt = document.createElement('td');
  tdOt.className = 'col-ot';
  const otBtn = document.createElement('button');
  otBtn.className = 'ot-toggle' + (ot ? ' active' : '');
  otBtn.setAttribute('role', 'switch');
  otBtn.setAttribute('aria-checked', ot);
  otBtn.setAttribute('aria-label', 'Overtime');
  otBtn.title = 'Toggle Overtime';
  otBtn.textContent = 'OT';
  otBtn.addEventListener('click', () => toggleOT(otBtn, timerId));
  tdOt.appendChild(otBtn);
  tr.appendChild(tdOt);

  // ── col-actions ──
  const tdActions = document.createElement('td');
  tdActions.className = 'col-actions';
  const menuWrap = document.createElement('div');
  menuWrap.className = 'row-menu-wrap';
  const menuBtn = document.createElement('button');
  menuBtn.className = 'row-menu-btn';
  menuBtn.setAttribute('aria-label', 'Row actions');
  menuBtn.textContent = '⋮';
  menuBtn.addEventListener('click', (e) => openRowMenu(e, timerId));
  const dropdown = document.createElement('div');
  dropdown.className = 'row-dropdown';
  dropdown.id = `row-menu-${timerId}`;
  const dupItem = document.createElement('button');
  dupItem.className = 'row-dropdown-item';
  dupItem.textContent = '⧉ Duplicate';
  dupItem.addEventListener('click', () => { duplicateRow(timerId); closeAllMenus(); });
  const delItem = document.createElement('button');
  delItem.className = 'row-dropdown-item danger';
  delItem.textContent = '🗑 Delete';
  delItem.addEventListener('click', () => { deleteRow(timerId); closeAllMenus(); });
  dropdown.appendChild(dupItem);
  dropdown.appendChild(delItem);
  menuWrap.appendChild(menuBtn);
  menuWrap.appendChild(dropdown);
  tdActions.appendChild(menuWrap);
  tr.appendChild(tdActions);

  if (ot) tr.classList.add('ot-row');
  if (insertAfterEl) insertAfterEl.after(tr);
  else tbody.appendChild(tr);

  if (timers[timerId]) updateTimerDisplay(timerId);
  if (store.isEmergencyMode) {
    tr.querySelectorAll('input, button').forEach(el => {
      el.disabled = true;
      el.title = 'Read-only: keychain unavailable or data write-protected';
    });
  }
  return tr;
}



function onDataChangeDebounced() {
  clearTimeout(dataChangeTimer);
  dataChangeTimer = setTimeout(() => { updateTotals(); checkHoursWarning(); renderWeeklyCompletion(); }, 150);
}
function onDataChange() { updateTotals(); checkHoursWarning(); renderWeeklyCompletion(); }

function stepHours(timerId, dir) {
  const tr = document.querySelector(`[data-timer-id="${timerId}"]`)?.closest('tr');
  if (!tr) return;
  const input = tr.querySelector('.hours-input');
  const rawInc = parseFloat(settings.hourIncrement);
  const inc    = (!isNaN(rawInc) && rawInc > 0) ? rawInc : 0.5;
  let val      = parseFloat(input.value) || 0;
  val = Math.min(24, Math.max(0, Math.round((val + dir * inc) / inc) * inc));
  val = Math.round(val * 100) / 100;
  input.value = parseFloat(val.toFixed(2));
  onDataChange();
  saveCurrentSheet();
}

function toggleOT(btn, timerId) {
  const isActive = btn.classList.toggle('active');
  btn.setAttribute('aria-checked', isActive);
  const tr = btn.closest('tr');
  if (tr) tr.classList.toggle('ot-row', isActive);
  onDataChange();
  saveCurrentSheet();
}

// ---- Totals ----
function updateTotals() {
  let regular = 0, overtime = 0;
  document.querySelectorAll('#timesheetBody tr').forEach(tr => {
    const hours = Math.round((parseFloat(tr.querySelector('.hours-input')?.value) || 0) * 100) / 100;
    const ot    = tr.querySelector('.ot-toggle')?.classList.contains('active');
    if (ot) overtime += hours;
    else    regular  += hours;
  });
  regular  = Math.round(regular * 100) / 100;
  overtime = Math.round(overtime * 100) / 100;
  const total = Math.round((regular + overtime) * 100) / 100;
  document.getElementById('regularHours').textContent      = formatHours(regular) + 'h';
  document.getElementById('overtimeHours').textContent     = formatHours(overtime) + 'h';
  document.getElementById('footerTotal').textContent       = formatHours(total) + 'h';
  return total;
}

// ---- Selection & Delete ---- (unchanged)
function toggleSelectAll(checkbox) {
  document.querySelectorAll('#timesheetBody .row-checkbox').forEach(cb => {
    cb.checked = checkbox.checked;
    cb.closest('tr')?.classList.toggle('selected', checkbox.checked);
  });
  updateSelectionBar();
}

function onRowCheck(checkbox) {
  checkbox.closest('tr')?.classList.toggle('selected', checkbox.checked);
  const all     = document.querySelectorAll('#timesheetBody .row-checkbox');
  const checked = document.querySelectorAll('#timesheetBody .row-checkbox:checked');
  const selectAllCheck = document.getElementById('selectAllCheck');
  selectAllCheck.indeterminate = checked.length > 0 && checked.length < all.length;
  selectAllCheck.checked = checked.length === all.length && all.length > 0;
  updateSelectionBar();
}

function updateSelectionBar() {
  const checked = document.querySelectorAll('#timesheetBody .row-checkbox:checked');
  const total   = document.querySelectorAll('#timesheetBody .row-checkbox');
  const bar     = document.getElementById('selectionActions');
  const countEl = document.getElementById('selectionCount');
  const deleteBtn = document.getElementById('deleteSelectedBtn');
  if (checked.length === 0) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  const isAll = checked.length === total.length;
  countEl.textContent   = isAll ? `All ${checked.length} selected` : `${checked.length} selected`;
  deleteBtn.textContent = isAll ? `🗑 Delete All (${checked.length})` : `🗑 Delete (${checked.length})`;
}

function extractRowSnapshot(tr) {
  return {
    timerId:     tr.dataset.timerId,
    task:        tr.querySelector('.task-input')?.value || '',
    hours:       parseFloat(tr.querySelector('.hours-input')?.value) || 0,
    ot:          tr.querySelector('.ot-toggle')?.classList.contains('active') || false,
    ticketNum:   tr.querySelector('.ticket-input')?.value || '',
    description: tr.querySelector('.desc-btn')?.dataset.desc || '',
  };
}

function restoreDeletedRows(targetDate, snapshots) {
  if (!snapshots || snapshots.length === 0 || store.isEmergencyMode) return;
  if (currentDate !== targetDate) {
    const existing = Array.isArray(sheets[targetDate]) ? [...sheets[targetDate]] : [];
    snapshots.forEach(({ index, data }) => {
      const insertAt = Math.min(index, existing.length);
      existing.splice(insertAt, 0, data);
    });
    sheets[targetDate] = existing;
    store.sheets = sheets;
    flushSheetsToDisk();
    renderWeeklyCompletion();
    showToast(`Restored ${snapshots.length} row${snapshots.length > 1 ? 's' : ''}`);
    return;
  }

  const tbody = document.getElementById('timesheetBody');
  // Remove auto-created empty placeholder row if it was the only row left
  const existingRows = Array.from(tbody.querySelectorAll('tr'));
  if (existingRows.length === 1) {
    const only = existingRows[0];
    const snap = extractRowSnapshot(only);
    if (!snap.task.trim() && snap.hours === 0 && !snap.ticketNum.trim() && !snap.description.trim()) {
      only.remove();
    }
  }

  snapshots.forEach(({ index, data }) => {
    const currentRows = Array.from(tbody.querySelectorAll('tr'));
    const insertAfter = index > 0 ? currentRows[Math.min(index - 1, currentRows.length - 1)] : null;
    if (index === 0 && currentRows.length > 0) {
      addRow(data);
      const newlyAdded = tbody.lastElementChild;
      if (newlyAdded && newlyAdded !== currentRows[0]) {
        tbody.insertBefore(newlyAdded, currentRows[0]);
      }
    } else {
      addRow(data, insertAfter);
    }
  });
  onDataChange();
  saveCurrentSheet();
  showToast(`Restored ${snapshots.length} row${snapshots.length > 1 ? 's' : ''}`);
}

function deleteCheckedRows() {
  const allRows = Array.from(document.querySelectorAll('#timesheetBody tr'));
  const deletedSnapshots = [];
  allRows.forEach((tr, index) => {
    const cb = tr.querySelector('.row-checkbox');
    if (cb && cb.checked) {
      deletedSnapshots.push({ index, data: extractRowSnapshot(tr) });
      const tid = tr.dataset.timerId;
      if (tid) stopTimer(tid, true);
      tr.remove();
    }
  });
  const selectAllCheck = document.getElementById('selectAllCheck');
  selectAllCheck.checked = false;
  selectAllCheck.indeterminate = false;
  document.getElementById('selectionActions').classList.add('hidden');
  if (document.querySelectorAll('#timesheetBody tr').length === 0) {
    addRow();
  }
  onDataChange();
  saveCurrentSheet();
  if (deletedSnapshots.length > 0) {
    const targetDate = currentDate;
    showToast(
      `Deleted ${deletedSnapshots.length} row${deletedSnapshots.length > 1 ? 's' : ''}`,
      5000,
      { actionLabel: 'Undo', onAction: () => restoreDeletedRows(targetDate, deletedSnapshots) }
    );
  }
}

// ---- Row context menu ----
function openRowMenu(e, timerId) {
  e.stopPropagation();
  const menu = document.getElementById(`row-menu-${timerId}`);
  const btn  = e.currentTarget;
  const isOpen = menu.classList.contains('open');
  closeAllMenus();
  if (!isOpen) {
    const container = document.querySelector('.table-container');
    if (container) {
      const btnRect = btn.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const shouldFlipUp = btnRect.bottom + 100 > containerRect.bottom && btnRect.top - 100 > containerRect.top;
      menu.classList.toggle('open-upward', shouldFlipUp);
    }
    menu.classList.add('open');
    btn.classList.add('open');
  }
}
function closeAllMenus() {
  document.querySelectorAll('.row-dropdown.open').forEach(m => {
    m.classList.remove('open');
    m.classList.remove('open-upward');
  });
  document.querySelectorAll('.row-menu-btn.open').forEach(b => b.classList.remove('open'));
}
function deleteRow(timerId) {
  const tr = document.querySelector(`tr[data-timer-id="${timerId}"]`);
  if (!tr) return;
  const allRows = Array.from(document.querySelectorAll('#timesheetBody tr'));
  const index = allRows.indexOf(tr);
  const snapshot = extractRowSnapshot(tr);
  const targetDate = currentDate;
  stopTimer(timerId, true);
  tr.remove();
  // FUNC-07: Sync selection bar & ensure at least one blank row remains
  const remaining = document.querySelectorAll('#timesheetBody .row-checkbox');
  const checked = document.querySelectorAll('#timesheetBody .row-checkbox:checked');
  const selectAllCheck = document.getElementById('selectAllCheck');
  if (selectAllCheck) {
    selectAllCheck.indeterminate = checked.length > 0 && checked.length < remaining.length;
    selectAllCheck.checked = checked.length === remaining.length && remaining.length > 0;
  }
  updateSelectionBar();
  if (document.querySelectorAll('#timesheetBody tr').length === 0) {
    addRow();
  }
  onDataChange();
  saveCurrentSheet();
  showToast('Row deleted', 5000, {
    actionLabel: 'Undo',
    onAction: () => restoreDeletedRows(targetDate, [{ index: Math.max(0, index), data: snapshot }]),
  });
}
function duplicateRow(timerId) {
  const tr = document.querySelector(`tr[data-timer-id="${timerId}"]`);
  if (!tr) return;
  const data = {
    task:        tr.querySelector('.task-input')?.value || '',
    hours:       parseFloat(tr.querySelector('.hours-input')?.value) || 0,
    ot:          tr.querySelector('.ot-toggle')?.classList.contains('active') || false,
    ticketNum:   tr.querySelector('.ticket-input')?.value || '',
    description: tr.querySelector('.desc-btn')?.dataset.desc || '',
  };
  addRow(data, tr);
  onDataChange();
  saveCurrentSheet();
}

// ---- Live Desktop Overlay Timer Sync (DOC-01 Option A) ----
let lastOverlayTimerKey = '';

function formatElapsedForOverlay(secs) {
  const safe = Math.max(0, Math.floor(Number(secs) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function buildOverlayTimerSnapshot() {
  // 1. Running Pomodoro takes top priority
  if (pomodoroState && pomodoroState.running) {
    const remaining = timersModule.getPomodoroRemainingSecs(pomodoroState);
    const modeMap = {
      work: { mode: 'pomodoro-work', label: 'FOCUS' },
      shortBreak: { mode: 'pomodoro-short', label: 'SHORT BREAK' },
      longBreak: { mode: 'pomodoro-long', label: 'LONG BREAK' },
    };
    const meta = modeMap[pomodoroState.phase] || modeMap.work;
    return {
      active: true,
      running: true,
      mode: meta.mode,
      label: meta.label,
      timeStr: timersModule.formatPomodoroTime(remaining),
    };
  }

  // 2. Active running row timer
  const entries = Object.entries(timers || {});
  for (const [id, t] of entries) {
    if (id === '__pomodoro' || !t || !t.running) continue;
    const elapsed = (t.elapsed || 0) + Math.floor((Date.now() - (t.startedAt || Date.now())) / 1000);
    return {
      active: true,
      running: true,
      mode: 'timer',
      label: 'TIMER',
      timeStr: formatElapsedForOverlay(elapsed),
    };
  }

  // 3. Paused Pomodoro mid-session
  if (pomodoroState) {
    const remaining = timersModule.getPomodoroRemainingSecs(pomodoroState);
    if (remaining > 0 && remaining < pomodoroState.durationSecs) {
      const modeMap = {
        work: { mode: 'pomodoro-work', label: 'PAUSED' },
        shortBreak: { mode: 'pomodoro-short', label: 'BREAK PAUSED' },
        longBreak: { mode: 'pomodoro-long', label: 'BREAK PAUSED' },
      };
      const meta = modeMap[pomodoroState.phase] || modeMap.work;
      return {
        active: true,
        running: false,
        mode: meta.mode,
        label: meta.label,
        timeStr: timersModule.formatPomodoroTime(remaining),
      };
    }
  }

  // 4. Idle — collapse overlay back to 36×36 dock icon
  return {
    active: false,
    running: false,
    mode: 'idle',
    label: '',
    timeStr: '',
  };
}

function syncOverlayTimerState() {
  const payload = buildOverlayTimerSnapshot();
  const key = `${payload.active}|${payload.running}|${payload.mode}|${payload.label}|${payload.timeStr}`;
  if (key === lastOverlayTimerKey) return;
  lastOverlayTimerKey = key;
  api.updateOverlayTimer(payload).catch(() => {});
}

// ---- Timers (decoupled via timers.js) ----
function toggleTimer(timerId) {
  timersModule.toggleTimer(timerId, store, () => syncOverlayTimerState());
  syncOverlayTimerState();
}

function stopTimer(timerId, silent = false) {
  timersModule.stopTimer(timerId, silent, store, { onDataChange, saveCurrentSheet });
  syncOverlayTimerState();
}

function updateTimerDisplay(timerId) {
  timersModule.updateTimerDisplay(timerId, store, () => syncOverlayTimerState());
}

let cleanSlateActiveTimerId = 'new';
let cleanSlateCustomPrefix = null; // Preserves custom [Tag] prefixes not in the 5-item dropdown
let cleanSlateTaskSyncTimer = null;
let pomodoroState = timersModule.createPomodoroState({}, getTodayString());
let pomodoroIntervalId = null;

function persistPomodoroState() {
  if (store.isEmergencyMode) return;
  const serialized = timersModule.serializePomodoroState(pomodoroState, getTodayString());
  if (!serialized) return;
  timers.__pomodoro = serialized;
  store.timers = timers;
  api.saveTimers(timers).catch(err => console.error('save_timers (pomodoro) failed:', err));
}

function getPomodoroConfigFromSettings() {
  return {
    workMinutes: settings.pomoWorkMinutes ?? 25,
    shortBreakMinutes: settings.pomoShortBreakMinutes ?? 5,
    longBreakMinutes: settings.pomoLongBreakMinutes ?? 15,
    sessionsBeforeLongBreak: settings.pomoSessionsBeforeLongBreak ?? 4,
    autoStartBreaks: settings.pomoAutoStartBreaks ?? false,
    autoStartWork: settings.pomoAutoStartWork ?? false,
    autoLogWork: settings.pomoAutoLogWork !== undefined ? settings.pomoAutoLogWork : true,
    soundEnabled: settings.pomoSoundEnabled !== undefined ? settings.pomoSoundEnabled : true,
  };
}

function initPomodoroFromSettings() {
  const cfg = getPomodoroConfigFromSettings();
  const today = getTodayString();
  if (timers && timers.__pomodoro) {
    pomodoroState = timersModule.hydratePomodoroState(timers.__pomodoro, cfg, today, Date.now());
  } else {
    pomodoroState = timersModule.createPomodoroState(cfg, today);
  }
  syncPomodoroConfigInputsFromState();
  if (pomodoroState.running) {
    startPomodoroTicker();
  }
  renderPomodoroUI();
}

function syncPomodoroConfigInputsFromState() {
  const cfg = pomodoroState.config;
  const workEl = document.getElementById('pomoWorkMinsInput');
  const shortEl = document.getElementById('pomoShortBreakMinsInput');
  const longEl = document.getElementById('pomoLongBreakMinsInput');
  const cyclesEl = document.getElementById('pomoCyclesInput');
  const autoBreaksEl = document.getElementById('pomoAutoStartBreaks');
  const autoWorkEl = document.getElementById('pomoAutoStartWork');
  const autoLogEl = document.getElementById('pomoAutoLogWork');
  const soundEl = document.getElementById('pomoSoundEnabled');

  if (workEl) workEl.value = cfg.workMinutes;
  if (shortEl) shortEl.value = cfg.shortBreakMinutes;
  if (longEl) longEl.value = cfg.longBreakMinutes;
  if (cyclesEl) cyclesEl.value = cfg.sessionsBeforeLongBreak;
  if (autoBreaksEl) autoBreaksEl.checked = cfg.autoStartBreaks;
  if (autoWorkEl) autoWorkEl.checked = cfg.autoStartWork;
  if (autoLogEl) autoLogEl.checked = cfg.autoLogWork;
  if (soundEl) soundEl.checked = cfg.soundEnabled;

  document.querySelectorAll('.pomo-preset-chip').forEach(chip => {
    const preset = timersModule.POMODORO_PRESETS[chip.dataset.pomoPreset];
    const isMatch = preset &&
      preset.workMinutes === cfg.workMinutes &&
      preset.shortBreakMinutes === cfg.shortBreakMinutes &&
      preset.longBreakMinutes === cfg.longBreakMinutes &&
      preset.sessionsBeforeLongBreak === cfg.sessionsBeforeLongBreak;
    chip.classList.toggle('active', Boolean(isMatch));
  });
}

function persistPomodoroConfigToSettings() {
  const cfg = pomodoroState.config;
  settings.pomoWorkMinutes = cfg.workMinutes;
  settings.pomoShortBreakMinutes = cfg.shortBreakMinutes;
  settings.pomoLongBreakMinutes = cfg.longBreakMinutes;
  settings.pomoSessionsBeforeLongBreak = cfg.sessionsBeforeLongBreak;
  settings.pomoAutoStartBreaks = cfg.autoStartBreaks;
  settings.pomoAutoStartWork = cfg.autoStartWork;
  settings.pomoAutoLogWork = cfg.autoLogWork;
  settings.pomoSoundEnabled = cfg.soundEnabled;

  if (!store.isEmergencyMode) {
    store.settings = settings;
    api.saveSettings(settings).catch(err => console.error('save_settings failed:', err));
  }
}

function togglePomodoroConfigPanel() {
  const panel = document.getElementById('pomoConfigPanel');
  const btn = document.getElementById('pomoConfigToggleBtn');
  if (!panel) return;
  const isHidden = panel.classList.toggle('hidden');
  btn?.classList.toggle('active', !isHidden);
}

function applyPomodoroPreset(presetId) {
  const preset = timersModule.POMODORO_PRESETS[presetId];
  if (!preset) return;
  timersModule.updatePomodoroConfig(pomodoroState, {
    workMinutes: preset.workMinutes,
    shortBreakMinutes: preset.shortBreakMinutes,
    longBreakMinutes: preset.longBreakMinutes,
    sessionsBeforeLongBreak: preset.sessionsBeforeLongBreak,
  });
  syncPomodoroConfigInputsFromState();
  persistPomodoroConfigToSettings();
  persistPomodoroState();
  renderPomodoroUI();
  showToast(`🍅 Applied ${preset.name} preset`);
}

function onPomodoroConfigInputChanged() {
  const newCfg = {
    workMinutes: parseInt(document.getElementById('pomoWorkMinsInput')?.value, 10) || 25,
    shortBreakMinutes: parseInt(document.getElementById('pomoShortBreakMinsInput')?.value, 10) || 5,
    longBreakMinutes: parseInt(document.getElementById('pomoLongBreakMinsInput')?.value, 10) || 15,
    sessionsBeforeLongBreak: parseInt(document.getElementById('pomoCyclesInput')?.value, 10) || 4,
    autoStartBreaks: Boolean(document.getElementById('pomoAutoStartBreaks')?.checked),
    autoStartWork: Boolean(document.getElementById('pomoAutoStartWork')?.checked),
    autoLogWork: Boolean(document.getElementById('pomoAutoLogWork')?.checked),
    soundEnabled: Boolean(document.getElementById('pomoSoundEnabled')?.checked),
  };
  timersModule.updatePomodoroConfig(pomodoroState, newCfg);
  syncPomodoroConfigInputsFromState();
  persistPomodoroConfigToSettings();
  persistPomodoroState();
  renderPomodoroUI();
}

function playPomodoroChime(type = 'workComplete') {
  if (!pomodoroState.config.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = type === 'workComplete'
      ? [523.25, 659.25, 783.99, 1046.50] // C5 -> E5 -> G5 -> C6
      : [659.25, 880.00];                  // E5 -> A5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.13);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + i * 0.13 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.13 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.13);
      osc.stop(ctx.currentTime + i * 0.13 + 0.36);
    });
    setTimeout(() => {
      if (ctx.state !== 'closed') ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // Ignore if Web Audio API is unavailable
  }
}

function startPomodoroTicker() {
  if (pomodoroIntervalId) clearInterval(pomodoroIntervalId);
  pomodoroIntervalId = setInterval(() => tickPomodoro(), 250);
}

function stopPomodoroTicker() {
  if (pomodoroIntervalId) {
    clearInterval(pomodoroIntervalId);
    pomodoroIntervalId = null;
  }
}

function tickPomodoro() {
  const remaining = timersModule.getPomodoroRemainingSecs(pomodoroState, Date.now());
  if (remaining <= 0 && pomodoroState.running) {
    onPomodoroPhaseComplete();
    return;
  }
  renderPomodoroUI(remaining);
}

function onPomodoroPhaseComplete() {
  const result = timersModule.advancePomodoroPhase(pomodoroState, true, Date.now());
  playPomodoroChime(result.finishedPhase === 'work' ? 'workComplete' : 'breakComplete');

  if (result.finishedPhase === 'work') {
    let loggedHoursMsg = '';
    if (pomodoroState.config.autoLogWork && result.unloggedWorkSecs > 0 && !store.isEmergencyMode) {
      const loggedH = logPomodoroSecondsToSheet(result.unloggedWorkSecs, true);
      if (loggedH > 0) loggedHoursMsg = ` (+${loggedH}h logged to sheet)`;
    }
    const nextBreakLabel = result.nextPhase === 'longBreak'
      ? `${pomodoroState.config.longBreakMinutes}m Long Break`
      : `${pomodoroState.config.shortBreakMinutes}m Short Break`;
    showToast(`🍅 Focus session complete${loggedHoursMsg}! Next: ${nextBreakLabel}`, 4500);
  } else {
    showToast(`⚡ Break finished! Ready for Focus Session #${pomodoroState.currentSession}.`, 4000);
  }

  if (pomodoroState.running) {
    startPomodoroTicker();
  } else {
    stopPomodoroTicker();
  }
  persistPomodoroState();
  renderPomodoroUI();
}

function toggleCleanSlateMode(forceState = null) {
  const target = typeof forceState === 'boolean' ? forceState : !isCleanSlateMode;
  if (target === isCleanSlateMode) {
    // If already in Pomodoro mode and user clicks sidebar button from another view, switch to timesheet view
    if (target && !document.getElementById('view-timesheet')?.classList.contains('active')) {
      switchView('timesheet');
    }
    return;
  }
  isCleanSlateMode = target;
  store.isCleanSlateMode = isCleanSlateMode;
  const tableContainer = document.querySelector('.table-container');
  const tableFooter = document.querySelector('.table-footer');
  const weeklyCompletion = document.querySelector('.weekly-completion');
  const cleanSlateContainer = document.getElementById('cleanSlateContainer');
  const cleanSlateBtn = document.getElementById('cleanSlateBtn');

  if (isCleanSlateMode) {
    // FUNC-04: Always switch to timesheet view so Pomodoro card is immediately visible
    if (!document.getElementById('view-timesheet')?.classList.contains('active')) {
      switchView('timesheet');
    }
    tableContainer?.classList.add('hidden');
    tableFooter?.classList.add('hidden');
    weeklyCompletion?.classList.add('hidden');
    cleanSlateContainer?.classList.remove('hidden');
    cleanSlateBtn?.classList.add('active');
    
    refreshCleanSlateTaskOptions();
    renderPomodoroUI();
  } else {
    flushCleanSlateTaskEdit();
    tableContainer?.classList.remove('hidden');
    tableFooter?.classList.remove('hidden');
    weeklyCompletion?.classList.remove('hidden');
    cleanSlateContainer?.classList.add('hidden');
    cleanSlateBtn?.classList.remove('active');
    renderPomodoroUI();
  }
}

function refreshCleanSlateTaskOptions() {
  const select = document.getElementById('cleanSlateTaskSelect');
  if (!select) return;

  const previousSelected = cleanSlateActiveTimerId;
  select.innerHTML = '<option value="new">+ Focus on New Unentered Work</option>';
  
  const rows = Array.from(document.querySelectorAll('#timesheetBody tr'));
  let runningTimerId = null;
  let previousExists = false;

  rows.forEach((tr, index) => {
    const timerId = tr.dataset.timerId;
    const taskText = tr.querySelector('.task-input')?.value.trim();
    if (taskText || timerId === previousSelected) {
      const opt = document.createElement('option');
      opt.value = timerId;
      opt.textContent = `${index + 1}. ${taskText || 'Untitled Task'}`;
      select.appendChild(opt);
      if (timerId === previousSelected) previousExists = true;
    }
    if (timerId && timers[timerId]?.running) {
      runningTimerId = timerId;
    }
  });

  if (previousExists) {
    select.value = previousSelected;
    cleanSlateActiveTimerId = previousSelected;
  } else if (runningTimerId) {
    select.value = runningTimerId;
    cleanSlateActiveTimerId = runningTimerId;
  } else {
    select.value = 'new';
    cleanSlateActiveTimerId = 'new';
  }

  onCleanSlateTaskSelectChange();
}

function onCleanSlateTaskSelectChange() {
  const select = document.getElementById('cleanSlateTaskSelect');
  const customInput = document.getElementById('cleanSlateCustomInput');
  const projectSelect = document.getElementById('cleanSlateProjectSelect');
  const val = select?.value || 'new';

  cleanSlateActiveTimerId = val;
  cleanSlateCustomPrefix = null;

  if (val === 'new') {
    if (projectSelect) projectSelect.value = '';
    if (customInput && !pomodoroState.running) {
      customInput.placeholder = 'What are you focusing on right now?...';
    }
  } else {
    const tr = document.querySelector(`tr[data-timer-id="${val}"]`);
    if (tr) {
      const rawText = tr.querySelector('.task-input')?.value || '';
      const match = rawText.match(/^\[(.*?)\]\s*(.*)$/);
      if (match) {
        const tag = match[1] || '';
        const hasOption = projectSelect && Array.from(projectSelect.options).some(o => o.value === tag);
        if (hasOption) {
          projectSelect.value = tag;
        } else {
          // Preserve custom [Tag] prefix not in the dropdown
          if (projectSelect) projectSelect.value = '';
          cleanSlateCustomPrefix = tag;
        }
        if (customInput) customInput.value = match[2] ?? '';
      } else {
        if (projectSelect) projectSelect.value = '';
        if (customInput) customInput.value = rawText;
      }
    }
  }
  renderPomodoroUI();
}

function formatCleanSlateTaskText(rawDesc, selectedProject, preservedPrefix) {
  const desc = (rawDesc || '').trim();
  const tag = selectedProject || preservedPrefix || '';
  if (!desc) return '';
  return tag ? `[${tag}] ${desc}` : desc;
}

function applyCleanSlateTaskEditToRow(shouldSave = true) {
  if (cleanSlateActiveTimerId === 'new') return;
  const tr = document.querySelector(`tr[data-timer-id="${cleanSlateActiveTimerId}"]`);
  if (!tr) return;
  const customInput = document.getElementById('cleanSlateCustomInput');
  const projectSelect = document.getElementById('cleanSlateProjectSelect');
  const selectedProj = projectSelect?.value || '';
  if (selectedProj) cleanSlateCustomPrefix = null;
  const rawDesc = customInput?.value || '';
  // FUNC-03: Do not overwrite with "[General] Focus Session" while user clears text to retype
  if (!rawDesc.trim()) return;
  const taskInput = tr.querySelector('.task-input');
  if (taskInput) {
    taskInput.value = formatCleanSlateTaskText(rawDesc, selectedProj, cleanSlateCustomPrefix);
    onDataChangeDebounced();
    if (shouldSave) saveCurrentSheet();
  }
}

function syncCleanSlateTaskEditToRowDebounced() {
  applyCleanSlateTaskEditToRow(false);
  clearTimeout(cleanSlateTaskSyncTimer);
  cleanSlateTaskSyncTimer = setTimeout(() => {
    applyCleanSlateTaskEditToRow(true);
  }, 300);
}

function flushCleanSlateTaskEdit() {
  clearTimeout(cleanSlateTaskSyncTimer);
  cleanSlateTaskSyncTimer = null;
  applyCleanSlateTaskEditToRow(true);
}

function ensureActiveFocusTaskRow() {
  const select = document.getElementById('cleanSlateTaskSelect');
  const customInput = document.getElementById('cleanSlateCustomInput');
  const projectSelect = document.getElementById('cleanSlateProjectSelect');
  const val = select?.value || 'new';

  if (val !== 'new') {
    const existingTr = document.querySelector(`tr[data-timer-id="${val}"]`);
    if (existingTr) return existingTr;
  }

  const taskDesc = customInput?.value.trim() || 'Focus Session';
  const proj = projectSelect?.value || '';
  const formattedTask = formatCleanSlateTaskText(taskDesc, proj, cleanSlateCustomPrefix) || 'Focus Session';

  // Reuse a single empty row if today's sheet only has the default blank row
  const allRows = Array.from(document.querySelectorAll('#timesheetBody tr'));
  let targetTr = null;
  if (allRows.length === 1) {
    const firstTr = allRows[0];
    const firstTask = firstTr.querySelector('.task-input')?.value.trim() || '';
    const firstHours = parseFloat(firstTr.querySelector('.hours-input')?.value) || 0;
    if (!firstTask && firstHours === 0) {
      const input = firstTr.querySelector('.task-input');
      if (input) input.value = formattedTask;
      targetTr = firstTr;
    }
  }
  if (!targetTr) {
    targetTr = addRow({ task: formattedTask, hours: 0, ot: false });
  }

  const timerId = targetTr.dataset.timerId;
  cleanSlateActiveTimerId = timerId;
  onDataChange();
  saveCurrentSheet();
  refreshCleanSlateTaskOptions();
  return targetTr;
}

function cleanSlateToggleTimer() {
  if (store.isEmergencyMode) return;

  const wasRunning = pomodoroState.running;
  if (!wasRunning && pomodoroState.phase === 'work' && currentDate === getTodayString()) {
    const select = document.getElementById('cleanSlateTaskSelect');
    if ((select?.value || 'new') === 'new') {
      ensureActiveFocusTaskRow();
    }
  }

  timersModule.startPausePomodoro(pomodoroState, Date.now());
  if (pomodoroState.running) {
    startPomodoroTicker();
    const phaseLabel = timersModule.POMODORO_PHASES[pomodoroState.phase]?.label || 'Focus';
    showToast(`▶ ${phaseLabel} timer running`);
  } else {
    stopPomodoroTicker();
    showToast(`⏸ Timer paused`);
  }
  persistPomodoroState();
  renderPomodoroUI();
}

function onPomodoroReset() {
  timersModule.resetPomodoroPhase(pomodoroState);
  stopPomodoroTicker();
  persistPomodoroState();
  renderPomodoroUI();
  showToast('↺ Pomodoro phase reset');
}

function onPomodoroSkip() {
  const result = timersModule.advancePomodoroPhase(pomodoroState, false, Date.now());
  stopPomodoroTicker();
  persistPomodoroState();
  renderPomodoroUI();
  const nextLabel = timersModule.POMODORO_PHASES[result.nextPhase]?.label || 'Next Phase';
  showToast(`⏭ Skipped to ${nextLabel}`);
}

function onPomodoroPhaseTabClick(targetPhase) {
  if (!targetPhase || targetPhase === pomodoroState.phase) return;
  timersModule.switchPomodoroPhase(pomodoroState, targetPhase);
  stopPomodoroTicker();
  persistPomodoroState();
  renderPomodoroUI();
}

function logPomodoroSecondsToSheet(focusSecs, isAuto = false) {
  if (store.isEmergencyMode) return 0;
  const secs = Math.max(0, Number(focusSecs) || 0);
  if (secs <= 0) return 0;

  const roundedHours = timersModule.calculatePomodoroLogHours(secs, settings.hourIncrement);
  const today = getTodayString();

  // FUNC-03: Always log Pomodoro focus time to TODAY's sheet, even if viewing a historical date
  if (currentDate === today) {
    const tr = ensureActiveFocusTaskRow();
    if (!tr) return 0;
    const input = tr.querySelector('.hours-input');
    if (input) {
      const existing = parseFloat(input.value) || 0;
      const clamped = Math.min(24, Math.max(0, Math.round((existing + roundedHours) * 100) / 100));
      input.value = parseFloat(clamped.toFixed(2));
    }
    onDataChange();
    saveCurrentSheet();
  } else {
    const customInput = document.getElementById('cleanSlateCustomInput');
    const projectSelect = document.getElementById('cleanSlateProjectSelect');
    const formattedTask = formatCleanSlateTaskText(
      customInput?.value.trim() || 'Focus Session',
      projectSelect?.value || '',
      cleanSlateCustomPrefix
    ) || 'Focus Session';
    if (!sheets[today]) sheets[today] = [];
    const existingRow = sheets[today].find(r => r.task === formattedTask);
    if (existingRow) {
      existingRow.hours = Math.min(24, Math.max(0, Math.round(((parseFloat(existingRow.hours) || 0) + roundedHours) * 100) / 100));
    } else {
      sheets[today].push({
        timerId: generateId(),
        task: formattedTask,
        hours: roundedHours,
        ot: false,
        ticketNum: '',
        description: '',
      });
    }
    store.sheets = sheets;
    flushSheetsToDisk();
    renderWeeklyCompletion();
    checkHoursWarning();
  }

  if (!isAuto) {
    const mins = Math.max(1, Math.round(secs / 60));
    showToast(`✓ Logged ${formatHours(roundedHours)}h (${mins}m focus) to today's sheet`);
  }
  return roundedHours;
}

function cleanSlateLogFocus() {
  if (store.isEmergencyMode) return;
  const now = Date.now();
  const unloggedSecs = timersModule.getPomodoroUnloggedWorkSecs(pomodoroState, now);

  if (pomodoroState.phase === 'work' && unloggedSecs > 0) {
    pomodoroState.loggedWorkSecsInPhase = (pomodoroState.loggedWorkSecsInPhase || 0) + unloggedSecs;
    pomodoroState.totalFocusSecsToday = (pomodoroState.totalFocusSecsToday || 0) + unloggedSecs;
    logPomodoroSecondsToSheet(unloggedSecs, false);
    persistPomodoroState();
    renderPomodoroUI();
  } else {
    // FUNC-03: Never silently log phantom unworked blocks when unloggedSecs === 0
    showToast('No unlogged focus time yet — run a Focus session first', 3000);
  }
}

function renderPomodoroUI(overrideRemainingSecs = null) {
  const remaining = overrideRemainingSecs !== null
    ? overrideRemainingSecs
    : timersModule.getPomodoroRemainingSecs(pomodoroState, Date.now());
  const timeStr = timersModule.formatPomodoroTime(remaining);
  const cfg = pomodoroState.config;
  const phaseInfo = timersModule.POMODORO_PHASES[pomodoroState.phase] || timersModule.POMODORO_PHASES.work;

  // Card phase attribute for M3 phase-specific accent styling
  const pomoCard = document.getElementById('pomoCard');
  if (pomoCard) {
    pomoCard.setAttribute('data-pomo-phase', pomodoroState.phase);
    pomoCard.classList.toggle('is-running', pomodoroState.running);
  }

  // Header tag & cycle badge
  const phaseTag = document.getElementById('cleanSlatePhaseTag');
  if (phaseTag) phaseTag.textContent = phaseInfo.badge;

  const cycleBadge = document.getElementById('pomoCycleBadge');
  if (cycleBadge) {
    cycleBadge.textContent = `Session ${pomodoroState.currentSession} of ${cfg.sessionsBeforeLongBreak}`;
  }

  // Phase tabs
  const tabWorkMins = document.getElementById('pomoTabWorkMins');
  const tabShortMins = document.getElementById('pomoTabShortMins');
  const tabLongMins = document.getElementById('pomoTabLongMins');
  if (tabWorkMins) tabWorkMins.textContent = `${cfg.workMinutes}m`;
  if (tabShortMins) tabShortMins.textContent = `${cfg.shortBreakMinutes}m`;
  if (tabLongMins) tabLongMins.textContent = `${cfg.longBreakMinutes}m`;

  document.querySelectorAll('.pomo-phase-tab').forEach(tab => {
    const isActive = tab.dataset.pomoPhase === pomodoroState.phase;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });

  // Ring countdown text & sublabel
  const timerText = document.getElementById('cleanSlateTimerText');
  if (timerText) timerText.textContent = timeStr;

  const sublabel = document.getElementById('pomoPhaseSublabel');
  if (sublabel) {
    if (pomodoroState.running) {
      sublabel.textContent = pomodoroState.phase === 'work'
        ? `FOCUSING • #${pomodoroState.currentSession}`
        : phaseInfo.label.toUpperCase();
    } else if (remaining < pomodoroState.durationSecs && remaining > 0) {
      sublabel.textContent = 'PAUSED';
    } else {
      sublabel.textContent = pomodoroState.phase === 'work'
        ? 'READY TO FOCUS'
        : `READY • ${phaseInfo.label.toUpperCase()}`;
    }
  }

  // Expressive SVG Progress Ring
  updateSpatialRingOffset(remaining, pomodoroState.durationSecs);

  // Start / Pause button label
  const startBtn = document.getElementById('cleanSlateStartPauseBtn');
  if (startBtn) {
    if (pomodoroState.running) {
      startBtn.textContent = `⏸ Pause ${phaseInfo.label}`;
    } else if (remaining < pomodoroState.durationSecs && remaining > 0) {
      startBtn.textContent = `▶ Resume ${phaseInfo.label}`;
    } else {
      startBtn.textContent = `▶ Start ${phaseInfo.label}`;
    }
  }

  // Session dots
  const dotsContainer = document.getElementById('pomoSessionDots');
  if (dotsContainer) {
    dotsContainer.innerHTML = '';
    for (let i = 1; i <= cfg.sessionsBeforeLongBreak; i++) {
      const dot = document.createElement('span');
      const isCompletedInCycle = i < pomodoroState.currentSession ||
        (i === pomodoroState.currentSession && pomodoroState.phase !== 'work');
      const isCurrent = i === pomodoroState.currentSession && pomodoroState.phase === 'work';
      dot.className = `pomo-session-dot${isCompletedInCycle ? ' completed' : ''}${isCurrent ? ' current' : ''}`;
      dot.title = `Session ${i} of ${cfg.sessionsBeforeLongBreak}`;
      dotsContainer.appendChild(dot);
    }
  }

  // Footer statistics
  const completedEl = document.getElementById('pomoCompletedCount');
  if (completedEl) completedEl.textContent = String(pomodoroState.completedSessions || 0);

  const totalFocusEl = document.getElementById('pomoTotalFocusTime');
  if (totalFocusEl) {
    const unlogged = timersModule.getPomodoroUnloggedWorkSecs(pomodoroState, Date.now());
    const totalMins = Math.floor(((pomodoroState.totalFocusSecsToday || 0) + unlogged) / 60);
    if (totalMins >= 60) {
      const h = Math.floor(totalMins / 60);
      const m = totalMins % 60;
      totalFocusEl.textContent = m > 0 ? `${h}h ${m}m` : `${h}h`;
    } else {
      totalFocusEl.textContent = `${totalMins}m`;
    }
  }

  const nextPhaseEl = document.getElementById('pomoNextPhaseLabel');
  if (nextPhaseEl) {
    if (pomodoroState.phase === 'work') {
      const isLongNext = pomodoroState.currentSession >= cfg.sessionsBeforeLongBreak;
      nextPhaseEl.textContent = isLongNext
        ? `Next: ${cfg.longBreakMinutes}m Long Break`
        : `Next: ${cfg.shortBreakMinutes}m Short Break`;
    } else {
      nextPhaseEl.textContent = `Next: ${cfg.workMinutes}m Focus`;
    }
  }

  // Update sidebar Pomodoro button with live countdown when running or paused mid-phase
  const cleanSlateBtn = document.getElementById('cleanSlateBtn');
  if (cleanSlateBtn) {
    const icon = pomodoroState.phase === 'work' ? '🍅' : (pomodoroState.phase === 'shortBreak' ? '☕' : '🌿');
    if (pomodoroState.running || remaining < pomodoroState.durationSecs) {
      cleanSlateBtn.innerHTML = `<span>${icon} ${timeStr}</span>`;
    } else {
      cleanSlateBtn.innerHTML = `<span>🍅 Pomodoro</span>`;
    }
  }

  // Sync live desktop overlay pill state
  syncOverlayTimerState();
}

function updateSpatialRingOffset(remainingSecs, durationSecs = pomodoroState.durationSecs) {
  const spatialRingProgress = document.getElementById('spatialRingProgress');
  if (spatialRingProgress) {
    const offset = timersModule.calculatePomodoroRingOffset(remainingSecs, durationSecs, 326.72);
    spatialRingProgress.style.strokeDashoffset = offset;
  }
}



function restoreTimers() {
  timersModule.restoreTimers(store, () => syncOverlayTimerState());
  syncOverlayTimerState();
}



async function exportCSV() {
  await saveCurrentSheet();
  const rows    = collectRows();
  if (rows.length === 0) {
    showToast('No logged tasks to export for this date');
    return;
  }
  const [y, m, d] = currentDate.split('-');
  const dateStr = `${y}-${m}-${d}`;

  const hasTicket = rows.some(r => (r.ticketNum || '').trim().length > 0);
  const hasDesc   = rows.some(r => (r.description || '').trim().length > 0);

  // Dynamic header creation based on data presence
  let headers = ['Task', 'Hours', 'Overtime'];
  if (hasTicket) headers.push('Ticket #');
  if (hasDesc)   headers.push('Description');

  const lines = [headers.join(',')];
  rows.forEach(r => {
    const cols = [];
    cols.push(sanitizeCsvCell(r.task));
    cols.push(r.hours);
    cols.push(r.ot ? 'Yes' : 'No');

    if (hasTicket) {
      cols.push(sanitizeCsvCell(r.ticketNum));
    }
    if (hasDesc) {
      cols.push(sanitizeCsvCell(r.description));
    }
    lines.push(cols.join(','));
  });

  const contentWithBOM = '\uFEFF' + lines.join('\r\n');
  try {
    const result = await api.exportCsv({ content: contentWithBOM, date: dateStr });
    if (result?.success) showToast(`Exported ✓`);
  } catch (err) {
    console.error('export_csv failed:', err);
    showToast(`⚠ Export failed: ${err?.message || err}`, 5000);
  }
}

// ---- Date Range Timesheet Viewer ----
function initDateRangeViewer() {
  const fromEl = document.getElementById('rangeFromDate');
  const toEl = document.getElementById('rangeToDate');
  if (!fromEl || !toEl) return;

  const todayStr = getTodayString();
  if (!fromEl.value) fromEl.value = getWeekMonday(todayStr);
  if (!toEl.value) toEl.value = getWeekSunday(todayStr);

  renderDateRangeTimesheets();
}

function setRangePreset(preset) {
  const fromEl = document.getElementById('rangeFromDate');
  const toEl = document.getElementById('rangeToDate');
  const todayStr = getTodayString();
  const today = new Date(todayStr + 'T12:00:00');

  if (preset === 'this-week') {
    fromEl.value = getWeekMonday(todayStr);
    toEl.value = getWeekSunday(todayStr);
  } else if (preset === 'this-month') {
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1, 12);
    const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0, 12);
    fromEl.value = formatDate(firstDay);
    toEl.value = formatDate(lastDay);
  }
  renderDateRangeTimesheets();
}

function renderDateRangeTimesheets() {
  const fromStr = document.getElementById('rangeFromDate')?.value;
  const toStr = document.getElementById('rangeToDate')?.value;
  const container = document.getElementById('rangeResultsContainer');
  if (!container) return;

  if (!fromStr || !toStr) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🗓️</span>
        <p>Select a date range to view timesheets</p>
      </div>`;
    return;
  }

  // FUNC-05: Parse all dates at fixed noon (T12:00:00) to avoid DST boundary drift
  const spanDays = diffDaysInclusive(fromStr, toStr);
  if (Number.isNaN(spanDays)) {
    container.innerHTML = `<div class="empty-state"><p>Invalid date range selected.</p></div>`;
    return;
  }

  if (spanDays < 1) {
    container.innerHTML = `<div class="empty-state"><p>Start date must be on or before end date.</p></div>`;
    return;
  }

  // Prevent browser hangs on massive ranges
  if (spanDays > 366) {
    container.innerHTML = `<div class="empty-state"><p>Date range too large. Maximum is 366 days.</p></div>`;
    return;
  }

  let totalHours = 0;
  let totalOT = 0;
  let daysCount = 0;
  const activeDays = [];

  // Iterate dates safely at fixed noon
  for (let i = 0; i < spanDays; i++) {
    const dateStr = shiftDateStr(fromStr, i);
    const dayRows = (sheets[dateStr] || []).filter(
      r => (r.task || '').trim().length > 0 || (parseFloat(r.hours) || 0) > 0 || (r.ticketNum || '').trim().length > 0 || (r.description || '').trim().length > 0
    );
    if (dayRows.length > 0) {
      let dayReg = 0;
      let dayOT = 0;
      dayRows.forEach(r => {
        const h = parseFloat(r.hours) || 0;
        if (r.ot) dayOT += h;
        else dayReg += h;
      });
      totalHours += (dayReg + dayOT);
      totalOT += dayOT;
      daysCount++;
      activeDays.push({
        dateStr,
        dateObj: new Date(dateStr + 'T12:00:00'),
        rows: dayRows,
        regHours: dayReg,
        otHours: dayOT,
        totalHours: dayReg + dayOT
      });
    }
  }

  const restDays = Math.max(0, spanDays - daysCount);

  if (activeDays.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">🌿</span>
        <p>Rest &amp; Recharge — no work logged between ${escHtml(fromStr)} and ${escHtml(toStr)}</p>
        <p class="empty-sub">Every unlogged day is a guilt-free rest period.</p>
      </div>`;
    return;
  }

  let html = `
    <div class="range-summary-banner">
      <div class="range-summary-stat">
        <span class="range-stat-label">Days Logged</span>
        <span class="range-stat-val">${daysCount} days</span>
      </div>
      <div class="range-summary-stat">
        <span class="range-stat-label">Rest &amp; Recharge</span>
        <span class="range-stat-val">${restDays} days</span>
      </div>
      <div class="range-summary-stat">
        <span class="range-stat-label">Regular Hours</span>
        <span class="range-stat-val">${formatHours(totalHours - totalOT)}h</span>
      </div>
      <div class="range-summary-stat">
        <span class="range-stat-label">Overtime Hours</span>
        <span class="range-stat-val range-stat-ot">${formatHours(totalOT)}h</span>
      </div>
      <div class="range-summary-stat">
        <span class="range-stat-label">Total Range Hours</span>
        <span class="range-stat-val">${formatHours(totalHours)}h</span>
      </div>
    </div>`;

  activeDays.forEach(day => {
    const dayName = day.dateObj.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' });
    html += `
      <div class="range-day-card">
        <div class="range-day-header">
          <div class="range-day-title">
            <span>📅 ${dayName}</span>
          </div>
          <div class="range-day-badges">
            <span class="range-badge total">${formatHours(day.totalHours)}h Total</span>
            ${day.otHours > 0 ? `<span class="range-badge ot">${formatHours(day.otHours)}h OT</span>` : ''}
            <button class="btn-secondary jump-to-date-btn" data-date="${day.dateStr}">
              Edit Date ↵
            </button>
          </div>
        </div>

        <table class="range-day-table">
          <thead>
            <tr>
              <th>Task</th>
              <th class="range-col-hours">Hours</th>
              <th class="range-col-ot">OT</th>
              <th class="range-col-ticket">Ticket #</th>
              <th class="range-col-desc">Description</th>
              <th class="range-col-action">Action</th>
            </tr>
          </thead>
          <tbody>`;

    day.rows.forEach(r => {
      const hasDesc = (r.description || '').trim().length > 0;
      html += `
        <tr>
          <td class="range-cell-task">${escHtml(r.task || '')}</td>
          <td class="range-cell-mono">${formatHours(r.hours || 0)}</td>
          <td>${r.ot ? '<span class="range-cell-ot">Yes</span>' : 'No'}</td>
          <td class="range-cell-mono">${escHtml(r.ticketNum || '')}</td>
          <td class="range-cell-center">
            ${hasDesc ? `<button class="desc-btn has-desc open-range-desc-btn" data-desc="${escHtml(r.description)}" title="View Description">📝</button>` : '<span class="range-cell-empty">—</span>'}
          </td>
          <td class="range-cell-center">
            <button class="btn-secondary range-copy-task-btn" data-task="${escHtml(r.task || '')}">Copy</button>
          </td>
        </tr>`;
    });

    html += `
          </tbody>
        </table>
      </div>`;
  });

  container.innerHTML = html;

  // Bind Jump to Date buttons (FUNC-04 & FUNC-09: save current sheet & exit Pomodoro mode)
  container.querySelectorAll('.jump-to-date-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      saveCurrentSheet();
      const date = btn.dataset.date;
      currentDate = date;
      store.currentDate = currentDate;
      document.getElementById('selectedDate').value = date;
      loadSheetForDate(date);
      if (isCleanSlateMode) toggleCleanSlateMode(false);
      switchView('timesheet');
    });
  });

  // Bind Description View buttons
  container.querySelectorAll('.open-range-desc-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      lastModalTriggerEl = btn;
      activeDescTimerId = null;
      const textarea = document.getElementById('descModalTextarea');
      textarea.readOnly = true;
      textarea.value = btn.dataset.desc || '';
      document.getElementById('descModal').classList.remove('hidden');
      setTimeout(() => textarea.focus(), 50);
    });
  });

  // Bind Copy Task buttons
  container.querySelectorAll('.range-copy-task-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const taskText = btn.dataset.task || '';
      navigator.clipboard.writeText(taskText).then(() => {
        const orig = btn.textContent;
        btn.textContent = '✓ Copied';
        setTimeout(() => { btn.textContent = orig; }, 1500);
      }).catch(() => {
        showToast('⚠ Failed to copy task to clipboard');
      });
    });
  });
}

// ---- Hours Warning ----
let isWarningBannerActive = false;

function checkHoursWarning() {
  const today = getTodayString();
  const now = new Date();
  const [wh, wm]    = (settings.warningTime || '16:30').split(':').map(Number);
  const warningMins = wh * 60 + wm;
  const currentMins = now.getHours() * 60 + now.getMinutes();
  if (currentMins < warningMins) { hideBanner(); return; }
  // FUNC-06: Always evaluate today's hours (live DOM when viewing today, saved sheets[today] otherwise)
  const total    = currentDate === today ? updateTotals() : getDayHours(today);
  const minHours = settings.minHoursWarning ?? 7.5;
  if (total < minHours) {
    showBanner(total, minHours);
  } else {
    hideBanner();
  }
}

function showBanner(current, required) {
  const banner  = document.getElementById('hoursWarningBanner');
  const reqText = banner.querySelector('.banner-text');
  if (reqText) {
    reqText.innerHTML = `Daily tracking status: <strong id="bannerCurrentHours">${formatHours(current)}</strong>h logged towards <strong id="bannerTargetHours">${formatHours(required)}</strong>h target`;
  }
  banner.classList.remove('hidden');
  
  if (!isWarningBannerActive) {
    isWarningBannerActive = true;
    api.setWarningActive(true).catch(() => {});
    api.emitEvent('warning-active').catch(() => {});
  }
}

function hideBanner() {
  document.getElementById('hoursWarningBanner').classList.add('hidden');
  if (isWarningBannerActive) {
    isWarningBannerActive = false;
    api.setWarningActive(false).catch(() => {});
    api.setAlwaysOnTop(false).catch(() => {});
  }
}

// ---- Keyboard shortcuts & Modal ----
function toggleShortcutsModal(show) {
  const modal = document.getElementById('shortcutsModal');
  if (!modal) return;
  const isHidden = modal.classList.contains('hidden');
  const shouldShow = typeof show === 'boolean' ? show : isHidden;
  if (shouldShow && isHidden) {
    lastModalTriggerEl = document.activeElement;
  }
  modal.classList.toggle('hidden', !shouldShow);
  if (shouldShow) {
    const closeBtn = document.getElementById('shortcutsCloseBtn');
    if (closeBtn) closeBtn.focus();
  } else if (!isHidden) {
    restoreModalFocus();
  }
}

function shiftSelectedDate(days) {
  if (document.activeElement && document.activeElement.blur) {
    document.activeElement.blur();
  }
  saveCurrentSheet();
  currentDate = shiftDateStr(currentDate, days);
  store.currentDate = currentDate;
  document.getElementById('selectedDate').value = currentDate;
  loadSheetForDate(currentDate);
  renderWeeklyCompletion();
}

function jumpToToday() {
  if (document.activeElement && document.activeElement.blur) {
    document.activeElement.blur();
  }
  saveCurrentSheet();
  currentDate = getTodayString();
  store.currentDate = currentDate;
  document.getElementById('selectedDate').value = currentDate;
  loadSheetForDate(currentDate);
  renderWeeklyCompletion();
}

function setupKeyboardShortcuts() {
  const shortcutsBtn = document.getElementById('shortcutsBtn');
  if (shortcutsBtn) {
    shortcutsBtn.addEventListener('click', () => toggleShortcutsModal(true));
  }
  const shortcutsCloseBtn = document.getElementById('shortcutsCloseBtn');
  if (shortcutsCloseBtn) {
    shortcutsCloseBtn.addEventListener('click', () => toggleShortcutsModal(false));
  }
  const shortcutsModal = document.getElementById('shortcutsModal');
  if (shortcutsModal) {
    shortcutsModal.addEventListener('click', (e) => {
      if (e.target === shortcutsModal) toggleShortcutsModal(false);
    });
  }

  document.addEventListener('keydown', (e) => {
    const activeEl = document.activeElement;
    const isInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable);
    const isCtrl = e.ctrlKey || e.metaKey;

    // UI-06: Trap Tab focus inside open modal dialogs
    const openShortcutsModal = document.getElementById('shortcutsModal');
    if (openShortcutsModal && !openShortcutsModal.classList.contains('hidden')) {
      if (e.key === 'Tab') {
        trapModalTabKey(e, openShortcutsModal);
        return;
      }
    }
    const openDescModalEl = document.getElementById('descModal');
    if (openDescModalEl && !openDescModalEl.classList.contains('hidden')) {
      if (e.key === 'Tab') {
        trapModalTabKey(e, openDescModalEl);
        return;
      }
    }

    // Escape -> Close Modals (takes priority before input check)
    if (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27) {
      const shortcutsModal = document.getElementById('shortcutsModal');
      if (shortcutsModal && !shortcutsModal.classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        toggleShortcutsModal(false);
        return;
      }
      const descModal = document.getElementById('descModal');
      if (descModal && !descModal.classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        closeDescModal();
        return;
      }
      // FUNC-04: Escape closes Pomodoro config drawer or exits Pomodoro Focus Mode
      if (isCleanSlateMode) {
        e.preventDefault();
        e.stopPropagation();
        const cfgPanel = document.getElementById('pomoConfigPanel');
        if (cfgPanel && !cfgPanel.classList.contains('hidden')) {
          togglePomodoroConfigPanel();
        } else {
          toggleCleanSlateMode(false);
        }
        return;
      }
    }

    // FUNC-04: Pomodoro Focus Mode keyboard shortcuts (Space, R, S) when not typing
    if (isCleanSlateMode && !isInput && !isCtrl && !e.altKey && document.getElementById('view-timesheet')?.classList.contains('active')) {
      const k = e.key.toLowerCase();
      if (k === 'r') {
        e.preventDefault();
        onPomodoroReset();
        return;
      }
      if (k === 's') {
        e.preventDefault();
        onPomodoroSkip();
        return;
      }
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        cleanSlateToggleTimer();
        return;
      }
    }

    // ? -> Open Shortcuts Modal (when not typing in input)
    if (e.key === '?' && !isInput && !isCtrl && !e.altKey) {
      e.preventDefault();
      toggleShortcutsModal();
      return;
    }

    // Ctrl + 1 / 2 / 3 -> Switch Views
    if (isCtrl && !e.shiftKey && ['1', '2', '3'].includes(e.key)) {
      e.preventDefault();
      const views = ['timesheet', 'timesheets-view', 'settings'];
      switchView(views[parseInt(e.key) - 1]);
      return;
    }

    // Ctrl + N -> Add Row
    if (isCtrl && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      if (document.getElementById('view-timesheet').classList.contains('active')) {
        addRow();
      }
      return;
    }

    // Ctrl + E -> Export CSV
    if (isCtrl && !e.shiftKey && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      exportCSV();
      return;
    }

    // Ctrl + S -> Force Save Sheet
    if (isCtrl && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (store.isEmergencyMode) {
        showToast('⚠ Read-only mode — timesheet cannot be saved');
        return;
      }
      saveCurrentSheet().then(ok => {
        if (ok) showToast('Timesheet saved to disk');
      });
      return;
    }

    // Ctrl + Shift + D -> Toggle Detailed Mode
    if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      const toggle = document.getElementById('detailedModeToggle');
      if (toggle) toggle.click();
      return;
    }

    // Ctrl + Shift + P -> Toggle Project Mode
    if (isCtrl && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      const toggle = document.getElementById('projectModeToggle');
      if (toggle) toggle.click();
      return;
    }

    // Alt + Left / Right / T -> Date Navigation
    if (e.altKey && !isCtrl) {
      if (e.key === 'ArrowLeft' || e.key === 'Left' || e.code === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        shiftSelectedDate(-1);
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'Right' || e.code === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        shiftSelectedDate(1);
        return;
      }
      if (e.key.toLowerCase() === 't' || e.code === 'KeyT') {
        e.preventDefault();
        e.stopPropagation();
        jumpToToday();
        return;
      }
    }
  });
}

// ---- Toast (M3 Snackbar) ----
function showToast(msg, duration = 2500, options = null) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }
  toast.innerHTML = '';
  const msgSpan = document.createElement('span');
  msgSpan.textContent = msg;
  toast.appendChild(msgSpan);

  if (options && options.actionLabel && typeof options.onAction === 'function') {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'toast-undo-btn';
    actionBtn.textContent = options.actionLabel;
    actionBtn.addEventListener('click', () => {
      clearTimeout(toast._timeout);
      toast.classList.remove('visible');
      options.onAction();
    });
    toast.appendChild(actionBtn);
  }

  toast.classList.add('visible');
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => {
    toast.classList.remove('visible');
  }, duration);
}

// ---- Start ----
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
