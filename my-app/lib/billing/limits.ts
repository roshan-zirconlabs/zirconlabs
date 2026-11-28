import { prisma } from "@/lib/prisma";
import { PLANS, effectivePlan } from "./plans";

/**
 * Plan limits at run time. A plan caps how many bots run at once; when a paid
 * period ends (or a user drops to a smaller plan) the bots switched on most
 * recently are paused until the count fits. Checked every tick and before
 * every real-money order, so a lapsed plan never keeps its extra bots.
 */

/** Active bots for a user, earliest switched on first: those keep running. */
async function activeInOrder(userId: string) {
  return prisma.bot.findMany({
    where: { userId, status: "ACTIVE" },
    orderBy: [{ activatedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    select: { id: true },
  });
}

export async function activeBotLimit(userId: string): Promise<number> {
  const sub = await prisma.subscription.findUnique({ where: { userId } });
  return PLANS[effectivePlan(sub)].activeBots;
}

/** Whether this bot is among the ones the owner's plan lets run. */
export async function withinPlan(botId: string, userId: string): Promise<boolean> {
  const [limit, active] = await Promise.all([activeBotLimit(userId), activeInOrder(userId)]);
  const position = active.findIndex(b => b.id === botId);
  return position !== -1 && position < limit;
}

/** Pauses bots beyond each user's limit, recording why on each bot. */
export async function pauseBotsOverPlan(): Promise<number> {
  const smallestLimit = Math.min(...Object.values(PLANS).map(p => p.activeBots));
  const groups = await prisma.bot.groupBy({ by: ["userId"], where: { status: "ACTIVE" }, _count: { _all: true } });
  let paused = 0;
  for (const group of groups) {
    if (group._count._all <= smallestLimit) continue;
    const limit = await activeBotLimit(group.userId);
    const active = await activeInOrder(group.userId);
    const extra = active.slice(limit).map(b => b.id);
    if (extra.length === 0) continue;
    await prisma.bot.updateMany({ where: { id: { in: extra }, status: "ACTIVE" }, data: { status: "INACTIVE" } });
    await prisma.botRun.createMany({
      data: extra.map(botId => ({
        botId, source: "schedule", outcome: "FAILED",
        reason: `Paused: your plan runs ${limit} bot${limit === 1 ? "" : "s"} at a time. Renew or upgrade on the Plans page, then turn this bot back on.`,
      })),
    });
    paused += extra.length;
  }
  return paused;
}
