import { createStoreService } from '../shared/storeCore';
import type {
  AllocationMethod,
  AudienceRole,
  EventType,
  LotUnit,
  PartyType,
} from '../shared/types';
import {
  auditSupplyChain,
  isCertificateValidAt,
  projectPartyForAudience,
  projectPassportSnapshotForAudience,
  projectTraceForAudience,
  traceLot,
  verifyLotEventsHashChain,
  type StoreState,
} from '../server/traceEngine';

const STORAGE_KEY = 'threadtrace_local_store_v1';
let simulateDbOutage = false;

const localStore = createStoreService({
  load: () => {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoreState) : null;
  },
  save: (state) => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  },
});

export interface LocalCtx {
  audience: AudienceRole;
  brandId?: string;
}

function assertNotPublic(ctx: LocalCtx, msg: string) {
  if (ctx.audience === 'PUBLIC') throw new Error(msg);
}

function assertAuditor(ctx: LocalCtx, msg: string) {
  if (ctx.audience !== 'AUDITOR') throw new Error(msg);
}

export const localBackend = {
  getHealth: async () => ({
    status: simulateDbOutage ? 'DEGRADED_CACHE_ONLY' : 'UP',
    dbOutageSimulated: simulateDbOutage,
  }),

  setDbOutage: async (ctx: LocalCtx, down: boolean) => {
    assertAuditor(ctx, 'Only auditors may toggle resilience test mode.');
    simulateDbOutage = Boolean(down);
    return { dbOutageSimulated: simulateDbOutage };
  },

  getDashboard: async (ctx: LocalCtx) => {
    if (simulateDbOutage) {
      throw new Error('Primary store is simulated offline. Public passports remain available from edge cache.');
    }
    const state = localStore.getStore();
    const nowIso = new Date().toISOString();
    const scopedLots =
      ctx.audience === 'BRAND' && ctx.brandId
        ? state.lots.filter((l) => l.brandId === ctx.brandId)
        : state.lots;
    const scopedLotIds = new Set(scopedLots.map((l) => l.id));
    const scopedEvents =
      ctx.audience === 'BRAND' && ctx.brandId
        ? state.events.filter((e) => scopedLotIds.has(e.lotId))
        : state.events;
    const scopedPassports =
      ctx.audience === 'BRAND' && ctx.brandId
        ? state.passports.filter((p) => p.brandId === ctx.brandId)
        : state.passports;

    const allIssues = auditSupplyChain(state, nowIso);
    const issues =
      ctx.audience === 'PUBLIC'
        ? []
        : ctx.audience === 'BRAND' && ctx.brandId
          ? allIssues.filter((i) => !i.brandId || i.brandId === ctx.brandId)
          : allIssues;

    let activeCertificates = 0;
    let expiringSoonCount = 0;
    let expiredCount = 0;
    for (const c of state.certificates) {
      const v = isCertificateValidAt(c, nowIso);
      if (v.valid) {
        activeCertificates++;
        if (v.daysRemaining <= state.config.expiryAlertDays) expiringSoonCount++;
      } else {
        expiredCount++;
      }
    }

    let verifiedLots = 0;
    for (const l of scopedLots) {
      if (verifyLotEventsHashChain(l.id, state.events).verified) verifiedLots++;
    }
    const hashChainVerifiedPct =
      scopedLots.length > 0 ? Math.round((verifiedLots / scopedLots.length) * 100) : 100;

    return {
      totalLots: scopedLots.length,
      totalEvents: scopedEvents.length,
      totalPassports: scopedPassports.length,
      activeCertificates,
      expiringSoonCount,
      expiredCount,
      criticalIssuesCount: issues.filter((i) => i.severity === 'CRITICAL').length,
      hashChainVerifiedPct,
      issues,
      recentImports: ctx.audience === 'PUBLIC' ? [] : state.importHistory.slice(0, 5),
    };
  },

  getParties: async (ctx: LocalCtx) => {
    const state = localStore.getStore();
    const items = state.parties.map((p) => projectPartyForAudience(p, ctx.audience));
    return { items, total: items.length };
  },

  createParty: async (ctx: LocalCtx, payload: Record<string, unknown>) => {
    assertNotPublic(ctx, 'Public audience cannot register supply-chain parties.');
    const party = localStore.addParty({
      code: String(payload.code || '').trim(),
      name: String(payload.name || '').trim(),
      type: payload.type as PartyType,
      country: String(payload.country || 'Bangladesh').trim(),
      region: String(payload.region || '').trim(),
      exactAddress: payload.exactAddress ? String(payload.exactAddress).trim() : undefined,
      workerCount: payload.workerCount ? Number(payload.workerCount) : undefined,
      unitCostUsd: payload.unitCostUsd ? Number(payload.unitCostUsd) : undefined,
      contactEmail: payload.contactEmail ? String(payload.contactEmail).trim() : undefined,
    });
    return projectPartyForAudience(party, ctx.audience);
  },

  getLots: async (
    ctx: LocalCtx,
    params?: { q?: string; stage?: string; page?: number; pageSize?: number }
  ) => {
    const state = localStore.getStore();
    const q = (params?.q || '').toLowerCase();
    const stage = params?.stage || '';
    const page = Math.max(1, params?.page || 1);
    const pageSize = Math.min(100, Math.max(1, params?.pageSize || 50));

    let items = state.lots;
    if (ctx.audience === 'BRAND') {
      if (!ctx.brandId) throw new Error('x-brand-id is required for Brand audience.');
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
    if (stage) items = items.filter((l) => l.stage === stage);

    const total = items.length;
    const paged = items.slice((page - 1) * pageSize, page * pageSize);
    const lotEvents =
      ctx.audience === 'BRAND' && ctx.brandId
        ? state.events.filter((e) => items.some((l) => l.id === e.lotId))
        : ctx.audience === 'PUBLIC'
          ? []
          : state.events;

    return {
      items: paged,
      events: lotEvents.slice().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)),
      page,
      pageSize,
      total,
    };
  },

  recordEvent: async (ctx: LocalCtx, body: Record<string, unknown>) => {
    assertNotPublic(ctx, 'Public audience cannot record production events.');
    if (ctx.audience === 'BRAND' && ctx.brandId && body.brandId !== ctx.brandId) {
      throw new Error('You cannot record events for another brand.');
    }
    const res = localStore.recordLotEvent({
      eventType: body.eventType as EventType,
      facilityId: String(body.facilityId),
      lineId: body.lineId ? String(body.lineId) : undefined,
      inputLotIds: Array.isArray(body.inputLotIds) ? body.inputLotIds.map(String) : [],
      outputLotCode: body.outputLotCode ? String(body.outputLotCode) : undefined,
      splitOutputs: Array.isArray(body.splitOutputs) ? body.splitOutputs : undefined,
      materialType: String(body.materialType),
      brandId: String(body.brandId),
      styleCode: String(body.styleCode || 'BD-STY-2026'),
      inputQty: Number(body.inputQty),
      inputUnit: (body.inputUnit as LotUnit) || 'kg',
      outputQty: Number(body.outputQty),
      outputUnit: (body.outputUnit as LotUnit) || 'pieces',
      kgPerPiece: body.kgPerPiece ? Number(body.kgPerPiece) : 0.28,
      recycledPctDeclared: Number(body.recycledPctDeclared || 0),
      organicPctDeclared: Number(body.organicPctDeclared || 0),
      operator: String(body.operator || 'Factory Supervisor'),
      notes: body.notes ? String(body.notes) : undefined,
    });
    if (res.status === 'BLOCKED') throw new Error(res.message);
    return { status: res.status, event: res.event!, createdLots: res.createdLots ?? [], message: res.message };
  },

  traceLot: async (ctx: LocalCtx, lotId: string, direction: 'BACKWARD' | 'FORWARD' | 'BOTH') => {
    const state = localStore.getStore();
    const targetLot = state.lots.find((l) => l.id === lotId || l.code === lotId);
    if (!targetLot) throw new Error(`No lot found for "${lotId}".`);
    if (ctx.audience === 'BRAND' && (!ctx.brandId || targetLot.brandId !== ctx.brandId)) {
      throw new Error("A brand cannot inspect another brand's lot lineage.");
    }
    const trace = traceLot(state, targetLot.id, direction);
    if (!trace) throw new Error('Could not compute lineage trace.');
    return projectTraceForAudience(trace, ctx.audience);
  },

  verifyLot: async (ctx: LocalCtx, lotId: string) => {
    const state = localStore.getStore();
    const targetLot = state.lots.find((l) => l.id === lotId || l.code === lotId);
    if (!targetLot) throw new Error(`No lot found for "${lotId}".`);
    if (ctx.audience === 'BRAND' && ctx.brandId !== targetLot.brandId) {
      throw new Error('Cross-brand verification is not permitted.');
    }
    const trace = traceLot(state, targetLot.id, 'BACKWARD');
    const details = (trace?.lots ?? [targetLot]).map((l) => ({
      lotId: l.id,
      lotCode: l.code,
      ...verifyLotEventsHashChain(l.id, state.events),
    }));
    return {
      lotCode: targetLot.code,
      verified: details.every((c) => c.verified),
      checkedLots: details.length,
      details,
    };
  },

  getCertificates: async (ctx: LocalCtx) => {
    const state = localStore.getStore();
    const nowIso = new Date().toISOString();
    const items = state.certificates.map((c) => {
      const validity = isCertificateValidAt(c, nowIso);
      const targetParty = c.targetType === 'SUPPLIER' ? state.parties.find((p) => p.id === c.targetId) : undefined;
      const targetLot = c.targetType === 'LOT' ? state.lots.find((l) => l.id === c.targetId) : undefined;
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
      ctx.audience === 'BRAND' && ctx.brandId
        ? items.filter((c) => !c.brandId || c.brandId === ctx.brandId)
        : ctx.audience === 'PUBLIC'
          ? items.filter((c) => c.validity.valid)
          : items;
    return { items: filtered, total: filtered.length };
  },

  createCertificate: async (ctx: LocalCtx, body: Record<string, unknown>) => {
    assertNotPublic(ctx, 'Public users cannot attach certificates.');
    return localStore.addCertificate({
      code: String(body.code).trim(),
      type: String(body.type).trim(),
      title: String(body.title).trim(),
      issuer: String(body.issuer).trim(),
      scope: String(body.scope || 'Verified Textile Supply Chain Scope').trim(),
      attachmentName: String(body.attachmentName || `${body.code}.pdf`),
      attachmentSizeKb: Number(body.attachmentSizeKb || 320),
      targetType: body.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'LOT',
      targetId: String(body.targetId),
      validFrom: String(body.validFrom || new Date().toISOString()),
      validTo: String(body.validTo),
      claimTag: String(body.claimTag || 'Verified'),
      certifiedPct: Number(body.certifiedPct ?? 100),
    });
  },

  toggleRevokeCertificate: async (ctx: LocalCtx, id: string) => {
    assertAuditor(ctx, 'Only auditors can revoke or reinstate certificates.');
    const updated = localStore.toggleCertificateRevoke(id);
    if (!updated) throw new Error('Certificate not found.');
    return updated;
  },

  getPassports: async (ctx: LocalCtx) => {
    const state = localStore.getStore();
    let list = state.passports;
    if (ctx.audience === 'BRAND') {
      if (!ctx.brandId) throw new Error('x-brand-id required.');
      list = list.filter((p) => p.brandId === ctx.brandId);
    }
    const items = list.map((p) => ({
      ...p,
      versions: p.versions.map((v) => projectPassportSnapshotForAudience(v, ctx.audience)),
    }));
    return { items, total: items.length };
  },

  getPassportJson: async (ctx: LocalCtx, code: string, version?: number) => {
    if (simulateDbOutage) {
      const cached = localStore.getCachedPassportSnapshot(code);
      if (!cached) throw new Error('Database unavailable and no cached passport exists.');
      return {
        code,
        servedFromCache: true,
        cachedAt: cached.cachedAt,
        snapshot: projectPassportSnapshotForAudience(cached.snapshot, ctx.audience),
      };
    }
    const state = localStore.getStore();
    const passport = state.passports.find((p) => p.code === code || p.id === code);
    if (!passport) throw new Error(`No passport found for "${code}".`);
    if (ctx.audience === 'BRAND' && ctx.brandId !== passport.brandId) {
      throw new Error("Cannot access another brand's Digital Product Passport.");
    }
    const snapshot = version
      ? passport.versions.find((v) => v.version === version)
      : passport.versions[passport.versions.length - 1];
    if (!snapshot) throw new Error(`Version ${version} does not exist on ${passport.code}.`);

    return {
      code: passport.code,
      currentVersion: passport.currentVersion,
      availableVersions: passport.versions.map((v) => ({ version: v.version, generatedAt: v.generatedAt })),
      servedFromCache: false,
      snapshot: projectPassportSnapshotForAudience(snapshot, ctx.audience),
    };
  },

  verifyPassport: async (ctx: LocalCtx, code: string) => {
    const state = localStore.getStore();
    const passport = state.passports.find((p) => p.code === code || p.id === code);
    if (!passport) throw new Error('Passport not found.');
    if (ctx.audience === 'BRAND' && ctx.brandId !== passport.brandId) throw new Error('Forbidden.');
    const trace = traceLot(state, passport.shipmentLotId, 'BACKWARD');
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
    ctx: LocalCtx,
    body: {
      passportId?: string;
      styleCode?: string;
      styleName?: string;
      shipmentLotId?: string;
      brandId?: string;
      buyerRegion?: string;
      allocationMethod: AllocationMethod;
    }
  ) => {
    assertNotPublic(ctx, 'Public audience cannot publish passports.');
    const res = localStore.createPassportOrBumpVersion({
      ...body,
      brandId: body.brandId || ctx.brandId,
    });
    if (!res) throw new Error('Provide valid passportId or shipmentLotId + brandId.');
    return res;
  },

  importCsv: async (ctx: LocalCtx, fileName: string, csvText: string) => {
    assertNotPublic(ctx, 'Public users cannot import factory CSV batches.');
    return localStore.importCsvText(fileName, csvText);
  },

  getConfig: async () => localStore.getStore().config,

  updateConfig: async (ctx: LocalCtx, patch: Record<string, unknown>) => {
    assertAuditor(ctx, 'Only auditors/administrators can update system configuration.');
    return localStore.updateSystemConfig(patch);
  },

  simulateTamper: async (ctx: LocalCtx) => {
    assertAuditor(ctx, 'Only auditors can run tamper verification tests.');
    const state = localStore.getStore();
    const target = state.events.find((e) => e.lotId === 'lot-shp-01') ?? state.events[0];
    if (!target) throw new Error('No events available to tamper.');
    target.outputQty = target.outputQty + 500;
    localStore.saveStore(state);
    return {
      tamperedEventId: target.id,
      lotId: target.lotId,
      message: 'Simulated unauthorized database edit on outputQty without hash recomputation.',
    };
  },

  resetSeed: async (ctx: LocalCtx) => {
    assertAuditor(ctx, 'Only auditors can reset baseline dataset.');
    simulateDbOutage = false;
    localStore.resetStoreToSeed();
    return { status: 'RESET_COMPLETE' };
  },
};
