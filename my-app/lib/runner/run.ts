import { prisma } from "@/lib/prisma";
import { CandleError } from "@/lib/workflow/candles";
import { MarketError } from "@/lib/polymarket-markets";
import { isWindowDue } from "./schedule";
import type { StrategySpec } from "@/lib/workflow/strategy";
import { decide, parseStrategy, StrategyMissingError, windowIndex } from "./decide";
import { executeTrade, type ExecuteResult } from "./execute";
import { pauseBotsOverPlan } from "@/lib/billing/limits";

/**
 * The PolyTrade runner.
 *
 * Scheduled bots are evaluated once per market window by `runScheduledBots`,
 * which anything can call every minute (Supabase pg_cron, a cron service, or
 * `yarn worker`). Alert bots run when their webhook receives a TradingView
 * alert. Both go through the same decision and order code, so the per-window
 * duplicate guard and live-order checks are identical.
 */

export { windowTiming, isWindowDue } from "./schedule";

export type RunSource = "schedule" | "alert" | "manual";
export type RunOutcome = "TRADED" | "SAT_OUT" | "FAILED" | "DUPLICATE";
export type RunRecord = { outcome: RunOutcome; reason: string; tradeId?: string | null; retryable?: boolean };

function classify(result: ExecuteResult): RunRecord {
  const body = result.body as { ok?: boolean; duplicate?: boolean; error?: string; message?: string; reason?: string; tradeId?: string };
  if (body.duplicate) return { outcome: "DUPLICATE", reason: body.message ?? "Already executed for this window.", tradeId: body.tradeId ?? null };
  if (result.status < 300 && body.ok) return { outcome: "TRADED", reason: body.reason ?? body.message ?? "Order placed.", tradeId: body.tradeId ?? null };
  return { outcome: "FAILED", reason: body.error ?? `Order step failed (${result.status}).`, retryable: (result.body as { retryable?: boolean }).retryable === true };
}

