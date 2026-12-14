import { 
  collection, 
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  orderBy, 
  limit, 
  runTransaction,
  writeBatch,
  onSnapshot
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase/config';
import { 
  LocationModel, 
  UserModel, 
  ProductModel, 
  StockModel, 
  TransferModel, 
  SaleModel, 
  SalesReportModel, 
  StockMovementModel, 
  AuditLogModel,
  UserRole,
  PaymentMethod,
  PaymentSplit,
  ExpenseCategory,
  ExpenseModel,
  StockAlertConfigModel,
  BoutiqueTargetModel,
  InventorySessionModel,
  AppNotificationModel,
} from '../types';
import { formatArticleReference, validateStockAdjustment } from '../utils/stockAlerts';
import {
  formatTransferNumber,
  ReceptionLineInput,
  canRoleCreateTransfer,
} from '../utils/transferEngine';
import { canActorRecordExpense } from '../utils/financeEngine';
import { buildAuditLogPayload, detectStockAlertNotification } from '../utils/auditEngine';
import {
  createUserAccountFallback,
  updateUserAccountFallback,
  resetUserPasswordFallback,
  auditSelfPasswordChangeFallback,
  createProductFallback,
  updateProductFallback,
  importProductsBatchFallback,
  saveStockAlertConfigFallback,
  createTransferFallback,
  validateTransferFallback,
  rejectTransferFallback,
  reconcileTransferFallback,
  createSaleFallback,
  updateSaleFallback,
  deleteSaleFallback,
  createDailyReportFallback,
  updateDailyReportFallback,
  softDeleteDailyReportFallback,
  createExpenseFallback,
  saveBoutiqueTargetsFallback,
  validateInventorySessionFallback,
  exportSystemBackupFallback,
  restoreSystemBackupFallback,
} from './clientFallbackService';

// Formatters
export const formatFCFA = (amount: number): string => {
  return new Intl.NumberFormat('fr-FR', {
    style: 'decimal',
    maximumFractionDigits: 0
  }).format(amount) + ' FCFA';
};

export const formatDateAbidjan = (isoOrMillis: string | number): string => {
  const d = new Date(isoOrMillis);
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Africa/Abidjan'
  });
};

export const formatDateTimeAbidjan = (isoOrMillis: string | number): string => {
  const d = new Date(isoOrMillis);
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Abidjan'
  });
};

// Password generator
export function generateSecurePassword(length = 10): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;
  
  let pwd = '';
  pwd += upper[Math.floor(Math.random() * upper.length)];
  pwd += lower[Math.floor(Math.random() * lower.length)];
  pwd += digits[Math.floor(Math.random() * digits.length)];
  pwd += special[Math.floor(Math.random() * special.length)];
  
  for (let i = 4; i < length; i++) {
    pwd += all[Math.floor(Math.random() * all.length)];
  }
  return pwd.split('').sort(() => 0.5 - Math.random()).join('');
}

// Audit Logger (Immuable avec nom, rôle, emplacement, ancienne/nouvelle valeur et motif)
export async function createAuditLog(
  action: string,
  targetResource: string,
  details: Record<string, any>,
  user?: { id: string; email: string; role: string; displayName?: string; matricule?: string },
  locationId?: string,
  options?: {
    previousValue?: Record<string, unknown> | string | number | null;
    newValue?: Record<string, unknown> | string | number | null;
    reason?: string | null;
  }
) {
  try {
    const logCol = collection(db, 'audit_logs');
    const newDocRef = doc(logCol);
    const log: AuditLogModel = buildAuditLogPayload({
      id: newDocRef.id,
      action,
      targetResource,
      operator: {
        uid: user?.id || auth.currentUser?.uid || 'system',
        name: user?.displayName || auth.currentUser?.displayName || user?.email || 'Système',
        email: user?.email || auth.currentUser?.email || 'system@gestockpro.ci',
        role: user?.role || 'system',
        matricule: user?.matricule || '',
      },
      locationId,
      previousValue: options?.previousValue ?? null,
      newValue: options?.newValue ?? null,
      reason: options?.reason ?? (typeof details?.reason === 'string' ? details.reason : null),
      details,
      nowMs: Date.now(),
    });
    await setDoc(newDocRef, log);
  } catch (error) {
    console.warn('Audit log write warning:', error);
  }
}

