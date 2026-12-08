import type {
  AllocationMethod,
  Certificate,
  EventType,
  ImportBatchResult,
  ImportRowReport,
  Lot,
  LotEvent,
  LotStage,
  LotUnit,
  MassBalanceStatus,
  Passport,
  PassportSnapshot,
  Party,
  SystemConfig,
} from './types.ts';
import { createSeedState } from '../server/seedData.ts';
import {
  buildPassportSnapshot,
  computeEventHash,
  toKg,
  type StoreState,
} from '../server/traceEngine.ts';

export interface PersistenceAdapter {
  load: () => StoreState | null;
  save: (state: StoreState) => void;
}

export interface RecordEventInput {
  eventType: EventType;
  facilityId: string;
  lineId?: string;
  inputLotIds: string[];
  outputLotCode?: string;
  splitOutputs?: { code: string; materialType: string; quantity: number; unit: LotUnit }[];
  materialType: string;
  brandId: string;
  styleCode: string;
  inputQty: number;
  inputUnit: LotUnit;
  outputQty: number;
  outputUnit: LotUnit;
  kgPerPiece?: number;
  recycledPctDeclared?: number;
  organicPctDeclared?: number;
  operator: string;
  notes?: string;
}

function inferStageFromEvent(eventType: EventType): LotStage {
  switch (eventType) {
    case 'RECEIVE':
      return 'FABRIC';
    case 'CUT':
      return 'CUT_BUNDLE';
    case 'SEW':
      return 'SEWN_GARMENT';
    case 'WASH_DYE':
      return 'WASHED_DYED';
    case 'FINISH':
      return 'FINISHED';
    case 'PACK':
      return 'PACKED';
    case 'SHIP':
      return 'SHIPPED';
    case 'CORRECTION':
      return 'FINISHED';
  }
}

