// Early-detection signals (pure, testable). Built only from data the scanner already fetched:
// the 5-minute on-chain activity window, bonding-curve progress, launch time and wallet forensics.
// No extra RPC calls. A signal without the data behind it is UNVERIFIED, never assumed.
import type { ForensicsReport } from "./forensics";
import type { ActivitySummary } from "./onchain";

export type SignalStatus = "POSITIVE" | "NEUTRAL" | "NEGATIVE" | "UNVERIFIED";

export type EarlySignal = {
  key:
    "buyPressure" | "buyerBreadth" | "tradeVelocity" | "curveSpeed" | "freshness" | "organicLaunch";
  label: string;
  status: SignalStatus;
  detail: string;
  /** true when the numbers come from a partial trade sample rather than every trade in the window */
  sampled?: boolean;
};

export type EarlySignalsReport = {
  signals: EarlySignal[];
  positives: number;
  negatives: number;
  unverified: number;
  /** "EARLY_STRENGTH" needs 3+ positives, no negatives and at most one unverified signal. */
  summary: "EARLY_STRENGTH" | "MIXED" | "WEAK" | "INSUFFICIENT_DATA";
};

export const SIGNAL = {
  minBuysForPressure: 5,
  buySolRatioPositive: 1.5,
  sellSolRatioNegative: 1.5,
  breadthPositive: 8,
  breadthConcentratedMax: 2,
  velocityPositivePerMin: 10,
  velocityDeadPerMin: 1,
  curveSpeedPositivePctPerMin: 3,
  curveSpeedSlowPctPerMin: 0.5,
  freshSec: 60,
  staleSec: 180,
  organicTopBuyerMaxPct: 5,
} as const;

const r1 = (n: number) => Math.round(n * 10) / 10;

export type SignalInput = {
  activity: ActivitySummary | null;
  bondingCurvePct: number | null;
  /** launch time in unix seconds; null = unknown */
  launchedAtSec: number | null;
  forensics: ForensicsReport | undefined;
  nowSec: number;
};

