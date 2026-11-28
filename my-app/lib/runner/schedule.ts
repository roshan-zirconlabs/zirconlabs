import { TIMEFRAME_DURATION } from "@/lib/market-data";
import type { StrategySpec } from "@/lib/workflow/strategy";

/**
 * Market windows, aligned the way Polymarket aligns them, and when a
 * scheduled bot runs. Pure, so the browser shows the same times the runner
 * uses.
 *
 *   15m, 1h  UTC-aligned (every US offset is a whole number of hours)
 *   4h       blocks from midnight US Eastern
 *   1d       noon to noon US Eastern
 *
 * Checked against live Gamma slugs on 2026-11-28 (btc-updown-4h-1795842000 =
 * Nov 28 12:00AM-4:00AM ET; btc-updown-1d-1795798800 = Nov 27 noon ET).
 */

type Timeframe = StrategySpec["timeframe"];

/** Seconds US Eastern is behind UTC at this instant (18000 in EST, 14400 in EDT). */
export function easternOffsetSec(atSec: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", hour12: false,
  }).formatToParts(new Date(atSec * 1000));
  const get = (type: string) => {
    const v = Number(parts.find(p => p.type === type)?.value ?? "0");
    return type === "hour" && v === 24 ? 0 : v;
  };
  const wallAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) / 1000;
  return Math.round(atSec - wallAsUtc);
}

/** Unix start of the market window that contains `nowSec`. */
export function windowStart(timeframe: Timeframe, nowSec: number): number {
  const duration = TIMEFRAME_DURATION[timeframe];
  if (timeframe === "15m" || timeframe === "1h") return Math.floor(nowSec / duration) * duration;
  const offset = easternOffsetSec(nowSec);
  // Shift so that window boundaries fall on multiples of the duration.
  const anchor = timeframe === "4h" ? 0 : 12 * 3600; // midnight vs noon ET
  const wall = nowSec - offset - anchor;
  return Math.floor(wall / duration) * duration + anchor + offset;
}

/**
 * When a window becomes due, and how late it may still be evaluated. Hourly
 * and longer windows wait five minutes for the candle that just closed. A
 * window the runner missed by more than the grace period is skipped rather
 * than traded late.
 */
export function windowTiming(timeframe: Timeframe): { offsetSec: number; graceSec: number } {
  const duration = TIMEFRAME_DURATION[timeframe];
  const offsetSec = timeframe === "15m" ? 15 : 300;
  return { offsetSec, graceSec: Math.min(Math.floor(duration / 3), 30 * 60) };
}

export function isWindowDue(timeframe: Timeframe, nowSec: number): boolean {
  const start = windowStart(timeframe, nowSec);
  const { offsetSec, graceSec } = windowTiming(timeframe);
  return nowSec >= start + offsetSec && nowSec <= start + offsetSec + graceSec;
}

/** The next moment this timeframe's window becomes due, in unix seconds. */
export function nextDueAt(timeframe: Timeframe, nowSec: number): number {
  const { offsetSec } = windowTiming(timeframe);
  const due = windowStart(timeframe, nowSec) + offsetSec;
  return nowSec < due ? due : windowStart(timeframe, nowSec + TIMEFRAME_DURATION[timeframe]) + offsetSec;
}
