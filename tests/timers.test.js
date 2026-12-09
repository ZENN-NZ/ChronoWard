import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateRoundedHours,
  calculatePomodoroLogHours,
  POMODORO_PHASES,
  POMODORO_PRESETS,
  normalizePomodoroConfig,
  createPomodoroState,
  serializePomodoroState,
  hydratePomodoroState,
  resetPomodoroDailyStats,
  getPomodoroRemainingSecs,
  getPomodoroUnloggedWorkSecs,
  formatPomodoroTime,
  calculatePomodoroRingOffset,
  startPausePomodoro,
  resetPomodoroPhase,
  switchPomodoroPhase,
  advancePomodoroPhase,
  updatePomodoroConfig,
  getRowTimerElapsedSecs,
  selectOverlayTimerSnapshot,
  pruneOrphanedRowTimers,
} from '../src/timers.js';

test('calculateRoundedHours rounds up to nearest increment', () => {
  // 1 hour elapsed, 0.5 increment
  assert.equal(calculateRoundedHours(3600 * 1000, 0.5), 1.0);
  
  // 1 hour 15 mins elapsed, 0.5 increment -> 1.5
  assert.equal(calculateRoundedHours((3600 + 15 * 60) * 1000, 0.5), 1.5);

  // 1 hour 30 mins elapsed, 0.5 increment -> 1.5
  assert.equal(calculateRoundedHours((3600 + 30 * 60) * 1000, 0.5), 1.5);

  // 1 hour 31 mins elapsed, 0.5 increment -> 2.0
  assert.equal(calculateRoundedHours((3600 + 31 * 60) * 1000, 0.5), 2.0);

  // Default increment 0.5 fallback
  assert.equal(calculateRoundedHours((3600 + 15 * 60) * 1000, null), 1.5);
  assert.equal(calculateRoundedHours((3600 + 15 * 60) * 1000, 'invalid'), 1.5);
  assert.equal(calculateRoundedHours((3600 + 15 * 60) * 1000, -1), 1.5);
});

test('createPomodoroState and normalizePomodoroConfig enforce bounds and defaults', () => {
  const state = createPomodoroState();
  assert.equal(state.phase, 'work');
  assert.equal(state.running, false);
  assert.equal(state.durationSecs, 25 * 60);
  assert.equal(state.remainingSecs, 25 * 60);
  assert.equal(state.currentSession, 1);
  assert.equal(state.completedSessions, 0);
  assert.equal(state.config.workMinutes, 25);
  assert.equal(state.config.shortBreakMinutes, 5);
  assert.equal(state.config.longBreakMinutes, 15);
  assert.equal(state.config.sessionsBeforeLongBreak, 4);

  const clamped = normalizePomodoroConfig({
    workMinutes: 999,
    shortBreakMinutes: 0,
    longBreakMinutes: -10,
    sessionsBeforeLongBreak: 50,
  });
  assert.equal(clamped.workMinutes, 180);
  assert.equal(clamped.shortBreakMinutes, 1);
  assert.equal(clamped.longBreakMinutes, 1);
  assert.equal(clamped.sessionsBeforeLongBreak, 12);
});

test('formatPomodoroTime and calculatePomodoroRingOffset format countdowns and SVG arc accurately', () => {
  assert.equal(formatPomodoroTime(1500), '25:00');
  assert.equal(formatPomodoroTime(65), '01:05');
  assert.equal(formatPomodoroTime(0), '00:00');
  assert.equal(formatPomodoroTime(3661), '01:01:01');

  // Draining ring (DOC-02): full remaining time -> offset 0 (full ring visible)
  assert.equal(calculatePomodoroRingOffset(1500, 1500, 326.72), 0);
  // Halfway through session -> offset = half circumference (163.36)
  assert.equal(calculatePomodoroRingOffset(750, 1500, 326.72), 163.36);
  // Completed session (0 remaining) -> offset = full circumference (ring drained)
  assert.equal(calculatePomodoroRingOffset(0, 1500, 326.72), 326.72);
});

