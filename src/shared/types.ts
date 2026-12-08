export type AudienceRole = 'PUBLIC' | 'BRAND' | 'AUDITOR';

export type PartyType =
  | 'SPINNING_MILL'
  | 'FABRIC_MILL'
  | 'DYE_HOUSE'
  | 'WASH_PLANT'
  | 'TRIMS_SUPPLIER'
  | 'GARMENT_FACTORY'
  | 'PRODUCTION_LINE'
  | 'BRAND';

export type LotStage =
  | 'RAW_FIBER'
  | 'FABRIC'
  | 'CUT_BUNDLE'
  | 'SEWN_GARMENT'
  | 'WASHED_DYED'
  | 'FINISHED'
  | 'PACKED'
  | 'SHIPPED';

export type LotUnit = 'kg' | 'pieces' | 'cartons';

export type LotStatus = 'ACTIVE' | 'FLAGGED' | 'QUARANTINED' | 'SHIPPED';

export type EventType =
  | 'RECEIVE'
  | 'CUT'
  | 'SEW'
  | 'WASH_DYE'
  | 'FINISH'
  | 'PACK'
  | 'SHIP'
  | 'CORRECTION';

export type MassBalanceStatus = 'PASS' | 'FLAGGED' | 'BLOCKED';

export type AllocationMethod = 'BY_MASS' | 'BY_PIECE_COUNT';

export type MassBalanceEnforcement = 'BLOCK' | 'FLAG';

export interface Party {
  id: string;
  code: string;
  name: string;
  type: PartyType;
  country: string;
  region: string; // Public-safe city/district
  // Confidential fields (never exposed to PUBLIC)
  exactAddress?: string;
  workerCount?: number;
  unitCostUsd?: number;
  contactEmail?: string;
  parentFacilityId?: string;
}

export interface Lot {
  id: string;
  code: string;
  materialType: string;
  stage: LotStage;
  quantity: number;
  unit: LotUnit;
  kgPerPiece: number;
  brandId: string;
  styleCode: string;
  status: LotStatus;
  recycledPctDeclared: number;
  organicPctDeclared: number;
  createdAt: string;
}

export interface LotEvent {
  id: string;
  lotId: string;
  inputLotIds: string[];
  outputLotIds: string[];
  eventType: EventType;
  facilityId: string;
  lineId?: string;
  inputQty: number;
  inputUnit: LotUnit;
  outputQty: number;
  outputUnit: LotUnit;
  lossPct: number;
  allowedLossPct: number;
  massBalanceStatus: MassBalanceStatus;
  massBalanceReason?: string;
  timestamp: string;
  operator: string;
  notes?: string;
  waterLiters: number;
  energyKwh: number;
  co2eKg: number;
  sequence: number;
  prevHash: string;
  eventHash: string;
}

export interface Certificate {
  id: string;
  code: string;
  type: string;
  title: string;
  issuer: string;
  scope: string;
  attachmentName: string;
  attachmentSizeKb: number;
  targetType: 'SUPPLIER' | 'LOT';
  targetId: string;
  validFrom: string;
  validTo: string;
  revoked: boolean;
  claimTag: string;
  certifiedPct: number;
}

export interface ComplianceIssue {
  id: string;
  severity: 'CRITICAL' | 'WARNING';
  code:
    | 'OVER_CLAIMED_CONTENT'
    | 'EXPIRED_EVIDENCE'
    | 'EXPIRING_SOON_EVIDENCE'
    | 'EXCESSIVE_PROCESS_LOSS'
    | 'ORPHAN_LOT'
    | 'HASH_CHAIN_TAMPERED';
  title: string;
  description: string;
  lotId?: string;
  lotCode?: string;
  certificateId?: string;
  certificateCode?: string;
  passportCode?: string;
  brandId?: string;
}

export interface ProcessRuleConfig {
  eventType: EventType;
  label: string;
  maxLossPct: number;
  waterLPerKg: number;
  energyKwhPerKg: number;
  co2eKgPerKg: number;
}

