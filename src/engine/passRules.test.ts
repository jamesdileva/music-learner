/**
 * Pass rules tests (blueprint §4, §9 Sprint 4 "Done when": pass rules are
 * unit-tested; future-testing.md Sprint 4 mastery tiers and thresholds).
 *
 * Covers the per-mode pass conditions (Wait completion, Ghost 10% assist
 * budget, Blind 85% accuracy, Arcade rank B+), speed-tier thresholds and
 * mode gating, the XP economy (speed scaling and cap, mode multipliers,
 * Ghost no-peek bonus, same-day repeat) and the sqrt XP level curve.
 */

import { describe, expect, it } from "vitest";
import {
  BASE_SEGMENT_XP,
  isPass,
  levelForXp,
  segmentXp,
  speedTierFor,
} from "./passRules";

describe("isPass", () => {
  it("never passes demo", () => {
    expect(isPass({ mode: "DEMO", completed: true, totalGroups: 5 })).toBe(
      false
    );
    expect(isPass({ mode: "DEMO", completed: false, totalGroups: 5 })).toBe(
      false
    );
  });

  it("passes wait exactly on segment completion", () => {
    expect(isPass({ mode: "WAIT", completed: true, totalGroups: 5 })).toBe(
      true
    );
    expect(isPass({ mode: "WAIT", completed: false, totalGroups: 5 })).toBe(
      false
    );
  });

  it("passes ghost when assists stay within 10% of groups", () => {
    const ghost = (assistedGroups: number, totalGroups: number) =>
      isPass({
        mode: "GHOST",
        completed: true,
        assistedGroups,
        totalGroups,
      });
    expect(ghost(0, 10)).toBe(true);
    expect(ghost(1, 10)).toBe(true); // exactly 10%
    expect(ghost(2, 10)).toBe(false); // 20%
    expect(ghost(10, 100)).toBe(true); // exactly 10%
    expect(ghost(11, 100)).toBe(false); // 11%
    // An incomplete segment never passes, whatever the assist count.
    expect(
      isPass({ mode: "GHOST", completed: false, assistedGroups: 0, totalGroups: 10 })
    ).toBe(false);
  });

  it("treats missing ghost assist counts as zero assists", () => {
    expect(
      isPass({ mode: "GHOST", completed: true, totalGroups: 10 })
    ).toBe(true);
  });

  it("passes ghost on an empty segment", () => {
    expect(
      isPass({ mode: "GHOST", completed: true, assistedGroups: 0, totalGroups: 0 })
    ).toBe(true);
  });

  it("passes blind at exactly 85% accuracy", () => {
    expect(isPass({ mode: "BLIND", completed: true, accuracy: 0.85, totalGroups: 5 })).toBe(
      true
    );
    expect(isPass({ mode: "BLIND", completed: true, accuracy: 0.849, totalGroups: 5 })).toBe(
      false
    );
    expect(isPass({ mode: "BLIND", completed: true, accuracy: 1, totalGroups: 5 })).toBe(
      true
    );
    expect(isPass({ mode: "BLIND", completed: true, totalGroups: 5 })).toBe(
      false
    );
  });

  it("passes arcade at rank B or better", () => {
    for (const rank of ["S", "A", "B"] as const) {
      expect(isPass({ mode: "ARCADE", completed: true, rank, totalGroups: 5 })).toBe(
        true
      );
    }
    expect(
      isPass({ mode: "ARCADE", completed: true, rank: "C", totalGroups: 5 })
    ).toBe(false);
    expect(isPass({ mode: "ARCADE", completed: true, totalGroups: 5 })).toBe(
      false
    );
  });
});

describe("speedTierFor", () => {
  it("awards bronze, silver and gold at the 60/80/100% thresholds", () => {
    expect(speedTierFor("GHOST", 59, true)).toBe("NONE");
    expect(speedTierFor("GHOST", 60, true)).toBe("BRONZE");
    expect(speedTierFor("GHOST", 79, true)).toBe("BRONZE");
    expect(speedTierFor("GHOST", 80, true)).toBe("SILVER");
    expect(speedTierFor("GHOST", 99, true)).toBe("SILVER");
    expect(speedTierFor("GHOST", 100, true)).toBe("GOLD");
    expect(speedTierFor("GHOST", 125, true)).toBe("GOLD");
    expect(speedTierFor("BLIND", 80, true)).toBe("SILVER");
    expect(speedTierFor("ARCADE", 100, true)).toBe("GOLD");
  });

  it("counts only ghost, blind and arcade passes", () => {
    expect(speedTierFor("WAIT", 100, true)).toBe("NONE");
    expect(speedTierFor("DEMO", 100, true)).toBe("NONE");
    expect(speedTierFor("GHOST", 100, false)).toBe("NONE");
    expect(speedTierFor("BLIND", 100, false)).toBe("NONE");
  });
});

describe("segmentXp", () => {
  it("awards nothing without a pass", () => {
    expect(
      segmentXp({ mode: "GHOST", speedPct: 100, passed: false })
    ).toBe(0);
  });

  it("applies the mode multipliers at full tempo", () => {
    expect(BASE_SEGMENT_XP).toBe(100);
    expect(segmentXp({ mode: "WAIT", speedPct: 100, passed: true })).toBe(100);
    expect(segmentXp({ mode: "GHOST", speedPct: 100, passed: true })).toBe(130);
    expect(segmentXp({ mode: "BLIND", speedPct: 100, passed: true })).toBe(180);
    expect(segmentXp({ mode: "ARCADE", speedPct: 100, passed: true })).toBe(120);
  });

  it("scales with the selected speed, capped at 100%", () => {
    expect(segmentXp({ mode: "WAIT", speedPct: 50, passed: true })).toBe(50);
    expect(segmentXp({ mode: "GHOST", speedPct: 50, passed: true })).toBe(65);
    expect(segmentXp({ mode: "GHOST", speedPct: 75, passed: true })).toBe(98);
    expect(segmentXp({ mode: "GHOST", speedPct: 125, passed: true })).toBe(130);
  });

  it("adds 25% for a ghost run without hesitation triggers", () => {
    expect(
      segmentXp({ mode: "GHOST", speedPct: 100, passed: true, ghostNoPeek: true })
    ).toBe(163); // round(130 * 1.25) = round(162.5)
    // The bonus is ghost-only.
    expect(
      segmentXp({ mode: "WAIT", speedPct: 100, passed: true, ghostNoPeek: true })
    ).toBe(100);
  });

  it("earns 25% for a same-day repeat of segment and mode", () => {
    expect(
      segmentXp({ mode: "WAIT", speedPct: 100, passed: true, repeatOfDay: true })
    ).toBe(25);
    expect(
      segmentXp({ mode: "GHOST", speedPct: 100, passed: true, repeatOfDay: true })
    ).toBe(33); // round(130 * 0.25) = round(32.5)
    expect(
      segmentXp({
        mode: "GHOST",
        speedPct: 100,
        passed: true,
        ghostNoPeek: true,
        repeatOfDay: true,
      })
    ).toBe(41); // round(162.5 * 0.25) = round(40.625)
  });
});

describe("levelForXp", () => {
  it("follows 1 + floor(sqrt(xp / 500))", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(499)).toBe(1);
    expect(levelForXp(500)).toBe(2);
    expect(levelForXp(1_999)).toBe(2);
    expect(levelForXp(2_000)).toBe(3);
    expect(levelForXp(4_499)).toBe(3);
    expect(levelForXp(4_500)).toBe(4);
    expect(levelForXp(-10)).toBe(1);
  });
});