test('startPausePomodoro and drift-free timestamp countdown math', () => {
  const pomo = createPomodoroState({ workMinutes: 25 });
  const t0 = 1_000_000;

  // Start timer at t0
  startPausePomodoro(pomo, t0);
  assert.equal(pomo.running, true);
  assert.equal(pomo.startedAt, t0);

  // 10 minutes (600s) later
  const t1 = t0 + 600 * 1000;
  assert.equal(getPomodoroRemainingSecs(pomo, t1), 900);
  assert.equal(getPomodoroUnloggedWorkSecs(pomo, t1), 600);

  // Pause at t1
  startPausePomodoro(pomo, t1);
  assert.equal(pomo.running, false);
  assert.equal(pomo.remainingSecs, 900);

  // Time passes while paused -> remaining stays 900
  const t2 = t1 + 300 * 1000;
  assert.equal(getPomodoroRemainingSecs(pomo, t2), 900);

  // Resume at t2 and run 300s more
  startPausePomodoro(pomo, t2);
  const t3 = t2 + 300 * 1000;
  assert.equal(getPomodoroRemainingSecs(pomo, t3), 600);
  assert.equal(getPomodoroUnloggedWorkSecs(pomo, t3), 900);
});

test('advancePomodoroPhase cycles through Work -> Short Break -> Long Break after N sessions', () => {
  const pomo = createPomodoroState({
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    sessionsBeforeLongBreak: 4,
    autoStartBreaks: true,
    autoStartWork: false,
  });

  // Session 1 completes -> Short Break (auto-started)
  let res = advancePomodoroPhase(pomo, true, 2_000_000);
  assert.equal(res.finishedPhase, 'work');
  assert.equal(res.nextPhase, 'shortBreak');
  assert.equal(res.unloggedWorkSecs, 1500);
  assert.equal(pomo.completedSessions, 1);
  assert.equal(pomo.currentSession, 1);
  assert.equal(pomo.running, true);
  assert.equal(pomo.durationSecs, 300);

  // Short Break 1 completes -> Work Session 2 (autoStartWork is false)
  res = advancePomodoroPhase(pomo, true, 2_300_000);
  assert.equal(res.nextPhase, 'work');
  assert.equal(pomo.currentSession, 2);
  assert.equal(pomo.running, false);

  // Complete Sessions 2 & 3
  advancePomodoroPhase(pomo, true, 3_000_000); // -> shortBreak 2
  advancePomodoroPhase(pomo, true, 3_300_000); // -> work 3
  advancePomodoroPhase(pomo, true, 4_000_000); // -> shortBreak 3
  advancePomodoroPhase(pomo, true, 4_300_000); // -> work 4
  assert.equal(pomo.currentSession, 4);

  // Session 4 completes -> Long Break!
  res = advancePomodoroPhase(pomo, true, 5_000_000);
  assert.equal(res.nextPhase, 'longBreak');
  assert.equal(pomo.completedSessions, 4);
  assert.equal(pomo.totalFocusSecsToday, 4 * 1500);
  assert.equal(pomo.durationSecs, 15 * 60);

  // Long Break completes -> resets cycle back to Work Session 1
  res = advancePomodoroPhase(pomo, true, 6_000_000);
  assert.equal(res.nextPhase, 'work');
  assert.equal(pomo.currentSession, 1);
});

test('resetPomodoroPhase, switchPomodoroPhase, and updatePomodoroConfig', () => {
  const pomo = createPomodoroState(POMODORO_PRESETS.classic);
  startPausePomodoro(pomo, 1000);
  resetPomodoroPhase(pomo);
  assert.equal(pomo.running, false);
  assert.equal(pomo.remainingSecs, 25 * 60);

  switchPomodoroPhase(pomo, 'longBreak');
  assert.equal(pomo.phase, 'longBreak');
  assert.equal(pomo.remainingSecs, 15 * 60);

  // Updating config while untouched updates current phase duration immediately
  updatePomodoroConfig(pomo, POMODORO_PRESETS.deep);
  assert.equal(pomo.config.workMinutes, 50);
  assert.equal(pomo.config.longBreakMinutes, 25);
  assert.equal(pomo.durationSecs, 25 * 60);
  assert.equal(pomo.remainingSecs, 25 * 60);
  assert.ok(POMODORO_PHASES.work && POMODORO_PHASES.shortBreak && POMODORO_PHASES.longBreak);
});

