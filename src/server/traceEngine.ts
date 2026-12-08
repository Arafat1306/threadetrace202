import { createHash } from 'node:crypto';
import type {
  AllocationMethod,
  AudienceRole,
  Certificate,
  ComplianceIssue,
  EventType,
  Lot,
  LotEvent,
  LotUnit,
  Passport,
  PassportClaimItem,
  PassportOriginStep,
  PassportSnapshot,
  Party,
  SystemConfig,
  TraceEdge,
  TraceResult,
} from '../shared/types.ts';

export interface StoreState {
  parties: Party[];
  lots: Lot[];
  events: LotEvent[];
  certificates: Certificate[];
  passports: Passport[];
  config: SystemConfig;
  importHistory: {
    batchId: string;
    fileName: string;
    importedAt: string;
    totalRows: number;
    importedCount: number;
    rejectedCount: number;
    rows: {
      rowNumber: number;
      status: 'IMPORTED' | 'REJECTED';
      lotCode: string;
      eventType: string;
      reason?: string;
      createdEventId?: string;
    }[];
  }[];
}

export function computeEventHash(
  prevHash: string,
  payload: Omit<LotEvent, 'eventHash' | 'prevHash'>
): string {
  const canonical = JSON.stringify({
    id: payload.id,
    lotId: payload.lotId,
    inputLotIds: payload.inputLotIds,
    outputLotIds: payload.outputLotIds,
    eventType: payload.eventType,
    facilityId: payload.facilityId,
    lineId: payload.lineId ?? null,
    inputQty: payload.inputQty,
    inputUnit: payload.inputUnit,
    outputQty: payload.outputQty,
    outputUnit: payload.outputUnit,
    timestamp: payload.timestamp,
    operator: payload.operator,
    sequence: payload.sequence,
    prevHash,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function toKg(qty: number, unit: LotUnit, kgPerPiece = 0.25): number {
  if (unit === 'kg') return qty;
  if (unit === 'pieces') return qty * kgPerPiece;
  if (unit === 'cartons') return qty * 20 * kgPerPiece;
  return qty;
}

export function toPieces(qty: number, unit: LotUnit, kgPerPiece = 0.25): number {
  if (unit === 'pieces') return qty;
  if (unit === 'cartons') return qty * 20;
  if (unit === 'kg') return kgPerPiece > 0 ? Math.round(qty / kgPerPiece) : qty;
  return qty;
}

export function isCertificateValidAt(cert: Certificate, nowIso: string): {
  valid: boolean;
  reason?: 'EXPIRED' | 'REVOKED' | 'NOT_YET_VALID';
  daysRemaining: number;
} {
  if (cert.revoked) {
    return { valid: false, reason: 'REVOKED', daysRemaining: -1 };
  }
  const nowMs = Date.parse(nowIso);
  const fromMs = Date.parse(cert.validFrom);
  const toMs = Date.parse(cert.validTo);
  const daysRemaining = Math.ceil((toMs - nowMs) / (1000 * 60 * 60 * 24));
  if (nowMs < fromMs) {
    return { valid: false, reason: 'NOT_YET_VALID', daysRemaining };
  }
  if (nowMs > toMs) {
    return { valid: false, reason: 'EXPIRED', daysRemaining };
  }
  return { valid: true, daysRemaining };
}

export function isOrphanLot(lotId: string, events: LotEvent[]): boolean {
  const incomingEvents = events.filter(
    (e) => e.outputLotIds.includes(lotId) || (e.lotId === lotId && e.eventType === 'RECEIVE')
  );
  if (incomingEvents.length === 0) {
    return true;
  }
  // If any event references this lot as output, or it has a RECEIVE event, check if non-RECEIVE has empty inputLotIds
  const hasReceive = events.some((e) => e.lotId === lotId && e.eventType === 'RECEIVE');
  if (hasReceive) return false;
  const hasParentEdge = events.some(
    (e) => e.outputLotIds.includes(lotId) && e.inputLotIds.length > 0
  );
  return !hasParentEdge;
}

export function verifyLotEventsHashChain(
  lotId: string,
  events: LotEvent[]
): { verified: boolean; checkedCount: number; brokenEventId?: string; rootHash: string } {
  const lotEvents = events
    .filter((e) => e.lotId === lotId)
    .sort((a, b) => a.sequence - b.sequence);

  if (lotEvents.length === 0) {
    return { verified: true, checkedCount: 0, rootHash: 'GENESIS' };
  }

  let expectedPrev = 'GENESIS';
  let lastHash = 'GENESIS';

  for (const ev of lotEvents) {
    if (ev.prevHash !== expectedPrev) {
      return {
        verified: false,
        checkedCount: lotEvents.length,
        brokenEventId: ev.id,
        rootHash: ev.eventHash,
      };
    }
    const { eventHash: _eh, prevHash: _ph, ...rest } = ev;
    const recomputed = computeEventHash(ev.prevHash, rest);
    if (recomputed !== ev.eventHash) {
      return {
        verified: false,
        checkedCount: lotEvents.length,
        brokenEventId: ev.id,
        rootHash: ev.eventHash,
      };
    }
    expectedPrev = ev.eventHash;
    lastHash = ev.eventHash;
  }

  return { verified: true, checkedCount: lotEvents.length, rootHash: lastHash };
}

export function traceLot(
  state: StoreState,
  rootLotId: string,
  direction: 'BACKWARD' | 'FORWARD' | 'BOTH' = 'BOTH',
  nowIso = new Date().toISOString()
): TraceResult | null {
  const startNs = performance.now();
  const rootLot = state.lots.find((l) => l.id === rootLotId || l.code === rootLotId);
  if (!rootLot) return null;

  const lotMap = new Map(state.lots.map((l) => [l.id, l]));
  const partyMap = new Map(state.parties.map((p) => [p.id, p]));

  const visitedLots = new Map<string, number>(); // lotId -> tier
  visitedLots.set(rootLot.id, 0);

  const collectedEventIds = new Set<string>();
  const collectedEdges = new Map<string, TraceEdge>();

  // Helper to record an edge
  const addEdge = (fromId: string, toId: string, ev: LotEvent) => {
    const fromLot = lotMap.get(fromId);
    const toLot = lotMap.get(toId);
    const fac = partyMap.get(ev.facilityId);
    if (!fromLot || !toLot) return;
    const key = `${fromId}->${toId}:${ev.id}`;
    collectedEdges.set(key, {
      fromLotId: fromId,
      fromLotCode: fromLot.code,
      toLotId: toId,
      toLotCode: toLot.code,
      eventId: ev.id,
      eventType: ev.eventType,
      facilityName: fac?.name ?? ev.facilityId,
      facilityLocation: fac?.region ?? 'Bangladesh',
      lossPct: ev.lossPct,
      massBalanceStatus: ev.massBalanceStatus,
      timestamp: ev.timestamp,
    });
  };

  if (direction === 'BACKWARD' || direction === 'BOTH') {
    const queue: { id: string; tier: number }[] = [{ id: rootLot.id, tier: 0 }];
    while (queue.length > 0) {
      const current = queue.shift()!;
      // Events where current.id is produced (outputLotIds) or is the lotId of a RECEIVE/transform
      for (const ev of state.events) {
        if (ev.outputLotIds.includes(current.id) || ev.lotId === current.id) {
          collectedEventIds.add(ev.id);
          for (const parentId of ev.inputLotIds) {
            if (parentId === current.id) continue;
            addEdge(parentId, current.id, ev);
            if (!visitedLots.has(parentId)) {
              visitedLots.set(parentId, current.tier - 1);
              queue.push({ id: parentId, tier: current.tier - 1 });
            }
          }
        }
      }
    }
  }

  if (direction === 'FORWARD' || direction === 'BOTH') {
    const queue: { id: string; tier: number }[] = [{ id: rootLot.id, tier: 0 }];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const ev of state.events) {
        if (ev.inputLotIds.includes(current.id) || ev.lotId === current.id) {
          collectedEventIds.add(ev.id);
          for (const childId of ev.outputLotIds) {
            if (childId === current.id) continue;
            addEdge(current.id, childId, ev);
            if (!visitedLots.has(childId)) {
              visitedLots.set(childId, current.tier + 1);
              queue.push({ id: childId, tier: current.tier + 1 });
            }
          }
        }
      }
    }
  }

  // Normalize tiers so earliest ancestor starts at 0
  const minTier = Math.min(...Array.from(visitedLots.values()));
  const maxTier = Math.max(...Array.from(visitedLots.values()));
  const lots = Array.from(visitedLots.entries())
    .map(([id, tier]) => {
      const l = lotMap.get(id)!;
      return {
        ...l,
        tier: tier - minTier,
        isOrphan: isOrphanLot(id, state.events),
      };
    })
    .sort((a, b) => a.tier - b.tier);

  const events = state.events
    .filter((e) => collectedEventIds.has(e.id))
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

  const lotIdSet = new Set(visitedLots.keys());
  const affectedPassports = state.passports
    .filter((p) => lotIdSet.has(p.shipmentLotId))
    .map((p) => ({
      id: p.id,
      code: p.code,
      styleName: p.styleName,
      brandName: p.brandName,
    }));

  const certifiedMax = computeLineageCertifiedMax(state, rootLot.id, nowIso);
  const allIssues = auditSupplyChain(state, nowIso);
  const issues = allIssues.filter((iss) => !iss.lotId || lotIdSet.has(iss.lotId));

  const durationMs = Math.max(0.1, Number((performance.now() - startNs).toFixed(2)));

  return {
    rootLot,
    direction,
    depth: maxTier - minTier + 1,
    durationMs,
    lots,
    edges: Array.from(collectedEdges.values()),
    events,
    affectedPassports,
    certifiedMax,
    issues,
  };
}

/**
 * Recursively computes the maximum certified Organic % and Recycled % supported by valid,
 * non-expired, non-revoked certificates in the upstream lineage of `lotId`.
 */
export function computeLineageCertifiedMax(
  state: StoreState,
  lotId: string,
  nowIso = new Date().toISOString(),
  visited = new Set<string>()
): { organicPct: number; recycledPct: number } {
  if (visited.has(lotId)) return { organicPct: 0, recycledPct: 0 };
  visited.add(lotId);

  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot) return { organicPct: 0, recycledPct: 0 };

  // Direct valid certificates attached to this lot or its receiving facility
  const lotEvents = state.events.filter(
    (e) => e.outputLotIds.includes(lotId) || e.lotId === lotId
  );

  const facilityIds = new Set(lotEvents.map((e) => e.facilityId));
  const validCerts = state.certificates.filter((c) => {
    const validity = isCertificateValidAt(c, nowIso);
    if (!validity.valid) return false;
    if (c.targetType === 'LOT' && c.targetId === lotId) return true;
    if (c.targetType === 'SUPPLIER' && facilityIds.has(c.targetId)) return true;
    return false;
  });

  // Check if this lot is a source lot (RECEIVE or no parent inputLotIds)
  const parentEvents = state.events.filter(
    (e) => e.outputLotIds.includes(lotId) && e.inputLotIds.length > 0
  );

  let directOrg = 0;
  let directRec = 0;
  for (const c of validCerts) {
    if (c.claimTag.toLowerCase().includes('organic')) {
      directOrg = Math.max(directOrg, c.certifiedPct);
    }
    if (c.claimTag.toLowerCase().includes('recycled')) {
      directRec = Math.max(directRec, c.certifiedPct);
    }
  }

  if (parentEvents.length === 0) {
    // Base lot: certified max is capped by direct valid certs (if RECEIVE) or 0 if orphan
    const hasReceive = state.events.some((e) => e.lotId === lotId && e.eventType === 'RECEIVE');
    if (!hasReceive) return { organicPct: 0, recycledPct: 0 };
    return {
      organicPct: Math.min(lot.organicPctDeclared, directOrg > 0 ? directOrg : 0),
      recycledPct: Math.min(lot.recycledPctDeclared, directRec > 0 ? directRec : 0),
    };
  }

  // Mass-weighted roll-up across parent inputs (handles merges accurately)
  const latestParentEv = parentEvents[parentEvents.length - 1];
  const parentLotIds = latestParentEv.inputLotIds;
  let totalWeightKg = 0;
  let weightedOrg = 0;
  let weightedRec = 0;

  for (const pId of parentLotIds) {
    const pLot = state.lots.find((l) => l.id === pId);
    if (!pLot) continue;
    const pKg = Math.max(1, toKg(pLot.quantity, pLot.unit, pLot.kgPerPiece));
    const pCert = computeLineageCertifiedMax(state, pId, nowIso, new Set(visited));
    totalWeightKg += pKg;
    weightedOrg += pKg * pCert.organicPct;
    weightedRec += pKg * pCert.recycledPct;
  }

  if (totalWeightKg === 0) return { organicPct: directOrg, recycledPct: directRec };

  const inheritedOrg = Number((weightedOrg / totalWeightKg).toFixed(1));
  const inheritedRec = Number((weightedRec / totalWeightKg).toFixed(1));

  return {
    organicPct: Math.max(inheritedOrg, directOrg > 0 ? Math.min(lot.organicPctDeclared, directOrg) : 0),
    recycledPct: Math.max(inheritedRec, directRec > 0 ? Math.min(lot.recycledPctDeclared, directRec) : 0),
  };
}

