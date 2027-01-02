/**
 * SettingsPanel — the §5 settings dialog: MIDI input device selector,
 * latency calibration and the volume mixer (blueprint §9 Sprint 4).
 *
 * Form state is local; saving sends the full settings object to the core
 * (`set_settings`), which owns defaults and validation and answers with the
 * stored result. The panel only mounts while open, so initialising from the
 * `settings` prop is always fresh.
 */

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Command,
  type AppSettings,
  type MidiPortSummary,
} from "../contracts/ipc";
import "./SettingsPanel.css";

export interface SettingsPanelProps {
  settings: AppSettings;
  /** Measured output latency for the calibration hint (ms). */
  measuredLatencyMs: number;
  onSave: (next: AppSettings) => Promise<void>;
  onClose: () => void;
}

/** Mirrors the core's `OFFSET_LIMIT_MS` (src-tauri settings.rs). */
const OFFSET_LIMIT_MS = 500;

interface SettingsForm {
  midiDeviceId: string;
  audioOffsetMs: number;
  volumePiano: number;
  volumeMetronome: number;
  volumeBacking: number;
}

function toForm(settings: AppSettings): SettingsForm {
  return {
    midiDeviceId: settings.midiDeviceId ?? "",
    audioOffsetMs: settings.audioOffsetMs,
    volumePiano: Math.round(settings.volumePiano * 100),
    volumeMetronome: Math.round(settings.volumeMetronome * 100),
    volumeBacking: Math.round(settings.volumeBacking * 100),
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function SettingsPanel({
  settings,
  measuredLatencyMs,
  onSave,
  onClose,
}: SettingsPanelProps) {
  const [form, setForm] = useState<SettingsForm>(() => toForm(settings));
  const [ports, setPorts] = useState<MidiPortSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    invoke<MidiPortSummary[]>(Command.listMidiPorts)
      .then((list) => {
        if (!cancelled) setPorts(list);
      })
      .catch(() => {
        if (!cancelled) setPorts(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedMissing =
    form.midiDeviceId !== "" &&
    ports !== null &&
    !ports.some((port) => port.id === form.midiDeviceId);

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    const next: AppSettings = {
      midiDeviceId: form.midiDeviceId === "" ? null : form.midiDeviceId,
      audioOffsetMs: Math.round(clamp(form.audioOffsetMs, -OFFSET_LIMIT_MS, OFFSET_LIMIT_MS)),
      volumePiano: clamp(form.volumePiano, 0, 100) / 100,
      volumeMetronome: clamp(form.volumeMetronome, 0, 100) / 100,
      volumeBacking: clamp(form.volumeBacking, 0, 100) / 100,
    };
    try {
      await onSave(next);
      onClose();
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-panel" role="dialog" aria-label="Settings">
      <h2>Settings</h2>

      <label className="settings-field">
        <span>MIDI input device</span>
        <select
          value={form.midiDeviceId}
          disabled={ports === null}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              midiDeviceId: event.target.value,
            }))
          }
        >
          <option value="">All devices</option>
          {(ports ?? []).map((port) => (
            <option key={port.id} value={port.id}>
              {port.name}
            </option>
          ))}
          {selectedMissing && (
            <option value={form.midiDeviceId}>Selected device (disconnected)</option>
          )}
        </select>
        {ports === null && (
          <span className="settings-hint">Device list unavailable.</span>
        )}
        {ports !== null && ports.length === 0 && (
          <span className="settings-hint">
            No MIDI ports found — QWERTY input still works.
          </span>
        )}
      </label>

      <label className="settings-field">
        <span>Audio latency offset (ms)</span>
        <input
          type="number"
          min={-OFFSET_LIMIT_MS}
          max={OFFSET_LIMIT_MS}
          step={1}
          value={form.audioOffsetMs}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              audioOffsetMs: Number(event.target.value),
            }))
          }
        />
      </label>
      <p className="settings-hint">
        Measured output latency: {measuredLatencyMs.toFixed(1)} ms. Raise this
        value when your presses register late against the sound you hear; it
        applies to running sessions immediately.
      </p>

      <fieldset className="settings-field">
        <legend>Volume</legend>
        {(
          [
            ["Piano", "volumePiano"],
            ["Metronome", "volumeMetronome"],
            ["Backing hand", "volumeBacking"],
          ] as const
        ).map(([label, key]) => (
          <label key={key} className="settings-volume">
            <span>
              {label}: {form[key]}%
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={form[key]}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  [key]: Number(event.target.value),
                }))
              }
            />
          </label>
        ))}
      </fieldset>

      {error !== null && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}

      <div className="settings-actions">
        <button type="button" disabled={saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}