export function computeEarlySignals(i: SignalInput): EarlySignalsReport {
  const a = i.activity;
  const sampled = a ? !a.sampleComplete : undefined;
  const signals: EarlySignal[] = [];
  // Buy pressure, breadth and freshness come from the parsed trade sample; velocity uses the full signature list.
  const fromSample = new Set<EarlySignal["key"]>(["buyPressure", "buyerBreadth", "freshness"]);
  const push = (s: EarlySignal) =>
    signals.push(
      sampled && s.status !== "UNVERIFIED" && fromSample.has(s.key) ? { ...s, sampled: true } : s,
    );
  const noActivity = "Trade activity unavailable";

  // 1. Buy pressure: SOL flowing in vs out of the curve over the window.
  if (!a || a.buySol === null || a.sellSol === null)
    push({ key: "buyPressure", label: "Buy pressure", status: "UNVERIFIED", detail: noActivity });
  else if (a.buys < SIGNAL.minBuysForPressure)
    push({
      key: "buyPressure",
      label: "Buy pressure",
      status: "NEUTRAL",
      detail: `Only ${a.buys} buy(s) in ${a.windowSec / 60} min`,
    });
  else {
    const status: SignalStatus =
      a.buySol >= a.sellSol * SIGNAL.buySolRatioPositive
        ? "POSITIVE"
        : a.sellSol >= a.buySol * SIGNAL.sellSolRatioNegative
          ? "NEGATIVE"
          : "NEUTRAL";
    push({
      key: "buyPressure",
      label: "Buy pressure",
      status,
      detail: `${a.buys} buys / ${a.sells} sells, ${r1(a.buySol)} SOL in vs ${r1(a.sellSol)} SOL out`,
    });
  }

  // 2. Buyer breadth: many distinct wallets buying, not one or two wallets cycling.
  if (!a || a.uniqueBuyers === null)
    push({ key: "buyerBreadth", label: "Buyer breadth", status: "UNVERIFIED", detail: noActivity });
  else {
    const concentrated =
      a.buys >= SIGNAL.minBuysForPressure && a.uniqueBuyers <= SIGNAL.breadthConcentratedMax;
    const status: SignalStatus = concentrated
      ? "NEGATIVE"
      : a.uniqueBuyers >= SIGNAL.breadthPositive
        ? "POSITIVE"
        : "NEUTRAL";
    push({
      key: "buyerBreadth",
      label: "Buyer breadth",
      status,
      detail: concentrated
        ? `${a.buys} buys from only ${a.uniqueBuyers} wallet(s)`
        : `${a.uniqueBuyers} unique buyer(s)`,
    });
  }

  // 3. Trade velocity: every successful curve transaction in the window (full signature list, not the sample).
  if (!a)
    push({
      key: "tradeVelocity",
      label: "Trade velocity",
      status: "UNVERIFIED",
      detail: noActivity,
    });
  else {
    const perMin = a.txCount / (a.windowSec / 60);
    const status: SignalStatus =
      perMin >= SIGNAL.velocityPositivePerMin
        ? "POSITIVE"
        : perMin < SIGNAL.velocityDeadPerMin
          ? "NEGATIVE"
          : "NEUTRAL";
    push({
      key: "tradeVelocity",
      label: "Trade velocity",
      status,
      detail: `${r1(perMin)} transactions/min over ${a.windowSec / 60} min`,
    });
  }

  // 4. Curve speed: how fast the bonding curve is filling since launch.
  const ageMin =
    i.launchedAtSec !== null && i.nowSec > i.launchedAtSec
      ? (i.nowSec - i.launchedAtSec) / 60
      : null;
  if (i.bondingCurvePct === null || ageMin === null)
    push({
      key: "curveSpeed",
      label: "Curve speed",
      status: "UNVERIFIED",
      detail:
        i.bondingCurvePct === null ? "Bonding-curve progress unavailable" : "Launch time unknown",
    });
  else {
    const speed = i.bondingCurvePct / Math.max(ageMin, 1);
    const status: SignalStatus =
      speed >= SIGNAL.curveSpeedPositivePctPerMin
        ? "POSITIVE"
        : speed < SIGNAL.curveSpeedSlowPctPerMin
          ? "NEGATIVE"
          : "NEUTRAL";
    push({
      key: "curveSpeed",
      label: "Curve speed",
      status,
      detail: `${r1(i.bondingCurvePct)}% filled in ${r1(ageMin)} min (${r1(speed)}%/min)`,
    });
  }

  // 5. Freshness: is trading still happening right now?
  if (!a)
    push({
      key: "freshness",
      label: "Momentum freshness",
      status: "UNVERIFIED",
      detail: noActivity,
    });
  else if (a.lastTradeAt === null)
    push({
      key: "freshness",
      label: "Momentum freshness",
      status: a.txCount === 0 ? "NEGATIVE" : "UNVERIFIED",
      detail: a.txCount === 0 ? "No trades in the window" : "No trade parsed from the sample",
    });
  else {
    const ago = i.nowSec - a.lastTradeAt;
    const status: SignalStatus =
      ago <= SIGNAL.freshSec ? "POSITIVE" : ago > SIGNAL.staleSec ? "NEGATIVE" : "NEUTRAL";
    push({
      key: "freshness",
      label: "Momentum freshness",
      status,
      detail: `Last trade ${Math.max(0, Math.round(ago))}s ago`,
    });
  }

  // 6. Organic launch: no snipers, no bundle, no single early buyer grabbing a big share.
  const f = i.forensics;
  if (!f || f.status === "UNVERIFIED")
    push({
      key: "organicLaunch",
      label: "Organic launch",
      status: "UNVERIFIED",
      detail: "Wallet forensics unavailable",
    });
  else {
    const top = f.earlyBuyers
      .filter((b) => b.wallet !== f.creator.wallet)
      .reduce((m, b) => Math.max(m, b.pct), 0);
    const bundled = f.bundle.status === "SUPPORTED";
    if (f.snipers.length || bundled || f.suspected.length)
      push({
        key: "organicLaunch",
        label: "Organic launch",
        status: "NEGATIVE",
        detail: [
          f.snipers.length ? `${f.snipers.length} sniper(s)` : "",
          bundled ? "bundle supported" : "",
          f.suspected.length ? `${f.suspected.length} suspected link(s)` : "",
        ]
          .filter(Boolean)
          .join(", "),
      });
    else if (f.status !== "COMPLETE")
      push({
        key: "organicLaunch",
        label: "Organic launch",
        status: "UNVERIFIED",
        detail: "Wallet forensics partial",
      });
    else if (top <= SIGNAL.organicTopBuyerMaxPct)
      push({
        key: "organicLaunch",
        label: "Organic launch",
        status: "POSITIVE",
        detail: `No snipers or bundles; largest early buyer ${r1(top)}%`,
      });
    else
      push({
        key: "organicLaunch",
        label: "Organic launch",
        status: "NEUTRAL",
        detail: `Largest early buyer took ${r1(top)}%`,
      });
  }

  const count = (s: SignalStatus) => signals.filter((x) => x.status === s).length;
  const positives = count("POSITIVE");
  const negatives = count("NEGATIVE");
  const unverified = count("UNVERIFIED");
  const summary: EarlySignalsReport["summary"] =
    unverified >= 3
      ? "INSUFFICIENT_DATA"
      : positives >= 3 && negatives === 0 && unverified <= 1
        ? "EARLY_STRENGTH"
        : negatives > positives
          ? "WEAK"
          : "MIXED";
  return { signals, positives, negatives, unverified, summary };
}

const ICON: Record<SignalStatus, string> = {
  POSITIVE: "🟢",
  NEUTRAL: "⚪",
  NEGATIVE: "🔴",
  UNVERIFIED: "⚠️",
};
const SUMMARY: Record<EarlySignalsReport["summary"], string> = {
  EARLY_STRENGTH: "early strength",
  MIXED: "mixed",
  WEAK: "weak",
  INSUFFICIENT_DATA: "⚠️ insufficient data",
};

/** Telegram lines; caller escapes nothing further (details contain no user-supplied text). */
export function formatSignalsSection(r: EarlySignalsReport | undefined): string[] {
  if (!r) return [];
  return [
    `📈 <b>Early signals:</b> ${SUMMARY[r.summary]} (${r.positives}🟢 ${r.negatives}🔴 ${r.unverified}⚠️)`,
    ...r.signals.map(
      (s) => `${ICON[s.status]} ${s.label}: ${s.detail}${s.sampled ? " (sampled)" : ""}`,
    ),
  ];
}
