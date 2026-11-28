// Profit report (pure, testable): simulates a fixed-size trade on each frozen prediction using the
// recorded checkpoint prices, with Pump.fun fees, network fees and bonding-curve price impact.
// Simulated, not real fills: exits can only happen at recorded checkpoints, so intra-checkpoint
// spikes and crashes are invisible. Missing exits are counted, never filled in.
import { CHECKPOINTS, type CheckpointKey } from "./outcomes";

/** Pump.fun bonding curves start with 30 SOL of virtual reserves on top of the real SOL deposited. */
export const PUMP_VIRTUAL_SOL_OFFSET = 30;

export type ProfitSettings = {
  stakeSol: number;
  /** Pump.fun trading fee per side, percent */
  feePct: number;
  /** network + priority fee per transaction, SOL */
  networkFeeSol: number;
  /** used only when the curve's SOL reserves were not recorded */
  fallbackImpactPct: number;
  /** enter at the 5-minute price instead of the detection price (models a slow manual buy) */
  lateEntry: boolean;
  holdTo: CheckpointKey;
  takeProfitPct: number | null;
  stopLossPct: number | null;
};

export const DEFAULT_SETTINGS: ProfitSettings = {
  stakeSol: 0.5,
  feePct: 1,
  networkFeeSol: 0.001,
  fallbackImpactPct: 5,
  lateEntry: false,
  holdTo: "60m",
  takeProfitPct: null,
  stopLossPct: null,
};

export type ObservationRow = {
  checkpoint: string;
  status: string;
  price_usd: number | null;
  reason: string | null;
};

export type PredictionRow = {
  id: string;
  mint: string;
  symbol: string | null;
  detected_at: string;
  status: string;
  score: number | null;
  initial_price_usd: number | null;
  /** real SOL in the curve at detection (snapshot.reports.marketData.curveSol.value) */
  curve_sol: number | null;
  /** snapshot.reports.earlySignals.summary */
  early_signals: string | null;
  prediction_observations: ObservationRow[];
};

export type TradeResult =
  | {
      kind: "closed";
      pnlSol: number;
      pnlPct: number;
      exitAt: CheckpointKey;
      exitReason: "hold" | "takeProfit" | "stopLoss";
      impactEstimated: boolean;
    }
  | { kind: "open"; reason: string }
  | { kind: "noExit"; reason: string; delisted: boolean }
  | { kind: "noEntry"; reason: string };

const ORDER = CHECKPOINTS.map((c) => c.key);
const idx = (k: string) => ORDER.indexOf(k as CheckpointKey);

/** SOL received for a buy of `sol` into a constant-product curve with virtual SOL reserves V, valued at spot. */
const afterBuyImpact = (sol: number, V: number) => sol / (1 + sol / V);
/** SOL received for selling tokens worth `spotValue` at spot into a curve with virtual SOL reserves V. */
const afterSellImpact = (spotValue: number, V: number) => spotValue / (1 + spotValue / V);

