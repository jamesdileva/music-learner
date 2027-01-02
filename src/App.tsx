/**
 * App shell (blueprint §2, §9 Sprints 1–3): routes every player input (Rust
 * `midi://` events, QWERTY mapper, pointer) through `PlayerRouter` to the
 * synth; resumes audio on first interaction. Opening a song starts a
 * `PracticeHost` session and swaps the free-play shell for the practice
 * screen. Both paths share one input router, so practice input still sounds
 * and window blur still releases everything.
 */

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { SpessasynthBackend } from "./audio/spessasynthBackend";
import { BACKING_CHANNEL, PLAYER_CHANNEL } from "./audio/synthBackend";
import { PracticeScreen } from "./components/PracticeScreen";
import { SettingsPanel } from "./components/SettingsPanel";
import { VirtualKeyboard } from "./components/VirtualKeyboard";
import { PlayerRouter } from "./input/playerRouter";
import { QwertyMapper } from "./input/qwerty";
import {
  Command,
  MidiEvent,
  type AppSettings,
  type LoadLessonResult,
  type MidiCcPayload,
  type MidiNoteOffPayload,
  type MidiNoteOnPayload,
  type PracticeSessionInput,
  type SongSummary,
} from "./contracts/ipc";
import { PracticeHost, type PracticeSnapshot } from "./practice/practiceHost";
import { isPass, segmentXp, type PassCheck } from "./engine/passRules";
import { loadLesson } from "./song/lessonLoader";
import "./App.css";

/** Bundled GeneralUser GS piano sound font (vite `public/` asset). */
const SOUND_FONT_URL = "/soundfonts/piano.sf2";

/** Fixed velocity for pointer input (same rationale as QWERTY input). */
const POINTER_VELOCITY = 96;

type AudioState = "idle" | "loading" | "ready" | "error";

interface PracticeSession {
  songId: string;
  title: string;
  host: PracticeHost;
}

