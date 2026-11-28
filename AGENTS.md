<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Security verdicts are PASS/FAIL/UNVERIFIED; failed blockchain lookups must yield UNVERIFIED, never assumed defaults (prevents false safety claims).
- Wallet forensics (creator, early buyers, funding, snipers, bundles) run under a fixed per-token RPC call budget with a signature-keyed tx cache; keep analysis pure in forensics.ts and fetching in forensics.server.ts (testable, respects provider limits).
- Every RPC attempt is counted in rpcUsage and saved per scan in scan_runs; the per-run coin cap lives in scanner_state so it can be changed from the dashboard without a deploy.
- Predictions are frozen at detection (predictions table, DB trigger blocks UPDATE); outcomes live only in prediction_observations, collected under the scan lock/budget using batched curve prices with indexed backup and explicit timing/provenance. Why: no look-ahead bias, original calls stay auditable, all Helius attempts counted.
- Scanner tables are server-only (no anon/authenticated access); the dashboard reads them via server functions. Free market APIs go through http.ts (pacing, bounded jittered retries, 60s host cooldown, 30s cache).
- Discovery: GeckoTerminal first; Helius launch-account fallback (discovery.ts pure, discovery.server.ts fetch) only when GeckoTerminal's first page fails, capped by scanner_state per-scan limit; processed signatures stored in helius_launches. A shared per-scan Helius budget guard in rpc() (rpcBudget = monthly budget minus this month's counted calls) blocks every Helius call once spent; discovery and coin count leave a per-coin reserve for safety/wallet checks; blocked checks surface as UNVERIFIED. Why: free first, budget never silently exceeded.
- Dashboard and all scanner server functions require sign-in plus admin role (requireAdmin in src/lib/admin-middleware.ts); public signup is disabled; the cron endpoint stays on LOVABLE_CRON_SECRET. Why: private tool, server-side enforcement.
- Live market fetching stays in market.server.ts, decoding/readiness in onchain.ts, and delivery eligibility in approval.ts; store sourced marketData with every result and preserve retryable discoveries as unanalyzed rows. Why: missing indexed data must not erase coins or manufacture verified prices, hour totals or approvals.
- RPC checks and attempt increments have no await between them; reserve worst-case activity/holder/forensics retries before optional discovery. Why: parallel callers must not reuse the same remaining credit.
- Early-detection signals live in signals.ts (pure): buy pressure, buyer breadth, trade velocity, curve speed, freshness, organic launch, built only from already-fetched activity/curve/forensics data (no extra RPC). Missing data is UNVERIFIED, never positive; sample-derived signals are marked sampled. They inform the AI and the alert but do not change the score directly. Why: no extra Helius spend and no unverified momentum claims.
- Profit report: profit.ts (pure) simulates a fixed-stake trade per frozen prediction from recorded checkpoint prices only, with Pump.fun fee per side, network fee and constant-product curve impact (virtual SOL = recorded real curve SOL + 30, scaling with sqrt(price)); getProfitReport is admin-only and read-only. Missing exit prices are counted (with a worst-case total), never filled in. Why: profitability claims must come from recorded data with realistic costs.
- Market Analyst (analyzeMarket in rules.ts) reads only the 5-minute activity window from marketData (on-chain first, indexed aggregate as labelled backup); no hour totals. No activity → rating Unverified; without unique-wallet data the rating cannot be High. Why: curve coins have no hour data, and the old hour rules flagged every one as dead.
- Candidate order: freshnessPriority (optimizer.ts) checks coins showing signs of life (recent trades or a curve that has started filling) first, youngest first. Discovery keeps launch times (GeckoTerminal pool_created_at, Helius launch blockTime) and fills marketData.launchedAt only when no other source gave one. Why: limited per-scan checks go to coins with the most upside time left, and curve speed needs a launch time.
