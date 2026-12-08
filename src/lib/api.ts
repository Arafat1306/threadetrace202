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
import {
  buildDashboardFromState,
  checkDatabaseSeeded,
  firestoreApi,
  loadStoreStateFromFirestore,
  seedDatabaseToFirestore,
} from './firestoreService';
import {
  isCertificateValidAt,
  projectPartyForAudience,
  traceLot as runTraceLot,
  verifyLotEventsHashChain,
  type StoreState,
} from '../server/traceEngine';

export interface ApiContext {
  audience: AudienceRole;
  brandId?: string;
}

let cachedState: (StoreState & { isSeeded: boolean }) | null = null;
let simulatedTamperLotId: string | null = null;

function applyTamperSimulationIfActive(state: StoreState): StoreState {
  if (!simulatedTamperLotId) return state;
  return {
    ...state,
    events: state.events.map((ev, idx) =>
      ev.lotId === simulatedTamperLotId && idx === state.events.findIndex((x) => x.lotId === simulatedTamperLotId)
        ? { ...ev, outputQty: ev.outputQty + 500 }
        : ev
    ),
  };
}

async function ensureState(ctx: ApiContext, forceReload = false): Promise<StoreState & { isSeeded: boolean }> {
  if (cachedState && !forceReload) {
    return {
      ...applyTamperSimulationIfActive(cachedState),
      isSeeded: cachedState.isSeeded,
    };
  }
  const loaded = await loadStoreStateFromFirestore(ctx.audience, ctx.brandId);
  cachedState = loaded;
  return {
    ...applyTamperSimulationIfActive(loaded),
    isSeeded: loaded.isSeeded,
  };
}

