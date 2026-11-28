import { describe, expect, it } from "vitest";
import type { ForensicsReport } from "./forensics";
import type { ActivitySummary } from "./onchain";
import { analyzeMarket, analyzeSecurity, analyzeWallets, scoreWithEvidence } from "./rules";
import { rulesOnlyReport, RULES_POINTS } from "./rules-score";
import { computeEarlySignals } from "./signals";
import { alignScoreWithDecision } from "./ai-errors";

const NOW = 1_800_000_000;
const act = (o: Partial<ActivitySummary> = {}): ActivitySummary => ({
  windowSec: 300, txCount: 80, failedTxCount: 2, sampled: 80, sampleComplete: true,
  buys: 60, sells: 20, uniqueBuyers: 30, uniqueSellers: 10, buySol: 12, sellSol: 3,
  lastTradeAt: NOW - 20, firstSampleAt: NOW - 280, ...o,
});
const fx = (o: Partial<ForensicsReport> = {}): ForensicsReport => ({
  status: "COMPLETE",
  creator: { wallet: "C", status: "VERIFIED", source: "t", evidence: "t" },
  creatorHistory: { status: "VERIFIED", priorLaunchesSeen: 0, txsChecked: 50, soldThisTokenInWindow: false, note: "" },
  creatorBuyPct: 1, earlyBuyers: [{ wallet: "b1", pct: 2, slotOffset: 5, signature: "s1" }],
  snipers: [], fundingClusters: [], bundle: { status: "NONE_OBSERVED", wallets: [], note: "" },
  creatorLinkedPct: 1, verifiedFacts: [], suspected: [], redFlags: [], limitations: [], ...o,
});
const security = analyzeSecurity({ mintAuthority: null, freezeAuthority: null, extensions: [], transferFeeBps: 0, dexId: "pumpfun" }, "pumpfun");
const build = (a: ActivitySummary | null, f: ForensicsReport | undefined, links = 2, paid = false) => {
  const market = analyzeMarket({ dexId: "pumpfun", marketCapUsd: 20_000, bondingCurvePct: 30, activity: a });
  const earlySignals = computeEarlySignals({ activity: a, bondingCurvePct: 30, launchedAtSec: NOW - 300, forensics: f, nowSec: NOW });
  const wallet = analyzeWallets({ pcts: [3, 2, 2], excluded: 1 }, undefined, f);
  const socials = { dexPaid: { status: paid ? ("PAID" as const) : ("NOT_PAID" as const), boosts: 0 }, websites: links ? ["https://x.example"] : [], socials: links > 1 ? ["twitter: x"] : [] };
  return { input: { market, earlySignals, wallet, security, socials }, wallet };
};

describe("rules-only research", () => {
  it("pursues a strong, clean, verified launch and explains every point", () => {
    const { input } = build(act(), fx(), 2, true);
    const r = rulesOnlyReport(input as Parameters<typeof rulesOnlyReport>[0]);
    expect(r.opportunity.riskManager.decision).toBe("PURSUE");
    expect(r.opportunity.score).toBeGreaterThanOrEqual(70);
    const sum = r.opportunity.breakdown.reduce((t, b) => t + b.points, 0);
    expect(r.opportunity.score).toBe(Math.max(1, Math.min(100, sum)));
    expect(r.opportunity.breakdown[0]).toEqual({ item: "Base", points: RULES_POINTS.base });
    expect(r.social.hype).toBe("unclear");
    expect(r.chief.takeaway).toMatch(/^Rules-only PURSUE/);
  });

  it("never pursues when trade data is missing, and missing data counts against", () => {
    const { input } = build(null, undefined, 0);
    const r = rulesOnlyReport(input as Parameters<typeof rulesOnlyReport>[0]);
    expect(r.opportunity.riskManager.decision).not.toBe("PURSUE");
    expect(r.opportunity.score).toBeLessThan(40);
    expect(r.opportunity.bear.points.some((p) => p.includes("UNVERIFIED"))).toBe(true);
    expect(r.chief.bullets[0]).toBe("Market: trade activity unavailable");
  });

  it("avoids sell-heavy launches with snipers", () => {
    const f = fx({ snipers: [{ wallet: "s", pct: 4, slotOffset: 1 }] });
    const { input } = build(act({ buySol: 2, sellSol: 8, txCount: 3, uniqueBuyers: 1, buys: 6, lastTradeAt: NOW - 400 }), f, 0);
    const r = rulesOnlyReport(input as Parameters<typeof rulesOnlyReport>[0]);
    expect(r.opportunity.riskManager.decision).toBe("AVOID");
  });

  it("still goes through the same decision and evidence caps as AI research", () => {
    const { input, wallet } = build(act(), fx({ status: "PARTIAL" }), 2, true);
    const r = rulesOnlyReport(input as Parameters<typeof rulesOnlyReport>[0]);
    const aligned = alignScoreWithDecision(r.opportunity.score, r.opportunity.riskManager.decision);
    expect(scoreWithEvidence(aligned.score, security, wallet).score).toBeLessThanOrEqual(60);
  });
});
