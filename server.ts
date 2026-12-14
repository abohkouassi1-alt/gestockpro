import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { initializeApp, getApps, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import dotenv from 'dotenv';
import {
  EDIT_WINDOW_MS,
  formatSaleReference,
  formatDailyReportReference,
  formatAbidjanDateIso,
  formatAbidjanDateFr,
  getLocationLabel,
  buildDailyReportSnapshot,
  isWithinThirtyMinutes,
  canRoleSoftDeleteReport,
} from './src/utils/salesEngine.ts';
import {
  VALID_TRANSFER_DESTINATIONS,
  formatTransferNumber,
  getTransferLocationName,
  canRoleApproveOrRejectTransfer,
  computeTransferValidationPlan,
} from './src/utils/transferEngine.ts';
import {
  formatInventoryNumber,
  validateInventoryLines,
  InventoryLineSubmissionInput,
} from './src/utils/inventoryReplenishmentEngine.ts';
import {
  formatExpenseReference,
  formatAbidjanTimeHHmm,
  canActorRecordExpense,
  validateExpenseInput,
  findRecentDuplicateExpense,
} from './src/utils/financeEngine.ts';
import {
  buildAuditLogPayload,
  computeObjectDiff,
  detectStockAlertNotification,
} from './src/utils/auditEngine.ts';

dotenv.config();

const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8'));
const PROJECT_ID: string = firebaseConfig.projectId;
const API_KEY: string = firebaseConfig.apiKey;

let hasAdminSdk = false;
try {
  if (!getApps().length) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      initializeApp({
        credential: cert(serviceAccount),
        projectId: PROJECT_ID,
      });
      hasAdminSdk = true;
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      initializeApp({
        credential: applicationDefault(),
        projectId: PROJECT_ID,
      });
      hasAdminSdk = true;
    } else {
      initializeApp({ projectId: PROJECT_ID });
      hasAdminSdk = false;
    }
  }
} catch (err) {
  console.warn('Firebase Admin SDK fallback mode:', (err as Error).message);
  hasAdminSdk = false;
}

const VALID_ROLES = ['super_admin', 'depot_manager', 'boutique_lead_seller', 'depot_seller'] as const;
const VALID_LOCATIONS = ['depot_principal', 'boutique_1', 'boutique_2'] as const;

type UserRole = (typeof VALID_ROLES)[number];

interface VerifiedCaller {
  uid: string;
  email: string;
  idToken: string;
  claims: Record<string, unknown>;
}

interface AuthenticatedRequest extends Request {
  caller?: VerifiedCaller;
}

function generateSecurePassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?';
  const all = upper + lower + digits + symbols;

  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)],
  ];

  for (let i = chars.length; i < length; i++) {
    chars.push(all[crypto.randomInt(all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

// Convert JS object to Firestore REST Value
function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(val: Record<string, any>): any {
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(v as Record<string, any>);
    }
    return out;
  }
  return null;
}

function fromFirestoreDoc(docJson: any): Record<string, any> | null {
  if (!docJson || !docJson.fields) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = fromFirestoreValue(v as Record<string, any>);
  }
  return out;
}

async function firestoreRestGet(docPath: string, idToken: string): Promise<Record<string, any> | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore GET error (${res.status}): ${errText}`);
  }
  const json = await res.json();
  return fromFirestoreDoc(json);
}

async function firestoreRestGetWithMeta(
  docPath: string,
  idToken: string
): Promise<{ exists: boolean; data: Record<string, any> | null; updateTime?: string }> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) {
    return { exists: false, data: null };
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore GET error (${res.status}): ${errText}`);
  }
  const json = (await res.json()) as any;
  return {
    exists: true,
    data: fromFirestoreDoc(json),
    updateTime: json.updateTime,
  };
}

function buildRestWrite(
  docPath: string,
  data: Record<string, unknown>,
  precondition?: { exists?: boolean; updateTime?: string }
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const write: Record<string, unknown> = {
    update: {
      name: `projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`,
      fields,
    },
  };
  if (precondition) {
    write.currentDocument = precondition;
  }
  return write;
}

async function firestoreRestCommit(writes: Record<string, unknown>[], idToken: string): Promise<void> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`Firestore COMMIT error (${res.status}): ${errText}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
}

async function firestoreRestSet(docPath: string, data: Record<string, unknown>, idToken: string): Promise<void> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore SET error (${res.status}): ${errText}`);
  }
}

async function firestoreRestQuery(
  collectionId: string,
  fieldPath: string,
  op: string,
  value: unknown,
  idToken: string,
  queryLimit = 10
): Promise<Record<string, any>[]> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op,
            value: toFirestoreValue(value),
          },
        },
        limit: queryLimit,
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore QUERY error (${res.status}): ${errText}`);
  }
  const rows = (await res.json()) as any[];
  return rows
    .filter((r) => r.document)
    .map((r) => fromFirestoreDoc(r.document)!)
    .filter(Boolean);
}

async function firestoreRestDelete(docPath: string, idToken: string): Promise<void> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) return;
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore DELETE error (${res.status}): ${errText}`);
  }
}

async function firestoreRestListCollection(
  collectionId: string,
  idToken: string
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const results: Array<{ id: string; data: Record<string, any> }> = [];
  let pageToken = '';
  for (let page = 0; page < 50; page++) {
    const qs = pageToken
      ? `pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
      : 'pageSize=300';
    const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionId}?${qs}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Firestore LIST error (${res.status}): ${errText}`);
    }
    const json = (await res.json()) as any;
    const docs = Array.isArray(json.documents) ? json.documents : [];
    for (const d of docs) {
      const nameParts = String(d.name || '').split('/');
      const docId = nameParts[nameParts.length - 1] || '';
      const data = fromFirestoreDoc(d);
      if (docId && data) {
        results.push({ id: docId, data });
      }
    }
    if (!json.nextPageToken) break;
    pageToken = String(json.nextPageToken);
  }
  return results;
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalJsonStringify(v)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJsonStringify(obj[k])).join(',') + '}';
}

async function firestoreRestCountCollection(collectionId: string, idToken: string): Promise<number> {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${collectionId}?pageSize=500`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) return 0;
  const data = (await res.json()) as any;
  return Array.isArray(data.documents) ? data.documents.length : 0;
}

async function getNextMatriculeRest(idToken: string): Promise<string> {
  const counter = await firestoreRestGet('counters/users', idToken).catch(() => null);
  let nextSeq = counter?.lastSequence ? Number(counter.lastSequence) + 1 : 0;
  if (nextSeq === 0) {
    const existingCount = await firestoreRestCountCollection('users', idToken);
    nextSeq = existingCount + 1;
  }
  await firestoreRestSet(
    'counters/users',
    { lastSequence: nextSeq, updatedAt: new Date().toISOString() },
    idToken
  );
  return `VND-${String(nextSeq).padStart(5, '0')}`;
}

function formatArticleRef(seq: number): string {
  return `ART-${String(Math.max(1, Math.floor(seq))).padStart(6, '0')}`;
}

async function peekNextProductRefRest(idToken: string): Promise<string> {
  const counter = await firestoreRestGet('counters/products', idToken).catch(() => null);
  if (counter?.lastSequence) {
    return formatArticleRef(Number(counter.lastSequence) + 1);
  }
  const existingCount = await firestoreRestCountCollection('products', idToken);
  return formatArticleRef(existingCount + 1);
}

async function allocateProductRefsRest(count: number, idToken: string): Promise<string[]> {
  const counter = await firestoreRestGet('counters/products', idToken).catch(() => null);
  let baseSeq = counter?.lastSequence ? Number(counter.lastSequence) : 0;
  if (baseSeq === 0) {
    baseSeq = await firestoreRestCountCollection('products', idToken);
  }
  const nextLast = baseSeq + count;
  await firestoreRestSet(
    'counters/products',
    { lastSequence: nextLast, updatedAt: new Date().toISOString() },
    idToken
  );
  const refs: string[] = [];
  for (let i = 1; i <= count; i++) {
    refs.push(formatArticleRef(baseSeq + i));
  }
  return refs;
}

async function verifyFirebaseIdToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Jeton d’authentification manquant.' });
    return;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Jeton d’authentification vide.' });
    return;
  }

  try {
    if (hasAdminSdk) {
      const decoded = await getAuth().verifyIdToken(idToken, true);
      req.caller = {
        uid: decoded.uid,
        email: decoded.email || '',
        idToken,
        claims: decoded as Record<string, unknown>,
      };
      next();
      return;
    }

    // Fallback: verify ID token directly against Firebase Identity Toolkit
    const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`;
    const lookupRes = await fetch(lookupUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    });
    if (!lookupRes.ok) {
      res.status(401).json({ error: 'Session Firebase invalide ou expirée.' });
      return;
    }
    const lookupData = (await lookupRes.json()) as any;
    const fbUser = lookupData.users?.[0];
    if (!fbUser || fbUser.disabled) {
      res.status(401).json({ error: 'Compte utilisateur désactivé ou introuvable.' });
      return;
    }
    let claims: Record<string, unknown> = {};
    if (fbUser.customAttributes) {
      try {
        claims = JSON.parse(fbUser.customAttributes);
      } catch {
        claims = {};
      }
    }
    req.caller = {
      uid: fbUser.localId,
      email: fbUser.email || '',
      idToken,
      claims,
    };
    next();
  } catch (err: any) {
    res.status(401).json({ error: 'Vérification du jeton échouée : ' + err.message });
  }
}

async function requireSuperAdmin(
  caller: VerifiedCaller
): Promise<{ uid: string; email: string; displayName: string; matricule: string }> {
  if (hasAdminSdk) {
    const db = getFirestore();
    const userSnap = await db.doc(`users/${caller.uid}`).get();
    const adminSnap = await db.doc(`admins/${caller.uid}`).get();
    const uData = userSnap.exists ? userSnap.data() : null;
    const isSuperAdmin = uData
      ? uData.isActive === true && uData.role === 'super_admin'
      : caller.claims.role === 'super_admin' || adminSnap.exists;

    if (!isSuperAdmin) {
      throw new Error('Accès refusé : opération réservée exclusivement au Super Administrateur actif.');
    }
    return {
      uid: caller.uid,
      email: uData?.email || caller.email,
      displayName: uData?.displayName || 'Super Administrateur',
      matricule: uData?.matricule || 'VND-00001',
    };
  }

  const userDoc = await firestoreRestGet(`users/${caller.uid}`, caller.idToken);
  const adminDoc = await firestoreRestGet(`admins/${caller.uid}`, caller.idToken).catch(() => null);
  const isSuperAdmin = userDoc
    ? userDoc.isActive === true && userDoc.role === 'super_admin'
    : caller.claims.role === 'super_admin' || adminDoc?.role === 'super_admin';

  if (!isSuperAdmin) {
    throw new Error('Accès refusé : opération réservée exclusivement au Super Administrateur actif.');
  }
  return {
    uid: caller.uid,
    email: userDoc?.email || caller.email,
    displayName: userDoc?.displayName || 'Super Administrateur',
    matricule: userDoc?.matricule || 'VND-00001',
  };
}

async function requireCatalogManager(caller: VerifiedCaller): Promise<{
  uid: string;
  email: string;
  displayName: string;
  role: string;
  matricule: string;
}> {
  if (hasAdminSdk) {
    const db = getFirestore();
    const userSnap = await db.doc(`users/${caller.uid}`).get();
    const adminSnap = await db.doc(`admins/${caller.uid}`).get();
    const uData = userSnap.exists ? userSnap.data() : null;
    const role = uData
      ? String(uData.role || '')
      : String(caller.claims.role || (adminSnap.exists ? 'super_admin' : ''));
    const isActive = uData ? uData.isActive === true : adminSnap.exists;
    if (!isActive || (role !== 'super_admin' && role !== 'depot_manager')) {
      throw new Error('Accès refusé : opération réservée au Super Administrateur ou au Manager du Dépôt.');
    }
    return {
      uid: caller.uid,
      email: uData?.email || caller.email,
      displayName: uData?.displayName || 'Gestionnaire',
      role,
      matricule: uData?.matricule || '',
    };
  }

  const userDoc = await firestoreRestGet(`users/${caller.uid}`, caller.idToken);
  const adminDoc = await firestoreRestGet(`admins/${caller.uid}`, caller.idToken).catch(() => null);
  const role = userDoc
    ? String(userDoc.role || '')
    : String(caller.claims.role || (adminDoc?.role === 'super_admin' ? 'super_admin' : ''));
  const isActive = userDoc ? userDoc.isActive === true : Boolean(adminDoc?.role === 'super_admin');
  if (!isActive || (role !== 'super_admin' && role !== 'depot_manager')) {
    throw new Error('Accès refusé : opération réservée au Super Administrateur ou au Manager du Dépôt.');
  }
  return {
    uid: caller.uid,
    email: userDoc?.email || caller.email,
    displayName: userDoc?.displayName || 'Gestionnaire',
    role,
    matricule: userDoc?.matricule || '',
  };
}

async function requireActiveOperator(caller: VerifiedCaller): Promise<{
  uid: string;
  email: string;
  displayName: string;
  matricule: string;
  role: UserRole;
  assignedLocationId: string;
}> {
  if (hasAdminSdk) {
    const db = getFirestore();
    const userSnap = await db.doc(`users/${caller.uid}`).get();
    const adminSnap = await db.doc(`admins/${caller.uid}`).get();
    const uData = userSnap.exists ? userSnap.data() : null;
    const role = (
      uData ? String(uData.role || '') : String(caller.claims.role || (adminSnap.exists ? 'super_admin' : ''))
    ) as UserRole;
    const isActive = uData ? uData.isActive === true : adminSnap.exists;
    if (!isActive || !VALID_ROLES.includes(role)) {
      throw new Error('Accès refusé : compte collaborateur inactif ou rôle non autorisé.');
    }
    return {
      uid: caller.uid,
      email: uData?.email || caller.email,
      displayName: uData?.displayName || 'Vendeur',
      matricule: uData?.matricule || '',
      role,
      assignedLocationId: String(
        uData ? uData.assignedLocationId || 'depot_principal' : caller.claims.assignedLocationId || 'depot_principal'
      ),
    };
  }

  const userDoc = await firestoreRestGet(`users/${caller.uid}`, caller.idToken);
  const adminDoc = await firestoreRestGet(`admins/${caller.uid}`, caller.idToken).catch(() => null);
  const role = (
    userDoc
      ? String(userDoc.role || '')
      : String(caller.claims.role || (adminDoc?.role === 'super_admin' ? 'super_admin' : ''))
  ) as UserRole;
  const isActive = userDoc ? userDoc.isActive === true : Boolean(adminDoc?.role === 'super_admin');
  if (!isActive || !VALID_ROLES.includes(role)) {
    throw new Error('Accès refusé : compte collaborateur inactif ou rôle non autorisé.');
  }
  return {
    uid: caller.uid,
    email: userDoc?.email || caller.email,
    displayName: userDoc?.displayName || 'Vendeur',
    matricule: userDoc?.matricule || '',
    role,
    assignedLocationId: String(
      userDoc ? userDoc.assignedLocationId || 'depot_principal' : caller.claims.assignedLocationId || 'depot_principal'
    ),
  };
}

// Mutex par emplacement côté serveur Express pour sérialiser proprement les rafales de ventes simultanées
const locationQueues = new Map<string, Promise<unknown>>();
async function withLocationQueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locationQueues.get(key) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  locationQueues.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function normalizeValidatedArticle(raw: any, alertConfig?: any) {
  const name = String(raw?.name ?? raw?.nomART ?? '').trim();
  const category = String(raw?.category ?? raw?.catART ?? '').trim();
  const characteristics = String(raw?.characteristics ?? raw?.caractART ?? '').trim();
  const unit = String(raw?.unit ?? raw?.unite ?? 'Pièce').trim() || 'Pièce';
  const purchasePrice = Number(raw?.purchasePrice ?? raw?.prixACHT ?? 0);
  const sellingPrice = Number(raw?.sellingPrice ?? raw?.prixVENT ?? 0);
  const maxStock = Math.floor(Number(raw?.maxStock ?? raw?.qteMax ?? 0));
  const initialDepotStock = Math.max(0, Math.floor(Number(raw?.initialDepotStock ?? 0) || 0));
  const customMinFormula = raw?.customMinFormula || 'GLOBAL';
  const isActive = raw?.isActive !== false;

  if (name.length < 2) throw new Error('Le nom de l’article (nomART) est obligatoire (min. 2 caractères).');
  if (category.length < 2) throw new Error(`Article "${name}" : la catégorie (catART) est obligatoire.`);
  if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
    throw new Error(`Article "${name}" : prixACHT invalide.`);
  }
  if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
    throw new Error(`Article "${name}" : prixVENT invalide.`);
  }
  if (!Number.isFinite(maxStock) || maxStock < 0) {
    throw new Error(`Article "${name}" : qteMax ne peut pas être négative.`);
  }

  let minStockAlert: number;
  const effectiveMode = customMinFormula === 'GLOBAL' ? (alertConfig?.formulaMode || 'SUBTRACT') : customMinFormula;
  if (effectiveMode === 'MANUAL' && raw?.minStockAlert !== undefined) {
    const manualMin = Math.floor(Number(raw.minStockAlert));
    if (!Number.isFinite(manualMin) || manualMin < 0 || manualMin > maxStock) {
      throw new Error(`Article "${name}" : qteMin doit être comprise entre 0 et qteMax (${maxStock}).`);
    }
    minStockAlert = manualMin;
  } else if (effectiveMode === 'PERCENTAGE') {
    const pct = Math.max(0, Math.min(100, Number(alertConfig?.percentageOfMax ?? 30)));
    minStockAlert = Math.max(0, Math.min(maxStock, Math.round((maxStock * pct) / 100)));
  } else {
    const offset = Math.max(0, Math.floor(Number(alertConfig?.subtractOffset ?? 3)));
    minStockAlert = Math.max(0, maxStock - offset);
  }

  return {
    name,
    category,
    characteristics,
    unit,
    purchasePrice: Math.round(purchasePrice),
    sellingPrice: Math.round(sellingPrice),
    maxStock,
    minStockAlert,
    customMinFormula,
    isActive,
    initialDepotStock,
  };
}

async function writeServerAuditLog(
  action: string,
  targetResource: string,
  details: Record<string, unknown>,
  operator: { uid: string; name?: string; email: string; role: string; matricule?: string },
  idToken: string,
  locationId?: string,
  options?: {
    previousValue?: Record<string, unknown> | string | number | null;
    newValue?: Record<string, unknown> | string | number | null;
    reason?: string | null;
  }
): Promise<void> {
  const nowMs = Date.now();
  const id = `log_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
  const reasonValue =
    options?.reason !== undefined
      ? options.reason
      : typeof details?.reason === 'string'
      ? details.reason
      : null;

  const logEntry = buildAuditLogPayload({
    id,
    action,
    targetResource,
    operator,
    locationId,
    previousValue: options?.previousValue ?? null,
    newValue: options?.newValue ?? null,
    reason: reasonValue,
    details,
    nowMs,
  });

  if (hasAdminSdk) {
    await getFirestore().doc(`audit_logs/${id}`).set(logEntry);
  } else {
    await firestoreRestSet(`audit_logs/${id}`, logEntry as unknown as Record<string, unknown>, idToken).catch(() => {});
  }
}

async function writeServerNotification(
  payload: {
    type:
      | 'TRANSFER_PENDING'
      | 'TRANSFER_RECEIVED'
      | 'TRANSFER_REJECTED'
      | 'TRANSFER_RECONCILED'
      | 'STOCK_LOW'
      | 'STOCK_OUT'
      | 'EXPENSE_CREATED'
      | 'DAILY_REPORT_AVAILABLE';
    title: string;
    message: string;
    targetLocationId: string;
    targetRole: string;
    targetPage?: string;
    transferId?: string;
    transferNumber?: string;
    productId?: string;
    productReference?: string;
    referenceNumber?: string;
    actorName?: string;
  },
  idToken: string
): Promise<void> {
  const nowMs = Date.now();
  const id = `notif_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
  const docData = {
    id,
    ...payload,
    isRead: false,
    createdAt: new Date(nowMs).toISOString(),
    createdAtMillis: nowMs,
  };

  if (hasAdminSdk) {
    await getFirestore().doc(`notifications/${id}`).set(docData);
  } else {
    await firestoreRestSet(`notifications/${id}`, docData, idToken).catch(() => {});
  }
}

async function emitStockAlertNotificationsForChanges(
  changes: Array<{
    product: any;
    locationId: string;
    previousStock: number | null;
    newStock: number;
  }>,
  actorName: string,
  idToken: string
): Promise<void> {
  if (!changes.length) return;
  try {
    const alertConfig = hasAdminSdk
      ? (await getFirestore().doc('settings/stock_alerts').get()).data()
      : await firestoreRestGet('settings/stock_alerts', idToken).catch(() => null);

    for (const ch of changes) {
      if (!ch.product) continue;
      const spec = detectStockAlertNotification({
        product: ch.product,
        locationId: ch.locationId,
        previousStock: ch.previousStock,
        newStock: ch.newStock,
        alertConfig: alertConfig || undefined,
      });
      if (spec) {
        await writeServerNotification(
          {
            type: spec.type,
            title: spec.title,
            message: spec.message,
            targetLocationId: spec.targetLocationId,
            targetRole: 'ALL',
            targetPage: spec.targetPage,
            productId: spec.productId,
            productReference: spec.productReference,
            actorName,
          },
          idToken
        );
      }
    }
  } catch {
    // Non-blocking notification emission
  }
}

