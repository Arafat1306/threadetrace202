import { useState } from 'react';
import { CheckCircle2, FileSpreadsheet, ShieldAlert, Upload } from 'lucide-react';
import { api, type ApiContext } from '../lib/api';
import type { ImportBatchResult } from '../shared/types';

const SAMPLE_CSV = `lotCode,parentLotCode,eventType,facilityCode,materialType,styleCode,brandCode,inputQty,inputUnit,outputQty,outputUnit,operator
LOT-SEW-2026-810,LOT-CUT-2026-041B,SEW,FAC-DAP,Sewn Organic Overshirts XL-XXL,NT-OXF-2026,BRD-NT,1750,pieces,1715,pieces,F. Begum
LOT-PCK-2026-811,LOT-SEW-2026-810,PACK,FAC-DAP,Packed Export Cartons XL-XXL,NT-OXF-2026,BRD-NT,1715,pieces,1710,pieces,R. Karim
LOT-BAD-ORPHAN,,SEW,FAC-DAP,Unlinked Sewing Bundle,NT-OXF-2026,BRD-NT,300,pieces,295,pieces,M. Ali
LOT-BAD-FAC,LOT-CUT-2026-041B,SEW,UNKNOWN-MIL,Invalid Facility Test,NT-OXF-2026,BRD-NT,200,pieces,195,pieces,M. Ali
LOT-BAD-QTY,LOT-CUT-2026-041B,CUT,FAC-DAP,Negative Output Test,NT-OXF-2026,BRD-NT,500,kg,-40,pieces,K. Hossain`;

interface BulkImportViewProps {
  ctx: ApiContext;
  history: ImportBatchResult[];
  onRefresh: () => void;
}

export function BulkImportView({ ctx, history, onRefresh }: BulkImportViewProps) {
  const [fileName, setFileName] = useState('factory_daily_cutting_packing.csv');
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [latestResult, setLatestResult] = useState<ImportBatchResult | null>(history[0] ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleRunImport = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.importCsv(ctx, fileName, csvText);
      setLatestResult(res);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setLoading(false);
    }
  };

  if (ctx.audience === 'PUBLIC') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-600">
        Factory CSV bulk import is restricted to Brand and Auditor workspaces.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900">
              Factory Daily CSV Bulk Import
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Validate cutting reports and packing lists row by row; valid events hash-chain immediately while rejected rows return explicit reasons.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap">
              <Upload className="w-3.5 h-3.5" />
              Upload CSV File
              <input type="file" accept=".csv,text/csv" onChange={handleFileUpload} className="hidden" />
            </label>
            <button
              type="button"
              onClick={() => {
                setFileName('factory_daily_cutting_packing.csv');
                setCsvText(SAMPLE_CSV);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              Load Sample Batch
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3">
          <div className="flex items-center gap-3 text-xs">
            <label htmlFor="csv-filename" className="font-medium text-slate-700">Batch Filename</label>
            <input
              id="csv-filename"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-md font-mono text-xs w-72"
            />
          </div>
          <textarea
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            rows={7}
            className="w-full p-3 border border-slate-300 rounded-lg font-mono text-xs text-slate-800 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            aria-label="CSV rows input"
          />
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between pt-2">
          <span className="text-[11px] font-mono text-slate-500">
            Columns: lotCode, parentLotCode, eventType, facilityCode, materialType, styleCode, brandCode, inputQty, inputUnit, outputQty, outputUnit, operator
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={handleRunImport}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            {loading ? 'Validating & Importing…' : 'Validate & Import CSV'}
          </button>
        </div>
      </div>

      {/* Validation Report */}
      {latestResult && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-slate-500" />
              <h3 className="text-sm font-display font-semibold text-slate-900">
                Import Validation Report: {latestResult.fileName}
              </h3>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              {latestResult.importedCount} imported · {latestResult.rejectedCount} rejected · {latestResult.totalRows} total
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Row #</th>
                  <th className="py-2.5 px-4">Lot Code</th>
                  <th className="py-2.5 px-4">Event</th>
                  <th className="py-2.5 px-4">Result</th>
                  <th className="py-2.5 px-4">Details / Rejection Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {latestResult.rows.map((r) => (
                  <tr key={`${r.rowNumber}-${r.lotCode}`} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">{r.rowNumber}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-900">{r.lotCode}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-700">{r.eventType}</td>
                    <td className="py-2.5 px-4">
                      {r.status === 'IMPORTED' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Imported
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-red-700">
                          <ShieldAlert className="w-3.5 h-3.5" /> Rejected
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {r.reason ? r.reason : <span className="font-mono text-slate-500">Created event {r.createdEventId}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
