// ============================
// ChronoWard — utils.js
// Pure utility functions
// ============================

export function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

export function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeCsvCell(val) {
  let str = String(val ?? '').replace(/"/g, '""');
  // Check against the raw string for \t and \r triggers,
  // because trimStart() would remove them before they can be matched
  if (/^[=+\-@\t\r]/.test(str) || /^[=+\-@\t\r]/.test(str.trimStart())) {
    str = "'" + str;
  }
  return `"${str}"`;
}

export function parseTicketNum(val) {
  const str = String(val ?? '').trim();
  if (!str) return { prefix: '', id: '', isValid: true };
  // Enforce allowed character class per Dual 12/12 spec ([A-Za-z0-9_-])
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    return { prefix: str, id: '', isValid: false };
  }
  const match = str.match(/^(.*?)(\d*)$/);
  if (!match) return { prefix: str, id: '', isValid: str.length <= 12 };
  const prefix = match[1];
  const id = match[2];
  // Do not penalize the 12-char prefix limit for a single trailing '-' delimiter before digits
  const effectivePrefix = id.length > 0 && prefix.endsWith('-') ? prefix.slice(0, -1) : prefix;
  const isValid = effectivePrefix.length <= 12 && id.length <= 12;
  return { prefix, id, isValid };
}

export function formatHours(val) {
  const num = Math.round((Number(val) || 0) * 100) / 100;
  return Number.isInteger(Math.round(num * 100) / 10) ? num.toFixed(1) : num.toFixed(2);
}

export function computeRotatedThemeId(themes, settings = {}, now = Date.now()) {
  const fallback = settings?.theme || 'midnight';
  if (!Array.isArray(themes) || themes.length === 0) return fallback;
  if (settings?.autoRotateTheme === false) return fallback;
  const installedAt = Number(settings?.installedAt) || now;
  const weeks = Math.floor((now - installedAt) / (1000 * 3600 * 24 * 7));
  const baseOffset = Number(settings?.themeBaseOffset) || 0;
  const len = themes.length;
  const idx = (((baseOffset + weeks) % len) + len) % len;
  return themes[idx]?.id || fallback;
}

export function shiftDateStr(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

export function getWeekSunday(dateStr) {
  return shiftDateStr(getWeekMonday(dateStr), 6);
}

export function diffDaysInclusive(fromStr, toStr) {
  const fromNoon = new Date(fromStr + 'T12:00:00');
  const toNoon = new Date(toStr + 'T12:00:00');
  if (Number.isNaN(fromNoon.getTime()) || Number.isNaN(toNoon.getTime())) return NaN;
  return Math.round((toNoon.getTime() - fromNoon.getTime()) / (1000 * 60 * 60 * 24)) + 1;
}

export function getTodayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function getWeekMonday(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  const day = d.getDay(); // 0=Sun, 1=Mon, ...
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  d.setDate(diff);
  return formatDate(d);
}

export function dayAbbr(dateStr) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return days[new Date(dateStr + 'T12:00:00').getDay()];
}

export function getWeekdayDates(dateStr) {
  const monday = new Date(getWeekMonday(dateStr) + 'T12:00:00');
  const dates = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    dates.push(formatDate(d));
  }
  return dates;
}

export function validateHudPayload(payload) {
  if (!payload || !payload.date || !payload.row || typeof payload.date !== 'string') {
    return { isValid: false, error: 'Invalid payload' };
  }
  
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.date)) {
    return { isValid: false, error: 'Invalid date format' };
  }

  let hours = parseFloat(payload.row.hours) || 0;
  hours = Math.max(0, Math.min(24, hours));

  const rawTicket = String(payload.row.ticketNum || '').trim();
  const ticketCheck = parseTicketNum(rawTicket);
  if (!ticketCheck.isValid) {
    return { isValid: false, error: 'Invalid ticket number format' };
  }

  const safeRow = {
    timerId: typeof payload.row.timerId === 'string' ? payload.row.timerId : generateId(),
    task: String(payload.row.task || ''),
    hours: hours,
    ot: Boolean(payload.row.ot),
    ticketNum: rawTicket,
    description: String(payload.row.description || '')
  };

  return { isValid: true, safeRow };
}

export function evaluateMidnightRollover(lastKnownToday, realToday, currentDate) {
  if (!lastKnownToday || !realToday || lastKnownToday === realToday) {
    return {
      dayChanged: false,
      shouldMoveCurrentDate: false,
      nextKnownToday: realToday || lastKnownToday,
    };
  }
  return {
    dayChanged: true,
    shouldMoveCurrentDate: currentDate === lastKnownToday,
    nextKnownToday: realToday,
  };
}
