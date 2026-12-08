import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AudienceRole,
  AllocationMethod,
  EventType,
  LotUnit,
  PartyType,
} from './src/shared/types.ts';
import {
  addCertificate,
  addParty,
  createPassportOrBumpVersion,
  getCachedPassportSnapshot,
  getStore,
  importCsvText,
  recordLotEvent,
  resetStoreToSeed,
  saveStore,
  toggleCertificateRevoke,
  updateSystemConfig,
} from './src/server/store.ts';
import {
  auditSupplyChain,
  isCertificateValidAt,
  projectPartyForAudience,
  projectPassportSnapshotForAudience,
  projectTraceForAudience,
  traceLot,
  verifyLotEventsHashChain,
} from './src/server/traceEngine.ts';

const PORT = 3000;
let simulateDbOutage = false;

interface AudienceCtx {
  role: AudienceRole;
  brandId?: string;
}

function getAudienceContext(req: Request): AudienceCtx {
  const rawRole = String(req.headers['x-audience'] || req.query.audience || 'PUBLIC').toUpperCase();
  const role: AudienceRole =
    rawRole === 'AUDITOR' || rawRole === 'BRAND' || rawRole === 'PUBLIC' ? rawRole : 'PUBLIC';
  const brandId = req.headers['x-brand-id']
    ? String(req.headers['x-brand-id'])
    : req.query.brandId
      ? String(req.query.brandId)
      : undefined;
  return { role, brandId };
}