// -------------------------------------------------------------
// DEFAULT INITIALIZATION & NETWORK RESILIENCE WRAPPER
// -------------------------------------------------------------
class ApiRouteUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiRouteUnavailableError';
  }
}

// Cache once per session if /api/* routes are absent on this host (e.g. Firebase Hosting static deploy)
let apiBackendUnavailable = false;

async function apiFetchJson<T = any>(
  url: string,
  init: RequestInit,
  defaultError: string,
  timeoutMs = 25000
): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Connexion réseau indisponible. Vérifiez votre accès Internet avant de réessayer.');
  }

  if (apiBackendUnavailable) {
    throw new ApiRouteUnavailableError('Backend API indisponible sur cet hébergement.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('Délai d’attente dépassé (réseau lent ou serveur occupé). Aucune opération partielle n’a été validée.');
    }
    throw new ApiRouteUnavailableError('Serveur API /api inaccessible.');
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 404 || res.status === 405 || res.status === 501) {
    apiBackendUnavailable = true;
    throw new ApiRouteUnavailableError(`Route API absente (HTTP ${res.status})`);
  }

  const contentType = res.headers.get('content-type') || '';
  const rawText = await res.text();
  let payload: any = null;
  if (rawText && contentType.includes('application/json')) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = null;
    }
  } else if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = null;
    }
  }

  if (!res.ok) {
    if (payload?.error) {
      throw new Error(payload.error);
    }
    throw new Error(`${defaultError} (HTTP ${res.status})`);
  }

  if (payload === null) {
    apiBackendUnavailable = true;
    throw new ApiRouteUnavailableError('Réponse serveur non JSON (hébergement statique).');
  }
  return payload as T;
}

async function apiFetchJsonWithFallback<T = any>(
  url: string,
  init: RequestInit,
  fallbackFn: () => Promise<T>,
  defaultError: string,
  timeoutMs = 25000
): Promise<T> {
  try {
    return await apiFetchJson<T>(url, init, defaultError, timeoutMs);
  } catch (err: any) {
    if (err instanceof ApiRouteUnavailableError) {
      return await fallbackFn();
    }
    throw err;
  }
}

export async function initializeGestockPro(_currentUserEmail?: string) {
  try {
    // 1. Locations
    const locRef = collection(db, 'locations');
    const locSnap = await getDocs(locRef);

    if (locSnap.empty) {
      const defaultLocations: LocationModel[] = [
        {
          id: 'depot_principal',
          name: 'Dépôt Principal — Zone Industrielle',
          type: 'DEPOT',
          address: 'Zone Industrielle de Yopougon, Abidjan',
          phone: '+225 07 00 11 22 33',
          isActive: true,
          createdAt: new Date().toISOString()
        },
        {
          id: 'boutique_1',
          name: 'Boutique 1 — Plateau Centre',
          type: 'BOUTIQUE',
          address: 'Avenue Chardy, Plateau, Abidjan',
          phone: '+225 05 44 55 66 77',
          isActive: true,
          createdAt: new Date().toISOString()
        },
        {
          id: 'boutique_2',
          name: 'Boutique 2 — Cocody Angré',
          type: 'BOUTIQUE',
          address: '8ème Tranche, Angré, Cocody, Abidjan',
          phone: '+225 01 88 99 00 11',
          isActive: true,
          createdAt: new Date().toISOString()
        }
      ];

      for (const loc of defaultLocations) {
        await setDoc(doc(db, 'locations', loc.id), loc);
      }
      console.log('Emplacements créés avec succès.');
    }

    return true;
  } catch (error: any) {
    console.warn('Initialization notice (Firestore permissions may be pending):', error?.message || error);
    return false;
  }
}

// -------------------------------------------------------------
// PRODUCTS & STOCKS
// -------------------------------------------------------------
export async function getNextProductReference(): Promise<string> {
  try {
    const idToken = await getCallerIdToken();
    const payload = await apiFetchJson<{ reference?: string }>(
      '/api/products/next-reference',
      { headers: { Authorization: `Bearer ${idToken}` } },
      'Erreur lors du calcul de référence article.',
      10000
    );
    if (payload?.reference) return payload.reference;
  } catch {
    // fallback below
  }

  try {
    const counterSnap = await getDoc(doc(db, 'counters', 'products'));
    if (counterSnap.exists()) {
      return formatArticleRefFallback(Number(counterSnap.data()?.lastSequence || 0) + 1);
    }
    const prodSnap = await getDocs(collection(db, 'products'));
    return formatArticleRefFallback(prodSnap.size + 1);
  } catch {
    return 'ART-000001';
  }
}

