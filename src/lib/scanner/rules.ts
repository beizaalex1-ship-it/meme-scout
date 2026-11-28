// Deterministic agent logic (no AI). Shared by the scanner and tests.
import type { ForensicsReport } from "./forensics";

export const ALERT_MIN_SCORE = 70; // Telegram is approved-only: strong-opportunity benchmark
export const MAX_LAUNCH_AGE_MIN = 10;
export const INSIDER_RED_FLAG_PCT = 30;

export type CoinHunterReport = {
  name: string | null;
  symbol: string | null;
  mint: string;
  mintTimestamp: string | null;
  creatorWallet: string | null;
  missing: string[];
};

/** 5-minute market evidence: on-chain curve activity first, indexed aggregate as labelled backup. */
export type MarketInput = {
  dexId: string;
  marketCapUsd: number | null;
  bondingCurvePct: number | null;
  activity: {
    windowSec: number;
    txCount: number;
    failedTxCount: number | null;
    sampleComplete: boolean;
    buys: number;
    sells: number;
    uniqueBuyers: number | null;
    buySol: number | null;
    sellSol: number | null;
    source?: string;
  } | null;
};

export type MarketReport = {
  rating: "Low" | "Medium" | "High" | "Unverified";
  marketCapUsd: number | null;
  bondingCurvePct: number | null;
  graduated: boolean;
  windowMin: number | null;
  txns: number | null;
  buys: number | null;
  sells: number | null;
  uniqueBuyers: number | null;
  buySol: number | null;
  sellSol: number | null;
  /** SOL in ÷ SOL out when known, otherwise buy count ÷ sell count */
  buySellRatio: number | null;
  ratioBasis: "SOL" | "trade count" | null;
  /** buys/sells/unique wallets/SOL come from a partial sample of the window's trades */
  sampled: boolean;
  source: string | null;
  flags: string[];
};

export const MARKET = {
  deadTxns: 5,
  minBuysForPattern: 5,
  concentratedBuyersMax: 2,
  largeTradeSol: 5,
  largeTradeMaxTxns: 20,
  balancedMinTxns: 100,
  sellPressureRatio: 1.5,
  failedRatio: 0.5,
  highTxns: 50,
  highUniqueBuyers: 15,
  highBuyRatio: 1.3,
  mediumTxns: 15,
  mediumUniqueBuyers: 5,
} as const;

export function isGraduatedDex(dexId: string) {
  return dexId !== "pumpfun";
}

/** Market Analyst on the 5-minute window. No activity means Unverified, never Low/High by default. */
export function analyzeMarket(m: MarketInput): MarketReport {
  const graduated = isGraduatedDex(m.dexId);
  const a = m.activity;
  const base = {
    marketCapUsd: m.marketCapUsd,
    bondingCurvePct: graduated ? 100 : m.bondingCurvePct,
    graduated,
  };
  if (!a) {
    return {
      ...base,
      rating: "Unverified",
      windowMin: null,
      txns: null,
      buys: null,
      sells: null,
      uniqueBuyers: null,
      buySol: null,
      sellSol: null,
      buySellRatio: null,
      ratioBasis: null,
      sampled: false,
      source: null,
      flags: ["Trade activity unavailable: market momentum UNVERIFIED"],
    };
  }
  const win = Math.round(a.windowSec / 60);
  const flags: string[] = [];
  const solKnown = a.buySol !== null && a.sellSol !== null;
  const ratio = solKnown
    ? a.sellSol! > 0
      ? a.buySol! / a.sellSol!
      : a.buySol! > 0
        ? a.buySol!
        : null
    : a.sells > 0
      ? a.buys / a.sells
      : a.buys > 0
        ? a.buys
        : null;
  const parsed = a.buys + a.sells;

  if (a.txCount < MARKET.deadTxns)
    flags.push(`Dead launch: only ${a.txCount} trade(s) in ${win} min`);
  if (
    a.uniqueBuyers !== null &&
    a.buys >= MARKET.minBuysForPattern &&
    a.uniqueBuyers <= MARKET.concentratedBuyersMax
  )
    flags.push(`Possible wash trading: ${a.buys} buys from only ${a.uniqueBuyers} wallet(s)`);
  if (
    solKnown &&
    parsed > 0 &&
    (a.buySol! + a.sellSol!) / parsed > MARKET.largeTradeSol &&
    a.txCount < MARKET.largeTradeMaxTxns
  )
    flags.push("Possible wash trading: few, very large trades");
  if (ratio !== null && ratio > 0.95 && ratio < 1.05 && a.txCount > MARKET.balancedMinTxns)
    flags.push("Possible wash trading: buys and sells almost perfectly balanced");
  if (
    ratio !== null &&
    ratio > 0 &&
    1 / ratio >= MARKET.sellPressureRatio &&
    parsed >= MARKET.minBuysForPattern
  )
    flags.push(
      `Sell pressure: ${solKnown ? "SOL out" : "sells"} ${(1 / ratio).toFixed(1)}× ${solKnown ? "SOL in" : "buys"}`,
    );
  if (
    a.failedTxCount !== null &&
    a.failedTxCount / Math.max(1, a.txCount + a.failedTxCount) > MARKET.failedRatio
  )
    flags.push(
      `Heavy failed-transaction rate: ${a.failedTxCount} of ${a.txCount + a.failedTxCount} (bot congestion)`,
    );
  if (!a.sampleComplete) flags.push(`Trade details from a partial sample of the ${win}-min window`);

  let rating: MarketReport["rating"] = "Low";
  const suspicious = flags.some(
    (f) => f.startsWith("Dead") || f.startsWith("Possible wash") || f.startsWith("Sell pressure"),
  );
  if (!suspicious) {
    const ub = a.uniqueBuyers ?? 0;
    if (
      a.txCount >= MARKET.highTxns &&
      ub >= MARKET.highUniqueBuyers &&
      (ratio ?? 0) >= MARKET.highBuyRatio
    )
      rating = "High";
    else if (a.txCount >= MARKET.mediumTxns && ub >= MARKET.mediumUniqueBuyers) rating = "Medium";
  }
  // Without unique-wallet data (indexed backup) High cannot be verified.
  if (rating === "High" && a.uniqueBuyers === null) rating = "Medium";

  return {
    ...base,
    rating,
    windowMin: win,
    txns: a.txCount,
    buys: a.buys,
    sells: a.sells,
    uniqueBuyers: a.uniqueBuyers,
    buySol: a.buySol,
    sellSol: a.sellSol,
    buySellRatio: ratio === null ? null : Math.round(ratio * 100) / 100,
    ratioBasis: ratio === null ? null : solKnown ? "SOL" : "trade count",
    sampled: !a.sampleComplete,
    source: a.source ?? null,
    flags,
  };
}