/**
 * Strategy pattern for footprint allocation across splits and merges
 */
export function computeFootprintForLot(
  state: StoreState,
  targetLotId: string,
  method: AllocationMethod
): { waterLiters: number; energyKwh: number; co2eKg: number; totalPieces: number } {
  const trace = buildUpstreamLotsWithShare(state, targetLotId, method);
  let totalWater = 0;
  let totalEnergy = 0;
  let totalCo2e = 0;
  const seenEv = new Set<string>();

  for (const [lotId, share] of trace.entries()) {
    const evs = state.events.filter((e) => e.lotId === lotId);
    for (const ev of evs) {
      if (seenEv.has(ev.id)) continue;
      seenEv.add(ev.id);
      totalWater += ev.waterLiters * share;
      totalEnergy += ev.energyKwh * share;
      totalCo2e += ev.co2eKg * share;
    }
  }

  const targetLot = state.lots.find((l) => l.id === targetLotId);
  const totalPieces = targetLot
    ? Math.max(1, toPieces(targetLot.quantity, targetLot.unit, targetLot.kgPerPiece))
    : 1;

  return {
    waterLiters: Number((totalWater / totalPieces).toFixed(2)),
    energyKwh: Number((totalEnergy / totalPieces).toFixed(3)),
    co2eKg: Number((totalCo2e / totalPieces).toFixed(3)),
    totalPieces,
  };
}

