# Architecture & Sprint Blueprint: KeyCraft (Local Piano Tutor)

## 1. Product Vision & Core Pillars
**KeyCraft** is a local-first, standalone Windows desktop application (`.exe`) designed to teach real piano through progressive scaffolding, micro-looping, and arcade-style feedback—without subscription walls, internet dependencies, or mandatory skill-gating.

### Core Mechanics
1. **Interactive Onboarding & Piano Intro:** A guided first-launch tutorial introducing physical key layout (Middle C, octaves, sharps/flats), posture/finger numbering (1–5), and app controls (works with USB MIDI keyboards or a QWERTY keyboard fallback).
2. **Bite-Sized Segment Chunking:** Every song is broken into playable 4-to-8 bar segments (*Intro*, *Verse*, *Chorus*) that can be looped individually or stitched together.
3. **4-Stage Progressive Tutor (Fade-Out Scaffolding):**
   - **Stage 1 — Watch & Listen (Demo):** Auto-plays the segment while highlighting keys and finger hints.
   - **Stage 2 — Wait-Mode (Full Guide):** Falling notes pause at the strike line until the player presses the required key(s).
   - **Stage 3 — Ghost Mode (Adaptive Aid):** Notes scroll in real time with key highlights hidden *unless* the player hits a wrong key or hesitates past a threshold (`1.5s`), triggering a gentle visual nudge.
   - **Stage 4 — Blind Mastery:** No falling notes or key highlights—just a metronome/backing track and progress bar.
4. **Guitar-Hero / Arcade Mode:** Continuous scrolling falling-note gameplay with timing hit-windows (`Perfect`, `Great`, `Good`, `Miss`), combo streaks, and score multipliers.
5. **Hand Isolation Modes:** Practice **Right Hand**, **Left Hand**, or **Both Hands** (with optional auto-accompaniment for the inactive hand).
6. **Open-Access Difficulty Recommendations:** All songs and segments are playable from Day 1. An algorithmic difficulty engine rates every segment (`Lv. 1` to `Lv. 10`) and displays a non-blocking recommendation badge when a player attempts content above their current profile level.

---

## 2. System Architecture & Tech Stack

```text
+-----------------------------------------------------------------------+
|                        Tauri v2 Desktop Shell (.exe)                  |
|                                                                       |
|  +---------------------------------+  +----------------------------+  |
|  |     Frontend (React + TS)       |  |    Rust Core Backend       |  |
|  |                                 |  |                            |  |
|  |  - HTML5 Canvas Note Renderer   |  |  - Hardware MIDI (midir)   |  |
|  |  - Interactive Virtual Keyboard |  |  - MIDI Parser (midly)     |  |
|  |  - Segment Slicer / Studio UI   |  |  - Difficulty Analyzer     |  |
|  |  - Audio Engine (spessasynth)   |  |  - SQLite Persistence      |  |
|  +----------------+----------------+  +-------------+--------------+  |
|                   |                                 |                 |
|                   +------- Tauri IPC / Events ------+                 |
+-----------------------------------------------------------------------+
         |                                                     |
         v                                                     v
[ SoundFont (.sf2) ]                                 [ USB MIDI Keyboard ]
[ Local Audio Out  ]                                 [ Local .mid / SQLite]
```

### Component Breakdown
* **Application Shell:** **Tauri v2 (Rust + TypeScript/React)** — Produces a lightweight native Windows `.exe` (`~15–25 MB` including bundled assets) using WebView2, avoiding Chromium bloat.
* **Hardware MIDI I/O (`midir` crate):** Runs on a dedicated high-priority Rust background thread polling USB MIDI devices at sub-millisecond intervals. Emits `midi://note-on`, `midi://note-off`, and `midi://cc` (sustain pedal) events directly to the frontend. Includes a **QWERTY-to-MIDI virtual mapper** (`A-W-S-E-D-F-T-G-Y-H-U-J-K`) for testing without hardware.
* **MIDI File Parsing & Slicing (`midly` crate):** Parses Standard MIDI Files (`.mid` Format 0 and Format 1), resolves tempo changes (`SetTempo` meta events) into exact millisecond timestamps, and exports sliced segment metadata to `.lesson.json`.
* **Audio Synthesis (`spessasynth_lib` + `.sf2`):** Runs inside a WebAudio `AudioWorklet` using a bundled lightweight acoustic piano SoundFont (`~8–12 MB`, e.g., *Salamander Light Piano* or *GeneralUser GS*). Supports 64-voice polyphony, velocity curves, and sustain pedal resonance. Users can drop custom `.sf2` files into `%APPDATA%/KeyCraft/soundfonts/`.
* **60fps Visual Engine (HTML5 `<canvas>`):** Renders falling note bars, measure gridlines, hit particles, and dynamic key highlights at 60/120fps without React DOM re-render overhead.
* **Local Storage (`rusqlite`):** Embedded SQLite database storing user XP, level, segment mastery tiers, high scores, note streaks, and error heatmaps.

