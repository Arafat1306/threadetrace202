import { AlertTriangle, ArrowRight, CheckCircle2, FileSpreadsheet, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AudienceRole, DashboardSummary, Lot } from '../shared/types';

interface OverviewViewProps {
  audience: AudienceRole;
  summary: DashboardSummary | null;
  lots: Lot[];
  loading: boolean;
  onInspectLot: (lotId: string) => void;
  onOpenPassport: (code: string) => void;
  onNavigate: (tab: 'lineage' | 'lots' | 'evidence' | 'passports' | 'import' | 'config') => void;
}

export function OverviewView({
  audience,
  summary,
  lots,
  loading,
  onInspectLot,
  onOpenPassport,
  onNavigate,
}: OverviewViewProps) {
  if (loading && !summary) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (!summary) return null;

  const criticalIssues = summary.issues.filter((i) => i.severity === 'CRITICAL');
  const warningIssues = summary.issues.filter((i) => i.severity === 'WARNING');

  return (
    <div className="space-y-8">
      {/* Page Hero Header */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1.5 max-w-2xl">
          <p className="text-xs font-medium text-slate-500">
            Supply-Chain Traceability & EU Digital Product Passports
          </p>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold tracking-tight text-slate-900">
            Production Lineage & Claim Governance
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Immutable lot-level tracking from spinning mills in Gazipur and Narayanganj to European retail shipments, with automated mass-balance checks and evidence-backed passports.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('lineage')}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            Trace a Lot
          </button>
          <button
            type="button"
            onClick={() => onNavigate('passports')}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap"
          >
            Inspect Passports
          </button>
        </div>
      </div>

      {/* 4-Column Metric Strip (Single-Elevation, Zero Nested Cards) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Tracked Production Lots</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-display font-semibold text-slate-900 tabular-nums font-mono">
              {summary.totalLots}
            </span>
            <span className="text-xs text-slate-500 tabular-nums font-mono">
              {summary.totalEvents} events
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Published Passports</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-display font-semibold text-slate-900 tabular-nums font-mono">
              {summary.totalPassports}
            </span>
            <span className="text-xs text-slate-500">QR & JSON versioned</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Active Evidence Certificates</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-display font-semibold text-slate-900 tabular-nums font-mono">
              {summary.activeCertificates}
            </span>
            <span className="text-xs text-amber-700 font-medium tabular-nums">
              {summary.expiringSoonCount} expiring ≤ 30d
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Hash-Chain Integrity</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-display font-semibold text-slate-900 tabular-nums font-mono">
              {summary.hashChainVerifiedPct}%
            </span>
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium ${
                summary.hashChainVerifiedPct === 100 ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {summary.hashChainVerifiedPct === 100 ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" /> Verified
                </>
              ) : (
                <>
                  <ShieldAlert className="w-3.5 h-3.5" /> Tamper Detected
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Main Content Split: Compliance Findings vs Quick Lot & Import Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Left 2 Columns: Automated Compliance & Claim Audit (QA2) */}
        <section className="lg:col-span-2 bg-white border border-slate-200 rounded-lg">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-display font-semibold text-slate-900">
                Compliance & Evidence Verification Findings
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Automated mass-balance, orphan-lot, over-claim, and certificate expiry rules
              </p>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              {criticalIssues.length} critical · {warningIssues.length} warning
            </div>
          </div>

          {audience === 'PUBLIC' ? (
            <div className="p-8 text-center space-y-2">
              <CheckCircle2 className="w-6 h-6 text-emerald-700 mx-auto" />
              <div className="text-sm font-medium text-slate-900">
                Public Consumer View Active
              </div>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Internal factory compliance diagnostics and unverified claims are withheld from public endpoints. Switch to Brand or Auditor view in the toolbar to inspect findings, or open a Digital Product Passport.
              </p>
            </div>
          ) : summary.issues.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <CheckCircle2 className="w-6 h-6 text-emerald-700 mx-auto" />
              <div className="text-sm font-medium text-slate-900">All Traceability Checks Passing</div>
              <p className="text-xs text-slate-600">
                No expired certificates, over-claimed content, excessive losses, or orphan lots detected in this scope.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {summary.issues.map((issue) => (
                <div
                  key={issue.id}
                  className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      {issue.severity === 'CRITICAL' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-red-700">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                          Critical
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          Expiring Soon
                        </span>
                      )}
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-mono text-slate-500">{issue.code}</span>
                      {issue.lotCode && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-mono text-slate-700">{issue.lotCode}</span>
                        </>
                      )}
                    </div>
                    <div className="text-sm font-medium text-slate-900">{issue.title}</div>
                    <p className="text-xs text-slate-600 leading-relaxed">{issue.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {issue.lotId && (
                      <button
                        type="button"
                        onClick={() => onInspectLot(issue.lotId!)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                      >
                        Trace Lot <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                    {issue.passportCode && (
                      <button
                        type="button"
                        onClick={() => onOpenPassport(issue.passportCode!)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap"
                      >
                        View Passport
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right Column: Quick Trace & Recent Factory CSV Imports */}
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-sm font-display font-semibold text-slate-900">
                Quick Backward / Forward Trace
              </h2>
            </div>
            <div className="divide-y divide-slate-200">
              {lots.slice(0, 5).map((lot) => (
                <button
                  key={lot.id}
                  type="button"
                  onClick={() => onInspectLot(lot.id)}
                  className="w-full text-left px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-medium text-slate-900 truncate">
                      {lot.code}
                    </div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">
                      {lot.materialType}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-mono tabular-nums text-slate-700">
                      {lot.quantity.toLocaleString()} {lot.unit}
                    </div>
                    <div className="text-[11px] text-slate-500">{lot.stage}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {audience !== 'PUBLIC' && summary.recentImports.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-lg">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-display font-semibold text-slate-900">
                  Recent Factory Imports
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('import')}
                  className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                >
                  Open Importer
                </button>
              </div>
              <div className="divide-y divide-slate-200">
                {summary.recentImports.slice(0, 3).map((imp) => (
                  <div key={imp.batchId} className="px-5 py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-slate-900 truncate">
                        <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        {imp.fileName}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                        {imp.importedCount}/{imp.totalRows} ok
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      {imp.rejectedCount} rejected · {imp.importedAt.slice(0, 10)}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
