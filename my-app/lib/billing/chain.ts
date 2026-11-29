import "server-only";
import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PLANS, extendPeriod, type PlanId } from "./plans";

/**
 * Stablecoin payments on Polygon, matched by amount.
 *
 * An invoice asks for the plan price plus a few cents that no other live
 * invoice uses (9.37 USDC, say). A transfer of exactly that amount to the
 * treasury, made while the invoice was open, pays it — whichever wallet or
 * exchange sent it — and the transaction is the receipt. Nobody can claim
 * someone else's payment: the amount and the time decide which invoice it
 * pays, never a pasted hash. Transfers that match nothing are recorded for
 * refunds.
 */

/** Accepted tokens: all 6-decimal dollar stablecoins (verified on-chain 2026-11-23). */
export const ACCEPTED_TOKENS: Record<string, string> = {
  "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359": "USDC",
  "0x2791bca1f2de4661ed88a30c99a7a9449aa84174": "USDC.e",
  "0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb": "pUSD",
};
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const INVOICE_TTL_MS = 6 * 60 * 60 * 1000;
/** A transfer made up to this long after expiry still pays its invoice. */
const GRACE_MS = 60 * 60 * 1000;
/** Allowed clock difference between this server and block timestamps. */
const CLOCK_SKEW_MS = 2 * 60 * 1000;
/** Blocks per eth_getLogs call; public RPCs cap the range. */
const LOG_CHUNK = 2000;
/** On-demand checks are skipped when a scan ran this recently. */
const MIN_SCAN_INTERVAL_MS = 15 * 1000;
const CURSOR_ID = "payments";
const MICRO = BigInt(1_000_000);

export class BillingNotConfiguredError extends Error {
  constructor() { super("Payments are not set up on this deployment yet."); }
}

export function treasuryAddress(): string {
  const value = process.env.PAYMENT_ADDRESS?.trim().toLowerCase() ?? "";
  if (!/^0x[0-9a-f]{40}$/.test(value)) throw new BillingNotConfiguredError();
  return value;
}

function rpcUrl(): string {
  return process.env.POLYGON_RPC_URL?.trim() || "https://polygon-bor-rpc.publicnode.com";
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => null) as { result?: T; error?: { message?: string } } | null;
  if (!res.ok || !body || body.error || body.result === undefined || body.result === null) {
    throw new Error(`Polygon RPC ${method} failed: ${body?.error?.message ?? res.status}`);
  }
  return body.result;
}

/** The newest finalized block: transfers in it cannot be reorganized away. */
async function finalizedHead(): Promise<{ number: number; time: Date }> {
  const block = await rpc<{ number: string; timestamp: string }>("eth_getBlockByNumber", ["finalized", false]);
  return { number: Number.parseInt(block.number, 16), time: new Date(Number.parseInt(block.timestamp, 16) * 1000) };
}

