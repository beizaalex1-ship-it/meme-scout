// Pure helpers for AI provider failures (testable without the SDK).

/**
 * true when the AI provider refused for account reasons that retrying will not fix:
 * bad/missing key (401/403), payment required (402), or an exhausted credit balance
 * (Anthropic answers 400 "Your credit balance is too low ..."). The scanner pauses on these
 * instead of spending blockchain credits on coins whose research cannot finish.
 */
export function isAiAccountError(status: number, body: string): boolean {
  if (status === 401 || status === 402 || status === 403) return true;
  return status === 400 && /credit balance is too low|purchase credits|billing/i.test(body);
}

export type RiskDecision = "PURSUE" | "WATCH" | "AVOID";

/** Highest score each Risk Manager decision allows, so the number never contradicts the decision. */
export const DECISION_SCORE_CAP: Record<RiskDecision, number> = { PURSUE: 100, WATCH: 69, AVOID: 39 };

/** Caps the AI score to the Risk Manager's own decision; returns the cap applied, if any. */
export function alignScoreWithDecision(score: number, decision: RiskDecision): { score: number; capped: number | null } {
  const cap = DECISION_SCORE_CAP[decision];
  return score > cap ? { score: cap, capped: cap } : { score, capped: null };
}
