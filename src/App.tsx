import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Database, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import { api, type ApiContext } from './lib/api';
import { auth } from './lib/firebase';
import { signInWithGoogle, signOutUser, syncUserProfile, type UserProfile } from './lib/firestoreService';
import type {
  AudienceRole,
  Certificate,
  DashboardSummary,
  Lot,
  LotEvent,
  Passport,
  Party,
  SystemConfig,
} from './shared/types';
import { OverviewView } from './components/OverviewView';
import { LineageView } from './components/LineageView';
import { LotsEventsView } from './components/LotsEventsView';
import { EvidenceView } from './components/EvidenceView';
import { PassportsView } from './components/PassportsView';
import { BulkImportView } from './components/BulkImportView';
import { ConfigView } from './components/ConfigView';

type ActiveTab = 'overview' | 'lineage' | 'lots' | 'evidence' | 'passports' | 'import' | 'config';

export default function App() {
  const initialPassportParam = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('passport');
  }, []);

  const [authReady, setAuthReady] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [audience, setAudience] = useState<AudienceRole>(initialPassportParam ? 'PUBLIC' : 'PUBLIC');
  const [brandId, setBrandId] = useState<string>('brand-nt');
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialPassportParam ? 'passports' : 'passports');
  const [selectedLotId, setSelectedLotId] = useState<string>('lot-shp-01');
  const [selectedPassportCode, setSelectedPassportCode] = useState<string>(
    initialPassportParam || ''
  );
  const [showEventModal, setShowEventModal] = useState(false);

  const [summary, setSummary] = useState<(DashboardSummary & { isSeeded?: boolean }) | null>(null);
  const [lots, setLots] = useState<Lot[]>([]);
  const [events, setEvents] = useState<LotEvent[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [certificates, setCertificates] = useState<
    (Certificate & {
      validity: { valid: boolean; reason?: string; daysRemaining: number };
      targetLabel: string;
    })[]
  >([]);
  const [passports, setPassports] = useState<Passport[]>([]);
  const [config, setConfig] = useState<SystemConfig | null>(null);
  const [dbOutageSimulated, setDbOutageSimulated] = useState(false);
  const [isSeeded, setIsSeeded] = useState<boolean>(true);
  const [seeding, setSeeding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUserProfile(null);
        setAudience('PUBLIC');
        if (!initialPassportParam) {
          setActiveTab('passports');
        }
        api.invalidateCache();
        setAuthReady(true);
        return;
      }

      try {
        const profile = await syncUserProfile(fbUser);
        setUserProfile(profile);
        if (!initialPassportParam) {
          setAudience(profile.role);
          setActiveTab('overview');
        }
        if (profile.brandId) {
          setBrandId(profile.brandId);
        }
        api.invalidateCache();
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to load operator profile.');
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, [initialPassportParam]);

  const ctx: ApiContext = useMemo(
    () => ({
      audience,
      brandId: audience === 'BRAND' ? brandId : undefined,
    }),
    [audience, brandId]
  );

  const loadAll = useCallback(async () => {
    if (!authReady) return;
    setLoading(true);
    setLoadError(null);
    try {
      const health = await api.getHealth();
      setDbOutageSimulated(health.dbOutageSimulated);

      if (health.dbOutageSimulated) {
        setLoading(false);
        return;
      }

      await api.refreshState(ctx);
      const [dashRes, lotsRes, partiesRes, certsRes, passportsRes, cfgRes] = await Promise.all([
        api.getDashboard(ctx),
        api.getLots(ctx, { pageSize: 100 }),
        api.getParties(ctx),
        api.getCertificates(ctx),
        api.getPassports(ctx),
        api.getConfig(ctx),
      ]);

      setSummary(dashRes);
      setIsSeeded(dashRes.isSeeded);
      setLots(lotsRes.items);
      setEvents(lotsRes.events);
      setParties(partiesRes.items);
      setCertificates(certsRes.items);
      setPassports(passportsRes.items);
      setConfig(cfgRes);

      if (lotsRes.items.length > 0 && !lotsRes.items.some((l) => l.id === selectedLotId)) {
        setSelectedLotId(lotsRes.items[0].id);
      }
      if (passportsRes.items.length > 0 && !passportsRes.items.some((p) => p.code === selectedPassportCode)) {
        setSelectedPassportCode(passportsRes.items[0].code);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load workspace data.');
    } finally {
      setLoading(false);
    }
  }, [authReady, ctx, selectedLotId, selectedPassportCode]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const profile = await signInWithGoogle();
      setUserProfile(profile);
      setAudience(profile.role);
      setActiveTab('overview');
      api.invalidateCache();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    setUserProfile(null);
    setAudience('PUBLIC');
    setActiveTab('passports');
    api.invalidateCache();
  };

  const handleSeedDatabase = async () => {
    setSeeding(true);
    setLoadError(null);
    try {
      await api.initializeSeedData(ctx);
      await loadAll();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to initialize sample dataset.');
    } finally {
      setSeeding(false);
    }
  };

  const handleAudienceSwitch = (role: AudienceRole) => {
    if (role !== 'PUBLIC' && !userProfile) {
      handleSignIn();
      return;
    }
    if (role === 'AUDITOR' && userProfile?.role !== 'AUDITOR') {
      setAuthError('Auditor access requires an authorized auditor account.');
      return;
    }
    setAuthError(null);
    setAudience(role);
    api.invalidateCache();
  };

  const brands = useMemo(() => parties.filter((p) => p.type === 'BRAND'), [parties]);

  const handleInspectLot = (lotId: string) => {
    setSelectedLotId(lotId);
    setActiveTab('lineage');
  };

  const handleOpenPassport = (code: string) => {
    setSelectedPassportCode(code);
    setActiveTab('passports');
  };

  const primaryNav: { id: ActiveTab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'lineage', label: 'Lineage' },
    { id: 'lots', label: 'Lots & Events' },
    { id: 'evidence', label: 'Evidence' },
    { id: 'passports', label: 'Passports' },
  ];

  const requiresSignIn = !userProfile && activeTab !== 'passports';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-[1400px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element brand wordmark */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab(userProfile ? 'overview' : 'passports');
            }}
            className="text-lg font-display font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ThreadTrace
          </a>

          {/* Zone 2: 5 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium" aria-label="Primary navigation">
            {primaryNav.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                    active
                      ? 'text-slate-900 border-blue-700'
                      : 'text-slate-600 border-transparent hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            {!userProfile ? (
              <button
                type="button"
                disabled={signingIn}
                onClick={handleSignIn}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <LogIn className="w-3.5 h-3.5" />
                {signingIn ? 'Signing In…' : 'Sign In'}
              </button>
            ) : audience === 'PUBLIC' ? (
              <button
                type="button"
                onClick={() => setActiveTab('passports')}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
              >
                Inspect Passports
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('lots');
                  setShowEventModal(true);
                }}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
              >
                Record Event
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Workspace Control Strip (Audience Switcher, Brand Isolation & Utility Views) */}
      <div className="bg-white border-b border-slate-200">
        <div className="max-w-[1400px] mx-auto px-6 py-2.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-slate-500">Audience View</span>
            <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              {(['PUBLIC', 'BRAND', 'AUDITOR'] as AudienceRole[]).map((role) => {
                const disabled = role === 'AUDITOR' && userProfile && userProfile.role !== 'AUDITOR';
                return (
                  <button
                    key={role}
                    type="button"
                    disabled={Boolean(disabled)}
                    onClick={() => handleAudienceSwitch(role)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap disabled:opacity-40 ${
                      audience === role
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {role === 'PUBLIC' ? 'Public Consumer' : role === 'BRAND' ? 'Brand Buyer' : 'Auditor'}
                  </button>
                );
              })}
            </div>

            {audience === 'BRAND' && userProfile && (
              <select
                aria-label="Select brand tenant"
                value={brandId}
                disabled={userProfile.role !== 'AUDITOR'}
                onChange={(e) => {
                  setBrandId(e.target.value);
                  api.invalidateCache();
                }}
                className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-800 disabled:bg-slate-100"
              >
                {(brands.length > 0
                  ? brands
                  : [
                      { id: 'brand-nt', name: 'NordicThread AB' },
                      { id: 'brand-av', name: 'Atelier Verde GmbH' },
                    ]
                ).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-4 text-xs">
            <div className="flex md:hidden items-center gap-3 overflow-x-auto">
              {primaryNav.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`whitespace-nowrap ${
                    activeTab === item.id ? 'font-semibold text-blue-700' : 'text-slate-600'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {userProfile && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('import')}
                  className={`whitespace-nowrap font-medium transition-colors ${
                    activeTab === 'import' ? 'text-blue-700 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Bulk CSV Import
                </button>
                <span aria-hidden="true" className="text-slate-300">/</span>
                <button
                  type="button"
                  onClick={() => setActiveTab('config')}
                  className={`whitespace-nowrap font-medium transition-colors ${
                    activeTab === 'config' ? 'text-blue-700 underline underline-offset-4' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Rules & Diagnostics
                </button>
                <span aria-hidden="true" className="text-slate-300">/</span>
                <span className="hidden sm:inline text-slate-500 font-mono truncate max-w-[180px]">
                  {userProfile.email}
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" /> Sign Out
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Main Content Viewport */}
      <main className="flex-1 max-w-[1400px] w-full mx-auto px-6 py-8">
        {authError && (
          <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-800">
            {authError}
          </div>
        )}

        {dbOutageSimulated && activeTab !== 'passports' && activeTab !== 'config' && (
          <div className="mb-6 bg-amber-50 border border-amber-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
            <div>
              <strong>Simulated Outage Active:</strong> Transactional queries are paused. Public Digital Product Passports continue serving from the edge cache.
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('passports')}
              className="px-3 py-1.5 bg-amber-900 text-white rounded-md font-medium whitespace-nowrap shrink-0"
            >
              Test Cached Passport
            </button>
          </div>
        )}

        {loadError && !dbOutageSimulated && (
          <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-800">
            {loadError}
          </div>
        )}

        {/* First-run Empty State for signed-in Auditor when Firestore hasn't been seeded yet */}
        {userProfile && !loading && !isSeeded && !dbOutageSimulated && (
          <div className="mb-6 bg-white border border-slate-200 rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-display font-semibold text-slate-900">
                Initialize ThreadTrace Supply-Chain Dataset
              </h2>
              <p className="text-xs text-slate-600 max-w-2xl">
                Your workspace is empty. Load the Bangladeshi RMG multi-tier supply-chain dataset (spinning mills, fabric lots, split/merge events, certificates, EU Digital Product Passports, and compliance test scenarios) to explore and audit immediately.
              </p>
            </div>
            {userProfile.role === 'AUDITOR' ? (
              <button
                type="button"
                disabled={seeding}
                onClick={handleSeedDatabase}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Database className="w-4 h-4" />
                {seeding ? 'Initializing Dataset…' : 'Initialize Sample Dataset'}
              </button>
            ) : (
              <span className="text-xs text-slate-500">
                Sign in with an Auditor account to initialize the baseline dataset.
              </span>
            )}
          </div>
        )}

        {requiresSignIn ? (
          <div className="bg-white border border-slate-200 rounded-lg p-10 text-center max-w-xl mx-auto space-y-4">
            <ShieldCheck className="w-8 h-8 text-blue-700 mx-auto" />
            <h1 className="text-xl font-display font-semibold text-slate-900">
              Sign In to Access Supply-Chain Operations
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Public Digital Product Passports are open to anyone via QR code. Brand buyer workspaces and Auditor compliance consoles require authenticated access so supplier pricing, worker counts, and cross-brand lots remain strictly isolated.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button
                type="button"
                disabled={signingIn}
                onClick={handleSignIn}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50"
              >
                <LogIn className="w-4 h-4" />
                {signingIn ? 'Signing In…' : 'Sign In with Google'}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('passports')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Browse Public Passports
              </button>
            </div>
          </div>
        ) : (
          <>
            {activeTab === 'overview' && (
              <OverviewView
                audience={audience}
                summary={summary}
                lots={lots}
                loading={loading}
                onInspectLot={handleInspectLot}
                onOpenPassport={handleOpenPassport}
                onNavigate={(t) => setActiveTab(t)}
              />
            )}

            {activeTab === 'lineage' && (
              <LineageView
                ctx={ctx}
                lots={lots}
                selectedLotId={selectedLotId}
                onSelectLot={setSelectedLotId}
                onOpenPassport={handleOpenPassport}
              />
            )}

            {activeTab === 'lots' && (
              <LotsEventsView
                ctx={ctx}
                lots={lots}
                events={events}
                parties={parties}
                config={config}
                showCreateModal={showEventModal}
                onOpenCreateModal={() => setShowEventModal(true)}
                onCloseCreateModal={() => setShowEventModal(false)}
                onInspectLot={handleInspectLot}
                onRefresh={loadAll}
              />
            )}

            {activeTab === 'evidence' && (
              <EvidenceView
                ctx={ctx}
                certificates={certificates}
                parties={parties}
                lots={lots}
                config={config}
                onRefresh={loadAll}
              />
            )}

            {activeTab === 'passports' && (
              <PassportsView
                ctx={ctx}
                passports={passports}
                selectedPassportCode={selectedPassportCode}
                onSelectPassport={setSelectedPassportCode}
                onRefresh={loadAll}
              />
            )}

            {activeTab === 'import' && (
              <BulkImportView
                ctx={ctx}
                history={summary?.recentImports ?? []}
                onRefresh={loadAll}
              />
            )}

            {activeTab === 'config' && (
              <ConfigView
                ctx={ctx}
                config={config}
                dbOutageSimulated={dbOutageSimulated}
                onRefresh={loadAll}
              />
            )}
          </>
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 mt-12">
        <div className="max-w-[1400px] mx-auto px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
          <span>ThreadTrace · Garment Supply-Chain Traceability & EU Digital Product Passports</span>
          <span>Immutable SHA-256 Lot Ledger · Audience-Scoped Projections</span>
        </div>
      </footer>
    </div>
  );
}
