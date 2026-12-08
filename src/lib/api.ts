import type {
  AllocationMethod,
  AudienceRole,
  Certificate,
  DashboardSummary,
  ImportBatchResult,
  Lot,
  LotEvent,
  Passport,
  PassportSnapshot,
  Party,
  SystemConfig,
  TraceResult,
} from '../shared/types';

export interface ApiContext {
  audience: AudienceRole;
  brandId?: string;
}

function buildHeaders(ctx: ApiContext, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-audience': ctx.audience,
    ...extra,
  };
  if (ctx.audience === 'BRAND' && ctx.brandId) {
    headers['x-brand-id'] = ctx.brandId;
  }
  return headers;
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      message = err.detail || err.title || err.message || message;
    } catch {
      // ignore json parse error
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getHealth: () => fetch('/api/health').then((r) => handleResponse<{ status: string; dbOutageSimulated: boolean }>(r)),

  setDbOutage: (ctx: ApiContext, down: boolean) =>
    fetch('/api/admin/db-outage', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify({ down }),
    }).then((r) => handleResponse<{ dbOutageSimulated: boolean }>(r)),

  getDashboard: (ctx: ApiContext) =>
    fetch('/api/dashboard', { headers: buildHeaders(ctx) }).then((r) => handleResponse<DashboardSummary>(r)),

  getParties: (ctx: ApiContext) =>
    fetch('/api/parties', { headers: buildHeaders(ctx) }).then((r) =>
      handleResponse<{ items: Party[]; total: number }>(r)
    ),

  createParty: (ctx: ApiContext, payload: Omit<Party, 'id'>) =>
    fetch('/api/parties', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify(payload),
    }).then((r) => handleResponse<Party>(r)),

  getLots: (ctx: ApiContext, params?: { q?: string; stage?: string; page?: number; pageSize?: number }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.stage) sp.set('stage', params.stage);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize));
    return fetch(`/api/lots?${sp.toString()}`, { headers: buildHeaders(ctx) }).then((r) =>
      handleResponse<{ items: Lot[]; events: LotEvent[]; page: number; pageSize: number; total: number }>(r)
    );
  },

  recordEvent: (ctx: ApiContext, payload: Record<string, unknown>) =>
    fetch('/api/events', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify(payload),
    }).then((r) =>
      handleResponse<{ status: string; event: LotEvent; createdLots: Lot[]; message: string }>(r)
    ),

  traceLot: (ctx: ApiContext, lotId: string, direction: 'BACKWARD' | 'FORWARD' | 'BOTH') =>
    fetch(`/api/lots/${encodeURIComponent(lotId)}/trace?direction=${direction}`, {
      headers: buildHeaders(ctx),
    }).then((r) => handleResponse<TraceResult>(r)),

  verifyLot: (ctx: ApiContext, lotId: string) =>
    fetch(`/api/lots/${encodeURIComponent(lotId)}/verify`, {
      headers: buildHeaders(ctx),
    }).then((r) =>
      handleResponse<{
        lotCode: string;
        verified: boolean;
        checkedLots: number;
        details: { lotId: string; lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
      }>(r)
    ),

  getCertificates: (ctx: ApiContext) =>
    fetch('/api/certificates', { headers: buildHeaders(ctx) }).then((r) =>
      handleResponse<{
        items: (Certificate & {
          validity: { valid: boolean; reason?: string; daysRemaining: number };
          targetLabel: string;
          brandId?: string;
        })[];
        total: number;
      }>(r)
    ),

  createCertificate: (ctx: ApiContext, payload: Record<string, unknown>) =>
    fetch('/api/certificates', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify(payload),
    }).then((r) => handleResponse<Certificate>(r)),

  toggleRevokeCertificate: (ctx: ApiContext, id: string) =>
    fetch(`/api/certificates/${encodeURIComponent(id)}/toggle-revoke`, {
      method: 'POST',
      headers: buildHeaders(ctx),
    }).then((r) => handleResponse<Certificate>(r)),

  getPassports: (ctx: ApiContext) =>
    fetch('/api/passports', { headers: buildHeaders(ctx) }).then((r) =>
      handleResponse<{ items: Passport[]; total: number }>(r)
    ),

  getPassportJson: (ctx: ApiContext, code: string, version?: number) => {
    const q = version ? `?v=${version}` : '';
    return fetch(`/api/passports/${encodeURIComponent(code)}/json${q}`, {
      headers: buildHeaders(ctx),
    }).then((r) =>
      handleResponse<{
        code: string;
        currentVersion?: number;
        availableVersions?: { version: number; generatedAt: string }[];
        servedFromCache: boolean;
        cachedAt?: string;
        snapshot: PassportSnapshot;
      }>(r)
    );
  },

  verifyPassport: (ctx: ApiContext, code: string) =>
    fetch(`/api/passports/${encodeURIComponent(code)}/verify`, {
      headers: buildHeaders(ctx),
    }).then((r) =>
      handleResponse<{
        passportCode: string;
        verified: boolean;
        checkedLotsCount: number;
        totalEventsChecked: number;
        lotChains: { lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
        verifiedAt: string;
      }>(r)
    ),

  publishPassport: (
    ctx: ApiContext,
    payload: {
      passportId?: string;
      styleCode?: string;
      styleName?: string;
      shipmentLotId?: string;
      brandId?: string;
      buyerRegion?: string;
      allocationMethod: AllocationMethod;
    }
  ) =>
    fetch('/api/passports', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify(payload),
    }).then((r) => handleResponse<Passport>(r)),

  importCsv: (ctx: ApiContext, fileName: string, csvText: string) =>
    fetch('/api/imports/csv', {
      method: 'POST',
      headers: buildHeaders(ctx),
      body: JSON.stringify({ fileName, csvText }),
    }).then((r) => handleResponse<ImportBatchResult>(r)),

  getConfig: (ctx: ApiContext) =>
    fetch('/api/config', { headers: buildHeaders(ctx) }).then((r) => handleResponse<SystemConfig>(r)),

  updateConfig: (ctx: ApiContext, patch: Partial<SystemConfig>) =>
    fetch('/api/config', {
      method: 'PUT',
      headers: buildHeaders(ctx),
      body: JSON.stringify(patch),
    }).then((r) => handleResponse<SystemConfig>(r)),

  simulateTamper: (ctx: ApiContext) =>
    fetch('/api/admin/simulate-tamper', {
      method: 'POST',
      headers: buildHeaders(ctx),
    }).then((r) => handleResponse<{ tamperedEventId: string; lotId: string; message: string }>(r)),

  resetSeed: (ctx: ApiContext) =>
    fetch('/api/admin/reset-seed', {
      method: 'POST',
      headers: buildHeaders(ctx),
    }).then((r) => handleResponse<{ status: string }>(r)),
};
