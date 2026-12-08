import { useEffect, useState } from 'react';
import { Plus, RotateCcw, Save, ServerOff, ShieldAlert } from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { MassBalanceEnforcement, SystemConfig } from '../shared/types';

interface ConfigViewProps {
  ctx: ApiContext;
  config: SystemConfig | null;
  dbOutageSimulated: boolean;
  onRefresh: () => void;
}

export function ConfigView({ ctx, config, dbOutageSimulated, onRefresh }: ConfigViewProps) {
  const [localConfig, setLocalConfig] = useState<SystemConfig | null>(config);

  useEffect(() => {
    setLocalConfig(config);
  }, [config]);
  const [newCertCode, setNewCertCode] = useState('FAIR_TRADE_TEXTILE');
  const [newCertLabel, setNewCertLabel] = useState('Fairtrade Textile Standard');
  const [newCertClaim, setNewCertClaim] = useState('Fairtrade Certified');
  const [newFieldKey, setNewFieldKey] = useState('customsHsCode');
  const [newFieldLabel, setNewFieldLabel] = useState('EU Customs HS Code');
  const [newFieldDefault, setNewFieldDefault] = useState('6205.20.00');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!localConfig) return null;

  const isAuditor = ctx.audience === 'AUDITOR';

  const handleSaveConfig = async () => {
    setError(null);
    setStatusMessage(null);
    try {
      await api.updateConfig(ctx, localConfig);
      setStatusMessage('Configuration saved and all Digital Product Passports recalculated without code changes.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update configuration.');
    }
  };

  const handleAddCertificateType = () => {
    if (!newCertCode.trim() || !newCertLabel.trim()) return;
    setLocalConfig({
      ...localConfig,
      certificateTypes: [
        ...localConfig.certificateTypes,
        {
          code: newCertCode.trim().toUpperCase(),
          label: newCertLabel.trim(),
          claimTag: newCertClaim.trim() || newCertLabel.trim(),
          defaultValidityDays: 365,
        },
      ],
    });
    setNewCertCode('');
    setNewCertLabel('');
    setNewCertClaim('');
  };

  const handleAddPassportField = () => {
    if (!newFieldKey.trim() || !newFieldLabel.trim()) return;
    setLocalConfig({
      ...localConfig,
      customPassportFieldDefs: [
        ...localConfig.customPassportFieldDefs,
        {
          key: newFieldKey.trim(),
          label: newFieldLabel.trim(),
          defaultValue: newFieldDefault.trim() || '—',
        },
      ],
    });
    setNewFieldKey('');
    setNewFieldLabel('');
    setNewFieldDefault('');
  };

  const handleSimulateTamper = async () => {
    setError(null);
    try {
      const res = await api.simulateTamper(ctx);
      setStatusMessage(`${res.message} Verify LOT-SHP-2026-401 or check Overview to see tamper detection.`);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tamper simulation failed.');
    }
  };

  const handleToggleDbOutage = async () => {
    setError(null);
    try {
      const res = await api.setDbOutage(ctx, !dbOutageSimulated);
      setStatusMessage(
        res.dbOutageSimulated
          ? 'Database outage simulated. Public Passports continue serving from cache.'
          : 'Primary database connectivity restored.'
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Outage toggle failed.');
    }
  };

  const handleResetSeed = async () => {
    setError(null);
    try {
      await api.resetSeed(ctx);
      setStatusMessage('Baseline dataset and cryptographic chains restored.');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.');
    }
  };

  return (
    <div className="space-y-6">
      {!isAuditor && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-xs text-amber-900">
          Switch the Audience Selector in the workspace bar to <strong>Auditor</strong> to modify rules, emission factors, or run integrity diagnostics.
        </div>
      )}

      {statusMessage && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 text-xs text-emerald-900">
          {statusMessage}
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-900">
          {error}
        </div>
      )}

      {/* Process Loss Limits & Emission Factors (QA5) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900">
              Process Loss Caps & Emission Factors
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Update allowed process loss percentages and water/energy/CO2e emission factors via configuration alone
            </p>
          </div>
          <div className="flex items-center gap-3">
            <select
              aria-label="Mass balance enforcement mode"
              disabled={!isAuditor}
              value={localConfig.massBalanceEnforcement}
              onChange={(e) =>
                setLocalConfig({
                  ...localConfig,
                  massBalanceEnforcement: e.target.value as MassBalanceEnforcement,
                })
              }
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="FLAG">Enforcement: Flag Violations</option>
              <option value="BLOCK">Enforcement: Block Events</option>
            </select>
            <button
              type="button"
              disabled={!isAuditor}
              onClick={handleSaveConfig}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" /> Save & Recalculate Passports
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4">Step</th>
                <th className="py-2.5 px-4">Display Label</th>
                <th className="py-2.5 px-4 text-right">Max Loss %</th>
                <th className="py-2.5 px-4 text-right">Water (L/kg)</th>
                <th className="py-2.5 px-4 text-right">Energy (kWh/kg)</th>
                <th className="py-2.5 px-4 text-right">CO2e (kg/kg)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {localConfig.processRules.map((rule, idx) => (
                <tr key={rule.eventType}>
                  <td className="py-2 px-4 font-mono font-medium text-slate-900">{rule.eventType}</td>
                  <td className="py-2 px-4 text-slate-700">{rule.label}</td>
                  <td className="py-2 px-4 text-right">
                    <input
                      type="number"
                      step="0.5"
                      disabled={!isAuditor}
                      value={rule.maxLossPct}
                      onChange={(e) => {
                        const next = [...localConfig.processRules];
                        next[idx] = { ...rule, maxLossPct: Number(e.target.value) };
                        setLocalConfig({ ...localConfig, processRules: next });
                      }}
                      className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </td>
                  <td className="py-2 px-4 text-right">
                    <input
                      type="number"
                      step="0.5"
                      disabled={!isAuditor}
                      value={rule.waterLPerKg}
                      onChange={(e) => {
                        const next = [...localConfig.processRules];
                        next[idx] = { ...rule, waterLPerKg: Number(e.target.value) };
                        setLocalConfig({ ...localConfig, processRules: next });
                      }}
                      className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </td>
                  <td className="py-2 px-4 text-right">
                    <input
                      type="number"
                      step="0.1"
                      disabled={!isAuditor}
                      value={rule.energyKwhPerKg}
                      onChange={(e) => {
                        const next = [...localConfig.processRules];
                        next[idx] = { ...rule, energyKwhPerKg: Number(e.target.value) };
                        setLocalConfig({ ...localConfig, processRules: next });
                      }}
                      className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </td>
                  <td className="py-2 px-4 text-right">
                    <input
                      type="number"
                      step="0.05"
                      disabled={!isAuditor}
                      value={rule.co2eKgPerKg}
                      onChange={(e) => {
                        const next = [...localConfig.processRules];
                        next[idx] = { ...rule, co2eKgPerKg: Number(e.target.value) };
                        setLocalConfig({ ...localConfig, processRules: next });
                      }}
                      className="w-20 px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Dynamic Certificate Types & Passport Fields */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h3 className="text-sm font-display font-semibold text-slate-900">
            Configured Certificate Types
          </h3>
          <div className="divide-y divide-slate-100 text-xs">
            {localConfig.certificateTypes.map((ct) => (
              <div key={ct.code} className="py-2 flex items-center justify-between">
                <div>
                  <span className="font-mono font-medium text-slate-900">{ct.code}</span>
                  <span className="text-slate-500 ml-2">{ct.label}</span>
                </div>
                <span className="text-slate-600">{ct.claimTag}</span>
              </div>
            ))}
          </div>
          <div className="pt-3 border-t border-slate-200 grid grid-cols-3 gap-2 text-xs">
            <input
              value={newCertCode}
              onChange={(e) => setNewCertCode(e.target.value)}
              placeholder="Code"
              disabled={!isAuditor}
              className="px-2.5 py-1.5 border border-slate-300 rounded font-mono"
            />
            <input
              value={newCertLabel}
              onChange={(e) => setNewCertLabel(e.target.value)}
              placeholder="Label"
              disabled={!isAuditor}
              className="px-2.5 py-1.5 border border-slate-300 rounded"
            />
            <div className="flex gap-1">
              <input
                value={newCertClaim}
                onChange={(e) => setNewCertClaim(e.target.value)}
                placeholder="Claim Tag"
                disabled={!isAuditor}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
              <button
                type="button"
                disabled={!isAuditor}
                onClick={handleAddCertificateType}
                className="px-2.5 py-1.5 bg-slate-900 text-white rounded hover:bg-slate-800 disabled:opacity-50"
                aria-label="Add certificate type"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h3 className="text-sm font-display font-semibold text-slate-900">
            Dynamic Digital Product Passport Fields
          </h3>
          <div className="divide-y divide-slate-100 text-xs">
            {localConfig.customPassportFieldDefs.map((f) => (
              <div key={f.key} className="py-2 flex items-center justify-between">
                <div>
                  <span className="font-medium text-slate-900">{f.label}</span>
                  <span className="font-mono text-slate-400 ml-2">({f.key})</span>
                </div>
                <span className="text-slate-600">{f.defaultValue}</span>
              </div>
            ))}
          </div>
          <div className="pt-3 border-t border-slate-200 grid grid-cols-3 gap-2 text-xs">
            <input
              value={newFieldKey}
              onChange={(e) => setNewFieldKey(e.target.value)}
              placeholder="Field Key"
              disabled={!isAuditor}
              className="px-2.5 py-1.5 border border-slate-300 rounded font-mono"
            />
            <input
              value={newFieldLabel}
              onChange={(e) => setNewFieldLabel(e.target.value)}
              placeholder="Display Label"
              disabled={!isAuditor}
              className="px-2.5 py-1.5 border border-slate-300 rounded"
            />
            <div className="flex gap-1">
              <input
                value={newFieldDefault}
                onChange={(e) => setNewFieldDefault(e.target.value)}
                placeholder="Default Value"
                disabled={!isAuditor}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
              <button
                type="button"
                disabled={!isAuditor}
                onClick={handleAddPassportField}
                className="px-2.5 py-1.5 bg-slate-900 text-white rounded hover:bg-slate-800 disabled:opacity-50"
                aria-label="Add passport field"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Integrity & Resilience Verification Controls (FR10 / QA4) */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <h3 className="text-sm font-display font-semibold text-slate-900">
          Auditor Resilience & Integrity Verification Controls
        </h3>
        <p className="text-xs text-slate-500 mt-1">
          Test SHA-256 tamper detection (FR10) and cached public passport delivery during simulated database outage (QA4).
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={!isAuditor}
            onClick={handleSimulateTamper}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50"
          >
            <ShieldAlert className="w-3.5 h-3.5" /> Simulate Event Tampering
          </button>
          <button
            type="button"
            disabled={!isAuditor}
            onClick={handleToggleDbOutage}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-50"
          >
            <ServerOff className="w-3.5 h-3.5" />
            {dbOutageSimulated ? 'Restore Primary Database' : 'Simulate Database Outage (Cache Mode)'}
          </button>
          <button
            type="button"
            disabled={!isAuditor}
            onClick={handleResetSeed}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset Baseline Dataset
          </button>
        </div>
      </section>
    </div>
  );
}