export interface CertificateTypeConfig {
  code: string;
  label: string;
  claimTag: string;
  defaultValidityDays: number;
}

export interface CustomPassportFieldDef {
  key: string;
  label: string;
  defaultValue: string;
}

export interface SystemConfig {
  massBalanceEnforcement: MassBalanceEnforcement;
  expiryAlertDays: number;
  processRules: ProcessRuleConfig[];
  certificateTypes: CertificateTypeConfig[];
  customPassportFieldDefs: CustomPassportFieldDef[];
}

export interface PassportOriginStep {
  stepOrder: number;
  eventType: EventType;
  processLabel: string;
  location: string;
  facilityName?: string; // Redacted in PUBLIC view unless brand/auditor
  timestamp: string;
}

export interface PassportClaimItem {
  claimTag: string;
  certificateCode: string;
  certificateType: string;
  issuer: string;
  validTo: string;
  certifiedPct: number;
  status: 'VERIFIED' | 'DROPPED_EXPIRED' | 'DROPPED_OVERCLAIMED' | 'DROPPED_REVOKED';
  reason?: string;
}

export interface PassportSnapshot {
  version: number;
  generatedAt: string;
  styleCode: string;
  styleName: string;
  shipmentLotCode: string;
  brandName: string;
  buyerRegion: string;
  allocationMethod: AllocationMethod;
  fibreComposition: {
    material: string;
    pct: number;
    certifiedNote?: string;
  }[];
  verifiedClaims: PassportClaimItem[];
  droppedClaims?: PassportClaimItem[]; // Visible to BRAND / AUDITOR only
  originByProcessStep: PassportOriginStep[];
  footprintPerPiece: {
    waterLiters: number;
    energyKwh: number;
    co2eKg: number;
    totalPiecesInBatch: number;
  };
  careInstructions: string[];
  repairGuidance: string;
  endOfLifeGuidance: string;
  customFields: Record<string, string>;
  integrityProof: {
    verified: boolean;
    totalEventsChecked: number;
    rootHash: string;
    checkedAt: string;
  };
  etag: string;
}

export interface Passport {
  id: string;
  code: string;
  currentVersion: number;
  styleCode: string;
  styleName: string;
  shipmentLotId: string;
  brandId: string;
  brandName: string;
  buyerRegion: string;
  allocationMethod: AllocationMethod;
  careInstructions: string[];
  repairGuidance: string;
  endOfLifeGuidance: string;
  customFields: Record<string, string>;
  versions: PassportSnapshot[];
}

export interface TraceEdge {
  fromLotId: string;
  fromLotCode: string;
  toLotId: string;
  toLotCode: string;
  eventId: string;
  eventType: EventType;
  facilityName: string;
  facilityLocation: string;
  lossPct: number;
  massBalanceStatus: MassBalanceStatus;
  timestamp: string;
}

export interface TraceResult {
  rootLot: Lot;
  direction: 'BACKWARD' | 'FORWARD' | 'BOTH';
  depth: number;
  durationMs: number;
  lots: (Lot & { tier: number; isOrphan: boolean })[];
  edges: TraceEdge[];
  events: LotEvent[];
  affectedPassports: { id: string; code: string; styleName: string; brandName: string }[];
  certifiedMax: {
    organicPct: number;
    recycledPct: number;
  };
  issues: ComplianceIssue[];
}

export interface ImportRowReport {
  rowNumber: number;
  status: 'IMPORTED' | 'REJECTED';
  lotCode: string;
  eventType: string;
  reason?: string;
  createdEventId?: string;
}

export interface ImportBatchResult {
  batchId: string;
  fileName: string;
  importedAt: string;
  totalRows: number;
  importedCount: number;
  rejectedCount: number;
  rows: ImportRowReport[];
}

export interface DashboardSummary {
  totalLots: number;
  totalEvents: number;
  totalPassports: number;
  activeCertificates: number;
  expiringSoonCount: number;
  expiredCount: number;
  criticalIssuesCount: number;
  hashChainVerifiedPct: number;
  issues: ComplianceIssue[];
  recentImports: ImportBatchResult[];
}
