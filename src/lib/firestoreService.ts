import {
  collection,
  doc,
  FieldValue,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, db, googleAuthProvider, handleFirestoreError, OperationType } from './firebase';
import { createSeedState } from '../server/seedData';
import {
  auditSupplyChain,
  buildPassportSnapshot,
  computeEventHash,
  isCertificateValidAt,
  projectPartyForAudience,
  projectPassportSnapshotForAudience,
  projectTraceForAudience,
  toKg,
  traceLot,
  verifyLotEventsHashChain,
  type StoreState,
} from '../server/traceEngine';
import type {
  AllocationMethod,
  AudienceRole,
  Certificate,
  DashboardSummary,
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
  PartyType,
  SystemConfig,
  TraceResult,
} from '../shared/types';

export const ADMIN_EMAIL = 'hossain23105101306@diu.edu.bd';
const PUBLIC_CACHE_KEY = 'threadtrace_public_passport_cache_v1';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: 'BRAND' | 'AUDITOR';
  brandId?: string;
}

let simulateDbOutage = false;

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Timestamp) &&
    !(value instanceof FieldValue)
  ) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function savePublicCache(code: string, snapshot: PassportSnapshot, availableVersions: { version: number; generatedAt: string }[]) {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(PUBLIC_CACHE_KEY);
    const cache = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    cache[code] = {
      snapshot,
      availableVersions,
      cachedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(PUBLIC_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage quota errors
  }
}

function readPublicCache(code: string): {
  snapshot: PassportSnapshot;
  availableVersions: { version: number; generatedAt: string }[];
  cachedAt: string;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PUBLIC_CACHE_KEY);
    if (!raw) return null;
    const cache = JSON.parse(raw) as Record<
      string,
      { snapshot: PassportSnapshot; availableVersions: { version: number; generatedAt: string }[]; cachedAt: string }
    >;
    return cache[code] ?? null;
  } catch {
    return null;
  }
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

const pendingProfileSync = new Map<string, Promise<UserProfile>>();

export async function signInWithGoogle(): Promise<UserProfile> {
  try {
    const cred = await signInWithPopup(auth, googleAuthProvider);
    return syncUserProfile(cred.user);
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : '';
    if (code === 'auth/unauthorized-domain') {
      const host =
        typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      throw new Error(
        `Domain "${host}" is not authorized for Google Sign-In yet. Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains, then reload and sign in.`
      );
    }
    throw error;
  }
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function syncUserProfile(user: User): Promise<UserProfile> {
  const existingPromise = pendingProfileSync.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<UserProfile> => {
    const path = `users/${user.uid}`;
    const ref = doc(db, 'users', user.uid);
    const email = (user.email || 'user@example.com').slice(0, 200);
    const displayName = (
      user.displayName ||
      email.split('@')[0] ||
      'Operator'
    ).slice(0, 120);
    const isDefaultAdmin = Boolean(user.emailVerified && email === ADMIN_EMAIL);

    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (snap.exists()) {
      const data = snap.data();
      const role: 'BRAND' | 'AUDITOR' =
        isDefaultAdmin || data.role === 'AUDITOR' ? 'AUDITOR' : 'BRAND';

      if (isDefaultAdmin && data.role !== 'AUDITOR') {
        try {
          await updateDoc(ref, {
            role: 'AUDITOR',
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
      }

      const profile: UserProfile = {
        uid: user.uid,
        email,
        displayName: String(data.displayName || displayName).slice(0, 120),
        role,
        brandId: data.brandId ? String(data.brandId) : 'brand-nt',
      };

      if (isDefaultAdmin) {
        const adminPath = `admins/${user.uid}`;
        const adminRef = doc(db, 'admins', user.uid);
        try {
          const adminSnap = await getDoc(adminRef);
          if (!adminSnap.exists()) {
            await setDoc(adminRef, {
              uid: user.uid,
              email,
              grantedAt: serverTimestamp(),
            });
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, adminPath);
        }
      }
      return profile;
    }

    const role: 'BRAND' | 'AUDITOR' = isDefaultAdmin ? 'AUDITOR' : 'BRAND';
    const newProfile: UserProfile = {
      uid: user.uid,
      email,
      displayName,
      role,
      brandId: 'brand-nt',
    };

    try {
      await setDoc(ref, {
        ...newProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }

    if (isDefaultAdmin) {
      const adminPath = `admins/${user.uid}`;
      try {
        await setDoc(doc(db, 'admins', user.uid), {
          uid: user.uid,
          email,
          grantedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, adminPath);
      }
    }

    return newProfile;
  })().finally(() => {
    pendingProfileSync.delete(user.uid);
  });

  pendingProfileSync.set(user.uid, run);
  return run;
}

export async function checkDatabaseSeeded(): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'system_config', 'global'));
    return snap.exists();
  } catch {
    return false;
  }
}

function buildPublicPassportDoc(passport: Passport, uid: string) {
  const latest = passport.versions[passport.versions.length - 1];
  const publicLatest = projectPassportSnapshotForAudience(latest, 'PUBLIC');
  const versionsByNumber: Record<string, PassportSnapshot> = {};
  for (const v of passport.versions) {
    versionsByNumber[String(v.version)] = stripUndefined(
      projectPassportSnapshotForAudience(v, 'PUBLIC')
    );
  }
  const availableVersions = passport.versions.map((v) => ({
    version: v.version,
    generatedAt: v.generatedAt,
  }));

  savePublicCache(passport.code, publicLatest, availableVersions);

  return stripUndefined({
    code: passport.code,
    currentVersion: passport.currentVersion,
    styleCode: passport.styleCode,
    styleName: passport.styleName,
    brandName: passport.brandName,
    availableVersions,
    latestSnapshot: stripUndefined(publicLatest),
    versionsByNumber,
    publishedByUid: uid,
  });
}

async function commitBatchedOps(
  ops: Array<(batch: ReturnType<typeof writeBatch>) => void>
): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + CHUNK_SIZE);
    for (const fn of slice) {
      fn(batch);
    }
    await batch.commit();
  }
}

