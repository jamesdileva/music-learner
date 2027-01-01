# AGENTS.md — Working Rules for KeyCraft (music-learner)

This file governs how AI agents and contributors work on this repository.
The **authoritative spec** is `architecture-music-learner-v2-claude.md` (referred to as "the blueprint"). Where this file and the blueprint overlap, the blueprint wins.

## 0. Project identity

- App name: **KeyCraft**. Repo name: **music-learner**.
- Local-first Windows desktop app: Tauri v2 (Rust) + React/TypeScript frontend.
- No network calls at runtime. Ever.

## 1. Source of truth

- `src/contracts/` (shared types, IPC event payloads, commands, `lesson.json` JSON Schema) and the SQL schema (blueprint §6) are the source of truth.
- Change them **only in a dedicated task**, never as a side effect of another task.

## 2. Task discipline

- **One task = one branch = one owner of the files it touches.**
- Sprint workflow (required order):
  1. **Plan/Scope** — restate the sprint's checklist items and "Done when" criteria from the blueprint.
  2. **Implement** — smallest coherent change per task.
  3. **Test/Verify** — run the full check suite (see §4) plus any sprint-specific verification.
  4. **Commit + push** — only after verification passes. Never commit unverified work.
- Update the sprint checkboxes in the blueprint when a task's work is genuinely complete (not [HUMAN] items — see §5).

## 3. Code rules

- **Engine and scoring code is pure TypeScript with an injected clock** — testable without audio, MIDI, or a window.
- **Master clock** (blueprint §3.0): song position derives from `AudioContext.currentTime`, never accumulated per frame. Input timestamps are converted to song time on arrival and shifted by `audio_offset_ms`.
- The `NoteEvent` contract is: `{ id, pitch, startMs, durationMs, velocity, hand: 'L'|'R', bar, finger? }`. Times are at 100% tempo; speed is applied by the transport only.
- Match the existing code style, libraries, and patterns. Do not assume a dependency exists — check `package.json` / `Cargo.toml` first.
- **Ask before adding a dependency. Pin versions.**

## 4. Definition of done (per task)

A task is done **only when** all of the following pass:

```text
npm test
npm run typecheck
cargo test
cargo clippy
```

…plus the task's/sprint's "Done when" criteria in the blueprint (§9). Commands become available after Sprint 0 scaffolding; until then, use whatever equivalents exist and note the gap.

## 5. [HUMAN] gates

Items marked **[HUMAN]** in the blueprint need a person with ears, hands, or a real keyboard (e.g., "playing feels immediate", "installed app opens from a desktop shortcut"). **Agents must not tick them.** Surface them to the user explicitly and wait.

## 6. Commits & pushes

- Commit messages: concise, imperative, scoped to the task (e.g., `sprint0: scaffold tauri v2 + react + ts`).
- Stage only intended files; never commit secrets, generated `target/`, `node_modules/`, or local `.db` artifacts (see `.gitignore`).
- Push to `origin/main` after each verified task/sprint milestone. Do not force-push. Do not create empty commits.
- Before any PR: inspect `git status`, `git diff`, and recent history first.

## 7. Scope discipline (v1.0)

Out of scope unless explicitly asked: microphone input, sheet-music notation, online features, code signing, guitar support, drum kit. Keep only the `instrument` field — do not build a plugin system in advance (blueprint §10).

## 8. Content licensing

A public-domain composition does not make a particular MIDI file free to reuse. Check each file's license or create your own. Record source + license for every bundled asset (Sprint 7).