function formatArticleRefFallback(seq: number): string {
  return formatArticleReference(seq);
}

export async function createProduct(
  data: Omit<ProductModel, 'id' | 'reference' | 'createdAt'>,
  initialDepotStock: number,
  operator: UserModel
): Promise<ProductModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut créer des articles.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ product: ProductModel }>(
    '/api/products/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        ...data,
        initialDepotStock: Math.max(0, Math.floor(Number(initialDepotStock) || 0)),
      }),
    },
    async () => ({ product: await createProductFallback(data, initialDepotStock, operator) }),
    'Erreur serveur lors de la création de l’article.'
  );
  return payload.product;
}

export async function updateProduct(
  productId: string,
  data: Partial<ProductModel>,
  operator: UserModel
): Promise<ProductModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut modifier des articles.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ product: ProductModel }>(
    '/api/products/update',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ id: productId, ...data }),
    },
    async () => ({ product: await updateProductFallback(productId, data, operator) }),
    'Erreur serveur lors de la mise à jour de l’article.'
  );
  return payload.product;
}

export async function importProductsBatch(
  rows: Array<{
    name: string;
    category: string;
    characteristics: string;
    unit: string;
    purchasePrice: number;
    sellingPrice: number;
    maxStock: number;
    minStockAlert: number;
    isActive: boolean;
    initialDepotStock: number;
  }>,
  operator: UserModel
): Promise<{ importedCount: number; products: ProductModel[] }> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut importer des articles.');
  }

  const idToken = await getCallerIdToken();
  return apiFetchJsonWithFallback<{ importedCount: number; products: ProductModel[] }>(
    '/api/products/import',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ rows }),
    },
    () => importProductsBatchFallback(rows, operator),
    'Erreur serveur lors de l’importation Excel.',
    60000
  );
}

export async function saveStockAlertConfig(
  config: Omit<StockAlertConfigModel, 'id' | 'updatedAt' | 'updatedBy'>,
  operator: UserModel
): Promise<StockAlertConfigModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut configurer la formule des alertes.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ config: StockAlertConfigModel }>(
    '/api/settings/stock-alerts',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(config),
    },
    async () => ({ config: await saveStockAlertConfigFallback(config, operator) }),
    'Erreur serveur lors de la sauvegarde de la configuration.'
  );
  return payload.config;
}