async function record(botId: string, source: RunSource, startedAt: number, run: RunRecord, result?: ExecuteResult) {
  const body = (result?.body ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  await prisma.botRun.create({ data: {
    botId, source, outcome: run.outcome, reason: run.reason.slice(0, 500),
    marketSlug: typeof body.marketSlug === "string" ? body.marketSlug : null,
    direction: typeof body.direction === "string" ? body.direction : null,
    amount: num(body.amount), shares: num(body.shares), price: num(body.price),
    paper: typeof body.paper === "boolean" ? body.paper : null,
    tradeId: run.tradeId ?? null,
    durationMs: Date.now() - startedAt,
  } }).catch(() => { /* The run log must never turn a placed order into a failure. */ });
}

function failure(error: unknown): RunRecord {
  // Every failure here happens before an order exists, so a later tick may retry.
  if (error instanceof StrategyMissingError) return { outcome: "FAILED", reason: error.message };
  if (error instanceof MarketError || error instanceof CandleError) return { outcome: "FAILED", reason: error.message, retryable: true };
  return { outcome: "FAILED", reason: "The bot could not be evaluated. No order was placed.", retryable: true };
}

/** Evaluates a rule bot now and trades if its rule says so. */
export async function runRuleBot(botId: string, spec: StrategySpec, source: RunSource, nowSec = Math.floor(Date.now() / 1000)): Promise<RunRecord> {
  const startedAt = Date.now();
  try {
    const decision = await decide(botId, spec, nowSec);
    if (!decision.trade) {
      const run: RunRecord = { outcome: "SAT_OUT", reason: decision.reason };
      await record(botId, source, startedAt, run, { status: 200, body: { marketSlug: decision.marketSlug } });
      return run;
    }
    const result = await executeTrade(botId, { source: "rule", direction: decision.direction, marketSlug: decision.marketSlug, requestId: decision.requestId, reason: decision.reason }, nowSec);
    const run = classify(result);
    await record(botId, source, startedAt, run, result);
    return run;
  } catch (error) {
    const run = failure(error);
    await record(botId, source, startedAt, run);
    return run;
  }
}

/** Acts on a TradingView (or any) alert for an alert-driven bot. */
export async function runAlert(botId: string, alertAction: string): Promise<{ run: RunRecord; result: ExecuteResult }> {
  const startedAt = Date.now();
  let result: ExecuteResult;
  try {
    result = await executeTrade(botId, { source: "alert", alertAction });
  } catch {
    result = { status: 503, body: { error: "The alert could not be processed right now. No order was placed." } };
  }
  const run = classify(result);
  await record(botId, "alert", startedAt, run, result);
  return { run, result };
}

/** Active bots. Bots without a strategy are skipped by the caller. */
export function activeBots() {
  return prisma.bot.findMany({
    where: { status: "ACTIVE" },
    select: { id: true, strategy: true, lastEvaluatedWindow: true },
  });
}

/** A tick stops starting new bots after this long, well inside the 60s limit. */
const TICK_BUDGET_MS = 35_000;

/**
 * One runner tick. Each due window is claimed with a conditional update just
 * before its bot runs, so overlapping ticks (two cron callers, a slow previous
 * tick) evaluate it once. Bots not reached within the time budget stay
 * unclaimed and the next tick picks them up inside the window's grace period.
 */
export async function runScheduledBots(nowSec = Math.floor(Date.now() / 1000)) {
  const started = Date.now();
  const paused = await pauseBotsOverPlan().catch(() => 0);
  const bots = await activeBots();
  const summary = { checked: bots.length, due: 0, traded: 0, satOut: 0, failed: 0, duplicate: 0, deferred: 0, paused };
  const due: Array<{ id: string; spec: StrategySpec; window: number; previous: number | null }> = [];
  for (const bot of bots) {
    let spec: StrategySpec;
    try { spec = parseStrategy(bot.strategy); } catch { continue; }
    if (spec.source !== "schedule" || !isWindowDue(spec.timeframe, nowSec)) continue;
    const window = windowIndex(spec, nowSec);
    if (bot.lastEvaluatedWindow !== null && bot.lastEvaluatedWindow >= window) continue;
    due.push({ id: bot.id, spec, window, previous: bot.lastEvaluatedWindow });
  }
  summary.due = due.length;

  async function runOne(b: (typeof due)[number]): Promise<RunRecord | null> {
    const claimed = await prisma.bot.updateMany({
      where: { id: b.id, status: "ACTIVE", OR: [{ lastEvaluatedWindow: null }, { lastEvaluatedWindow: { lt: b.window } }] },
      data: { lastEvaluatedWindow: b.window },
    });
    if (claimed.count !== 1) return null;
    const run = await runRuleBot(b.id, b.spec, "schedule", nowSec);
    // Nothing was ordered: hand the window back so a later tick retries it.
    if (run.outcome === "FAILED" && run.retryable) {
      await prisma.bot.updateMany({ where: { id: b.id, lastEvaluatedWindow: b.window }, data: { lastEvaluatedWindow: b.previous } }).catch(() => {});
    }
    return run;
  }

  // A few at a time: each run makes several outbound requests.
  const CONCURRENCY = 4;
  for (let i = 0; i < due.length; i += CONCURRENCY) {
    if (Date.now() - started > TICK_BUDGET_MS) { summary.deferred = due.length - i; break; }
    const runs = await Promise.all(due.slice(i, i + CONCURRENCY).map(runOne));
    for (const run of runs) {
      if (!run) continue;
      if (run.outcome === "TRADED") summary.traded++;
      else if (run.outcome === "SAT_OUT") summary.satOut++;
      else if (run.outcome === "DUPLICATE") summary.duplicate++;
      else summary.failed++;
    }
  }
  await prisma.runnerHeartbeat.upsert({
    where: { id: "runner" },
    create: { id: "runner", lastTickAt: new Date(), lastSummary: summary },
    update: { lastTickAt: new Date(), lastSummary: summary },
  }).catch(() => { /* a heartbeat failure must not fail the tick */ });
  return summary;
}
