import { describe, expect, it } from "vitest";
import {
  buildProfitReport,
  DEFAULT_SETTINGS,
  simulateTrade,
  summarize,
  type PredictionRow,
  type ProfitSettings,
} from "./profit";

const noCost: ProfitSettings = {
  ...DEFAULT_SETTINGS,
  stakeSol: 1,
  feePct: 0,
  networkFeeSol: 0,
  fallbackImpactPct: 0,
};
const obs = (
  prices: Partial<Record<"5m" | "15m" | "30m" | "60m" | "24h", number | "pending" | "delisted">>,
) =>
  Object.entries(prices).map(([checkpoint, v]) =>
    v === "pending"
      ? { checkpoint, status: "pending", price_usd: null, reason: null }
      : v === "delisted"
        ? {
            checkpoint,
            status: "unavailable",
            price_usd: null,
            reason: "Token no longer listed on DexScreener",
          }
        : { checkpoint, status: "recorded", price_usd: v, reason: null },
  );
const row = (o: Partial<PredictionRow> = {}): PredictionRow => ({
  id: "p",
  mint: "m",
  symbol: "X",
  detected_at: "2026-11-01T00:00:00Z",
  status: "alerted",
  score: 75,
  initial_price_usd: 1,
  curve_sol: null,
  early_signals: "MIXED",
  prediction_observations: obs({ "5m": 1.2, "15m": 1.5, "30m": 0.9, "60m": 2 }),
  ...o,
});
const closed = (r: ReturnType<typeof simulateTrade>) => {
  if (r.kind !== "closed") throw new Error(`expected closed, got ${r.kind}`);
  return r;
};

describe("profit simulation", () => {
  it("with no costs, profit equals the price change at the hold checkpoint", () => {
    const r = closed(simulateTrade(row(), noCost));
    expect(r.pnlPct).toBe(100);
    expect(r.exitAt).toBe("60m");
  });

  it("charges fees and network costs on both sides", () => {
    // 1 SOL stake, 1% fee each side, 0.001 SOL per tx, flat price: 0.99 * 0.99 - 0.001 back for 1.001 spent
    const r = closed(
      simulateTrade(row({ prediction_observations: obs({ "60m": 1 }) }), {
        ...noCost,
        feePct: 1,
        networkFeeSol: 0.001,
      }),
    );
    expect(r.pnlSol).toBeCloseTo(0.9801 - 0.001 - 1.001, 6);
  });

  it("applies constant-product price impact from the recorded curve size", () => {
    // V = 0 real + 30 virtual SOL. Buying 30 SOL at flat price returns 30/(1+1)=15 at spot,
    // then selling 15 into a curve with V=30 returns 15/(1+0.5)=10. Loss = 20 of 30.
    const r = closed(
      simulateTrade(row({ curve_sol: 0, prediction_observations: obs({ "60m": 1 }) }), {
        ...noCost,
        stakeSol: 30,
      }),
    );
    expect(r.pnlSol).toBeCloseTo(-20, 6);
    expect(r.impactEstimated).toBe(false);
  });

  it("uses the fallback impact and says so when the curve size is unknown", () => {
    const r = closed(
      simulateTrade(row({ prediction_observations: obs({ "60m": 1 }) }), {
        ...noCost,
        fallbackImpactPct: 10,
      }),
    );
    expect(r.pnlPct).toBeCloseTo(-19, 6);
    expect(r.impactEstimated).toBe(true);
  });

  it("takes profit or stops out at the first checkpoint that crosses the line", () => {
    expect(
      closed(simulateTrade(row(), { ...noCost, takeProfitPct: 40, stopLossPct: 20 })),
    ).toMatchObject({ exitAt: "15m", exitReason: "takeProfit", pnlPct: 50 });
    const down = row({ prediction_observations: obs({ "5m": 0.95, "15m": 0.7, "60m": 3 }) });
    expect(
      closed(simulateTrade(down, { ...noCost, takeProfitPct: 40, stopLossPct: 20 })),
    ).toMatchObject({ exitAt: "15m", exitReason: "stopLoss", pnlPct: -30 });
  });

  it("late entry buys at the 5-minute price", () => {
    expect(closed(simulateTrade(row(), { ...noCost, lateEntry: true })).pnlPct).toBeCloseTo(
      (2 / 1.2 - 1) * 100,
      1,
    );
  });

  it("never invents an exit price", () => {
    expect(
      simulateTrade(row({ prediction_observations: obs({ "60m": "pending" }) }), noCost).kind,
    ).toBe("open");
    expect(
      simulateTrade(row({ prediction_observations: obs({ "60m": "delisted" }) }), noCost),
    ).toMatchObject({ kind: "noExit", delisted: true });
    expect(simulateTrade(row({ initial_price_usd: null }), noCost).kind).toBe("noEntry");
  });
});

describe("profit report", () => {
  it("summarizes wins, totals and a worst case that counts missing exits as total losses", () => {
    const st = summarize(
      "t",
      [
        closed(simulateTrade(row(), noCost)),
        closed(simulateTrade(row({ prediction_observations: obs({ "60m": 0.5 }) }), noCost)),
        simulateTrade(row({ prediction_observations: obs({ "60m": "delisted" }) }), noCost),
      ],
      noCost,
    );
    expect(st).toMatchObject({
      coins: 3,
      closed: 2,
      wins: 1,
      winRatePct: 50,
      totalPnlSol: 0.5,
      medianPnlPct: 25,
      noExit: 1,
      delisted: 1,
      worstCaseTotalSol: -0.5,
    });
  });

  it("groups by status, score and early signals and compares exit rules on alerted coins", () => {
    const rep = buildProfitReport(
      [row(), row({ id: "q", status: "rejected", score: null, early_signals: null })],
      noCost,
    );
    expect(rep.byStatus.map((g) => g.label)).toEqual(["alerted", "rejected"]);
    expect(rep.byScore.map((g) => g.label)).toEqual(["70+", "No score"]);
    expect(rep.bySignals.map((g) => g.label)).toEqual(["Mixed", "Not recorded"]);
    expect(rep.strategyPool).toBe("alerted");
    expect(rep.strategies.every((x) => x.stats.coins === 1)).toBe(true);
  });
});