export async function adjustStock(
  locationId: string,
  productId: string,
  newStock: number,
  reason: string,
  operator: UserModel,
  movementType: 'AJUSTEMENT' | 'APPROVISIONNEMENT' = 'AJUSTEMENT'
): Promise<void> {
  // Contrôle strict d'autorisation et de justification obligatoire
  const { cleanNewStock, cleanReason } = validateStockAdjustment(
    operator,
    locationId,
    newStock,
    reason
  );

  const stockId = `${locationId}_${productId}`;
  const stockRef = doc(db, 'stocks', stockId);
  const prodRef = doc(db, 'products', productId);
  const now = new Date();

  const { previousQty, adjustedProduct } = await runTransaction(db, async (tx) => {
    const stockSnap = await tx.get(stockRef);
    const prodSnap = await tx.get(prodRef);

    if (!prodSnap.exists()) {
      throw new Error("L'article spécifié n'existe pas.");
    }
    const prodData = prodSnap.data() as ProductModel;

    const prevQty = stockSnap.exists() ? (stockSnap.data() as StockModel).currentStock : 0;
    const reservedStock = stockSnap.exists() ? (stockSnap.data() as StockModel).reservedStock : 0;

    if (cleanNewStock < reservedStock) {
      throw new Error(
        `Impossible de fixer le stock à ${cleanNewStock} : ${reservedStock} unité(s) sont actuellement réservées sur un transfert en attente.`
      );
    }

    const updatedStockDoc: StockModel = {
      id: stockId,
      locationId,
      productId,
      productReference: prodData.reference,
      productName: prodData.name,
      currentStock: cleanNewStock,
      reservedStock,
      availableStock: cleanNewStock - reservedStock,
      updatedAt: now.toISOString(),
    };

    tx.set(stockRef, updatedStockDoc);

    // Historisation obligatoire et immuable du mouvement
    const movementRef = doc(collection(db, 'stock_movements'));
    const movement: StockMovementModel = {
      id: movementRef.id,
      movementType,
      locationId,
      productId,
      productReference: prodData.reference,
      productName: prodData.name,
      quantity: cleanNewStock - prevQty,
      previousStock: prevQty,
      newStock: cleanNewStock,
      referenceDocumentId: `${movementType}-${now.getTime()}`,
      operatorId: operator.id,
      operatorName: operator.displayName,
      operatorMatricule: operator.matricule,
      reason: cleanReason,
      createdAt: now.toISOString(),
      createdAtMillis: now.getTime(),
    };
    tx.set(movementRef, movement);

    return { previousQty: prevQty, adjustedProduct: prodData };
  });

  await createAuditLog(
    movementType === 'APPROVISIONNEMENT' ? 'STOCK_SUPPLIED' : 'STOCK_ADJUSTED',
    `stocks/${stockId}`,
    {
      locationId,
      productId,
      productReference: adjustedProduct.reference || '',
      productName: adjustedProduct.name || '',
      previousStock: previousQty,
      newStock: cleanNewStock,
      delta: cleanNewStock - previousQty,
      reason: cleanReason,
      operatorMatricule: operator.matricule,
    },
    operator,
    locationId,
    {
      previousValue: { currentStock: previousQty, productReference: adjustedProduct.reference || productId },
      newValue: { currentStock: cleanNewStock, productReference: adjustedProduct.reference || productId },
      reason: cleanReason,
    }
  );

  // Vérifier si l'ajustement entraîne un stock faible ou une rupture
  try {
    const cfgSnap = await getDoc(doc(db, 'settings', 'stock_alerts'));
    const alertCfg = cfgSnap.exists() ? (cfgSnap.data() as StockAlertConfigModel) : undefined;
    const spec = detectStockAlertNotification({
      product: adjustedProduct,
      locationId,
      previousStock: previousQty,
      newStock: cleanNewStock,
      alertConfig: alertCfg,
    });
    if (spec) {
      const notifRef = doc(collection(db, 'notifications'));
      const notifPayload: AppNotificationModel = {
        id: notifRef.id,
        type: spec.type,
        title: spec.title,
        message: spec.message,
        targetLocationId: spec.targetLocationId,
        targetRole: 'ALL',
        targetPage: spec.targetPage,
        productId: spec.productId,
        productReference: spec.productReference,
        actorName: operator.displayName,
        isRead: false,
        createdAt: now.toISOString(),
        createdAtMillis: now.getTime(),
      };
      await setDoc(notifRef, notifPayload);
    }
  } catch {
    // Non-blocking notification check
  }
}

// -------------------------------------------------------------
// TRANSFERS WORKFLOW (Atomic Server API: Manager -> Boutique Lead Seller)
// -------------------------------------------------------------
export async function getNextTransferNumber(): Promise<string> {
  try {
    const counterSnap = await getDoc(doc(db, 'counters', 'transfers'));
    if (counterSnap.exists()) {
      const seq = Number(counterSnap.data()?.lastSequence || 0) + 1;
      return formatTransferNumber(seq);
    }
    const snap = await getDocs(collection(db, 'transfers'));
    return formatTransferNumber(snap.size + 1);
  } catch {
    return formatTransferNumber(1);
  }
}

export async function createTransfer(
  data: {
    sourceLocationId?: string;
    destinationLocationId: string;
    items: { productId: string; quantity: number }[];
    notes?: string;
  },
  manager: UserModel
): Promise<TransferModel> {
  if (!canRoleCreateTransfer(manager.role)) {
    throw new Error('Règle de sécurité : seul le Manager du dépôt (ou le Super Administrateur) peut créer un transfert.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ transfer: TransferModel }>(
    '/api/transfers/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        destinationLocationId: data.destinationLocationId,
        items: data.items,
        notes: data.notes || '',
      }),
    },
    async () => ({ transfer: await createTransferFallback(data, manager) }),
    'Erreur serveur lors de la création du transfert.'
  );
  return payload.transfer;
}