function buildUpstreamLotsWithShare(
  state: StoreState,
  targetLotId: string,
  method: AllocationMethod
): Map<string, number> {
  const shares = new Map<string, number>();
  shares.set(targetLotId, 1.0);

  const queue: string[] = [targetLotId];
  const visited = new Set<string>([targetLotId]);

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const currShare = shares.get(currId) ?? 1.0;

    const incoming = state.events.filter(
      (e) => e.outputLotIds.includes(currId) && e.inputLotIds.length > 0
    );
    for (const ev of incoming) {
      // If a parent split into multiple outputs, allocate parent impact to currId by chosen Strategy
      let splitRatio = 1.0;
      if (ev.outputLotIds.length > 1) {
        const siblingLots = ev.outputLotIds
          .map((id) => state.lots.find((l) => l.id === id))
          .filter((l): l is Lot => Boolean(l));
        const currLot = state.lots.find((l) => l.id === currId);
        if (currLot && siblingLots.length > 1) {
          if (method === 'BY_MASS') {
            const totalMass = siblingLots.reduce(
              (acc, l) => acc + toKg(l.quantity, l.unit, l.kgPerPiece),
              0
            );
            const myMass = toKg(currLot.quantity, currLot.unit, currLot.kgPerPiece);
            splitRatio = totalMass > 0 ? myMass / totalMass : 1 / siblingLots.length;
          } else {
            const totalPcs = siblingLots.reduce(
              (acc, l) => acc + toPieces(l.quantity, l.unit, l.kgPerPiece),
              0
            );
            const myPcs = toPieces(currLot.quantity, currLot.unit, currLot.kgPerPiece);
            splitRatio = totalPcs > 0 ? myPcs / totalPcs : 1 / siblingLots.length;
          }
        }
      }

      for (const parentId of ev.inputLotIds) {
        const allocatedShare = currShare * splitRatio;
        shares.set(parentId, Math.min(1, (shares.get(parentId) ?? 0) + allocatedShare));
        if (!visited.has(parentId)) {
          visited.add(parentId);
          queue.push(parentId);
        }
      }
    }
  }

  return shares;
}