export function formatUnits(units: string): string {
  const n = BigInt(units);
  const whole = n / MICRO;
  const frac = (n % MICRO).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac.padEnd(2, "0")}` : `${whole}.00`;
}

/** Price in token units; prices are whole cents. */
function priceUnits(plan: Exclude<PlanId, "FREE">, email?: string | null): bigint {
  // Accounts listed in BILLING_TEST_EMAILS pay $1 for any plan, so the whole
  // payment path can be tested on mainnet cheaply. Nobody else is affected.
  const testers = (process.env.BILLING_TEST_EMAILS ?? "").split(",").map(e => e.trim().toLowerCase()).filter(Boolean);
  const usd = email && testers.includes(email.toLowerCase()) ? 1 : PLANS[plan].priceUsd;
  return BigInt(Math.round(usd * 100)) * BigInt(10_000);
}

/**
 * Returns the user's open invoice for this plan, or creates one with an
 * amount no other live invoice uses. A user has one open invoice at a time:
 * asking for another plan replaces it.
 */
export async function openInvoice(userId: string, plan: Exclude<PlanId, "FREE">, email?: string | null) {
  treasuryAddress();
  const now = new Date();
  const open = await prisma.payment.findFirst({
    where: { userId, status: "PENDING", expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
  });
  if (open?.plan === plan) return open;
  if (open) await prisma.payment.updateMany({ where: { id: open.id, status: "PENDING" }, data: { status: "EXPIRED" } });

  // Nothing else is waiting for money: start reading the chain from now, so
  // an old transfer sitting in an unscanned backlog cannot pay this invoice.
  const others = await prisma.payment.count({ where: { status: "PENDING" } });
  if (others === 0) {
    const head = await finalizedHead();
    await prisma.chainCursor.upsert({
      where: { id: CURSOR_ID },
      create: { id: CURSOR_ID, block: head.number },
      update: { block: head.number },
    });
  }

  const base = priceUnits(plan, email);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    // 1-99 cents on top of the price tells live invoices apart.
    const amountUnits = (base + BigInt(crypto.randomInt(1, 100)) * BigInt(10_000)).toString();
    // An expired invoice can still be paid during its grace hour, so its
    // amount stays reserved until then, not just until it expires.
    const clash = await prisma.payment.findFirst({
      where: { amountUnits, status: { in: ["PENDING", "EXPIRED"] }, expiresAt: { gt: new Date(now.getTime() - GRACE_MS) } },
    });
    if (clash) continue;
    try {
      return await prisma.payment.create({
        data: { userId, plan, amountUnits, expiresAt: new Date(now.getTime() + INVOICE_TTL_MS) },
      });
    } catch (error) {
      // Another request took this amount at the same moment; pick again.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
      throw error;
    }
  }
  throw new Error("Too many open invoices right now. Try again in a minute.");
}

type Log = { address: string; topics: string[]; data: string; transactionHash: string; blockNumber: string; logIndex: string };

/**
 * Reads new finalized transfers to the treasury and settles the invoices
 * they pay. Lateness is judged by the block's timestamp, not by when the
 * scan happens, so a payment made on time still counts after an outage.
 */
export async function scanPayments(options: { force?: boolean } = {}): Promise<{ scanned: number; paid: number; unmatched: number; skipped?: boolean }> {
  const summary = { scanned: 0, paid: 0, unmatched: 0 };
  const now = new Date();
  const pending = await prisma.payment.count({ where: { status: "PENDING" } });
  if (pending === 0) return summary;

  const treasury = treasuryAddress();
  const cursor = await prisma.chainCursor.findUnique({ where: { id: CURSOR_ID } });
  if (!cursor) {
    const head = await finalizedHead();
    await prisma.chainCursor.create({ data: { id: CURSOR_ID, block: head.number, scannedAt: now } });
    return summary;
  }
  if (!options.force && cursor.scannedAt && now.getTime() - cursor.scannedAt.getTime() < MIN_SCAN_INTERVAL_MS) {
    return { ...summary, skipped: true };
  }
  await prisma.chainCursor.update({ where: { id: CURSOR_ID }, data: { scannedAt: now } });

  const head = await finalizedHead();
  const toTopic = `0x${treasury.slice(2).padStart(64, "0")}`;
  const blockTimes = new Map<number, Date>();
  async function blockTime(n: number): Promise<Date> {
    const known = blockTimes.get(n);
    if (known) return known;
    const block = await rpc<{ timestamp: string }>("eth_getBlockByNumber", [`0x${n.toString(16)}`, false]);
    const t = new Date(Number.parseInt(block.timestamp, 16) * 1000);
    blockTimes.set(n, t);
    return t;
  }

  let from = cursor.block + 1;
  while (from <= head.number) {
    const to = Math.min(from + LOG_CHUNK - 1, head.number);
    const logs = await rpc<Log[]>("eth_getLogs", [{
      fromBlock: `0x${from.toString(16)}`,
      toBlock: `0x${to.toString(16)}`,
      address: Object.keys(ACCEPTED_TOKENS),
      topics: [TRANSFER_TOPIC, null, toTopic],
    }]);
    for (const log of logs) {
      const token = log.address.toLowerCase();
      if (!ACCEPTED_TOKENS[token]) continue;
      summary.scanned += 1;
      const receipt = {
        txHash: log.transactionHash.toLowerCase(),
        logIndex: Number.parseInt(log.logIndex, 16),
        token,
        fromAddress: `0x${log.topics[1].slice(26)}`,
        blockNumber: Number.parseInt(log.blockNumber, 16),
        amountUnits: BigInt(log.data).toString(),
      };
      const time = await blockTime(receipt.blockNumber);
      // The one invoice that was open when this transfer was made.
      const candidates = await prisma.payment.findMany({
        where: {
          amountUnits: receipt.amountUnits,
          status: { in: ["PENDING", "EXPIRED"] },
          createdAt: { lte: new Date(time.getTime() + CLOCK_SKEW_MS) },
          expiresAt: { gte: new Date(time.getTime() - GRACE_MS) },
        },
        take: 2,
      });
      if (candidates.length === 1 && await markPaid(candidates[0].id, receipt)) summary.paid += 1;
      else if (await recordUnmatched(receipt, time)) summary.unmatched += 1;
    }
    // Advance only past blocks fully processed, so a failure re-reads them.
    await prisma.chainCursor.update({ where: { id: CURSOR_ID }, data: { block: to } });
    from = to + 1;
  }

  // Expire by chain time: an invoice is past saving only once the chain has
  // moved beyond its grace hour.
  await prisma.payment.updateMany({
    where: { status: "PENDING", expiresAt: { lt: new Date(head.time.getTime() - GRACE_MS) } },
    data: { status: "EXPIRED" },
  });
  return summary;
}

type Receipt = { txHash: string; logIndex: number; token: string; fromAddress: string; blockNumber: number; amountUnits: string };

async function recordUnmatched(r: Receipt, blockTime: Date): Promise<boolean> {
  const created = await prisma.unmatchedTransfer.createMany({
    data: [{ txHash: r.txHash, logIndex: r.logIndex, token: r.token, fromAddress: r.fromAddress, amountUnits: r.amountUnits, blockNumber: r.blockNumber, blockTime }],
    skipDuplicates: true,
  });
  return created.count === 1;
}

async function markPaid(paymentId: string, r: Receipt): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // The same transfer can never pay twice.
    if (await tx.payment.findFirst({ where: { txHash: r.txHash, logIndex: r.logIndex } })) return false;
    const claimed = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: ["PENDING", "EXPIRED"] } },
      data: { status: "PAID", paidAt: new Date(), txHash: r.txHash, logIndex: r.logIndex, token: r.token, fromAddress: r.fromAddress, blockNumber: r.blockNumber },
    });
    if (claimed.count !== 1) return false;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const sub = await tx.subscription.findUnique({ where: { userId: payment.userId } });
    const currentPeriodEnd = newPeriodEnd(sub, payment.plan as Exclude<PlanId, "FREE">);
    await tx.subscription.upsert({
      where: { userId: payment.userId },
      create: { userId: payment.userId, plan: payment.plan, status: "ACTIVE", currentPeriodEnd },
      update: { plan: payment.plan, status: "ACTIVE", currentPeriodEnd },
    });
    return true;
  });
}

/**
 * The period a payment buys. Renewing the same plan stacks; switching plans
 * converts the paid time left into time on the new plan at its price, so
 * nothing already paid for is lost.
 */
export function newPeriodEnd(
  sub: { plan: PlanId; currentPeriodEnd: Date | null } | null,
  plan: Exclude<PlanId, "FREE">,
  now = new Date(),
): Date {
  if (!sub || sub.plan === plan || sub.plan === "FREE") return extendPeriod(sub?.plan === plan ? sub.currentPeriodEnd : null, now);
  const left = sub.currentPeriodEnd ? Math.max(0, sub.currentPeriodEnd.getTime() - now.getTime()) : 0;
  const credit = left * (PLANS[sub.plan].priceUsd / PLANS[plan].priceUsd);
  return new Date(extendPeriod(null, now).getTime() + credit);
}