### Audio Engine Considerations & Safeguards
* **Format Distinction (`.mid` vs. `.sf2`):** All song notation data is stored in `.mid` files (which contain pitch, timing, velocity, and track separation rather than flat audio waveforms), while `.sf2` SoundFont files provide realistic sampled instrument voices synthesized in real time.
* **Latency Management:** WebAudio `AudioWorklet` delivers `~10–20ms` latency on Windows. The architecture isolates audio playback behind an interface so native Rust audio (`cpal` + `rustysynth`) can be swapped in if lower WASAPI latency is ever required.
* **Polyphony Cap:** Voice count is capped at 64 simultaneous voices to prevent audio crackling during heavy sustain-pedal passages.

---

## 3. Core Engine Specifications

### 3.1 Tutor & Arcade State Machine
Every active practice session runs a deterministic state loop driven by `performance.now()` synced to audio playback time:

| Mode | Scroll Behavior | Miss / Hesitation Rule | Completion Criteria |
| :--- | :--- | :--- | :--- |
| **1. Demo** | Constant tempo (`60% / 80% / 100%`) | Auto-triggers audio & key glow | Reaches end of segment |
| **2. Wait-Mode** | Pauses when target note reaches Strike Line (`Y = 0`) | Highlights target key(s) & finger numbers indefinitely until played | All target notes struck |
| **3. Ghost Mode** | Constant tempo; key glows hidden by default | **Hesitation Trigger:** If `now - note.startTime > 1500ms` without input OR wrong key pressed -> re-illuminates target key(s) and logs an `assist_count` | Completes loop; `0 assists` earns **No-Peek Bonus** |
| **4. Blind Test** | Constant tempo; falling notes & key glows disabled | Metronome + visual beat bar only; records pitch & timing accuracy | Accuracy `>= 85%` unlocks mastery badge |
| **5. Arcade (Guitar-Hero)** | Constant tempo; notes do not pause | Hit windows: `Perfect (±45ms)`, `Great (±90ms)`, `Good (±150ms)`, `Miss (>150ms)` | Survives track; awards letter rank (`S / A / B / C`) & streak score |

### 3.2 Hand Separation Logic
When loading a `.mid` file:
1. **Multi-Track Detection:** If the MIDI contains `>= 2` note tracks, Track 1 maps to **Right Hand (Treble)** and Track 2 maps to **Left Hand (Bass)** by default (user-swappable in the Slicer UI).
2. **Single-Track Auto-Split:** If a Format 0 MIDI has all notes on one track, notes `>= C4 (MIDI 60)` assign to Right Hand and `< C4` assign to Left Hand.
3. **Practice Behavior:**
   - `Both Hands`: Both tracks active for player input.
   - `Right Only` / `Left Only`: Selected hand is active for scoring/waiting; inactive hand can be toggled between **Auto-Play Accompaniment** (played by synth for musical context) or **Muted**.

### 3.3 In-App MIDI Segment Slicer & `.lesson.json` Spec
Users import raw `.mid` files into the **Lesson Studio** view:
* **Auto-Slicer:** Automatically divides the song every **4 bars** or **8 bars** based on time signature (`4/4`, `3/4`, `6/8`).
* **Manual Adjustments:** Click-and-drag slice markers on a mini piano-roll overview, merge/split segments, rename sections, and assign optional finger hints (`1–5`).
* **Sidecar File (`song_name.lesson.json`):** Saved alongside the `.mid` file so custom lessons can be backed up or shared easily.

```json
{
  "version": "1.0",
  "title": "Minuet in G Major",
  "composer": "J.S. Bach",
  "midiFile": "minuet_in_g.mid",
  "bpm": 116,
  "timeSignature": [3, 4],
  "handMapping": { "rightTrack": 0, "leftTrack": 1 },
  "segments": [
    {
      "id": "seg_01",
      "name": "Opening Theme A",
      "startBar": 1,
      "endBar": 8,
      "suggestedLevel": 2,
      "metrics": { "nps": 2.4, "maxPolyphony": 2, "maxJumpSemitones": 7 }
    }
  ]
}
```