export async function validateTransfer(
  transferId: string,
  leadSeller: UserModel,
  options?: {
    receivedItems?: ReceptionLineInput[];
    receptionComment?: string;
  }
): Promise<TransferModel> {
  if (leadSeller.role === 'depot_manager' || leadSeller.role === 'depot_seller') {
    throw new Error('Règle de sécurité : Le manager du dépôt ne peut JAMAIS approuver une réception.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ transfer: TransferModel }>(
    '/api/transfers/validate',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        transferId,
        receivedItems: options?.receivedItems,
        receptionComment: options?.receptionComment || '',
      }),
    },
    async () => ({ transfer: await validateTransferFallback(transferId, leadSeller, options) }),
    'Erreur serveur lors de la validation du transfert.'
  );
  return payload.transfer;
}

export async function rejectTransfer(
  transferId: string,
  rejectionReason: string,
  leadSeller: UserModel,
  observedItems?: ReceptionLineInput[]
): Promise<TransferModel> {
  if (!rejectionReason.trim() || rejectionReason.trim().length < 3) {
    throw new Error('Le motif du rejet (minimum 3 caractères) est obligatoire.');
  }
  if (leadSeller.role === 'depot_manager' || leadSeller.role === 'depot_seller') {
    throw new Error('Règle de sécurité : Le manager du dépôt ne peut pas rejeter une réception boutique.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ transfer: TransferModel }>(
    '/api/transfers/reject',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        transferId,
        rejectionReason: rejectionReason.trim(),
        observedItems,
      }),
    },
    async () => ({ transfer: await rejectTransferFallback(transferId, rejectionReason, leadSeller, observedItems) }),
    'Erreur serveur lors du rejet du transfert.'
  );
  return payload.transfer;
}

export async function reconcileTransfer(
  transferId: string,
  lines: Array<{ productId: string; returnedQuantity: number; lostQuantity: number }>,
  reconciliationNotes: string,
  manager: UserModel
): Promise<TransferModel> {
  if (!canRoleCreateTransfer(manager.role)) {
    throw new Error('Seul le Manager du dépôt ou le Super Administrateur peut clôturer un rapprochement physique.');
  }
  if (!reconciliationNotes.trim() || reconciliationNotes.trim().length < 3) {
    throw new Error('Une note de rapprochement physique (minimum 3 caractères) est obligatoire.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ transfer: TransferModel }>(
    '/api/transfers/reconcile',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        transferId,
        lines,
        reconciliationNotes: reconciliationNotes.trim(),
      }),
    },
    async () => ({ transfer: await reconcileTransferFallback(transferId, lines, reconciliationNotes, manager) }),
    'Erreur serveur lors du rapprochement physique.'
  );
  return payload.transfer;
}

export async function markNotificationAsRead(notificationId: string): Promise<void> {
  if (!notificationId) return;
  try {
    await updateDoc(doc(db, 'notifications', notificationId), { isRead: true });
  } catch (err) {
    console.warn('Impossible de marquer la notification comme lue :', err);
  }
}

export async function markAllNotificationsAsRead(notifications: AppNotificationModel[]): Promise<void> {
  const unread = notifications.filter((n) => !n.isRead);
  if (unread.length === 0) return;
  try {
    for (let i = 0; i < unread.length; i += 400) {
      const batch = writeBatch(db);
      unread.slice(i, i + 400).forEach((n) => {
        batch.update(doc(db, 'notifications', n.id), { isRead: true });
      });
      await batch.commit();
    }
  } catch (err) {
    console.warn('Impossible de marquer toutes les notifications comme lues :', err);
  }
}

export async function auditSelfPasswordChange(): Promise<void> {
  try {
    const idToken = await getCallerIdToken();
    await apiFetchJsonWithFallback(
      '/api/auth/audit-password-change',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
      },
      () => auditSelfPasswordChangeFallback(),
      'Erreur audit changement mot de passe.'
    );
  } catch (err) {
    console.warn('Audit changement mot de passe :', err);
  }
}

// -------------------------------------------------------------
// SALES & DAILY REPORTS WORKFLOW (Atomic Server + 30 Minutes Lock Window)
// -------------------------------------------------------------
export function isSaleEditable(sale: SaleModel): boolean {
  if (sale.status === 'CANCELLED' || sale.isLocked) return false;
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;
  return Date.now() - sale.createdAtMillis <= THIRTY_MINUTES_MS;
}

export function getRemainingEditSeconds(sale: SaleModel): number {
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;
  const elapsed = Date.now() - sale.createdAtMillis;
  const remaining = THIRTY_MINUTES_MS - elapsed;
  return Math.max(0, Math.floor(remaining / 1000));
}