export type WalletReport = {
  top10Pct: number | null;
  risk: "Safe" | "Moderate" | "High Risk" | "Unverified";
  verified: boolean;
  excludedAccounts: number;
  /** share of supply held by excluded program-owned accounts (curve, vaults, pools) among the largest accounts */
  excludedPct?: number;
  /** largest counted holders and excluded program-owned accounts, for audit */
  topHolders?: { owner: string; pct: number }[];
  excludedHolders?: { owner: string; pct: number; reason: string }[];
  flags: string[];
  forensics?: ForensicsReport;
};

export type HolderAccount = { address: string; uiAmount: number; owner: string | null };

/**
 * Program-owned account seen holding ~45-50% of supply across many unrelated Pump.fun launches
 * (observed 2026-11-28). It matches Pump.fun's Mayhem Mode, where an AI trading agent receives an
 * extra half of the supply to trade. Coins it holds are filtered out before costly checks.
 */
export const MAYHEM_AGENT_OWNERS = ["BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s"];
/** Below this share the agent's position is treated as ordinary trading, not a Mayhem launch. */
export const MAYHEM_MIN_PCT = 10;

/** Share of supply held by the Mayhem agent, or null when it is not among the largest holders. */
export function mayhemShare(h: HolderBreakdown | null): number | null {
  const hit = h?.excludedHolders?.filter((x) => MAYHEM_AGENT_OWNERS.includes(x.owner)) ?? [];
  if (!hit.length) return null;
  const pct = Math.round(hit.reduce((t, x) => t + x.pct, 0) * 100) / 100;
  return pct >= MAYHEM_MIN_PCT ? pct : null;
}

