import { describe, expect, it } from "vitest";
import { analyzeMarket, type MarketInput } from "./rules";

const act = (
  o: Partial<NonNullable<MarketInput["activity"]>> = {},
): NonNullable<MarketInput["activity"]> => ({
  windowSec: 300,
  txCount: 80,
  failedTxCount: 5,
  sampleComplete: true,
  buys: 60,
  sells: 20,
  uniqueBuyers: 30,
  buySol: 12,
  sellSol: 4,
  source: "helius",
  ...o,
});
const m = (o: Partial<MarketInput> = {}): MarketInput => ({
  dexId: "pumpfun",
  marketCapUsd: 20_000,
  bondingCurvePct: 25,
  activity: act(),
  ...o,
});

describe("Market Analyst (5-minute window)", () => {
  it("rates a busy, broad, buy-led curve coin High from 5-minute data alone (no hour totals needed)", () => {
    const r = analyzeMarket(m());
    expect(r.rating).toBe("High");
    expect(r.flags).toEqual([]);
    expect(r).toMatchObject({
      txns: 80,
      windowMin: 5,
      buySellRatio: 3,
      ratioBasis: "SOL",
      graduated: false,
      bondingCurvePct: 25,
    });
  });

  it("does not call an active young coin dead", () => {
    expect(
      analyzeMarket(
        m({
          activity: act({
            txCount: 20,
            buys: 12,
            sells: 8,
            uniqueBuyers: 8,
            buySol: 2,
            sellSol: 1.5,
          }),
        }),
      ).flags.some((f) => f.startsWith("Dead")),
    ).toBe(false);
  });

  it("is Unverified, not Low or High, when activity is missing", () => {
    const r = analyzeMarket(m({ activity: null }));
    expect(r.rating).toBe("Unverified");
    expect(r.txns).toBeNull();
  });

  it("flags dead launches, wallets cycling buys, sell pressure and bot congestion", () => {
    expect(analyzeMarket(m({ activity: act({ txCount: 3, buys: 2, sells: 1 }) })).flags[0]).toMatch(
      /^Dead launch/,
    );
    expect(analyzeMarket(m({ activity: act({ buys: 20, uniqueBuyers: 2 }) })).rating).toBe("Low");
    const sell = analyzeMarket(m({ activity: act({ buySol: 2, sellSol: 6 }) }));
    expect(sell.flags.some((f) => f.startsWith("Sell pressure"))).toBe(true);
    expect(sell.rating).toBe("Low");
    expect(
      analyzeMarket(m({ activity: act({ failedTxCount: 120 }) })).flags.some((f) =>
        f.startsWith("Heavy failed"),
      ),
    ).toBe(true);
  });

  it("caps indexed backup data (no unique wallets or SOL flow) at Medium and labels the ratio basis", () => {
    const r = analyzeMarket(
      m({
        activity: act({
          uniqueBuyers: null,
          buySol: null,
          sellSol: null,
          sampleComplete: false,
          txCount: 200,
          buys: 150,
          sells: 50,
        }),
      }),
    );
    expect(r.rating).not.toBe("High");
    expect(r.ratioBasis).toBe("trade count");
    expect(r.sampled).toBe(true);
  });
});