export async function seedDatabaseToFirestore(): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in as an Auditor to initialize the Firestore database.');

  const seed = createSeedState();
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  // Check existing documents so re-seeding / resetting never violates immutable rules
  const [
    existingPartiesSnap,
    existingLotsSnap,
    existingEventsSnap,
    existingCertsSnap,
    existingPassportsSnap,
    existingImportsSnap,
  ] = await Promise.all([
    getDocs(query(collection(db, 'parties'), limit(200))),
    getDocs(query(collection(db, 'lots'), limit(200))),
    getDocs(query(collection(db, 'lot_events'), limit(500))),
    getDocs(query(collection(db, 'certificates'), limit(200))),
    getDocs(query(collection(db, 'passports'), limit(100))),
    getDocs(query(collection(db, 'import_batches'), limit(100))),
  ]);

  const existingPartyIds = new Set(existingPartiesSnap.docs.map((d) => d.id));
  const existingLotIds = new Set(existingLotsSnap.docs.map((d) => d.id));
  const existingEventIds = new Set(existingEventsSnap.docs.map((d) => d.id));
  const existingCertIds = new Set(existingCertsSnap.docs.map((d) => d.id));
  const existingPassportIds = new Set(existingPassportsSnap.docs.map((d) => d.id));
  const existingImportIds = new Set(existingImportsSnap.docs.map((d) => d.id));

  // 1. system_config/global (allows create, update for Auditor)
  ops.push((b) =>
    b.set(
      doc(db, 'system_config', 'global'),
      stripUndefined({
        ...seed.config,
        updatedAt: serverTimestamp(),
      })
    )
  );

  // 2. parties + split confidential subcollection
  for (const p of seed.parties) {
    const { exactAddress, workerCount, unitCostUsd, contactEmail, ...publicParty } = p;
    if (!existingPartyIds.has(p.id)) {
      ops.push((b) =>
        b.set(
          doc(db, 'parties', p.id),
          stripUndefined({
            ...publicParty,
            ownerUid: uid,
            createdAt: serverTimestamp(),
          })
        )
      );
    }
    if (
      exactAddress !== undefined ||
      workerCount !== undefined ||
      unitCostUsd !== undefined ||
      contactEmail !== undefined
    ) {
      ops.push((b) =>
        b.set(
          doc(db, 'parties', p.id, 'confidential', 'details'),
          stripUndefined({
            exactAddress,
            workerCount,
            unitCostUsd,
            contactEmail,
            updatedAt: serverTimestamp(),
          })
        )
      );
    }
  }

  // 3. lots
  const lotBrandMap = new Map<string, string>();
  for (const l of seed.lots) {
    lotBrandMap.set(l.id, l.brandId);
    if (!existingLotIds.has(l.id)) {
      ops.push((b) =>
        b.set(
          doc(db, 'lots', l.id),
          stripUndefined({
            ...l,
            ownerUid: uid,
            createdAt: serverTimestamp(),
          })
        )
      );
    } else {
      ops.push((b) =>
        b.update(doc(db, 'lots', l.id), {
          quantity: l.quantity,
          unit: l.unit,
          status: l.status,
        })
      );
    }
  }

  // 4. immutable lot_events (append-only: only create if missing)
  for (const ev of seed.events) {
    if (existingEventIds.has(ev.id)) continue;
    const brandId = lotBrandMap.get(ev.lotId) ?? 'brand-nt';
    ops.push((b) =>
      b.set(
        doc(db, 'lot_events', ev.id),
        stripUndefined({
          ...ev,
          brandId,
          ownerUid: uid,
        })
      )
    );
  }

  // 5. certificates
  for (const c of seed.certificates) {
    if (!existingCertIds.has(c.id)) {
      const brandId =
        c.targetType === 'LOT' ? lotBrandMap.get(c.targetId) ?? 'SHARED' : 'SHARED';
      ops.push((b) =>
        b.set(
          doc(db, 'certificates', c.id),
          stripUndefined({
            ...c,
            brandId,
            ownerUid: uid,
          })
        )
      );
    } else {
      ops.push((b) =>
        b.update(doc(db, 'certificates', c.id), { revoked: c.revoked })
      );
    }
  }

  // 6. passports & redacted public_passports
  for (const p of seed.passports) {
    if (!existingPassportIds.has(p.id)) {
      ops.push((b) =>
        b.set(
          doc(db, 'passports', p.id),
          stripUndefined({
            ...p,
            ownerUid: uid,
            updatedAt: serverTimestamp(),
          })
        )
      );
    } else {
      ops.push((b) =>
        b.update(
          doc(db, 'passports', p.id),
          stripUndefined({
            currentVersion: p.currentVersion,
            allocationMethod: p.allocationMethod,
            versions: p.versions,
            customFields: p.customFields,
            updatedAt: serverTimestamp(),
          })
        )
      );
    }
    ops.push((b) =>
      b.set(
        doc(db, 'public_passports', p.code),
        {
          ...buildPublicPassportDoc(p, uid),
          updatedAt: serverTimestamp(),
        }
      )
    );
  }

  // 7. import_batches (append-only: only create if missing)
  for (const imp of seed.importHistory) {
    if (existingImportIds.has(imp.batchId)) continue;
    ops.push((b) =>
      b.set(
        doc(db, 'import_batches', imp.batchId),
        stripUndefined({
          ...imp,
          brandId: 'brand-nt',
          ownerUid: uid,
        })
      )
    );
  }

  try {
    await commitBatchedOps(ops);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'seedDatabaseToFirestore');
  }
}