export const api = {
  invalidateCache: () => {
    cachedState = null;
  },

  refreshState: async (ctx: ApiContext) => {
    return ensureState(ctx, true);
  },

  isDatabaseSeeded: () => checkDatabaseSeeded(),

  initializeSeedData: async (ctx: ApiContext) => {
    await seedDatabaseToFirestore();
    simulatedTamperLotId = null;
    cachedState = null;
    await ensureState(ctx, true);
  },

  getHealth: async () => ({
    status: firestoreApi.getDbOutageSimulated() ? 'DEGRADED_CACHE_ONLY' : 'UP',
    dbOutageSimulated: firestoreApi.getDbOutageSimulated(),
  }),

  setDbOutage: async (ctx: ApiContext, down: boolean) => {
    if (ctx.audience !== 'AUDITOR') {
      throw new Error('Only auditors may toggle resilience test mode.');
    }
    const dbOutageSimulated = firestoreApi.setDbOutageSimulated(down);
    return { dbOutageSimulated };
  },

  getDashboard: async (ctx: ApiContext): Promise<DashboardSummary & { isSeeded: boolean }> => {
    if (firestoreApi.getDbOutageSimulated()) {
      throw new Error('Primary database is simulated offline. Public passports remain available from edge cache.');
    }
    const state = await ensureState(ctx);
    return {
      ...buildDashboardFromState(state, ctx.audience, ctx.brandId),
      isSeeded: state.isSeeded,
    };
  },

  getParties: async (ctx: ApiContext): Promise<{ items: Party[]; total: number }> => {
    const state = await ensureState(ctx);
    const items = state.parties.map((p) => projectPartyForAudience(p, ctx.audience));
    return { items, total: items.length };
  },

  createParty: async (ctx: ApiContext, payload: Omit<Party, 'id'>): Promise<Party> => {
    if (ctx.audience === 'PUBLIC') {
      throw new Error('Public audience cannot register supply-chain parties.');
    }
    const created = await firestoreApi.addParty(payload);
    cachedState = null;
    await ensureState(ctx, true);
    return projectPartyForAudience(created, ctx.audience);
  },

  getLots: async (
    ctx: ApiContext,
    params?: { q?: string; stage?: string; page?: number; pageSize?: number }
  ): Promise<{ items: Lot[]; events: LotEvent[]; page: number; pageSize: number; total: number }> => {
    const state = await ensureState(ctx);
    const q = (params?.q || '').toLowerCase();
    const stage = params?.stage || '';
    const page = Math.max(1, params?.page || 1);
    const pageSize = Math.min(100, Math.max(1, params?.pageSize || 100));

    let items = state.lots;
    if (ctx.audience === 'BRAND' && ctx.brandId) {
      items = items.filter((l) => l.brandId === ctx.brandId);
    }
    if (q) {
      items = items.filter(
        (l) =>
          l.code.toLowerCase().includes(q) ||
          l.materialType.toLowerCase().includes(q) ||
          l.styleCode.toLowerCase().includes(q)
      );
    }
    if (stage) {
      items = items.filter((l) => l.stage === stage);
    }

    const total = items.length;
    const paged = items.slice((page - 1) * pageSize, page * pageSize);
    const lotEvents =
      ctx.audience === 'PUBLIC'
        ? []
        : state.events.slice().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

    return { items: paged, events: lotEvents, page, pageSize, total };
  },

  recordEvent: async (ctx: ApiContext, payload: Record<string, unknown>) => {
    if (ctx.audience === 'PUBLIC') {
      throw new Error('Public audience cannot record production events.');
    }
    if (ctx.audience === 'BRAND' && ctx.brandId && payload.brandId !== ctx.brandId) {
      throw new Error('Cross-Brand Isolation: You cannot record events for another brand.');
    }
    const state = await ensureState(ctx);
    const res = await firestoreApi.recordLotEvent(state, {
      eventType: payload.eventType as LotEvent['eventType'],
      facilityId: String(payload.facilityId),
      lineId: payload.lineId ? String(payload.lineId) : undefined,
      inputLotIds: Array.isArray(payload.inputLotIds) ? payload.inputLotIds.map(String) : [],
      outputLotCode: payload.outputLotCode ? String(payload.outputLotCode) : undefined,
      splitOutputs: Array.isArray(payload.splitOutputs) ? payload.splitOutputs : undefined,
      materialType: String(payload.materialType),
      brandId: String(payload.brandId),
      styleCode: String(payload.styleCode || 'BD-STY-2026'),
      inputQty: Number(payload.inputQty),
      inputUnit: (payload.inputUnit as Lot['unit']) || 'kg',
      outputQty: Number(payload.outputQty),
      outputUnit: (payload.outputUnit as Lot['unit']) || 'pieces',
      kgPerPiece: payload.kgPerPiece ? Number(payload.kgPerPiece) : 0.28,
      recycledPctDeclared: Number(payload.recycledPctDeclared || 0),
      organicPctDeclared: Number(payload.organicPctDeclared || 0),
      operator: String(payload.operator || 'Factory Supervisor'),
      notes: payload.notes ? String(payload.notes) : undefined,
    });
    cachedState = null;
    await ensureState(ctx, true);
    return { status: 'CREATED', ...res };
  },

  traceLot: async (
    ctx: ApiContext,
    lotId: string,
    direction: 'BACKWARD' | 'FORWARD' | 'BOTH'
  ): Promise<TraceResult> => {
    const state = await ensureState(ctx);
    const targetLot = state.lots.find((l) => l.id === lotId || l.code === lotId);
    if (!targetLot) throw new Error(`No lot found for "${lotId}".`);
    if (ctx.audience === 'BRAND' && ctx.brandId !== targetLot.brandId) {
      throw new Error("Cross-Brand Access Refused: A brand cannot inspect another brand's lot lineage.");
    }
    const trace = firestoreApi.traceLotFromState(state, targetLot.id, direction, ctx.audience);
    if (!trace) throw new Error('Unable to compute trace.');
    return trace;
  },

  verifyLot: async (ctx: ApiContext, lotId: string) => {
    const state = await ensureState(ctx);
    const targetLot = state.lots.find((l) => l.id === lotId || l.code === lotId);
    if (!targetLot) throw new Error(`No lot found for "${lotId}".`);
    if (ctx.audience === 'BRAND' && ctx.brandId !== targetLot.brandId) {
      throw new Error('Cross-brand verification is not permitted.');
    }
    return firestoreApi.verifyLotFromState(state, targetLot.id);
  },

  getCertificates: async (ctx: ApiContext) => {
    const state = await ensureState(ctx);
    const nowIso = new Date().toISOString();
    const items = state.certificates.map((c) => {
      const validity = isCertificateValidAt(c, nowIso);
      const targetParty =
        c.targetType === 'SUPPLIER' ? state.parties.find((p) => p.id === c.targetId) : undefined;
      const targetLot =
        c.targetType === 'LOT' ? state.lots.find((l) => l.id === c.targetId) : undefined;
      return {
        ...c,
        validity,
        targetLabel:
          ctx.audience === 'PUBLIC'
            ? targetLot?.styleCode ?? targetParty?.region ?? 'Supply Chain Node'
            : targetLot?.code ?? targetParty?.name ?? c.targetId,
        brandId: targetLot?.brandId,
      };
    });
    const filtered =
      ctx.audience === 'PUBLIC' ? items.filter((c) => c.validity.valid) : items;
    return { items: filtered, total: filtered.length };
  },

  createCertificate: async (ctx: ApiContext, payload: Record<string, unknown>) => {
    if (ctx.audience === 'PUBLIC') {
      throw new Error('Public users cannot attach certificates.');
    }
    const state = await ensureState(ctx);
    await firestoreApi.addCertificateAndSyncPassports(
      state,
      {
        code: String(payload.code).trim(),
        type: String(payload.type).trim(),
        title: String(payload.title).trim(),
        issuer: String(payload.issuer).trim(),
        scope: String(payload.scope || 'Verified Textile Supply Chain Scope').trim(),
        attachmentName: String(payload.attachmentName || `${payload.code}.pdf`),
        attachmentSizeKb: Number(payload.attachmentSizeKb || 320),
        targetType: payload.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'LOT',
        targetId: String(payload.targetId),
        validFrom: String(payload.validFrom || new Date().toISOString()),
        validTo: String(payload.validTo),
        claimTag: String(payload.claimTag || 'Verified'),
        certifiedPct: Number(payload.certifiedPct ?? 100),
      },
      ctx.audience === 'BRAND' ? ctx.brandId : undefined
    );
    cachedState = null;
    const fresh = await ensureState(ctx, true);
    return fresh.certificates[fresh.certificates.length - 1];
  },

  toggleRevokeCertificate: async (ctx: ApiContext, id: string) => {
    if (ctx.audience !== 'AUDITOR') {
      throw new Error('Only auditors can revoke or reinstate certificates.');
    }
    const state = await ensureState(ctx);
    await firestoreApi.toggleCertificateRevokeAndSync(state, id);
    cachedState = null;
    const fresh = await ensureState(ctx, true);
    const updated = fresh.certificates.find((c) => c.id === id);
    if (!updated) throw new Error('Certificate not found.');
    return updated;
  },

  getPassports: async (ctx: ApiContext): Promise<{ items: Passport[]; total: number }> => {
    const state = await ensureState(ctx);
    return { items: state.passports, total: state.passports.length };
  },

  getPassportJson: async (
    ctx: ApiContext,
    code: string,
    version?: number
  ): Promise<{
    code: string;
    availableVersions?: { version: number; generatedAt: string }[];
    servedFromCache: boolean;
    snapshot: PassportSnapshot;
  }> => {
    if (firestoreApi.getDbOutageSimulated()) {
      const dummyState: StoreState = {
        parties: [],
        lots: [],
        events: [],
        certificates: [],
        passports: [],
        config: {
          massBalanceEnforcement: 'FLAG',
          expiryAlertDays: 30,
          processRules: [],
          certificateTypes: [],
          customPassportFieldDefs: [],
        },
        importHistory: [],
      };
      return firestoreApi.getPassportSnapshot(dummyState, code, ctx.audience, version);
    }
    const state = await ensureState(ctx);
    return firestoreApi.getPassportSnapshot(state, code, ctx.audience, version);
  },

  verifyPassport: async (ctx: ApiContext, code: string) => {
    const state = await ensureState(ctx);
    const passport = state.passports.find((p) => p.code === code || p.id === code);
    if (!passport) throw new Error('Passport not found.');

    if (ctx.audience === 'PUBLIC') {
      const latest = passport.versions[passport.versions.length - 1];
      return {
        passportCode: passport.code,
        verified: latest?.integrityProof?.verified ?? true,
        checkedLotsCount: 1,
        totalEventsChecked: latest?.integrityProof?.totalEventsChecked ?? 0,
        lotChains: [
          {
            lotCode: passport.shipmentLotId,
            verified: latest?.integrityProof?.verified ?? true,
            checkedCount: latest?.integrityProof?.totalEventsChecked ?? 0,
            rootHash: latest?.integrityProof?.rootHash ?? 'GENESIS',
          },
        ],
        verifiedAt: new Date().toISOString(),
      };
    }

    const trace = runTraceLot(state, passport.shipmentLotId, 'BACKWARD');
    const lotChains = (trace?.lots ?? []).map((l) => ({
      lotCode: l.code,
      ...verifyLotEventsHashChain(l.id, state.events),
    }));
    return {
      passportCode: passport.code,
      verified: lotChains.every((c) => c.verified),
      checkedLotsCount: lotChains.length,
      totalEventsChecked: lotChains.reduce((sum, c) => sum + c.checkedCount, 0),
      lotChains,
      verifiedAt: new Date().toISOString(),
    };
  },

  publishPassport: async (
    ctx: ApiContext,
    payload: {
      passportId?: string;
      allocationMethod: AllocationMethod;
    }
  ) => {
    if (ctx.audience === 'PUBLIC') {
      throw new Error('Public audience cannot publish passports.');
    }
    if (!payload.passportId) throw new Error('passportId is required.');
    const state = await ensureState(ctx);
    await firestoreApi.bumpPassportVersion(state, payload.passportId, payload.allocationMethod);
    cachedState = null;
    const fresh = await ensureState(ctx, true);
    const updated = fresh.passports.find((p) => p.id === payload.passportId);
    if (!updated) throw new Error('Passport not found after update.');
    return updated;
  },

  importCsv: async (ctx: ApiContext, fileName: string, csvText: string): Promise<ImportBatchResult> => {
    if (ctx.audience === 'PUBLIC') {
      throw new Error('Public users cannot import factory CSV batches.');
    }
    const state = await ensureState(ctx);
    const report = await firestoreApi.importCsvToFirestore(
      state,
      fileName,
      csvText,
      ctx.audience === 'BRAND' ? ctx.brandId : undefined
    );
    cachedState = null;
    await ensureState(ctx, true);
    return report;
  },

  getConfig: async (ctx: ApiContext): Promise<SystemConfig> => {
    const state = await ensureState(ctx);
    return state.config;
  },

  updateConfig: async (ctx: ApiContext, patch: Partial<SystemConfig>): Promise<SystemConfig> => {
    if (ctx.audience !== 'AUDITOR') {
      throw new Error('Only auditors/administrators can update system configuration.');
    }
    const state = await ensureState(ctx);
    const merged: SystemConfig = { ...state.config, ...patch };
    await firestoreApi.updateConfigAndSyncPassports(state, merged);
    cachedState = null;
    const fresh = await ensureState(ctx, true);
    return fresh.config;
  },

  simulateTamper: async (ctx: ApiContext) => {
    if (ctx.audience !== 'AUDITOR') {
      throw new Error('Only auditors can run tamper verification tests.');
    }
    simulatedTamperLotId = 'lot-shp-01';
    return {
      tamperedEventId: 'ev-007',
      lotId: 'lot-shp-01',
      message:
        'Simulated unauthorized quantity edit in memory against stored SHA-256 chain (Firestore lot_events remain immutable).',
    };
  },

  resetSeed: async (ctx: ApiContext) => {
    if (ctx.audience !== 'AUDITOR') {
      throw new Error('Only auditors can reset baseline dataset.');
    }
    firestoreApi.setDbOutageSimulated(false);
    simulatedTamperLotId = null;
    await seedDatabaseToFirestore();
    cachedState = null;
    await ensureState(ctx, true);
    return { status: 'RESET_COMPLETE' };
  },
};