export function auditSupplyChain(
  state: StoreState,
  nowIso = new Date().toISOString()
): ComplianceIssue[] {
  const issues: ComplianceIssue[] = [];
  const partyMap = new Map(state.parties.map((p) => [p.id, p]));
  const passportByLot = new Map(state.passports.map((p) => [p.shipmentLotId, p]));

  // 1. Check expired & expiring-soon certificates
  for (const cert of state.certificates) {
    const validity = isCertificateValidAt(cert, nowIso);
    const targetName =
      cert.targetType === 'SUPPLIER'
        ? partyMap.get(cert.targetId)?.name ?? cert.targetId
        : state.lots.find((l) => l.id === cert.targetId)?.code ?? cert.targetId;

    if (!validity.valid && validity.reason === 'EXPIRED') {
      issues.push({
        id: `iss-cert-exp-${cert.id}`,
        severity: 'CRITICAL',
        code: 'EXPIRED_EVIDENCE',
        title: `Expired Certificate: ${cert.code}`,
        description: `${cert.title} for ${targetName} expired on ${cert.validTo.slice(0, 10)}. Dependent "${cert.claimTag}" claims are automatically dropped from public passports.`,
        certificateId: cert.id,
        certificateCode: cert.code,
        lotId: cert.targetType === 'LOT' ? cert.targetId : undefined,
      });
    } else if (validity.valid && validity.daysRemaining <= state.config.expiryAlertDays) {
      issues.push({
        id: `iss-cert-soon-${cert.id}`,
        severity: 'WARNING',
        code: 'EXPIRING_SOON_EVIDENCE',
        title: `Certificate Expiring in ${validity.daysRemaining} Days: ${cert.code}`,
        description: `${cert.title} for ${targetName} expires on ${cert.validTo.slice(0, 10)} (within ${state.config.expiryAlertDays}-day threshold).`,
        certificateId: cert.id,
        certificateCode: cert.code,
        lotId: cert.targetType === 'LOT' ? cert.targetId : undefined,
      });
    }
  }

  // 2. Check excessive mass balance loss
  for (const ev of state.events) {
    if (ev.massBalanceStatus === 'FLAGGED' || ev.massBalanceStatus === 'BLOCKED') {
      const lot = state.lots.find((l) => l.id === ev.lotId);
      issues.push({
        id: `iss-mb-${ev.id}`,
        severity: 'CRITICAL',
        code: 'EXCESSIVE_PROCESS_LOSS',
        title: `Mass Balance Violation on ${lot?.code ?? ev.lotId} (${ev.eventType})`,
        description: ev.massBalanceReason ?? `Observed loss ${ev.lossPct.toFixed(1)}% exceeds allowed ${ev.allowedLossPct}% cap.`,
        lotId: ev.lotId,
        lotCode: lot?.code,
        brandId: lot?.brandId,
      });
    }
  }

  // 3. Check orphan lots, over-claimed content, and hash chains
  for (const lot of state.lots) {
    if (isOrphanLot(lot.id, state.events)) {
      issues.push({
        id: `iss-orphan-${lot.id}`,
        severity: 'CRITICAL',
        code: 'ORPHAN_LOT',
        title: `Orphan Lot Detected: ${lot.code}`,
        description: `Lot ${lot.code} (${lot.quantity} ${lot.unit} ${lot.materialType}) has no upstream RECEIVE event or parent fabric lot in the lineage graph.`,
        lotId: lot.id,
        lotCode: lot.code,
        brandId: lot.brandId,
      });
    }

    const certMax = computeLineageCertifiedMax(state, lot.id, nowIso);
    const passport = passportByLot.get(lot.id);

    if (lot.recycledPctDeclared > certMax.recycledPct + 0.01) {
      issues.push({
        id: `iss-ovc-rec-${lot.id}`,
        severity: 'CRITICAL',
        code: 'OVER_CLAIMED_CONTENT',
        title: `Over-Claimed Recycled Content on ${lot.code}`,
        description: `Declared ${lot.recycledPctDeclared}% recycled content, but valid upstream GRS lineage only supports ${certMax.recycledPct}%. Public claim is suppressed/capped.`,
        lotId: lot.id,
        lotCode: lot.code,
        passportCode: passport?.code,
        brandId: lot.brandId,
      });
    }

    if (lot.organicPctDeclared > certMax.organicPct + 0.01) {
      issues.push({
        id: `iss-ovc-org-${lot.id}`,
        severity: 'CRITICAL',
        code: 'OVER_CLAIMED_CONTENT',
        title: `Unsupported Organic Content on ${lot.code}`,
        description: `Declared ${lot.organicPctDeclared}% organic content, but valid upstream GOTS lineage only supports ${certMax.organicPct}%. Public claim is dropped.`,
        lotId: lot.id,
        lotCode: lot.code,
        passportCode: passport?.code,
        brandId: lot.brandId,
      });
    }

    const chainCheck = verifyLotEventsHashChain(lot.id, state.events);
    if (!chainCheck.verified) {
      issues.push({
        id: `iss-hash-${lot.id}`,
        severity: 'CRITICAL',
        code: 'HASH_CHAIN_TAMPERED',
        title: `Hash Chain Integrity Failure on ${lot.code}`,
        description: `Event ${chainCheck.brokenEventId} failed SHA-256 chain verification.`,
        lotId: lot.id,
        lotCode: lot.code,
        brandId: lot.brandId,
      });
    }
  }

  return issues;
}

