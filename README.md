# KeyCraft

**A local-first, standalone Windows piano tutor** — progressive scaffolding, micro-looping, and arcade-style feedback. No subscription walls, no internet dependency, no skill-gating.

> **Status:** Early development (Sprint 1 — input & audio: code complete; human latency and MIDI hot-plug checks pending). The architecture and sprint blueprint are complete; implementation is in progress.

## What is this?

**music-learner** is the repository for **KeyCraft**, a desktop app (Tauri v2 `.exe`) that teaches real piano:

- **Interactive onboarding** — guided first-launch tutorial for key layout, finger numbering (1–5), and app controls. Works with USB MIDI keyboards or a QWERTY fallback.
- **Bite-sized segment chunking** — every song is split into 4–8 bar segments that can be looped individually.
- **4-stage progressive tutor** — Watch & Listen → Wait-Mode → Ghost Mode → Blind Mastery (fade-out scaffolding).
- **Arcade mode** — Guitar Hero-style scrolling notes with timing windows (`Perfect`/`Great`/`Good`/`Miss`), combos, and multipliers.
- **Hand isolation** — practice Right, Left, or Both hands, with auto-accompaniment for the inactive hand.
- **Open access** — all content playable from Day 1; a difficulty engine rates segments Lv. 1–10 and shows non-blocking recommendations.
- **Local persistence** — SQLite stores XP, levels, mastery tiers, high scores, and error heatmaps.

## Tech stack

| Layer | Technology |
|---|---|
| App shell | Tauri v2 (Rust + WebView2) |
| Frontend | React + TypeScript, HTML5 Canvas (60fps renderer) |
| Hardware MIDI | `midir` crate (+ QWERTY fallback mapper) |
| MIDI parsing | `midly` crate (Format 0/1, tempo maps, bar slicing) |
| Audio synthesis | `spessasynth_lib` + bundled `.sf2` SoundFont (AudioWorklet) |
| Persistence | SQLite via `rusqlite` |

## Documentation

- [`architecture-music-learner-v2-claude.md`](./architecture-music-learner-v2-claude.md) — **authoritative** architecture & sprint blueprint (v2). Includes the core engine spec (clock/matching/note contract), database schema, directory structure, agent working rules, and the Sprint 0–7 plan.
- [`architecture-music-learner.md`](./architecture-music-learner.md) — v1 blueprint, kept for historical reference (superseded by v2).
- [`AGENTS.md`](./AGENTS.md) — working rules for AI agents and contributors.
- [`future-testing.md`](./future-testing.md) — manual/`[HUMAN]` testing backlog and deferred edge cases per sprint.

## Development

Requirements: Node.js (LTS), Rust (stable), [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/).

```bash
npm install          # install JS dependencies (lockfile committed)
npm run fixtures     # regenerate deterministic .mid fixtures in testdata/
npm test             # vitest — contract + fixture tests
npm run typecheck    # tsc for app and node configs
npm run lint         # eslint
npm run dev          # vite dev server (frontend only)
npm run tauri dev    # full app in development mode
npm run tauri build  # release build + NSIS installer under src-tauri/target/release/bundle/nsis/
```

Rust checks (run from `src-tauri/`):

```bash
cargo test
cargo clippy --all-targets
```

See [`future-testing.md`](./future-testing.md) for the manual/`[HUMAN]` testing backlog.

## Project layout

```text
music-learner/
├── src-tauri/          # Rust backend (MIDI I/O, parser, SQLite)
├── src/                # React + TypeScript frontend
│   ├── contracts/      # Shared types, IPC payloads, lesson.json schema
│   ├── audio/          # Synth engine wrapper
│   ├── canvas/         # Falling-note renderer
│   ├── engine/         # Pure tutor state machine & scoring
│   └── components/     # UI components
└── docs                # Architecture blueprints (currently at repo root)
```

## Roadmap

Sprint 0: Skeleton & contracts → Sprint 1: Input & audio → Sprint 2: Song model → Sprint 3: Playable core → Sprint 4: Persistence, Ghost & Blind → Sprint 5: Arcade & progression → Sprint 6: Lesson Studio → Sprint 7: Onboarding, content & release.

See the [v2 blueprint §9](./architecture-music-learner-v2-claude.md) for full scope and "Done when" criteria per sprint.

## License

[MIT](./LICENSE) © jamesdileva

Bundled content licenses are tracked separately — see the About screen in a future release.

### Bundled assets

| Asset | Path | Source | License |
|---|---|---|---|
| Piano SoundFont | `public/soundfonts/piano.sf2` | [GeneralUser GS v2.0.3](https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2) by S. K. Collins (32,319,396 bytes) | GeneralUser GS License v2.0 — free for private or commercial use in software projects; inherits full-use rights of its contained samples. See [`documentation/LICENSE.txt`](https://github.com/mrbumpy409/GeneralUser-GS/blob/main/documentation/LICENSE.txt) in the source repository. |