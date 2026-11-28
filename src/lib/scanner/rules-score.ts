// Rules-only research (pure, testable): used when AI research is unavailable or switched off.
// Produces the same report shape as the AI agents from checks the scanner already ran in code,
// so scoring caps, approval and alerts work unchanged. No AI call, no extra RPC.
import type { DexPaid } from "./data.server";
import type { RiskDecision } from "./ai-errors";
import type { MarketReport, SecurityReport, WalletReport } from "./rules";
import type { EarlySignalsReport } from "./signals";

export type RulesInput = {
  market: MarketReport;
  earlySignals: EarlySignalsReport;
  wallet: WalletReport;
  security: SecurityReport;
  socials: { dexPaid: DexPaid; websites: string[]; socials: string[] };
};

/** Points per evidence item. Base 40; every item and its effect is listed in the report. */
export const RULES_POINTS = {
  base: 40,
  signalPositive: 8,
  signalNegative: -10,
  signalUnverified: -3,
  market: { High: 12, Medium: 5, Low: -10, Unverified: -10 } as Record<MarketReport["rating"], number>,
  wallet: { Safe: 8, Moderate: -5, "High Risk": -40, Unverified: -10 } as Record<WalletReport["risk"], number>,
  perSocialLink: 2,
  maxSocial: 6,
  dexPaid: 3,
} as const;

export type RulesReport = {
  mode: "rules";
  social: { score: number; hype: "unclear"; summary: string };
  opportunity: {
    bull: { points: string[]; strongest: string };
    bear: { points: string[]; strongest: string };
    riskManager: { decision: RiskDecision; reasoning: string };
    score: number;
    breakdown: { item: string; points: number }[];
  };
  chief: { bullets: string[]; takeaway: string };
};

export function rulesOnlyReport(i: RulesInput): RulesReport {
  const breakdown: { item: string; points: number }[] = [{ item: "Base", points: RULES_POINTS.base }];
  const bull: string[] = [];
  const bear: string[] = [];

  for (const s of i.earlySignals.signals) {
    const text = `${s.label}: ${s.detail}${s.sampled ? " (sampled)" : ""}`;
    if (s.status === "POSITIVE") {
      breakdown.push({ item: s.label, points: RULES_POINTS.signalPositive });
      bull.push(text);
    } else if (s.status === "NEGATIVE") {
      breakdown.push({ item: s.label, points: RULES_POINTS.signalNegative });
      bear.push(text);
    } else if (s.status === "UNVERIFIED") {
      breakdown.push({ item: `${s.label} unverified`, points: RULES_POINTS.signalUnverified });
      bear.push(`${s.label} UNVERIFIED: ${s.detail}`);
    }
  }

  breakdown.push({ item: `Market rating ${i.market.rating}`, points: RULES_POINTS.market[i.market.rating] });
  if (i.market.rating === "High" || i.market.rating === "Medium") bull.push(`Market rating ${i.market.rating} over ${i.market.windowMin ?? 5} min`);
  bear.push(...i.market.flags.filter((f) => !f.startsWith("Trade details from a partial sample")));

  breakdown.push({ item: `Wallet risk ${i.wallet.risk}`, points: RULES_POINTS.wallet[i.wallet.risk] });
  if (i.wallet.risk === "Safe") bull.push(`Wallets Safe${i.wallet.top10Pct !== null ? `: top 10 hold ${i.wallet.top10Pct}%` : ""}`);
  else bear.push(`Wallet risk ${i.wallet.risk}${i.wallet.top10Pct !== null ? `: top 10 hold ${i.wallet.top10Pct}%` : ""}`);

  const links = i.socials.websites.length + i.socials.socials.length;
  const socialPts = Math.min(RULES_POINTS.maxSocial, links * RULES_POINTS.perSocialLink);
  if (socialPts) breakdown.push({ item: `${links} website/social link(s)`, points: socialPts });
  else bear.push("No website or social links listed");
  if (i.socials.dexPaid.status === "PAID") {
    breakdown.push({ item: "DexScreener profile paid", points: RULES_POINTS.dexPaid });
    bull.push("DexScreener profile paid");
  }

  const raw = breakdown.reduce((t, b) => t + b.points, 0);
  const score = Math.max(1, Math.min(100, Math.round(raw)));
  const strongMarket = i.market.rating === "High" || i.market.rating === "Medium";
  const decision: RiskDecision =
    score >= 70 && i.earlySignals.summary === "EARLY_STRENGTH" && strongMarket && i.security.verdict === "PASS" ? "PURSUE" : score >= 40 ? "WATCH" : "AVOID";
  const reasoning =
    decision === "PURSUE"
      ? `Rules: ${i.earlySignals.positives} positive early signals, no negatives, market ${i.market.rating}, safety PASS.`
      : decision === "WATCH"
        ? `Rules: mixed evidence (${i.earlySignals.positives} positive, ${i.earlySignals.negatives} negative, ${i.earlySignals.unverified} unverified signals; market ${i.market.rating}).`
        : `Rules: the case against wins (${i.earlySignals.negatives} negative, ${i.earlySignals.unverified} unverified signals; market ${i.market.rating}).`;

  const socialScore = Math.max(1, Math.min(10, 2 + links * 2 + (i.socials.dexPaid.status === "PAID" ? 2 : 0)));
  const m = i.market;
  const momentum =
    m.txns === null
      ? "Market: trade activity unavailable"
      : `Market: ${m.txns} trades in ${m.windowMin} min, ${m.uniqueBuyers ?? "?"} unique buyers, rating ${m.rating}`;
  const walletLine = `Wallets: ${i.wallet.risk}${i.wallet.top10Pct !== null ? `, top 10 hold ${i.wallet.top10Pct}%` : ""}; safety ${i.security.verdict}`;
  return {
    mode: "rules",
    social: {
      score: socialScore,
      hype: "unclear",
      summary: `Rules-only: ${links} website/social link(s) listed, DexScreener profile ${i.socials.dexPaid.status === "PAID" ? "paid" : "not paid or unknown"}. Narrative not assessed without AI.`,
    },
    opportunity: {
      bull: { points: bull, strongest: bull[0] ?? "No verified bull evidence" },
      bear: { points: bear, strongest: bear[0] ?? "No verified bear evidence" },
      riskManager: { decision, reasoning },
      score,
      breakdown,
    },
    chief: {
      bullets: [momentum, `Social: ${links} link(s); narrative not assessed (rules-only)`, walletLine],
      takeaway: `Rules-only ${decision}: score ${score}/100 from on-chain checks (no AI research).`,
    },
  };
}
