import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Droplets,
  ExternalLink,
  Flame,
  Leaf,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { AllocationMethod, Passport, PassportSnapshot } from '../shared/types';
import { QrCodeBox } from './QrCodeBox';

interface PassportsViewProps {
  ctx: ApiContext;
  passports: Passport[];
  selectedPassportCode: string;
  onSelectPassport: (code: string) => void;
  onRefresh: () => void;
}

export function PassportsView({
  ctx,
  passports,
  selectedPassportCode,
  onSelectPassport,
  onRefresh,
}: PassportsViewProps) {
  const [selectedVersion, setSelectedVersion] = useState<number | undefined>(undefined);
  const [snapshotData, setSnapshotData] = useState<{
    snapshot: PassportSnapshot;
    servedFromCache: boolean;
    availableVersions?: { version: number; generatedAt: string }[];
  } | null>(null);
  const [showJson, setShowJson] = useState(false);
  const [verifyReport, setVerifyReport] = useState<{
    verified: boolean;
    checkedLotsCount: number;
    totalEventsChecked: number;
    lotChains: { lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);

  const activeCode = selectedPassportCode || passports[0]?.code || '';
  const activePassport = passports.find((p) => p.code === activeCode) ?? passports[0];

  useEffect(() => {
    setSelectedVersion(undefined);
    setVerifyReport(null);
  }, [activeCode]);

  useEffect(() => {
    if (!activeCode) {
      setSnapshotData(null);
      setError(null);
      return;
    }
    let mounted = true;
    setError(null);
    api
      .getPassportJson(ctx, activeCode, selectedVersion)
      .then((res) => {
        if (mounted) {
          setSnapshotData({
            snapshot: res.snapshot,
            servedFromCache: res.servedFromCache,
            availableVersions: res.availableVersions,
          });
        }
      })
      .catch((err: Error) => {
        if (mounted) setError(err.message);
      });
    return () => {
      mounted = false;
    };
  }, [ctx.audience, ctx.brandId, activeCode, selectedVersion]);

  const handleBumpVersion = async (method: AllocationMethod) => {
    if (!activePassport) return;
    setPublishing(true);
    setError(null);
    try {
      await api.publishPassport(ctx, {
        passportId: activePassport.id,
        allocationMethod: method,
      });
      setSelectedVersion(undefined);
      onRefresh();
      const fresh = await api.getPassportJson(ctx, activePassport.code);
      setSnapshotData({
        snapshot: fresh.snapshot,
        servedFromCache: fresh.servedFromCache,
        availableVersions: fresh.availableVersions,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish new passport version.');
    } finally {
      setPublishing(false);
    }
  };

  const handleVerifyPassport = async () => {
    if (!activeCode) return;
    try {
      const res = await api.verifyPassport(ctx, activeCode);
      setVerifyReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  const qrUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?passport=${encodeURIComponent(activeCode)}`
      : `/?passport=${activeCode}`;

  const snap = snapshotData?.snapshot;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Selector Column */}
      <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-display font-semibold text-slate-900">
            Published Digital Product Passports
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Select a style & shipment passport to inspect QR, claims, and versions
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          {passports.map((p) => {
            const latest = p.versions[p.versions.length - 1];
            const isSelected = p.code === activeCode;
            const hasDropped = (latest?.droppedClaims?.length ?? 0) > 0;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectPassport(p.code)}
                className={`w-full text-left px-5 py-4 transition-colors ${
                  isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-slate-900">{p.code}</span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    v{p.currentVersion}
                  </span>
                </div>
                <div className="text-sm font-medium text-slate-900 mt-1">{p.styleName}</div>
                <div className="flex items-center gap-2 text-xs text-slate-500 mt-1">
                  <span>{p.brandName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{p.styleCode}</span>
                </div>
                {ctx.audience !== 'PUBLIC' && hasDropped && (
                  <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                    <AlertTriangle className="w-3 h-3" />
                    {latest.droppedClaims!.length} unsupported claim(s) stripped
                  </div>
                )}
              </button>
            );
          })}
          {passports.length === 0 && (
            <div className="p-6 text-xs text-slate-500 text-center">
              No passports available in this brand scope.
            </div>
          )}
        </div>
      </aside>

      {/* Right Passport Specimen Sheet */}
      <div className="lg:col-span-8 space-y-6">
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-2.5 text-xs text-red-800">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {!activeCode && !error && (
          <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-2">
            <ShieldCheck className="w-7 h-7 text-blue-700 mx-auto" />
            <h2 className="text-base font-display font-semibold text-slate-900">
              No Digital Product Passports Published Yet
            </h2>
            <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
              Sign in as an Auditor to initialize the supply-chain dataset, or open a published passport QR link once styles are dispatched.
            </p>
          </div>
        )}

        {snap && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {/* Passport Header with QR Code */}
            <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row md:items-start justify-between gap-6">
              <div className="space-y-2 max-w-xl">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono font-medium text-slate-800">{activeCode}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">v{snap.version}</span>
                  <span aria-hidden="true">·</span>
                  <span>Audience: {ctx.audience}</span>
                  {snapshotData?.servedFromCache && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-700 font-medium">Served from Edge Cache</span>
                    </>
                  )}
                </div>
                <h1 className="text-2xl font-display font-semibold text-slate-900">
                  {snap.styleName}
                </h1>
                <div className="text-xs text-slate-600 space-x-2">
                  <span>{snap.brandName}</span>
                  <span aria-hidden="true">·</span>
                  <span>Style {snap.styleCode}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">Shipment {snap.shipmentLotCode}</span>
                </div>

                {/* Controls: Version Selector, Allocation Strategy, JSON, Verify */}
                <div className="pt-3 flex flex-wrap items-center gap-2">
                  {snapshotData?.availableVersions && snapshotData.availableVersions.length > 0 && (
                    <select
                      aria-label="Passport version"
                      value={selectedVersion ?? snap.version}
                      onChange={(e) => setSelectedVersion(Number(e.target.value))}
                      className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-800"
                    >
                      {snapshotData.availableVersions.map((v) => (
                        <option key={v.version} value={v.version}>
                          Version {v.version} ({v.generatedAt.slice(0, 10)})
                        </option>
                      ))}
                    </select>
                  )}

                  {ctx.audience !== 'PUBLIC' && (
                    <button
                      type="button"
                      disabled={publishing}
                      onClick={() =>
                        handleBumpVersion(
                          snap.allocationMethod === 'BY_MASS' ? 'BY_PIECE_COUNT' : 'BY_MASS'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Recalculate ({snap.allocationMethod === 'BY_MASS' ? 'Switch to Piece Count' : 'Switch to Mass'})
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleVerifyPassport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Verify Hash Proof
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowJson((s) => !s)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    {showJson ? 'Hide JSON' : 'Inspect JSON'}
                  </button>

                  <a
                    href={`/?passport=${encodeURIComponent(activeCode)}`}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 hover:text-blue-700"
                  >
                    Public QR Page <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>

              <div className="shrink-0">
                <QrCodeBox value={qrUrl} size={116} label={activeCode} />
              </div>
            </div>

            {/* Cryptographic Verification Banner */}
            {verifyReport && (
              <div
                className={`px-6 py-4 border-b border-slate-200 text-xs ${
                  verifyReport.verified ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-900'
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  {verifyReport.verified ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-red-700" />
                  )}
                  {verifyReport.verified
                    ? `All ${verifyReport.totalEventsChecked} events across ${verifyReport.checkedLotsCount} upstream lots verified unaltered.`
                    : 'Tampering detected in upstream event chain.'}
                </div>
                <div className="mt-1.5 font-mono text-[11px] opacity-85 space-y-0.5">
                  {verifyReport.lotChains.map((lc) => (
                    <div key={lc.lotCode}>
                      {lc.lotCode}: {lc.verified ? 'VALID' : `BROKEN (${lc.brokenEventId})`} · hash {lc.rootHash.slice(0, 18)}…
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* JSON Endpoint Inspector */}
            {showJson && (
              <div className="p-5 bg-slate-950 text-slate-100 border-b border-slate-200 overflow-x-auto">
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 mb-2">
                  <span>GET /api/passports/{activeCode}/json?v={snap.version}</span>
                  <span>ETag: {snap.etag}</span>
                </div>
                <pre className="text-xs font-mono leading-relaxed whitespace-pre-wrap">
                  {JSON.stringify(snap, null, 2)}
                </pre>
              </div>
            )}

            {/* Environmental Footprint Roll-Up */}
            <div className="p-6 border-b border-slate-200">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-sm font-display font-semibold text-slate-900">
                  Environmental Footprint (Per Garment Piece)
                </h2>
                <span className="text-xs font-mono text-slate-500">
                  Allocation: {snap.allocationMethod === 'BY_MASS' ? 'By Mass' : 'By Piece Count'} · {snap.footprintPerPiece.totalPiecesInBatch.toLocaleString()} pcs batch
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 border border-slate-200 rounded-lg">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Droplets className="w-3.5 h-3.5 text-blue-600" /> Water Consumption
                  </div>
                  <div className="mt-1.5 text-xl font-mono font-semibold tabular-nums text-slate-900">
                    {snap.footprintPerPiece.waterLiters} L
                  </div>
                </div>
                <div className="p-4 border border-slate-200 rounded-lg">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Flame className="w-3.5 h-3.5 text-amber-600" /> Process Energy
                  </div>
                  <div className="mt-1.5 text-xl font-mono font-semibold tabular-nums text-slate-900">
                    {snap.footprintPerPiece.energyKwh} kWh
                  </div>
                </div>
                <div className="p-4 border border-slate-200 rounded-lg">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Leaf className="w-3.5 h-3.5 text-emerald-600" /> Carbon Footprint
                  </div>
                  <div className="mt-1.5 text-xl font-mono font-semibold tabular-nums text-slate-900">
                    {snap.footprintPerPiece.co2eKg} kg CO2e
                  </div>
                </div>
              </div>
            </div>

            {/* Fibre Composition & Evidence-Backed Claims */}
            <div className="p-6 border-b border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-8">
              <div>
                <h2 className="text-sm font-display font-semibold text-slate-900 mb-3">
                  Verified Fibre Composition
                </h2>
                <div className="space-y-3">
                  {snap.fibreComposition.map((f, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">{f.material}</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">{f.pct}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-700" style={{ width: `${f.pct}%` }} />
                      </div>
                      {f.certifiedNote && (
                        <div className="text-[11px] text-slate-500">{f.certifiedNote}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h2 className="text-sm font-display font-semibold text-slate-900 mb-3">
                  Active Certifications
                </h2>
                {snap.verifiedClaims.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No active sustainability claims published (only claims backed by valid, non-expired evidence appear here).
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {snap.verifiedClaims.map((c) => (
                      <div key={c.certificateCode} className="flex items-start justify-between gap-2 text-xs border-b border-slate-100 pb-2">
                        <div>
                          <div className="font-medium text-slate-900 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            {c.claimTag}
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            {c.issuer} · <span className="font-mono">{c.certificateCode}</span>
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 shrink-0">
                          Valid to {c.validTo.slice(0, 10)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {ctx.audience !== 'PUBLIC' && snap.droppedClaims && snap.droppedClaims.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-200">
                    <div className="text-xs font-medium text-amber-800 mb-2">
                      Automatically Stripped Claims (Withheld from Public View)
                    </div>
                    <div className="space-y-2">
                      {snap.droppedClaims.map((dc) => (
                        <div key={dc.certificateCode} className="text-xs bg-amber-50 border border-amber-200 rounded-md p-2.5">
                          <div className="font-medium text-amber-900">
                            {dc.claimTag} ({dc.certificateCode}) — {dc.status}
                          </div>
                          <div className="text-amber-800 mt-0.5">{dc.reason}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Origin by Process Step */}
            <div className="p-6 border-b border-slate-200">
              <h2 className="text-sm font-display font-semibold text-slate-900 mb-3">
                Origin by Manufacturing Step
              </h2>
              <div className="divide-y divide-slate-100 text-xs">
                {snap.originByProcessStep.map((step) => (
                  <div key={step.stepOrder} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-slate-400 tabular-nums w-5">0{step.stepOrder}</span>
                      <span className="font-medium text-slate-900">{step.processLabel}</span>
                    </div>
                    <div className="text-slate-600 sm:text-right">
                      {step.facilityName ? `${step.facilityName} · ` : ''}
                      <span>{step.location}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-mono tabular-nums text-slate-500">{step.timestamp.slice(0, 10)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Care, Repair, End-of-Life & Dynamic Custom Fields */}
            <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6 text-xs">
              <div>
                <h3 className="font-display font-semibold text-slate-900 mb-2">Care Instructions</h3>
                <ul className="space-y-1.5 text-slate-600 list-disc pl-4">
                  {snap.careInstructions.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="font-display font-semibold text-slate-900 mb-2">Repair & Longevity</h3>
                <p className="text-slate-600 leading-relaxed">{snap.repairGuidance}</p>
              </div>
              <div>
                <h3 className="font-display font-semibold text-slate-900 mb-2">End-of-Life & ESPR</h3>
                <p className="text-slate-600 leading-relaxed">{snap.endOfLifeGuidance}</p>
                {Object.entries(snap.customFields).map(([k, v]) => (
                  <div key={k} className="mt-2 pt-2 border-t border-slate-100">
                    <div className="text-[11px] text-slate-500">{k}</div>
                    <div className="font-medium text-slate-800">{v}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
