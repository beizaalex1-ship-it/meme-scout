// Credits optimizer: decides which coins get the expensive checks (holders + wallet forensics + AI).
import type { SecurityReport } from "./rules";

export type PlanInput<T> = { item: T; quality: number; security: SecurityReport };

export type Plan<T> = {
  /** verified PASS coins, best first, capped */
  analyze: T[];
  /** verified FAIL: rejected now, no further credits spent */
  earlyReject: T[];
  /** Helius check failed (UNVERIFIED): skipped this run, may be retried next run */
  skippedUnverified: T[];
  /** PASS coins beyond the cap */
  overCap: T[];
};

export function planCandidates<T>(cands: PlanInput<T>[], maxCoins: number): Plan<T> {
  const pass = cands
    .filter((c) => c.security.verdict === "PASS")
    .sort((a, b) => b.quality - a.quality);
  return {
    analyze: pass.slice(0, maxCoins).map((c) => c.item),
    overCap: pass.slice(maxCoins).map((c) => c.item),
    earlyReject: cands.filter((c) => c.security.verdict === "FAIL").map((c) => c.item),
    skippedUnverified: cands.filter((c) => c.security.verdict === "UNVERIFIED").map((c) => c.item),
  };
}

/**
 * Freshest-first priority (higher = checked first). Coins showing signs of life (recent trades or a
 * curve that has started filling) come before ones with none; within each group, the youngest first.
 * Unknown launch time ranks after every known one in its group. Never used to approve a coin.
 */
export function freshnessPriority(p: {
  launchedAtMs: number | null;
  nowMs: number;
  recentTxns: number;
  curvePct: number | null;
}) {
  const alive = p.recentTxns > 0 || (p.curvePct ?? 0) > 0;
  const ageSec =
    p.launchedAtMs !== null && Number.isFinite(p.launchedAtMs)
      ? Math.max(0, (p.nowMs - p.launchedAtMs) / 1000)
      : null;
  const freshness = ageSec === null ? 0 : Math.max(1, 100_000 - ageSec);
  return (alive ? 1_000_000 : 0) + freshness;
}