export function isReportEditable(report: SalesReportModel): boolean {
  if (report.isDeleted || report.status === 'SUPPRIME' || report.isLocked) return false;
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;
  return Date.now() <= report.createdAtMillis + THIRTY_MINUTES_MS;
}

export function getReportRemainingEditSeconds(report: SalesReportModel): number {
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;
  const remaining = report.createdAtMillis + THIRTY_MINUTES_MS - Date.now();
  return Math.max(0, Math.floor(remaining / 1000));
}

export async function createSale(
  data: {
    locationId: string;
    clientName?: string;
    clientPhone?: string;
    items: { productId: string; quantity: number; unitPrice: number }[];
    discount?: number;
    paymentMethod: PaymentMethod;
    paymentBreakdown?: PaymentSplit[];
    amountReceived?: number;
    notes?: string;
    idempotencyKey?: string;
  },
  seller: UserModel
): Promise<SaleModel> {
  if (data.items.length === 0) {
    throw new Error('Le panier ne peut pas être vide.');
  }

  if (seller.role !== 'super_admin' && seller.role !== 'depot_manager' && seller.assignedLocationId !== data.locationId) {
    throw new Error('Interdiction : Vous ne pouvez enregistrer des ventes que dans votre emplacement assigné.');
  }

  const idToken = await getCallerIdToken();
  const idempotencyKey =
    data.idempotencyKey ||
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const payload = await apiFetchJsonWithFallback<{ sale: SaleModel }>(
    '/api/sales/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        ...data,
        idempotencyKey,
      }),
    },
    async () => ({ sale: await createSaleFallback({ ...data, idempotencyKey }, seller) }),
    'Erreur serveur lors de la validation de la vente.'
  );
  return payload.sale;
}

export async function updateSale(
  saleId: string,
  updatedData: Partial<SaleModel>,
  operator: UserModel
): Promise<void> {
  const idToken = await getCallerIdToken();
  await apiFetchJsonWithFallback(
    '/api/sales/update',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        saleId,
        clientName: updatedData.clientName,
        clientPhone: updatedData.clientPhone,
        paymentMethod: updatedData.paymentMethod,
        notes: updatedData.notes,
      }),
    },
    () => updateSaleFallback(saleId, updatedData, operator),
    'Erreur serveur lors de la modification de la vente.'
  );
}

export async function deleteSale(
  saleId: string,
  reason: string,
  operator: UserModel
): Promise<void> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Règle de sécurité stricte : La suppression des ventes et rapports est réservée au Super Administrateur et au Manager.');
  }

  if (!reason.trim() || reason.trim().length < 3) {
    throw new Error('Un motif d’annulation (min. 3 caractères) est obligatoire.');
  }

  const idToken = await getCallerIdToken();
  await apiFetchJsonWithFallback(
    '/api/sales/cancel',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ saleId, reason: reason.trim() }),
    },
    () => deleteSaleFallback(saleId, reason.trim(), operator),
    'Erreur serveur lors de l’annulation de la vente.'
  );
}

export async function createDailyReport(
  data: {
    locationId: string;
    openingCash: number;
    closingCashCounted?: number;
    notes?: string;
    reportDateIso?: string;
  },
  operator: UserModel
): Promise<SalesReportModel> {
  if (
    operator.role !== 'super_admin' &&
    operator.role !== 'depot_manager' &&
    operator.assignedLocationId !== data.locationId
  ) {
    throw new Error('Vous ne pouvez établir un rapport journalier que pour votre emplacement.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ report: SalesReportModel }>(
    '/api/reports/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(data),
    },
    async () => ({ report: await createDailyReportFallback(data, operator) }),
    'Erreur serveur lors de la création du rapport journalier.'
  );
  return payload.report;
}

export async function updateDailyReport(
  reportId: string,
  data: {
    openingCash?: number;
    closingCashCounted?: number;
    notes?: string;
  },
  operator?: UserModel
): Promise<SalesReportModel> {
  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ report: SalesReportModel }>(
    '/api/reports/update',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ reportId, ...data }),
    },
    async () => ({ report: await updateDailyReportFallback(reportId, data, operator) }),
    'Erreur serveur lors de la modification du rapport.'
  );
  return payload.report;
}