function problemDetails(
  res: Response,
  status: number,
  title: string,
  detail: string,
  type = 'https://threadtrace.local/problems/validation'
) {
  return res.status(status).type('application/problem+json').json({
    type,
    title,
    status,
    detail,
    timestamp: new Date().toISOString(),
  });
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Health & Cache Resilience check (QA4)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: simulateDbOutage ? 'DEGRADED_CACHE_ONLY' : 'UP',
      dbOutageSimulated: simulateDbOutage,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/admin/db-outage', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role !== 'AUDITOR') {
      return problemDetails(res, 403, 'Forbidden', 'Only auditors may toggle resilience test mode.');
    }
    simulateDbOutage = Boolean(req.body?.down);
    return res.json({ dbOutageSimulated: simulateDbOutage });
  });

  // Dashboard Summary (scoped by audience)
  app.get('/api/dashboard', (req, res) => {
    if (simulateDbOutage) {
      return problemDetails(res, 503, 'Database Unavailable', 'Primary store is simulated offline. Public passports remain available from edge cache.');
    }
    const ctx = getAudienceContext(req);
    const state = getStore();
    const nowIso = new Date().toISOString();

    const scopedLots =
      ctx.role === 'BRAND' && ctx.brandId
        ? state.lots.filter((l) => l.brandId === ctx.brandId)
        : state.lots;
    const scopedLotIds = new Set(scopedLots.map((l) => l.id));

    const scopedEvents =
      ctx.role === 'BRAND' && ctx.brandId
        ? state.events.filter((e) => scopedLotIds.has(e.lotId))
        : state.events;

    const scopedPassports =
      ctx.role === 'BRAND' && ctx.brandId
        ? state.passports.filter((p) => p.brandId === ctx.brandId)
        : state.passports;

    const allIssues = auditSupplyChain(state, nowIso);
    const issues =
      ctx.role === 'PUBLIC'
        ? []
        : ctx.role === 'BRAND' && ctx.brandId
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
      if (verifyLotEventsHashChain(l.id, state.events).verified) {
        verifiedLots++;
      }
    }
    const hashChainVerifiedPct =
      scopedLots.length > 0 ? Math.round((verifiedLots / scopedLots.length) * 100) : 100;

    return res.json({
      totalLots: scopedLots.length,
      totalEvents: scopedEvents.length,
      totalPassports: scopedPassports.length,
      activeCertificates,
      expiringSoonCount,
      expiredCount,
      criticalIssuesCount: issues.filter((i) => i.severity === 'CRITICAL').length,
      hashChainVerifiedPct,
      issues,
      recentImports: ctx.role === 'PUBLIC' ? [] : state.importHistory.slice(0, 5),
    });
  });

  // FR1: Parties & Facilities (audience-redacted!)
  app.get('/api/parties', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const projected = state.parties.map((p) => projectPartyForAudience(p, ctx.role));
    return res.json({ items: projected, total: projected.length });
  });

  app.post('/api/parties', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role === 'PUBLIC') {
      return problemDetails(res, 403, 'Forbidden', 'Public audience cannot register supply-chain parties.');
    }
    const { code, name, type, country, region, exactAddress, workerCount, unitCostUsd, contactEmail } = req.body ?? {};
    if (!code || !name || !type || !region) {
      return problemDetails(res, 400, 'Invalid Party Payload', 'code, name, type, and region are required.');
    }
    const party = addParty({
      code: String(code).trim(),
      name: String(name).trim(),
      type: type as PartyType,
      country: String(country || 'Bangladesh').trim(),
      region: String(region).trim(),
      exactAddress: exactAddress ? String(exactAddress).trim() : undefined,
      workerCount: workerCount ? Number(workerCount) : undefined,
      unitCostUsd: unitCostUsd ? Number(unitCostUsd) : undefined,
      contactEmail: contactEmail ? String(contactEmail).trim() : undefined,
    });
    return res.status(201).json(projectPartyForAudience(party, ctx.role));
  });

  // FR2: Lots & Events (paginated, brand-scoped)
  app.get('/api/lots', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const q = String(req.query.q || '').toLowerCase();
    const stage = String(req.query.stage || '');
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 50)));

    let items = state.lots;
    if (ctx.role === 'BRAND') {
      if (!ctx.brandId) return problemDetails(res, 403, 'Brand Context Required', 'x-brand-id is required for Brand audience.');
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
      ctx.role === 'BRAND' && ctx.brandId
        ? state.events.filter((e) => items.some((l) => l.id === e.lotId))
        : ctx.role === 'PUBLIC'
          ? []
          : state.events;

    return res.json({
      items: paged,
      events: lotEvents.slice().sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)),
      page,
      pageSize,
      total,
    });
  });

  app.post('/api/events', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role === 'PUBLIC') {
      return problemDetails(res, 403, 'Forbidden', 'Public audience cannot record production events.');
    }
    const body = req.body ?? {};
    const validTypes: EventType[] = ['RECEIVE', 'CUT', 'SEW', 'WASH_DYE', 'FINISH', 'PACK', 'SHIP', 'CORRECTION'];
    if (!validTypes.includes(body.eventType)) {
      return problemDetails(res, 400, 'Invalid Event Type', 'Provide a valid production eventType.');
    }
    if (!body.facilityId || !body.brandId || !body.materialType) {
      return problemDetails(res, 400, 'Missing Required Fields', 'facilityId, brandId, and materialType are required.');
    }
    if (ctx.role === 'BRAND' && ctx.brandId && body.brandId !== ctx.brandId) {
      return problemDetails(res, 403, 'Cross-Brand Isolation Violation', 'You cannot record events for another brand.');
    }
    const inputQty = Number(body.inputQty);
    const outputQty = Number(body.outputQty);
    if (!Number.isFinite(inputQty) || inputQty <= 0 || !Number.isFinite(outputQty) || outputQty <= 0) {
      return problemDetails(res, 400, 'Invalid Quantities', 'inputQty and outputQty must be positive numbers.');
    }

    const result = recordLotEvent({
      eventType: body.eventType,
      facilityId: String(body.facilityId),
      lineId: body.lineId ? String(body.lineId) : undefined,
      inputLotIds: Array.isArray(body.inputLotIds) ? body.inputLotIds.map(String) : [],
      outputLotCode: body.outputLotCode ? String(body.outputLotCode) : undefined,
      splitOutputs: Array.isArray(body.splitOutputs) ? body.splitOutputs : undefined,
      materialType: String(body.materialType),
      brandId: String(body.brandId),
      styleCode: String(body.styleCode || 'BD-STY-2026'),
      inputQty,
      inputUnit: (body.inputUnit as LotUnit) || 'kg',
      outputQty,
      outputUnit: (body.outputUnit as LotUnit) || 'pieces',
      kgPerPiece: body.kgPerPiece ? Number(body.kgPerPiece) : 0.28,
      recycledPctDeclared: Number(body.recycledPctDeclared || 0),
      organicPctDeclared: Number(body.organicPctDeclared || 0),
      operator: String(body.operator || 'Factory Supervisor'),
      notes: body.notes ? String(body.notes) : undefined,
    });

    if (result.status === 'BLOCKED') {
      return problemDetails(res, 422, 'Mass Balance Blocked', result.message);
    }

    return res.status(201).json(result);
  });

  // FR3: Backward & Forward Trace (with cross-brand isolation & audience redaction)
  app.get('/api/lots/:id/trace', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const targetLot = state.lots.find((l) => l.id === req.params.id || l.code === req.params.id);
    if (!targetLot) {
      return problemDetails(res, 404, 'Lot Not Found', `No lot found for "${req.params.id}".`);
    }
    if (ctx.role === 'BRAND') {
      if (!ctx.brandId || targetLot.brandId !== ctx.brandId) {
        return problemDetails(res, 403, 'Cross-Brand Access Refused', 'A brand cannot inspect another brand\'s lot lineage.');
      }
    }
    const dirRaw = String(req.query.direction || 'BOTH').toUpperCase();
    const direction = dirRaw === 'BACKWARD' || dirRaw === 'FORWARD' ? dirRaw : 'BOTH';
    const trace = traceLot(state, targetLot.id, direction);
    if (!trace) {
      return problemDetails(res, 404, 'Trace Unavailable', 'Could not compute lineage trace.');
    }
    return res.json(projectTraceForAudience(trace, ctx.role));
  });

  // FR10: Integrity Hash-Chain Verification per lot
  app.get('/api/lots/:id/verify', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const targetLot = state.lots.find((l) => l.id === req.params.id || l.code === req.params.id);
    if (!targetLot) {
      return problemDetails(res, 404, 'Lot Not Found', `No lot found for "${req.params.id}".`);
    }
    if (ctx.role === 'BRAND' && ctx.brandId !== targetLot.brandId) {
      return problemDetails(res, 403, 'Cross-Brand Access Refused', 'Cross-brand verification is not permitted.');
    }
    const trace = traceLot(state, targetLot.id, 'BACKWARD');
    const checks = (trace?.lots ?? [targetLot]).map((l) => ({
      lotId: l.id,
      lotCode: l.code,
      ...verifyLotEventsHashChain(l.id, state.events),
    }));
    const allVerified = checks.every((c) => c.verified);
    return res.json({
      lotCode: targetLot.code,
      verified: allVerified,
      checkedLots: checks.length,
      details: checks,
    });
  });

  // FR5: Evidence & Certificates
  app.get('/api/certificates', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const nowIso = new Date().toISOString();

    const items = state.certificates.map((c) => {
      const validity = isCertificateValidAt(c, nowIso);
      const targetParty = c.targetType === 'SUPPLIER' ? state.parties.find((p) => p.id === c.targetId) : undefined;
      const targetLot = c.targetType === 'LOT' ? state.lots.find((l) => l.id === c.targetId) : undefined;
      return {
        ...c,
        validity,
        targetLabel:
          ctx.role === 'PUBLIC'
            ? targetLot?.styleCode ?? targetParty?.region ?? 'Supply Chain Node'
            : targetLot?.code ?? targetParty?.name ?? c.targetId,
        brandId: targetLot?.brandId,
      };
    });

    const filtered =
      ctx.role === 'BRAND' && ctx.brandId
        ? items.filter((c) => !c.brandId || c.brandId === ctx.brandId)
        : ctx.role === 'PUBLIC'
          ? items.filter((c) => c.validity.valid)
          : items;

    return res.json({ items: filtered, total: filtered.length });
  });

  app.post('/api/certificates', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role === 'PUBLIC') {
      return problemDetails(res, 403, 'Forbidden', 'Public users cannot attach certificates.');
    }
    const body = req.body ?? {};
    if (!body.code || !body.type || !body.title || !body.issuer || !body.targetId || !body.validTo) {
      return problemDetails(res, 400, 'Invalid Certificate', 'code, type, title, issuer, targetId, and validTo are required.');
    }
    const created = addCertificate({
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
    return res.status(201).json(created);
  });

  app.post('/api/certificates/:id/toggle-revoke', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role !== 'AUDITOR') {
      return problemDetails(res, 403, 'Forbidden', 'Only auditors can revoke or reinstate certificates.');
    }
    const updated = toggleCertificateRevoke(req.params.id);
    if (!updated) {
      return problemDetails(res, 404, 'Not Found', 'Certificate not found.');
    }
    return res.json(updated);
  });

  // FR7 & FR8: Passports (List, Versioned JSON with ETag & Cache resilience, Verification)
  app.get('/api/passports', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    let list = state.passports;
    if (ctx.role === 'BRAND') {
      if (!ctx.brandId) return problemDetails(res, 403, 'Brand Context Required', 'x-brand-id required.');
      list = list.filter((p) => p.brandId === ctx.brandId);
    }

    const projected = list.map((p) => ({
      ...p,
      versions: p.versions.map((v) => projectPassportSnapshotForAudience(v, ctx.role)),
    }));
    return res.json({ items: projected, total: projected.length });
  });

  app.get('/api/passports/:code/json', (req, res) => {
    const ctx = getAudienceContext(req);
    const code = req.params.code;
    const requestedVersion = req.query.v ? Number(req.query.v) : undefined;

    // QA4: Serve from cache when DB is down!
    if (simulateDbOutage) {
      const cached = getCachedPassportSnapshot(code);
      if (!cached) {
        return problemDetails(res, 503, 'Service Unavailable', 'Database unavailable and no cached passport exists.');
      }
      const projected = projectPassportSnapshotForAudience(cached.snapshot, ctx.role);
      res.setHeader('ETag', projected.etag);
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      res.setHeader('X-ThreadTrace-Cache', 'HIT-FALLBACK');
      return res.json({
        code,
        servedFromCache: true,
        cachedAt: cached.cachedAt,
        snapshot: projected,
      });
    }

    const state = getStore();
    const passport = state.passports.find((p) => p.code === code || p.id === code);
    if (!passport) {
      return problemDetails(res, 404, 'Passport Not Found', `No passport found for "${code}".`);
    }
    if (ctx.role === 'BRAND' && ctx.brandId !== passport.brandId) {
      return problemDetails(res, 403, 'Cross-Brand Access Refused', 'Cannot access another brand\'s Digital Product Passport.');
    }

    const snapshot = requestedVersion
      ? passport.versions.find((v) => v.version === requestedVersion)
      : passport.versions[passport.versions.length - 1];

    if (!snapshot) {
      return problemDetails(res, 404, 'Version Not Found', `Version ${requestedVersion} does not exist on ${passport.code}.`);
    }

    const projected = projectPassportSnapshotForAudience(snapshot, ctx.role);
    res.setHeader('ETag', projected.etag);
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.setHeader('X-ThreadTrace-Cache', 'ORIGIN');

    if (req.headers['if-none-match'] === projected.etag) {
      return res.status(304).end();
    }

    return res.json({
      code: passport.code,
      currentVersion: passport.currentVersion,
      availableVersions: passport.versions.map((v) => ({ version: v.version, generatedAt: v.generatedAt })),
      servedFromCache: false,
      snapshot: projected,
    });
  });

  app.get('/api/passports/:code/verify', (req, res) => {
    const ctx = getAudienceContext(req);
    const state = getStore();
    const passport = state.passports.find((p) => p.code === req.params.code || p.id === req.params.code);
    if (!passport) {
      return problemDetails(res, 404, 'Passport Not Found', 'Passport not found.');
    }
    if (ctx.role === 'BRAND' && ctx.brandId !== passport.brandId) {
      return problemDetails(res, 403, 'Cross-Brand Access Refused', 'Forbidden.');
    }

    const trace = traceLot(state, passport.shipmentLotId, 'BACKWARD');
    const checks = (trace?.lots ?? []).map((l) => ({
      lotCode: l.code,
      ...verifyLotEventsHashChain(l.id, state.events),
    }));
    const verified = checks.every((c) => c.verified);

    return res.json({
      passportCode: passport.code,
      verified,
      checkedLotsCount: checks.length,
      totalEventsChecked: checks.reduce((sum, c) => sum + c.checkedCount, 0),
      lotChains: checks,
      verifiedAt: new Date().toISOString(),
    });
  });

  app.post('/api/passports', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role === 'PUBLIC') {
      return problemDetails(res, 403, 'Forbidden', 'Public audience cannot publish passports.');
    }
    const body = req.body ?? {};
    const allocationMethod: AllocationMethod =
      body.allocationMethod === 'BY_PIECE_COUNT' ? 'BY_PIECE_COUNT' : 'BY_MASS';

    const result = createPassportOrBumpVersion({
      passportId: body.passportId ? String(body.passportId) : undefined,
      styleCode: body.styleCode ? String(body.styleCode) : undefined,
      styleName: body.styleName ? String(body.styleName) : undefined,
      shipmentLotId: body.shipmentLotId ? String(body.shipmentLotId) : undefined,
      brandId: body.brandId ? String(body.brandId) : ctx.brandId,
      buyerRegion: body.buyerRegion ? String(body.buyerRegion) : undefined,
      allocationMethod,
      careInstructions: Array.isArray(body.careInstructions) ? body.careInstructions : undefined,
      repairGuidance: body.repairGuidance ? String(body.repairGuidance) : undefined,
      endOfLifeGuidance: body.endOfLifeGuidance ? String(body.endOfLifeGuidance) : undefined,
    });

    if (!result) {
      return problemDetails(res, 400, 'Cannot Publish Passport', 'Provide valid passportId or shipmentLotId + brandId.');
    }
    return res.status(201).json(result);
  });

  // FR9: Bulk CSV Import
  app.post('/api/imports/csv', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role === 'PUBLIC') {
      return problemDetails(res, 403, 'Forbidden', 'Public users cannot import factory CSV batches.');
    }
    const { fileName, csvText } = req.body ?? {};
    if (!csvText || typeof csvText !== 'string') {
      return problemDetails(res, 400, 'Invalid CSV Payload', 'csvText string is required.');
    }
    const report = importCsvText(String(fileName || 'factory_export.csv'), csvText);
    return res.status(200).json(report);
  });

  // QA5: Configuration & Rules Studio
  app.get('/api/config', (_req, res) => {
    return res.json(getStore().config);
  });

  app.put('/api/config', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role !== 'AUDITOR') {
      return problemDetails(res, 403, 'Forbidden', 'Only auditors/administrators can update system configuration.');
    }
    const updated = updateSystemConfig(req.body ?? {});
    return res.json(updated);
  });

  // FR10 Demo helper: Simulate tampering on an event to prove hash-chain detection, or reset seed
  app.post('/api/admin/simulate-tamper', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role !== 'AUDITOR') {
      return problemDetails(res, 403, 'Forbidden', 'Only auditors can run tamper verification tests.');
    }
    const state = getStore();
    const target = state.events.find((e) => e.lotId === 'lot-shp-01') ?? state.events[0];
    if (!target) {
      return problemDetails(res, 404, 'No Events', 'No events available to tamper.');
    }
    // Mutate outputQty directly in storage WITHOUT updating eventHash
    target.outputQty = target.outputQty + 500;
    saveStore(state);
    return res.json({
      tamperedEventId: target.id,
      lotId: target.lotId,
      message: 'Simulated unauthorized database edit on outputQty without hash recomputation.',
    });
  });

  app.post('/api/admin/reset-seed', (req, res) => {
    const ctx = getAudienceContext(req);
    if (ctx.role !== 'AUDITOR') {
      return problemDetails(res, 403, 'Forbidden', 'Only auditors can reset baseline dataset.');
    }
    simulateDbOutage = false;
    resetStoreToSeed();
    return res.json({ status: 'RESET_COMPLETE' });
  });

  // Vite dev middleware or static dist serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ThreadTrace server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp();