export type HolderBreakdown = {
  pcts: number[];
  excluded: number;
  excludedPct?: number;
  topHolders?: { owner: string; pct: number }[];
  excludedHolders?: { owner: string; pct: number; reason: string }[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Percent of supply per holder, largest first. Excludes the pool / bonding-curve account
 * (matched by token-account address or owner), any extra owners given, and - when isProgramOwner
 * is supplied - every account whose owner is program-derived (no private key: curves, vaults, pools).
 * Returns null when supply is invalid or an account's owner could not be resolved
 * (an unresolved owner could be the pool, so the result would not be trustworthy).
 */
export function computeHolderPcts(
  accounts: HolderAccount[],
  supply: number,
  excludeOwners: string[],
  isProgramOwner?: (owner: string) => boolean,
): HolderBreakdown | null {
  if (!Number.isFinite(supply) || supply <= 0) return null;
  if (accounts.some((a) => a.owner === null)) return null;
  const ex = new Set(excludeOwners);
  const pct = (a: HolderAccount) => (a.uiAmount / supply) * 100;
  const reasonFor = (a: HolderAccount): string | null =>
    ex.has(a.owner as string) || ex.has(a.address)
      ? "pool / known program account"
      : isProgramOwner?.(a.owner as string)
        ? "program-owned (no private key)"
        : null;
  const kept: HolderAccount[] = [];
  const excludedHolders: { owner: string; pct: number; reason: string }[] = [];
  for (const a of accounts) {
    const reason = reasonFor(a);
    if (reason) excludedHolders.push({ owner: a.owner as string, pct: r2(pct(a)), reason });
    else kept.push(a);
  }
  const sorted = [...kept].sort((a, b) => b.uiAmount - a.uiAmount);
  return {
    pcts: sorted.map(pct),
    excluded: excludedHolders.length,
    excludedPct: r2(excludedHolders.reduce((t, h) => t + h.pct, 0)),
    topHolders: sorted.slice(0, 5).map((a) => ({ owner: a.owner as string, pct: r2(pct(a)) })),
    excludedHolders,
  };
}

/**
 * holders: percent of supply per holder, largest first, pool/bonding-curve excluded. null = lookup failed.
 * forensics: creator / early-buyer / funding analysis. Missing or incomplete forensics never yields "Safe".
 */
export function analyzeWallets(
  holders: HolderBreakdown | null,
  unavailableReason?: string,
  forensics?: ForensicsReport,
): WalletReport {
  const flags: string[] = [];
  let risk: WalletReport["risk"] = "Unverified";
  let top10: number | null = null;
  if (!holders) {
    flags.push(`Holder data unavailable${unavailableReason ? `: ${unavailableReason}` : ""}`);
  } else {
    const holderPcts = holders.pcts;
    top10 = Math.round(holderPcts.slice(0, 10).reduce((a, b) => a + b, 0) * 10) / 10;
    if (holderPcts[0] !== undefined && holderPcts[0] > 10)
      flags.push(`Single wallet holds ${holderPcts[0].toFixed(1)}% of supply`);
    risk = "Safe";
    if (top10 > INSIDER_RED_FLAG_PCT) {
      risk = "High Risk";
      flags.push(`RED FLAG: top 10 holders own ${top10}% (over ${INSIDER_RED_FLAG_PCT}%)`);
    } else if (top10 > 20 || (holderPcts[0] ?? 0) > 10) {
      risk = "Moderate";
    }
  }

  if (!forensics) {
    flags.push("Creator / sniper / bundle checks UNVERIFIED (not performed)");
    if (risk === "Safe") risk = "Unverified";
  } else {
    flags.push(...forensics.redFlags);
    flags.push(...forensics.suspected.map((s) => `SUSPECTED: ${s}`));
    if (forensics.snipers.length)
      flags.push(
        `Snipers: ${forensics.snipers.length} wallet(s) took ${forensics.snipers.reduce((a, s) => a + s.pct, 0).toFixed(1)}% right after launch`,
      );
    if (forensics.status !== "COMPLETE")
      flags.push(
        `Wallet forensics ${forensics.status === "UNVERIFIED" ? "UNVERIFIED" : "incomplete"}: ${forensics.limitations[0] ?? "data missing"}`,
      );
    if (forensics.redFlags.length) risk = "High Risk";
    else if (
      risk !== "High Risk" &&
      (forensics.suspected.length || forensics.snipers.length) &&
      risk !== "Unverified"
    )
      risk = "Moderate";
    if (risk === "Safe" && forensics.status !== "COMPLETE") risk = "Unverified";
  }
  return {
    top10Pct: top10,
    risk,
    verified: !!holders,
    excludedAccounts: holders?.excluded ?? 0,
    ...(holders?.excludedPct !== undefined ? { excludedPct: holders.excludedPct } : {}),
    ...(holders?.topHolders ? { topHolders: holders.topHolders } : {}),
    ...(holders?.excludedHolders ? { excludedHolders: holders.excludedHolders } : {}),
    flags,
    ...(forensics ? { forensics } : {}),
  };
}

export type SecurityInput = {
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: string[];
  transferFeeBps: number;
  dexId: string;
};

export type SecurityReport = {
  verdict: "PASS" | "FAIL" | "UNVERIFIED";
  /** null = not checked */
  mintAuthorityDisabled: boolean | null;
  freezeAuthorityDisabled: boolean | null;
  liquidity: string;
  flags: string[];
};

function liquidityNote(dexId: string) {
  return dexId === "pumpfun"
    ? "On Pump.fun bonding curve (liquidity held by the program; not independently verified)"
    : dexId === "pumpswap"
      ? "Graduated to PumpSwap (LP burn not independently verified)"
      : `Trading on ${dexId} (LP lock not verified)`;
}

/** s = null means the on-chain mint lookup failed; verdict is then UNVERIFIED, never PASS. */
export function analyzeSecurity(
  s: SecurityInput | null,
  dexId: string,
  failureReason?: string,
): SecurityReport {
  if (!s) {
    return {
      verdict: "UNVERIFIED",
      mintAuthorityDisabled: null,
      freezeAuthorityDisabled: null,
      liquidity: liquidityNote(dexId),
      flags: [`Security checks not completed: ${failureReason ?? "mint data unavailable"}`],
    };
  }
  const flags: string[] = [];
  if (s.mintAuthority) flags.push("Mint authority is still enabled (dev can print more tokens)");
  if (s.freezeAuthority)
    flags.push("Freeze authority is enabled (wallets can be frozen — honeypot risk)");
  if (s.transferFeeBps > 0)
    flags.push(`Hidden transfer tax of ${(s.transferFeeBps / 100).toFixed(2)}%`);
  if (s.extensions.includes("permanentDelegate"))
    flags.push("Permanent delegate can move anyone's tokens");
  if (s.extensions.includes("transferHook")) flags.push("Custom transfer hook can block sells");
  return {
    verdict: flags.length === 0 ? "PASS" : "FAIL",
    mintAuthorityDisabled: !s.mintAuthority,
    freezeAuthorityDisabled: !s.freezeAuthority,
    liquidity: liquidityNote(s.dexId),
    flags,
  };
}

/** Reject only on verified risk. Unverified tokens are still sent but never marked security-approved. */
export function shouldReject(security: SecurityReport, wallet: WalletReport) {
  return security.verdict === "FAIL" || wallet.risk === "High Risk";
}

export function isSecurityApproved(security: SecurityReport, wallet: WalletReport) {
  return security.verdict === "PASS" && wallet.verified;
}

export const UNVERIFIED_SECURITY_SCORE_CAP = 40;
export const UNVERIFIED_HOLDERS_SCORE_CAP = 60;
export const UNVERIFIED_FORENSICS_SCORE_CAP = 40;
export const PARTIAL_FORENSICS_SCORE_CAP = 60;
export const MODERATE_WALLET_SCORE_CAP = 75;

export type ScoreAdjustment = { rule: string; effect: string };

/**
 * Deterministic wallet-verification scoring applied on top of the AI Opportunity Score.
 * Missing evidence caps the score (never assumed safe); verified negative findings subtract points.
 * Every applied rule is listed so the dashboard can show why a score moved.
 */
export function scoreWithEvidence(score: number, security: SecurityReport, wallet: WalletReport) {
  const adjustments: ScoreAdjustment[] = [];
  let s = Number.isFinite(score) ? score : 1;
  const cap = (limit: number, rule: string) => {
    if (s > limit) {
      adjustments.push({ rule, effect: `capped at ${limit}` });
      s = limit;
    }
  };
  const minus = (pts: number, rule: string) => {
    if (pts > 0) {
      adjustments.push({ rule, effect: `-${pts}` });
      s -= pts;
    }
  };
  if (security.verdict !== "PASS")
    cap(UNVERIFIED_SECURITY_SCORE_CAP, `Security ${security.verdict}`);
  if (!wallet.verified) cap(UNVERIFIED_HOLDERS_SCORE_CAP, "Holder concentration unverified");
  const f = wallet.forensics;
  if (!f || f.status === "UNVERIFIED")
    cap(UNVERIFIED_FORENSICS_SCORE_CAP, "Wallet forensics UNVERIFIED");
  else if (f.status === "PARTIAL") cap(PARTIAL_FORENSICS_SCORE_CAP, "Wallet forensics partial");
  if (wallet.risk === "Moderate") cap(MODERATE_WALLET_SCORE_CAP, "Wallet risk Moderate");
  if (f) {
    minus(Math.min(15, f.snipers.length * 5), `${f.snipers.length} sniper wallet(s) at launch`);
    minus(Math.min(20, f.suspected.length * 10), `${f.suspected.length} suspected wallet link(s)`);
    if (f.creatorHistory.soldThisTokenInWindow === true)
      minus(10, "Creator has already sold this token");
  }
  return { score: Math.max(1, Math.round(s)), adjustments };
}

/** Missing evidence lowers confidence: cap the AI Opportunity Score. */
export function adjustScoreForEvidence(
  score: number,
  security: SecurityReport,
  wallet: WalletReport,
) {
  return scoreWithEvidence(score, security, wallet).score;
}

/** Safety is mandatory: anything short of a verified PASS skips AI research and is never sent. */
export function mandatorySafetyBlock(security: SecurityReport): string | null {
  return security.verdict === "PASS" ? null : `Mandatory safety check ${security.verdict}`;
}

export function shouldAlert(score: number) {
  return score >= ALERT_MIN_SCORE;
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
