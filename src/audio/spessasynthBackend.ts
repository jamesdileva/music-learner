/**
 * WebAudio backend via `spessasynth_lib` `WorkletSynthesizer` (blueprint §2).
 *
 * Runs the synth in an AudioWorklet thread. Glue code only — all logic
 * under test lives in `synthController` / `voiceLimiter`.
 */

import { WorkletSynthesizer } from "spessasynth_lib";
import workletProcessorUrl from "spessasynth_lib/dist/spessasynth_processor.min.js?url";
import {
  ALL_SOUND_OFF_CONTROLLER,
  CHANNEL_VOLUME_CONTROLLER,
  SUSTAIN_CONTROLLER,
  type SynthBackend,
} from "./synthBackend";

/** GM program 0: Acoustic Grand Piano. */
export const PIANO_PROGRAM = 0;

/** Metronome click (blueprint §3.1): short sine blips, the downbeat higher. */
const CLICK_NORMAL_HZ = 1_000;
const CLICK_ACCENTED_HZ = 1_600;
const CLICK_DECAY_S = 0.05;

function clampUnit(volume: number): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}

function toCcValue(volume: number): number {
  return Math.round(clampUnit(volume) * 127);
}

export interface SpessasynthBackendOptions {
  /** URL of the bundled `.sf2` (vite `public/` asset). */
  soundFontUrl: string;
  channel?: number;
  program?: number;
}

export class SpessasynthBackend implements SynthBackend {
  private readonly soundFontUrl: string;
  private readonly channel: number;
  private readonly program: number;
  private ctx: AudioContext | null = null;
  private synth: WorkletSynthesizer | null = null;
  private metronomeGain: GainNode | null = null;
  private ready: Promise<void> | null = null;
  /** Mixer state kept before `init()` so settings apply on first sound. */
  private readonly channelVolumes = new Map<number, number>();
  private metronomeVolume = 1;

  constructor(opts: SpessasynthBackendOptions) {
    this.soundFontUrl = opts.soundFontUrl;
    this.channel = opts.channel ?? 0;
    this.program = opts.program ?? PIANO_PROGRAM;
  }

  /** Idempotent; creates the AudioContext, worklet and loads the sound font. */
  init(): Promise<void> {
    if (this.ready === null) {
      this.ready = this.doInit().catch((err: unknown) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  private async doInit(): Promise<void> {
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule(workletProcessorUrl);
    const synth = new WorkletSynthesizer(ctx);
    const res = await fetch(this.soundFontUrl);
    if (!res.ok) {
      throw new Error(`sound font fetch failed: ${res.status} ${this.soundFontUrl}`);
    }
    const sf2 = await res.arrayBuffer();
    await synth.soundBankManager.addSoundBank(sf2, "main");
    await synth.isReady;
    synth.connect(ctx.destination);
    synth.programChange(this.channel, this.program);
    const metronomeGain = ctx.createGain();
    metronomeGain.gain.value = clampUnit(this.metronomeVolume);
    metronomeGain.connect(ctx.destination);
    for (const [channel, volume] of this.channelVolumes) {
      synth.controllerChange(channel, CHANNEL_VOLUME_CONTROLLER, toCcValue(volume));
    }
    this.ctx = ctx;
    this.synth = synth;
    this.metronomeGain = metronomeGain;
  }

  noteOn(channel: number, pitch: number, velocity: number): void {
    this.synth?.noteOn(channel, pitch, velocity);
  }

  noteOff(channel: number, pitch: number): void {
    this.synth?.noteOff(channel, pitch);
  }

  setSustain(channel: number, on: boolean): void {
    this.synth?.controllerChange(channel, SUSTAIN_CONTROLLER, on ? 127 : 0);
  }

  allNotesOff(channel: number): void {
    this.synth?.controllerChange(channel, ALL_SOUND_OFF_CONTROLLER, 0);
  }

  setChannelVolume(channel: number, volume: number): void {
    this.channelVolumes.set(channel, volume);
    this.synth?.controllerChange(
      channel,
      CHANNEL_VOLUME_CONTROLLER,
      toCcValue(volume)
    );
  }

  setMetronomeVolume(volume: number): void {
    this.metronomeVolume = volume;
    if (this.metronomeGain !== null) {
      this.metronomeGain.gain.value = clampUnit(volume);
    }
  }

  playMetronomeClick(accented: boolean): void {
    const ctx = this.ctx;
    const destination = this.metronomeGain;
    if (ctx === null || destination === null) return;
    const at = ctx.currentTime;
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = accented ? CLICK_ACCENTED_HZ : CLICK_NORMAL_HZ;
    envelope.gain.setValueAtTime(1, at);
    envelope.gain.exponentialRampToValueAtTime(0.001, at + CLICK_DECAY_S);
    oscillator.connect(envelope);
    envelope.connect(destination);
    oscillator.start(at);
    oscillator.stop(at + CLICK_DECAY_S + 0.01);
  }

  resume(): Promise<void> {
    return this.ctx?.resume() ?? Promise.resolve();
  }

  currentTimeMs(): number {
    return this.ctx === null ? 0 : this.ctx.currentTime * 1000;
  }

  measureLatencyMs(): number {
    if (this.ctx === null) return 0;
    const output = this.ctx.outputLatency ?? 0;
    return (this.ctx.baseLatency + output) * 1000;
  }

  destroy(): void {
    this.synth?.destroy();
    this.synth = null;
    this.metronomeGain = null;
    void this.ctx?.close();
    this.ctx = null;
  }
}