function isOriginAllowed(origin: string, req: Request): boolean {
  const normalizedOrigin = origin.trim();
  const staticAllowed = new Set<string>(['http://localhost:3000', 'http://127.0.0.1:3000']);
  if (process.env.APP_URL) {
    try {
      staticAllowed.add(new URL(process.env.APP_URL).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  if (staticAllowed.has(normalizedOrigin)) return true;

  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (hostHeader) {
    if (normalizedOrigin === `https://${hostHeader}` || normalizedOrigin === `http://${hostHeader}`) {
      return true;
    }
  }
  return false;
}

async function startServer() {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      if (isOriginAllowed(originHeader, req)) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      } else if (req.path.startsWith('/api/')) {
        res.status(403).json({ error: 'Origine CORS non autorisée.' });
        return;
      }
    }

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, projectId: PROJECT_ID, adminSdkActive: hasAdminSdk });
  });

  app.get('/api/auth/bootstrap-status', async (_req, res) => {
    try {
      if (hasAdminSdk) {
        const snap = await getFirestore().collection('users').where('role', '==', 'super_admin').limit(1).get();
        res.json({ needsBootstrap: snap.empty, adminSdkActive: true });
        return;
      }
      res.json({ needsBootstrap: null, adminSdkActive: false });
    } catch {
      res.json({ needsBootstrap: null, adminSdkActive: hasAdminSdk });
    }
  });

  // Bootstrap first Super Admin ONLY when no super_admin exists yet
  app.post('/api/auth/bootstrap-admin', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const { firstName, lastName, phone } = req.body || {};

      if (hasAdminSdk) {
        const db = getFirestore();
        const existingAdmins = await db.collection('users').where('role', '==', 'super_admin').limit(1).get();
        if (!existingAdmins.empty && existingAdmins.docs[0].id !== caller.uid) {
          res.status(403).json({ error: 'Un Super Administrateur existe déjà. Auto-inscription interdite.' });
          return;
        }
        const existingDoc = await db.doc(`users/${caller.uid}`).get();
        if (existingDoc.exists) {
          const data = existingDoc.data()!;
          await getAuth().setCustomUserClaims(caller.uid, {
            role: data.role,
            assignedLocationId: data.assignedLocationId,
            matricule: data.matricule,
          });
          res.json({ user: data });
          return;
        }

        const counterRef = db.doc('counters/users');
        const nextNum = await getFirestore().runTransaction(async (tx) => {
          const s = await tx.get(counterRef);
          const cur = s.exists ? Number(s.data()?.lastSequence || 0) : 0;
          const n = cur + 1;
          tx.set(counterRef, { lastSequence: n, updatedAt: new Date().toISOString() }, { merge: true });
          return n;
        });
        const matricule = `VND-${String(nextNum).padStart(5, '0')}`;
        const now = new Date().toISOString();
        const fName = (firstName || 'Super').trim();
        const lName = (lastName || 'ADMIN').trim().toUpperCase();
        const adminProfile = {
          id: caller.uid,
          matricule,
          firstName: fName,
          lastName: lName,
          displayName: `${fName} ${lName}`,
          email: caller.email.toLowerCase(),
          phone: phone || '+225 07 00 00 00 00',
          role: 'super_admin',
          assignedLocationId: 'depot_principal',
          isActive: true,
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
          createdBy: 'SYSTEM_BOOTSTRAP',
        };
        await db.doc(`users/${caller.uid}`).set(adminProfile);
        await db.doc(`admins/${caller.uid}`).set({ role: 'super_admin', email: adminProfile.email, createdAt: now });
        await getAuth().setCustomUserClaims(caller.uid, {
          role: 'super_admin',
          assignedLocationId: 'depot_principal',
          matricule,
        });
        await writeServerAuditLog(
          'SUPER_ADMIN_BOOTSTRAPPED',
          `users/${caller.uid}`,
          { matricule, email: adminProfile.email },
          { uid: caller.uid, name: adminProfile.displayName, email: adminProfile.email, role: 'super_admin', matricule },
          caller.idToken,
          'depot_principal',
          { newValue: { matricule, displayName: adminProfile.displayName, role: 'super_admin' } }
        );
        res.json({ user: adminProfile });
        return;
      }

      // REST fallback using caller's verified Firebase token
      const existingDoc = await firestoreRestGet(`users/${caller.uid}`, caller.idToken).catch(() => null);
      if (existingDoc) {
        res.json({ user: existingDoc });
        return;
      }

      const existingAdmins = await firestoreRestQuery('users', 'role', 'EQUAL', 'super_admin', caller.idToken).catch(() => []);
      if (existingAdmins.length > 0 && existingAdmins[0].id !== caller.uid) {
        res.status(403).json({ error: 'Un Super Administrateur existe déjà. Auto-inscription interdite.' });
        return;
      }

      // Compute next matricule WITHOUT writing counters/users yet (writing counters/users first
      // would turn firestore.rules isBootstrapAvailable() to false before users/{uid} is created).
      const counter = await firestoreRestGet('counters/users', caller.idToken).catch(() => null);
      let nextSeq = counter?.lastSequence ? Number(counter.lastSequence) + 1 : 0;
      if (nextSeq === 0) {
        const existingCount = await firestoreRestCountCollection('users', caller.idToken).catch(() => 0);
        nextSeq = Math.max(1, existingCount + 1);
      }
      const matricule = `VND-${String(nextSeq).padStart(5, '0')}`;
      const now = new Date().toISOString();
      const fName = (firstName || 'Super').trim();
      const lName = (lastName || 'ADMIN').trim().toUpperCase();
      const adminProfile = {
        id: caller.uid,
        matricule,
        firstName: fName,
        lastName: lName,
        displayName: `${fName} ${lName}`,
        email: caller.email.toLowerCase(),
        phone: phone || '+225 07 00 00 00 00',
        role: 'super_admin',
        assignedLocationId: 'depot_principal',
        isActive: true,
        mustChangePassword: false,
        createdAt: now,
        updatedAt: now,
        createdBy: 'SYSTEM_BOOTSTRAP',
      };

      // 1. Create admins/{uid} first while isBootstrapAvailable() is true -> activates isAdmin()
      await firestoreRestSet(
        `admins/${caller.uid}`,
        { role: 'super_admin', email: adminProfile.email, createdAt: now },
        caller.idToken
      );
      // 2. Create users/{uid} (allowed via both isAdmin() and isBootstrapAvailable())
      await firestoreRestSet(`users/${caller.uid}`, adminProfile, caller.idToken);
      // 3. Finally persist counters/users (allowed via isAdmin())
      await firestoreRestSet(
        'counters/users',
        { lastSequence: nextSeq, updatedAt: now },
        caller.idToken
      ).catch(() => {});

      await writeServerAuditLog(
        'SUPER_ADMIN_BOOTSTRAPPED',
        `users/${caller.uid}`,
        { matricule, email: adminProfile.email },
        { uid: caller.uid, name: adminProfile.displayName, email: adminProfile.email, role: 'super_admin', matricule },
        caller.idToken,
        'depot_principal',
        { newValue: { matricule, displayName: adminProfile.displayName, role: 'super_admin' } }
      );
      res.json({ user: adminProfile });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('(403)') || msg.includes('PERMISSION_DENIED')) {
        res.status(403).json({
          code: 'BOOTSTRAP_LOCKED',
          uid: req.caller?.uid || '',
          email: req.caller?.email || '',
          error:
            `Compte Firebase Auth validé (${req.caller?.email || 'utilisateur'}), mais le profil Firestore users/${req.caller?.uid || ''} est introuvable et le verrou counters/users bloque l'auto-initialisation. ` +
            `Si aucun Super Administrateur n'existe encore, supprimez le document counters/users dans Firebase Console -> Firestore (ou configurez FIREBASE_SERVICE_ACCOUNT_JSON), puis reconnectez-vous.`,
        });
        return;
      }
      res.status(500).json({ error: msg || 'Erreur lors de l’initialisation Super Admin.' });
    }
  });

  // Audit Self Password Change (all active users)
  app.post('/api/auth/audit-password-change', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const now = new Date().toISOString();

      if (hasAdminSdk) {
        await getFirestore().doc(`users/${operator.uid}`).update({
          mustChangePassword: false,
          passwordChangedAt: now,
          updatedAt: now,
        });
      } else {
        const prev = await firestoreRestGet(`users/${operator.uid}`, caller.idToken).catch(() => null);
        if (prev) {
          await firestoreRestSet(
            `users/${operator.uid}`,
            { ...prev, mustChangePassword: false, passwordChangedAt: now, updatedAt: now },
            caller.idToken
          ).catch(() => {});
        }
      }

      await writeServerAuditLog(
        'PASSWORD_CHANGED',
        `users/${operator.uid}`,
        { matricule: operator.matricule, email: operator.email, selfService: true },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        operator.assignedLocationId,
        {
          previousValue: { passwordStatus: 'Ancien mot de passe' },
          newValue: { passwordStatus: 'Nouveau mot de passe défini', changedAt: now },
          reason: 'Changement de mot de passe effectué par l’utilisateur',
        }
      );

      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erreur lors de la journalisation du changement de mot de passe.' });
    }
  });

  // Create Staff Account (Super Admin ONLY)
  app.post('/api/staff/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const adminOperator = await requireSuperAdmin(caller);

      const { lastName, firstName, email, phone, role, assignedLocationId, isActive } = req.body || {};

      const cleanLastName = String(lastName || '').trim().toUpperCase();
      const cleanFirstName = String(firstName || '').trim();
      const cleanEmail = String(email || '').trim().toLowerCase();
      const cleanPhone = String(phone || '').trim();
      const cleanRole = role as UserRole;
      const cleanLoc = String(assignedLocationId || '').trim();
      const activeFlag = isActive !== false;

      if (!cleanLastName || !cleanFirstName || !cleanEmail || !cleanPhone || !cleanRole || !cleanLoc) {
        res.status(400).json({ error: 'Tous les champs obligatoires doivent être remplis (Nom, Prénom, Email, Téléphone, Rôle, Emplacement).' });
        return;
      }
      if (!VALID_ROLES.includes(cleanRole)) {
        res.status(400).json({ error: 'Rôle invalide.' });
        return;
      }
      if (!VALID_LOCATIONS.includes(cleanLoc as any)) {
        res.status(400).json({ error: 'Emplacement d’affectation invalide.' });
        return;
      }
      if ((cleanRole === 'depot_manager' || cleanRole === 'depot_seller') && cleanLoc !== 'depot_principal') {
        res.status(400).json({ error: 'Le Manager du dépôt et le Vendeur du dépôt doivent être affectés au Dépôt Principal.' });
        return;
      }
      if (cleanRole === 'boutique_lead_seller' && cleanLoc === 'depot_principal') {
        res.status(400).json({ error: 'Le Vendeur Principal doit être affecté à Boutique 1 ou Boutique 2.' });
        return;
      }

      const displayName = `${cleanFirstName} ${cleanLastName}`;
      const temporaryPassword = generateSecurePassword(12);
      const now = new Date().toISOString();

      if (hasAdminSdk) {
        const db = getFirestore();
        const existingEmail = await db.collection('users').where('email', '==', cleanEmail).limit(1).get();
        if (!existingEmail.empty) {
          res.status(409).json({ error: 'Un compte existe déjà avec cette adresse email.' });
          return;
        }

        const userRecord = await getAuth().createUser({
          email: cleanEmail,
          password: temporaryPassword,
          displayName,
          disabled: !activeFlag,
        });

        const counterRef = db.doc('counters/users');
        const nextNum = await getFirestore().runTransaction(async (tx) => {
          const s = await tx.get(counterRef);
          const cur = s.exists ? Number(s.data()?.lastSequence || 0) : 0;
          const n = cur + 1;
          tx.set(counterRef, { lastSequence: n, updatedAt: now }, { merge: true });
          return n;
        });
        const matricule = `VND-${String(nextNum).padStart(5, '0')}`;

        await getAuth().setCustomUserClaims(userRecord.uid, {
          role: cleanRole,
          assignedLocationId: cleanLoc,
          matricule,
        });

        const userProfile = {
          id: userRecord.uid,
          matricule,
          firstName: cleanFirstName,
          lastName: cleanLastName,
          displayName,
          email: cleanEmail,
          phone: cleanPhone,
          role: cleanRole,
          assignedLocationId: cleanLoc,
          isActive: activeFlag,
          mustChangePassword: true,
          createdAt: now,
          updatedAt: now,
          createdBy: adminOperator.displayName,
        };

        await db.doc(`users/${userRecord.uid}`).set(userProfile);
        if (cleanRole === 'super_admin') {
          await db.doc(`admins/${userRecord.uid}`).set({ role: 'super_admin', email: cleanEmail, createdAt: now });
        }

        await writeServerAuditLog(
          'USER_CREATED',
          `users/${userRecord.uid}`,
          { matricule, displayName, email: cleanEmail, role: cleanRole, assignedLocationId: cleanLoc, isActive: activeFlag },
          { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
          caller.idToken,
          cleanLoc,
          {
            newValue: { matricule, displayName, email: cleanEmail, role: cleanRole, assignedLocationId: cleanLoc, isActive: activeFlag },
          }
        );

        res.json({ user: userProfile, temporaryPassword, adminSdkSynced: true });
        return;
      }

      // REST mode: Verify unique email + create real Firebase Auth user via Identity Toolkit signUp
      const dupUsers = await firestoreRestQuery('users', 'email', 'EQUAL', cleanEmail, caller.idToken).catch(() => []);
      if (dupUsers.length > 0) {
        res.status(409).json({ error: 'Un compte collaborateur existe déjà avec cette adresse email.' });
        return;
      }

      const signUpUrl = `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`;
      const signUpRes = await fetch(signUpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          password: temporaryPassword,
          returnSecureToken: true,
        }),
      });
      const signUpData = (await signUpRes.json()) as any;
      if (!signUpRes.ok) {
        const msg = signUpData?.error?.message || 'Erreur Firebase Auth';
        if (msg === 'EMAIL_EXISTS') {
          res.status(409).json({ error: 'Cet email est déjà enregistré dans Firebase Authentication.' });
          return;
        }
        if (msg === 'OPERATION_NOT_ALLOWED') {
          res.status(400).json({
            error: 'Le fournisseur Email/Mot de passe doit être activé dans votre console Firebase Authentication.',
          });
          return;
        }
        res.status(400).json({ error: `Firebase Auth : ${msg}` });
        return;
      }

      const newUid: string = signUpData.localId;
      const matricule = await getNextMatriculeRest(caller.idToken);

      const userProfile = {
        id: newUid,
        matricule,
        firstName: cleanFirstName,
        lastName: cleanLastName,
        displayName,
        email: cleanEmail,
        phone: cleanPhone,
        role: cleanRole,
        assignedLocationId: cleanLoc,
        isActive: activeFlag,
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
        createdBy: adminOperator.displayName,
      };

      await firestoreRestSet(`users/${newUid}`, userProfile, caller.idToken);
      if (cleanRole === 'super_admin') {
        await firestoreRestSet(`admins/${newUid}`, { role: 'super_admin', email: cleanEmail, createdAt: now }, caller.idToken);
      }

      await writeServerAuditLog(
        'USER_CREATED',
        `users/${newUid}`,
        { matricule, displayName, email: cleanEmail, role: cleanRole, assignedLocationId: cleanLoc, isActive: activeFlag },
        { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
        caller.idToken,
        cleanLoc,
        {
          newValue: { matricule, displayName, email: cleanEmail, role: cleanRole, assignedLocationId: cleanLoc, isActive: activeFlag },
        }
      );

      res.json({ user: userProfile, temporaryPassword, adminSdkSynced: false });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 500;
      res.status(status).json({ error: err.message || 'Erreur lors de la création du compte.' });
    }
  });

  // Update Staff Account & Role / Location / Active status (Super Admin ONLY)
  app.post('/api/staff/update', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const adminOperator = await requireSuperAdmin(caller);
      const { uid, firstName, lastName, phone, role, assignedLocationId, isActive, reason } = req.body || {};
      const cleanReason = typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : null;

      if (!uid) {
        res.status(400).json({ error: 'Identifiant utilisateur requis.' });
        return;
      }

      if (uid === adminOperator.uid && isActive === false) {
        res.status(400).json({ error: 'Vous ne pouvez pas désactiver votre propre compte Super Administrateur.' });
        return;
      }
      if (uid === adminOperator.uid && role && role !== 'super_admin') {
        res.status(400).json({ error: 'Vous ne pouvez pas rétrograder votre propre rôle Super Administrateur.' });
        return;
      }

      const now = new Date().toISOString();

      if (hasAdminSdk) {
        const db = getFirestore();
        const userRef = db.doc(`users/${uid}`);
        const snap = await userRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Utilisateur introuvable.' });
          return;
        }
        const prev = snap.data()!;
        const fName = String(firstName ?? prev.firstName).trim();
        const lName = String(lastName ?? prev.lastName).trim().toUpperCase();
        const displayName = `${fName} ${lName}`;
        const nextRole = (role ?? prev.role) as UserRole;
        const nextLoc = String(assignedLocationId ?? prev.assignedLocationId);
        const nextActive = isActive !== undefined ? Boolean(isActive) : Boolean(prev.isActive);
        const nextPhone = String(phone ?? prev.phone).trim();

        if (!VALID_ROLES.includes(nextRole) || !VALID_LOCATIONS.includes(nextLoc as any)) {
          res.status(400).json({ error: 'Rôle ou emplacement d’affectation invalide.' });
          return;
        }
        if ((nextRole === 'depot_manager' || nextRole === 'depot_seller') && nextLoc !== 'depot_principal') {
          res.status(400).json({ error: 'Le Manager du dépôt et le Vendeur du dépôt doivent être affectés au Dépôt Principal.' });
          return;
        }
        if (nextRole === 'boutique_lead_seller' && nextLoc === 'depot_principal') {
          res.status(400).json({ error: 'Le Vendeur Principal doit être affecté à Boutique 1 ou Boutique 2.' });
          return;
        }

        await getAuth().updateUser(uid, { displayName, disabled: !nextActive });
        await getAuth().setCustomUserClaims(uid, {
          role: nextRole,
          assignedLocationId: nextLoc,
          matricule: prev.matricule,
        });
        if (!nextActive) {
          await getAuth().revokeRefreshTokens(uid);
        }

        await userRef.update({
          firstName: fName,
          lastName: lName,
          displayName,
          phone: nextPhone,
          role: nextRole,
          assignedLocationId: nextLoc,
          isActive: nextActive,
          updatedAt: now,
        });

        if (nextRole === 'super_admin') {
          await db.doc(`admins/${uid}`).set({ role: 'super_admin', email: prev.email, updatedAt: now }, { merge: true });
        } else {
          await db.doc(`admins/${uid}`).delete().catch(() => {});
        }

        const action = prev.isActive !== nextActive
          ? (nextActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED')
          : 'USER_UPDATED';

        const prevSummary = {
          displayName: prev.displayName,
          phone: prev.phone,
          role: prev.role,
          assignedLocationId: prev.assignedLocationId,
          isActive: prev.isActive,
        };
        const nextSummary = {
          displayName,
          phone: nextPhone,
          role: nextRole,
          assignedLocationId: nextLoc,
          isActive: nextActive,
        };
        const diff = computeObjectDiff(prevSummary, nextSummary, ['displayName', 'phone', 'role', 'assignedLocationId', 'isActive']);

        await writeServerAuditLog(
          action,
          `users/${uid}`,
          {
            matricule: prev.matricule,
            targetDisplayName: displayName,
            previous: prevSummary,
            next: nextSummary,
          },
          { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
          caller.idToken,
          nextLoc,
          {
            previousValue: diff.previousValue || prevSummary,
            newValue: diff.newValue || nextSummary,
            reason: cleanReason || (action === 'USER_DEACTIVATED' ? 'Désactivation du compte par le Super Administrateur' : action === 'USER_ACTIVATED' ? 'Réactivation du compte par le Super Administrateur' : null),
          }
        );

        res.json({ success: true, adminSdkSynced: true });
        return;
      }

      const prev = await firestoreRestGet(`users/${uid}`, caller.idToken);
      if (!prev) {
        res.status(404).json({ error: 'Utilisateur introuvable.' });
        return;
      }

      const fName = String(firstName ?? prev.firstName).trim();
      const lName = String(lastName ?? prev.lastName).trim().toUpperCase();
      const displayName = `${fName} ${lName}`;
      const nextRole = (role ?? prev.role) as UserRole;
      const nextLoc = String(assignedLocationId ?? prev.assignedLocationId);
      const nextActive = isActive !== undefined ? Boolean(isActive) : Boolean(prev.isActive);
      const nextPhone = String(phone ?? prev.phone).trim();

      if (!VALID_ROLES.includes(nextRole) || !VALID_LOCATIONS.includes(nextLoc as any)) {
        res.status(400).json({ error: 'Rôle ou emplacement d’affectation invalide.' });
        return;
      }
      if ((nextRole === 'depot_manager' || nextRole === 'depot_seller') && nextLoc !== 'depot_principal') {
        res.status(400).json({ error: 'Le Manager du dépôt et le Vendeur du dépôt doivent être affectés au Dépôt Principal.' });
        return;
      }
      if (nextRole === 'boutique_lead_seller' && nextLoc === 'depot_principal') {
        res.status(400).json({ error: 'Le Vendeur Principal doit être affecté à Boutique 1 ou Boutique 2.' });
        return;
      }

      const updatedDoc = {
        ...prev,
        firstName: fName,
        lastName: lName,
        displayName,
        phone: nextPhone,
        role: nextRole,
        assignedLocationId: nextLoc,
        isActive: nextActive,
        updatedAt: now,
      };
      await firestoreRestSet(`users/${uid}`, updatedDoc, caller.idToken);

      if (nextRole === 'super_admin') {
        await firestoreRestSet(`admins/${uid}`, { role: 'super_admin', email: prev.email, updatedAt: now }, caller.idToken);
      } else {
        await firestoreRestDelete(`admins/${uid}`, caller.idToken).catch(() => {});
      }

      const action = prev.isActive !== nextActive
        ? (nextActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED')
        : 'USER_UPDATED';

      const prevSummary = {
        displayName: prev.displayName,
        phone: prev.phone,
        role: prev.role,
        assignedLocationId: prev.assignedLocationId,
        isActive: prev.isActive,
      };
      const nextSummary = {
        displayName,
        phone: nextPhone,
        role: nextRole,
        assignedLocationId: nextLoc,
        isActive: nextActive,
      };
      const diff = computeObjectDiff(prevSummary, nextSummary, ['displayName', 'phone', 'role', 'assignedLocationId', 'isActive']);

      await writeServerAuditLog(
        action,
        `users/${uid}`,
        {
          matricule: prev.matricule,
          targetDisplayName: displayName,
          previous: prevSummary,
          next: nextSummary,
        },
        { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
        caller.idToken,
        nextLoc,
        {
          previousValue: diff.previousValue || prevSummary,
          newValue: diff.newValue || nextSummary,
          reason: cleanReason || (action === 'USER_DEACTIVATED' ? 'Désactivation du compte par le Super Administrateur' : action === 'USER_ACTIVATED' ? 'Réactivation du compte par le Super Administrateur' : null),
        }
      );

      res.json({ success: true, adminSdkSynced: false });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 500;
      res.status(status).json({ error: err.message || 'Erreur lors de la mise à jour.' });
    }
  });

  // Reset or Change Password (Super Admin ONLY)
  app.post('/api/staff/reset-password', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const adminOperator = await requireSuperAdmin(caller);
      const { uid, customPassword } = req.body || {};

      if (!uid) {
        res.status(400).json({ error: 'Identifiant utilisateur requis.' });
        return;
      }

      let newPassword = String(customPassword || '').trim();
      if (newPassword) {
        if (newPassword.length < 8) {
          res.status(400).json({ error: 'Le mot de passe personnalisé doit comporter au moins 8 caractères.' });
          return;
        }
      } else {
        newPassword = generateSecurePassword(12);
      }

      const now = new Date().toISOString();

      if (hasAdminSdk) {
        const db = getFirestore();
        const userRef = db.doc(`users/${uid}`);
        const snap = await userRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Collaborateur introuvable.' });
          return;
        }
        await getAuth().updateUser(uid, { password: newPassword });
        await getAuth().revokeRefreshTokens(uid);
        await userRef.update({ mustChangePassword: true, passwordResetAt: now, updatedAt: now });

        await writeServerAuditLog(
          'PASSWORD_RESET',
          `users/${uid}`,
          {
            matricule: snap.data()!.matricule,
            targetName: snap.data()!.displayName,
            mode: customPassword ? 'CUSTOM_BY_ADMIN' : 'AUTO_GENERATED',
            resetBy: adminOperator.displayName,
          },
          { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
          caller.idToken,
          snap.data()!.assignedLocationId,
          {
            previousValue: { mustChangePassword: Boolean(snap.data()!.mustChangePassword) },
            newValue: { mustChangePassword: true, mode: customPassword ? 'CUSTOM_BY_ADMIN' : 'AUTO_GENERATED', passwordResetAt: now },
            reason: customPassword ? 'Mot de passe personnalisé défini par Super Admin' : 'Mot de passe provisoire régénéré par Super Admin',
          }
        );

        res.json({ temporaryPassword: newPassword, adminSdkSynced: true });
        return;
      }

      const prev = await firestoreRestGet(`users/${uid}`, caller.idToken);
      if (!prev) {
        res.status(404).json({ error: 'Collaborateur introuvable.' });
        return;
      }

      await firestoreRestSet(
        `users/${uid}`,
        { ...prev, mustChangePassword: true, passwordResetAt: now, updatedAt: now },
        caller.idToken
      );

      await writeServerAuditLog(
        'PASSWORD_RESET',
        `users/${uid}`,
        {
          matricule: prev.matricule,
          targetName: prev.displayName,
          mode: customPassword ? 'CUSTOM_BY_ADMIN' : 'AUTO_GENERATED',
          resetBy: adminOperator.displayName,
        },
        { uid: adminOperator.uid, name: adminOperator.displayName, email: adminOperator.email, role: 'super_admin', matricule: adminOperator.matricule },
        caller.idToken,
        prev.assignedLocationId,
        {
          previousValue: { mustChangePassword: Boolean(prev.mustChangePassword) },
          newValue: { mustChangePassword: true, mode: customPassword ? 'CUSTOM_BY_ADMIN' : 'AUTO_GENERATED', passwordResetAt: now },
          reason: customPassword ? 'Mot de passe personnalisé défini par Super Admin' : 'Mot de passe provisoire régénéré par Super Admin',
        }
      );

      res.json({
        temporaryPassword: newPassword,
        adminSdkSynced: false,
        note: 'Pour appliquer le changement de mot de passe d’un autre utilisateur directement sur Firebase Auth, configurez FIREBASE_SERVICE_ACCOUNT_JSON ou déployez functions/.',
      });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 500;
      res.status(status).json({ error: err.message || 'Erreur lors de la réinitialisation du mot de passe.' });
    }
  });

  // -------------------------------------------------------------
  // PRODUCTS & STOCKS SERVER API (Server-Generated ART-000001)
  // -------------------------------------------------------------
  app.get('/api/products/next-reference', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      if (hasAdminSdk) {
        const db = getFirestore();
        const cSnap = await db.doc('counters/products').get();
        let nextSeq = cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) + 1 : 0;
        if (nextSeq === 0) {
          const prodSnap = await db.collection('products').count().get();
          nextSeq = prodSnap.data().count + 1;
        }
        res.json({ reference: formatArticleRef(nextSeq) });
        return;
      }
      const ref = await peekNextProductRefRest(caller.idToken);
      res.json({ reference: ref });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Impossible de prévisualiser la référence article.' });
    }
  });

  app.post('/api/products/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const now = new Date().toISOString();
      const nowMillis = Date.now();

      if (hasAdminSdk) {
        const db = getFirestore();
        const cfgSnap = await db.doc('settings/stock_alerts').get();
        const alertConfig = cfgSnap.exists ? cfgSnap.data() : undefined;
        const validated = normalizeValidatedArticle(req.body, alertConfig);

        const counterRef = db.doc('counters/products');
        const prodCountSnap = await db.collection('products').count().get();
        const fallbackBase = prodCountSnap.data().count;

        const nextSeq = await db.runTransaction(async (tx) => {
          const snap = await tx.get(counterRef);
          const cur = snap.exists ? Number(snap.data()?.lastSequence || 0) : fallbackBase;
          const next = cur + 1;
          tx.set(counterRef, { lastSequence: next, updatedAt: now }, { merge: true });
          return next;
        });

        const reference = formatArticleRef(nextSeq);
        const prodRef = db.collection('products').doc();
        const productDoc = {
          id: prodRef.id,
          reference,
          name: validated.name,
          characteristics: validated.characteristics,
          category: validated.category,
          unit: validated.unit,
          purchasePrice: validated.purchasePrice,
          sellingPrice: validated.sellingPrice,
          minStockAlert: validated.minStockAlert,
          maxStock: validated.maxStock,
          customMinFormula: validated.customMinFormula,
          isActive: validated.isActive,
          createdAt: now,
          updatedAt: now,
          createdBy: manager.displayName,
        };

        const batch = db.batch();
        batch.set(prodRef, productDoc);

        // Article exists in depot_principal ONLY; boutiques do NOT receive stock until transferred/stocked
        const depotStockId = `depot_principal_${prodRef.id}`;
        batch.set(db.doc(`stocks/${depotStockId}`), {
          id: depotStockId,
          locationId: 'depot_principal',
          productId: prodRef.id,
          productReference: reference,
          productName: validated.name,
          currentStock: validated.initialDepotStock,
          reservedStock: 0,
          availableStock: validated.initialDepotStock,
          updatedAt: now,
        });

        if (validated.initialDepotStock > 0) {
          const movRef = db.collection('stock_movements').doc();
          batch.set(movRef, {
            id: movRef.id,
            movementType: 'APPROVISIONNEMENT',
            locationId: 'depot_principal',
            productId: prodRef.id,
            productReference: reference,
            productName: validated.name,
            quantity: validated.initialDepotStock,
            previousStock: 0,
            newStock: validated.initialDepotStock,
            referenceDocumentId: `INIT-${reference}`,
            operatorId: manager.uid,
            operatorName: manager.displayName,
            operatorMatricule: manager.matricule,
            reason: `Stock initial à la création de l’article (${reference})`,
            createdAt: now,
            createdAtMillis: nowMillis,
          });
        }

        await batch.commit();
        await writeServerAuditLog(
          'PRODUCT_CREATED',
          `products/${prodRef.id}`,
          { reference, name: validated.name, category: validated.category, initialDepotStock: validated.initialDepotStock },
          { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
          caller.idToken,
          'depot_principal',
          {
            newValue: {
              reference,
              name: validated.name,
              category: validated.category,
              purchasePrice: validated.purchasePrice,
              sellingPrice: validated.sellingPrice,
              minStockAlert: validated.minStockAlert,
              maxStock: validated.maxStock,
              initialDepotStock: validated.initialDepotStock,
              isActive: validated.isActive,
            },
          }
        );

        await emitStockAlertNotificationsForChanges(
          [{ product: productDoc, locationId: 'depot_principal', previousStock: null, newStock: validated.initialDepotStock }],
          manager.displayName,
          caller.idToken
        );

        res.json({ product: productDoc });
        return;
      }

      // REST mode with caller Firebase token
      const alertConfig = await firestoreRestGet('settings/stock_alerts', caller.idToken).catch(() => null);
      const validated = normalizeValidatedArticle(req.body, alertConfig || undefined);
      const [reference] = await allocateProductRefsRest(1, caller.idToken);
      const productId = `art_${nowMillis}_${crypto.randomBytes(3).toString('hex')}`;

      const productDoc = {
        id: productId,
        reference,
        name: validated.name,
        characteristics: validated.characteristics,
        category: validated.category,
        unit: validated.unit,
        purchasePrice: validated.purchasePrice,
        sellingPrice: validated.sellingPrice,
        minStockAlert: validated.minStockAlert,
        maxStock: validated.maxStock,
        customMinFormula: validated.customMinFormula,
        isActive: validated.isActive,
        createdAt: now,
        updatedAt: now,
        createdBy: manager.displayName,
      };

      await firestoreRestSet(`products/${productId}`, productDoc, caller.idToken);
      const depotStockId = `depot_principal_${productId}`;
      await firestoreRestSet(
        `stocks/${depotStockId}`,
        {
          id: depotStockId,
          locationId: 'depot_principal',
          productId,
          productReference: reference,
          productName: validated.name,
          currentStock: validated.initialDepotStock,
          reservedStock: 0,
          availableStock: validated.initialDepotStock,
          updatedAt: now,
        },
        caller.idToken
      );

      if (validated.initialDepotStock > 0) {
        const movId = `mov_${nowMillis}_${crypto.randomBytes(3).toString('hex')}`;
        await firestoreRestSet(
          `stock_movements/${movId}`,
          {
            id: movId,
            movementType: 'APPROVISIONNEMENT',
            locationId: 'depot_principal',
            productId,
            productReference: reference,
            productName: validated.name,
            quantity: validated.initialDepotStock,
            previousStock: 0,
            newStock: validated.initialDepotStock,
            referenceDocumentId: `INIT-${reference}`,
            operatorId: manager.uid,
            operatorName: manager.displayName,
            operatorMatricule: manager.matricule,
            reason: `Stock initial à la création de l’article (${reference})`,
            createdAt: now,
            createdAtMillis: nowMillis,
          },
          caller.idToken
        );
      }

      await writeServerAuditLog(
        'PRODUCT_CREATED',
        `products/${productId}`,
        { reference, name: validated.name, category: validated.category, initialDepotStock: validated.initialDepotStock },
        { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
        caller.idToken,
        'depot_principal',
        {
          newValue: {
            reference,
            name: validated.name,
            category: validated.category,
            purchasePrice: validated.purchasePrice,
            sellingPrice: validated.sellingPrice,
            minStockAlert: validated.minStockAlert,
            maxStock: validated.maxStock,
            initialDepotStock: validated.initialDepotStock,
            isActive: validated.isActive,
          },
        }
      );

      await emitStockAlertNotificationsForChanges(
        [{ product: productDoc, locationId: 'depot_principal', previousStock: null, newStock: validated.initialDepotStock }],
        manager.displayName,
        caller.idToken
      );

      res.json({ product: productDoc });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la création de l’article.' });
    }
  });

  app.post('/api/products/update', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { id, ...updates } = req.body || {};
      if (!id) {
        res.status(400).json({ error: 'Identifiant article requis.' });
        return;
      }
      const now = new Date().toISOString();

      if (hasAdminSdk) {
        const db = getFirestore();
        const prodRef = db.doc(`products/${id}`);
        const snap = await prodRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Article introuvable.' });
          return;
        }
        const prev = snap.data()!;
        const cfgSnap = await db.doc('settings/stock_alerts').get();
        const alertConfig = cfgSnap.exists ? cfgSnap.data() : undefined;

        const validated = normalizeValidatedArticle({ ...prev, ...updates }, alertConfig);
        const updatedProduct = {
          ...prev,
          name: validated.name,
          characteristics: validated.characteristics,
          category: validated.category,
          unit: validated.unit,
          purchasePrice: validated.purchasePrice,
          sellingPrice: validated.sellingPrice,
          minStockAlert: validated.minStockAlert,
          maxStock: validated.maxStock,
          customMinFormula: validated.customMinFormula,
          isActive: validated.isActive,
          updatedAt: now,
          updatedBy: manager.displayName,
        };

        await prodRef.set(updatedProduct);

        if (prev.name !== validated.name) {
          const stockSnaps = await db.collection('stocks').where('productId', '==', id).get();
          const batch = db.batch();
          stockSnaps.forEach((docSnap) => {
            batch.update(docSnap.ref, { productName: validated.name, updatedAt: now });
          });
          await batch.commit();
        }

        const prodDiff = computeObjectDiff(prev, updatedProduct, [
          'name',
          'characteristics',
          'category',
          'unit',
          'purchasePrice',
          'sellingPrice',
          'minStockAlert',
          'maxStock',
          'customMinFormula',
          'isActive',
        ]);

        await writeServerAuditLog(
          'PRODUCT_UPDATED',
          `products/${id}`,
          { reference: prev.reference, name: validated.name, isActive: validated.isActive },
          { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
          caller.idToken,
          'depot_principal',
          {
            previousValue: prodDiff.previousValue,
            newValue: prodDiff.newValue,
          }
        );

        res.json({ product: updatedProduct });
        return;
      }

      const prev = await firestoreRestGet(`products/${id}`, caller.idToken);
      if (!prev) {
        res.status(404).json({ error: 'Article introuvable.' });
        return;
      }
      const alertConfig = await firestoreRestGet('settings/stock_alerts', caller.idToken).catch(() => null);
      const validated = normalizeValidatedArticle({ ...prev, ...updates }, alertConfig || undefined);

      const updatedProduct = {
        ...prev,
        name: validated.name,
        characteristics: validated.characteristics,
        category: validated.category,
        unit: validated.unit,
        purchasePrice: validated.purchasePrice,
        sellingPrice: validated.sellingPrice,
        minStockAlert: validated.minStockAlert,
        maxStock: validated.maxStock,
        customMinFormula: validated.customMinFormula,
        isActive: validated.isActive,
        updatedAt: now,
        updatedBy: manager.displayName,
      };
      await firestoreRestSet(`products/${id}`, updatedProduct, caller.idToken);

      if (prev.name !== validated.name) {
        for (const locId of VALID_LOCATIONS) {
          const stockId = `${locId}_${id}`;
          const existingStock = await firestoreRestGet(`stocks/${stockId}`, caller.idToken).catch(() => null);
          if (existingStock) {
            await firestoreRestSet(
              `stocks/${stockId}`,
              { ...existingStock, productName: validated.name, updatedAt: now },
              caller.idToken
            );
          }
        }
      }

      const prodDiff = computeObjectDiff(prev, updatedProduct, [
        'name',
        'characteristics',
        'category',
        'unit',
        'purchasePrice',
        'sellingPrice',
        'minStockAlert',
        'maxStock',
        'customMinFormula',
        'isActive',
      ]);

      await writeServerAuditLog(
        'PRODUCT_UPDATED',
        `products/${id}`,
        { reference: prev.reference, name: validated.name, isActive: validated.isActive },
        { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
        caller.idToken,
        'depot_principal',
        {
          previousValue: prodDiff.previousValue,
          newValue: prodDiff.newValue,
        }
      );

      res.json({ product: updatedProduct });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la modification de l’article.' });
    }
  });

  app.post('/api/products/import', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { rows } = req.body || {};
      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'Aucune ligne valide à importer.' });
        return;
      }
      if (rows.length > 500) {
        res.status(400).json({ error: 'Maximum 500 articles par import Excel.' });
        return;
      }

      const now = new Date().toISOString();
      const nowMillis = Date.now();

      if (hasAdminSdk) {
        const db = getFirestore();
        const cfgSnap = await db.doc('settings/stock_alerts').get();
        const alertConfig = cfgSnap.exists ? cfgSnap.data() : undefined;
        const validatedRows = rows.map((r: any) => normalizeValidatedArticle(r, alertConfig));

        const counterRef = db.doc('counters/products');
        const prodCountSnap = await db.collection('products').count().get();
        const fallbackBase = prodCountSnap.data().count;

        const baseSeq = await db.runTransaction(async (tx) => {
          const snap = await tx.get(counterRef);
          const cur = snap.exists ? Number(snap.data()?.lastSequence || 0) : fallbackBase;
          tx.set(counterRef, { lastSequence: cur + validatedRows.length, updatedAt: now }, { merge: true });
          return cur;
        });

        const createdProducts: any[] = [];
        let batch = db.batch();
        let ops = 0;

        for (let i = 0; i < validatedRows.length; i++) {
          const item = validatedRows[i];
          const reference = formatArticleRef(baseSeq + i + 1);
          const prodRef = db.collection('products').doc();
          const productDoc = {
            id: prodRef.id,
            reference,
            name: item.name,
            characteristics: item.characteristics,
            category: item.category,
            unit: item.unit,
            purchasePrice: item.purchasePrice,
            sellingPrice: item.sellingPrice,
            minStockAlert: item.minStockAlert,
            maxStock: item.maxStock,
            customMinFormula: item.customMinFormula,
            isActive: item.isActive,
            createdAt: now,
            updatedAt: now,
            createdBy: `${manager.displayName} (Import Excel)`,
          };
          batch.set(prodRef, productDoc);
          ops++;

          const depotStockId = `depot_principal_${prodRef.id}`;
          batch.set(db.doc(`stocks/${depotStockId}`), {
            id: depotStockId,
            locationId: 'depot_principal',
            productId: prodRef.id,
            productReference: reference,
            productName: item.name,
            currentStock: item.initialDepotStock,
            reservedStock: 0,
            availableStock: item.initialDepotStock,
            updatedAt: now,
          });
          ops++;

          if (item.initialDepotStock > 0) {
            const movRef = db.collection('stock_movements').doc();
            batch.set(movRef, {
              id: movRef.id,
              movementType: 'APPROVISIONNEMENT',
              locationId: 'depot_principal',
              productId: prodRef.id,
              productReference: reference,
              productName: item.name,
              quantity: item.initialDepotStock,
              previousStock: 0,
              newStock: item.initialDepotStock,
              referenceDocumentId: `IMPORT-${reference}`,
              operatorId: manager.uid,
              operatorName: manager.displayName,
              operatorMatricule: manager.matricule,
              reason: `Import Excel initial (${reference})`,
              createdAt: now,
              createdAtMillis: nowMillis + i,
            });
            ops++;
          }

          if (ops >= 400) {
            await batch.commit();
            batch = db.batch();
            ops = 0;
          }
          createdProducts.push(productDoc);
        }
        if (ops > 0) {
          await batch.commit();
        }

        await writeServerAuditLog(
          'PRODUCTS_IMPORTED_EXCEL',
          'products',
          { importedCount: createdProducts.length, firstRef: createdProducts[0]?.reference, lastRef: createdProducts[createdProducts.length - 1]?.reference },
          { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
          caller.idToken,
          'depot_principal',
          {
            newValue: { importedCount: createdProducts.length, firstRef: createdProducts[0]?.reference, lastRef: createdProducts[createdProducts.length - 1]?.reference },
          }
        );

        res.json({ importedCount: createdProducts.length, products: createdProducts });
        return;
      }

      // REST mode
      const alertConfig = await firestoreRestGet('settings/stock_alerts', caller.idToken).catch(() => null);
      const validatedRows = rows.map((r: any) => normalizeValidatedArticle(r, alertConfig || undefined));
      const refs = await allocateProductRefsRest(validatedRows.length, caller.idToken);
      const createdProducts: any[] = [];

      for (let i = 0; i < validatedRows.length; i++) {
        const item = validatedRows[i];
        const reference = refs[i];
        const productId = `art_${nowMillis}_${i}_${crypto.randomBytes(2).toString('hex')}`;
        const productDoc = {
          id: productId,
          reference,
          name: item.name,
          characteristics: item.characteristics,
          category: item.category,
          unit: item.unit,
          purchasePrice: item.purchasePrice,
          sellingPrice: item.sellingPrice,
          minStockAlert: item.minStockAlert,
          maxStock: item.maxStock,
          customMinFormula: item.customMinFormula,
          isActive: item.isActive,
          createdAt: now,
          updatedAt: now,
          createdBy: `${manager.displayName} (Import Excel)`,
        };

        await firestoreRestSet(`products/${productId}`, productDoc, caller.idToken);
        const depotStockId = `depot_principal_${productId}`;
        await firestoreRestSet(
          `stocks/${depotStockId}`,
          {
            id: depotStockId,
            locationId: 'depot_principal',
            productId,
            productReference: reference,
            productName: item.name,
            currentStock: item.initialDepotStock,
            reservedStock: 0,
            availableStock: item.initialDepotStock,
            updatedAt: now,
          },
          caller.idToken
        );

        if (item.initialDepotStock > 0) {
          const movId = `mov_${nowMillis}_${i}_${crypto.randomBytes(2).toString('hex')}`;
          await firestoreRestSet(
            `stock_movements/${movId}`,
            {
              id: movId,
              movementType: 'APPROVISIONNEMENT',
              locationId: 'depot_principal',
              productId,
              productReference: reference,
              productName: item.name,
              quantity: item.initialDepotStock,
              previousStock: 0,
              newStock: item.initialDepotStock,
              referenceDocumentId: `IMPORT-${reference}`,
              operatorId: manager.uid,
              operatorName: manager.displayName,
              operatorMatricule: manager.matricule,
              reason: `Import Excel initial (${reference})`,
              createdAt: now,
              createdAtMillis: nowMillis + i,
            },
            caller.idToken
          );
        }

        createdProducts.push(productDoc);
      }

      await writeServerAuditLog(
        'PRODUCTS_IMPORTED_EXCEL',
        'products',
        { importedCount: createdProducts.length, firstRef: refs[0], lastRef: refs[refs.length - 1] },
        { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
        caller.idToken,
        'depot_principal',
        {
          newValue: { importedCount: createdProducts.length, firstRef: refs[0], lastRef: refs[refs.length - 1] },
        }
      );

      res.json({ importedCount: createdProducts.length, products: createdProducts });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de l’importation Excel.' });
    }
  });

  app.post('/api/settings/stock-alerts', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { formulaMode, subtractOffset, percentageOfMax, lowStockBuffer } = req.body || {};

      if (!['SUBTRACT', 'PERCENTAGE', 'MANUAL'].includes(formulaMode)) {
        res.status(400).json({ error: 'Mode de formule invalide.' });
        return;
      }

      const cleanConfig = {
        id: 'stock_alerts',
        formulaMode,
        subtractOffset: Math.max(0, Math.floor(Number(subtractOffset ?? 3))),
        percentageOfMax: Math.max(0, Math.min(100, Number(percentageOfMax ?? 30))),
        lowStockBuffer: Math.max(0, Math.floor(Number(lowStockBuffer ?? 1))),
        updatedAt: new Date().toISOString(),
        updatedBy: manager.displayName,
      };

      if (hasAdminSdk) {
        await getFirestore().doc('settings/stock_alerts').set(cleanConfig);
      } else {
        await firestoreRestSet('settings/stock_alerts', cleanConfig, caller.idToken);
      }

      await writeServerAuditLog(
        'ALERT_FORMULA_UPDATED',
        'settings/stock_alerts',
        cleanConfig,
        { uid: manager.uid, name: manager.displayName, email: manager.email, role: manager.role, matricule: manager.matricule },
        caller.idToken,
        '',
        { newValue: cleanConfig }
      );

      res.json({ config: cleanConfig });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la sauvegarde de la formule.' });
    }
  });

  // -------------------------------------------------------------
  // SALES & DAILY REPORTS SERVER API (Atomic Transactions, Idempotency & 30-Min Lock)
  // -------------------------------------------------------------
  app.post('/api/sales/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const {
        locationId: rawLoc,
        clientName,
        clientPhone,
        items: rawItems,
        discount: rawDiscount,
        paymentMethod,
        paymentBreakdown: rawBreakdown,
        amountReceived: rawReceived,
        notes,
        idempotencyKey: rawKey,
      } = req.body || {};

      const locationId = String(rawLoc || operator.assignedLocationId).trim();
      if (!VALID_LOCATIONS.includes(locationId as any)) {
        res.status(400).json({ error: 'Emplacement de vente invalide.' });
        return;
      }
      if (operator.role !== 'super_admin' && operator.role !== 'depot_manager' && locationId !== operator.assignedLocationId) {
        res.status(403).json({ error: 'Accès refusé : vous ne pouvez enregistrer des ventes que dans votre emplacement affecté.' });
        return;
      }
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        res.status(400).json({ error: 'Le panier ne peut pas être vide.' });
        return;
      }

      const idempotencyKey = String(rawKey || crypto.randomBytes(12).toString('hex')).trim();
      const saleId = `sale_${crypto.createHash('sha256').update(`${operator.uid}:${idempotencyKey}`).digest('hex').slice(0, 24)}`;

      // Agrégation stricte par productId pour empêcher tout contournement via doublons dans le panier
      const aggregated = new Map<string, number>();
      for (const row of rawItems) {
        const pid = String(row?.productId || '').trim();
        const qty = Math.floor(Number(row?.quantity));
        if (!pid || !Number.isFinite(qty) || qty <= 0) {
          res.status(400).json({ error: 'Article ou quantité invalide dans le panier (minimum 1).' });
          return;
        }
        aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
      }

      const entries = Array.from(aggregated.entries());
      const cleanDiscount = Math.max(0, Math.round(Number(rawDiscount || 0)));
      const cleanMethod = String(paymentMethod || 'ESPECES');

      const outcome = await withLocationQueue(`sale_${locationId}`, async () => {
        if (hasAdminSdk) {
          const db = getFirestore();
          const saleRef = db.doc(`sales/${saleId}`);
          const counterRef = db.doc('counters/sales');

          return db.runTransaction(async (tx) => {
            const existingSnap = await tx.get(saleRef);
            if (existingSnap.exists) {
              return { sale: existingSnap.data(), idempotentReplay: true, stockChanges: [] as any[] };
            }

            const counterSnap = await tx.get(counterRef);
            const prodSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`products/${pid}`))));
            const stockSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`stocks/${locationId}_${pid}`))));

            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();
            const nextSeq = (counterSnap.exists ? Number(counterSnap.data()?.lastSequence || 0) : 0) + 1;
            const invoiceNumber = formatSaleReference(locationId, nextSeq);

            const saleItems: any[] = [];
            const stockChanges: Array<{ product: any; locationId: string; previousStock: number; newStock: number }> = [];
            let subTotal = 0;

            for (let i = 0; i < entries.length; i++) {
              const [pid, qty] = entries[i];
              const pSnap = prodSnaps[i];
              const sSnap = stockSnaps[i];
              if (!pSnap.exists || pSnap.data()?.isActive !== true) {
                throw new Error(`Article introuvable ou inactif (${pid}).`);
              }
              const prod = pSnap.data()!;
              const currentStock = sSnap.exists ? Number(sSnap.data()?.currentStock || 0) : 0;
              const reservedStock = sSnap.exists ? Number(sSnap.data()?.reservedStock || 0) : 0;
              const available = Math.max(0, currentStock - reservedStock);
              if (available < qty) {
                throw new Error(`Stock insuffisant pour "${prod.name}" (${prod.reference}). Disponible : ${available}, Demandé : ${qty}.`);
              }

              const unitPrice = Math.max(0, Math.round(Number(prod.sellingPrice || 0)));
              const unitPurchasePrice = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
              const lineTotal = unitPrice * qty;
              const costTotal = unitPurchasePrice * qty;
              subTotal += lineTotal;
              saleItems.push({
                productId: pid,
                productReference: prod.reference,
                productName: prod.name,
                characteristics: prod.characteristics || '',
                unit: prod.unit || 'Pièce',
                quantity: qty,
                unitPrice,
                unitPurchasePrice,
                costTotal,
                total: lineTotal,
              });

              const nextCurrent = currentStock - qty;
              stockChanges.push({
                product: { ...prod, id: pid },
                locationId,
                previousStock: currentStock,
                newStock: nextCurrent,
              });
              tx.set(db.doc(`stocks/${locationId}_${pid}`), {
                id: `${locationId}_${pid}`,
                locationId,
                productId: pid,
                productReference: prod.reference,
                productName: prod.name,
                currentStock: nextCurrent,
                reservedStock,
                availableStock: nextCurrent - reservedStock,
                updatedAt: nowIso,
              });

              const movRef = db.collection('stock_movements').doc();
              tx.set(movRef, {
                id: movRef.id,
                movementType: 'VENTE',
                locationId,
                productId: pid,
                productReference: prod.reference,
                productName: prod.name,
                quantity: -qty,
                previousStock: currentStock,
                newStock: nextCurrent,
                referenceDocumentId: invoiceNumber,
                operatorId: operator.uid,
                operatorName: operator.displayName,
                operatorMatricule: operator.matricule,
                reason: `Vente ${invoiceNumber} (${cleanMethod})`,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              });
            }

            if (cleanDiscount > subTotal) {
              throw new Error('La remise ne peut pas dépasser le sous-total.');
            }
            const totalAmount = Math.max(0, subTotal - cleanDiscount);
            const received = rawReceived !== undefined ? Math.max(0, Math.round(Number(rawReceived))) : totalAmount;
            const validMethods = ['ESPECES', 'WAVE', 'ORANGE_MONEY', 'MTN_MOMO', 'VIREMENT', 'AUTRE'];
            const paymentBreakdown =
              Array.isArray(rawBreakdown) && rawBreakdown.length > 0
                ? rawBreakdown.map((sp: any) => ({
                    method: validMethods.includes(String(sp?.method || '')) ? String(sp.method) : 'ESPECES',
                    amount: Math.max(0, Math.round(Number(sp?.amount || 0))),
                  }))
                : [{ method: validMethods.includes(cleanMethod) ? cleanMethod : 'ESPECES', amount: totalAmount }];
            const breakdownSum = paymentBreakdown.reduce((acc: number, sp: any) => acc + sp.amount, 0);
            if (paymentBreakdown.some((sp: any) => sp.amount <= 0) && totalAmount > 0) {
              throw new Error('Chaque ligne de mode de paiement doit être supérieure à 0 FCFA.');
            }
            if (breakdownSum !== totalAmount) {
              throw new Error(
                `La répartition des paiements (${breakdownSum} FCFA) doit égaler exactement le total (${totalAmount} FCFA).`
              );
            }

            const saleDoc = {
              id: saleId,
              invoiceNumber,
              locationId,
              locationName: getLocationLabel(locationId),
              sellerId: operator.uid,
              sellerName: operator.displayName,
              sellerMatricule: operator.matricule,
              clientName: String(clientName || 'Client Comptant').trim() || 'Client Comptant',
              clientPhone: String(clientPhone || '').trim(),
              items: saleItems,
              subTotal,
              discount: cleanDiscount,
              totalAmount,
              paymentMethod: paymentBreakdown[0]?.method || cleanMethod,
              paymentBreakdown,
              amountReceived: received,
              changeReturned: Math.max(0, received - totalAmount),
              status: 'COMPLETED',
              createdAt: nowIso,
              createdAtMillis: nowMs,
              isLocked: false,
              idempotencyKey,
              notes: String(notes || '').trim(),
            };

            tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
            tx.set(saleRef, saleDoc);
            return { sale: saleDoc, idempotentReplay: false, stockChanges };
          });
        }

        // REST mode: Commit atomique avec préconditions optimistes (exists: false + updateTime sur chaque stock)
        const MAX_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          const existingSaleMeta = await firestoreRestGetWithMeta(`sales/${saleId}`, caller.idToken);
          if (existingSaleMeta.exists && existingSaleMeta.data) {
            return { sale: existingSaleMeta.data, idempotentReplay: true, stockChanges: [] as any[] };
          }

          const counterMeta = await firestoreRestGetWithMeta('counters/sales', caller.idToken);
          let currentSeq = counterMeta.exists ? Number(counterMeta.data?.lastSequence || 0) : 0;
          if (!counterMeta.exists) {
            currentSeq = await firestoreRestCountCollection('sales', caller.idToken);
          }
          const nextSeq = currentSeq + 1;
          const invoiceNumber = formatSaleReference(locationId, nextSeq);

          const prodResults = await Promise.all(
            entries.map(([pid]) => firestoreRestGet(`products/${pid}`, caller.idToken))
          );
          const stockMetas = await Promise.all(
            entries.map(([pid]) => firestoreRestGetWithMeta(`stocks/${locationId}_${pid}`, caller.idToken))
          );

          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const saleItems: any[] = [];
          const stockChanges: Array<{ product: any; locationId: string; previousStock: number; newStock: number }> = [];
          let subTotal = 0;
          const writes: Record<string, unknown>[] = [];

          for (let i = 0; i < entries.length; i++) {
            const [pid, qty] = entries[i];
            const prod = prodResults[i];
            const stockMeta = stockMetas[i];

            if (!prod || prod.isActive !== true) {
              throw new Error(`Article introuvable ou inactif (${pid}).`);
            }
            if (!stockMeta.exists || !stockMeta.data) {
              throw new Error(`Stock introuvable sur ce site pour "${prod.name}".`);
            }

            const currentStock = Number(stockMeta.data.currentStock || 0);
            const reservedStock = Number(stockMeta.data.reservedStock || 0);
            const available = Math.max(0, currentStock - reservedStock);
            if (available < qty) {
              throw new Error(`Stock insuffisant pour "${prod.name}" (${prod.reference}). Disponible : ${available}, Demandé : ${qty}.`);
            }

            const unitPrice = Math.max(0, Math.round(Number(prod.sellingPrice || 0)));
            const unitPurchasePrice = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
            const lineTotal = unitPrice * qty;
            const costTotal = unitPurchasePrice * qty;
            subTotal += lineTotal;
            saleItems.push({
              productId: pid,
              productReference: prod.reference,
              productName: prod.name,
              characteristics: prod.characteristics || '',
              unit: prod.unit || 'Pièce',
              quantity: qty,
              unitPrice,
              unitPurchasePrice,
              costTotal,
              total: lineTotal,
            });

            const nextCurrent = currentStock - qty;
            stockChanges.push({
              product: { ...prod, id: pid },
              locationId,
              previousStock: currentStock,
              newStock: nextCurrent,
            });
            writes.push(
              buildRestWrite(
                `stocks/${locationId}_${pid}`,
                {
                  ...stockMeta.data,
                  currentStock: nextCurrent,
                  availableStock: nextCurrent - reservedStock,
                  updatedAt: nowIso,
                },
                stockMeta.updateTime ? { updateTime: stockMeta.updateTime } : { exists: true }
              )
            );

            const movId = `mov_${nowMs}_${i}_${crypto.randomBytes(2).toString('hex')}`;
            writes.push(
              buildRestWrite(
                `stock_movements/${movId}`,
                {
                  id: movId,
                  movementType: 'VENTE',
                  locationId,
                  productId: pid,
                  productReference: prod.reference,
                  productName: prod.name,
                  quantity: -qty,
                  previousStock: currentStock,
                  newStock: nextCurrent,
                  referenceDocumentId: invoiceNumber,
                  operatorId: operator.uid,
                  operatorName: operator.displayName,
                  operatorMatricule: operator.matricule,
                  reason: `Vente ${invoiceNumber} (${cleanMethod})`,
                  createdAt: nowIso,
                  createdAtMillis: nowMs,
                },
                { exists: false }
              )
            );
          }

          if (cleanDiscount > subTotal) {
            throw new Error('La remise ne peut pas dépasser le sous-total.');
          }
          const totalAmount = Math.max(0, subTotal - cleanDiscount);
          const received = rawReceived !== undefined ? Math.max(0, Math.round(Number(rawReceived))) : totalAmount;
          const validMethods = ['ESPECES', 'WAVE', 'ORANGE_MONEY', 'MTN_MOMO', 'VIREMENT', 'AUTRE'];
          const paymentBreakdown =
            Array.isArray(rawBreakdown) && rawBreakdown.length > 0
              ? rawBreakdown.map((sp: any) => ({
                  method: validMethods.includes(String(sp?.method || '')) ? String(sp.method) : 'ESPECES',
                  amount: Math.max(0, Math.round(Number(sp?.amount || 0))),
                }))
              : [{ method: validMethods.includes(cleanMethod) ? cleanMethod : 'ESPECES', amount: totalAmount }];
          const breakdownSum = paymentBreakdown.reduce((acc: number, sp: any) => acc + sp.amount, 0);
          if (paymentBreakdown.some((sp: any) => sp.amount <= 0) && totalAmount > 0) {
            throw new Error('Chaque ligne de mode de paiement doit être supérieure à 0 FCFA.');
          }
          if (breakdownSum !== totalAmount) {
            throw new Error(
              `La répartition des paiements (${breakdownSum} FCFA) doit égaler exactement le total (${totalAmount} FCFA).`
            );
          }

          const saleDoc = {
            id: saleId,
            invoiceNumber,
            locationId,
            locationName: getLocationLabel(locationId),
            sellerId: operator.uid,
            sellerName: operator.displayName,
            sellerMatricule: operator.matricule,
            clientName: String(clientName || 'Client Comptant').trim() || 'Client Comptant',
            clientPhone: String(clientPhone || '').trim(),
            items: saleItems,
            subTotal,
            discount: cleanDiscount,
            totalAmount,
            paymentMethod: paymentBreakdown[0]?.method || cleanMethod,
            paymentBreakdown,
            amountReceived: received,
            changeReturned: Math.max(0, received - totalAmount),
            status: 'COMPLETED',
            createdAt: nowIso,
            createdAtMillis: nowMs,
            isLocked: false,
            idempotencyKey,
            notes: String(notes || '').trim(),
          };

          writes.push(
            buildRestWrite(
              'counters/sales',
              { lastSequence: nextSeq, updatedAt: nowIso },
              counterMeta.exists && counterMeta.updateTime ? { updateTime: counterMeta.updateTime } : { exists: false }
            )
          );
          writes.push(buildRestWrite(`sales/${saleId}`, saleDoc, { exists: false }));

          try {
            await firestoreRestCommit(writes, caller.idToken);
            return { sale: saleDoc, idempotentReplay: false, stockChanges };
          } catch (commitErr: any) {
            // Re-vérifier si c'est un doublon idempotent ou une contention de stock
            const isPreconditionOrConflict =
              commitErr?.status === 409 ||
              commitErr?.status === 412 ||
              String(commitErr?.message || '').includes('ALREADY_EXISTS') ||
              String(commitErr?.message || '').includes('FAILED_PRECONDITION');

            if (isPreconditionOrConflict) {
              const checkDup = await firestoreRestGet(`sales/${saleId}`, caller.idToken).catch(() => null);
              if (checkDup) {
                return { sale: checkDup, idempotentReplay: true, stockChanges: [] as any[] };
              }
              if (attempt < MAX_RETRIES - 1) {
                continue;
              }
            }
            throw commitErr;
          }
        }
        throw new Error('Conflit de mise à jour simultanée du stock. Veuillez réessayer.');
      });

      if (!outcome.idempotentReplay && outcome.sale) {
        await writeServerAuditLog(
          'SALE_CREATED',
          `sales/${saleId}`,
          {
            invoiceNumber: outcome.sale.invoiceNumber,
            totalAmount: outcome.sale.totalAmount,
            itemsCount: Array.isArray(outcome.sale.items) ? outcome.sale.items.length : 0,
            paymentMethod: outcome.sale.paymentMethod,
          },
          {
            uid: operator.uid,
            name: operator.displayName,
            email: operator.email,
            role: operator.role,
            matricule: operator.matricule,
          },
          caller.idToken,
          locationId,
          {
            newValue: {
              invoiceNumber: outcome.sale.invoiceNumber,
              totalAmount: outcome.sale.totalAmount,
              itemsCount: Array.isArray(outcome.sale.items) ? outcome.sale.items.length : 0,
              paymentMethod: outcome.sale.paymentMethod,
            },
          }
        );

        await emitStockAlertNotificationsForChanges(
          outcome.stockChanges || [],
          operator.displayName,
          caller.idToken
        );
      }

      res.json({ sale: outcome.sale, idempotentReplay: outcome.idempotentReplay });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de la validation de la vente.';
      const status = msg.includes('Accès refusé') ? 403 : msg.includes('Stock insuffisant') ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/sales/update', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { saleId, clientName, clientPhone, paymentMethod, notes } = req.body || {};
      if (!saleId) {
        res.status(400).json({ error: 'Identifiant de vente requis.' });
        return;
      }

      const sale = hasAdminSdk
        ? (await getFirestore().doc(`sales/${saleId}`).get()).data()
        : await firestoreRestGet(`sales/${saleId}`, caller.idToken);

      if (!sale) {
        res.status(404).json({ error: 'Vente introuvable.' });
        return;
      }
      if (sale.status !== 'COMPLETED' || sale.isLocked) {
        res.status(403).json({ error: 'Cette vente est verrouillée ou annulée.' });
        return;
      }

      const isManager = operator.role === 'super_admin' || operator.role === 'depot_manager';
      if (!isManager && (sale.locationId !== operator.assignedLocationId || sale.sellerId !== operator.uid)) {
        res.status(403).json({ error: 'Accès refusé : vous ne pouvez rectifier que vos propres ventes.' });
        return;
      }

      // Contrôle strict côté serveur de la fenêtre de 30 minutes
      const serverNow = Date.now();
      if (!isWithinThirtyMinutes(Number(sale.createdAtMillis), serverNow)) {
        res.status(403).json({
          error: 'Verrouillage serveur : le délai légal de 30 minutes est expiré. Cette vente est définitivement non modifiable.',
        });
        return;
      }

      const nowIso = new Date(serverNow).toISOString();
      const updatedSale = {
        ...sale,
        clientName: String(clientName ?? sale.clientName ?? 'Client Comptant').trim() || 'Client Comptant',
        clientPhone: String(clientPhone ?? sale.clientPhone ?? '').trim(),
        paymentMethod: String(paymentMethod ?? sale.paymentMethod),
        notes: String(notes ?? sale.notes ?? '').trim(),
        modifiedAt: nowIso,
        modifiedBy: operator.displayName,
      };

      if (hasAdminSdk) {
        await getFirestore().doc(`sales/${saleId}`).set(updatedSale);
      } else {
        await firestoreRestSet(`sales/${saleId}`, updatedSale, caller.idToken);
      }

      const saleDiff = computeObjectDiff(
        {
          clientName: sale.clientName || 'Client Comptant',
          clientPhone: sale.clientPhone || '',
          paymentMethod: sale.paymentMethod,
          notes: sale.notes || '',
        },
        {
          clientName: updatedSale.clientName,
          clientPhone: updatedSale.clientPhone,
          paymentMethod: updatedSale.paymentMethod,
          notes: updatedSale.notes,
        },
        ['clientName', 'clientPhone', 'paymentMethod', 'notes']
      );

      await writeServerAuditLog(
        'SALE_MODIFIED',
        `sales/${saleId}`,
        { invoiceNumber: sale.invoiceNumber, paymentMethod: updatedSale.paymentMethod },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        sale.locationId,
        {
          previousValue: saleDiff.previousValue || {
            clientName: sale.clientName,
            paymentMethod: sale.paymentMethod,
          },
          newValue: saleDiff.newValue || {
            clientName: updatedSale.clientName,
            paymentMethod: updatedSale.paymentMethod,
          },
          reason: 'Rectification vente dans les 30 minutes',
        }
      );

      res.json({ sale: updatedSale });
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erreur lors de la modification de la vente.' });
    }
  });

  app.post('/api/sales/cancel', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireCatalogManager(caller);
      const { saleId, reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!saleId || cleanReason.length < 3) {
        res.status(400).json({ error: 'Identifiant vente et motif d’annulation (>= 3 caractères) obligatoires.' });
        return;
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (hasAdminSdk) {
        const db = getFirestore();
        const saleRef = db.doc(`sales/${saleId}`);
        const cancelledSale = await db.runTransaction(async (tx) => {
          const saleSnap = await tx.get(saleRef);
          if (!saleSnap.exists) throw new Error('Vente introuvable.');
          const sale = saleSnap.data()!;
          if (sale.status === 'CANCELLED') throw new Error('Cette vente est déjà annulée.');

          const stockRefs = (sale.items || []).map((it: any) => db.doc(`stocks/${sale.locationId}_${it.productId}`));
          const stockSnaps = await Promise.all(stockRefs.map((r: any) => tx.get(r)));

          for (let i = 0; i < (sale.items || []).length; i++) {
            const it = sale.items[i];
            const sSnap = stockSnaps[i];
            if (sSnap.exists) {
              const s = sSnap.data()!;
              const newStock = Number(s.currentStock || 0) + Number(it.quantity || 0);
              const reserved = Number(s.reservedStock || 0);
              tx.update(stockRefs[i], {
                currentStock: newStock,
                availableStock: newStock - reserved,
                updatedAt: nowIso,
              });

              const movRef = db.collection('stock_movements').doc();
              tx.set(movRef, {
                id: movRef.id,
                movementType: 'RETOUR_CLIENT',
                locationId: sale.locationId,
                productId: it.productId,
                productReference: it.productReference,
                productName: it.productName,
                quantity: Number(it.quantity),
                previousStock: Number(s.currentStock || 0),
                newStock,
                referenceDocumentId: sale.invoiceNumber,
                operatorId: operator.uid,
                operatorName: operator.displayName,
                operatorMatricule: operator.matricule,
                reason: `Annulation vente ${sale.invoiceNumber} : ${cleanReason}`,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              });
            }
          }

          const updated: Record<string, any> = {
            ...sale,
            status: 'CANCELLED',
            isLocked: true,
            cancellationReason: cleanReason,
            cancelledBy: operator.displayName,
            cancelledAt: nowIso,
          };
          tx.set(saleRef, updated);
          return updated;
        });

        await writeServerAuditLog(
          'SALE_CANCELLED',
          `sales/${saleId}`,
          { invoiceNumber: cancelledSale.invoiceNumber, reason: cleanReason },
          {
            uid: operator.uid,
            name: operator.displayName,
            email: operator.email,
            role: operator.role,
            matricule: operator.matricule,
          },
          caller.idToken,
          cancelledSale.locationId,
          {
            previousValue: { status: 'COMPLETED', invoiceNumber: cancelledSale.invoiceNumber, totalAmount: cancelledSale.totalAmount },
            newValue: { status: 'CANCELLED', invoiceNumber: cancelledSale.invoiceNumber },
            reason: cleanReason,
          }
        );
        res.json({ sale: cancelledSale });
        return;
      }

      // REST mode atomic commit
      const saleMeta = await firestoreRestGetWithMeta(`sales/${saleId}`, caller.idToken);
      if (!saleMeta.exists || !saleMeta.data) {
        res.status(404).json({ error: 'Vente introuvable.' });
        return;
      }
      const sale = saleMeta.data;
      if (sale.status === 'CANCELLED') {
        res.status(400).json({ error: 'Cette vente est déjà annulée.' });
        return;
      }

      const writes: Record<string, unknown>[] = [];
      for (let i = 0; i < (sale.items || []).length; i++) {
        const it = sale.items[i];
        const stockPath = `stocks/${sale.locationId}_${it.productId}`;
        const stockMeta = await firestoreRestGetWithMeta(stockPath, caller.idToken);
        if (stockMeta.exists && stockMeta.data) {
          const prevStock = Number(stockMeta.data.currentStock || 0);
          const reserved = Number(stockMeta.data.reservedStock || 0);
          const newStock = prevStock + Number(it.quantity || 0);
          writes.push(
            buildRestWrite(
              stockPath,
              {
                ...stockMeta.data,
                currentStock: newStock,
                availableStock: newStock - reserved,
                updatedAt: nowIso,
              },
              stockMeta.updateTime ? { updateTime: stockMeta.updateTime } : { exists: true }
            )
          );

          const movId = `mov_${nowMs}_ret_${i}_${crypto.randomBytes(2).toString('hex')}`;
          writes.push(
            buildRestWrite(
              `stock_movements/${movId}`,
              {
                id: movId,
                movementType: 'RETOUR_CLIENT',
                locationId: sale.locationId,
                productId: it.productId,
                productReference: it.productReference,
                productName: it.productName,
                quantity: Number(it.quantity),
                previousStock: prevStock,
                newStock,
                referenceDocumentId: sale.invoiceNumber,
                operatorId: operator.uid,
                operatorName: operator.displayName,
                operatorMatricule: operator.matricule,
                reason: `Annulation vente ${sale.invoiceNumber} : ${cleanReason}`,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              },
              { exists: false }
            )
          );
        }
      }

      const cancelledSale = {
        ...sale,
        status: 'CANCELLED',
        isLocked: true,
        cancellationReason: cleanReason,
        cancelledBy: operator.displayName,
        cancelledAt: nowIso,
      };
      writes.push(
        buildRestWrite(
          `sales/${saleId}`,
          cancelledSale,
          saleMeta.updateTime ? { updateTime: saleMeta.updateTime } : { exists: true }
        )
      );

      await firestoreRestCommit(writes, caller.idToken);
      await writeServerAuditLog(
        'SALE_CANCELLED',
        `sales/${saleId}`,
        { invoiceNumber: sale.invoiceNumber, reason: cleanReason },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        sale.locationId,
        {
          previousValue: { status: 'COMPLETED', invoiceNumber: sale.invoiceNumber, totalAmount: sale.totalAmount },
          newValue: { status: 'CANCELLED', invoiceNumber: sale.invoiceNumber },
          reason: cleanReason,
        }
      );

      res.json({ sale: cancelledSale });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de l’annulation de la vente.' });
    }
  });

  app.post('/api/reports/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { locationId: rawLoc, openingCash, closingCashCounted, notes, reportDateIso: requestedDateIso } = req.body || {};
      const locationId = String(rawLoc || operator.assignedLocationId).trim();

      if (!VALID_LOCATIONS.includes(locationId as any)) {
        res.status(400).json({ error: 'Emplacement invalide.' });
        return;
      }
      if (operator.role !== 'super_admin' && operator.role !== 'depot_manager' && locationId !== operator.assignedLocationId) {
        res.status(403).json({ error: 'Accès refusé : vous ne pouvez établir un rapport que pour votre boutique ou site.' });
        return;
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const targetDateIso = String(requestedDateIso || formatAbidjanDateIso(nowMs)).trim();
      const targetDateFr = formatAbidjanDateFr(new Date(`${targetDateIso}T12:00:00Z`).getTime() || nowMs);

      let locationSales: any[] = [];
      let nextSeq = 1;

      if (hasAdminSdk) {
        const db = getFirestore();
        const [salesSnap, counterRes] = await Promise.all([
          db.collection('sales').where('locationId', '==', locationId).get(),
          db.runTransaction(async (tx) => {
            const cRef = db.doc('counters/reports');
            const cSnap = await tx.get(cRef);
            const seq = (cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
            tx.set(cRef, { lastSequence: seq, updatedAt: nowIso }, { merge: true });
            return seq;
          }),
        ]);
        nextSeq = counterRes;
        salesSnap.forEach((d) => locationSales.push(d.data()));
      } else {
        const [queriedSales, counterMeta] = await Promise.all([
          firestoreRestQuery('sales', 'locationId', 'EQUAL', locationId, caller.idToken, 500),
          firestoreRestGetWithMeta('counters/reports', caller.idToken),
        ]);
        locationSales = queriedSales;
        const baseSeq = counterMeta.exists
          ? Number(counterMeta.data?.lastSequence || 0)
          : await firestoreRestCountCollection('daily_reports', caller.idToken);
        nextSeq = baseSeq + 1;
        await firestoreRestSet('counters/reports', { lastSequence: nextSeq, updatedAt: nowIso }, caller.idToken);
      }

      const daySales = locationSales.filter(
        (s) => s.status === 'COMPLETED' && formatAbidjanDateIso(Number(s.createdAtMillis)) === targetDateIso
      );

      const snapshotData = buildDailyReportSnapshot(
        daySales,
        Number(openingCash || 0),
        closingCashCounted !== undefined && closingCashCounted !== '' ? Number(closingCashCounted) : undefined
      );

      const reportId = `rpt_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
      const reference = formatDailyReportReference(targetDateIso, locationId, nextSeq);

      const reportDoc = {
        id: reportId,
        reference,
        locationId,
        locationName: getLocationLabel(locationId),
        reportDate: targetDateFr,
        reportDateIso: targetDateIso,
        sellerId: operator.uid,
        sellerName: operator.displayName,
        sellerMatricule: operator.matricule,
        ...snapshotData,
        notes: String(notes || '').trim(),
        status: 'ACTIF',
        isDeleted: false,
        createdAt: nowIso,
        createdAtMillis: nowMs,
        editableUntilMillis: nowMs + EDIT_WINDOW_MS,
        isLocked: false,
      };

      if (hasAdminSdk) {
        await getFirestore().doc(`daily_reports/${reportId}`).set(reportDoc);
      } else {
        await firestoreRestSet(`daily_reports/${reportId}`, reportDoc, caller.idToken);
      }

      await writeServerAuditLog(
        'DAILY_REPORT_CREATED',
        `daily_reports/${reportId}`,
        {
          reference,
          reportDate: targetDateFr,
          totalSalesCount: reportDoc.totalSalesCount,
          totalGeneral: reportDoc.totalGeneral,
        },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        locationId,
        {
          newValue: {
            reference,
            reportDate: targetDateFr,
            totalSalesCount: reportDoc.totalSalesCount,
            totalGeneral: reportDoc.totalGeneral,
          },
        }
      );

      await writeServerNotification(
        {
          type: 'DAILY_REPORT_AVAILABLE',
          title: `Rapport journalier disponible : ${reference}`,
          message: `${operator.displayName} a établi le rapport ${reference} (${getLocationLabel(locationId)}) pour un total de ${Number(reportDoc.totalGeneral || 0).toLocaleString('fr-FR')} FCFA.`,
          targetLocationId: locationId,
          targetRole: 'ALL',
          targetPage: 'rapports',
          referenceNumber: reference,
          actorName: operator.displayName,
        },
        caller.idToken
      );

      res.json({ report: reportDoc });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la création du rapport journalier.' });
    }
  });

  app.post('/api/reports/update', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { reportId, openingCash, closingCashCounted, notes } = req.body || {};
      if (!reportId) {
        res.status(400).json({ error: 'Identifiant du rapport requis.' });
        return;
      }

      const report = hasAdminSdk
        ? (await getFirestore().doc(`daily_reports/${reportId}`).get()).data()
        : await firestoreRestGet(`daily_reports/${reportId}`, caller.idToken);

      if (!report) {
        res.status(404).json({ error: 'Rapport journalier introuvable.' });
        return;
      }
      if (report.isDeleted || report.status === 'SUPPRIME') {
        res.status(400).json({ error: 'Ce rapport a été supprimé logiquement et est archivé.' });
        return;
      }

      const isManager = operator.role === 'super_admin' || operator.role === 'depot_manager';
      if (!isManager && (report.locationId !== operator.assignedLocationId || report.sellerId !== operator.uid)) {
        res.status(403).json({ error: 'Accès refusé : vous ne pouvez modifier que vos propres rapports.' });
        return;
      }

      // CONTRÔLE STRICT CÔTÉ SERVEUR DES 30 MINUTES
      const serverNow = Date.now();
      if (!isWithinThirtyMinutes(Number(report.createdAtMillis), serverNow)) {
        res.status(403).json({
          error: 'Verrouillage automatique serveur : les 30 premières minutes après la création sont écoulées. Ce rapport est désormais non modifiable.',
        });
        return;
      }

      // Recalculer avec les dernières ventes du jour de cet emplacement
      let locationSales: any[] = [];
      if (hasAdminSdk) {
        const snap = await getFirestore().collection('sales').where('locationId', '==', report.locationId).get();
        snap.forEach((d) => locationSales.push(d.data()));
      } else {
        locationSales = await firestoreRestQuery('sales', 'locationId', 'EQUAL', report.locationId, caller.idToken, 500);
      }

      const daySales = locationSales.filter(
        (s) => s.status === 'COMPLETED' && formatAbidjanDateIso(Number(s.createdAtMillis)) === report.reportDateIso
      );

      const snapshotData = buildDailyReportSnapshot(
        daySales,
        openingCash !== undefined ? Number(openingCash) : Number(report.openingCash || 0),
        closingCashCounted !== undefined && closingCashCounted !== ''
          ? Number(closingCashCounted)
          : Number(report.closingCashCounted ?? 0)
      );

      const nowIso = new Date(serverNow).toISOString();
      const updatedReport = {
        ...report,
        ...snapshotData,
        notes: String(notes ?? report.notes ?? '').trim(),
        updatedAt: nowIso,
        updatedBy: operator.displayName,
      };

      if (hasAdminSdk) {
        await getFirestore().doc(`daily_reports/${reportId}`).set(updatedReport);
      } else {
        await firestoreRestSet(`daily_reports/${reportId}`, updatedReport, caller.idToken);
      }

      await writeServerAuditLog(
        'DAILY_REPORT_UPDATED',
        `daily_reports/${reportId}`,
        { reference: report.reference, totalGeneral: updatedReport.totalGeneral },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        report.locationId,
        {
          previousValue: {
            openingCash: report.openingCash ?? 0,
            closingCashCounted: report.closingCashCounted ?? null,
            totalGeneral: report.totalGeneral ?? 0,
            notes: report.notes || '',
          },
          newValue: {
            openingCash: updatedReport.openingCash ?? 0,
            closingCashCounted: updatedReport.closingCashCounted ?? null,
            totalGeneral: updatedReport.totalGeneral ?? 0,
            notes: updatedReport.notes || '',
          },
          reason: 'Modification du rapport dans le délai légal de 30 minutes',
        }
      );

      res.json({ report: updatedReport });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') || err.message?.includes('Verrouillage') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la mise à jour du rapport.' });
    }
  });

  app.post('/api/reports/delete', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      if (!canRoleSoftDeleteReport(operator.role)) {
        res.status(403).json({
          error: 'Accès refusé : seuls le Manager du Dépôt et le Super Administrateur peuvent supprimer un rapport journalier.',
        });
        return;
      }

      const { reportId, reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!reportId || cleanReason.length < 3) {
        res.status(400).json({ error: 'Identifiant et motif de suppression (>= 3 caractères) obligatoires.' });
        return;
      }

      const report = hasAdminSdk
        ? (await getFirestore().doc(`daily_reports/${reportId}`).get()).data()
        : await firestoreRestGet(`daily_reports/${reportId}`, caller.idToken);

      if (!report) {
        res.status(404).json({ error: 'Rapport introuvable.' });
        return;
      }
      if (report.isDeleted || report.status === 'SUPPRIME') {
        res.status(400).json({ error: 'Ce rapport est déjà marqué comme supprimé dans l’historique.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const softDeletedDoc = {
        ...report,
        status: 'SUPPRIME',
        isDeleted: true,
        isLocked: true,
        deletedAt: nowIso,
        deletedBy: operator.displayName,
        deletedById: operator.uid,
        deletionReason: cleanReason,
      };

      if (hasAdminSdk) {
        await getFirestore().doc(`daily_reports/${reportId}`).set(softDeletedDoc);
      } else {
        await firestoreRestSet(`daily_reports/${reportId}`, softDeletedDoc, caller.idToken);
      }

      await writeServerAuditLog(
        'DAILY_REPORT_SOFT_DELETED',
        `daily_reports/${reportId}`,
        { reference: report.reference, reason: cleanReason, deletedBy: operator.displayName },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        report.locationId,
        {
          previousValue: { reference: report.reference, status: 'ACTIF', isDeleted: false },
          newValue: { reference: report.reference, status: 'SUPPRIME', isDeleted: true },
          reason: cleanReason,
        }
      );

      res.json({ report: softDeletedDoc });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la suppression logique du rapport.' });
    }
  });

  // =========================================================
  // TRANSFERTS INTER-SITES (Création Manager -> Réception Vendeur Principal -> Rapprochement)
  // =========================================================
  app.post('/api/transfers/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { destinationLocationId, items, notes } = req.body || {};

      if (!VALID_TRANSFER_DESTINATIONS.includes(destinationLocationId)) {
        res.status(400).json({ error: 'Destination invalide : seuls Boutique 1 et Boutique 2 sont autorisés.' });
        return;
      }
      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Veuillez sélectionner au moins un article à transférer.' });
        return;
      }

      const aggregated = new Map<string, number>();
      for (const row of items) {
        const pid = String(row?.productId || '').trim();
        const qty = Math.floor(Number(row?.quantity || 0));
        if (!pid || !Number.isFinite(qty) || qty <= 0) {
          res.status(400).json({ error: 'Quantité ou article invalide dans la liste du transfert.' });
          return;
        }
        aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
      }

      const entries = Array.from(aggregated.entries());
      const cleanNotes = String(notes || '').trim();

      const createdTransfer = await withLocationQueue('depot_principal', async () => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        if (hasAdminSdk) {
          const db = getFirestore();
          const counterRef = db.doc('counters/transfers');
          const transferRef = db.collection('transfers').doc();

          return db.runTransaction(async (tx) => {
            const counterSnap = await tx.get(counterRef);
            const prodSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`products/${pid}`))));
            const stockSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`stocks/depot_principal_${pid}`))));

            const nextSeq = (counterSnap.exists ? Number(counterSnap.data()?.lastSequence || 0) : 0) + 1;
            const transferNumber = formatTransferNumber(nextSeq, nowMs);

            const transferItems: any[] = [];
            let totalItemsCount = 0;
            let totalValue = 0;

            for (let i = 0; i < entries.length; i++) {
              const [pid, qty] = entries[i];
              const pSnap = prodSnaps[i];
              const sSnap = stockSnaps[i];
              if (!pSnap.exists || pSnap.data()?.isActive !== true) {
                throw new Error(`Article introuvable ou inactif (${pid}).`);
              }
              if (!sSnap.exists) {
                throw new Error(`Stock inexistant au dépôt pour ${pSnap.data()?.name}.`);
              }
              const prod = pSnap.data()!;
              const st = sSnap.data()!;
              const cur = Number(st.currentStock || 0);
              const resv = Number(st.reservedStock || 0);
              const avail = Math.max(0, cur - resv);
              if (avail < qty) {
                throw new Error(`Stock disponible insuffisant au Dépôt pour "${prod.name}". Disponible : ${avail}, demandé : ${qty}.`);
              }

              const nextResv = resv + qty;
              tx.update(db.doc(`stocks/depot_principal_${pid}`), {
                reservedStock: nextResv,
                availableStock: cur - nextResv,
                updatedAt: nowIso,
              });

              const unitPrice = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
              transferItems.push({
                productId: pid,
                productReference: prod.reference,
                productName: prod.name,
                characteristics: prod.characteristics || '',
                unit: prod.unit || 'Pièce',
                quantity: qty,
                unitPrice,
              });
              totalItemsCount += qty;
              totalValue += qty * unitPrice;
            }

            const trDoc = {
              id: transferRef.id,
              transferNumber,
              sourceLocationId: 'depot_principal',
              sourceLocationName: getTransferLocationName('depot_principal'),
              destinationLocationId,
              destinationLocationName: getTransferLocationName(destinationLocationId),
              status: 'EN_ATTENTE',
              items: transferItems,
              totalItemsCount,
              totalValue,
              createdBy: manager.uid,
              createdByName: manager.displayName,
              createdByMatricule: manager.matricule,
              createdAt: nowIso,
              createdAtMillis: nowMs,
              notes: cleanNotes,
              reconciliationStatus: 'NON_REQUIS',
            };

            const notifRef = db.collection('notifications').doc();
            tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
            tx.set(transferRef, trDoc);
            tx.set(notifRef, {
              id: notifRef.id,
              type: 'TRANSFER_PENDING',
              title: `Nouveau transfert ${transferNumber}`,
              message: `${manager.displayName} a expédié ${totalItemsCount} article(s) vers ${getTransferLocationName(destinationLocationId)}.`,
              targetLocationId: destinationLocationId,
              targetRole: 'boutique_lead_seller',
              targetPage: 'transferts',
              transferId: transferRef.id,
              transferNumber,
              actorName: manager.displayName,
              isRead: false,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            });
            return trDoc;
          });
        }

        // Mode REST atomique avec préconditions optimistes
        const MAX_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          const counterMeta = await firestoreRestGetWithMeta('counters/transfers', caller.idToken);
          let curSeq = counterMeta.exists ? Number(counterMeta.data?.lastSequence || 0) : 0;
          if (!counterMeta.exists) {
            curSeq = await firestoreRestCountCollection('transfers', caller.idToken);
          }
          const nextSeq = curSeq + 1;
          const transferNumber = formatTransferNumber(nextSeq, nowMs);

          const prodResults = await Promise.all(entries.map(([pid]) => firestoreRestGet(`products/${pid}`, caller.idToken)));
          const stockMetas = await Promise.all(entries.map(([pid]) => firestoreRestGetWithMeta(`stocks/depot_principal_${pid}`, caller.idToken)));

          const writes: Record<string, unknown>[] = [];
          const transferItems: any[] = [];
          let totalItemsCount = 0;
          let totalValue = 0;

          for (let i = 0; i < entries.length; i++) {
            const [pid, qty] = entries[i];
            const prod = prodResults[i];
            const stMeta = stockMetas[i];
            if (!prod || prod.isActive !== true) {
              throw new Error(`Article introuvable ou inactif (${pid}).`);
            }
            if (!stMeta.exists || !stMeta.data) {
              throw new Error(`Stock inexistant au dépôt pour "${prod.name}".`);
            }
            const cur = Number(stMeta.data.currentStock || 0);
            const resv = Number(stMeta.data.reservedStock || 0);
            const avail = Math.max(0, cur - resv);
            if (avail < qty) {
              throw new Error(`Stock disponible insuffisant au Dépôt pour "${prod.name}". Disponible : ${avail}, demandé : ${qty}.`);
            }

            const nextResv = resv + qty;
            writes.push(
              buildRestWrite(
                `stocks/depot_principal_${pid}`,
                {
                  ...stMeta.data,
                  reservedStock: nextResv,
                  availableStock: cur - nextResv,
                  updatedAt: nowIso,
                },
                stMeta.updateTime ? { updateTime: stMeta.updateTime } : { exists: true }
              )
            );

            const unitPrice = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
            transferItems.push({
              productId: pid,
              productReference: prod.reference,
              productName: prod.name,
              characteristics: prod.characteristics || '',
              unit: prod.unit || 'Pièce',
              quantity: qty,
              unitPrice,
            });
            totalItemsCount += qty;
            totalValue += qty * unitPrice;
          }

          const transferId = `trf_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
          const trDoc = {
            id: transferId,
            transferNumber,
            sourceLocationId: 'depot_principal',
            sourceLocationName: getTransferLocationName('depot_principal'),
            destinationLocationId,
            destinationLocationName: getTransferLocationName(destinationLocationId),
            status: 'EN_ATTENTE',
            items: transferItems,
            totalItemsCount,
            totalValue,
            createdBy: manager.uid,
            createdByName: manager.displayName,
            createdByMatricule: manager.matricule,
            createdAt: nowIso,
            createdAtMillis: nowMs,
            notes: cleanNotes,
            reconciliationStatus: 'NON_REQUIS',
          };

          const notifId = `notif_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
          writes.push(
            buildRestWrite(
              'counters/transfers',
              { lastSequence: nextSeq, updatedAt: nowIso },
              counterMeta.exists && counterMeta.updateTime ? { updateTime: counterMeta.updateTime } : { exists: false }
            )
          );
          writes.push(buildRestWrite(`transfers/${transferId}`, trDoc, { exists: false }));
          writes.push(
            buildRestWrite(
              `notifications/${notifId}`,
              {
                id: notifId,
                type: 'TRANSFER_PENDING',
                title: `Nouveau transfert ${transferNumber}`,
                message: `${manager.displayName} a expédié ${totalItemsCount} article(s) vers ${getTransferLocationName(destinationLocationId)}.`,
                targetLocationId: destinationLocationId,
                targetRole: 'boutique_lead_seller',
                targetPage: 'transferts',
                transferId,
                transferNumber,
                actorName: manager.displayName,
                isRead: false,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              },
              { exists: false }
            )
          );

          try {
            await firestoreRestCommit(writes, caller.idToken);
            return trDoc;
          } catch (err: any) {
            if (err.message?.includes('409') || err.message?.includes('FAILED_PRECONDITION') || err.message?.includes('ABORTED')) {
              if (attempt < MAX_RETRIES - 1) continue;
            }
            throw err;
          }
        }
        throw new Error('Conflit concurrentiel lors de la création du transfert. Veuillez réessayer.');
      });

      await writeServerAuditLog(
        'TRANSFER_CREATED',
        `transfers/${createdTransfer.id}`,
        {
          transferNumber: createdTransfer.transferNumber,
          destinationLocationId,
          totalItemsCount: createdTransfer.totalItemsCount,
          totalValue: createdTransfer.totalValue,
        },
        {
          uid: manager.uid,
          name: manager.displayName,
          email: manager.email,
          role: manager.role,
          matricule: manager.matricule,
        },
        caller.idToken,
        'depot_principal',
        {
          newValue: {
            transferNumber: createdTransfer.transferNumber,
            destinationLocationId,
            totalItemsCount: createdTransfer.totalItemsCount,
            totalValue: createdTransfer.totalValue,
            status: 'EN_ATTENTE',
          },
          reason: cleanNotes || null,
        }
      );

      res.json({ transfer: createdTransfer });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la création du transfert.' });
    }
  });

  app.post('/api/transfers/validate', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { transferId, receivedItems, receptionComment } = req.body || {};
      if (!transferId) {
        res.status(400).json({ error: 'Identifiant du transfert manquant.' });
        return;
      }

      const validationOutcome = await withLocationQueue(`transfer_${transferId}`, async () => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        if (hasAdminSdk) {
          const db = getFirestore();
          const trRef = db.doc(`transfers/${transferId}`);

          return db.runTransaction(async (tx) => {
            const trSnap = await tx.get(trRef);
            if (!trSnap.exists) throw new Error('Transfert introuvable.');
            const tr = trSnap.data() as any;

            const perm = canRoleApproveOrRejectTransfer({ id: operator.uid, role: operator.role, assignedLocationId: operator.assignedLocationId, isActive: true }, tr);
            if (!perm.allowed) throw new Error(perm.reason || 'Validation refusée.');

            const plan = computeTransferValidationPlan(tr, receivedItems, String(receptionComment || ''));

            const depotSnaps = await Promise.all(
              plan.updatedItems.map((it) => tx.get(db.doc(`stocks/depot_principal_${it.productId}`)))
            );
            const destSnaps = await Promise.all(
              plan.updatedItems.map((it) => tx.get(db.doc(`stocks/${tr.destinationLocationId}_${it.productId}`)))
            );

            const depotStockChanges: Array<{ productId: string; locationId: string; previousStock: number; newStock: number }> = [];

            for (let i = 0; i < plan.updatedItems.length; i++) {
              const item = plan.updatedItems[i];
              const received = Number(item.receivedQuantity ?? item.quantity);
              const dSnap = depotSnaps[i];
              const bSnap = destSnaps[i];

              if (!dSnap.exists) throw new Error(`Stock dépôt introuvable pour ${item.productName}.`);
              const dStock = dSnap.data()!;
              const prevDepotCur = Number(dStock.currentStock || 0);
              const prevDepotRes = Number(dStock.reservedStock || 0);
              const nextDepotCur = Math.max(0, prevDepotCur - received);
              const nextDepotRes = Math.max(0, prevDepotRes - received);

              if (received > 0) {
                depotStockChanges.push({
                  productId: item.productId,
                  locationId: 'depot_principal',
                  previousStock: prevDepotCur,
                  newStock: nextDepotCur,
                });
                tx.update(db.doc(`stocks/depot_principal_${item.productId}`), {
                  currentStock: nextDepotCur,
                  reservedStock: nextDepotRes,
                  availableStock: nextDepotCur - nextDepotRes,
                  updatedAt: nowIso,
                });

                const movOutRef = db.collection('stock_movements').doc();
                tx.set(movOutRef, {
                  id: movOutRef.id,
                  movementType: 'TRANSFERT_SORTIE',
                  locationId: 'depot_principal',
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  quantity: -received,
                  previousStock: prevDepotCur,
                  newStock: nextDepotCur,
                  referenceDocumentId: tr.transferNumber,
                  operatorId: operator.uid,
                  operatorName: operator.displayName,
                  operatorMatricule: operator.matricule,
                  reason: `Sortie confirmée vers ${tr.destinationLocationName || tr.destinationLocationId} (${received}/${item.quantity})`,
                  createdAt: nowIso,
                  createdAtMillis: nowMs,
                });

                const prevDestCur = bSnap.exists ? Number(bSnap.data()?.currentStock || 0) : 0;
                const prevDestRes = bSnap.exists ? Number(bSnap.data()?.reservedStock || 0) : 0;
                const nextDestCur = prevDestCur + received;

                tx.set(db.doc(`stocks/${tr.destinationLocationId}_${item.productId}`), {
                  id: `${tr.destinationLocationId}_${item.productId}`,
                  locationId: tr.destinationLocationId,
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  currentStock: nextDestCur,
                  reservedStock: prevDestRes,
                  availableStock: nextDestCur - prevDestRes,
                  updatedAt: nowIso,
                });

                const movInRef = db.collection('stock_movements').doc();
                tx.set(movInRef, {
                  id: movInRef.id,
                  movementType: 'TRANSFERT_ENTREE',
                  locationId: tr.destinationLocationId,
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  quantity: received,
                  previousStock: prevDestCur,
                  newStock: nextDestCur,
                  referenceDocumentId: tr.transferNumber,
                  operatorId: operator.uid,
                  operatorName: operator.displayName,
                  operatorMatricule: operator.matricule,
                  reason: `Réception validée depuis Dépôt Principal (${received}/${item.quantity})`,
                  createdAt: nowIso,
                  createdAtMillis: nowMs,
                });
              }
            }

            const updatedDoc = {
              ...tr,
              status: 'EFFECTUE',
              items: plan.updatedItems,
              totalReceivedCount: plan.totalReceivedCount,
              hasDiscrepancy: plan.hasDiscrepancy,
              reconciliationStatus: plan.reconciliationStatus,
              receptionComment: String(receptionComment || '').trim(),
              validatedBy: operator.uid,
              validatedByName: operator.displayName,
              validatedByMatricule: operator.matricule,
              validatedAt: nowIso,
              validatedAtMillis: nowMs,
            };

            const notifRef = db.collection('notifications').doc();
            tx.set(trRef, updatedDoc);
            tx.set(notifRef, {
              id: notifRef.id,
              type: 'TRANSFER_RECEIVED',
              title: plan.hasDiscrepancy
                ? `Réception avec écart : ${tr.transferNumber}`
                : `Transfert reçu : ${tr.transferNumber}`,
              message: `${operator.displayName} a réceptionné ${plan.totalReceivedCount}/${plan.totalSentCount} unité(s) sur ${tr.destinationLocationName || tr.destinationLocationId}.`,
              targetLocationId: 'depot_principal',
              targetRole: 'depot_manager',
              targetPage: 'transferts',
              transferId,
              transferNumber: tr.transferNumber,
              actorName: operator.displayName,
              isRead: false,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            });
            return { transfer: updatedDoc, depotStockChanges };
          });
        }

        // REST mode optimiste (prévention stricte double validation)
        const trMeta = await firestoreRestGetWithMeta(`transfers/${transferId}`, caller.idToken);
        if (!trMeta.exists || !trMeta.data) throw new Error('Transfert introuvable.');
        const tr = trMeta.data;

        const perm = canRoleApproveOrRejectTransfer({ id: operator.uid, role: operator.role, assignedLocationId: operator.assignedLocationId, isActive: true }, tr as any);
        if (!perm.allowed) throw new Error(perm.reason || 'Validation refusée.');

        const plan = computeTransferValidationPlan(tr as any, receivedItems, String(receptionComment || ''));

        const depotMetas = await Promise.all(
          plan.updatedItems.map((it) => firestoreRestGetWithMeta(`stocks/depot_principal_${it.productId}`, caller.idToken))
        );
        const destMetas = await Promise.all(
          plan.updatedItems.map((it) => firestoreRestGetWithMeta(`stocks/${tr.destinationLocationId}_${it.productId}`, caller.idToken))
        );

        const writes: Record<string, unknown>[] = [];
        const depotStockChanges: Array<{ productId: string; locationId: string; previousStock: number; newStock: number }> = [];
        for (let i = 0; i < plan.updatedItems.length; i++) {
          const item = plan.updatedItems[i];
          const received = Number(item.receivedQuantity ?? item.quantity);
          const dMeta = depotMetas[i];
          const bMeta = destMetas[i];

          if (!dMeta.exists || !dMeta.data) throw new Error(`Stock dépôt introuvable pour ${item.productName}.`);
          const prevDepotCur = Number(dMeta.data.currentStock || 0);
          const prevDepotRes = Number(dMeta.data.reservedStock || 0);
          const nextDepotCur = Math.max(0, prevDepotCur - received);
          const nextDepotRes = Math.max(0, prevDepotRes - received);

          if (received > 0) {
            depotStockChanges.push({
              productId: item.productId,
              locationId: 'depot_principal',
              previousStock: prevDepotCur,
              newStock: nextDepotCur,
            });
            writes.push(
              buildRestWrite(
                `stocks/depot_principal_${item.productId}`,
                {
                  ...dMeta.data,
                  currentStock: nextDepotCur,
                  reservedStock: nextDepotRes,
                  availableStock: nextDepotCur - nextDepotRes,
                  updatedAt: nowIso,
                },
                dMeta.updateTime ? { updateTime: dMeta.updateTime } : { exists: true }
              )
            );

            const movOutId = `mov_${nowMs}_out_${i}_${crypto.randomBytes(2).toString('hex')}`;
            writes.push(
              buildRestWrite(
                `stock_movements/${movOutId}`,
                {
                  id: movOutId,
                  movementType: 'TRANSFERT_SORTIE',
                  locationId: 'depot_principal',
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  quantity: -received,
                  previousStock: prevDepotCur,
                  newStock: nextDepotCur,
                  referenceDocumentId: tr.transferNumber,
                  operatorId: operator.uid,
                  operatorName: operator.displayName,
                  operatorMatricule: operator.matricule,
                  reason: `Sortie confirmée vers ${tr.destinationLocationName || tr.destinationLocationId} (${received}/${item.quantity})`,
                  createdAt: nowIso,
                  createdAtMillis: nowMs,
                },
                { exists: false }
              )
            );

            const prevDestCur = bMeta.exists && bMeta.data ? Number(bMeta.data.currentStock || 0) : 0;
            const prevDestRes = bMeta.exists && bMeta.data ? Number(bMeta.data.reservedStock || 0) : 0;
            const nextDestCur = prevDestCur + received;

            writes.push(
              buildRestWrite(
                `stocks/${tr.destinationLocationId}_${item.productId}`,
                {
                  id: `${tr.destinationLocationId}_${item.productId}`,
                  locationId: tr.destinationLocationId,
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  currentStock: nextDestCur,
                  reservedStock: prevDestRes,
                  availableStock: nextDestCur - prevDestRes,
                  updatedAt: nowIso,
                },
                bMeta.exists && bMeta.updateTime ? { updateTime: bMeta.updateTime } : { exists: false }
              )
            );

            const movInId = `mov_${nowMs}_in_${i}_${crypto.randomBytes(2).toString('hex')}`;
            writes.push(
              buildRestWrite(
                `stock_movements/${movInId}`,
                {
                  id: movInId,
                  movementType: 'TRANSFERT_ENTREE',
                  locationId: tr.destinationLocationId,
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  quantity: received,
                  previousStock: prevDestCur,
                  newStock: nextDestCur,
                  referenceDocumentId: tr.transferNumber,
                  operatorId: operator.uid,
                  operatorName: operator.displayName,
                  operatorMatricule: operator.matricule,
                  reason: `Réception validée depuis Dépôt Principal (${received}/${item.quantity})`,
                  createdAt: nowIso,
                  createdAtMillis: nowMs,
                },
                { exists: false }
              )
            );
          }
        }

        const updatedDoc = {
          ...tr,
          status: 'EFFECTUE',
          items: plan.updatedItems,
          totalReceivedCount: plan.totalReceivedCount,
          hasDiscrepancy: plan.hasDiscrepancy,
          reconciliationStatus: plan.reconciliationStatus,
          receptionComment: String(receptionComment || '').trim(),
          validatedBy: operator.uid,
          validatedByName: operator.displayName,
          validatedByMatricule: operator.matricule,
          validatedAt: nowIso,
          validatedAtMillis: nowMs,
        };

        writes.push(
          buildRestWrite(
            `transfers/${transferId}`,
            updatedDoc,
            trMeta.updateTime ? { updateTime: trMeta.updateTime } : { exists: true }
          )
        );

        const notifId = `notif_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
        writes.push(
          buildRestWrite(
            `notifications/${notifId}`,
            {
              id: notifId,
              type: 'TRANSFER_RECEIVED',
              title: plan.hasDiscrepancy
                ? `Réception avec écart : ${tr.transferNumber}`
                : `Transfert reçu : ${tr.transferNumber}`,
              message: `${operator.displayName} a réceptionné ${plan.totalReceivedCount}/${plan.totalSentCount} unité(s) sur ${tr.destinationLocationName || tr.destinationLocationId}.`,
              targetLocationId: 'depot_principal',
              targetRole: 'depot_manager',
              targetPage: 'transferts',
              transferId,
              transferNumber: tr.transferNumber,
              actorName: operator.displayName,
              isRead: false,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            },
            { exists: false }
          )
        );

        await firestoreRestCommit(writes, caller.idToken);
        return { transfer: updatedDoc, depotStockChanges };
      });

      const updatedTransfer = validationOutcome.transfer;

      await writeServerAuditLog(
        'TRANSFER_VALIDATED',
        `transfers/${transferId}`,
        {
          transferNumber: updatedTransfer.transferNumber,
          totalReceivedCount: updatedTransfer.totalReceivedCount,
          hasDiscrepancy: updatedTransfer.hasDiscrepancy,
        },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        updatedTransfer.destinationLocationId,
        {
          previousValue: { status: 'EN_ATTENTE', transferNumber: updatedTransfer.transferNumber },
          newValue: {
            status: 'EFFECTUE',
            totalReceivedCount: updatedTransfer.totalReceivedCount,
            hasDiscrepancy: updatedTransfer.hasDiscrepancy,
          },
          reason: String(receptionComment || '').trim() || null,
        }
      );

      if (validationOutcome.depotStockChanges && validationOutcome.depotStockChanges.length > 0) {
        const prodEntries = await Promise.all(
          validationOutcome.depotStockChanges.map(async (chg) => {
            const p = hasAdminSdk
              ? (await getFirestore().doc(`products/${chg.productId}`).get()).data()
              : await firestoreRestGet(`products/${chg.productId}`, caller.idToken).catch(() => null);
            return p ? { product: { ...p, id: chg.productId }, locationId: chg.locationId, previousStock: chg.previousStock, newStock: chg.newStock } : null;
          })
        );
        await emitStockAlertNotificationsForChanges(
          prodEntries.filter(Boolean) as Array<{ product: any; locationId: string; previousStock: number; newStock: number }>,
          operator.displayName,
          caller.idToken
        );
      }

      res.json({ transfer: updatedTransfer });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de la validation du transfert.';
      const status =
        msg.includes('Règle de sécurité') || msg.includes('Sécurité') || msg.includes('Incompatibilité') || msg.includes('non autorisé')
          ? 403
          : msg.includes('Double validation')
          ? 409
          : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/transfers/reject', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { transferId, rejectionReason, observedItems } = req.body || {};
      const cleanReason = String(rejectionReason || '').trim();
      if (!transferId || cleanReason.length < 3) {
        res.status(400).json({ error: 'Identifiant du transfert et motif de rejet (>= 3 caractères) obligatoires.' });
        return;
      }

      const rejectedTransfer = await withLocationQueue(`transfer_${transferId}`, async () => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const obsMap = new Map<string, any>();
        for (const row of Array.isArray(observedItems) ? observedItems : []) {
          if (row?.productId) obsMap.set(row.productId, row);
        }

        if (hasAdminSdk) {
          const db = getFirestore();
          const trRef = db.doc(`transfers/${transferId}`);

          return db.runTransaction(async (tx) => {
            const trSnap = await tx.get(trRef);
            if (!trSnap.exists) throw new Error('Transfert introuvable.');
            const tr = trSnap.data() as any;

            const perm = canRoleApproveOrRejectTransfer({ id: operator.uid, role: operator.role, assignedLocationId: operator.assignedLocationId, isActive: true }, tr);
            if (!perm.allowed) throw new Error(perm.reason || 'Rejet refusé.');

            const depotSnaps = await Promise.all(
              (tr.items || []).map((it: any) => tx.get(db.doc(`stocks/depot_principal_${it.productId}`)))
            );

            const updatedItems = (tr.items || []).map((item: any, idx: number) => {
              const dSnap = depotSnaps[idx];
              if (dSnap.exists) {
                const dStock = dSnap.data()!;
                const nextRes = Math.max(0, Number(dStock.reservedStock || 0) - Number(item.quantity || 0));
                const cur = Number(dStock.currentStock || 0);
                tx.update(db.doc(`stocks/depot_principal_${item.productId}`), {
                  reservedStock: nextRes,
                  availableStock: cur - nextRes,
                  updatedAt: nowIso,
                });
              }
              const obs = obsMap.get(item.productId);
              const obsQty = obs !== undefined ? Math.max(0, Math.min(Number(item.quantity), Math.floor(Number(obs.receivedQuantity || 0)))) : 0;
              return {
                ...item,
                receivedQuantity: obsQty,
                returnedQuantity: 0,
                discrepancyQuantity: Number(item.quantity) - obsQty,
                itemObservation: String(obs?.observation || '').trim(),
              };
            });

            const updatedDoc = {
              ...tr,
              status: 'REJETE',
              items: updatedItems,
              totalReceivedCount: updatedItems.reduce((s: number, it: any) => s + Number(it.receivedQuantity || 0), 0),
              hasDiscrepancy: true,
              reconciliationStatus: 'A_RAPPROCHER',
              rejectionReason: cleanReason,
              receptionComment: cleanReason,
              validatedBy: operator.uid,
              validatedByName: operator.displayName,
              validatedByMatricule: operator.matricule,
              validatedAt: nowIso,
              validatedAtMillis: nowMs,
            };

            const notifRef = db.collection('notifications').doc();
            tx.set(trRef, updatedDoc);
            tx.set(notifRef, {
              id: notifRef.id,
              type: 'TRANSFER_REJECTED',
              title: `Transfert rejeté : ${tr.transferNumber}`,
              message: `${operator.displayName} a rejeté le bon ${tr.transferNumber} (${cleanReason}). Rapprochement physique requis.`,
              targetLocationId: 'depot_principal',
              targetRole: 'depot_manager',
              targetPage: 'transferts',
              transferId,
              transferNumber: tr.transferNumber,
              actorName: operator.displayName,
              isRead: false,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            });
            return updatedDoc;
          });
        }

        const trMeta = await firestoreRestGetWithMeta(`transfers/${transferId}`, caller.idToken);
        if (!trMeta.exists || !trMeta.data) throw new Error('Transfert introuvable.');
        const tr = trMeta.data;

        const perm = canRoleApproveOrRejectTransfer({ id: operator.uid, role: operator.role, assignedLocationId: operator.assignedLocationId, isActive: true }, tr as any);
        if (!perm.allowed) throw new Error(perm.reason || 'Rejet refusé.');

        const itemsList = Array.isArray(tr.items) ? tr.items : [];
        const depotMetas = await Promise.all(
          itemsList.map((it: any) => firestoreRestGetWithMeta(`stocks/depot_principal_${it.productId}`, caller.idToken))
        );

        const writes: Record<string, unknown>[] = [];
        const updatedItems = itemsList.map((item: any, idx: number) => {
          const dMeta = depotMetas[idx];
          if (dMeta.exists && dMeta.data) {
            const cur = Number(dMeta.data.currentStock || 0);
            const nextRes = Math.max(0, Number(dMeta.data.reservedStock || 0) - Number(item.quantity || 0));
            writes.push(
              buildRestWrite(
                `stocks/depot_principal_${item.productId}`,
                {
                  ...dMeta.data,
                  reservedStock: nextRes,
                  availableStock: cur - nextRes,
                  updatedAt: nowIso,
                },
                dMeta.updateTime ? { updateTime: dMeta.updateTime } : { exists: true }
              )
            );
          }
          const obs = obsMap.get(item.productId);
          const obsQty = obs !== undefined ? Math.max(0, Math.min(Number(item.quantity), Math.floor(Number(obs.receivedQuantity || 0)))) : 0;
          return {
            ...item,
            receivedQuantity: obsQty,
            returnedQuantity: 0,
            discrepancyQuantity: Number(item.quantity) - obsQty,
            itemObservation: String(obs?.observation || '').trim(),
          };
        });

        const updatedDoc = {
          ...tr,
          status: 'REJETE',
          items: updatedItems,
          totalReceivedCount: updatedItems.reduce((s: number, it: any) => s + Number(it.receivedQuantity || 0), 0),
          hasDiscrepancy: true,
          reconciliationStatus: 'A_RAPPROCHER',
          rejectionReason: cleanReason,
          receptionComment: cleanReason,
          validatedBy: operator.uid,
          validatedByName: operator.displayName,
          validatedByMatricule: operator.matricule,
          validatedAt: nowIso,
          validatedAtMillis: nowMs,
        };

        writes.push(
          buildRestWrite(
            `transfers/${transferId}`,
            updatedDoc,
            trMeta.updateTime ? { updateTime: trMeta.updateTime } : { exists: true }
          )
        );
        const notifId = `notif_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
        writes.push(
          buildRestWrite(
            `notifications/${notifId}`,
            {
              id: notifId,
              type: 'TRANSFER_REJECTED',
              title: `Transfert rejeté : ${tr.transferNumber}`,
              message: `${operator.displayName} a rejeté le bon ${tr.transferNumber} (${cleanReason}). Rapprochement physique requis.`,
              targetLocationId: 'depot_principal',
              targetRole: 'depot_manager',
              targetPage: 'transferts',
              transferId,
              transferNumber: tr.transferNumber,
              actorName: operator.displayName,
              isRead: false,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            },
            { exists: false }
          )
        );

        await firestoreRestCommit(writes, caller.idToken);
        return updatedDoc;
      });

      await writeServerAuditLog(
        'TRANSFER_REJECTED',
        `transfers/${transferId}`,
        { transferNumber: rejectedTransfer.transferNumber, rejectionReason: cleanReason },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        rejectedTransfer.destinationLocationId,
        {
          previousValue: { status: 'EN_ATTENTE', transferNumber: rejectedTransfer.transferNumber },
          newValue: { status: 'REJETE', reconciliationStatus: 'A_RAPPROCHER' },
          reason: cleanReason,
        }
      );

      res.json({ transfer: rejectedTransfer });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors du rejet du transfert.';
      const status = msg.includes('Règle de sécurité') || msg.includes('Sécurité') || msg.includes('non autorisé') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/transfers/reconcile', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { transferId, lines, reconciliationNotes } = req.body || {};
      const cleanNotes = String(reconciliationNotes || '').trim();

      if (!transferId || cleanNotes.length < 3) {
        res.status(400).json({ error: 'Identifiant du transfert et note de rapprochement (>= 3 caractères) obligatoires.' });
        return;
      }

      const lineMap = new Map<string, { returnedQuantity: number; lostQuantity: number }>();
      for (const l of Array.isArray(lines) ? lines : []) {
        if (l?.productId) {
          lineMap.set(l.productId, {
            returnedQuantity: Math.floor(Number(l.returnedQuantity || 0)),
            lostQuantity: Math.floor(Number(l.lostQuantity || 0)),
          });
        }
      }

      const reconciled = await withLocationQueue(`transfer_${transferId}`, async () => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        const trMeta = hasAdminSdk
          ? { exists: true, data: (await getFirestore().doc(`transfers/${transferId}`).get()).data(), updateTime: undefined }
          : await firestoreRestGetWithMeta(`transfers/${transferId}`, caller.idToken);

        if (!trMeta.exists || !trMeta.data) throw new Error('Transfert introuvable.');
        const tr = trMeta.data as Record<string, any>;
        if (tr.reconciliationStatus !== 'A_RAPPROCHER') {
          throw new Error('Ce transfert ne nécessite pas de rapprochement ou a déjà été rapproché.');
        }

        const itemsList = Array.isArray(tr.items) ? tr.items : [];
        const writes: Record<string, unknown>[] = [];
        const adminUpdates: Array<() => Promise<void>> = [];

        const depotMetas = hasAdminSdk
          ? await Promise.all(itemsList.map((it: any) => getFirestore().doc(`stocks/depot_principal_${it.productId}`).get()))
          : await Promise.all(itemsList.map((it: any) => firestoreRestGetWithMeta(`stocks/depot_principal_${it.productId}`, caller.idToken)));

        const updatedItems = itemsList.map((item: any, idx: number) => {
          const sent = Number(item.quantity || 0);
          const received = tr.status === 'REJETE' ? 0 : Number(item.receivedQuantity ?? sent);
          const toAccount = sent - received;
          if (toAccount <= 0) return item;

          const rec = lineMap.get(item.productId) || { returnedQuantity: toAccount, lostQuantity: 0 };
          if (rec.returnedQuantity < 0 || rec.lostQuantity < 0 || rec.returnedQuantity + rec.lostQuantity !== toAccount) {
            throw new Error(`Écart invalide pour ${item.productName} : retourné + manquant doit égaler ${toAccount}.`);
          }

          if (hasAdminSdk) {
            const snap = depotMetas[idx] as FirebaseFirestore.DocumentSnapshot;
            if (snap.exists) {
              const d = snap.data()!;
              const prevCur = Number(d.currentStock || 0);
              const prevRes = Number(d.reservedStock || 0);
              const releaseRes = tr.status === 'REJETE' ? 0 : Math.min(prevRes, toAccount);
              const nextCur = Math.max(0, prevCur - rec.lostQuantity);
              const nextRes = Math.max(0, prevRes - releaseRes);

              adminUpdates.push(async () => {
                const db = getFirestore();
                await db.doc(`stocks/depot_principal_${item.productId}`).update({
                  currentStock: nextCur,
                  reservedStock: nextRes,
                  availableStock: nextCur - nextRes,
                  updatedAt: nowIso,
                });
                if (rec.lostQuantity > 0) {
                  const mRef = db.collection('stock_movements').doc();
                  await mRef.set({
                    id: mRef.id,
                    movementType: 'AJUSTEMENT',
                    locationId: 'depot_principal',
                    productId: item.productId,
                    productReference: item.productReference,
                    productName: item.productName,
                    quantity: -rec.lostQuantity,
                    previousStock: prevCur,
                    newStock: nextCur,
                    referenceDocumentId: tr.transferNumber,
                    operatorId: manager.uid,
                    operatorName: manager.displayName,
                    operatorMatricule: manager.matricule,
                    reason: `Rapprochement physique ${tr.transferNumber} (${rec.lostQuantity} non retourné/perdu) : ${cleanNotes}`,
                    createdAt: nowIso,
                    createdAtMillis: nowMs,
                  });
                }
              });
            }
          } else {
            const dMeta = depotMetas[idx] as any;
            if (dMeta.exists && dMeta.data) {
              const prevCur = Number(dMeta.data.currentStock || 0);
              const prevRes = Number(dMeta.data.reservedStock || 0);
              const releaseRes = tr.status === 'REJETE' ? 0 : Math.min(prevRes, toAccount);
              const nextCur = Math.max(0, prevCur - rec.lostQuantity);
              const nextRes = Math.max(0, prevRes - releaseRes);

              writes.push(
                buildRestWrite(
                  `stocks/depot_principal_${item.productId}`,
                  {
                    ...dMeta.data,
                    currentStock: nextCur,
                    reservedStock: nextRes,
                    availableStock: nextCur - nextRes,
                    updatedAt: nowIso,
                  },
                  dMeta.updateTime ? { updateTime: dMeta.updateTime } : { exists: true }
                )
              );
              if (rec.lostQuantity > 0) {
                const movId = `mov_${nowMs}_adj_${idx}_${crypto.randomBytes(2).toString('hex')}`;
                writes.push(
                  buildRestWrite(
                    `stock_movements/${movId}`,
                    {
                      id: movId,
                      movementType: 'AJUSTEMENT',
                      locationId: 'depot_principal',
                      productId: item.productId,
                      productReference: item.productReference,
                      productName: item.productName,
                      quantity: -rec.lostQuantity,
                      previousStock: prevCur,
                      newStock: nextCur,
                      referenceDocumentId: tr.transferNumber,
                      operatorId: manager.uid,
                      operatorName: manager.displayName,
                      operatorMatricule: manager.matricule,
                      reason: `Rapprochement physique ${tr.transferNumber} (${rec.lostQuantity} non retourné/perdu) : ${cleanNotes}`,
                      createdAt: nowIso,
                      createdAtMillis: nowMs,
                    },
                    { exists: false }
                  )
                );
              }
            }
          }

          return {
            ...item,
            returnedQuantity: rec.returnedQuantity,
            discrepancyQuantity: rec.lostQuantity,
          };
        });

        const updatedDoc: Record<string, any> = {
          ...tr,
          items: updatedItems,
          reconciliationStatus: 'RAPPROCHE',
          reconciledBy: manager.uid,
          reconciledByName: manager.displayName,
          reconciledAt: nowIso,
          reconciliationNotes: cleanNotes,
        };

        if (hasAdminSdk) {
          for (const fn of adminUpdates) await fn();
          await getFirestore().doc(`transfers/${transferId}`).set(updatedDoc);
        } else {
          writes.push(
            buildRestWrite(
              `transfers/${transferId}`,
              updatedDoc,
              trMeta.updateTime ? { updateTime: trMeta.updateTime } : { exists: true }
            )
          );
          await firestoreRestCommit(writes, caller.idToken);
        }

        return updatedDoc;
      });

      await writeServerAuditLog(
        'TRANSFER_RECONCILED',
        `transfers/${transferId}`,
        { transferNumber: reconciled.transferNumber, notes: cleanNotes },
        {
          uid: manager.uid,
          name: manager.displayName,
          email: manager.email,
          role: manager.role,
          matricule: manager.matricule,
        },
        caller.idToken,
        'depot_principal',
        {
          previousValue: { reconciliationStatus: 'A_RAPPROCHER', transferNumber: reconciled.transferNumber },
          newValue: { reconciliationStatus: 'RAPPROCHE', transferNumber: reconciled.transferNumber },
          reason: cleanNotes,
        }
      );

      res.json({ transfer: reconciled });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors du rapprochement physique.' });
    }
  });

  // -------------------------------------------------------------
  // INVENTAIRES & RÉAPPROVISIONNEMENT BOUTIQUES
  // -------------------------------------------------------------
  app.post('/api/inventories/targets', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const manager = await requireCatalogManager(caller);
      const { locationId, targets } = req.body || {};

      if (locationId !== 'boutique_1' && locationId !== 'boutique_2') {
        res.status(400).json({ error: 'Emplacement cible invalide (Boutique 1 ou Boutique 2 uniquement).' });
        return;
      }
      if (!Array.isArray(targets) || targets.length === 0) {
        res.status(400).json({ error: 'Aucune quantité cible fournie.' });
        return;
      }

      const cleanMap = new Map<string, number>();
      for (const t of targets) {
        const pid = String(t?.productId || '').trim();
        if (!pid) continue;
        const qty = Math.floor(Number(t?.targetQuantity ?? 0));
        if (!Number.isFinite(qty) || qty < 0) {
          res.status(400).json({ error: 'Les quantités cibles doivent être des entiers >= 0.' });
          return;
        }
        cleanMap.set(pid, qty);
      }

      const entries = Array.from(cleanMap.entries());
      if (entries.length === 0) {
        res.status(400).json({ error: 'Aucun article valide pour la mise à jour des quantités cibles.' });
        return;
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const updatedTargets: Array<Record<string, any>> = [];

      if (hasAdminSdk) {
        const db = getFirestore();
        const prodSnaps = await Promise.all(entries.map(([pid]) => db.doc(`products/${pid}`).get()));
        const batch = db.batch();
        for (let i = 0; i < entries.length; i++) {
          const [pid, qty] = entries[i];
          const prodSnap = prodSnaps[i];
          if (!prodSnap.exists) {
            throw new Error(`Article introuvable (${pid}).`);
          }
          const prod = prodSnap.data()!;
          const targetId = `${locationId}_${pid}`;
          const targetDoc = {
            id: targetId,
            locationId,
            productId: pid,
            productReference: prod.reference,
            productName: prod.name,
            targetQuantity: qty,
            updatedAt: nowIso,
            updatedAtMillis: nowMs,
            updatedBy: manager.displayName,
          };
          batch.set(db.doc(`boutique_targets/${targetId}`), targetDoc);
          updatedTargets.push(targetDoc);
        }
        await batch.commit();
      } else {
        const prodResults = await Promise.all(entries.map(([pid]) => firestoreRestGet(`products/${pid}`, caller.idToken)));
        const existingMetas = await Promise.all(
          entries.map(([pid]) => firestoreRestGetWithMeta(`boutique_targets/${locationId}_${pid}`, caller.idToken))
        );

        const writes: Record<string, unknown>[] = [];
        for (let i = 0; i < entries.length; i++) {
          const [pid, qty] = entries[i];
          const prod = prodResults[i];
          if (!prod) {
            throw new Error(`Article introuvable (${pid}).`);
          }
          const targetId = `${locationId}_${pid}`;
          const targetDoc = {
            id: targetId,
            locationId,
            productId: pid,
            productReference: prod.reference,
            productName: prod.name,
            targetQuantity: qty,
            updatedAt: nowIso,
            updatedAtMillis: nowMs,
            updatedBy: manager.displayName,
          };
          const meta = existingMetas[i];
          writes.push(
            buildRestWrite(
              `boutique_targets/${targetId}`,
              targetDoc,
              meta.exists && meta.updateTime ? { updateTime: meta.updateTime } : { exists: false }
            )
          );
          updatedTargets.push(targetDoc);
        }

        for (let start = 0; start < writes.length; start += 450) {
          await firestoreRestCommit(writes.slice(start, start + 450), caller.idToken);
        }
      }

      await writeServerAuditLog(
        'TARGET_STOCK_UPDATED',
        `boutique_targets/${locationId}`,
        {
          locationId,
          updatedCount: updatedTargets.length,
          sample: updatedTargets.slice(0, 5).map((t) => ({ ref: t.productReference, target: t.targetQuantity })),
        },
        {
          uid: manager.uid,
          name: manager.displayName,
          email: manager.email,
          role: manager.role,
          matricule: manager.matricule,
        },
        caller.idToken,
        locationId,
        {
          newValue: {
            locationId,
            updatedCount: updatedTargets.length,
          },
        }
      );

      res.json({ updatedTargets });
    } catch (err: any) {
      const status = err.message?.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: err.message || 'Erreur lors de la mise à jour des quantités cibles.' });
    }
  });

  app.post('/api/inventories/validate', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const { locationId, lines, notes } = req.body || {};

      if (!VALID_LOCATIONS.includes(locationId)) {
        res.status(400).json({ error: 'Emplacement d’inventaire invalide.' });
        return;
      }

      if (
        operator.role !== 'super_admin' &&
        operator.role !== 'depot_manager' &&
        (operator.role !== 'boutique_lead_seller' || operator.assignedLocationId !== locationId)
      ) {
        res.status(403).json({
          error: 'Accès refusé : vous ne pouvez valider un inventaire physique que pour votre emplacement autorisé.',
        });
        return;
      }

      const rawLines: Array<InventoryLineSubmissionInput & { salesSinceLastInventory?: number }> = Array.isArray(lines)
        ? lines
        : [];
      const dedupedLines: InventoryLineSubmissionInput[] = [];
      const salesSinceByProduct = new Map<string, number>();
      const seenIds = new Set<string>();
      for (const l of rawLines) {
        const pid = String(l?.productId || '').trim();
        if (!pid || seenIds.has(pid)) continue;
        seenIds.add(pid);
        dedupedLines.push({
          productId: pid,
          physicalStock: Number(l.physicalStock),
          reason: l.reason,
        });
        if (l.salesSinceLastInventory !== undefined) {
          salesSinceByProduct.set(pid, Math.max(0, Math.floor(Number(l.salesSinceLastInventory || 0))));
        }
      }

      if (dedupedLines.length === 0) {
        res.status(400).json({ error: 'Aucun article sélectionné pour la session d’inventaire.' });
        return;
      }

      const locationName = getLocationLabel(locationId);
      const cleanNotes = String(notes || '').trim();

      const inventoryOutcome = await withLocationQueue(`inventory_${locationId}`, async () => {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const dateFr = formatAbidjanDateFr(nowMs);

        if (hasAdminSdk) {
          const db = getFirestore();
          return db.runTransaction(async (tx) => {
            const counterRef = db.doc('counters/inventories');
            const counterSnap = await tx.get(counterRef);
            let curSeq = counterSnap.exists ? Number(counterSnap.data()?.lastSequence || 0) : 0;
            if (!counterSnap.exists) {
              const allInvSnap = await db.collection('inventories').get();
              curSeq = allInvSnap.size;
            }
            const nextSeq = curSeq + 1;
            const sessionNumber = formatInventoryNumber(nextSeq, nowMs);

            const prodSnaps = await Promise.all(dedupedLines.map((l) => tx.get(db.doc(`products/${l.productId}`))));
            const stockSnaps = await Promise.all(
              dedupedLines.map((l) => tx.get(db.doc(`stocks/${locationId}_${l.productId}`)))
            );

            const productsMap = new Map<string, any>();
            const stocksMap = new Map<string, any>();

            for (let i = 0; i < dedupedLines.length; i++) {
              const pid = dedupedLines[i].productId;
              const pSnap = prodSnaps[i];
              if (pSnap.exists) {
                productsMap.set(pid, pSnap.data());
              }
              const sSnap = stockSnaps[i];
              if (sSnap.exists) {
                stocksMap.set(`${locationId}_${pid}`, sSnap.data());
              }
            }

            const validated = validateInventoryLines({
              locationId,
              lines: dedupedLines,
              productsMap,
              stocksMap,
              salesSinceByProduct,
            });

            const stockChanges: Array<{ product: any; locationId: string; previousStock: number; newStock: number }> = [];

            for (const item of validated.items) {
              if (item.difference === 0) continue;
              const prodData = productsMap.get(item.productId);
              if (prodData) {
                stockChanges.push({
                  product: { ...prodData, id: item.productId },
                  locationId,
                  previousStock: item.theoreticalStock,
                  newStock: item.physicalStock,
                });
              }
              const existingStock = stocksMap.get(`${locationId}_${item.productId}`);
              const reserved = existingStock ? Number(existingStock.reservedStock || 0) : 0;
              const stockDoc = {
                id: `${locationId}_${item.productId}`,
                locationId,
                productId: item.productId,
                productReference: item.productReference,
                productName: item.productName,
                currentStock: item.physicalStock,
                reservedStock: reserved,
                availableStock: item.physicalStock - reserved,
                updatedAt: nowIso,
              };
              tx.set(db.doc(`stocks/${locationId}_${item.productId}`), stockDoc);

              const movRef = db.collection('stock_movements').doc();
              tx.set(movRef, {
                id: movRef.id,
                movementType: 'AJUSTEMENT',
                locationId,
                productId: item.productId,
                productReference: item.productReference,
                productName: item.productName,
                quantity: item.difference,
                previousStock: item.theoreticalStock,
                newStock: item.physicalStock,
                referenceDocumentId: sessionNumber,
                operatorId: operator.uid,
                operatorName: operator.displayName,
                operatorMatricule: operator.matricule,
                reason: `Inventaire ${sessionNumber} : ${item.reason}`,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              });
            }

            const invRef = db.collection('inventories').doc();
            const sessionDoc = {
              id: invRef.id,
              locationId,
              locationName,
              sessionNumber,
              status: 'VALIDE',
              conductedBy: operator.uid,
              conductedByName: operator.displayName,
              conductedByMatricule: operator.matricule,
              items: validated.items,
              totalItemsChecked: validated.items.length,
              discrepancyItemsCount: validated.discrepancyItemsCount,
              totalVarianceItems: validated.totalVarianceItems,
              totalVarianceValue: validated.totalVarianceValue,
              notes: cleanNotes,
              date: dateFr,
              createdAt: nowIso,
              createdAtMillis: nowMs,
              validatedAt: nowIso,
            };

            tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
            tx.set(invRef, sessionDoc);
            return { session: sessionDoc, stockChanges };
          });
        }

        // REST mode optimiste
        const MAX_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          const counterMeta = await firestoreRestGetWithMeta('counters/inventories', caller.idToken);
          let curSeq = counterMeta.exists ? Number(counterMeta.data?.lastSequence || 0) : 0;
          if (!counterMeta.exists) {
            curSeq = await firestoreRestCountCollection('inventories', caller.idToken);
          }
          const nextSeq = curSeq + 1;
          const sessionNumber = formatInventoryNumber(nextSeq, nowMs);

          const prodResults = await Promise.all(
            dedupedLines.map((l) => firestoreRestGet(`products/${l.productId}`, caller.idToken))
          );
          const stockMetas = await Promise.all(
            dedupedLines.map((l) =>
              firestoreRestGetWithMeta(`stocks/${locationId}_${l.productId}`, caller.idToken)
            )
          );

          const productsMap = new Map<string, any>();
          const stocksMap = new Map<string, any>();
          const stockMetaByPid = new Map<string, { exists: boolean; data: any; updateTime?: string }>();

          for (let i = 0; i < dedupedLines.length; i++) {
            const pid = dedupedLines[i].productId;
            if (prodResults[i]) productsMap.set(pid, prodResults[i]);
            if (stockMetas[i].exists && stockMetas[i].data) {
              stocksMap.set(`${locationId}_${pid}`, stockMetas[i].data);
            }
            stockMetaByPid.set(pid, stockMetas[i]);
          }

          const validated = validateInventoryLines({
            locationId,
            lines: dedupedLines,
            productsMap,
            stocksMap,
            salesSinceByProduct,
          });

          const writes: Record<string, unknown>[] = [];
          const extraMovementWrites: Record<string, unknown>[] = [];
          const stockChanges: Array<{ product: any; locationId: string; previousStock: number; newStock: number }> = [];

          for (let i = 0; i < validated.items.length; i++) {
            const item = validated.items[i];
            if (item.difference === 0) continue;
            const prodData = productsMap.get(item.productId);
            if (prodData) {
              stockChanges.push({
                product: { ...prodData, id: item.productId },
                locationId,
                previousStock: item.theoreticalStock,
                newStock: item.physicalStock,
              });
            }

            const sMeta = stockMetaByPid.get(item.productId);
            const reserved = sMeta?.exists && sMeta.data ? Number(sMeta.data.reservedStock || 0) : 0;

            writes.push(
              buildRestWrite(
                `stocks/${locationId}_${item.productId}`,
                {
                  id: `${locationId}_${item.productId}`,
                  locationId,
                  productId: item.productId,
                  productReference: item.productReference,
                  productName: item.productName,
                  currentStock: item.physicalStock,
                  reservedStock: reserved,
                  availableStock: item.physicalStock - reserved,
                  updatedAt: nowIso,
                },
                sMeta?.exists && sMeta.updateTime ? { updateTime: sMeta.updateTime } : { exists: false }
              )
            );

            const movId = `mov_${nowMs}_inv_${i}_${crypto.randomBytes(2).toString('hex')}`;
            const movWrite = buildRestWrite(
              `stock_movements/${movId}`,
              {
                id: movId,
                movementType: 'AJUSTEMENT',
                locationId,
                productId: item.productId,
                productReference: item.productReference,
                productName: item.productName,
                quantity: item.difference,
                previousStock: item.theoreticalStock,
                newStock: item.physicalStock,
                referenceDocumentId: sessionNumber,
                operatorId: operator.uid,
                operatorName: operator.displayName,
                operatorMatricule: operator.matricule,
                reason: `Inventaire ${sessionNumber} : ${item.reason}`,
                createdAt: nowIso,
                createdAtMillis: nowMs,
              },
              { exists: false }
            );
            if (writes.length < 480) {
              writes.push(movWrite);
            } else {
              extraMovementWrites.push(movWrite);
            }
          }

          const invId = `inv_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
          const sessionDoc = {
            id: invId,
            locationId,
            locationName,
            sessionNumber,
            status: 'VALIDE',
            conductedBy: operator.uid,
            conductedByName: operator.displayName,
            conductedByMatricule: operator.matricule,
            items: validated.items,
            totalItemsChecked: validated.items.length,
            discrepancyItemsCount: validated.discrepancyItemsCount,
            totalVarianceItems: validated.totalVarianceItems,
            totalVarianceValue: validated.totalVarianceValue,
            notes: cleanNotes,
            date: dateFr,
            createdAt: nowIso,
            createdAtMillis: nowMs,
            validatedAt: nowIso,
          };

          writes.push(
            buildRestWrite(
              'counters/inventories',
              { lastSequence: nextSeq, updatedAt: nowIso },
              counterMeta.exists && counterMeta.updateTime
                ? { updateTime: counterMeta.updateTime }
                : { exists: false }
            )
          );
          writes.push(buildRestWrite(`inventories/${invId}`, sessionDoc, { exists: false }));

          try {
            await firestoreRestCommit(writes, caller.idToken);
            for (let start = 0; start < extraMovementWrites.length; start += 450) {
              await firestoreRestCommit(extraMovementWrites.slice(start, start + 450), caller.idToken);
            }
            return { session: sessionDoc, stockChanges };
          } catch (err: any) {
            if (
              err.message?.includes('409') ||
              err.message?.includes('FAILED_PRECONDITION') ||
              err.message?.includes('ABORTED')
            ) {
              if (attempt < MAX_RETRIES - 1) continue;
            }
            throw err;
          }
        }
        throw new Error('Conflit concurrentiel lors de la validation de l’inventaire. Veuillez réessayer.');
      });

      const createdSession = inventoryOutcome.session;

      await writeServerAuditLog(
        'INVENTORY_VALIDATED',
        `inventories/${createdSession.id}`,
        {
          sessionNumber: createdSession.sessionNumber,
          locationId,
          totalItemsChecked: createdSession.totalItemsChecked,
          discrepancyItemsCount: createdSession.discrepancyItemsCount,
          totalVarianceItems: createdSession.totalVarianceItems,
          totalVarianceValue: createdSession.totalVarianceValue,
        },
        {
          uid: operator.uid,
          name: operator.displayName,
          email: operator.email,
          role: operator.role,
          matricule: operator.matricule,
        },
        caller.idToken,
        locationId,
        {
          newValue: {
            sessionNumber: createdSession.sessionNumber,
            locationId,
            totalItemsChecked: createdSession.totalItemsChecked,
            discrepancyItemsCount: createdSession.discrepancyItemsCount,
            totalVarianceItems: createdSession.totalVarianceItems,
          },
          reason: cleanNotes || null,
        }
      );

      await emitStockAlertNotificationsForChanges(
        inventoryOutcome.stockChanges || [],
        operator.displayName,
        caller.idToken
      );

      res.json({ session: createdSession });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de la validation de l’inventaire.';
      const status = msg.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // -------------------------------------------------------------
  // EXPENSES MANAGEMENT SERVER API (DEP-YYYY-00001 + RBAC + Anti-Doublon)
  // -------------------------------------------------------------
  app.post('/api/expenses/create', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const operator = await requireActiveOperator(caller);
      const {
        locationId: rawLoc,
        category: rawCat,
        amount: rawAmount,
        description: rawDesc,
        receiptRef: rawReceipt,
        paymentMethod: rawMethod,
        idempotencyKey: rawIdempotencyKey,
      } = req.body || {};

      const requestedLocation = String(rawLoc || operator.assignedLocationId).trim();
      if (
        !canActorRecordExpense(
          {
            role: operator.role,
            assignedLocationId: operator.assignedLocationId,
            isActive: true,
          },
          requestedLocation
        )
      ) {
        res.status(403).json({
          error: 'Accès refusé : vous ne pouvez enregistrer une dépense que pour votre emplacement autorisé.',
        });
        return;
      }

      const validated = validateExpenseInput({
        locationId: requestedLocation,
        category: String(rawCat || 'DIVERS'),
        amount: Number(rawAmount),
        description: String(rawDesc || ''),
        receiptRef: rawReceipt ? String(rawReceipt) : '',
        paymentMethod: rawMethod ? String(rawMethod) : 'ESPECES',
      });

      const cleanKey = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';
      const deterministicExpId = cleanKey
        ? `exp_${crypto.createHash('sha256').update(`${operator.uid}:${cleanKey}`).digest('hex').slice(0, 24)}`
        : null;

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const dateFr = formatAbidjanDateFr(nowMs);
      const timeHHmm = formatAbidjanTimeHHmm(nowMs);
      const locationName = getLocationLabel(validated.locationId);

      const outcome = await withLocationQueue('expenses_seq', async () => {
        if (hasAdminSdk) {
          const db = getFirestore();
          if (deterministicExpId) {
            const existingSnap = await db.doc(`expenses/${deterministicExpId}`).get();
            if (existingSnap.exists) {
              return { expense: existingSnap.data()!, idempotentReplay: true };
            }
          }

          const recentSnap = await db
            .collection('expenses')
            .where('locationId', '==', validated.locationId)
            .where('createdAtMillis', '>=', nowMs - 5 * 60 * 1000)
            .get();
          const recentList = recentSnap.docs.map((d) => d.data() as any);
          const duplicate = findRecentDuplicateExpense(
            recentList,
            {
              locationId: validated.locationId,
              category: validated.category,
              amount: validated.amount,
              description: validated.description,
              recordedBy: operator.uid,
            },
            nowMs
          );
          if (duplicate) {
            const err = new Error(
              `Doublon détecté : une dépense identique (${duplicate.reference}) vient déjà d'être enregistrée il y a moins de 5 minutes.`
            ) as Error & { status?: number };
            err.status = 409;
            throw err;
          }

          const counterRef = db.doc('counters/expenses');
          const expRef = deterministicExpId ? db.doc(`expenses/${deterministicExpId}`) : db.collection('expenses').doc();

          const expenseDoc = await db.runTransaction(async (tx) => {
            if (deterministicExpId) {
              const txExisting = await tx.get(expRef);
              if (txExisting.exists) {
                return txExisting.data()!;
              }
            }
            const cSnap = await tx.get(counterRef);
            const nextSeq = (cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
            const reference = formatExpenseReference(nextSeq, nowMs);

            const docPayload = {
              id: expRef.id,
              reference,
              locationId: validated.locationId,
              locationName,
              category: validated.category,
              amount: validated.amount,
              description: validated.description,
              receiptRef: validated.receiptRef,
              paymentMethod: validated.paymentMethod,
              recordedBy: operator.uid,
              recordedByName: operator.displayName,
              recordedByMatricule: operator.matricule,
              date: dateFr,
              time: timeHHmm,
              createdAt: nowIso,
              createdAtMillis: nowMs,
            };

            tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
            tx.set(expRef, docPayload);
            return docPayload;
          });
          return { expense: expenseDoc, idempotentReplay: false };
        }

        // REST mode optimiste
        if (deterministicExpId) {
          const existingMeta = await firestoreRestGetWithMeta(`expenses/${deterministicExpId}`, caller.idToken);
          if (existingMeta.exists && existingMeta.data) {
            return { expense: existingMeta.data, idempotentReplay: true };
          }
        }

        const recentExpenses = await firestoreRestQuery(
          'expenses',
          'locationId',
          'EQUAL',
          validated.locationId,
          caller.idToken,
          100
        ).catch(() => []);
        const duplicate = findRecentDuplicateExpense(
          recentExpenses as any[],
          {
            locationId: validated.locationId,
            category: validated.category,
            amount: validated.amount,
            description: validated.description,
            recordedBy: operator.uid,
          },
          nowMs
        );
        if (duplicate) {
          const err = new Error(
            `Doublon détecté : une dépense identique (${duplicate.reference}) vient déjà d'être enregistrée il y a moins de 5 minutes.`
          ) as Error & { status?: number };
          err.status = 409;
          throw err;
        }

        const MAX_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
          const counterMeta = await firestoreRestGetWithMeta('counters/expenses', caller.idToken);
          let curSeq = counterMeta.exists ? Number(counterMeta.data?.lastSequence || 0) : 0;
          if (!counterMeta.exists) {
            curSeq = await firestoreRestCountCollection('expenses', caller.idToken);
          }
          const nextSeq = curSeq + 1;
          const reference = formatExpenseReference(nextSeq, nowMs);
          const expId = deterministicExpId || `exp_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;

          const expenseDoc = {
            id: expId,
            reference,
            locationId: validated.locationId,
            locationName,
            category: validated.category,
            amount: validated.amount,
            description: validated.description,
            receiptRef: validated.receiptRef,
            paymentMethod: validated.paymentMethod,
            recordedBy: operator.uid,
            recordedByName: operator.displayName,
            recordedByMatricule: operator.matricule,
            date: dateFr,
            time: timeHHmm,
            createdAt: nowIso,
            createdAtMillis: nowMs,
          };

          const writes = [
            buildRestWrite(
              'counters/expenses',
              { lastSequence: nextSeq, updatedAt: nowIso },
              counterMeta.exists && counterMeta.updateTime
                ? { updateTime: counterMeta.updateTime }
                : { exists: false }
            ),
            buildRestWrite(`expenses/${expId}`, expenseDoc, { exists: false }),
          ];

          try {
            await firestoreRestCommit(writes, caller.idToken);
            return { expense: expenseDoc, idempotentReplay: false };
          } catch (err: any) {
            if (deterministicExpId) {
              const dupCheck = await firestoreRestGet(`expenses/${deterministicExpId}`, caller.idToken).catch(() => null);
              if (dupCheck) {
                return { expense: dupCheck, idempotentReplay: true };
              }
            }
            if (
              (err.message?.includes('409') ||
                err.message?.includes('FAILED_PRECONDITION') ||
                err.message?.includes('ABORTED')) &&
              attempt < MAX_RETRIES - 1
            ) {
              continue;
            }
            throw err;
          }
        }
        throw new Error('Conflit concurrentiel lors de l’enregistrement de la dépense. Veuillez réessayer.');
      });

      const createdExpense = outcome.expense;
      if (!outcome.idempotentReplay) {
        await writeServerAuditLog(
          'EXPENSE_CREATED',
          `expenses/${createdExpense.id}`,
          {
            reference: createdExpense.reference,
            category: createdExpense.category,
            amount: createdExpense.amount,
            locationId: createdExpense.locationId,
            receiptRef: createdExpense.receiptRef || '',
          },
          {
            uid: operator.uid,
            name: operator.displayName,
            email: operator.email,
            role: operator.role,
            matricule: operator.matricule,
          },
          caller.idToken,
          validated.locationId,
          {
            newValue: {
              reference: createdExpense.reference,
              category: createdExpense.category,
              amount: createdExpense.amount,
              paymentMethod: createdExpense.paymentMethod,
              description: createdExpense.description,
            },
            reason: validated.description,
          }
        );

        await writeServerNotification(
          {
            type: 'EXPENSE_CREATED',
            title: `Dépense enregistrée : ${createdExpense.reference}`,
            message: `${operator.displayName} a enregistré une dépense (${createdExpense.category}) de ${Number(createdExpense.amount || 0).toLocaleString('fr-FR')} FCFA sur ${locationName}.`,
            targetLocationId: validated.locationId,
            targetRole: 'ALL',
            targetPage: 'depenses',
            referenceNumber: createdExpense.reference,
            actorName: operator.displayName,
          },
          caller.idToken
        );
      }

      res.json({ expense: createdExpense, idempotentReplay: outcome.idempotentReplay });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de l’enregistrement de la dépense.';
      const status =
        err?.status === 409 || msg.includes('Doublon détecté')
          ? 409
          : msg.includes('Accès refusé')
          ? 403
          : 400;
      res.status(status).json({ error: msg });
    }
  });

  // -------------------------------------------------------------
  // SAUVEGARDE & RESTAURATION SYSTÈME (Super Admin Exclusif + SHA-256)
  // -------------------------------------------------------------
  const BACKUP_EXPORT_COLLECTIONS = [
    'locations',
    'settings',
    'users',
    'admins',
    'products',
    'stocks',
    'transfers',
    'sales',
    'daily_reports',
    'expenses',
    'boutique_targets',
    'inventories',
    'counters',
    'notifications',
    'stock_movements',
    'audit_logs',
  ] as const;

  const RESTORABLE_COLLECTIONS = new Set<string>([
    'locations',
    'settings',
    'users',
    'admins',
    'products',
    'stocks',
    'transfers',
    'sales',
    'daily_reports',
    'expenses',
    'boutique_targets',
    'inventories',
    'counters',
    'notifications',
    'stock_movements',
  ]);

  app.get('/api/admin/backup', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const adminOperator = await requireSuperAdmin(caller);
      const collections: Record<string, Array<Record<string, unknown>>> = {};
      const counts: Record<string, number> = {};

      for (const col of BACKUP_EXPORT_COLLECTIONS) {
        let rows: Array<{ id: string; data: Record<string, any> }> = [];
        if (hasAdminSdk) {
          const snap = await getFirestore().collection(col).get();
          rows = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
        } else {
          rows = await firestoreRestListCollection(col, caller.idToken);
        }
        rows.sort((a, b) => a.id.localeCompare(b.id));
        collections[col] = rows.map((r) => ({ __docId: r.id, ...r.data }));
        counts[col] = rows.length;
      }

      const checksumSha256 = crypto
        .createHash('sha256')
        .update(canonicalJsonStringify(collections))
        .digest('hex');

      const backupPayload = {
        format: 'GESTOCK_PRO_BACKUP_V1' as const,
        projectId: PROJECT_ID,
        exportedAt: new Date().toISOString(),
        exportedBy: `${adminOperator.displayName} (${adminOperator.matricule})`,
        counts,
        checksumSha256,
        collections,
      };

      await writeServerAuditLog(
        'SYSTEM_BACKUP_EXPORTED',
        'system/backup',
        { counts, checksumSha256 },
        {
          uid: adminOperator.uid,
          name: adminOperator.displayName,
          email: adminOperator.email,
          role: 'super_admin',
          matricule: adminOperator.matricule,
        },
        caller.idToken,
        'depot_principal',
        { newValue: { totalCollections: BACKUP_EXPORT_COLLECTIONS.length, checksumSha256 } }
      );

      res.json(backupPayload);
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de la génération de la sauvegarde.';
      const status = msg.includes('Accès refusé') ? 403 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/admin/restore', verifyFirebaseIdToken, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const caller = req.caller!;
      const adminOperator = await requireSuperAdmin(caller);
      const body = (req.body || {}) as Record<string, any>;

      if (body.format !== 'GESTOCK_PRO_BACKUP_V1' || !body.collections || typeof body.collections !== 'object') {
        res.status(400).json({ error: 'Format de sauvegarde GESTOCK PRO invalide.' });
        return;
      }
      if (typeof body.checksumSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(body.checksumSha256)) {
        res.status(400).json({ error: 'Empreinte SHA-256 manquante ou malformée.' });
        return;
      }

      const computedSha = crypto
        .createHash('sha256')
        .update(canonicalJsonStringify(body.collections))
        .digest('hex');

      if (computedSha !== body.checksumSha256.toLowerCase()) {
        res.status(400).json({
          error: 'Intégrité compromise : l’empreinte SHA-256 du fichier ne correspond pas aux données.',
        });
        return;
      }

      const counts: Record<string, number> = {};
      let restoredCount = 0;

      const entriesToWrite: Array<{ path: string; data: Record<string, unknown> }> = [];
      for (const [col, docs] of Object.entries(body.collections as Record<string, unknown>)) {
        if (!RESTORABLE_COLLECTIONS.has(col) || !Array.isArray(docs)) continue;
        let colCount = 0;
        for (const rawDoc of docs) {
          if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) continue;
          const docObj = { ...(rawDoc as Record<string, unknown>) };
          const docId = String(docObj.__docId || docObj.id || '').trim();
          delete docObj.__docId;
          if (!docId || docId.includes('/')) continue;

          // Protection anti-auto-verrouillage du Super Administrateur opérateur
          if (col === 'users' && docId === adminOperator.uid) {
            if (docObj.role !== 'super_admin' || docObj.isActive !== true) {
              throw new Error(
                'Restauration refusée : cette sauvegarde modifierait ou désactiverait votre propre compte Super Administrateur.'
              );
            }
          }

          entriesToWrite.push({ path: `${col}/${docId}`, data: docObj });
          colCount++;
          restoredCount++;
        }
        counts[col] = colCount;
      }

      if (hasAdminSdk) {
        const db = getFirestore();
        for (let i = 0; i < entriesToWrite.length; i += 400) {
          const chunk = entriesToWrite.slice(i, i + 400);
          const batch = db.batch();
          for (const entry of chunk) {
            batch.set(db.doc(entry.path), entry.data, { merge: false });
          }
          await batch.commit();
        }
      } else {
        for (let i = 0; i < entriesToWrite.length; i += 100) {
          const chunk = entriesToWrite.slice(i, i + 100);
          const writes = chunk.map((entry) => buildRestWrite(entry.path, entry.data));
          await firestoreRestCommit(writes, caller.idToken);
        }
      }

      await writeServerAuditLog(
        'SYSTEM_BACKUP_RESTORED',
        'system/restore',
        { restoredCount, counts, checksumSha256: body.checksumSha256 },
        {
          uid: adminOperator.uid,
          name: adminOperator.displayName,
          email: adminOperator.email,
          role: 'super_admin',
          matricule: adminOperator.matricule,
        },
        caller.idToken,
        'depot_principal',
        {
          newValue: { restoredCount, checksumSha256: body.checksumSha256 },
          reason: `Restauration de sauvegarde (${restoredCount} documents)`,
        }
      );

      res.json({ restoredCount, counts });
    } catch (err: any) {
      const msg = err.message || 'Erreur lors de la restauration de la sauvegarde.';
      const status = msg.includes('Accès refusé') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  // Mount Vite middleware in dev, or serve dist in production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    process.env.DISABLE_HMR = 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    // Vite 8 injects /@vite/client into index.html and CSS modules even when hmr/ws are false,
    // which unconditionally opens a WebSocket and raises "WebSocket closed without opened.".
    // Serve a clean WebSocket-free ESM shim preserving CSS injection and HMR no-op APIs.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();

if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}

let lastInsertedStyle;

export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => {
        lastInsertedStyle = undefined;
      }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}

export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document
      .querySelectorAll(\`link[rel="stylesheet"][data-vite-dev-id="\${CSS.escape(id)}"]\`)
      .forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}

export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}

export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}

export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GESTOCK PRO server running on http://0.0.0.0:${PORT} (Admin SDK active: ${hasAdminSdk})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GESTOCK PRO server:', err);
  process.exit(1);
});
