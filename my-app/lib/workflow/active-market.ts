import { fetchMarket, MarketError, type MarketChoice } from "../polymarket-markets";
import { windowStart } from "../runner/schedule";
import type { StrategySpec } from "./strategy";

/**
 * Resolves the up/down market that is open right now for an asset and
 * timeframe. Polymarket rotates these markets every window, so the slug is
 * derived from the current window and then verified against Gamma — a slug is
 * never assumed to exist.
 */

const SHORT_NAME: Record<StrategySpec["asset"], string> = { BTC: "btc", ETH: "eth" };

/**
 * The slug of the market for the window containing `nowSec`. Only the current
 * window: falling back to the previous one could buy into a market that has
 * already ended but still briefly accepts orders.
 */
export function candidateSlugs(spec: Pick<StrategySpec, "asset" | "timeframe">, nowSec: number): string[] {
  return [`${SHORT_NAME[spec.asset]}-updown-${spec.timeframe}-${windowStart(spec.timeframe, nowSec)}`];
}

export type ResolvedMarket = {
  market: MarketChoice;
  slug: string;
  up: { label: string; assetId: string };
  down: { label: string; assetId: string };
};

function pickOutcome(market: MarketChoice, aliases: string[]) {
  return market.outcomes.find(o => aliases.includes(o.label.trim().toLowerCase())) ?? null;
}

/**
 * Returns the open market plus its UP/DOWN token ids. Throws rather than
 * returning a partial result: an unresolved outcome must never reach an order.
 */
export async function resolveActiveMarket(
  spec: Pick<StrategySpec, "asset" | "timeframe">,
  nowSec: number = Math.floor(Date.now() / 1000),
  fetcher: typeof fetch = fetch,
): Promise<ResolvedMarket> {
  const slugs = candidateSlugs(spec, nowSec);
  const failures: string[] = [];
  for (const slug of slugs) {
    let market: MarketChoice;
    try {
      market = await fetchMarket(slug, fetcher);
    } catch (error) {
      failures.push(`${slug}: ${error instanceof Error ? error.message : "lookup failed"}`);
      continue;
    }
    if (!market.tradable) { failures.push(`${slug}: not accepting orders`); continue; }
    if (market.endsAt !== null && market.endsAt <= nowSec) { failures.push(`${slug}: already ended`); continue; }
    const up = pickOutcome(market, ["up", "yes"]);
    const down = pickOutcome(market, ["down", "no"]);
    if (!up || !down || up.assetId === down.assetId) {
      failures.push(`${slug}: up/down outcomes could not be identified`);
      continue;
    }
    return { market, slug, up, down };
  }
  throw new MarketError(
    `No open ${spec.asset} ${spec.timeframe} up/down market right now. Checked ${slugs.length} candidate${slugs.length === 1 ? "" : "s"}.`,
    409,
  );
}