/**
 * Builder pattern for generating a versioned Digital Product Passport snapshot
 */
export function buildPassportSnapshot(
  state: StoreState,
  passport: Passport,
  versionNumber: number,
  nowIso = new Date().toISOString()
): PassportSnapshot {
  const lot = state.lots.find((l) => l.id === passport.shipmentLotId);
  const trace = lot ? traceLot(state, lot.id, 'BACKWARD', nowIso) : null;
  const partyMap = new Map(state.parties.map((p) => [p.id, p]));
  const ruleMap = new Map(state.config.processRules.map((r) => [r.eventType, r]));

  const certMax = lot
    ? computeLineageCertifiedMax(state, lot.id, nowIso)
    : { organicPct: 0, recycledPct: 0 };

  const traceLotIds = new Set(trace?.lots.map((l) => l.id) ?? []);
  const traceFacilityIds = new Set(trace?.events.map((e) => e.facilityId) ?? []);

  const relevantCerts = state.certificates.filter(
    (c) =>
      (c.targetType === 'LOT' && traceLotIds.has(c.targetId)) ||
      (c.targetType === 'SUPPLIER' && traceFacilityIds.has(c.targetId))
  );

  const verifiedClaims: PassportClaimItem[] = [];
  const droppedClaims: PassportClaimItem[] = [];

  for (const cert of relevantCerts) {
    const validity = isCertificateValidAt(cert, nowIso);
    if (!validity.valid) {
      droppedClaims.push({
        claimTag: cert.claimTag,
        certificateCode: cert.code,
        certificateType: cert.type,
        issuer: cert.issuer,
        validTo: cert.validTo,
        certifiedPct: cert.certifiedPct,
        status: validity.reason === 'REVOKED' ? 'DROPPED_REVOKED' : 'DROPPED_EXPIRED',
        reason:
          validity.reason === 'EXPIRED'
            ? `Certificate expired on ${cert.validTo.slice(0, 10)}`
            : `Certificate status: ${validity.reason}`,
      });
      continue;
    }

    // Check over-claimed recycled / organic rule
    if (
      cert.claimTag.toLowerCase().includes('recycled') &&
      lot &&
      lot.recycledPctDeclared > certMax.recycledPct + 0.01
    ) {
      droppedClaims.push({
        claimTag: cert.claimTag,
        certificateCode: cert.code,
        certificateType: cert.type,
        issuer: cert.issuer,
        validTo: cert.validTo,
        certifiedPct: certMax.recycledPct,
        status: 'DROPPED_OVERCLAIMED',
        reason: `Declared ${lot.recycledPctDeclared}% exceeds mass-balance certified input (${certMax.recycledPct}%)`,
      });
      continue;
    }

    verifiedClaims.push({
      claimTag: cert.claimTag,
      certificateCode: cert.code,
      certificateType: cert.type,
      issuer: cert.issuer,
      validTo: cert.validTo,
      certifiedPct: cert.certifiedPct,
      status: 'VERIFIED',
    });
  }

  // Fibre composition: strictly reflect verified certified percentages
  const fibreComposition: { material: string; pct: number; certifiedNote?: string }[] = [];
  if (lot) {
    if (certMax.organicPct > 0 && lot.organicPctDeclared > 0) {
      const pct = Math.min(100, certMax.organicPct);
      fibreComposition.push({
        material: 'Organic Cotton (GOTS Verified)',
        pct,
        certifiedNote: 'Verified through upstream mill lineage',
      });
      if (pct < 100) {
        fibreComposition.push({
          material: 'Conventional Cotton / Elastane',
          pct: Number((100 - pct).toFixed(1)),
        });
      }
    } else if (certMax.recycledPct > 0 && lot.recycledPctDeclared > 0) {
      const pct = Math.min(100, certMax.recycledPct);
      fibreComposition.push({
        material: 'Recycled Cotton / Poly Blend (GRS Verified Input)',
        pct,
        certifiedNote:
          lot.recycledPctDeclared > certMax.recycledPct
            ? `Capped to verified ${pct}% certified input`
            : 'Verified through upstream lineage',
      });
      if (pct < 100) {
        fibreComposition.push({
          material: 'Virgin / Uncertified Fibre',
          pct: Number((100 - pct).toFixed(1)),
        });
      }
    } else {
      fibreComposition.push({
        material: lot.materialType,
        pct: 100,
        certifiedNote:
          lot.organicPctDeclared > 0 || lot.recycledPctDeclared > 0
            ? 'Eco-claim omitted (supporting evidence expired or unverified)'
            : 'Standard verified composition',
      });
    }
  }

  const originByProcessStep: PassportOriginStep[] = (trace?.events ?? []).map((ev, idx) => {
    const fac = partyMap.get(ev.facilityId);
    const rule = ruleMap.get(ev.eventType);
    return {
      stepOrder: idx + 1,
      eventType: ev.eventType,
      processLabel: rule?.label ?? ev.eventType,
      location: fac?.region ?? 'Bangladesh',
      facilityName: fac?.name ?? ev.facilityId,
      timestamp: ev.timestamp,
    };
  });

  const footprint = lot
    ? computeFootprintForLot(state, lot.id, passport.allocationMethod)
    : { waterLiters: 0, energyKwh: 0, co2eKg: 0, totalPieces: 0 };

  // Verify hash chains across all upstream lots
  let allVerified = true;
  let totalChecked = 0;
  let combinedRootHash = '';
  for (const lId of traceLotIds) {
    const res = verifyLotEventsHashChain(lId, state.events);
    totalChecked += res.checkedCount;
    if (!res.verified) allVerified = false;
    combinedRootHash = createHash('sha256')
      .update(combinedRootHash + res.rootHash)
      .digest('hex');
  }

  const customFields: Record<string, string> = {};
  for (const def of state.config.customPassportFieldDefs) {
    customFields[def.label] = passport.customFields[def.key] ?? def.defaultValue;
  }

  const snapshotCore = {
    version: versionNumber,
    generatedAt: nowIso,
    styleCode: passport.styleCode,
    styleName: passport.styleName,
    shipmentLotCode: lot?.code ?? passport.shipmentLotId,
    brandName: passport.brandName,
    buyerRegion: passport.buyerRegion,
    allocationMethod: passport.allocationMethod,
    fibreComposition,
    verifiedClaims,
    droppedClaims,
    originByProcessStep,
    footprintPerPiece: {
      waterLiters: footprint.waterLiters,
      energyKwh: footprint.energyKwh,
      co2eKg: footprint.co2eKg,
      totalPiecesInBatch: footprint.totalPieces,
    },
    careInstructions: passport.careInstructions,
    repairGuidance: passport.repairGuidance,
    endOfLifeGuidance: passport.endOfLifeGuidance,
    customFields,
    integrityProof: {
      verified: allVerified,
      totalEventsChecked: totalChecked,
      rootHash: combinedRootHash || 'GENESIS',
      checkedAt: nowIso,
    },
  };

  const etag = `"${createHash('sha256').update(JSON.stringify(snapshotCore)).digest('hex').slice(0, 16)}"`;

  return {
    ...snapshotCore,
    etag,
  };
}