export function createStoreService(adapter: PersistenceAdapter) {
  let memoryState: StoreState | null = null;
  const publicPassportCache = new Map<string, { snapshot: PassportSnapshot; cachedAt: string }>();

  function warmPassportCache(state: StoreState): void {
    for (const p of state.passports) {
      const latest = p.versions[p.versions.length - 1];
      if (latest) {
        publicPassportCache.set(p.code, {
          snapshot: latest,
          cachedAt: new Date().toISOString(),
        });
      }
    }
  }

  function saveStore(state: StoreState): void {
    memoryState = state;
    try {
      adapter.save(state);
    } catch {
      // In-memory state stays live even if persistence backend is temporarily unavailable
    }
  }

  function getStore(): StoreState {
    if (memoryState) return memoryState;
    try {
      const loaded = adapter.load();
      if (loaded) {
        memoryState = loaded;
        warmPassportCache(memoryState);
        return memoryState;
      }
    } catch {
      // Fallback to fresh seed if persisted data is corrupted
    }
    memoryState = createSeedState();
    saveStore(memoryState);
    warmPassportCache(memoryState);
    return memoryState;
  }

  function getCachedPassportSnapshot(
    code: string
  ): { snapshot: PassportSnapshot; cachedAt: string } | undefined {
    getStore();
    return publicPassportCache.get(code);
  }

  function resetStoreToSeed(): StoreState {
    const fresh = createSeedState();
    saveStore(fresh);
    publicPassportCache.clear();
    warmPassportCache(fresh);
    return fresh;
  }

  function addParty(input: Omit<Party, 'id'>): Party {
    const state = getStore();
    const id = `pty-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const party: Party = { ...input, id };
    state.parties.push(party);
    saveStore(state);
    return party;
  }

  function recomputeAllPassports(state: StoreState): void {
    const nowIso = new Date().toISOString();
    for (const passport of state.passports) {
      const nextVersion = passport.versions.length + 1;
      const snap = buildPassportSnapshot(state, passport, nextVersion, nowIso);
      passport.versions.push(snap);
      passport.currentVersion = nextVersion;
    }
    warmPassportCache(state);
  }

  function recordLotEvent(input: RecordEventInput): {
    status: 'CREATED' | 'BLOCKED';
    event?: LotEvent;
    createdLots?: Lot[];
    message: string;
  } {
    const state = getStore();
    const nowIso = new Date().toISOString();
    const kgPerPiece = input.kgPerPiece && input.kgPerPiece > 0 ? input.kgPerPiece : 0.28;

    const rule = state.config.processRules.find((r) => r.eventType === input.eventType);
    const allowedLossPct = rule?.maxLossPct ?? 5;

    const inKg = toKg(input.inputQty, input.inputUnit, kgPerPiece);
    const outKg = toKg(input.outputQty, input.outputUnit, kgPerPiece);
    const rawLossPct = inKg > 0 ? ((inKg - outKg) / inKg) * 100 : 0;
    const lossPct = Number(Math.max(0, rawLossPct).toFixed(2));

    let massBalanceStatus: MassBalanceStatus = 'PASS';
    let massBalanceReason: string | undefined;

    if (input.eventType !== 'RECEIVE' && input.eventType !== 'CORRECTION' && lossPct > allowedLossPct) {
      massBalanceReason = `Calculated loss ${lossPct}% (${outKg.toFixed(1)} kg out vs ${inKg.toFixed(1)} kg in) exceeds ${allowedLossPct}% limit for ${input.eventType}.`;
      if (state.config.massBalanceEnforcement === 'BLOCK') {
        return {
          status: 'BLOCKED',
          message: massBalanceReason,
        };
      }
      massBalanceStatus = 'FLAGGED';
    }

    const createdLots: Lot[] = [];
    const outputLotIds: string[] = [];

    if (input.splitOutputs && input.splitOutputs.length > 0) {
      for (const sp of input.splitOutputs) {
        const lotId = `lot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const newLot: Lot = {
          id: lotId,
          code: sp.code.trim(),
          materialType: sp.materialType || input.materialType,
          stage: inferStageFromEvent(input.eventType),
          quantity: sp.quantity,
          unit: sp.unit,
          kgPerPiece,
          brandId: input.brandId,
          styleCode: input.styleCode,
          status:
            massBalanceStatus === 'FLAGGED'
              ? 'FLAGGED'
              : input.eventType === 'SHIP'
                ? 'SHIPPED'
                : 'ACTIVE',
          recycledPctDeclared: input.recycledPctDeclared ?? 0,
          organicPctDeclared: input.organicPctDeclared ?? 0,
          createdAt: nowIso,
        };
        state.lots.push(newLot);
        createdLots.push(newLot);
        outputLotIds.push(lotId);
      }
    } else {
      const existingByCode = input.outputLotCode
        ? state.lots.find((l) => l.code === input.outputLotCode)
        : undefined;

      if (existingByCode && input.eventType === 'CORRECTION') {
        existingByCode.quantity = input.outputQty;
        existingByCode.unit = input.outputUnit;
        outputLotIds.push(existingByCode.id);
      } else {
        const lotId = `lot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const code =
          input.outputLotCode?.trim() ||
          `LOT-${input.eventType.slice(0, 3)}-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;
        const newLot: Lot = {
          id: lotId,
          code,
          materialType: input.materialType,
          stage: inferStageFromEvent(input.eventType),
          quantity: input.outputQty,
          unit: input.outputUnit,
          kgPerPiece,
          brandId: input.brandId,
          styleCode: input.styleCode,
          status:
            massBalanceStatus === 'FLAGGED'
              ? 'FLAGGED'
              : input.eventType === 'SHIP'
                ? 'SHIPPED'
                : 'ACTIVE',
          recycledPctDeclared: input.recycledPctDeclared ?? 0,
          organicPctDeclared: input.organicPctDeclared ?? 0,
          createdAt: nowIso,
        };
        state.lots.push(newLot);
        createdLots.push(newLot);
        outputLotIds.push(lotId);
      }
    }

    const primaryLotId = outputLotIds[0];
    const existingLotEvents = state.events
      .filter((e) => e.lotId === primaryLotId)
      .sort((a, b) => a.sequence - b.sequence);
    const prevEvent = existingLotEvents[existingLotEvents.length - 1];
    const prevHash = prevEvent ? prevEvent.eventHash : 'GENESIS';
    const sequence = prevEvent ? prevEvent.sequence + 1 : 1;

    const waterLiters = Number((inKg * (rule?.waterLPerKg ?? 1)).toFixed(2));
    const energyKwh = Number((inKg * (rule?.energyKwhPerKg ?? 0.5)).toFixed(2));
    const co2eKg = Number((inKg * (rule?.co2eKgPerKg ?? 0.4)).toFixed(2));

    const eventId = `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const corePayload = {
      id: eventId,
      lotId: primaryLotId,
      inputLotIds: input.inputLotIds,
      outputLotIds,
      eventType: input.eventType,
      facilityId: input.facilityId,
      lineId: input.lineId,
      inputQty: input.inputQty,
      inputUnit: input.inputUnit,
      outputQty: input.outputQty,
      outputUnit: input.outputUnit,
      lossPct,
      allowedLossPct,
      massBalanceStatus,
      massBalanceReason,
      timestamp: nowIso,
      operator: input.operator || 'Plant Supervisor',
      notes: input.notes,
      waterLiters,
      energyKwh,
      co2eKg,
      sequence,
    };

    const eventHash = computeEventHash(prevHash, corePayload);
    const fullEvent: LotEvent = { ...corePayload, prevHash, eventHash };

    state.events.push(fullEvent);
    saveStore(state);

    return {
      status: 'CREATED',
      event: fullEvent,
      createdLots,
      message:
        massBalanceStatus === 'FLAGGED'
          ? `Event recorded with mass balance flag: ${massBalanceReason}`
          : 'Immutable hash-chained event recorded successfully.',
    };
  }

  function addCertificate(input: Omit<Certificate, 'id' | 'revoked'>): Certificate {
    const state = getStore();
    const cert: Certificate = {
      ...input,
      id: `cert-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      revoked: false,
    };
    state.certificates.push(cert);
    recomputeAllPassports(state);
    saveStore(state);
    return cert;
  }

  function toggleCertificateRevoke(certId: string): Certificate | null {
    const state = getStore();
    const cert = state.certificates.find((c) => c.id === certId);
    if (!cert) return null;
    cert.revoked = !cert.revoked;
    recomputeAllPassports(state);
    saveStore(state);
    return cert;
  }

  function createPassportOrBumpVersion(input: {
    passportId?: string;
    styleCode?: string;
    styleName?: string;
    shipmentLotId?: string;
    brandId?: string;
    buyerRegion?: string;
    allocationMethod: AllocationMethod;
    careInstructions?: string[];
    repairGuidance?: string;
    endOfLifeGuidance?: string;
  }): Passport | null {
    const state = getStore();
    const nowIso = new Date().toISOString();

    if (input.passportId) {
      const existing = state.passports.find(
        (p) => p.id === input.passportId || p.code === input.passportId
      );
      if (!existing) return null;
      existing.allocationMethod = input.allocationMethod;
      const nextVersion = existing.versions.length + 1;
      const snap = buildPassportSnapshot(state, existing, nextVersion, nowIso);
      existing.versions.push(snap);
      existing.currentVersion = nextVersion;
      saveStore(state);
      warmPassportCache(state);
      return existing;
    }

    if (!input.shipmentLotId || !input.brandId) return null;
    const brand = state.parties.find((p) => p.id === input.brandId);
    const id = `dpp-${Date.now()}`;
    const code = `DPP-${brand?.code.replace('BRD-', '') ?? 'BD'}-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 899)}`;
    const newPassport: Passport = {
      id,
      code,
      currentVersion: 1,
      styleCode: input.styleCode || 'BD-STY-2026',
      styleName: input.styleName || 'Traceable Garment Style',
      shipmentLotId: input.shipmentLotId,
      brandId: input.brandId,
      brandName: brand?.name ?? 'Partner Brand',
      buyerRegion: input.buyerRegion || 'European Union',
      allocationMethod: input.allocationMethod,
      careInstructions: input.careInstructions ?? ['Machine wash cold 30°C', 'Line dry in shade'],
      repairGuidance: input.repairGuidance ?? 'Authorized tailor repair instructions attached.',
      endOfLifeGuidance:
        input.endOfLifeGuidance ?? 'Sort by mono-material fibre stream for mechanical recycling.',
      customFields: {},
      versions: [],
    };
    const snap = buildPassportSnapshot(state, newPassport, 1, nowIso);
    newPassport.versions.push(snap);
    state.passports.push(newPassport);
    saveStore(state);
    warmPassportCache(state);
    return newPassport;
  }

  function updateSystemConfig(patch: Partial<SystemConfig>): SystemConfig {
    const state = getStore();
    state.config = {
      ...state.config,
      ...patch,
    };
    recomputeAllPassports(state);
    saveStore(state);
    return state.config;
  }

  function importCsvText(fileName: string, csvText: string): ImportBatchResult {
    const state = getStore();
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const reportRows: ImportRowReport[] = [];
    if (lines.length === 0) {
      return {
        batchId: `imp-${Date.now()}`,
        fileName,
        importedAt: new Date().toISOString(),
        totalRows: 0,
        importedCount: 0,
        rejectedCount: 0,
        rows: [],
      };
    }

    const header = lines[0].toLowerCase().split(',').map((h) => h.trim());
    const hasHeader = header.includes('lotcode') || header.includes('eventtype');
    const dataLines = hasHeader ? lines.slice(1) : lines;

    const validEventTypes: Set<string> = new Set([
      'RECEIVE',
      'CUT',
      'SEW',
      'WASH_DYE',
      'FINISH',
      'PACK',
      'SHIP',
      'CORRECTION',
    ]);
    const validUnits: Set<string> = new Set(['kg', 'pieces', 'cartons']);

    dataLines.forEach((line, idx) => {
      const rowNumber = idx + (hasHeader ? 2 : 1);
      const cols = line.split(',').map((c) => c.trim());
      if (cols.length < 11) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode: cols[0] || '(missing)',
          eventType: cols[2] || '(missing)',
          reason: `Expected at least 11 comma-separated columns, found ${cols.length}.`,
        });
        return;
      }

      const [
        lotCode,
        parentLotCode,
        eventTypeRaw,
        facilityCode,
        materialType,
        styleCode,
        brandCode,
        inputQtyStr,
        inputUnitRaw,
        outputQtyStr,
        outputUnitRaw,
        operator = 'CSV Batch Import',
      ] = cols;

      const eventType = eventTypeRaw.toUpperCase() as EventType;
      if (!validEventTypes.has(eventType)) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType: eventTypeRaw,
          reason: `Unsupported eventType "${eventTypeRaw}".`,
        });
        return;
      }

      if (!validUnits.has(inputUnitRaw) || !validUnits.has(outputUnitRaw)) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Invalid unit (${inputUnitRaw} / ${outputUnitRaw}). Allowed: kg, pieces, cartons.`,
        });
        return;
      }

      const inputQty = Number(inputQtyStr);
      const outputQty = Number(outputQtyStr);
      if (!Number.isFinite(inputQty) || inputQty <= 0 || !Number.isFinite(outputQty) || outputQty <= 0) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Quantities must be positive numbers (got input="${inputQtyStr}", output="${outputQtyStr}").`,
        });
        return;
      }

      const facility = state.parties.find((p) => p.code === facilityCode || p.id === facilityCode);
      if (!facility) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Unknown facility code "${facilityCode}".`,
        });
        return;
      }

      const brand = state.parties.find((p) => p.code === brandCode || p.id === brandCode);
      if (!brand) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Unknown brand code "${brandCode}".`,
        });
        return;
      }

      const inputLotIds: string[] = [];
      if (eventType !== 'RECEIVE') {
        if (!parentLotCode) {
          reportRows.push({
            rowNumber,
            status: 'REJECTED',
            lotCode,
            eventType,
            reason: `Non-RECEIVE event requires a parentLotCode to prevent orphan lots.`,
          });
          return;
        }
        const parentLot = state.lots.find((l) => l.code === parentLotCode || l.id === parentLotCode);
        if (!parentLot) {
          reportRows.push({
            rowNumber,
            status: 'REJECTED',
            lotCode,
            eventType,
            reason: `Parent lot "${parentLotCode}" does not exist.`,
          });
          return;
        }
        inputLotIds.push(parentLot.id);
      }

      const rule = state.config.processRules.find((r) => r.eventType === eventType);
      const inKg = toKg(inputQty, inputUnitRaw as LotUnit, 0.28);
      const outKg = toKg(outputQty, outputUnitRaw as LotUnit, 0.28);
      const lossPct = inKg > 0 ? Math.max(0, ((inKg - outKg) / inKg) * 100) : 0;
      if (
        eventType !== 'RECEIVE' &&
        rule &&
        lossPct > rule.maxLossPct &&
        state.config.massBalanceEnforcement === 'BLOCK'
      ) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Mass balance blocked: calculated loss ${lossPct.toFixed(1)}% exceeds ${rule.maxLossPct}% limit.`,
        });
        return;
      }

      const res = recordLotEvent({
        eventType,
        facilityId: facility.id,
        inputLotIds,
        outputLotCode: lotCode,
        materialType: materialType || 'Imported Garment Lot',
        brandId: brand.id,
        styleCode: styleCode || 'BD-IMP-2026',
        inputQty,
        inputUnit: inputUnitRaw as LotUnit,
        outputQty,
        outputUnit: outputUnitRaw as LotUnit,
        operator,
        notes: `Imported from ${fileName} (row ${rowNumber})`,
      });

      if (res.status === 'BLOCKED') {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: res.message,
        });
      } else {
        reportRows.push({
          rowNumber,
          status: 'IMPORTED',
          lotCode,
          eventType,
          createdEventId: res.event?.id,
          reason: res.event?.massBalanceStatus === 'FLAGGED' ? res.message : undefined,
        });
      }
    });

    const result: ImportBatchResult = {
      batchId: `imp-${Date.now()}`,
      fileName,
      importedAt: new Date().toISOString(),
      totalRows: dataLines.length,
      importedCount: reportRows.filter((r) => r.status === 'IMPORTED').length,
      rejectedCount: reportRows.filter((r) => r.status === 'REJECTED').length,
      rows: reportRows,
    };

    state.importHistory.unshift(result);
    saveStore(state);
    return result;
  }

  return {
    getStore,
    saveStore,
    warmPassportCache,
    getCachedPassportSnapshot,
    resetStoreToSeed,
    addParty,
    recordLotEvent,
    addCertificate,
    toggleCertificateRevoke,
    recomputeAllPassports,
    createPassportOrBumpVersion,
    updateSystemConfig,
    importCsvText,
  };
}
