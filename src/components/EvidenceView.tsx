import { useState } from 'react';
import { AlertTriangle, Building2, CheckCircle2, FileText, Plus, ShieldAlert, X } from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { Certificate, Lot, Party, PartyType, SystemConfig } from '../shared/types';

interface EvidenceViewProps {
  ctx: ApiContext;
  certificates: (Certificate & {
    validity: { valid: boolean; reason?: string; daysRemaining: number };
    targetLabel: string;
  })[];
  parties: Party[];
  lots: Lot[];
  config: SystemConfig | null;
  onRefresh: () => void;
}

export function EvidenceView({
  ctx,
  certificates,
  parties,
  lots,
  config,
  onRefresh,
}: EvidenceViewProps) {
  const [subTab, setSubTab] = useState<'certificates' | 'parties'>('certificates');
  const [showCertModal, setShowCertModal] = useState(false);
  const [showPartyModal, setShowPartyModal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Certificate form
  const [certCode, setCertCode] = useState('GRS-BD-2026-9920');
  const [certType, setCertType] = useState(config?.certificateTypes[0]?.code || 'GRS_RECYCLED');
  const [certTitle, setCertTitle] = useState('GRS 4.0 Transaction Certificate');
  const [certIssuer, setCertIssuer] = useState('Control Union Bangladesh');
  const [targetType, setTargetType] = useState<'LOT' | 'SUPPLIER'>('LOT');
  const [targetId, setTargetId] = useState(lots[0]?.id || '');
  const [validTo, setValidTo] = useState('2027-09-30');
  const [claimTag, setClaimTag] = useState('GRS Recycled');
  const [certifiedPct, setCertifiedPct] = useState(100);

  // Add Party form
  const [partyCode, setPartyCode] = useState('MIL-PAD');
  const [partyName, setPartyName] = useState('Padma Knit Dyeing Ltd');
  const [partyType, setPartyType] = useState<PartyType>('DYE_HOUSE');
  const [partyRegion, setPartyRegion] = useState('Gazipur, Bangladesh');
  const [exactAddress, setExactAddress] = useState('Plot 72, Konabari BSCIC, Gazipur');
  const [workerCount, setWorkerCount] = useState(480);
  const [unitCostUsd, setUnitCostUsd] = useState(2.85);

  const handleToggleRevoke = async (id: string) => {
    setError(null);
    try {
      await api.toggleRevokeCertificate(ctx, id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handleCreateCert = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const effectiveTargetId =
      targetId || (targetType === 'LOT' ? lots[0]?.id : parties[0]?.id) || '';
    if (!effectiveTargetId) {
      setError('Select a valid lot or supplier target.');
      return;
    }
    try {
      await api.createCertificate(ctx, {
        code: certCode,
        type: certType,
        title: certTitle,
        issuer: certIssuer,
        targetType,
        targetId: effectiveTargetId,
        validFrom: new Date().toISOString(),
        validTo: `${validTo}T23:59:59Z`,
        claimTag,
        certifiedPct,
      });
      setShowCertModal(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create certificate.');
    }
  };

  const handleCreateParty = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createParty(ctx, {
        code: partyCode,
        name: partyName,
        type: partyType,
        country: 'Bangladesh',
        region: partyRegion,
        exactAddress: ctx.audience === 'AUDITOR' ? exactAddress : undefined,
        workerCount: ctx.audience === 'AUDITOR' ? workerCount : undefined,
        unitCostUsd: ctx.audience === 'AUDITOR' ? unitCostUsd : undefined,
      });
      setShowPartyModal(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register party.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setSubTab('certificates')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'certificates' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Certificates & Lab Evidence ({certificates.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('parties')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'parties' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Suppliers, Factories & Lines ({parties.length})
          </button>
        </div>

        {ctx.audience !== 'PUBLIC' && (
          <button
            type="button"
            onClick={() => (subTab === 'certificates' ? setShowCertModal(true) : setShowPartyModal(true))}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            {subTab === 'certificates' ? 'Attach Certificate' : 'Register Party'}
          </button>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {subTab === 'certificates' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Certificate Code</th>
                  <th className="py-2.5 px-4">Title & Issuer</th>
                  <th className="py-2.5 px-4">Linked Target</th>
                  <th className="py-2.5 px-4">Claim Supported</th>
                  <th className="py-2.5 px-4">Validity Date</th>
                  <th className="py-2.5 px-4">Evidence State</th>
                  {ctx.audience === 'AUDITOR' && <th className="py-2.5 px-4 text-right">Governance</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {certificates.map((cert) => {
                  const isSoon = cert.validity.valid && cert.validity.daysRemaining <= (config?.expiryAlertDays ?? 30);
                  return (
                    <tr key={cert.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono font-medium text-slate-900">
                        <div>{cert.code}</div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                          <FileText className="w-3 h-3" /> {cert.attachmentName}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{cert.title}</div>
                        <div className="text-slate-500 mt-0.5">{cert.issuer}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700">{cert.targetLabel}</td>
                      <td className="py-3 px-4 text-slate-700">
                        {cert.claimTag} ({cert.certifiedPct}%)
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600">
                        {cert.validTo.slice(0, 10)}
                      </td>
                      <td className="py-3 px-4">
                        {!cert.validity.valid ? (
                          <span className="inline-flex items-center gap-1 font-medium text-red-700">
                            <ShieldAlert className="w-3.5 h-3.5" />
                            {cert.validity.reason === 'REVOKED' ? 'Revoked' : 'Expired'}
                          </span>
                        ) : isSoon ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Expires in {cert.validity.daysRemaining}d
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Valid ({cert.validity.daysRemaining}d)
                          </span>
                        )}
                      </td>
                      {ctx.audience === 'AUDITOR' && (
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => handleToggleRevoke(cert.id)}
                            className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 text-slate-700 whitespace-nowrap"
                          >
                            {cert.revoked ? 'Reinstate' : 'Revoke'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
            <span>
              Audience Projection Active: <strong className="text-slate-900">{ctx.audience}</strong>
            </span>
            <span>
              {ctx.audience === 'AUDITOR'
                ? 'Showing exact addresses, worker headcount, and unit costs'
                : 'Confidential supplier prices, exact addresses, and worker counts are redacted'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-4">Party / Facility</th>
                  <th className="py-2.5 px-4">Tier Role</th>
                  <th className="py-2.5 px-4">Public Region</th>
                  <th className="py-2.5 px-4">Exact Street Address</th>
                  <th className="py-2.5 px-4 text-right">Workers</th>
                  <th className="py-2.5 px-4 text-right">Unit Rate (USD)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {parties.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono text-slate-700">{p.code}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">
                      <span className="inline-flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-slate-400" />
                        {p.name}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{p.type.replace(/_/g, ' ')}</td>
                    <td className="py-2.5 px-4 text-slate-700">{p.region}</td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {p.exactAddress ?? <span className="text-slate-400 italic">Redacted</span>}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {p.workerCount != null ? p.workerCount.toLocaleString() : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {p.unitCostUsd != null ? `$${p.unitCostUsd.toFixed(2)}` : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Attach Certificate Modal */}
      {showCertModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-display font-semibold text-slate-900">Attach Evidence Certificate</h3>
              <button type="button" onClick={() => setShowCertModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCert} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Certificate Code</label>
                  <input value={certCode} onChange={(e) => setCertCode(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" required />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Type</label>
                  <select value={certType} onChange={(e) => setCertType(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                    {(config?.certificateTypes ?? []).map((ct) => (
                      <option key={ct.code} value={ct.code}>{ct.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Certificate Title</label>
                <input value={certTitle} onChange={(e) => setCertTitle(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Accredited Issuer</label>
                  <input value={certIssuer} onChange={(e) => setCertIssuer(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" required />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Valid Until</label>
                  <input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" required />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Attach To</label>
                  <select
                    value={targetType}
                    onChange={(e) => {
                      const nextType = e.target.value as 'LOT' | 'SUPPLIER';
                      setTargetType(nextType);
                      setTargetId(nextType === 'LOT' ? lots[0]?.id || '' : parties[0]?.id || '');
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="LOT">Specific Lot</option>
                    <option value="SUPPLIER">Supplier / Facility</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Target</label>
                  <select
                    value={targetId || (targetType === 'LOT' ? lots[0]?.id || '' : parties[0]?.id || '')}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {targetType === 'LOT'
                      ? lots.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)
                      : parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Claim Tag</label>
                  <input value={claimTag} onChange={(e) => setClaimTag(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" required />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Certified %</label>
                  <input type="number" min="1" max="100" value={certifiedPct} onChange={(e) => setCertifiedPct(Number(e.target.value))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" required />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button type="button" onClick={() => setShowCertModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg hover:bg-blue-800">Save Certificate</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Register Party Modal */}
      {showPartyModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-display font-semibold text-slate-900">Register Supply-Chain Facility</h3>
              <button type="button" onClick={() => setShowPartyModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateParty} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Facility Code</label>
                  <input value={partyCode} onChange={(e) => setPartyCode(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" required />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Party Role</label>
                  <select value={partyType} onChange={(e) => setPartyType(e.target.value as PartyType)} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="SPINNING_MILL">Spinning Mill</option>
                    <option value="FABRIC_MILL">Fabric Mill</option>
                    <option value="DYE_HOUSE">Dye House</option>
                    <option value="WASH_PLANT">Wash Plant</option>
                    <option value="TRIMS_SUPPLIER">Trims Supplier</option>
                    <option value="GARMENT_FACTORY">Garment Factory</option>
                    <option value="PRODUCTION_LINE">Production Line</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Legal Name</label>
                <input value={partyName} onChange={(e) => setPartyName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Public Region</label>
                  <input value={partyRegion} onChange={(e) => setPartyRegion(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" required />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Exact Street Address (Confidential)</label>
                  <input value={exactAddress} onChange={(e) => setExactAddress(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Worker Count (Confidential)</label>
                  <input type="number" value={workerCount} onChange={(e) => setWorkerCount(Number(e.target.value))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Unit Cost USD (Confidential)</label>
                  <input type="number" step="0.01" value={unitCostUsd} onChange={(e) => setUnitCostUsd(Number(e.target.value))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button type="button" onClick={() => setShowPartyModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg hover:bg-blue-800">Register Party</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