export async function loadStoreStateFromFirestore(
  audience: AudienceRole,
  brandId?: string
): Promise<StoreState & { isSeeded: boolean }> {
  const emptySeed = createSeedState();
  const baseConfig = emptySeed.config;

  // PUBLIC view reads ONLY /public_passports and /system_config/global
  if (audience === 'PUBLIC') {
    try {
      const pubSnap = await getDocs(query(collection(db, 'public_passports'), limit(100)));
      const passports: Passport[] = pubSnap.docs.map((d) => {
        const data = d.data();
        const versionsMap = (data.versionsByNumber || {}) as Record<string, PassportSnapshot>;
        const versions = Object.values(versionsMap).sort((a, b) => a.version - b.version);
        if (versions.length === 0 && data.latestSnapshot) {
          versions.push(data.latestSnapshot as PassportSnapshot);
        }
        const latest = versions[versions.length - 1];
        if (latest) {
          savePublicCache(
            String(data.code),
            latest,
            (data.availableVersions as { version: number; generatedAt: string }[]) || [
              { version: latest.version, generatedAt: latest.generatedAt },
            ]
          );
        }
        return {
          id: d.id,
          code: String(data.code),
          currentVersion: Number(data.currentVersion || 1),
          styleCode: String(data.styleCode),
          styleName: String(data.styleName),
          shipmentLotId: latest?.shipmentLotCode || '',
          brandId: '',
          brandName: String(data.brandName),
          buyerRegion: latest?.buyerRegion || 'European Union',
          allocationMethod: latest?.allocationMethod || 'BY_MASS',
          careInstructions: latest?.careInstructions || [],
          repairGuidance: latest?.repairGuidance || '',
          endOfLifeGuidance: latest?.endOfLifeGuidance || '',
          customFields: latest?.customFields || {},
          versions,
        };
      });

      return {
        parties: [],
        lots: [],
        events: [],
        certificates: [],
        passports,
        config: baseConfig,
        importHistory: [],
        isSeeded: passports.length > 0,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'public_passports');
    }
  }

  // Signed-in BRAND or AUDITOR workspace
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return {
      parties: [],
      lots: [],
      events: [],
      certificates: [],
      passports: [],
      config: baseConfig,
      importHistory: [],
      isSeeded: false,
    };
  }

  let config = baseConfig;
  let isSeeded = false;
  try {
    const cfgSnap = await getDoc(doc(db, 'system_config', 'global'));
    if (cfgSnap.exists()) {
      isSeeded = true;
      const d = cfgSnap.data();
      config = {
        massBalanceEnforcement: d.massBalanceEnforcement || 'FLAG',
        expiryAlertDays: Number(d.expiryAlertDays || 30),
        processRules: d.processRules || baseConfig.processRules,
        certificateTypes: d.certificateTypes || baseConfig.certificateTypes,
        customPassportFieldDefs: d.customPassportFieldDefs || baseConfig.customPassportFieldDefs,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'system_config/global');
  }

  if (!isSeeded) {
    return {
      parties: [],
      lots: [],
      events: [],
      certificates: [],
      passports: [],
      config,
      importHistory: [],
      isSeeded: false,
    };
  }

  const effectiveBrand = brandId || 'brand-nt';

  // Fetch parties
  let parties: Party[] = [];
  try {
    const pSnap = await getDocs(query(collection(db, 'parties'), limit(200)));
    parties = pSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        code: String(data.code),
        name: String(data.name),
        type: data.type as PartyType,
        country: String(data.country),
        region: String(data.region),
        parentFacilityId: data.parentFacilityId ? String(data.parentFacilityId) : undefined,
      };
    });

    // Only AUDITOR reads the isolated confidential subcollection (enforced by firestore.rules!)
    if (audience === 'AUDITOR') {
      await Promise.all(
        parties.map(async (party) => {
          try {
            const confSnap = await getDoc(doc(db, 'parties', party.id, 'confidential', 'details'));
            if (confSnap.exists()) {
              const c = confSnap.data();
              party.exactAddress = c.exactAddress;
              party.workerCount = c.workerCount;
              party.unitCostUsd = c.unitCostUsd;
              party.contactEmail = c.contactEmail;
            }
          } catch {
            // Skip if document doesn't exist
          }
        })
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'parties');
  }

  // Fetch lots (brand-scoped query for BRAND)
  let lots: Lot[] = [];
  try {
    const lotsQ =
      audience === 'BRAND'
        ? query(collection(db, 'lots'), where('brandId', '==', effectiveBrand), limit(200))
        : query(collection(db, 'lots'), limit(200));
    const lSnap = await getDocs(lotsQ);
    lots = lSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        code: String(data.code),
        materialType: String(data.materialType),
        stage: data.stage as LotStage,
        quantity: Number(data.quantity),
        unit: data.unit as LotUnit,
        kgPerPiece: Number(data.kgPerPiece),
        brandId: String(data.brandId),
        styleCode: String(data.styleCode),
        status: data.status as Lot['status'],
        recycledPctDeclared: Number(data.recycledPctDeclared),
        organicPctDeclared: Number(data.organicPctDeclared),
        createdAt: toIsoString(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'lots');
  }

  // Fetch events
  let events: LotEvent[] = [];
  try {
    const evQ =
      audience === 'BRAND'
        ? query(collection(db, 'lot_events'), where('brandId', '==', effectiveBrand), limit(500))
        : query(collection(db, 'lot_events'), limit(500));
    const evSnap = await getDocs(evQ);
    events = evSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        lotId: String(data.lotId),
        inputLotIds: (data.inputLotIds as string[]) || [],
        outputLotIds: (data.outputLotIds as string[]) || [],
        eventType: data.eventType as EventType,
        facilityId: String(data.facilityId),
        lineId: data.lineId ? String(data.lineId) : undefined,
        inputQty: Number(data.inputQty),
        inputUnit: data.inputUnit as LotUnit,
        outputQty: Number(data.outputQty),
        outputUnit: data.outputUnit as LotUnit,
        lossPct: Number(data.lossPct),
        allowedLossPct: Number(data.allowedLossPct),
        massBalanceStatus: data.massBalanceStatus as MassBalanceStatus,
        massBalanceReason: data.massBalanceReason ? String(data.massBalanceReason) : undefined,
        timestamp: String(data.timestamp),
        operator: String(data.operator),
        notes: data.notes ? String(data.notes) : undefined,
        waterLiters: Number(data.waterLiters),
        energyKwh: Number(data.energyKwh),
        co2eKg: Number(data.co2eKg),
        sequence: Number(data.sequence),
        prevHash: String(data.prevHash),
        eventHash: String(data.eventHash),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'lot_events');
  }

  // Fetch certificates
  let certificates: Certificate[] = [];
  try {
    const certQ =
      audience === 'BRAND'
        ? query(
            collection(db, 'certificates'),
            where('brandId', 'in', [effectiveBrand, 'SHARED']),
            limit(200)
          )
        : query(collection(db, 'certificates'), limit(200));
    const cSnap = await getDocs(certQ);
    certificates = cSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        code: String(data.code),
        type: String(data.type),
        title: String(data.title),
        issuer: String(data.issuer),
        scope: String(data.scope),
        attachmentName: String(data.attachmentName),
        attachmentSizeKb: Number(data.attachmentSizeKb),
        targetType: data.targetType as 'SUPPLIER' | 'LOT',
        targetId: String(data.targetId),
        validFrom: String(data.validFrom),
        validTo: String(data.validTo),
        revoked: Boolean(data.revoked),
        claimTag: String(data.claimTag),
        certifiedPct: Number(data.certifiedPct),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'certificates');
  }

  // Fetch passports
  let passports: Passport[] = [];
  try {
    const passQ =
      audience === 'BRAND'
        ? query(collection(db, 'passports'), where('brandId', '==', effectiveBrand), limit(100))
        : query(collection(db, 'passports'), limit(100));
    const pSnap = await getDocs(passQ);
    passports = pSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        code: String(data.code),
        currentVersion: Number(data.currentVersion),
        styleCode: String(data.styleCode),
        styleName: String(data.styleName),
        shipmentLotId: String(data.shipmentLotId),
        brandId: String(data.brandId),
        brandName: String(data.brandName),
        buyerRegion: String(data.buyerRegion),
        allocationMethod: data.allocationMethod as AllocationMethod,
        careInstructions: (data.careInstructions as string[]) || [],
        repairGuidance: String(data.repairGuidance || ''),
        endOfLifeGuidance: String(data.endOfLifeGuidance || ''),
        customFields: (data.customFields as Record<string, string>) || {},
        versions: (data.versions as PassportSnapshot[]) || [],
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'passports');
  }

  // Fetch import_batches
  let importHistory: StoreState['importHistory'] = [];
  try {
    const impQ =
      audience === 'BRAND'
        ? query(
            collection(db, 'import_batches'),
            where('brandId', '==', effectiveBrand),
            limit(50)
          )
        : query(collection(db, 'import_batches'), limit(50));
    const iSnap = await getDocs(impQ);
    importHistory = iSnap.docs
      .map((d) => d.data() as StoreState['importHistory'][number])
      .sort((a, b) => Date.parse(b.importedAt) - Date.parse(a.importedAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'import_batches');
  }

  return {
    parties,
    lots,
    events,
    certificates,
    passports,
    config,
    importHistory,
    isSeeded: true,
  };
}

