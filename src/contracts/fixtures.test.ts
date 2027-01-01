import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface SmfHeader {
  format: number;
  tracks: number;
  ppq: number;
}

const EXPECTED: Record<string, SmfHeader> = {
  "format0.mid": { format: 0, tracks: 1, ppq: 480 },
  "format1.mid": { format: 1, tracks: 3, ppq: 480 },
  "tempo-change.mid": { format: 1, tracks: 2, ppq: 480 },
  "pickup.mid": { format: 0, tracks: 1, ppq: 480 },
  "waltz-3-4.mid": { format: 0, tracks: 1, ppq: 480 },
  "ts-change.mid": { format: 1, tracks: 3, ppq: 480 },
  "chords.mid": { format: 1, tracks: 3, ppq: 480 },
};

function readFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(process.cwd(), "testdata", name)));
}

function parseHeader(bytes: Uint8Array, name: string): SmfHeader {
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  expect(magic, `${name}: missing MThd magic`).toBe("MThd");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(4)).toBe(6);
  return {
    format: view.getUint16(8),
    tracks: view.getUint16(10),
    ppq: view.getUint16(12),
  };
}

describe("MIDI fixtures (SMF header smoke test)", () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    it(`${name} has the expected header`, () => {
      const bytes = readFixture(name);
      const header = parseHeader(bytes, name);
      expect(header).toEqual(expected);
      // Every track must terminate with End of Track (FF 2F 00).
      const end = bytes.length;
      expect([bytes[end - 3], bytes[end - 2], bytes[end - 1]]).toEqual([0xff, 0x2f, 0x00]);
    });
  }
});