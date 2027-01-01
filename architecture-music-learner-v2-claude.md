# Architecture & Sprint Blueprint: KeyCraft (Local Piano Tutor)

## 1. Product Vision & Core Pillars
**KeyCraft** is a local-first, standalone Windows desktop application (`.exe`) designed to teach real piano through progressive scaffolding, micro-looping, and arcade-style feedback—without subscription walls, internet dependencies, or mandatory skill-gating.

### Core Mechanics
1. **Interactive Onboarding & Piano Intro:** A guided first-launch tutorial introducing physical key layout (Middle C, octaves, sharps/flats), posture/finger numbering (1–5), and app controls (works with USB MIDI keyboards or a limited QWERTY fallback).
2. **Bite-Sized Segment Chunking:** Every song is broken into playable 4-to-8 bar segments (*Intro*, *Verse*, *Chorus*) that can be looped individually or stitched together.
3. **4-Stage Progressive Tutor (Fade-Out Scaffolding):**
   - **Stage 1 — Watch & Listen (Demo):** Auto-plays the segment while highlighting keys and finger hints.
   - **Stage 2 — Wait-Mode (Full Guide):** Falling notes pause at the strike line until the player presses the required key(s).
   - **Stage 3 — Ghost Mode (Adaptive Aid):** Notes scroll with key highlights hidden and wait at the strike line. A wrong key, or `1.5s` of hesitation, reveals a gentle hint.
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
* **Application Shell:** **Tauri v2 (Rust + TypeScript/React)** — Produces a lightweight native Windows `.exe` (installer roughly `35–50 MB` with a ~30 MB SoundFont; measure in Sprint 0) using WebView2, avoiding Chromium bloat.
* **Hardware MIDI I/O (`midir` crate):** Runs receiving input through `midir` callbacks. `midir` has no hot-plug events, so re-list ports every 1–2 s and reconnect. Emits `midi://note-on`, `midi://note-off`, and `midi://cc` (sustain pedal) events directly to the frontend. Includes a **QWERTY-to-MIDI virtual mapper** (`A-W-S-E-D-F-T-G-Y-H-U-J-K`) for testing without hardware, with `Z`/`X` to shift octave. Fixed velocity; many PC keyboards drop keys in chords.
* **MIDI File Parsing & Slicing (`midly` crate):** Parses Standard MIDI Files (`.mid` Format 0 and Format 1), resolves tempo changes (`SetTempo` meta events) into exact millisecond timestamps, and exports sliced segment metadata to `.lesson.json`.
* **Audio Synthesis (`spessasynth_lib` + `.sf2`):** Runs inside a WebAudio `AudioWorklet` using a bundled lightweight acoustic piano SoundFont (default *GeneralUser GS*, ~30 MB, under its own license; a Salamander variant is an option if its CC BY attribution is shown in an About screen). Supports 64-voice polyphony, velocity curves, and sustain pedal resonance. Users can drop custom `.sf2` files into `%APPDATA%/KeyCraft/soundfonts/`.
* **60fps Visual Engine (HTML5 `<canvas>`):** Renders falling note bars, measure gridlines, hit particles, and dynamic key highlights at 60/120fps without React DOM re-render overhead.
* **Local Storage (`rusqlite`):** Embedded SQLite database storing user XP, level, segment mastery tiers, high scores, note streaks, and error heatmaps.

### Audio Engine Considerations & Safeguards
* **Format Distinction (`.mid` vs. `.sf2`):** All song notation data is stored in `.mid` files (which contain pitch, timing, velocity, and track separation rather than flat audio waveforms), while `.sf2` SoundFont files provide realistic sampled instrument voices synthesized in real time.
* **Latency Management:** WebAudio `AudioWorklet` latency on Windows varies by device and is not guaranteed; measure it (Sprint 1) and expose a calibration offset. The architecture isolates audio playback behind an interface so native Rust audio (`cpal` + `rustysynth`) can be swapped in if lower WASAPI latency is ever required.
* **Polyphony Cap:** Voice count is capped at 64 simultaneous voices to prevent audio crackling during heavy sustain-pedal passages.

---

## 3. Core Engine Specifications