export function simulateTrade(p: PredictionRow, s: ProfitSettings): TradeResult {
  const obs = new Map(p.prediction_observations.map((o) => [o.checkpoint, o]));
  const fee = s.feePct / 100;
  let entryPrice = p.initial_price_usd;
  let entryIdx = -1;
  if (s.lateEntry) {
    const o = obs.get("5m");
    if (!o || o.status === "pending")
      return { kind: "open", reason: "5-minute entry price not recorded yet" };
    if (o.status !== "recorded" || !(o.price_usd! > 0))
      return { kind: "noEntry", reason: `No 5-minute price: ${o.reason ?? o.status}` };
    entryPrice = o.price_usd;
    entryIdx = idx("5m");
  }
  if (!(entryPrice! > 0)) return { kind: "noEntry", reason: "No detection price" };
  const holdIdx = idx(s.holdTo);
  if (holdIdx <= entryIdx) return { kind: "noEntry", reason: "Hold time is not after entry" };

  // Virtual SOL reserves at entry; on a constant-product curve reserves scale with sqrt(price).
  const canScaleLate = !s.lateEntry || (p.initial_price_usd ?? 0) > 0;
  const impactEstimated = !(p.curve_sol !== null && p.curve_sol >= 0 && canScaleLate);
  let V0: number | null = impactEstimated ? null : p.curve_sol! + PUMP_VIRTUAL_SOL_OFFSET;
  if (V0 !== null && s.lateEntry) V0 *= Math.sqrt(entryPrice! / p.initial_price_usd!);

  const solIn = s.stakeSol * (1 - fee);
  const spotAtEntry =
    V0 === null ? solIn * (1 - s.fallbackImpactPct / 100) : afterBuyImpact(solIn, V0);
  const cost = s.stakeSol + s.networkFeeSol;

  const close = (
    ratio: number,
    at: CheckpointKey,
    exitReason: "hold" | "takeProfit" | "stopLoss",
  ): TradeResult => {
    const spotValue = spotAtEntry * Math.max(0, ratio);
    const gross =
      V0 === null
        ? spotValue * (1 - s.fallbackImpactPct / 100)
        : afterSellImpact(spotValue, V0 * Math.sqrt(Math.max(0, ratio)) || 1e-9);
    const proceeds = Math.max(0, gross * (1 - fee) - s.networkFeeSol);
    const pnlSol = proceeds - cost;
    return {
      kind: "closed",
      pnlSol: round(pnlSol, 6),
      pnlPct: round((pnlSol / cost) * 100, 2),
      exitAt: at,
      exitReason,
      impactEstimated,
    };
  };

  for (let i = entryIdx + 1; i <= holdIdx; i++) {
    const key = ORDER[i]!;
    const o = obs.get(key);
    const isHold = i === holdIdx;
    if (!o || o.status === "pending") {
      if (isHold) return { kind: "open", reason: `${key} price not recorded yet` };
      continue;
    }
    if (o.status !== "recorded" || !(o.price_usd! > 0)) {
      if (isHold) {
        const reason = o.reason ?? o.status;
        return { kind: "noExit", reason, delisted: /no longer listed/i.test(reason) };
      }
      continue;
    }
    const ratio = o.price_usd! / entryPrice!;
    const change = (ratio - 1) * 100;
    if (s.takeProfitPct !== null && change >= s.takeProfitPct)
      return close(ratio, key, "takeProfit");
    if (s.stopLossPct !== null && change <= -s.stopLossPct) return close(ratio, key, "stopLoss");
    if (isHold) return close(ratio, key, "hold");
  }
  return { kind: "noExit", reason: "No exit checkpoint", delisted: false };
}

export type GroupStats = {
  label: string;
  coins: number;
  closed: number;
  wins: number;
  winRatePct: number | null;
  totalPnlSol: number;
  avgPnlPct: number | null;
  medianPnlPct: number | null;
  bestPct: number | null;
  worstPct: number | null;
  open: number;
  noExit: number;
  delisted: number;
  noEntry: number;
  /** total if every coin without an exit price had gone to zero */
  worstCaseTotalSol: number;
  impactEstimated: number;
};

export function summarize(label: string, results: TradeResult[], s: ProfitSettings): GroupStats {
  const closed = results.filter(
    (r): r is Extract<TradeResult, { kind: "closed" }> => r.kind === "closed",
  );
  const pcts = closed.map((r) => r.pnlPct).sort((a, b) => a - b);
  const total = closed.reduce((a, r) => a + r.pnlSol, 0);
  const noExit = results.filter((r) => r.kind === "noExit");
  const mid = pcts.length
    ? pcts.length % 2
      ? pcts[(pcts.length - 1) / 2]!
      : (pcts[pcts.length / 2 - 1]! + pcts[pcts.length / 2]!) / 2
    : null;
  return {
    label,
    coins: results.length,
    closed: closed.length,
    wins: closed.filter((r) => r.pnlSol > 0).length,
    winRatePct: closed.length
      ? round((closed.filter((r) => r.pnlSol > 0).length / closed.length) * 100, 1)
      : null,
    totalPnlSol: round(total, 4),
    avgPnlPct: pcts.length ? round(pcts.reduce((a, b) => a + b, 0) / pcts.length, 2) : null,
    medianPnlPct: mid === null ? null : round(mid, 2),
    bestPct: pcts.length ? pcts[pcts.length - 1]! : null,
    worstPct: pcts.length ? pcts[0]! : null,
    open: results.filter((r) => r.kind === "open").length,
    noExit: noExit.length,
    delisted: noExit.filter((r) => r.kind === "noExit" && r.delisted).length,
    noEntry: results.filter((r) => r.kind === "noEntry").length,
    worstCaseTotalSol: round(total - noExit.length * (s.stakeSol + s.networkFeeSol), 4),
    impactEstimated: closed.filter((r) => r.impactEstimated).length,
  };
}

