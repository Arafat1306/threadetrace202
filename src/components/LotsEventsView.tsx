import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Search, ShieldAlert, X } from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { EventType, Lot, LotEvent, LotUnit, Party, SystemConfig } from '../shared/types';

interface LotsEventsViewProps {
  ctx: ApiContext;
  lots: Lot[];
  events: LotEvent[];
  parties: Party[];
  config: SystemConfig | null;
  showCreateModal: boolean;
  onCloseCreateModal: () => void;
  onOpenCreateModal: () => void;
  onInspectLot: (lotId: string) => void;
  onRefresh: () => void;
}

export function LotsEventsView({
  ctx,
  lots,
  events,
  parties,
  config,
  showCreateModal,
  onCloseCreateModal,
  onOpenCreateModal,
  onInspectLot,
  onRefresh,
}: LotsEventsViewProps) {
  const [subTab, setSubTab] = useState<'lots' | 'events'>('lots');
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('ALL');

  // Event creation form state
  const [eventType, setEventType] = useState<EventType>('CUT');
  const [facilityId, setFacilityId] = useState(parties.find((p) => p.type === 'GARMENT_FACTORY')?.id || parties[0]?.id || '');
  const [brandId, setBrandId] = useState(ctx.brandId || parties.find((p) => p.type === 'BRAND')?.id || 'brand-nt');
  const [inputLotIds, setInputLotIds] = useState<string[]>(lots[0] ? [lots[0].id] : []);
  const [outputLotCode, setOutputLotCode] = useState('');
  const [materialType, setMaterialType] = useState('Cut Organic Shirt Panels');
  const [styleCode, setStyleCode] = useState('NT-OXF-2026');
  const [inputQty, setInputQty] = useState(400);
  const [inputUnit, setInputUnit] = useState<LotUnit>('kg');
  const [outputQty, setOutputQty] = useState(1300);
  const [outputUnit, setOutputUnit] = useState<LotUnit>('pieces');
  const [kgPerPiece, setKgPerPiece] = useState(0.28);
  const [recycledPctDeclared, setRecycledPctDeclared] = useState(0);
  const [organicPctDeclared, setOrganicPctDeclared] = useState(100);
  const [operator, setOperator] = useState('K. Hossain');
  const [notes, setNotes] = useState('');
  const [splitMode, setSplitMode] = useState(false);
  const [splitBCode, setSplitBCode] = useState('');
  const [splitBQty, setSplitBQty] = useState(450);
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const partyMap = useMemo(() => new Map(parties.map((p) => [p.id, p])), [parties]);
  const lotMap = useMemo(() => new Map(lots.map((l) => [l.id, l])), [lots]);
  const brands = useMemo(() => parties.filter((p) => p.type === 'BRAND'), [parties]);
  const facilities = useMemo(() => parties.filter((p) => p.type !== 'BRAND'), [parties]);

  const filteredLots = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lots.filter((l) => {
      if (stageFilter !== 'ALL' && l.stage !== stageFilter) return false;
      if (!q) return true;
      return (
        l.code.toLowerCase().includes(q) ||
        l.materialType.toLowerCase().includes(q) ||
        l.styleCode.toLowerCase().includes(q)
      );
    });
  }, [lots, search, stageFilter]);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((e) => {
      if (!q) return true;
      const lotCode = lotMap.get(e.lotId)?.code ?? '';
      return (
        lotCode.toLowerCase().includes(q) ||
        e.eventType.toLowerCase().includes(q) ||
        e.eventHash.toLowerCase().includes(q)
      );
    });
  }, [events, search, lotMap]);

  // Live mass-balance preview
  const previewLoss = useMemo(() => {
    const toKgVal = (qty: number, unit: LotUnit) =>
      unit === 'kg' ? qty : unit === 'pieces' ? qty * kgPerPiece : qty * 20 * kgPerPiece;
    const totalOutQty = splitMode ? outputQty + splitBQty : outputQty;
    const inKg = toKgVal(inputQty, inputUnit);
    const outKg = toKgVal(totalOutQty, outputUnit);
    const pct = inKg > 0 ? Math.max(0, ((inKg - outKg) / inKg) * 100) : 0;
    const rule = config?.processRules.find((r) => r.eventType === eventType);
    const cap = rule?.maxLossPct ?? 5;
    return {
      pct: Number(pct.toFixed(2)),
      cap,
      exceeds: eventType !== 'RECEIVE' && eventType !== 'CORRECTION' && pct > cap,
    };
  }, [inputQty, inputUnit, outputQty, outputUnit, splitMode, splitBQty, kgPerPiece, eventType, config]);

  const handleToggleInputLot = (id: string) => {
    setInputLotIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmitEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        eventType,
        facilityId: facilityId || facilities[0]?.id,
        brandId: ctx.brandId || brandId,
        inputLotIds: eventType === 'RECEIVE' ? [] : inputLotIds,
        outputLotCode: outputLotCode.trim() || undefined,
        materialType,
        styleCode,
        inputQty,
        inputUnit,
        outputQty: splitMode ? outputQty + splitBQty : outputQty,
        outputUnit,
        kgPerPiece,
        recycledPctDeclared,
        organicPctDeclared,
        operator,
        notes,
      };
      if (splitMode && splitBCode.trim()) {
        payload.splitOutputs = [
          {
            code: outputLotCode.trim() || `LOT-SPL-A-${Date.now().toString().slice(-3)}`,
            materialType: `${materialType} (Split A)`,
            quantity: outputQty,
            unit: outputUnit,
          },
          {
            code: splitBCode.trim(),
            materialType: `${materialType} (Split B)`,
            quantity: splitBQty,
            unit: outputUnit,
          },
        ];
      }
      const res = await api.recordEvent(ctx, payload);
      setSubmitFeedback({ type: 'ok', text: res.message });
      onRefresh();
      setTimeout(() => {
        onCloseCreateModal();
        setSubmitFeedback(null);
      }, 900);
    } catch (err) {
      setSubmitFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to record event.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('lots')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'lots' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Production Lots ({lots.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('events')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                subTab === 'events' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Immutable Event Ledger ({events.length})
            </button>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter lot code, style, or hash…"
              className="pl-9 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 w-64"
            />
          </div>

          {subTab === 'lots' && (
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              aria-label="Filter by stage"
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="ALL">All Stages</option>
              <option value="RAW_FIBER">Raw Fiber / Yarn</option>
              <option value="FABRIC">Fabric</option>
              <option value="CUT_BUNDLE">Cut Bundle</option>
              <option value="SEWN_GARMENT">Sewn Garment</option>
              <option value="WASHED_DYED">Washed / Dyed</option>
              <option value="SHIPPED">Shipped</option>
            </select>
          )}
        </div>

        {ctx.audience !== 'PUBLIC' && (
          <button
            type="button"
            onClick={onOpenCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" /> Record Lot Event
          </button>
        )}
      </div>

      {/* Tables */}
      {subTab === 'lots' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Lot Code</th>
                  <th className="py-2.5 px-4">Material Description</th>
                  <th className="py-2.5 px-4">Style</th>
                  <th className="py-2.5 px-4">Stage</th>
                  <th className="py-2.5 px-4 text-right">Quantity</th>
                  <th className="py-2.5 px-4 text-right">Declared Eco %</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredLots.map((lot) => (
                  <tr key={lot.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{lot.code}</td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-xs truncate">{lot.materialType}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{lot.styleCode}</td>
                    <td className="py-2.5 px-4 text-slate-600">{lot.stage}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {lot.quantity.toLocaleString()} {lot.unit}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {lot.organicPctDeclared > 0
                        ? `${lot.organicPctDeclared}% Org`
                        : lot.recycledPctDeclared > 0
                          ? `${lot.recycledPctDeclared}% Rec`
                          : '—'}
                    </td>
                    <td className="py-2.5 px-4">
                      {lot.status === 'FLAGGED' || lot.status === 'QUARANTINED' ? (
                        <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                          <ShieldAlert className="w-3.5 h-3.5" /> {lot.status}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" /> {lot.status}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectLot(lot.id)}
                        className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                      >
                        Trace
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredLots.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-xs text-slate-500">
                      No matching lots found in this audience scope.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {ctx.audience === 'PUBLIC' ? (
            <div className="p-8 text-center text-xs text-slate-600">
              Raw factory event logs are restricted to Brand and Auditor views. Public consumers inspect verified origin steps inside Digital Product Passports.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-4">Lot</th>
                    <th className="py-2.5 px-4">Event</th>
                    <th className="py-2.5 px-4">Facility</th>
                    <th className="py-2.5 px-4 text-right">Input → Output</th>
                    <th className="py-2.5 px-4 text-right">Loss / Cap</th>
                    <th className="py-2.5 px-4">Mass Balance</th>
                    <th className="py-2.5 px-4">SHA-256 Chain Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {filteredEvents.map((ev) => {
                    const lot = lotMap.get(ev.lotId);
                    const fac = partyMap.get(ev.facilityId);
                    return (
                      <tr key={ev.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono text-slate-900">
                          {lot?.code ?? ev.lotId}
                          <span className="text-slate-400 ml-1">#{ev.sequence}</span>
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-800">{ev.eventType}</td>
                        <td className="py-2.5 px-4 text-slate-600">{fac?.name ?? ev.facilityId}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                          {ev.inputQty} {ev.inputUnit} → {ev.outputQty} {ev.outputUnit}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          {ev.lossPct.toFixed(1)}% / {ev.allowedLossPct}%
                        </td>
                        <td className="py-2.5 px-4">
                          {ev.massBalanceStatus === 'PASS' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Pass
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
                              <AlertTriangle className="w-3.5 h-3.5" /> {ev.massBalanceStatus}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {ev.eventHash.slice(0, 14)}…
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Record Production Event Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-event-title"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-xl">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 id="record-event-title" className="text-base font-display font-semibold text-slate-900">
                  Record Immutable Lot Event
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Appends a SHA-256 hash-chained production step with live mass-balance validation
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseCreateModal}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitEvent} className="p-6 space-y-5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Process Step</label>
                  <select
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as EventType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900"
                  >
                    <option value="RECEIVE">RECEIVE (Mill Intake)</option>
                    <option value="CUT">CUT (Spreading & Cutting)</option>
                    <option value="SEW">SEW (Assembly / Merge)</option>
                    <option value="WASH_DYE">WASH_DYE (Wash / Dye)</option>
                    <option value="FINISH">FINISH (Pressing / QA)</option>
                    <option value="PACK">PACK (Carton Pack)</option>
                    <option value="SHIP">SHIP (Export Dispatch)</option>
                    <option value="CORRECTION">CORRECTION (Adjustment)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Facility</label>
                  <select
                    value={facilityId}
                    onChange={(e) => setFacilityId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900"
                  >
                    {facilities.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 mb-1">Brand Owner</label>
                  <select
                    value={ctx.brandId || brandId}
                    disabled={Boolean(ctx.brandId)}
                    onChange={(e) => setBrandId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 disabled:bg-slate-100"
                  >
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {eventType !== 'RECEIVE' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1.5">
                    Input Source Lots (select multiple to Merge)
                  </label>
                  <div className="max-h-32 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {lots.map((l) => (
                      <label
                        key={l.id}
                        className="flex items-center justify-between px-3 py-2 hover:bg-slate-50 cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={inputLotIds.includes(l.id)}
                            onChange={() => handleToggleInputLot(l.id)}
                            className="rounded border-slate-300 text-blue-700"
                          />
                          <span className="font-mono text-slate-900">{l.code}</span>
                          <span className="text-slate-500">{l.stage}</span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {l.quantity} {l.unit}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Output Lot Code</label>
                  <input
                    type="text"
                    value={outputLotCode}
                    onChange={(e) => setOutputLotCode(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Style Code</label>
                  <input
                    type="text"
                    value={styleCode}
                    onChange={(e) => setStyleCode(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Material Description</label>
                  <input
                    type="text"
                    value={materialType}
                    onChange={(e) => setMaterialType(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Input Qty</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={inputQty}
                    onChange={(e) => setInputQty(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Input Unit</label>
                  <select
                    value={inputUnit}
                    onChange={(e) => setInputUnit(e.target.value as LotUnit)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="kg">kg</option>
                    <option value="pieces">pieces</option>
                    <option value="cartons">cartons</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Output Qty</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={outputQty}
                    onChange={(e) => setOutputQty(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Output Unit</label>
                  <select
                    value={outputUnit}
                    onChange={(e) => setOutputUnit(e.target.value as LotUnit)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="pieces">pieces</option>
                    <option value="kg">kg</option>
                    <option value="cartons">cartons</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">kg / Piece</label>
                  <input
                    type="number"
                    min="0.05"
                    step="0.01"
                    value={kgPerPiece}
                    onChange={(e) => setKgPerPiece(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={splitMode}
                    onChange={(e) => setSplitMode(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  Split into 2 child lots
                </label>
                <span className="text-slate-500">
                  Enforcement mode: <strong className="font-mono text-slate-800">{config?.massBalanceEnforcement ?? 'FLAG'}</strong>
                </span>
              </div>

              {splitMode && (
                <div className="grid grid-cols-2 gap-4 bg-slate-50 p-3 rounded-lg border border-slate-200">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Split Lot B Code</label>
                    <input
                      type="text"
                      value={splitBCode}
                      onChange={(e) => setSplitBCode(e.target.value)}
                      placeholder="LOT-CUT-2026-SPLIT-B"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono bg-white"
                      required
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Split Lot B Qty ({outputUnit})</label>
                    <input
                      type="number"
                      min="1"
                      value={splitBQty}
                      onChange={(e) => setSplitBQty(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums bg-white"
                      required
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Declared Organic %</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={organicPctDeclared}
                    onChange={(e) => setOrganicPctDeclared(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Declared Recycled %</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={recycledPctDeclared}
                    onChange={(e) => setRecycledPctDeclared(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Operator</label>
                  <input
                    type="text"
                    value={operator}
                    onChange={(e) => setOperator(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    required
                  />
                </div>
              </div>

              {/* Mass Balance Live Preview */}
              <div
                className={`p-3 rounded-lg border flex items-center justify-between ${
                  previewLoss.exceeds
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <span>
                  Calculated Process Loss: <strong className="font-mono tabular-nums">{previewLoss.pct}%</strong> (Allowed cap: <strong className="font-mono tabular-nums">{previewLoss.cap}%</strong>)
                </span>
                <span className="font-medium">
                  {previewLoss.exceeds
                    ? config?.massBalanceEnforcement === 'BLOCK'
                      ? 'Will Block Submission'
                      : 'Will Flag Violation'
                    : 'Within Mass Balance'}
                </span>
              </div>

              {submitFeedback && (
                <div
                  className={`p-3 rounded-lg border text-xs ${
                    submitFeedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {submitFeedback.text}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onCloseCreateModal}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50"
                >
                  {submitting ? 'Recording…' : 'Commit Hash-Chained Event'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