### 3.4 Algorithmic Difficulty Scoring (`Lv. 1–10`)
Calculated automatically on MIDI import per segment:
* **Notes Per Second (NPS):** Measures raw speed at 100% BPM.
* **Polyphony Factor:** Single-note melodies (`1.0x`), two-note intervals (`1.4x`), 3+ note chords (`1.8x`).
* **Interval Leap Penalty:** Large pitch jumps (`> 12 semitones` / 1 octave) increase hand-repositioning difficulty.
* **Non-Blocking Guidance:** If `segment.suggestedLevel > user.level`, the launch card displays:
  > *"Suggested Lv. 4 (You are Lv. 1) — Open to play! Tip: Try 60% Speed + Right Hand first."*

---

## 4. Gamification & Progression System

1. **Speed Tiers (Per Segment):**
   - **Bronze:** Pass at `60%` tempo
   - **Silver:** Pass at `80%` tempo
   - **Gold:** Pass at `100%` tempo
2. **XP & Player Leveling:**
   - `Segment XP = BaseXP (100) × SpeedMultiplier (0.6 / 0.8 / 1.0) × ModeMultiplier (Wait: 1.0x, Ghost: 1.3x, Blind: 1.8x, Arcade: 1.2x)`
   - **No-Peek Bonus:** `+25% XP` when completing Ghost Mode with `0` hesitation triggers.
3. **Streaks & Spaced Review ("Rust-Buster"):**
   - Tracks consecutive hit notes (`Current Streak` / `Best Streak`) and daily practice streak.
   - Queries SQLite for segments with high historical `assist_count` or >7 days since last play to generate a 3-minute daily warmup.

---

## 5. UI Views & Navigation

1. **Home / Dashboard:** Daily warmup ("Rust-Buster"), current Player Level/XP bar, daily streak counter, and "Continue Last Song" quick-launch card.
2. **Interactive Onboarding (First-Run & Help Tab):**
   - Step 1: Connect USB MIDI device (with live key-press tester) or enable QWERTY fallback.
   - Step 2: Interactive 60-second tour of Middle C, octaves, and the 4 Tutor Fade stages.
3. **Song Library:** Filterable grid of bundled and user-imported `.mid` songs showing `Suggested Level`, completion percentage, and Bronze/Silver/Gold segment medals.
4. **Practice Stage (Core View):**
   - Top HUD: Mode switcher (`Demo / Wait / Ghost / Blind / Arcade`), Speed slider (`50%–125%`), Hand toggle (`Left / Right / Both`), Loop A-B toggle, and Metronome toggle.
   - Center Canvas: Falling note highway with measure markers and hit feedback.
   - Bottom Keyboard: 88-key (auto-zoomed to active song range) interactive piano with dynamic target highlights and pressed-key animations.
5. **Lesson Studio (MIDI Slicer):** Drag-and-drop `.mid` importer, waveform/piano-roll bar timeline, auto-chunk button (`4-bar` / `8-bar`), track-to-hand assignment, and `.lesson.json` exporter.
6. **Settings:** MIDI input device selector, audio latency offset (`ms` calibration), SoundFont (`.sf2`) selector, and volume mixer (Piano vs. Metronome vs. Backing Hand).

---

## 6. SQLite Database Schema (`keycraft.db`)

```sql
CREATE TABLE user_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    daily_streak INTEGER NOT NULL DEFAULT 0,
    last_practice_date TEXT,
    audio_offset_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE songs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    composer TEXT,
    file_path TEXT NOT NULL,
    lesson_json_path TEXT NOT NULL,
    suggested_level INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE segment_progress (
    song_id TEXT NOT NULL,
    segment_id TEXT NOT NULL,
    hand_mode TEXT NOT NULL, -- 'RIGHT', 'LEFT', 'BOTH'
    best_speed_tier TEXT DEFAULT 'NONE', -- 'NONE', 'BRONZE', 'SILVER', 'GOLD'
    highest_tutor_stage INTEGER DEFAULT 0, -- 1..4
    arcade_high_score INTEGER DEFAULT 0,
    best_streak INTEGER DEFAULT 0,
    total_assists_triggered INTEGER DEFAULT 0,
    last_played_at TEXT,
    PRIMARY KEY (song_id, segment_id, hand_mode),
    FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
);
```

