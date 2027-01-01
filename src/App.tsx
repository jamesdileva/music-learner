/**
 * App shell (blueprint §2, §9 Sprint 1): routes every player input (Rust
 * `midi://` events, QWERTY mapper, pointer) through `PlayerRouter` to the
 * synth and the virtual keyboard; resumes audio on first interaction.
 */

import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { SpessasynthBackend } from "./audio/spessasynthBackend";
import { VirtualKeyboard } from "./components/VirtualKeyboard";
import { PlayerRouter } from "./input/playerRouter";
import { QwertyMapper } from "./input/qwerty";
import {
  MidiEvent,
  type MidiCcPayload,
  type MidiNoteOffPayload,
  type MidiNoteOnPayload,
} from "./contracts/ipc";
import "./App.css";

/** Bundled GeneralUser GS piano sound font (vite `public/` asset). */
const SOUND_FONT_URL = "/soundfonts/piano.sf2";

/** Fixed velocity for pointer input (same rationale as QWERTY input). */
const POINTER_VELOCITY = 96;

type AudioState = "idle" | "loading" | "ready" | "error";

function App() {
  const [pressed, setPressed] = useState<ReadonlySet<number>>(() => new Set());
  const [audioState, setAudioState] = useState<AudioState>("idle");
  const [latencyMs, setLatencyMs] = useState(0);

  const backendRef = useRef<SpessasynthBackend | null>(null);
  const routerRef = useRef<PlayerRouter | null>(null);
  const audioStartedRef = useRef(false);

  function ensureAudio(): void {
    if (audioStartedRef.current) return;
    audioStartedRef.current = true;
    const backend = backendRef.current;
    if (backend === null) return;
    setAudioState("loading");
    backend
      .init()
      .then(() => backend.resume())
      .then(() => {
        setAudioState("ready");
        setLatencyMs(backend.measureLatencyMs());
      })
      .catch(() => setAudioState("error"));
  }

  if (routerRef.current === null) {
    const backend = new SpessasynthBackend({ soundFontUrl: SOUND_FONT_URL });
    backendRef.current = backend;
    routerRef.current = new PlayerRouter({
      backend,
      nowMs: () => Date.now(),
      onFirstNote: ensureAudio,
      onPressedChange: (next) => setPressed(new Set(next)),
    });
  }

  useEffect(() => {
    const router = routerRef.current;
    if (router === null) return;

    const mapper = new QwertyMapper({
      nowMs: () => Date.now(),
      onNoteOn: (event) => router.noteOn(event.pitch, event.velocity),
      onNoteOff: (event) => router.noteOff(event.pitch),
    });

    const onKeyDown = (event: KeyboardEvent) => {
      ensureAudio();
      mapper.keyDown(event.key);
    };
    const onKeyUp = (event: KeyboardEvent) => mapper.keyUp(event.key);
    const onBlur = () => {
      mapper.releaseAll();
      router.releaseAll();
    };
    const onPointerDown = () => ensureAudio();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("pointerdown", onPointerDown);

    let unlistens: UnlistenFn[] = [];
    let cancelled = false;
    void Promise.all([
      listen<MidiNoteOnPayload>(MidiEvent.noteOn, (event) =>
        router.noteOn(event.payload.pitch, event.payload.velocity),
      ),
      listen<MidiNoteOffPayload>(MidiEvent.noteOff, (event) =>
        router.noteOff(event.payload.pitch),
      ),
      listen<MidiCcPayload>(MidiEvent.cc, (event) => router.handleCc(event.payload)),
    ]).then((fns) => {
      unlistens = fns;
      if (cancelled) for (const unlisten of fns) unlisten();
    });

    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pointerdown", onPointerDown);
      for (const unlisten of unlistens) unlisten();
    };
  }, []);

  const statusText =
    audioState === "ready"
      ? `Audio ready — output latency ${latencyMs.toFixed(1)} ms`
      : audioState === "loading"
        ? "Loading piano soundfont…"
        : audioState === "error"
          ? "Sound font failed to load"
          : "Audio starts on your first key press";

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>KeyCraft</h1>
        <p className="app-status" data-state={audioState}>
          {statusText}
        </p>
      </header>
      <VirtualKeyboard
        pressed={pressed}
        onNoteOn={(pitch) => routerRef.current?.noteOn(pitch, POINTER_VELOCITY)}
        onNoteOff={(pitch) => routerRef.current?.noteOff(pitch)}
      />
      <p className="app-hint">
        Play with a MIDI keyboard, your computer keyboard (A–K; Z/X shifts
        octave), or the mouse.
      </p>
    </main>
  );
}

export default App;