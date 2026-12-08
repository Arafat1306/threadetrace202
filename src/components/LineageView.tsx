import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  GitBranch,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { Lot, TraceResult } from '../shared/types';

interface LineageViewProps {
  ctx: ApiContext;
  lots: Lot[];
  selectedLotId: string;
  onSelectLot: (lotId: string) => void;
  onOpenPassport: (code: string) => void;
}

export function LineageView({
  ctx,
  lots,
  selectedLotId,
  onSelectLot,
  onOpenPassport,
}: LineageViewProps) {
  const [direction, setDirection] = useState<'BOTH' | 'BACKWARD' | 'FORWARD'>('BOTH');
  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<{
    lotCode: string;
    verified: boolean;
    checkedLots: number;
    details: { lotId: string; lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
  } | null>(null);

  const activeLotId =
    lots.length === 0
      ? ''
      : lots.some((l) => l.id === selectedLotId)
        ? selectedLotId
        : lots[0].id;

  useEffect(() => {
    if (!activeLotId) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    setVerifyState(null);

    api
      .traceLot(ctx, activeLotId, direction)
      .then((res) => {
        if (mounted) setTrace(res);
      })
      .catch((err: Error) => {
        if (mounted) {
          setError(err.message);
          setTrace(null);
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [ctx.audience, ctx.brandId, activeLotId, direction]);

  const handleVerifyHashChain = async () => {
    if (!activeLotId) return;
    try {
      const res = await api.verifyLot(ctx, activeLotId);
      setVerifyState(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    }
  };

  // Group trace lots by tier column for clean DAG flow
  const tiers = new Map<number, TraceResult['lots']>();
  if (trace) {
    for (const l of trace.lots) {
      const list = tiers.get(l.tier) ?? [];
      list.push(l);
      tiers.set(l.tier, list);
    }
  }
  const sortedTierKeys = Array.from(tiers.keys()).sort((a, b) => a - b);

  return (
    <div className="space-y-6">
      {/* Controls Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <label htmlFor="trace-lot-select" className="text-xs font-medium text-slate-600 whitespace-nowrap">
            Target Lot
          </label>
          <select
            id="trace-lot-select"
            value={activeLotId}
            onChange={(e) => onSelectLot(e.target.value)}
            className="px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 min-w-[260px]"
          >
            {lots.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code} — {l.stage} ({l.quantity} {l.unit})
              </option>
            ))}
          </select>

          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['BOTH', 'BACKWARD', 'FORWARD'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirection(dir)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  direction === dir
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {dir === 'BOTH' ? 'Full Graph' : dir === 'BACKWARD' ? 'Backward to Source' : 'Forward to Shipments'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {trace && (
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {trace.depth} tiers · {trace.lots.length} lots · {trace.durationMs} ms
            </span>
          )}
          <button
            type="button"
            onClick={handleVerifyHashChain}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
            Verify Hash Chain
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-medium text-red-900">Access or Trace Error</div>
            <p className="text-xs text-red-700 mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {verifyState && (
        <div
          className={`border rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            verifyState.verified
              ? 'bg-emerald-50 border-emerald-200'
              : 'bg-red-50 border-red-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {verifyState.verified ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="text-sm font-medium text-slate-900">
                {verifyState.verified
                  ? `Cryptographic SHA-256 Chain Verified (${verifyState.checkedLots} upstream lots)`
                  : `Hash-Chain Tampering Detected on ${verifyState.lotCode}`}
              </div>
              <div className="text-xs font-mono text-slate-600 mt-1 space-y-0.5">
                {verifyState.details.map((d) => (
                  <div key={d.lotId}>
                    {d.lotCode}: {d.verified ? 'PASS' : `FAILED at ${d.brokenEventId}`} · {d.checkedCount} events · root {d.rootHash.slice(0, 14)}…
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {loading && !trace ? (
        <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : trace ? (
        <>
          {/* Tiered DAG Visualization */}
          <section className="bg-white border border-slate-200 rounded-lg p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-blue-700" />
                <h2 className="text-base font-display font-semibold text-slate-900">
                  Lot Lineage Path ({trace.rootLot.code})
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-600">
                <span>Certified Organic Cap: {trace.certifiedMax.organicPct}%</span>
                <span>Certified Recycled Cap: {trace.certifiedMax.recycledPct}%</span>
              </div>
            </div>

            <div className="mt-6 overflow-x-auto pb-2">
              <div className="inline-flex items-stretch gap-6 min-w-full">
                {sortedTierKeys.map((tierKey, idx) => {
                  const tierLots = tiers.get(tierKey) ?? [];
                  return (
                    <div key={tierKey} className="flex items-center gap-4">
                      <div className="flex flex-col gap-3 min-w-[230px]">
                        <div className="text-[11px] font-medium text-slate-400">
                          Tier {idx + 1}
                        </div>
                        {tierLots.map((node) => {
                          const isSelected = node.id === trace.rootLot.id;
                          return (
                            <button
                              key={node.id}
                              type="button"
                              onClick={() => onSelectLot(node.id)}
                              className={`text-left p-3.5 rounded-lg border transition-colors ${
                                isSelected
                                  ? 'border-blue-600 bg-blue-50/40'
                                  : node.isOrphan || node.status === 'FLAGGED' || node.status === 'QUARANTINED'
                                    ? 'border-red-300 bg-red-50/40 hover:bg-red-50'
                                    : 'border-slate-200 bg-white hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-mono font-semibold text-slate-900">
                                  {node.code}
                                </span>
                                <span className="text-[11px] font-mono tabular-nums text-slate-600">
                                  {node.quantity.toLocaleString()} {node.unit}
                                </span>
                              </div>
                              <div className="text-xs text-slate-600 mt-1 line-clamp-2">
                                {node.materialType}
                              </div>
                              <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500">
                                <span>{node.stage}</span>
                                {node.isOrphan && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-red-700 font-medium">Orphan Lot</span>
                                  </>
                                )}
                                {node.status === 'FLAGGED' && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-700 font-medium">Flagged</span>
                                  </>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      {idx < sortedTierKeys.length - 1 && (
                        <div className="flex items-center text-slate-300 px-1 select-none" aria-hidden="true">
                          <span className="text-lg">→</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Downstream Affected Passports */}
            {trace.affectedPassports.length > 0 && (
              <div className="mt-5 pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  Linked Export Passports in this Lineage:
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {trace.affectedPassports.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onOpenPassport(p.code)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors"
                    >
                      {p.code} ({p.styleName})
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Lineage Transformation Edges Table */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-display font-semibold text-slate-900">
                Process Step Transitions & Mass Balance Edges
              </h3>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {trace.edges.length} edges · {trace.events.length} events
              </span>
            </div>
            {trace.edges.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No split, merge, or transformation edges linked to this lot yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500 bg-slate-50">
                      <th className="py-2.5 px-4">From Lot</th>
                      <th className="py-2.5 px-4">To Lot</th>
                      <th className="py-2.5 px-4">Process</th>
                      <th className="py-2.5 px-4">Facility / Location</th>
                      <th className="py-2.5 px-4 text-right">Loss %</th>
                      <th className="py-2.5 px-4">Mass Balance</th>
                      <th className="py-2.5 px-4 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {trace.edges.map((edge, i) => (
                      <tr key={`${edge.eventId}-${i}`} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono text-slate-800">
                          <button
                            type="button"
                            onClick={() => onSelectLot(edge.fromLotId)}
                            className="inline-flex items-center gap-1 hover:text-blue-700 hover:underline"
                          >
                            <ArrowUpRight className="w-3 h-3 text-slate-400" />
                            {edge.fromLotCode}
                          </button>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800">
                          <button
                            type="button"
                            onClick={() => onSelectLot(edge.toLotId)}
                            className="inline-flex items-center gap-1 hover:text-blue-700 hover:underline"
                          >
                            <ArrowDownRight className="w-3 h-3 text-slate-400" />
                            {edge.toLotCode}
                          </button>
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-700">{edge.eventType}</td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {edge.facilityName} · {edge.facilityLocation}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                          {edge.lossPct.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-4">
                          {edge.massBalanceStatus === 'PASS' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Pass
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                              <AlertTriangle className="w-3.5 h-3.5" /> {edge.massBalanceStatus}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                          {edge.timestamp.slice(0, 10)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
