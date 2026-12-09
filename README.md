<p align="center">
  <img width="140" height="140" alt="ChronoWard Icon" src="https://github.com/user-attachments/assets/29eeee54-4ac1-4472-9f79-7a1cdb2c4c97" />
</p>

# ChronoWard 2.0 ⏱️

> **A friendly, super simple, zero-stress time tracker built for everyday people and neurodivergent brains (ADHD, ASD, & PDA).**  
> Protect your time, stay focused, and track your goals without guilt trips, strict bosses, or complicated setups!

---

## 🤔 Why ChronoWard?

Have you ever downloaded a productivity app, used it for a few days, and then forgot it existed? Or opened a time tracker only to feel overwhelmed by endless lists, red warning marks, and broken streak counters?

**You’re not alone, and your brain isn't broken.**

Most time trackers are built like strict bosses. They demand your constant attention, spam you with loud alerts, and make you feel guilty when you take a break or miss a day.

**ChronoWard is different.** It works *with* your brain, not against it. It keeps time tracking fast, visual, gentle, and stress-free.

---

## ✨ Features You'll Love

### ⚡ 1. Super-Fast Quick Capture HUD (`Ctrl+Shift+Space`)
Logging time shouldn't interrupt your focus. Press **`Ctrl+Shift+Space`** anywhere on your computer to open a lightweight M3 glassmorphic quick-log bar. Type what you're working on, optionally add a category or ticket number, hit `Enter`, and get back to your flow in less than 2 seconds.

### 🍅 2. Pomodoro Focus Mode (Zero Distractions)
Looking at a long table of 20 tasks can cause instant overwhelm and brain freeze. Click **`🍅 Pomodoro`** mode to hide all background clutter and focus on one active task card at a time — complete with presets (`Classic 25/5/15`, `Deep Work 50/10/25`, `ADHD Sprint 15/3/10`), customizable work/break intervals, cycle tracking, Web Audio chimes, automatic sheet logging, and full keyboard controls (`Space`, `R`, `S`, `Esc`).

### ⭕ 3. Visual Time Ring (See Time Pass)
Clocks and ticking numbers can feel abstract or stressful. ChronoWard features a smooth **Visual Time Ring** around Pomodoro timers. As time moves forward, the ring gently drains/shrinks so you can visually sense time passing at a glance.

### 📅 4. Date Range Timesheet Explorer
Want to see where your time went over the past week or month? The interactive **View Timesheets** explorer (`Ctrl+2`) lets you review your work with flexible `From` and `To` date pickers, quick presets (`This Week`, `This Month`), summary stats (including Rest & Recharge days), one-click task copy, and direct day editing (`Edit Date ↵`).

### 📌 5. Live Desktop Overlay & Smart Sizing
Keep your active timer visible while working in other apps! When ChronoWard is minimized to the tray, its freestanding desktop overlay expands into a compact M3 glassmorphic **live timer pill** showing your active Pomodoro or row timer countdown, and smoothly collapses back into a compact `36×36` quick-restore dock icon after 5 seconds when idle. Supports 6 customizable screen positions with automatic multi-monitor and taskbar clearance.

### 🎨 6. Material Design 3 Dynamic Themes & Weekly Auto-Rotation
Staring at the exact same screen every single day leads to app fatigue. ChronoWard ships with a zero-dependency **Material Design 3** tonal color engine featuring 10 curated palettes (including OLED Void and Light Mode), full Dark / Light / Auto scheme switching, a **Custom M3 Seed Color** picker, WCAG AA contrast across every theme, and optional **7-day automatic theme rotation**.

### 💬 7. Friendly Reminders & Zero Guilt
No loud alarms, scary red failure markers, or broken streak penalties. Unlogged days are gently framed as **Rest & Recharge** periods, deleted rows support 5-second **Undo** snackbars, and notifications stay calm and encouraging so you remain in control of your day.

---

## 🔒 100% Private, Secure & Local-First

- **Stays on Your Workstation**: Your data never leaves your computer. No user accounts, sign-ups, or cloud servers required.
- **Bank-Grade Encryption**: Protects `sheets.json`, `timers.json`, and `settings.json` on disk using AES-256-GCM encryption (`OsRng` 96-bit nonces) backed by your computer's native system keychain (Windows DPAPI, macOS Keychain, or Linux `libsecret`).
- **Strict Isolation & Hardening**: Enforces strict `script-src 'self'; style-src 'self'; connect-src 'none'` CSP, least-privilege per-window Tauri capabilities, window-label IPC ACLs, command-level downgrade protection, atomic disk writes, and CSV formula injection neutralization.
- **Zero Ads, Telemetry, or Tracking**: Fully functional offline without an internet connection.

---

## ⌨️ Easy Keyboard Shortcuts

| Shortcut | What It Does |
| :--- | :--- |
| `Ctrl+Shift+Space` | Pop open the Quick Capture HUD from anywhere on your computer |
| `Ctrl+N` | Add a new task row |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | Switch between **Sheet**, **View Timesheets**, and **Settings** |
| `Ctrl+Shift+D` | Toggle Detailed Mode (Ticket # & Description) |
| `Ctrl+Shift+P` | Toggle Project Mode (Row Timers) |
| `Ctrl+S` | Save your timesheet to disk |
| `Ctrl+E` | Export your timesheet to a clean CSV spreadsheet |
| `Alt+Left` / `Alt+Right` | Navigate back or forward a day in your calendar |
| `Alt+T` | Jump back to Today |
| `Space` / `R` / `S` *(Pomodoro)* | Start/Pause, Reset phase, or Skip to next Pomodoro phase |
| `?` | Show interactive keyboard shortcuts guide |
| `Escape` | Close open modal / exit Pomodoro Focus Mode / close HUD |

---

## 💻 How to Run & Build

### System Requirements
- [Node.js](https://nodejs.org/) (v18 or newer)
- [Rust](https://rustup.rs/)

### Development Mode
```bash
npm install
npm run tauri dev
```

### Verification Suite
```powershell
pwsh -File .icm/scripts/run_tests.ps1
```
Runs frontend unit tests (`npm test`), Rust unit tests (`cargo test`), Clippy (`-D warnings`), and Cargo Audit (`--deny unsound`).

### Production Build
```bash
npm run tauri build
```
Generates native Windows installers (`.exe` / `.msi`). *(Note: Windows is the primary supported distribution target. Linux distribution is currently held pending upstream Tauri `glib 0.20` resolution for `RUSTSEC-2024-0429`; see [SECURITY.md](SECURITY.md).)*

---

## 📝 License

Free and open-source under the [MIT License](LICENSE).