test('FUNC-03 & FUNC-04: Pomodoro persistence hydration, midnight stats reset, and sprint rounding', () => {
  const t0 = 10_000_000;
  const pomo = createPomodoroState(POMODORO_PRESETS.sprint, '2026-11-20');
  pomo.completedSessions = 3;
  pomo.totalFocusSecsToday = 2700;
  startPausePomodoro(pomo, t0);

  const saved = serializePomodoroState(pomo, '2026-11-20');
  // Hydrate 2 minutes later on same day -> keeps daily stats & advances countdown drift-free
  const sameDay = hydratePomodoroState(saved, POMODORO_PRESETS.sprint, '2026-11-20', t0 + 120_000);
  assert.equal(sameDay.running, true);
  assert.equal(sameDay.completedSessions, 3);
  assert.equal(sameDay.totalFocusSecsToday, 2700);
  assert.equal(getPomodoroRemainingSecs(sameDay, t0 + 120_000), 15 * 60 - 120);

  // Hydrate on a new day -> resets daily stats
  const nextDay = hydratePomodoroState(saved, POMODORO_PRESETS.sprint, '2026-11-21', t0 + 120_000);
  assert.equal(nextDay.completedSessions, 0);
  assert.equal(nextDay.totalFocusSecsToday, 0);
  assert.equal(nextDay.statsDate, '2026-11-21');

  // Explicit midnight reset helper
  resetPomodoroDailyStats(sameDay, '2026-11-21');
  assert.equal(sameDay.completedSessions, 0);
  assert.equal(sameDay.totalFocusSecsToday, 0);

  // ADHD Sprint (15m = 900s) logs 0.25h even under 0.5h hourIncrement (no 2x inflation)
  assert.equal(calculatePomodoroLogHours(15 * 60, 0.5), 0.25);
  // Classic 25m logs 0.5h under 0.5h increment
  assert.equal(calculatePomodoroLogHours(25 * 60, 0.5), 0.5);
  // Deep Work 50m logs 1.0h under 0.5h increment
  assert.equal(calculatePomodoroLogHours(50 * 60, 0.5), 1.0);
});

test('Overlay timer snapshot ignores stale/off-sheet row timers and converts elapsed ms accurately', () => {
  const now = 20_000_000_000;
  const idlePomo = createPomodoroState(POMODORO_PRESETS.sprint, '2026-12-10');

  // Stale running row timer from 133 days ago not in activeRowTimerIds must NOT activate pill
  const timers = {
    'stale-old-row': { elapsed: 0, running: true, startedAt: now - 3200 * 3600 * 1000 },
  };
  const idleSnap = selectOverlayTimerSnapshot({
    pomodoroState: idlePomo,
    timers,
    activeRowTimerIds: new Set(['today-row-1']),
    now,
  });
  assert.equal(idleSnap.active, false);
  assert.equal(idleSnap.mode, 'idle');

  // Active row timer on today's sheet: elapsed is stored in ms (65_000ms) + 10_000ms running = 75s -> 01:15
  timers['today-row-1'] = { elapsed: 65_000, running: true, startedAt: now - 10_000 };
  assert.equal(getRowTimerElapsedSecs(timers['today-row-1'], now), 75);
  const rowSnap = selectOverlayTimerSnapshot({
    pomodoroState: idlePomo,
    timers,
    activeRowTimerIds: new Set(['today-row-1']),
    now,
  });
  assert.equal(rowSnap.active, true);
  assert.equal(rowSnap.running, true);
  assert.equal(rowSnap.mode, 'timer');
  assert.equal(rowSnap.label, 'TIMER');
  assert.equal(rowSnap.timeStr, '01:15');

  // Running Pomodoro takes priority over running row timer
  startPausePomodoro(idlePomo, now - 5_000);
  const pomoSnap = selectOverlayTimerSnapshot({
    pomodoroState: idlePomo,
    timers,
    activeRowTimerIds: new Set(['today-row-1']),
    now,
  });
  assert.equal(pomoSnap.active, true);
  assert.equal(pomoSnap.running, true);
  assert.equal(pomoSnap.mode, 'pomodoro-work');
  assert.equal(pomoSnap.label, 'FOCUS');
  assert.equal(pomoSnap.timeStr, '14:55');

  // Prune orphaned row timers removes deleted rows while keeping saved sheet rows and __pomodoro
  const mixedTimers = {
    __pomodoro: { phase: 'work' },
    'stale-deleted-row': { elapsed: 5000, running: true, startedAt: now - 1000 },
    'today-row-1': { elapsed: 65_000, running: false, startedAt: null },
  };
  const removed = pruneOrphanedRowTimers(mixedTimers, {
    '2026-12-10': [{ timerId: 'today-row-1', task: 'Work', hours: 0 }],
  });
  assert.equal(removed, 1);
  assert.ok(mixedTimers.__pomodoro);
  assert.ok(mixedTimers['today-row-1']);
  assert.equal(mixedTimers['stale-deleted-row'], undefined);
});