---

## 7. Directory Structure

```text
keycraft/
├── src-tauri/                  # Rust Backend
│   ├── Cargo.toml              # tauri, midir, midly, rusqlite, serde
│   ├── tauri.conf.json         # Bundle config (.exe packaging & resources)
│   ├── resources/
│   │   ├── soundfonts/         # Bundled default piano.sf2 (~10MB)
│   │   └── starter_packs/      # Bundled public-domain .mid + .lesson.json
│   └── src/
│       ├── main.rs             # App entry & Tauri state setup
│       ├── midi_io.rs          # midir hardware listener & device hot-plug
│       ├── midi_parser.rs      # midly parsing, bar slicing & difficulty calc
│       └── db.rs               # SQLite migrations & XP/progress queries
├── src/                        # React + TypeScript Frontend
│   ├── audio/
│   │   └── synthEngine.ts      # spessasynth_lib AudioWorklet wrapper
│   ├── canvas/
│   │   └── FallingNotes.ts     # 60fps HTML5 Canvas renderer & hit-window math
│   ├── engine/
│   │   └── tutorStateMachine.ts# Wait, Ghost, Blind & Arcade logic
│   ├── components/
│   │   ├── VirtualKeyboard.tsx # Responsive piano keys + QWERTY fallback
│   │   ├── OnboardingModal.tsx # Interactive piano & app tutorial
│   │   └── SegmentSlicer.tsx   # Visual MIDI bar chunker & hand mapper
│   └── App.tsx
└── architecture.md
```

---

## 8. Sprint Worklog Rough Draft

### Sprint 1: Foundation, MIDI I/O & Audio Pipeline
- [ ] Initialize Tauri v2 + React + TypeScript project scaffold.
- [ ] Implement Rust `midir` device discovery and real-time `note-on` / `note-off` IPC event streaming.
- [ ] Build QWERTY-to-MIDI keyboard fallback listener for hardware-free testing.
- [ ] Integrate `spessasynth_lib` WebAudio engine with bundled `.sf2` piano SoundFont and verify `<20ms` perceived audio latency.
- [ ] Build interactive `VirtualKeyboard` UI component reflecting live MIDI input.

### Sprint 2: MIDI Parsing, Falling-Note Canvas & Tutor Core
- [ ] Implement `midly` parser in Rust to convert `.mid` ticks into millisecond note events with tempo-map support.
- [ ] Build 60fps HTML5 `<canvas>` falling-note renderer synced to audio clock + tempo scaling (`50%–125%`).
- [ ] Implement **Stage 1 (Demo)** and **Stage 2 (Wait-Mode)** in `tutorStateMachine.ts`.
- [ ] Add **Hand Separation** (`Right / Left / Both` + auto-accompaniment toggle).

### Sprint 3: Adaptive Tutor, Arcade Mode & Onboarding
- [ ] Implement **Stage 3 (Ghost Mode)** with `1.5s` hesitation detection and wrong-key visual nudges.
- [ ] Implement **Stage 4 (Blind Mastery)** with metronome and accuracy grading.
- [ ] Add **Guitar-Hero / Arcade Mode** (`Perfect / Great / Good / Miss` timing windows, combo counter, score multiplier).
- [ ] Build the **Interactive Onboarding Tutorial** (MIDI setup check, Middle C intro, 60-second guided walkthrough).

### Sprint 4: In-App MIDI Segment Slicer & Difficulty Analyzer
- [ ] Build automatic 4-bar / 8-bar MIDI chunker and algorithmic difficulty scorer (`Lv. 1–10`).
- [ ] Create **Lesson Studio UI** for visual bar slicing, track-to-hand assignment, and `.lesson.json` export.
- [ ] Curate and bundle 5–8 public-domain classical starter `.mid` songs (Bach, Beethoven, Mozart, Chopin) with pre-sliced `.lesson.json` files.

### Sprint 5: SQLite Persistence, Gamification & `.exe` Packaging
- [ ] Implement SQLite schema (`user_profile`, `songs`, `segment_progress`).
- [ ] Wire up XP calculation, Player Leveling, Bronze/Silver/Gold Speed Tiers, and non-blocking `Suggested Level` badges.
- [ ] Build **Home Dashboard** with daily streak tracker and "Rust-Buster" spaced-review warmup selector.
- [ ] Configure `tauri.conf.json` to bundle `.sf2` and starter `.mid` assets, test clean install on Windows, and build standalone `.exe`.