export async function softDeleteDailyReport(
  reportId: string,
  reason: string,
  operator: UserModel
): Promise<SalesReportModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Règle de sécurité : seuls le Manager du Dépôt et le Super Administrateur peuvent supprimer un rapport.');
  }
  if (!reason.trim() || reason.trim().length < 3) {
    throw new Error('Un motif de suppression (min. 3 caractères) est obligatoire.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ report: SalesReportModel }>(
    '/api/reports/delete',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ reportId, reason: reason.trim() }),
    },
    async () => ({ report: await softDeleteDailyReportFallback(reportId, reason, operator) }),
    'Erreur serveur lors de la suppression logique du rapport.'
  );
  return payload.report;
}

// -------------------------------------------------------------
// PERSONNEL & USERS MANAGEMENT (Super Admin Only via Server API)
// -------------------------------------------------------------
export async function getNextEmployeeMatricule(): Promise<string> {
  try {
    const counterSnap = await getDoc(doc(db, 'counters', 'users'));
    if (counterSnap.exists()) {
      const seq = Number(counterSnap.data()?.lastSequence || 0) + 1;
      return `VND-${String(seq).padStart(5, '0')}`;
    }
    const usersSnap = await getDocs(collection(db, 'users'));
    return `VND-${String(usersSnap.size + 1).padStart(5, '0')}`;
  } catch {
    return 'VND-00001';
  }
}

async function getCallerIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Session Firebase expirée. Veuillez vous reconnecter.');
  }
  return user.getIdToken(true);
}

export async function createUserAccount(
  data: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    role: UserRole;
    assignedLocationId: string;
    isActive: boolean;
  },
  admin: UserModel
): Promise<{ user: UserModel; generatedPassword: string; adminSdkSynced?: boolean }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur a l’autorisation de créer des comptes utilisateurs.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{
    user: UserModel;
    temporaryPassword: string;
    adminSdkSynced?: boolean;
  }>(
    '/api/staff/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify(data)
    },
    async () => {
      const fb = await createUserAccountFallback(data, admin);
      return {
        user: fb.user,
        temporaryPassword: fb.generatedPassword,
        adminSdkSynced: fb.adminSdkSynced,
      };
    },
    'Erreur serveur lors de la création du collaborateur.'
  );

  return {
    user: payload.user,
    generatedPassword: payload.temporaryPassword,
    adminSdkSynced: Boolean(payload.adminSdkSynced)
  };
}

export async function updateUserAccount(
  uid: string,
  data: {
    firstName?: string;
    lastName?: string;
    phone?: string;
    role?: UserRole;
    assignedLocationId?: string;
    isActive?: boolean;
    reason?: string;
  },
  admin: UserModel
): Promise<{ adminSdkSynced?: boolean }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur peut modifier un compte collaborateur.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ adminSdkSynced?: boolean }>(
    '/api/staff/update',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ uid, ...data })
    },
    () => updateUserAccountFallback(uid, data, admin),
    'Erreur serveur lors de la mise à jour du compte.'
  );

  return { adminSdkSynced: Boolean(payload.adminSdkSynced) };
}

export async function resetUserPasswordByAdmin(
  userId: string,
  admin: UserModel,
  customPassword?: string
): Promise<{ temporaryPassword: string; adminSdkSynced?: boolean; note?: string }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur peut réinitialiser le mot de passe d’un collaborateur.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{
    temporaryPassword: string;
    adminSdkSynced?: boolean;
    note?: string;
  }>(
    '/api/staff/reset-password',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ uid: userId, customPassword })
    },
    () => resetUserPasswordFallback(userId, admin, customPassword),
    'Erreur serveur lors de la réinitialisation du mot de passe.'
  );

  return {
    temporaryPassword: payload.temporaryPassword,
    adminSdkSynced: Boolean(payload.adminSdkSynced),
    note: payload.note
  };
}

export async function toggleUserStatus(
  userId: string,
  isActive: boolean,
  admin: UserModel,
  reason?: string
): Promise<void> {
  await updateUserAccount(userId, { isActive, reason }, admin);
}