export function buildDashboardFromState(
  state: StoreState,
  audience: AudienceRole,
  brandId?: string
): DashboardSummary {
  const nowIso = new Date().toISOString();
  const scopedLots =
    audience === 'BRAND' && brandId
      ? state.lots.filter((l) => l.brandId === brandId)
      : state.lots;
  const scopedLotIds = new Set(scopedLots.map((l) => l.id));
  const scopedEvents =
    audience === 'BRAND' && brandId
      ? state.events.filter((e) => scopedLotIds.has(e.lotId))
      : state.events;
  const scopedPassports =
    audience === 'BRAND' && brandId
      ? state.passports.filter((p) => p.brandId === brandId)
      : state.passports;

  const allIssues = audience === 'PUBLIC' ? [] : auditSupplyChain(state, nowIso);
  const issues =
    audience === 'BRAND' && brandId
      ? allIssues.filter((i) => !i.brandId || i.brandId === brandId)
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
    recentImports: audience === 'PUBLIC' ? [] : state.importHistory.slice(0, 5),
  };
}

export const firestoreApi = {
  getDbOutageSimulated: () => simulateDbOutage,

  setDbOutageSimulated: (down: boolean) => {
    simulateDbOutage = down;
    return simulateDbOutage;
  },

  traceLotFromState: (
    state: StoreState,
    lotId: string,
    direction: 'BOTH' | 'BACKWARD' | 'FORWARD',
    audience: AudienceRole
  ): TraceResult | null => {
    const trace = traceLot(state, lotId, direction);
    if (!trace) return null;
    return projectTraceForAudience(trace, audience);
  },

  verifyLotFromState: (state: StoreState, lotId: string) => {
    const targetLot = state.lots.find((l) => l.id === lotId || l.code === lotId);
    if (!targetLot) throw new Error('Lot not found');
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

  getPassportSnapshot: async (
    state: StoreState,
    code: string,
    audience: AudienceRole,
    version?: number
  ): Promise<{
    code: string;
    availableVersions: { version: number; generatedAt: string }[];
    servedFromCache: boolean;
    snapshot: PassportSnapshot;
  }> => {
    // QA4: When DB outage is simulated (or offline), serve from read-through edge cache
    if (simulateDbOutage) {
      const cached = readPublicCache(code);
      if (!cached) {
        throw new Error('Database is simulated offline and this passport is not cached yet.');
      }
      return {
        code,
        availableVersions: cached.availableVersions,
        servedFromCache: true,
        snapshot: projectPassportSnapshotForAudience(cached.snapshot, audience),
      };
    }

    if (audience === 'PUBLIC') {
      try {
        const snap = await getDoc(doc(db, 'public_passports', code));
        if (snap.exists()) {
          const data = snap.data();
          const versionsByNumber = (data.versionsByNumber || {}) as Record<
            string,
            PassportSnapshot
          >;
          const chosen = version
            ? versionsByNumber[String(version)]
            : (data.latestSnapshot as PassportSnapshot);
          if (!chosen) throw new Error(`Version ${version} not found for ${code}.`);
          const availableVersions =
            (data.availableVersions as { version: number; generatedAt: string }[]) || [];
          savePublicCache(code, data.latestSnapshot as PassportSnapshot, availableVersions);
          return {
            code,
            availableVersions,
            servedFromCache: false,
            snapshot: projectPassportSnapshotForAudience(chosen, 'PUBLIC'),
          };
        }
      } catch (error) {
        const cached = readPublicCache(code);
        if (cached) {
          return {
            code,
            availableVersions: cached.availableVersions,
            servedFromCache: true,
            snapshot: projectPassportSnapshotForAudience(cached.snapshot, 'PUBLIC'),
          };
        }
        handleFirestoreError(error, OperationType.GET, `public_passports/${code}`);
      }
    }

    const passport = state.passports.find((p) => p.code === code || p.id === code);
    if (!passport) {
      throw new Error(`Passport "${code}" not found.`);
    }
    const chosen = version
      ? passport.versions.find((v) => v.version === version)
      : passport.versions[passport.versions.length - 1];
    if (!chosen) throw new Error(`Version ${version} not found on ${code}.`);

    return {
      code: passport.code,
      availableVersions: passport.versions.map((v) => ({
        version: v.version,
        generatedAt: v.generatedAt,
      })),
      servedFromCache: false,
      snapshot: projectPassportSnapshotForAudience(chosen, audience),
    };
  },

  addParty: async (input: Omit<Party, 'id'>): Promise<Party> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');
    const id = `pty-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { exactAddress, workerCount, unitCostUsd, contactEmail, ...publicFields } = input;
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'parties', id),
      stripUndefined({
        ...publicFields,
        id,
        ownerUid: uid,
        createdAt: serverTimestamp(),
      })
    );
    if (
      exactAddress !== undefined ||
      workerCount !== undefined ||
      unitCostUsd !== undefined ||
      contactEmail !== undefined
    ) {
      batch.set(
        doc(db, 'parties', id, 'confidential', 'details'),
        stripUndefined({
          exactAddress,
          workerCount,
          unitCostUsd,
          contactEmail,
          updatedAt: serverTimestamp(),
        })
      );
    }
    try {
      await batch.commit();
      return { ...input, id };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `parties/${id}`);
    }
  },

  recordLotEvent: async (
    state: StoreState,
    input: {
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
  ): Promise<{ event: LotEvent; createdLots: Lot[]; message: string }> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');

    const nowIso = new Date().toISOString();
    const kgPerPiece = input.kgPerPiece && input.kgPerPiece > 0 ? input.kgPerPiece : 0.28;
    const rule = state.config.processRules.find((r) => r.eventType === input.eventType);
    const allowedLossPct = rule?.maxLossPct ?? 5;

    const inKg = toKg(input.inputQty, input.inputUnit, kgPerPiece);
    const outKg = toKg(input.outputQty, input.outputUnit, kgPerPiece);
    const lossPct = Number(Math.max(0, inKg > 0 ? ((inKg - outKg) / inKg) * 100 : 0).toFixed(2));

    let massBalanceStatus: MassBalanceStatus = 'PASS';
    let massBalanceReason: string | undefined;

    if (
      input.eventType !== 'RECEIVE' &&
      input.eventType !== 'CORRECTION' &&
      lossPct > allowedLossPct
    ) {
      massBalanceReason = `Calculated loss ${lossPct}% (${outKg.toFixed(1)} kg out vs ${inKg.toFixed(1)} kg in) exceeds ${allowedLossPct}% limit for ${input.eventType}.`;
      if (state.config.massBalanceEnforcement === 'BLOCK') {
        throw new Error(massBalanceReason);
      }
      massBalanceStatus = 'FLAGGED';
    }

    const batch = writeBatch(db);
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
        createdLots.push(newLot);
        outputLotIds.push(lotId);
        batch.set(
          doc(db, 'lots', lotId),
          stripUndefined({ ...newLot, ownerUid: uid, createdAt: serverTimestamp() })
        );
      }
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
      createdLots.push(newLot);
      outputLotIds.push(lotId);
      batch.set(
        doc(db, 'lots', lotId),
        stripUndefined({ ...newLot, ownerUid: uid, createdAt: serverTimestamp() })
      );
    }

    const primaryLotId = outputLotIds[0];
    const existingLotEvents = state.events
      .filter((e) => e.lotId === primaryLotId)
      .sort((a, b) => a.sequence - b.sequence);
    const prevEvent = existingLotEvents[existingLotEvents.length - 1];
    const prevHash = prevEvent ? prevEvent.eventHash : 'GENESIS';
    const sequence = prevEvent ? prevEvent.sequence + 1 : 1;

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
      waterLiters: Number((inKg * (rule?.waterLPerKg ?? 1)).toFixed(2)),
      energyKwh: Number((inKg * (rule?.energyKwhPerKg ?? 0.5)).toFixed(2)),
      co2eKg: Number((inKg * (rule?.co2eKgPerKg ?? 0.4)).toFixed(2)),
      sequence,
    };

    const eventHash = computeEventHash(prevHash, corePayload);
    const fullEvent: LotEvent = { ...corePayload, prevHash, eventHash };

    batch.set(
      doc(db, 'lot_events', eventId),
      stripUndefined({
        ...fullEvent,
        brandId: input.brandId,
        ownerUid: uid,
      })
    );

    try {
      await batch.commit();
      return {
        event: fullEvent,
        createdLots,
        message:
          massBalanceStatus === 'FLAGGED'
            ? `Event recorded with mass balance flag: ${massBalanceReason}`
            : 'Immutable hash-chained event recorded in Firestore.',
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `lot_events/${eventId}`);
    }
  },

  addCertificateAndSyncPassports: async (
    state: StoreState,
    input: Omit<Certificate, 'id' | 'revoked'>,
    fallbackBrandId?: string
  ): Promise<void> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');
    const id = `cert-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const targetLot =
      input.targetType === 'LOT'
        ? state.lots.find((l) => l.id === input.targetId)
        : undefined;
    const brandId = targetLot?.brandId || fallbackBrandId || 'SHARED';

    const cert: Certificate = { ...input, id, revoked: false };
    const nextState: StoreState = {
      ...state,
      certificates: [...state.certificates, cert],
    };

    const batch = writeBatch(db);
    batch.set(
      doc(db, 'certificates', id),
      stripUndefined({ ...cert, brandId, ownerUid: uid })
    );

    await appendRecomputedPassportUpdates(batch, nextState, uid);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `certificates/${id}`);
    }
  },

  toggleCertificateRevokeAndSync: async (
    state: StoreState,
    certId: string
  ): Promise<void> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');
    const existing = state.certificates.find((c) => c.id === certId);
    if (!existing) throw new Error('Certificate not found.');

    const nextRevoked = !existing.revoked;
    const nextState: StoreState = {
      ...state,
      certificates: state.certificates.map((c) =>
        c.id === certId ? { ...c, revoked: nextRevoked } : c
      ),
    };

    const batch = writeBatch(db);
    batch.update(doc(db, 'certificates', certId), { revoked: nextRevoked });
    await appendRecomputedPassportUpdates(batch, nextState, uid);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `certificates/${certId}`);
    }
  },

  bumpPassportVersion: async (
    state: StoreState,
    passportId: string,
    allocationMethod: AllocationMethod
  ): Promise<void> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');
    const existing = state.passports.find((p) => p.id === passportId || p.code === passportId);
    if (!existing) throw new Error('Passport not found.');

    const updatedPassport: Passport = {
      ...existing,
      allocationMethod,
      currentVersion: existing.versions.length + 1,
      versions: [...existing.versions],
    };
    const snap = buildPassportSnapshot(
      state,
      updatedPassport,
      updatedPassport.currentVersion,
      new Date().toISOString()
    );
    updatedPassport.versions.push(snap);

    const batch = writeBatch(db);
    batch.update(
      doc(db, 'passports', updatedPassport.id),
      stripUndefined({
        currentVersion: updatedPassport.currentVersion,
        allocationMethod: updatedPassport.allocationMethod,
        versions: updatedPassport.versions,
        updatedAt: serverTimestamp(),
      })
    );
    batch.set(doc(db, 'public_passports', updatedPassport.code), {
      ...buildPublicPassportDoc(updatedPassport, uid),
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `passports/${updatedPassport.id}`);
    }
  },

  updateConfigAndSyncPassports: async (
    state: StoreState,
    nextConfig: SystemConfig
  ): Promise<void> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');
    const nextState: StoreState = {
      ...state,
      config: nextConfig,
    };

    const batch = writeBatch(db);
    batch.set(
      doc(db, 'system_config', 'global'),
      stripUndefined({
        ...nextConfig,
        updatedAt: serverTimestamp(),
      })
    );
    await appendRecomputedPassportUpdates(batch, nextState, uid);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'system_config/global');
    }
  },

  importCsvToFirestore: async (
    state: StoreState,
    fileName: string,
    csvText: string,
    activeBrandId?: string
  ): Promise<ImportBatchResult> => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Authentication required.');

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

    // Support both comma-separated CSV and tab-separated Excel paste
    const delimiter = lines[0].includes('\t') ? '\t' : ',';
    const header = lines[0].toLowerCase().split(delimiter).map((h) => h.trim());
    const hasHeader = header.includes('lotcode') || header.includes('eventtype');
    const dataLines = hasHeader ? lines.slice(1) : lines;

    const validEventTypes = new Set([
      'RECEIVE',
      'CUT',
      'SEW',
      'WASH_DYE',
      'FINISH',
      'PACK',
      'SHIP',
      'CORRECTION',
    ]);
    const validUnits = new Set(['kg', 'pieces', 'cartons']);

    const workingLots = [...state.lots];
    const workingEvents = [...state.events];
    const batch = writeBatch(db);
    let batchBrandId = activeBrandId || 'brand-nt';

    for (let idx = 0; idx < dataLines.length; idx++) {
      const line = dataLines[idx];
      const rowNumber = idx + (hasHeader ? 2 : 1);
      const cols = line.split(delimiter).map((c) => c.trim());
      if (cols.length < 11) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode: cols[0] || '(missing)',
          eventType: cols[2] || '(missing)',
          reason: `Expected at least 11 columns, found ${cols.length}.`,
        });
        continue;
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
        continue;
      }

      if (!validUnits.has(inputUnitRaw) || !validUnits.has(outputUnitRaw)) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Invalid unit (${inputUnitRaw} / ${outputUnitRaw}). Allowed: kg, pieces, cartons.`,
        });
        continue;
      }

      const inputQty = Number(inputQtyStr);
      const outputQty = Number(outputQtyStr);
      if (!Number.isFinite(inputQty) || inputQty <= 0 || !Number.isFinite(outputQty) || outputQty <= 0) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Quantities must be positive numbers.`,
        });
        continue;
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
        continue;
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
        continue;
      }

      if (activeBrandId && brand.id !== activeBrandId) {
        reportRows.push({
          rowNumber,
          status: 'REJECTED',
          lotCode,
          eventType,
          reason: `Brand isolation: row belongs to ${brand.name}, not active brand tenant.`,
        });
        continue;
      }
      batchBrandId = brand.id;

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
          continue;
        }
        const parentLot = workingLots.find((l) => l.code === parentLotCode || l.id === parentLotCode);
        if (!parentLot) {
          reportRows.push({
            rowNumber,
            status: 'REJECTED',
            lotCode,
            eventType,
            reason: `Parent lot "${parentLotCode}" does not exist.`,
          });
          continue;
        }
        inputLotIds.push(parentLot.id);
      }

      const rule = state.config.processRules.find((r) => r.eventType === eventType);
      const allowedLossPct = rule?.maxLossPct ?? 5;
      const inKg = toKg(inputQty, inputUnitRaw as LotUnit, 0.28);
      const outKg = toKg(outputQty, outputUnitRaw as LotUnit, 0.28);
      const lossPct = Number((inKg > 0 ? Math.max(0, ((inKg - outKg) / inKg) * 100) : 0).toFixed(2));
      let massBalanceStatus: MassBalanceStatus = 'PASS';
      let massBalanceReason: string | undefined;

      if (eventType !== 'RECEIVE' && lossPct > allowedLossPct) {
        massBalanceReason = `Loss ${lossPct}% exceeds ${allowedLossPct}% limit for ${eventType}.`;
        if (state.config.massBalanceEnforcement === 'BLOCK') {
          reportRows.push({
            rowNumber,
            status: 'REJECTED',
            lotCode,
            eventType,
            reason: `Mass balance blocked: ${massBalanceReason}`,
          });
          continue;
        }
        massBalanceStatus = 'FLAGGED';
      }

      const nowIso = new Date().toISOString();
      const lotId = `lot-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
      const newLot: Lot = {
        id: lotId,
        code: lotCode,
        materialType: materialType || 'Imported Garment Lot',
        stage: inferStageFromEvent(eventType),
        quantity: outputQty,
        unit: outputUnitRaw as LotUnit,
        kgPerPiece: 0.28,
        brandId: brand.id,
        styleCode: styleCode || 'BD-IMP-2026',
        status:
          massBalanceStatus === 'FLAGGED'
            ? 'FLAGGED'
            : eventType === 'SHIP'
              ? 'SHIPPED'
              : 'ACTIVE',
        recycledPctDeclared: 0,
        organicPctDeclared: 0,
        createdAt: nowIso,
      };
      workingLots.push(newLot);
      batch.set(
        doc(db, 'lots', lotId),
        stripUndefined({ ...newLot, ownerUid: uid, createdAt: serverTimestamp() })
      );

      const eventId = `ev-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
      const corePayload = {
        id: eventId,
        lotId,
        inputLotIds,
        outputLotIds: [lotId],
        eventType,
        facilityId: facility.id,
        inputQty,
        inputUnit: inputUnitRaw as LotUnit,
        outputQty,
        outputUnit: outputUnitRaw as LotUnit,
        lossPct,
        allowedLossPct,
        massBalanceStatus,
        massBalanceReason,
        timestamp: nowIso,
        operator,
        notes: `Imported from ${fileName} (row ${rowNumber})`,
        waterLiters: Number((inKg * (rule?.waterLPerKg ?? 1)).toFixed(2)),
        energyKwh: Number((inKg * (rule?.energyKwhPerKg ?? 0.5)).toFixed(2)),
        co2eKg: Number((inKg * (rule?.co2eKgPerKg ?? 0.4)).toFixed(2)),
        sequence: 1,
      };
      const eventHash = computeEventHash('GENESIS', corePayload);
      const fullEvent: LotEvent = { ...corePayload, prevHash: 'GENESIS', eventHash };
      workingEvents.push(fullEvent);

      batch.set(
        doc(db, 'lot_events', eventId),
        stripUndefined({ ...fullEvent, brandId: brand.id, ownerUid: uid })
      );

      reportRows.push({
        rowNumber,
        status: 'IMPORTED',
        lotCode,
        eventType,
        createdEventId: eventId,
        reason: massBalanceReason,
      });
    }

    const batchId = `imp-${Date.now()}`;
    const result: ImportBatchResult = {
      batchId,
      fileName,
      importedAt: new Date().toISOString(),
      totalRows: dataLines.length,
      importedCount: reportRows.filter((r) => r.status === 'IMPORTED').length,
      rejectedCount: reportRows.filter((r) => r.status === 'REJECTED').length,
      rows: reportRows,
    };

    batch.set(
      doc(db, 'import_batches', batchId),
      stripUndefined({
        ...result,
        rows: result.rows.slice(0, 200),
        brandId: batchBrandId,
        ownerUid: uid,
      })
    );

    try {
      await batch.commit();
      return result;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `import_batches/${batchId}`);
    }
  },
};

async function appendRecomputedPassportUpdates(
  batch: ReturnType<typeof writeBatch>,
  state: StoreState,
  uid: string
) {
  const nowIso = new Date().toISOString();
  for (const passport of state.passports) {
    const nextVersion = passport.versions.length + 1;
    const snap = buildPassportSnapshot(state, passport, nextVersion, nowIso);
    const updatedPassport: Passport = {
      ...passport,
      currentVersion: nextVersion,
      versions: [...passport.versions, snap],
    };

    batch.update(
      doc(db, 'passports', passport.id),
      stripUndefined({
        currentVersion: nextVersion,
        versions: updatedPassport.versions,
        updatedAt: serverTimestamp(),
      })
    );
    batch.set(doc(db, 'public_passports', passport.code), {
      ...buildPublicPassportDoc(updatedPassport, uid),
      updatedAt: serverTimestamp(),
    });
  }
}