function App() {
  const [pressed, setPressed] = useState<ReadonlySet<number>>(() => new Set());
  const [audioState, setAudioState] = useState<AudioState>("idle");
  const [latencyMs, setLatencyMs] = useState(0);
  const [session, setSession] = useState<PracticeSession | null>(null);
  const [snapshot, setSnapshot] = useState<PracticeSnapshot | null>(null);
  const [songs, setSongs] = useState<SongSummary[]>([]);
  const [songsLoaded, setSongsLoaded] = useState(false);
  const [songsError, setSongsError] = useState<string | null>(null);
  const [loadingSongId, setLoadingSongId] = useState<string | null>(null);
  const [songError, setSongError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const backendRef = useRef<SpessasynthBackend | null>(null);
  const routerRef = useRef<PlayerRouter | null>(null);
  const audioStartedRef = useRef(false);
  const sessionRef = useRef<PracticeSession | null>(null);
  const pressedRef = useRef<ReadonlySet<number>>(new Set());
  const recordedCompletionRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings | null>(null);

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
      onPressedChange: (next) => {
        pressedRef.current = new Set(next);
        setPressed(new Set(next));
      },
    });
  }

  /** Pushes the §5 mixer into the audio backend; values set before init are
   *  buffered by the backend and applied once the synth is ready. */
  function applySettings(next: AppSettings): void {
    const backend = backendRef.current;
    if (backend === null) return;
    backend.setChannelVolume(PLAYER_CHANNEL, next.volumePiano);
    backend.setChannelVolume(BACKING_CHANNEL, next.volumeBacking);
    backend.setMetronomeVolume(next.volumeMetronome);
  }

  /** Device filter for hardware MIDI events: with a selected port only that
   *  port passes; virtual (QWERTY/pointer) input always passes. */
  function acceptsPort(payload: {
    virtual: boolean;
    portId?: string;
  }): boolean {
    const device = settingsRef.current?.midiDeviceId;
    return (
      device === undefined ||
      device === null ||
      payload.virtual ||
      payload.portId === device
    );
  }

  /** One input path for every source: synth first (immediacy), then the
   *  practice host (which shifts `atMs` into song time itself). */
  function routeNoteOn(pitch: number, velocity: number, atMs: number): void {
    ensureAudio();
    routerRef.current?.noteOn(pitch, velocity);
    sessionRef.current?.host.noteOn(pitch, atMs);
  }

  function routeNoteOff(pitch: number): void {
    routerRef.current?.noteOff(pitch);
    sessionRef.current?.host.noteOff(pitch);
  }

  async function openSong(songId: string): Promise<void> {
    setSongError(null);
    setLoadingSongId(songId);
    try {
      const payload = await invoke<LoadLessonResult>(
        Command.loadLesson,
        { songId }
      );
      const prepared = loadLesson(payload);
      if (!prepared.ok) {
        setSongError(`${songId}: ${prepared.errors.join("; ")}`);
        return;
      }
      const backend = backendRef.current;
      if (backend === null) return;
      const host = new PracticeHost({
        audioTimeMs: () => backend.currentTimeMs(),
        wallTimeMs: () => Date.now(),
        lesson: prepared.lesson,
        notes: prepared.notes,
        bars: prepared.bars,
        audioOffsetMs: settingsRef.current?.audioOffsetMs ?? 0,
        autoNoteOn: (note) =>
          routerRef.current?.backingOn(note.pitch, note.velocity),
        autoNoteOff: (note) => routerRef.current?.backingOff(note.pitch),
        onBeat: (beat) => backendRef.current?.playMetronomeClick(beat.downbeat),
        onSnapshot: setSnapshot,
      });
      const next: PracticeSession = {
        songId,
        title: prepared.lesson.title,
        host,
      };
      sessionRef.current = next;
      recordedCompletionRef.current = null;
      setSession(next);
      setSnapshot(host.snapshot());
    } catch (error) {
      setSongError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingSongId(null);
    }
  }

  function closeSession(): void {
    sessionRef.current = null;
    setSession(null);
    setSnapshot(null);
  }

  useEffect(() => {
    const router = routerRef.current;
    if (router === null) return;

    const mapper = new QwertyMapper({
      nowMs: () => Date.now(),
      onNoteOn: (event) => routeNoteOn(event.pitch, event.velocity, event.atMs),
      onNoteOff: (event) => routeNoteOff(event.pitch),
    });

    const onKeyDown = (event: KeyboardEvent) => {
      ensureAudio();
      mapper.keyDown(event.key);
    };
    const onKeyUp = (event: KeyboardEvent) => mapper.keyUp(event.key);
    const onBlur = () => {
      for (const pitch of pressedRef.current) {
        sessionRef.current?.host.noteOff(pitch);
      }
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
      listen<MidiNoteOnPayload>(MidiEvent.noteOn, (event) => {
        if (!acceptsPort(event.payload)) return;
        routeNoteOn(
          event.payload.pitch,
          event.payload.velocity,
          event.payload.atMs
        );
      }),
      listen<MidiNoteOffPayload>(MidiEvent.noteOff, (event) => {
        if (!acceptsPort(event.payload)) return;
        routeNoteOff(event.payload.pitch);
      }),
      listen<MidiCcPayload>(MidiEvent.cc, (event) => {
        if (!acceptsPort(event.payload)) return;
        router.handleCc(event.payload);
      }),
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

  useEffect(() => {
    let cancelled = false;
    invoke<AppSettings>(Command.getSettings)
      .then((loaded) => {
        if (cancelled) return;
        settingsRef.current = loaded;
        setSettings(loaded);
        applySettings(loaded);
      })
      .catch(() => {
        // Settings are best-effort: core defaults apply when the database
        // is unavailable; the panel simply stays closed.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Persists the settings object, applies the mixer live and pushes the
   *  latency calibration into a running session (blueprint §3.0). */
  async function saveSettings(next: AppSettings): Promise<void> {
    const stored = await invoke<AppSettings>(Command.setSettings, {
      settings: next,
    });
    settingsRef.current = stored;
    setSettings(stored);
    applySettings(stored);
    sessionRef.current?.host.setAudioOffsetMs(stored.audioOffsetMs);
  }

  useEffect(() => {
    let cancelled = false;
    invoke<SongSummary[]>(Command.listSongs)
      .then((list) => {
        if (cancelled) return;
        setSongs(list);
        setSongsLoaded(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setSongsError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Logs a completed Wait/Ghost/Blind segment as a practice session
   *  (blueprint §6). One record per completion episode; the pass decision
   *  and XP come from the pass-rules module. Demo never records. */
  useEffect(() => {
    const current = sessionRef.current;
    if (current === null || snapshot === null) return;
    if (!snapshot.completed) {
      recordedCompletionRef.current = null;
      return;
    }
    if (snapshot.mode === "DEMO") return;
    const key = `${current.songId}:${snapshot.segmentId}`;
    if (recordedCompletionRef.current === key) return;
    recordedCompletionRef.current = key;
    const speedPct = Math.round(snapshot.playbackSpeed * 100);
    const check: PassCheck = {
      mode: snapshot.mode,
      completed: snapshot.completed,
      assistedGroups: snapshot.assists,
      totalGroups: snapshot.totalTargetGroups,
      accuracy: snapshot.accuracy ?? undefined,
    };
    const passed = isPass(check);
    const input: PracticeSessionInput = {
      songId: current.songId,
      segmentId: snapshot.segmentId,
      handMode: snapshot.handMode,
      mode: snapshot.mode,
      speedPct,
      accuracy: snapshot.accuracy ?? undefined,
      assists: snapshot.assists,
      passed,
      xpAwarded: segmentXp({
        mode: snapshot.mode,
        speedPct,
        passed,
        ghostNoPeek: snapshot.mode === "GHOST" && snapshot.assists === 0,
      }),
      missedPitches: snapshot.missedPitches,
    };
    invoke(Command.recordPracticeSession, { input }).catch(
      (error: unknown) => {
        setSongError(error instanceof Error ? error.message : String(error));
      }
    );
  }, [snapshot]);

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
        <div className="app-header-row">
          <h1>KeyCraft</h1>
          <button
            type="button"
            disabled={settings === null}
            onClick={() => setSettingsOpen(true)}
          >
            Settings
          </button>
        </div>
        <p className="app-status" data-state={audioState}>
          {statusText}
        </p>
      </header>
      {settingsOpen && settings !== null && (
        <SettingsPanel
          settings={settings}
          measuredLatencyMs={latencyMs}
          onSave={(next) => saveSettings(next)}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {session !== null && snapshot !== null ? (
        <PracticeScreen
          host={session.host}
          snapshot={snapshot}
          title={session.title}
          pressed={pressed}
          onNoteOn={(pitch) =>
            routeNoteOn(pitch, POINTER_VELOCITY, Date.now())
          }
          onNoteOff={(pitch) => routeNoteOff(pitch)}
          onExit={closeSession}
        />
      ) : (
        <>
          <div className="app-songs">
            {songs.map((song) => (
              <button
                key={song.id}
                type="button"
                disabled={loadingSongId !== null}
                onClick={() => void openSong(song.id)}
              >
                {loadingSongId === song.id
                  ? "Loading…"
                  : `Practice: ${song.title}${
                      song.composer !== undefined ? ` — ${song.composer}` : ""
                    } (Level ${song.suggestedLevel})`}
              </button>
            ))}
          </div>
          {songsError !== null && (
            <p className="app-status" data-state="error" role="alert">
              {songsError}
            </p>
          )}
          {songError !== null && (
            <p className="app-status" data-state="error" role="alert">
              {songError}
            </p>
          )}
          {songsLoaded && songs.length === 0 && songsError === null && (
            <p className="app-hint">No songs stored yet.</p>
          )}
          <VirtualKeyboard
            pressed={pressed}
            onNoteOn={(pitch) =>
              routeNoteOn(pitch, POINTER_VELOCITY, Date.now())
            }
            onNoteOff={(pitch) => routeNoteOff(pitch)}
          />
          <p className="app-hint">
            Play with a MIDI keyboard, your computer keyboard (A–K; Z/X shifts
            octave), or the mouse.
          </p>
        </>
      )}
    </main>
  );
}

export default App;