// -------------------------------------------------------------
// EXPENSES (Server API + Firestore Collection: expenses)
// -------------------------------------------------------------
export async function createExpense(
  data: {
    locationId: string;
    category: ExpenseCategory;
    amount: number;
    description: string;
    receiptRef?: string;
    paymentMethod?: PaymentMethod;
    idempotencyKey?: string;
  },
  operator: UserModel
): Promise<ExpenseModel> {
  if (!canActorRecordExpense(operator, data.locationId)) {
    throw new Error('Interdiction : Vous ne pouvez enregistrer une dépense que pour votre emplacement autorisé.');
  }

  const idToken = await getCallerIdToken();
  const idempotencyKey =
    data.idempotencyKey ||
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `exp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const payload = await apiFetchJsonWithFallback<{ expense: ExpenseModel }>(
    '/api/expenses/create',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        locationId: data.locationId,
        category: data.category,
        amount: Number(data.amount),
        description: data.description.trim(),
        receiptRef: data.receiptRef?.trim() || '',
        paymentMethod: data.paymentMethod || 'ESPECES',
        idempotencyKey,
      }),
    },
    async () => ({ expense: await createExpenseFallback({ ...data, idempotencyKey }, operator) }),
    "Erreur serveur lors de l'enregistrement de la dépense."
  );
  return payload.expense;
}

// -------------------------------------------------------------
// INVENTAIRES & RÉAPPROVISIONNEMENT BOUTIQUES
// -------------------------------------------------------------
export async function saveBoutiqueTargets(
  locationId: 'boutique_1' | 'boutique_2',
  targets: Array<{ productId: string; targetQuantity: number }>,
  manager: UserModel
): Promise<BoutiqueTargetModel[]> {
  if (manager.role !== 'super_admin' && manager.role !== 'depot_manager') {
    throw new Error('Seul le Manager du Dépôt ou le Super Administrateur peut définir les quantités cibles des boutiques.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ updatedTargets: BoutiqueTargetModel[] }>(
    '/api/inventories/targets',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ locationId, targets }),
    },
    async () => ({ updatedTargets: await saveBoutiqueTargetsFallback(locationId, targets, manager) }),
    'Erreur serveur lors de l’enregistrement des quantités cibles.'
  );
  return payload.updatedTargets;
}

export async function validateInventorySession(
  locationId: string,
  lines: Array<{
    productId: string;
    physicalStock: number;
    reason?: string;
    salesSinceLastInventory?: number;
  }>,
  notes: string,
  operator: UserModel
): Promise<InventorySessionModel> {
  if (
    operator.role !== 'super_admin' &&
    operator.role !== 'depot_manager' &&
    (operator.role !== 'boutique_lead_seller' || operator.assignedLocationId !== locationId)
  ) {
    throw new Error('Accès refusé : vous ne pouvez valider un inventaire que pour votre emplacement autorisé.');
  }

  const idToken = await getCallerIdToken();
  const payload = await apiFetchJsonWithFallback<{ session: InventorySessionModel }>(
    '/api/inventories/validate',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        locationId,
        lines,
        notes,
      }),
    },
    async () => ({ session: await validateInventorySessionFallback(locationId, lines, notes, operator) }),
    'Erreur serveur lors de la validation de l’inventaire.'
  );
  return payload.session;
}

// -------------------------------------------------------------
// SAUVEGARDE & RESTAURATION SYSTÈME (Super Admin Exclusif)
// -------------------------------------------------------------
export interface SystemBackupPayload {
  format: 'GESTOCK_PRO_BACKUP_V1';
  projectId: string;
  exportedAt: string;
  exportedBy: string;
  counts: Record<string, number>;
  checksumSha256: string;
  collections: Record<string, Array<Record<string, unknown>>>;
}

export async function exportSystemBackup(admin: UserModel): Promise<SystemBackupPayload> {
  if (admin.role !== 'super_admin') {
    throw new Error('Accès refusé : seul le Super Administrateur peut exporter une sauvegarde complète.');
  }
  const idToken = await getCallerIdToken();
  return apiFetchJsonWithFallback<SystemBackupPayload>(
    '/api/admin/backup',
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    },
    () => exportSystemBackupFallback(admin),
    'Erreur serveur lors de la génération de la sauvegarde.',
    60000
  );
}

export async function restoreSystemBackup(
  backup: SystemBackupPayload,
  admin: UserModel
): Promise<{ restoredCount: number; counts: Record<string, number> }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Accès refusé : seul le Super Administrateur peut restaurer une sauvegarde.');
  }
  const idToken = await getCallerIdToken();
  return apiFetchJsonWithFallback<{ restoredCount: number; counts: Record<string, number> }>(
    '/api/admin/restore',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(backup),
    },
    () => restoreSystemBackupFallback(backup, admin),
    'Erreur serveur lors de la restauration de la sauvegarde.',
    60000
  );
}