/**
 * Proxy / Projection layer enforcing FR8 & QA3 confidentiality rules
 */
export function projectPartyForAudience(party: Party, audience: AudienceRole): Party {
  if (audience === 'AUDITOR') {
    return party;
  }
  const { exactAddress: _a, workerCount: _w, unitCostUsd: _u, contactEmail: _e, ...safe } = party;
  if (audience === 'PUBLIC') {
    return {
      ...safe,
      name: party.type === 'BRAND' ? party.name : `${party.type.replace('_', ' ')} (${party.region})`,
    };
  }
  // BRAND sees supplier name and region, but NOT exact worker counts/unit cost/private street address
  return safe;
}

export function projectPassportSnapshotForAudience(
  snapshot: PassportSnapshot,
  audience: AudienceRole
): PassportSnapshot {
  if (audience === 'PUBLIC') {
    return {
      ...snapshot,
      droppedClaims: undefined, // Never show internal dropped/rejected claim telemetry to consumers
      originByProcessStep: snapshot.originByProcessStep.map((step) => ({
        stepOrder: step.stepOrder,
        eventType: step.eventType,
        processLabel: step.processLabel,
        location: step.location, // Public-safe city/region only, no factory name
        timestamp: step.timestamp,
      })),
    };
  }
  return snapshot;
}

export function projectTraceForAudience(
  trace: TraceResult,
  audience: AudienceRole
): TraceResult {
  if (audience === 'AUDITOR') return trace;
  if (audience === 'PUBLIC') {
    return {
      ...trace,
      edges: trace.edges.map((e) => ({
        ...e,
        facilityName: e.facilityLocation, // Redact supplier identity in public trace
      })),
      events: trace.events.map((ev) => ({
        ...ev,
        operator: 'REDACTED',
        notes: undefined,
      })),
      issues: [], // Internal compliance issues never leaked to public
    };
  }
  // BRAND view
  return {
    ...trace,
    events: trace.events.map((ev) => ({
      ...ev,
      operator: 'Factory Operator',
    })),
  };
}
