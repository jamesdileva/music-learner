/**
 * Pass rules and the XP economy (blueprint §4). Pure — no clock, no DOM.
 *
 * A **pass** (blueprint §4):
 * - Wait: the segment was completed.
 * - Ghost: completed with hesitation assists on <= 10% of note groups.
 * - Blind: >= 85% (notes hit within ±150 ms / (total notes + extra presses)).
 * - Arcade: rank B or better.
 * Demo never passes.
 *
 * Speed tiers count only Ghost, Blind and Arcade passes: Bronze at 60%,
 * Silver at 80%, Gold at 100% tempo. XP is awarded on a pass only:
 * `100 × min(speedPct/100, 1) × mode multiplier`, +25% for a Ghost run with
 * zero hesitation triggers, and a same-day repeat of the same segment and
 * mode earns 25% of that XP. Player level is `1 + floor(sqrt(xp / 500))`.
 */

import type { PracticeMode, Rank, SpeedTier } from "../contracts";

/** Base XP per passed segment (blueprint §4.2). */
export const BASE_SEGMENT_XP = 100;

/** XP mode multipliers (blueprint §4.2). */
export const MODE_XP_MULTIPLIER: Readonly<Record<PracticeMode, number>> = {
  DEMO: 1.0,
  WAIT: 1.0,
  GHOST: 1.3,
  BLIND: 1.8,
  ARCADE: 1.2,
};

/** Modes whose passes count toward speed tiers (blueprint §4). */
const TIER_MODES: readonly PracticeMode[] = ["GHOST", "BLIND", "ARCADE"];

/** Measured outcome of one finished attempt, per mode (blueprint §4). */
export interface PassCheck {
  mode: PracticeMode;
  /** The segment reached its end with every target cleared. */
  completed: boolean;
  /** Ghost: note groups that received a hesitation assist. */
  assistedGroups?: number;
  /** Total note groups of the segment. */
  totalGroups: number;
  /** Blind: hit ratio in 0..1 (±150 ms window rule). */
  accuracy?: number;
  /** Arcade: weighted-accuracy rank. */
  rank?: Rank;
}

/** True when the attempt is a pass (blueprint §4). Missing measurements
 *  count against the mode: no accuracy for Blind, no rank for Arcade. */
export function isPass(check: PassCheck): boolean {
  switch (check.mode) {
    case "DEMO":
      return false;
    case "WAIT":
      return check.completed;
    case "GHOST":
      return (
        check.completed &&
        (check.assistedGroups ?? 0) * 10 <= check.totalGroups
      );
    case "BLIND":
      return (check.accuracy ?? 0) >= 0.85;
    case "ARCADE":
      return check.rank === "S" || check.rank === "A" || check.rank === "B";
  }
}

/** Speed tier earned by an attempt (blueprint §4): Ghost/Blind/Arcade
 *  passes only; Bronze >= 60%, Silver >= 80%, Gold >= 100% tempo. */
export function speedTierFor(
  mode: PracticeMode,
  speedPct: number,
  passed: boolean
): SpeedTier {
  if (!passed || !TIER_MODES.includes(mode)) return "NONE";
  if (speedPct >= 100) return "GOLD";
  if (speedPct >= 80) return "SILVER";
  if (speedPct >= 60) return "BRONZE";
  return "NONE";
}

export interface SegmentXpOptions {
  mode: PracticeMode;
  /** Selected playback speed in percent (50..125). */
  speedPct: number;
  passed: boolean;
  /** Ghost completed with zero hesitation triggers: +25% (blueprint §4.2). */
  ghostNoPeek?: boolean;
  /** Same segment and mode already practised today: earns 25% (blueprint §4.2). */
  repeatOfDay?: boolean;
}

/** XP awarded for a finished attempt (blueprint §4.2), as a whole number.
 *  No pass, no XP. The no-peek bonus applies to Ghost only. */
export function segmentXp(options: SegmentXpOptions): number {
  if (!options.passed) return 0;
  const speedMultiplier = Math.min(options.speedPct / 100, 1.0);
  let xp = BASE_SEGMENT_XP * speedMultiplier * MODE_XP_MULTIPLIER[options.mode];
  if (options.mode === "GHOST" && options.ghostNoPeek === true) {
    xp *= 1.25;
  }
  if (options.repeatOfDay === true) {
    xp *= 0.25;
  }
  return Math.round(xp);
}

/** Player level from total XP (blueprint §4.2): `1 + floor(sqrt(xp / 500))`. */
export function levelForXp(xp: number): number {
  return 1 + Math.floor(Math.sqrt(Math.max(0, xp) / 500));
}