### 3.0 Clock, Matching & Note Contract (all modes depend on this)
* **Master clock:** `AudioContext.currentTime`. Song position is derived from it, never accumulated per frame.
* **Input timestamps:** MIDI and QWERTY events are converted to song time on arrival in the frontend, then shifted by `audio_offset_ms` (positive = player's input registers late, so subtract).
* **NoteEvent:** `{ id, pitch, startMs, durationMs, velocity, hand: 'L'|'R', bar, finger? }`. Times are at 100% tempo; speed is applied by the transport only.
* **Chords:** notes of the active hand(s) starting within 30 ms form one group. In Wait/Ghost a group clears when all its pitches are freshly pressed and still held, or were pressed within 250 ms of each other.
* **Repeated notes:** need a new note-on. A key already held never satisfies a later note.
* **Arcade matching:** each note-on matches the nearest unmatched note of the same pitch within ±150 ms. Unmatched presses break the combo. Only onsets are scored; note length and pedal are not.
* **Keyboard range:** if a song exceeds the connected keyboard (25/49/61 keys), offer octave transposition; if it still does not fit, suggest one-hand mode.

### 3.1 Tutor & Arcade State Machine
Every active practice session runs a deterministic state loop driven by the audio clock (see 3.0):

| Mode | Scroll Behavior | Miss / Hesitation Rule | Completion Criteria |
| :--- | :--- | :--- | :--- |
| **1. Demo** | Constant tempo (`60% / 80% / 100%`) | Auto-triggers audio & key glow | Reaches end of segment |
| **2. Wait-Mode** | Pauses when target note reaches Strike Line (`Y = 0`) | Highlights target key(s) & finger numbers indefinitely until played | All target notes struck |
| **3. Ghost Mode** | Scrolls at tempo, waits at Strike Line; key glows hidden | **Hint Trigger:** 1500ms after arriving at the line without the group clearing, OR a wrong key -> light target key(s), `assist_count += 1` (max 1 per group) | Completes loop; `0 assists` earns **No-Peek Bonus** |
| **4. Blind Test** | Constant tempo; falling notes & key glows disabled | Metronome + visual beat bar only; records pitch & timing accuracy | `notes hit within ±150ms / (total notes + extra presses) >= 85%` unlocks mastery badge |
| **5. Arcade (Guitar-Hero)** | Constant tempo; notes do not pause | Hit windows: `Perfect (±45ms)`, `Great (±90ms)`, `Good (±150ms)`, `Miss (>150ms)` | Always finishes; weighted accuracy (Perfect 100, Great 75, Good 50): `S >= 95%`, `A >= 85%`, `B >= 70%`, else `C` |

### 3.2 Hand Separation Logic
When loading a `.mid` file:
1. **Multi-Track Detection:** Ignore tracks with no notes (Format 1 track 0 is often tempo only) and the drum channel. With `>= 2` note tracks, take the two with the most notes; the higher average pitch is Right Hand. Extra tracks default to accompaniment. All user-swappable.
2. **Single-Track Auto-Split:** Notes `>= C4 (MIDI 60)` go Right, `< C4` go Left. This is a rough guess, so Lesson Studio must allow per-note reassignment.
3. **Practice Behavior:**
   - `Both Hands`: Both tracks active for player input.
   - `Right Only` / `Left Only`: Selected hand is active for scoring/waiting; inactive hand can be toggled between **Auto-Play Accompaniment** (played by synth for musical context) or **Muted**.

### 3.3 In-App MIDI Segment Slicer & `.lesson.json` Spec
Users import raw `.mid` files into the **Lesson Studio** view:
* **Auto-Slicer:** Divides the song every **4 bars** or **8 bars**, computing bar lines from the file's time-signature events (including mid-song changes). A pickup bar belongs to the first segment.
* **Manual Adjustments:** Click-and-drag slice markers on a mini piano-roll overview, merge/split segments, rename sections, and assign optional finger hints (`1–5`).
* **Storage:** Import copies the `.mid` into `%APPDATA%/KeyCraft/songs/<song_id>/`, with `lesson.json` beside it. Export produces both files for sharing.
* **Finger hints:** MIDI files carry none, so they are authored per note in `notes`, keyed by bar, beat and pitch. Without one, show no number.
* **Stable IDs:** Segment IDs are never reused. Changing a segment's bar range gives it a new ID, so old progress is not attached to different music.

```json
{
  "version": "1.0",
  "songId": "bach-minuet-g",
  "instrument": "piano",
  "title": "Minuet in G Major",
  "composer": "J.S. Bach",
  "midiFile": "minuet_in_g.mid",
  "bpm": 116,
  "timeSignature": [3, 4],
  "handMapping": { "rightTrack": 0, "leftTrack": 1 },
  "notes": [{ "bar": 1, "beat": 1, "pitch": 74, "finger": 5 }],
  "segments": [
    {
      "id": "seg_01",
      "name": "Opening Theme A",
      "startBar": 1,
      "endBar": 8,
      "suggestedLevel": 3,
      "metrics": { "nps": 2.4, "maxPolyphony": 2, "maxJumpSemitones": 7 }
    }
  ]
}
```

### 3.4 Algorithmic Difficulty Scoring (`Lv. 1–10`)
Calculated per segment on import, at 100% tempo (starting formula, tune against the starter songs):
* `nps` = note groups per second, per hand; use the busier hand.
* `poly` = 1.0 (single notes), 1.4 (two notes), 1.8 (3+ notes), from the largest group.
* `leap` = 1.0, or 1.25 if any same-hand jump exceeds 12 semitones.
* `hands` = 1.3 if both hands play, else 1.0.
* `level = clamp(round(0.6 * nps * poly * leap * hands), 1, 10)`
* **Non-Blocking Guidance:** If `segment.suggestedLevel > user.skill_level`, the launch card displays:
  > *"Suggested Lv. 4 (You are Lv. 1) — Open to play! Tip: Try 60% Speed + Right Hand first."*

---

## 4. Gamification & Progression System

A **pass** is: Wait = segment completed; Ghost = completed with assists on `<= 10%` of groups; Blind = `>= 85%`; Arcade = rank B or better. Speed tiers count only Ghost, Blind and Arcade passes.

1. **Speed Tiers (Per Segment):**
   - **Bronze:** Pass at `60%` tempo
   - **Silver:** Pass at `80%` tempo
   - **Gold:** Pass at `100%` tempo
2. **XP & Player Leveling:** XP level measures effort. `skill_level` (used for recommendations) is the highest difficulty at which 3 segments have a Silver tier with both hands, default 1.
   - `level = 1 + floor(sqrt(xp / 500))`. Repeats of the same segment and mode on the same day earn 25% XP.
   - Awarded on a pass: `Segment XP = BaseXP (100) × SpeedMultiplier (selected speed, capped at 1.0) × ModeMultiplier (Wait: 1.0x, Ghost: 1.3x, Blind: 1.8x, Arcade: 1.2x)`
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
    audio_offset_ms INTEGER NOT NULL DEFAULT 0,
    skill_level INTEGER NOT NULL DEFAULT 1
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

-- One row per finished attempt: powers streaks, daily XP rules and warmups
CREATE TABLE practice_sessions (
    id INTEGER PRIMARY KEY,
    song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    segment_id TEXT NOT NULL,
    hand_mode TEXT NOT NULL,
    mode TEXT NOT NULL,
    speed_pct INTEGER NOT NULL,
    accuracy REAL,
    assists INTEGER NOT NULL DEFAULT 0,
    passed INTEGER NOT NULL,
    xp_awarded INTEGER NOT NULL,
    missed_pitches_json TEXT, -- error heatmap
    played_at TEXT NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Version the schema with PRAGMA user_version and run migrations on startup.
-- Enable PRAGMA foreign_keys = ON.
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
│       └── db.rs               # SQLite migrations & progress queries
├── src/                        # React + TypeScript Frontend
│   ├── contracts/              # Shared types, IPC names, lesson.json schema
│   ├── audio/
│   │   └── synthEngine.ts      # spessasynth_lib AudioWorklet wrapper
│   ├── canvas/
│   │   └── FallingNotes.ts     # 60fps HTML5 Canvas renderer (drawing only)
│   ├── engine/
│   │   ├── tutorStateMachine.ts# Wait, Ghost, Blind & Arcade logic (pure, no DOM)
│   │   └── scoring.ts          # Matching, hit windows, XP, ranks (pure)
│   ├── components/
│   │   ├── VirtualKeyboard.tsx # Responsive piano keys + QWERTY fallback
│   │   ├── OnboardingModal.tsx # Interactive piano & app tutorial
│   │   └── SegmentSlicer.tsx   # Visual MIDI bar chunker & hand mapper
│   └── App.tsx
└── architecture.md
```

---

## 8. Agent Working Rules
1. `src/contracts/` and the SQL schema are the source of truth. Change them only in a dedicated task, never as a side effect.
2. One task = one branch = one owner of the files it touches.
3. Engine and scoring code is pure TypeScript with an injected clock, so it can be tested without audio, MIDI or a window.
4. A task is done only when `npm test`, `npm run typecheck`, `cargo test` and `cargo clippy` pass and its "Done when" is met.
5. Items marked **[HUMAN]** need a person with ears, hands or a real keyboard. Agents must not tick them.
6. No network calls at runtime. Ask before adding a dependency. Pin versions.

---

## 9. Sprint Plan

Order: 0 → 1 → 2 → 3 → 4 → 5 → 6 → 7. "Parallel" lists work that can be split between agents inside a sprint.

### Sprint 0: Skeleton & Contracts
- [x] Scaffold Tauri v2 + React + TS, test runners and lint.
- [x] Define `NoteEvent`, IPC event payloads and commands, `lesson.json` JSON Schema.
- [x] Add `.mid` test fixtures (Format 0, Format 1, tempo change, pickup bar, 3/4, chords).
- [x] Build an installer from the empty app.
- **Done when:** checks pass and **[HUMAN]** the installed app opens from a desktop shortcut.
- **Parallel:** none. Everything depends on this.

### Sprint 1: Input & Audio (highest technical risk)
- [x] `midir` discovery, reconnect, note-on/off and sustain events.
- [x] QWERTY fallback with octave shift, emitting the same events.
- [ ] `spessasynth_lib` AudioWorklet with bundled SoundFont, 64-voice cap, resume audio on first interaction.
- [ ] `VirtualKeyboard` reflecting live input.
- **Done when:** a simulated note sequence lights keys and triggers the synth in tests; **[HUMAN]** playing feels immediate on a real keyboard in the installed build, and unplug/replug works. If latency is bad, decide on `cpal` + `rustysynth` now.
- **Parallel:** MIDI (Rust), synth, keyboard UI.

### Sprint 2: Song Model
- [ ] `midly` parsing with tempo map and bar lines; hand assignment; 4-bar slicing.
- [ ] Load and validate `lesson.json`; copy imports into app data.
- [ ] Two starter songs with fingering.
- **Done when:** every fixture yields expected note times (±1 ms), bars and hands.
- **Parallel:** parser, schema loader, content.

### Sprint 3: Playable Core (first usable version)
- [ ] Transport on the audio clock with `50–125%` speed and A-B loop.
- [ ] Canvas falling-note highway and key highlights.
- [ ] Demo and Wait modes, hand isolation, accompaniment/mute, minimal song picker.
- **Done when:** scripted-input tests cover chords, repeated notes, wrong notes and looping; **[HUMAN]** one song is playable end to end without stuck notes.
- **Parallel:** transport + engine, renderer.

### Sprint 4: Persistence, Ghost & Blind
- [ ] SQLite schema, migrations, session logging.
- [ ] Ghost and Blind modes, metronome, scoring.
- [ ] Settings: device, volumes, latency calibration.
- **Done when:** pass rules are unit-tested and progress survives a restart.
- **Parallel:** database, modes, settings.

### Sprint 5: Arcade & Progression
- [ ] Arcade windows, combo, multiplier (`1x`, +1 per 10 hits, max `4x`), ranks, particles.
- [ ] XP, levels, speed tiers, streaks, suggestion badges.
- [ ] Dashboard with "Continue" and "Rust-Buster"; full Song Library.
- **Done when:** boundary tests pass at ±45/90/150 ms and across day changes.
- **Parallel:** arcade, progression, dashboard.

### Sprint 6: Lesson Studio
- [ ] Difficulty scorer.
- [ ] Drag-and-drop import, piano-roll, slice edit/merge/split, hand reassignment, finger hints, export.
- **Done when:** edit → save → reload is lossless and a corrupt `.mid` shows an error instead of crashing.
- **Parallel:** scorer, studio UI.

### Sprint 7: Onboarding, Content & Release
- [ ] First-run tutorial.
- [ ] Reach 5–8 starter songs; record the source and license of each MIDI file and SoundFont.
- [ ] About/licenses screen, release installer.
- **Done when:** **[HUMAN]** a clean Windows machine goes from install to first passed segment with no help.
- **Parallel:** tutorial, content.

---

## 10. Scope & Future Instruments
* **Out of scope for v1:** microphone input, sheet-music notation, online features, code signing (an unsigned installer may trigger a Windows SmartScreen warning).
* **Content:** a public-domain composition does not make a particular MIDI file free to reuse. Check each file or create your own.
* **Drums (likely next):** discrete hits map well to MIDI e-kits and to PC keys as pads.
* **Guitar (later, separate effort):** PC keys can drive a rhythm game but cannot teach fretting or strumming; a real guitar needs audio pitch detection, which is much harder for chords.
* **Now:** only keep the `instrument` field. Do not build a plugin system in advance.
