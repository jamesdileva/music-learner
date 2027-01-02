# Future Testing Backlog

Notes on what still needs testing — parts agents cannot fully verify (ears, hands, real hardware, clean machines) plus edge cases deferred to later sprints. The human brings results back; agents tick items only when verified.

Legend: `[AGENT]` = automatable in CI/tests · `[HUMAN]` = needs a person (ears, hands, real keyboard, clean Windows machine).

## Sprint 0: Skeleton & Contracts

- [AGENT] `npm test`, `npm run typecheck`, `npm run lint`, `cargo test`, `cargo clippy` all pass.
- [AGENT] Fixtures parse identically in TS (header bytes) and Rust (midly content assertions).
- [HUMAN] Run the NSIS installer on a normal Windows account (not an admin-elevated shell); app opens from the desktop shortcut; window shows the KeyCraft shell with no blank screen or console errors.
- [HUMAN] App survives a reboot (no first-run corruption of `%APPDATA%` files).

## Sprint 1: Input & Audio

- [x] [AGENT] Simulated note-on/off sequences light the correct virtual keys and trigger synth events in tests (`src/input/playerRouter.test.ts`).
- [x] [AGENT] QWERTY fallback emits the same `NoteEvent` shape as MIDI input (same contract tests) (`src/input/qwerty.test.ts`).
- [x] [HUMAN] Playing feels immediate on a real USB MIDI keyboard (verified by user 2026-01-01: presses sound immediately; no `cpal`+`rustysynth` switch needed).
- [ ] [HUMAN] Unplug/replug the keyboard mid-session — audio and input recover without restart. *(not tested — user rarely unplugs)*
- [ ] [HUMAN] Sustain pedal behavior (held notes ring, no stuck notes on release).
- [ ] [HUMAN] Audio resumes after machine sleep/lock and after switching audio output devices. *(not tested — sleep disabled on test machine)*
- [x] [AGENT] 64-voice cap: hammering keys never exceeds the cap; oldest-voice stealing is deterministic in tests (`src/audio/voiceLimiter.test.ts`).

## Sprint 2: Song Model

- [x] [AGENT] Every fixture yields expected note times (±1 ms), bar numbers, and hand assignments (extend `src-tauri/tests/fixtures.rs`).
- [x] [AGENT] Tempo-map correctness: song time derived from `AudioContext.currentTime`, not per-frame accumulation (injected-clock tests) (`src/engine/transport.test.ts`).
- [x] [AGENT] Malformed MIDI handling: truncated files, empty tracks, running-status messages, SysEx-heavy files — parser returns errors, never panics.
- [HUMAN] Load a real-world MIDI file (not one of our fixtures) and confirm bar slicing feels musically correct.
- [HUMAN] Confirm each bundled starter song's source + license before Sprint 7 shipping.

## Sprint 3: Playable Core

- [x] [AGENT] Scripted-input tests cover chords, repeated notes, wrong notes, and A-B looping (no state leaks between loops) (`src/engine/tutorStateMachine.test.ts`, `src/engine/transport.test.ts`, `src/practice/practiceHost.test.ts`).
- [x] [AGENT] Speed change 50–125% mid-playback keeps note matching correct (transport applies speed; `NoteEvent` times stay at 100%) (`src/engine/transport.test.ts`).
- [HUMAN] One song playable end to end without stuck notes (visual + auditory check).
- [HUMAN] Loop seams are click-free; falling-note highway is smooth at 60fps on a low-end GPU.
- [HUMAN] High-DPI (150%/200% scaling) rendering is correct.

## Sprint 4: Persistence, Ghost & Blind

- [AGENT] Pass rules are unit-tested (mastery tiers, thresholds).
- [AGENT] Progress survives a simulated restart (fresh DB connection reads back written state).
- [HUMAN] Kill the app mid-session (Task Manager) — no corrupt database on next launch.
- [HUMAN] Latency calibration setting produces a noticeable, correct improvement in hit registration.
- [HUMAN] Metronome stays in sync with the song across speed changes.

## Sprint 5: Arcade & Progression

- [AGENT] Boundary tests pass at ±45/90/150 ms (Perfect/Great/Good/Miss edges).
- [AGENT] Streaks and daily suggestions roll over correctly across day changes (fake clock).
- [AGENT] Combo multiplier math: +1 per 10 hits, capped at 4x, resets on miss.
- [HUMAN] Particle effects and scrolling feel good at 60fps on the target hardware.
- [HUMAN] "Continue" and "Rust-Buster" suggestions make musical sense on real play data.

## Sprint 6: Lesson Studio

- [AGENT] Edit → save → reload is lossless (round-trip property test on `lesson.json`).
- [AGENT] Corrupt `.mid` / invalid `lesson.json` shows an error instead of crashing (fuzz a few byte flips).
- [HUMAN] Drag-and-drop import from Windows Explorer works; piano-roll editing feels usable.

## Sprint 7: Onboarding, Content & Release

- [AGENT] All 5–8 starter songs have recorded source + license metadata.
- [HUMAN] Clean Windows machine (or VM) goes from install to first passed segment with no help.
- [HUMAN] About/licenses screen lists every bundled asset correctly.

## Standing regression checklist (run before every merge)

```text
npm test
npm run typecheck
npm run lint
cargo test          (from src-tauri/)
cargo clippy        (from src-tauri/)
```