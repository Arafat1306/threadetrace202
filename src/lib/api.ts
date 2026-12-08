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
import { localBackend } from './localBackend';

export interface ApiContext {
  audience: AudienceRole;
  brandId?: string;
}

let useLocalFallback = false;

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

async function fetchWithFallback<T>(
  url: string,
  init: RequestInit | undefined,
  fallbackFn: () => Promise<T>
): Promise<T> {
  if (useLocalFallback) {
    return fallbackFn();
  }

  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    useLocalFallback = true;
    return fallbackFn();
  }

  const contentType = res.headers.get('content-type') || '';

  // If the server returned 404 without application/problem+json (or non-JSON HTML),
  // Express backend is not mounted (e.g. vite standalone / vite preview / static host).
  if (res.status === 404 && !contentType.includes('application/problem+json')) {
    useLocalFallback = true;
    return fallbackFn();
  }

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

  if (!contentType.includes('application/json')) {
    useLocalFallback = true;
    return fallbackFn();
  }

  return res.json() as Promise<T>;
}

export const api = {
  getHealth: () =>
    fetchWithFallback<{ status: string; dbOutageSimulated: boolean }>(
      '/api/health',
      undefined,
      () => localBackend.getHealth()
    ),

  setDbOutage: (ctx: ApiContext, down: boolean) =>
    fetchWithFallback<{ dbOutageSimulated: boolean }>(
      '/api/admin/db-outage',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify({ down }),
      },
      () => localBackend.setDbOutage(ctx, down)
    ),

  getDashboard: (ctx: ApiContext) =>
    fetchWithFallback<DashboardSummary>(
      '/api/dashboard',
      { headers: buildHeaders(ctx) },
      () => localBackend.getDashboard(ctx)
    ),

  getParties: (ctx: ApiContext) =>
    fetchWithFallback<{ items: Party[]; total: number }>(
      '/api/parties',
      { headers: buildHeaders(ctx) },
      () => localBackend.getParties(ctx)
    ),

  createParty: (ctx: ApiContext, payload: Omit<Party, 'id'>) =>
    fetchWithFallback<Party>(
      '/api/parties',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify(payload),
      },
      () => localBackend.createParty(ctx, payload as unknown as Record<string, unknown>)
    ),

  getLots: (ctx: ApiContext, params?: { q?: string; stage?: string; page?: number; pageSize?: number }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.stage) sp.set('stage', params.stage);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.pageSize) sp.set('pageSize', String(params.pageSize));
    return fetchWithFallback<{ items: Lot[]; events: LotEvent[]; page: number; pageSize: number; total: number }>(
      `/api/lots?${sp.toString()}`,
      { headers: buildHeaders(ctx) },
      () => localBackend.getLots(ctx, params)
    );
  },

  recordEvent: (ctx: ApiContext, payload: Record<string, unknown>) =>
    fetchWithFallback<{ status: string; event: LotEvent; createdLots: Lot[]; message: string }>(
      '/api/events',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify(payload),
      },
      () => localBackend.recordEvent(ctx, payload)
    ),

  traceLot: (ctx: ApiContext, lotId: string, direction: 'BACKWARD' | 'FORWARD' | 'BOTH') =>
    fetchWithFallback<TraceResult>(
      `/api/lots/${encodeURIComponent(lotId)}/trace?direction=${direction}`,
      { headers: buildHeaders(ctx) },
      () => localBackend.traceLot(ctx, lotId, direction)
    ),

  verifyLot: (ctx: ApiContext, lotId: string) =>
    fetchWithFallback<{
      lotCode: string;
      verified: boolean;
      checkedLots: number;
      details: { lotId: string; lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
    }>(
      `/api/lots/${encodeURIComponent(lotId)}/verify`,
      { headers: buildHeaders(ctx) },
      () => localBackend.verifyLot(ctx, lotId)
    ),

  getCertificates: (ctx: ApiContext) =>
    fetchWithFallback<{
      items: (Certificate & {
        validity: { valid: boolean; reason?: string; daysRemaining: number };
        targetLabel: string;
        brandId?: string;
      })[];
      total: number;
    }>(
      '/api/certificates',
      { headers: buildHeaders(ctx) },
      () => localBackend.getCertificates(ctx)
    ),

  createCertificate: (ctx: ApiContext, payload: Record<string, unknown>) =>
    fetchWithFallback<Certificate>(
      '/api/certificates',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify(payload),
      },
      () => localBackend.createCertificate(ctx, payload)
    ),

  toggleRevokeCertificate: (ctx: ApiContext, id: string) =>
    fetchWithFallback<Certificate>(
      `/api/certificates/${encodeURIComponent(id)}/toggle-revoke`,
      {
        method: 'POST',
        headers: buildHeaders(ctx),
      },
      () => localBackend.toggleRevokeCertificate(ctx, id)
    ),

  getPassports: (ctx: ApiContext) =>
    fetchWithFallback<{ items: Passport[]; total: number }>(
      '/api/passports',
      { headers: buildHeaders(ctx) },
      () => localBackend.getPassports(ctx)
    ),

  getPassportJson: (ctx: ApiContext, code: string, version?: number) => {
    const q = version ? `?v=${version}` : '';
    return fetchWithFallback<{
      code: string;
      currentVersion?: number;
      availableVersions?: { version: number; generatedAt: string }[];
      servedFromCache: boolean;
      cachedAt?: string;
      snapshot: PassportSnapshot;
    }>(
      `/api/passports/${encodeURIComponent(code)}/json${q}`,
      { headers: buildHeaders(ctx) },
      () => localBackend.getPassportJson(ctx, code, version)
    );
  },

  verifyPassport: (ctx: ApiContext, code: string) =>
    fetchWithFallback<{
      passportCode: string;
      verified: boolean;
      checkedLotsCount: number;
      totalEventsChecked: number;
      lotChains: { lotCode: string; verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string }[];
      verifiedAt: string;
    }>(
      `/api/passports/${encodeURIComponent(code)}/verify`,
      { headers: buildHeaders(ctx) },
      () => localBackend.verifyPassport(ctx, code)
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
    fetchWithFallback<Passport>(
      '/api/passports',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify(payload),
      },
      () => localBackend.publishPassport(ctx, payload)
    ),

  importCsv: (ctx: ApiContext, fileName: string, csvText: string) =>
    fetchWithFallback<ImportBatchResult>(
      '/api/imports/csv',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
        body: JSON.stringify({ fileName, csvText }),
      },
      () => localBackend.importCsv(ctx, fileName, csvText)
    ),

  getConfig: (ctx: ApiContext) =>
    fetchWithFallback<SystemConfig>(
      '/api/config',
      { headers: buildHeaders(ctx) },
      () => localBackend.getConfig()
    ),

  updateConfig: (ctx: ApiContext, patch: Partial<SystemConfig>) =>
    fetchWithFallback<SystemConfig>(
      '/api/config',
      {
        method: 'PUT',
        headers: buildHeaders(ctx),
        body: JSON.stringify(patch),
      },
      () => localBackend.updateConfig(ctx, patch)
    ),

  simulateTamper: (ctx: ApiContext) =>
    fetchWithFallback<{ tamperedEventId: string; lotId: string; message: string }>(
      '/api/admin/simulate-tamper',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
      },
      () => localBackend.simulateTamper(ctx)
    ),

  resetSeed: (ctx: ApiContext) =>
    fetchWithFallback<{ status: string }>(
      '/api/admin/reset-seed',
      {
        method: 'POST',
        headers: buildHeaders(ctx),
      },
      () => localBackend.resetSeed(ctx)
    ),
};
