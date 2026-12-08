import fs from 'node:fs';
import path from 'node:path';
import { createStoreService } from '../shared/storeCore.ts';
import type { StoreState } from './traceEngine.ts';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.resolve(DATA_DIR, 'threadtrace-store.json');

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

const serverStore = createStoreService({
  load: () => {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      return JSON.parse(raw) as StoreState;
    }
    return null;
  },
  save: (state) => {
    ensureDir();
    fs.writeFileSync(STORE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  },
});

export const {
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
} = serverStore;
