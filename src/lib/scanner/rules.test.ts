import { describe, expect, it } from "vitest";
import {
  adjustScoreForEvidence,
  analyzeSecurity,
  analyzeWallets,
  computeHolderPcts,
  isSecurityApproved,
  mandatorySafetyBlock,
  scoreWithEvidence,
  shouldAlert,
  shouldReject,
} from "./rules";
import type { ForensicsReport } from "./forensics";
import { PUMP_LAUNCH_AUTHORITY } from "./discovery";
import { bondingCurveAddress, isProgramDerivedAddress } from "./onchain";

const fx = (o: Partial<ForensicsReport> = {}): ForensicsReport => ({
  status: "COMPLETE",
  creator: { wallet: "C", status: "VERIFIED", source: "test", evidence: "test" },
  creatorHistory: { status: "VERIFIED", priorLaunchesSeen: 0, txsChecked: 50, soldThisTokenInWindow: false, note: "" },
  creatorBuyPct: 1,
  earlyBuyers: [],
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

const base = { mintAuthority: null, freezeAuthority: null, extensions: [], transferFeeBps: 0, dexId: "pumpswap" };
const h = (pcts: number[]) => ({ pcts, excluded: 0 });

describe("scanner rules", () => {
  it("alerts only at the strong-opportunity benchmark (70+)", () => {
    expect(shouldAlert(1)).toBe(false);
    expect(shouldAlert(69)).toBe(false);
    expect(shouldAlert(70)).toBe(true);
  });

  it("flags top 10 holders over 30% as High Risk", () => {
    expect(analyzeWallets(h([10, 8, 5, 3, 2, 1, 1, 0.5, 0.3, 0.2])).risk).toBe("High Risk");
    expect(analyzeWallets(h([5, 4, 3, 3, 3, 3, 3, 2, 2, 2])).risk).not.toBe("High Risk");
  });

  it("treats missing holder data as Unverified, not Safe", () => {
    const w = analyzeWallets(null, "HTTP 403");
    expect(w.risk).toBe("Unverified");
    expect(w.verified).toBe(false);
    expect(w.top10Pct).toBeNull();
  });

  it("excludes the bonding curve / pool account from holder concentration", () => {
    const res = computeHolderPcts(
      [
        { address: "curveAta", uiAmount: 800_000_000, owner: "CURVE" },
        { address: "a", uiAmount: 50_000_000, owner: "w1" },
        { address: "b", uiAmount: 20_000_000, owner: "w2" },
      ],
      1_000_000_000,
      ["CURVE"],
    );
    expect(res).toMatchObject({ pcts: [5, 2], excluded: 1, excludedPct: 80 });
  });

  it("excludes program-owned accounts (curves, vaults) but still counts real wallets", () => {
    const mint = "Bi3APC9T3u3oGEUTxABXGM4tbUoAqXEkyQCtPCtjpump";
    const vault = bondingCurveAddress(mint); // a program-derived address: no private key
    const wallet = mint; // Pump.fun mints are fresh key pairs, so the address is on the curve like a wallet
    // Pump.fun's launch authority signs from inside the program: it is a program address, not a wallet.
    expect(isProgramDerivedAddress(PUMP_LAUNCH_AUTHORITY)).toBe(true);
    expect(isProgramDerivedAddress(vault)).toBe(true);
    expect(isProgramDerivedAddress(wallet)).toBe(false);
    expect(isProgramDerivedAddress("not-base58!")).toBe(false);
    const res = computeHolderPcts(
      [
        { address: "vaultAta", uiAmount: 500_000_000, owner: vault },
        { address: "w", uiAmount: 30_000_000, owner: wallet },
      ],
      1_000_000_000,
      [],
      isProgramDerivedAddress,
    );
    expect(res).toMatchObject({ pcts: [3], excluded: 1, excludedPct: 50, topHolders: [{ owner: wallet, pct: 3 }] });
    expect(res?.excludedHolders?.[0]).toMatchObject({ owner: vault, reason: "program-owned (no private key)" });
    // A real wallet holding half the supply is still a red flag.
    const whale = computeHolderPcts([{ address: "w", uiAmount: 500_000_000, owner: wallet }], 1_000_000_000, [], isProgramDerivedAddress);
    expect(analyzeWallets(whale).risk).toBe("High Risk");
  });

  it("refuses holder results when an owner can't be resolved", () => {
    expect(computeHolderPcts([{ address: "a", uiAmount: 1, owner: null }], 100, [])).toBeNull();
    expect(computeHolderPcts([{ address: "a", uiAmount: 1, owner: "x" }], 0, [])).toBeNull();
  });

  it("fails security on a verified critical issue", () => {
    expect(analyzeSecurity({ ...base, mintAuthority: "X" }, "pumpswap").verdict).toBe("FAIL");
    expect(analyzeSecurity({ ...base, freezeAuthority: "X" }, "pumpswap").verdict).toBe("FAIL");
    expect(analyzeSecurity({ ...base, transferFeeBps: 500 }, "pumpswap").verdict).toBe("FAIL");
    expect(analyzeSecurity(base, "pumpswap").verdict).toBe("PASS");
  });

  it("never passes security when the mint lookup failed", () => {
    const s = analyzeSecurity(null, "pumpfun", "HTTP 403");
    expect(s.verdict).toBe("UNVERIFIED");
    expect(s.mintAuthorityDisabled).toBeNull();
  });

  it("rejects on security FAIL or High Risk holders", () => {
    const fail = analyzeSecurity({ ...base, mintAuthority: "X" }, "pumpswap");
    const pass = analyzeSecurity(base, "pumpswap");
    expect(shouldReject(fail, analyzeWallets(h([1])))).toBe(true);
    expect(shouldReject(pass, analyzeWallets(h([20, 15])))).toBe(true);
    expect(shouldReject(pass, analyzeWallets(h([2, 2])))).toBe(false);
  });

  it("never marks unverified tokens as security-approved", () => {
    const unv = analyzeSecurity(null, "pumpfun");
    const pass = analyzeSecurity(base, "pumpswap");
    expect(isSecurityApproved(unv, analyzeWallets(h([2])))).toBe(false);
    expect(isSecurityApproved(pass, analyzeWallets(null))).toBe(false);
    expect(isSecurityApproved(pass, analyzeWallets(h([2])))).toBe(true);
  });

  it("caps the Opportunity Score when evidence is missing", () => {
    const pass = analyzeSecurity(base, "pumpswap");
    const unv = analyzeSecurity(null, "pumpfun");
    expect(adjustScoreForEvidence(90, unv, analyzeWallets(h([2])))).toBe(40);
    expect(adjustScoreForEvidence(90, pass, analyzeWallets(null, undefined, fx()))).toBe(60);
    expect(adjustScoreForEvidence(90, pass, analyzeWallets(h([2]), undefined, fx()))).toBe(90);
  });

  it("caps the score when wallet forensics are missing or incomplete", () => {
    const pass = analyzeSecurity(base, "pumpswap");
    expect(adjustScoreForEvidence(90, pass, analyzeWallets(h([2])))).toBe(40);
    expect(adjustScoreForEvidence(90, pass, analyzeWallets(h([2]), undefined, fx({ status: "UNVERIFIED" })))).toBe(40);
    expect(adjustScoreForEvidence(90, pass, analyzeWallets(h([2]), undefined, fx({ status: "PARTIAL" })))).toBe(60);
  });

  it("subtracts points for verified wallet warning signs and explains each one", () => {
    const pass = analyzeSecurity(base, "pumpswap");
    const f = fx({
      snipers: [{ wallet: "s1", pct: 3, slotOffset: 1 }, { wallet: "s2", pct: 2, slotOffset: 2 }],
      suspected: ["Two early buyers share a funder"],
      creatorHistory: { status: "VERIFIED", priorLaunchesSeen: 0, txsChecked: 50, soldThisTokenInWindow: true, note: "" },
    });
    const w = analyzeWallets(h([2]), undefined, f);
    expect(w.risk).toBe("Moderate");
    const r = scoreWithEvidence(95, pass, w);
    // capped at 75 for Moderate, then -10 snipers, -10 suspected, -10 creator sold
    expect(r.score).toBe(45);
    expect(r.adjustments.map((a) => a.effect)).toEqual(["capped at 75", "-10", "-10", "-10"]);
    expect(scoreWithEvidence(95, pass, analyzeWallets(h([2]), undefined, fx())).adjustments).toEqual([]);
  });

  it("makes a verified safety PASS mandatory", () => {
    expect(mandatorySafetyBlock(analyzeSecurity(base, "pumpswap"))).toBeNull();
    expect(mandatorySafetyBlock(analyzeSecurity(null, "pumpfun"))).toBe("Mandatory safety check UNVERIFIED");
    expect(mandatorySafetyBlock(analyzeSecurity({ ...base, mintAuthority: "X" }, "pumpswap"))).toBe("Mandatory safety check FAIL");
  });
});

import { summarizeCredits } from "./scanner.functions";
describe("Helius credit summary", () => {
  it("averages per scan and per coin and projects 8,640 scans a month", () => {
    const c = summarizeCredits([
      { run_at: "a", coins_checked: 3, rpc_calls: 90 },
      { run_at: "b", coins_checked: 1, rpc_calls: 30 },
    ]);
    expect(c).toMatchObject({ calls24h: 120, avgPerRun: 60, avgPerCoin: 30, projected30d: 518_400 });
  });
  it("shows no projection without data", () => {
    expect(summarizeCredits([]).projected30d).toBeNull();
  });
});

import { MAYHEM_AGENT_OWNERS, mayhemShare } from "./rules";
describe("Mayhem Mode filter", () => {
  const agent = MAYHEM_AGENT_OWNERS[0]!;
  const curve = bondingCurveAddress("Bi3APC9T3u3oGEUTxABXGM4tbUoAqXEkyQCtPCtjpump");
  const wallet = "Bi3APC9T3u3oGEUTxABXGM4tbUoAqXEkyQCtPCtjpump";
  const breakdown = (agentAmount: number) =>
    computeHolderPcts(
      [
        { address: "curveAta", uiAmount: 1_000_000_000, owner: curve },
        { address: "agentAta", uiAmount: agentAmount, owner: agent },
        { address: "w", uiAmount: 5_000_000, owner: wallet },
      ],
      2_000_000_000,
      [curve],
      isProgramDerivedAddress,
    );
  it("detects the Mayhem agent holding about half the supply", () => {
    expect(mayhemShare(breakdown(990_000_000))).toBe(49.5);
  });
  it("ignores coins without the agent, or where it holds only a small trading position", () => {
    expect(mayhemShare(breakdown(0))).toBeNull();
    expect(mayhemShare(breakdown(20_000_000))).toBeNull();
    expect(mayhemShare(null)).toBeNull();
  });
});
