import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { getProfitReport } from "@/lib/scanner/scanner.functions";
import { DEFAULT_SETTINGS, type GroupStats, type ProfitSettings } from "@/lib/scanner/profit";

const HOLDS = ["5m", "15m", "30m", "60m", "24h"] as const;
const sol = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(3)} SOL`;
const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`);
const tone = (n: number | null) =>
  n === null || n === 0 ? "" : n > 0 ? "text-primary" : "text-destructive";

type Form = {
  stakeSol: string;
  feePct: string;
  networkFeeSol: string;
  lateEntry: boolean;
  holdTo: ProfitSettings["holdTo"];
  takeProfitPct: string;
  stopLossPct: string;
};
const initial: Form = {
  stakeSol: "0.5",
  feePct: "1",
  networkFeeSol: "0.001",
  lateEntry: false,
  holdTo: "60m",
  takeProfitPct: "",
  stopLossPct: "",
};

function toSettings(f: Form): Partial<ProfitSettings> {
  return {
    stakeSol: Number(f.stakeSol),
    feePct: Number(f.feePct),
    networkFeeSol: Number(f.networkFeeSol),
    fallbackImpactPct: DEFAULT_SETTINGS.fallbackImpactPct,
    lateEntry: f.lateEntry,
    holdTo: f.holdTo,
    takeProfitPct: f.takeProfitPct === "" ? null : Number(f.takeProfitPct),
    stopLossPct: f.stopLossPct === "" ? null : Number(f.stopLossPct),
  };
}

export function ProfitReportPanel() {
  const [form, setForm] = useState<Form>(initial);
  const [applied, setApplied] = useState<Form>(initial);
  const q = useQuery({
    queryKey: ["profit-report", applied],
    queryFn: () => getProfitReport({ data: toSettings(applied) }),
    staleTime: 60_000,
  });
  const field = (k: keyof Form, label: string, hint?: string) => (
    <label className="flex flex-col gap-1">
      <span className="text-muted-foreground">{label}</span>
      <input
        className="w-24 rounded border border-border bg-background px-2 py-1"
        inputMode="decimal"
        placeholder={hint}
        value={form[k] as string}
        onChange={(e) => setForm({ ...form, [k]: e.target.value })}
      />
    </label>
  );

  const r = q.data?.report;
  return (
    <section className="mt-8 rounded-md border border-border bg-card p-4">
      <h2 className="font-mono text-xs uppercase tracking-widest text-primary">
        Profit report (simulated)
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        A pretend trade of a fixed size on every coin from the last {q.data?.days ?? 30} days, using
        the recorded 5m/15m/30m/60m/24h prices, Pump.fun fees, network fees and bonding-curve price
        impact. Not real fills: exits only happen at checkpoints, so spikes and crashes between them
        are invisible. Coins without an exit price are counted separately, never filled in.
      </p>

      <form
        className="mt-3 flex flex-wrap items-end gap-3 font-mono text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(form);
        }}
      >
        {field("stakeSol", "Stake (SOL)")}
        {field("feePct", "Fee per side %")}
        {field("networkFeeSol", "Network fee (SOL)")}
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Sell at</span>
          <select
            className="rounded border border-border bg-background px-2 py-1"
            value={form.holdTo}
            onChange={(e) => setForm({ ...form, holdTo: e.target.value as Form["holdTo"] })}
          >
            {HOLDS.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        </label>
        {field("takeProfitPct", "Take profit %", "none")}
        {field("stopLossPct", "Stop loss %", "none")}
        <label className="flex items-center gap-2 pb-1">
          <input
            type="checkbox"
            checked={form.lateEntry}
            onChange={(e) => setForm({ ...form, lateEntry: e.target.checked })}
          />
          <span>Buy 5 min late</span>
        </label>
        <Button
          type="submit"
          className="rounded-md border border-primary px-3 py-1 text-primary hover:bg-primary hover:text-primary-foreground"
        >
          {q.isFetching ? "Calculating…" : "Recalculate"}
        </Button>
      </form>

      {q.isError && (
        <p className="mt-3 text-sm text-destructive">Report failed: {(q.error as Error).message}</p>
      )}
      {!r && !q.isError && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
      {r && r.overall.coins === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">
          No predictions recorded in this period yet.
        </p>
      )}
      {r && r.overall.coins > 0 && (
        <>
          <Headline g={r.byStatus.find((g) => g.label === "alerted")} fallback={r.overall} />
          {q.data?.truncated && (
            <p className="mt-2 text-xs text-warning">
              Only the newest {r.overall.coins} predictions were included.
            </p>
          )}
          <StatsTable title="By outcome" rows={r.byStatus} />
          <StatsTable title="By score" rows={r.byScore} />
          <StatsTable title="By early signals" rows={r.bySignals} />
          <StatsTable
            title={`Exit rules compared (${r.strategyPool} coins)`}
            rows={r.strategies.map((s) => s.stats)}
          />
        </>
      )}
    </section>
  );
}

function Headline({ g, fallback }: { g: GroupStats | undefined; fallback: GroupStats }) {
  const x = g ?? fallback;
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 font-mono sm:grid-cols-4">
      <Stat
        label={g ? "Alerted coins traded" : "Coins traded (none alerted yet)"}
        value={`${x.closed} / ${x.coins}`}
      />
      <Stat label="Win rate" value={x.winRatePct === null ? "—" : `${x.winRatePct}%`} />
      <Stat label="Total result" value={sol(x.totalPnlSol)} cls={tone(x.totalPnlSol)} />
      <Stat
        label="If missing exits went to 0"
        value={sol(x.worstCaseTotalSol)}
        cls={tone(x.worstCaseTotalSol)}
      />
    </div>
  );
}

function Stat({ label, value, cls = "" }: { label: string; value: string; cls?: string }) {
  return (
    <div className="rounded border border-border p-3">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${cls}`}>{value}</p>
    </div>
  );
}

function StatsTable({ title, rows }: { title: string; rows: GroupStats[] }) {
  if (!rows.length) return null;
  return (
    <div className="mt-5">
      <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">{title}</h3>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full font-mono text-xs">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-1 pr-3">Group</th>
              <th className="pr-3">Traded</th>
              <th className="pr-3">Win rate</th>
              <th className="pr-3">Total</th>
              <th className="pr-3">Avg</th>
              <th className="pr-3">Median</th>
              <th className="pr-3">Best</th>
              <th className="pr-3">Worst</th>
              <th
                className="pr-3"
                title="No exit price at the sell checkpoint (delisted = no longer listed)"
              >
                No exit
              </th>
              <th className="pr-3">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.label} className="border-t border-border">
                <td className="py-1 pr-3">{g.label}</td>
                <td className="pr-3">
                  {g.closed}/{g.coins}
                </td>
                <td className="pr-3">{g.winRatePct === null ? "—" : `${g.winRatePct}%`}</td>
                <td className={`pr-3 ${tone(g.totalPnlSol)}`}>{sol(g.totalPnlSol)}</td>
                <td className={`pr-3 ${tone(g.avgPnlPct)}`}>{pct(g.avgPnlPct)}</td>
                <td className={`pr-3 ${tone(g.medianPnlPct)}`}>{pct(g.medianPnlPct)}</td>
                <td className="pr-3">{pct(g.bestPct)}</td>
                <td className="pr-3">{pct(g.worstPct)}</td>
                <td className={`pr-3 ${g.noExit ? "text-warning" : ""}`}>
                  {g.noExit}
                  {g.delisted ? ` (${g.delisted} delisted)` : ""}
                </td>
                <td className="pr-3">{g.open}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
