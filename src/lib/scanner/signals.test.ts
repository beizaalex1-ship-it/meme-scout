import { describe, expect, it } from "vitest";
import type { ForensicsReport } from "./forensics";
import type { ActivitySummary } from "./onchain";
import { computeEarlySignals, formatSignalsSection } from "./signals";

const NOW = 1_800_000_000;
const act = (o: Partial<ActivitySummary> = {}): ActivitySummary => ({
  windowSec: 300,
  txCount: 80,
  failedTxCount: 2,
  sampled: 12,
  sampleComplete: true,
  buys: 10,
  sells: 2,
  uniqueBuyers: 9,
  uniqueSellers: 2,
  buySol: 6,
  sellSol: 1,
  lastTradeAt: NOW - 20,
  firstSampleAt: NOW - 280,
  ...o,
});
const fx = (o: Partial<ForensicsReport> = {}): ForensicsReport => ({
  status: "COMPLETE",
  creator: { wallet: "C", status: "VERIFIED", source: "t", evidence: "t" },
  creatorHistory: {
    status: "VERIFIED",
    priorLaunchesSeen: 0,
    txsChecked: 50,
    soldThisTokenInWindow: false,
    note: "",
  },
  creatorBuyPct: 1,
  earlyBuyers: [
    { wallet: "C", pct: 9, slotOffset: 0, signature: "s0" },
    { wallet: "b1", pct: 3, slotOffset: 5, signature: "s1" },
  ],
  snipers: [],
  fundingClusters: [],
  bundle: { status: "NONE_OBSERVED", wallets: [], note: "" },
  creatorLinkedPct: 1,
  verifiedFacts: [],
  suspected: [],
  redFlags: [],
  limitations: [],
  ...o,
});
const run = (o: Partial<Parameters<typeof computeEarlySignals>[0]> = {}) =>
  computeEarlySignals({
    activity: act(),
    bondingCurvePct: 30,
    launchedAtSec: NOW - 300,
    forensics: fx(),
    nowSec: NOW,
    ...o,
  });
const status = (r: ReturnType<typeof run>, k: string) => r.signals.find((s) => s.key === k)?.status;

describe("early-detection signals", () => {
  it("reports early strength when every signal is verified and positive", () => {
    const r = run();
    expect(r.signals.every((s) => s.status === "POSITIVE")).toBe(true);
    expect(r.summary).toBe("EARLY_STRENGTH");
  });

  it("never treats missing data as positive", () => {
    const r = run({ activity: null, launchedAtSec: null, forensics: undefined });
    expect(r.positives).toBe(0);
    expect(r.unverified).toBe(6);
    expect(r.summary).toBe("INSUFFICIENT_DATA");
  });

  it("flags sell pressure and wallets cycling buys", () => {
    const r = run({ activity: act({ buys: 8, uniqueBuyers: 1, buySol: 1, sellSol: 4 }) });
    expect(status(r, "buyPressure")).toBe("NEGATIVE");
    expect(status(r, "buyerBreadth")).toBe("NEGATIVE");
    expect(r.summary).not.toBe("EARLY_STRENGTH");
  });

  it("flags dead or stale trading and a slow curve", () => {
    const r = run({
      activity: act({ txCount: 3, uniqueBuyers: 4, lastTradeAt: NOW - 400 }),
      bondingCurvePct: 2,
      launchedAtSec: NOW - 600,
    });
    expect(status(r, "tradeVelocity")).toBe("NEGATIVE");
    expect(status(r, "freshness")).toBe("NEGATIVE");
    expect(status(r, "curveSpeed")).toBe("NEGATIVE");
    expect(r.summary).toBe("WEAK");
  });

  it("marks snipers or suspected links as a non-organic launch, and partial forensics as unverified", () => {
    expect(
      status(
        run({ forensics: fx({ snipers: [{ wallet: "s", pct: 4, slotOffset: 1 }] }) }),
        "organicLaunch",
      ),
    ).toBe("NEGATIVE");
    expect(status(run({ forensics: fx({ suspected: ["shared funder"] }) }), "organicLaunch")).toBe(
      "NEGATIVE",
    );
    expect(status(run({ forensics: fx({ status: "PARTIAL" }) }), "organicLaunch")).toBe(
      "UNVERIFIED",
    );
    // the creator's own buy is not counted as an outside early buyer
    expect(status(run(), "organicLaunch")).toBe("POSITIVE");
  });

  it("labels sample-based signals when the trade sample is incomplete", () => {
    const r = run({ activity: act({ sampleComplete: false }) });
    expect(r.signals.find((s) => s.key === "buyPressure")?.sampled).toBe(true);
    expect(r.signals.find((s) => s.key === "tradeVelocity")?.sampled).toBeUndefined();
    expect(formatSignalsSection(r).join("\n")).toContain("(sampled)");
  });
});
