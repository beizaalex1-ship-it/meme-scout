import { describe, expect, it } from "vitest";
import { alignScoreWithDecision, isAiAccountError } from "./ai-errors";
import { aiSchema } from "./ai.server";
import { formatAlert } from "./alert";

describe("AI account errors pause the scanner", () => {
  it("pauses on a bad key, payment required or an exhausted credit balance", () => {
    expect(isAiAccountError(401, "invalid x-api-key")).toBe(true);
    expect(isAiAccountError(402, "")).toBe(true);
    const lowCredit =
      '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';
    expect(isAiAccountError(400, lowCredit)).toBe(true);
  });
  it("does not pause on ordinary request errors, rate limits or outages", () => {
    expect(isAiAccountError(400, '{"error":{"message":"max_tokens: must be positive"}}')).toBe(false);
    expect(isAiAccountError(429, "rate limited")).toBe(false);
    expect(isAiAccountError(529, "overloaded")).toBe(false);
  });
});

describe("bull/bear debate", () => {
  const report = {
    social: { score: 6, hype: "unclear", summary: "a. b." },
    opportunity: {
      bull: { points: ["40 unique buyers in 5 min (market.uniqueBuyers)"], strongest: "broad buying" },
      bear: { points: ["creator sold (wallet.forensics)"], strongest: "creator selling" },
      riskManager: { decision: "WATCH", reasoning: "Mixed: creator selling is unanswered." },
      score: 85,
    },
    chief: { bullets: ["x", "y", "z"], takeaway: "Watch only." },
  };
  it("accepts the debate shape", () => {
    expect(aiSchema.safeParse(report).success).toBe(true);
    expect(aiSchema.safeParse({ ...report, opportunity: { ...report.opportunity, riskManager: { decision: "MAYBE", reasoning: "" } } }).success).toBe(false);
  });
  it("keeps the score consistent with the Risk Manager's decision", () => {
    expect(alignScoreWithDecision(85, "WATCH")).toEqual({ score: 69, capped: 69 });
    expect(alignScoreWithDecision(50, "AVOID")).toEqual({ score: 39, capped: 39 });
    expect(alignScoreWithDecision(88, "PURSUE")).toEqual({ score: 88, capped: null });
    expect(alignScoreWithDecision(30, "WATCH")).toEqual({ score: 30, capped: null });
  });
  it("shows the decision in the Telegram alert, escaped", () => {
    const text = formatAlert({ name: "A", symbol: "A", mint: "M", score: 80, bullets: [], takeaway: "t", marketCapUsd: null, decision: { decision: "PURSUE", reasoning: "bull <wins>" } });
    expect(text).toContain("⚖️ <b>Risk manager:</b> PURSUE — bull &lt;wins&gt;");
  });
});