export function scoreBucket(score: number | null) {
  if (score === null) return "No score";
  if (score >= 70) return "70+";
  if (score >= 40) return "40–69";
  return "Under 40";
}

const SIGNAL_LABEL: Record<string, string> = {
  EARLY_STRENGTH: "Early strength",
  MIXED: "Mixed",
  WEAK: "Weak",
  INSUFFICIENT_DATA: "Insufficient data",
};

function grouped(
  rows: PredictionRow[],
  results: TradeResult[],
  keyOf: (r: PredictionRow) => string,
  order: string[],
  s: ProfitSettings,
) {
  const m = new Map<string, TradeResult[]>();
  rows.forEach((r, i) => {
    const k = keyOf(r);
    m.set(k, [...(m.get(k) ?? []), results[i]!]);
  });
  const keys = [
    ...order.filter((k) => m.has(k)),
    ...[...m.keys()].filter((k) => !order.includes(k)),
  ];
  return keys.map((k) => summarize(k, m.get(k)!, s));
}

export type StrategyRow = {
  label: string;
  settings: Pick<ProfitSettings, "holdTo" | "takeProfitPct" | "stopLossPct">;
  stats: GroupStats;
};

/** Exit rules compared on the same coins. */
export const STRATEGIES: StrategyRow["settings"][] = [
  ...ORDER.map((holdTo) => ({ holdTo, takeProfitPct: null, stopLossPct: null })),
  { holdTo: "60m", takeProfitPct: 30, stopLossPct: 15 },
  { holdTo: "60m", takeProfitPct: 50, stopLossPct: 25 },
  { holdTo: "60m", takeProfitPct: 100, stopLossPct: 30 },
  { holdTo: "24h", takeProfitPct: 100, stopLossPct: 50 },
];

export function strategyLabel(x: StrategyRow["settings"]) {
  const hold = `hold ${x.holdTo}`;
  return x.takeProfitPct === null && x.stopLossPct === null
    ? `Sell at ${x.holdTo}`
    : `TP +${x.takeProfitPct}% / SL −${x.stopLossPct}%, else ${hold}`;
}

export function buildProfitReport(rows: PredictionRow[], s: ProfitSettings) {
  const results = rows.map((r) => simulateTrade(r, s));
  const alerted = rows.map((r, i) => [r, i] as const).filter(([r]) => r.status === "alerted");
  // Strategies are compared on alerted coins; if none were alerted yet, on every coin that was not rejected.
  const strategyPool = alerted.length
    ? alerted.map(([r]) => r)
    : rows.filter((r) => r.status !== "rejected");
  return {
    settings: s,
    from: rows.length
      ? rows.reduce((m, r) => (r.detected_at < m ? r.detected_at : m), rows[0]!.detected_at)
      : null,
    to: rows.length
      ? rows.reduce((m, r) => (r.detected_at > m ? r.detected_at : m), rows[0]!.detected_at)
      : null,
    overall: summarize("All coins", results, s),
    byStatus: grouped(rows, results, (r) => r.status, ["alerted", "passed", "rejected"], s),
    byScore: grouped(
      rows,
      results,
      (r) => scoreBucket(r.score),
      ["70+", "40–69", "Under 40", "No score"],
      s,
    ),
    bySignals: grouped(
      rows,
      results,
      (r) => SIGNAL_LABEL[r.early_signals ?? ""] ?? "Not recorded",
      ["Early strength", "Mixed", "Weak", "Insufficient data", "Not recorded"],
      s,
    ),
    strategyPool: alerted.length ? "alerted" : "not rejected",
    strategies: STRATEGIES.map((x) => {
      const st = { ...s, ...x };
      return {
        label: strategyLabel(x),
        settings: x,
        stats: summarize(
          strategyLabel(x),
          strategyPool.map((r) => simulateTrade(r, st)),
          st,
        ),
      };
    }),
    trades: rows.slice(0, 50).map((r, i) => ({
      mint: r.mint,
      symbol: r.symbol,
      detected_at: r.detected_at,
      status: r.status,
      score: r.score,
      result: results[i]!,
    })),
  };
}

export type ProfitReport = ReturnType<typeof buildProfitReport>;

function round(n: number, d: number) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
