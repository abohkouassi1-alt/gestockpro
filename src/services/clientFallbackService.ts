import { initializeApp, getApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  runTransaction,
  setDoc,
  updateDoc,
  writeBatch,
  orderBy,
  limit,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, db } from '../firebase/config';
import {
  UserModel,
  UserRole,
  ProductModel,
  StockModel,
  TransferModel,
  TransferItem,
  SaleModel,
  SalesReportModel,
  ExpenseModel,
  ExpenseCategory,
  PaymentMethod,
  PaymentSplit,
  StockAlertConfigModel,
  BoutiqueTargetModel,
  InventorySessionModel,
  AppNotificationModel,
} from '../types';
import { validateStaffPayload, canActorModifyUserRoleOrLocation, formatMatricule } from '../utils/rbac';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  formatArticleReference,
  validateArticlePayload,
} from '../utils/stockAlerts';
import {
  formatTransferNumber,
  getTransferLocationName,
  canRoleApproveOrRejectTransfer,
  canRoleCreateTransfer,
  computeTransferValidationPlan,
  ReceptionLineInput,
} from '../utils/transferEngine';
import {
  EDIT_WINDOW_MS,
  formatSaleReference,
  formatDailyReportReference,
  formatAbidjanDateIso,
  formatAbidjanDateFr,
  getLocationLabel,
  validateAndComputeSaleLines,
  buildDailyReportSnapshot,
  assertDailyReportEditable,
  canRoleSoftDeleteReport,
} from '../utils/salesEngine';
import {
  canActorRecordExpense,
  validateExpenseInput,
  formatExpenseReference,
  formatAbidjanTimeHHmm,
  findRecentDuplicateExpense,
} from '../utils/financeEngine';
import {
  formatInventoryNumber,
  validateInventoryLines,
} from '../utils/inventoryReplenishmentEngine';
import {
  buildAuditLogPayload,
  computeObjectDiff,
  detectStockAlertNotification,
} from '../utils/auditEngine';

// Remember once per session if Cloud Functions aren't deployed so subsequent actions run instantly in Firestore
let cloudFunctionsDisabled = false;

async function tryCallable<TInput, TResult>(
  fnName: string,
  data: TInput
): Promise<TResult | null> {
  if (cloudFunctionsDisabled) return null;
  try {
    const functions = getFunctions(getApp(), 'europe-west1');
    const fn = httpsCallable<TInput, TResult>(functions, fnName);
    const res = await Promise.race([
      fn(data),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('cf-timeout')), 5000)
      ),
    ]);
    return res.data;
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    // Business errors thrown intentionally by the Cloud Function should bubble up
    if (
      code.includes('invalid-argument') ||
      code.includes('permission-denied') ||
      code.includes('already-exists') ||
      code.includes('failed-precondition')
    ) {
      throw new Error(err?.message || 'Opération refusée par le serveur.');
    }
    if (
      code.includes('not-found') ||
      code.includes('unavailable') ||
      code.includes('internal') ||
      msg.includes('cors') ||
      msg.includes('network') ||
      msg.includes('failed to fetch') ||
      msg.includes('cf-timeout')
    ) {
      cloudFunctionsDisabled = true;
    }
    return null;
  }
}

function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*?';
  const all = upper + lower + digits + special;
  const chars = [
    upper[Math.floor(Math.random() * upper.length)],
    lower[Math.floor(Math.random() * lower.length)],
    digits[Math.floor(Math.random() * digits.length)],
    special[Math.floor(Math.random() * special.length)],
  ];
  for (let i = chars.length; i < length; i++) {
    chars.push(all[Math.floor(Math.random() * all.length)]);
  }
  return chars.sort(() => 0.5 - Math.random()).join('');
}

async function writeAuditDoc(
  action: string,
  targetResource: string,
  details: Record<string, unknown>,
  operator: { id: string; email: string; role: string; displayName?: string; matricule?: string },
  locationId?: string,
  options?: {
    previousValue?: Record<string, unknown> | string | number | null;
    newValue?: Record<string, unknown> | string | number | null;
    reason?: string | null;
  }
) {
  try {
    const logRef = doc(collection(db, 'audit_logs'));
    const entry = buildAuditLogPayload({
      id: logRef.id,
      action,
      targetResource,
      operator: {
        uid: operator.id,
        name: operator.displayName || operator.email,
        email: operator.email,
        role: operator.role,
        matricule: operator.matricule || '',
      },
      locationId,
      previousValue: options?.previousValue ?? null,
      newValue: options?.newValue ?? null,
      reason: options?.reason ?? (typeof details.reason === 'string' ? details.reason : null),
      details,
      nowMs: Date.now(),
    });
    await setDoc(logRef, entry);
  } catch {
    // Non-blocking audit log fallback
  }
}

async function emitNotificationDoc(payload: Omit<AppNotificationModel, 'id' | 'isRead' | 'createdAt' | 'createdAtMillis'>) {
  try {
    const nowMs = Date.now();
    const notifRef = doc(collection(db, 'notifications'));
    const docData: AppNotificationModel = {
      id: notifRef.id,
      ...payload,
      isRead: false,
      createdAt: new Date(nowMs).toISOString(),
      createdAtMillis: nowMs,
    };
    await setDoc(notifRef, docData);
  } catch {
    // Non-blocking
  }
}

async function emitStockAlertNotifs(
  changes: Array<{
    product: ProductModel;
    locationId: string;
    previousStock: number | null;
    newStock: number;
  }>,
  actorName: string
) {
  if (!changes.length) return;
  try {
    const cfgSnap = await getDoc(doc(db, 'settings', 'stock_alerts'));
    const cfg = cfgSnap.exists() ? (cfgSnap.data() as StockAlertConfigModel) : undefined;
    for (const ch of changes) {
      const spec = detectStockAlertNotification({
        product: ch.product,
        locationId: ch.locationId,
        previousStock: ch.previousStock,
        newStock: ch.newStock,
        alertConfig: cfg,
      });
      if (spec) {
        await emitNotificationDoc({
          type: spec.type,
          title: spec.title,
          message: spec.message,
          targetLocationId: spec.targetLocationId,
          targetRole: 'ALL',
          targetPage: spec.targetPage,
          productId: spec.productId,
          productReference: spec.productReference,
          actorName,
        });
      }
    }
  } catch {
    // Non-blocking
  }
}

// -------------------------------------------------------------
// 1. STAFF / PERSONNEL FALLBACKS
// -------------------------------------------------------------
export async function createUserAccountFallback(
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
): Promise<{ user: UserModel; generatedPassword: string; adminSdkSynced: boolean }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur peut créer des comptes collaborateurs.');
  }
  const validation = validateStaffPayload(data);
  if (!validation.valid) {
    throw new Error(validation.error || 'Données collaborateur invalides.');
  }

  const cfRes = await tryCallable<typeof data, { user: UserModel; temporaryPassword: string }>(
    'createStaffAccount',
    data
  );
  if (cfRes?.user && cfRes?.temporaryPassword) {
    return {
      user: cfRes.user,
      generatedPassword: cfRes.temporaryPassword,
      adminSdkSynced: true,
    };
  }

  const normalizedEmail = data.email.trim().toLowerCase();
  const existingEmailSnap = await getDocs(
    query(collection(db, 'users'), where('email', '==', normalizedEmail))
  );
  if (!existingEmailSnap.empty) {
    throw new Error(`Un collaborateur existe déjà avec l'adresse email ${normalizedEmail}.`);
  }

  const temporaryPassword = generateStrongPassword(12);
  const secondaryAppName = `staff-prov-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryAppName);
  const secondaryAuth = getAuth(secondaryApp);

  let createdUid = '';
  try {
    try {
      const cred = await createUserWithEmailAndPassword(
        secondaryAuth,
        normalizedEmail,
        temporaryPassword
      );
      createdUid = cred.user.uid;
    } catch (authErr: any) {
      if (authErr?.code === 'auth/email-already-in-use') {
        throw new Error(
          `Un compte Firebase Authentication existe déjà avec l'adresse ${normalizedEmail}.`
        );
      }
      if (authErr?.code === 'auth/operation-not-allowed') {
        throw new Error(
          "Le fournisseur Email/Mot de passe n'est pas activé dans Firebase Authentication."
        );
      }
      throw new Error(authErr?.message || 'Erreur lors de la création du compte Firebase Auth.');
    }
  } finally {
    await signOut(secondaryAuth).catch(() => {});
    await deleteApp(secondaryApp).catch(() => {});
  }

  const now = new Date().toISOString();
  const cleanFirst = data.firstName.trim();
  const cleanLast = data.lastName.trim().toUpperCase();

  const createdUser = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'users');
    const counterSnap = await tx.get(counterRef);
    const currentSeq = counterSnap.exists() ? Number(counterSnap.data()?.lastSequence || 0) : 0;
    const nextSeq = currentSeq + 1;
    const matricule = formatMatricule(nextSeq);

    const profile: UserModel = {
      id: createdUid,
      matricule,
      firstName: cleanFirst,
      lastName: cleanLast,
      displayName: `${cleanFirst} ${cleanLast}`,
      email: normalizedEmail,
      phone: data.phone.trim(),
      role: data.role,
      assignedLocationId: data.assignedLocationId,
      isActive: data.isActive !== false,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
      createdBy: admin.id,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: now }, { merge: true });
    tx.set(doc(db, 'users', createdUid), profile);
    if (data.role === 'super_admin') {
      tx.set(doc(db, 'admins', createdUid), {
        role: 'super_admin',
        email: normalizedEmail,
        createdAt: now,
      });
    }
    return profile;
  });

  await writeAuditDoc(
    'USER_CREATED',
    `users/${createdUid}`,
    {
      matricule: createdUser.matricule,
      email: createdUser.email,
      role: createdUser.role,
      assignedLocationId: createdUser.assignedLocationId,
    },
    admin,
    createdUser.assignedLocationId,
    {
      newValue: {
        matricule: createdUser.matricule,
        displayName: createdUser.displayName,
        role: createdUser.role,
        assignedLocationId: createdUser.assignedLocationId,
        isActive: createdUser.isActive,
      },
    }
  );

  return {
    user: createdUser,
    generatedPassword: temporaryPassword,
    adminSdkSynced: true,
  };
}

export async function updateUserAccountFallback(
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
): Promise<{ adminSdkSynced: boolean }> {
  const guard = canActorModifyUserRoleOrLocation(admin, uid, data);
  if (!guard.allowed) {
    throw new Error(guard.error || 'Opération interdite.');
  }

  const cfRes = await tryCallable<{ uid: string } & typeof data, { success?: boolean }>(
    'updateStaffAccount',
    { uid, ...data }
  );
  if (cfRes) {
    return { adminSdkSynced: true };
  }

  const now = new Date().toISOString();
  const { prevUser, nextUser } = await runTransaction(db, async (tx) => {
    const userRef = doc(db, 'users', uid);
    const snap = await tx.get(userRef);
    if (!snap.exists()) {
      throw new Error('Collaborateur introuvable.');
    }
    const prev = snap.data() as UserModel;
    const fName = (data.firstName ?? prev.firstName ?? '').trim();
    const lName = (data.lastName ?? prev.lastName ?? '').trim().toUpperCase();
    const nextRole = data.role ?? prev.role;
    const nextLoc = data.assignedLocationId ?? prev.assignedLocationId;
    const nextActive = data.isActive ?? prev.isActive;

    const check = validateStaffPayload({
      firstName: fName,
      lastName: lName,
      email: prev.email,
      phone: (data.phone ?? prev.phone ?? '').trim(),
      role: nextRole,
      assignedLocationId: nextLoc,
      isActive: nextActive,
    });
    if (!check.valid) {
      throw new Error(check.error || 'Mise à jour invalide.');
    }

    const updated: UserModel = {
      ...prev,
      firstName: fName,
      lastName: lName,
      displayName: `${fName} ${lName}`,
      phone: (data.phone ?? prev.phone ?? '').trim(),
      role: nextRole,
      assignedLocationId: nextLoc,
      isActive: nextActive,
      updatedAt: now,
    };

    tx.set(userRef, updated);
    if (nextRole === 'super_admin' && nextActive) {
      tx.set(doc(db, 'admins', uid), {
        role: 'super_admin',
        email: prev.email,
        createdAt: prev.createdAt || now,
      });
    } else if (prev.role === 'super_admin' && (nextRole !== 'super_admin' || !nextActive)) {
      tx.delete(doc(db, 'admins', uid));
    }

    return { prevUser: prev, nextUser: updated };
  });

  const action =
    prevUser.isActive !== nextUser.isActive
      ? nextUser.isActive
        ? 'USER_ENABLED'
        : 'USER_DISABLED'
      : 'USER_UPDATED';
  const diff = computeObjectDiff(
    {
      role: prevUser.role,
      assignedLocationId: prevUser.assignedLocationId,
      isActive: prevUser.isActive,
      phone: prevUser.phone,
    },
    {
      role: nextUser.role,
      assignedLocationId: nextUser.assignedLocationId,
      isActive: nextUser.isActive,
      phone: nextUser.phone,
    },
    ['role', 'assignedLocationId', 'isActive', 'phone']
  );

  await writeAuditDoc(
    action,
    `users/${uid}`,
    { matricule: nextUser.matricule, email: nextUser.email },
    admin,
    nextUser.assignedLocationId,
    {
      previousValue: diff.previousValue,
      newValue: diff.newValue,
      reason: data.reason || null,
    }
  );

  return { adminSdkSynced: false };
}

export async function resetUserPasswordFallback(
  userId: string,
  admin: UserModel,
  customPassword?: string
): Promise<{ temporaryPassword: string; adminSdkSynced: boolean; note?: string }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Seul le Super Administrateur peut réinitialiser un mot de passe.');
  }

  const cfRes = await tryCallable<
    { uid: string; customPassword?: string },
    { temporaryPassword?: string; note?: string }
  >('resetStaffPassword', { uid: userId, customPassword });
  if (cfRes?.temporaryPassword) {
    return {
      temporaryPassword: cfRes.temporaryPassword,
      adminSdkSynced: true,
      note: cfRes.note,
    };
  }

  const userSnap = await getDoc(doc(db, 'users', userId));
  if (!userSnap.exists()) {
    throw new Error('Collaborateur introuvable.');
  }
  const targetUser = userSnap.data() as UserModel;

  await sendPasswordResetEmail(auth, targetUser.email);
  const now = new Date().toISOString();
  await updateDoc(doc(db, 'users', userId), {
    mustChangePassword: true,
    passwordResetAt: now,
    updatedAt: now,
  });

  await writeAuditDoc(
    'PASSWORD_RESET',
    `users/${userId}`,
    { matricule: targetUser.matricule, email: targetUser.email, method: 'FIREBASE_RESET_EMAIL' },
    admin,
    targetUser.assignedLocationId
  );

  return {
    temporaryPassword: '(Lien de réinitialisation envoyé par email)',
    adminSdkSynced: false,
    note: `Un email officiel de réinitialisation de mot de passe Firebase Auth a été envoyé à ${targetUser.email}.`,
  };
}

export async function auditSelfPasswordChangeFallback(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const now = new Date().toISOString();
  const userSnap = await getDoc(doc(db, 'users', user.uid)).catch(() => null);
  const uData = userSnap?.exists() ? (userSnap.data() as UserModel) : null;
  await updateDoc(doc(db, 'users', user.uid), {
    mustChangePassword: false,
    updatedAt: now,
  }).catch(() => {});
  await writeAuditDoc(
    'PASSWORD_CHANGED_SELF',
    `users/${user.uid}`,
    { email: user.email || '', matricule: uData?.matricule || '' },
    {
      id: user.uid,
      email: user.email || '',
      role: uData?.role || 'user',
      displayName: uData?.displayName || user.email || '',
      matricule: uData?.matricule || '',
    },
    uData?.assignedLocationId
  );
}

// -------------------------------------------------------------
// 2. PRODUCTS & STOCK ALERT SETTINGS FALLBACKS
// -------------------------------------------------------------
export async function createProductFallback(
  data: Omit<ProductModel, 'id' | 'reference' | 'createdAt'>,
  initialDepotStock: number,
  operator: UserModel
): Promise<ProductModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut créer des articles.');
  }

  const cfRes = await tryCallable<any, { product: ProductModel }>('createProductRecord', {
    ...data,
    initialDepotStock,
  });
  if (cfRes?.product) return cfRes.product;

  const cfgSnap = await getDoc(doc(db, 'settings', 'stock_alerts')).catch(() => null);
  const alertConfig = cfgSnap?.exists() ? (cfgSnap.data() as StockAlertConfigModel) : DEFAULT_STOCK_ALERT_CONFIG;
  const validated = validateArticlePayload({ ...data, initialDepotStock }, alertConfig);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const newProductRef = doc(collection(db, 'products'));

  const createdProduct = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'products');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const reference = formatArticleReference(nextSeq);

    const productDoc: ProductModel = {
      id: newProductRef.id,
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
      barcode: data.barcode || '',
      isActive: validated.isActive,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: operator.id,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(newProductRef, productDoc);

    const depotStockId = `depot_principal_${newProductRef.id}`;
    const stockDoc: StockModel = {
      id: depotStockId,
      locationId: 'depot_principal',
      productId: newProductRef.id,
      productReference: reference,
      productName: validated.name,
      currentStock: validated.initialDepotStock,
      reservedStock: 0,
      availableStock: validated.initialDepotStock,
      updatedAt: nowIso,
    };
    tx.set(doc(db, 'stocks', depotStockId), stockDoc);

    if (validated.initialDepotStock > 0) {
      const movRef = doc(collection(db, 'stock_movements'));
      tx.set(movRef, {
        id: movRef.id,
        movementType: 'APPROVISIONNEMENT',
        locationId: 'depot_principal',
        productId: newProductRef.id,
        productReference: reference,
        productName: validated.name,
        quantity: validated.initialDepotStock,
        previousStock: 0,
        newStock: validated.initialDepotStock,
        referenceDocumentId: reference,
        operatorId: operator.id,
        operatorName: operator.displayName,
        operatorMatricule: operator.matricule,
        reason: 'Stock initial à la création de l’article',
        createdAt: nowIso,
        createdAtMillis: nowMs,
      });
    }

    return productDoc;
  });

  await writeAuditDoc(
    'PRODUCT_CREATED',
    `products/${createdProduct.id}`,
    {
      reference: createdProduct.reference,
      name: createdProduct.name,
      initialDepotStock: validated.initialDepotStock,
    },
    operator,
    'depot_principal',
    {
      newValue: {
        reference: createdProduct.reference,
        name: createdProduct.name,
        purchasePrice: createdProduct.purchasePrice,
        sellingPrice: createdProduct.sellingPrice,
        initialDepotStock: validated.initialDepotStock,
      },
    }
  );

  await emitStockAlertNotifs(
    [
      {
        product: createdProduct,
        locationId: 'depot_principal',
        previousStock: null,
        newStock: validated.initialDepotStock,
      },
    ],
    operator.displayName
  );

  return createdProduct;
}

export async function updateProductFallback(
  productId: string,
  data: Partial<ProductModel>,
  operator: UserModel
): Promise<ProductModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Seul le Super Administrateur ou le Manager du dépôt peut modifier des articles.');
  }

  const cfgSnap = await getDoc(doc(db, 'settings', 'stock_alerts')).catch(() => null);
  const alertConfig = cfgSnap?.exists() ? (cfgSnap.data() as StockAlertConfigModel) : DEFAULT_STOCK_ALERT_CONFIG;
  const nowIso = new Date().toISOString();

  const { prevProd, updatedProd } = await runTransaction(db, async (tx) => {
    const pRef = doc(db, 'products', productId);
    const snap = await tx.get(pRef);
    if (!snap.exists()) throw new Error('Article introuvable.');
    const prev = snap.data() as ProductModel;
    const validated = validateArticlePayload(
      {
        name: data.name ?? prev.name,
        characteristics: data.characteristics ?? prev.characteristics,
        category: data.category ?? prev.category,
        unit: data.unit ?? prev.unit,
        purchasePrice: data.purchasePrice ?? prev.purchasePrice,
        sellingPrice: data.sellingPrice ?? prev.sellingPrice,
        maxStock: data.maxStock ?? prev.maxStock,
        minStockAlert: data.minStockAlert ?? prev.minStockAlert,
        customMinFormula: data.customMinFormula ?? prev.customMinFormula ?? 'GLOBAL',
        isActive: data.isActive ?? prev.isActive,
      },
      alertConfig
    );

    const updated: ProductModel = {
      ...prev,
      name: validated.name,
      characteristics: validated.characteristics,
      category: validated.category,
      unit: validated.unit,
      purchasePrice: validated.purchasePrice,
      sellingPrice: validated.sellingPrice,
      maxStock: validated.maxStock,
      minStockAlert: validated.minStockAlert,
      customMinFormula: validated.customMinFormula,
      barcode: data.barcode ?? prev.barcode ?? '',
      isActive: validated.isActive,
      updatedAt: nowIso,
      updatedBy: operator.id,
    };

    tx.set(pRef, updated);
    return { prevProd: prev, updatedProd: updated };
  });

  const diff = computeObjectDiff(
    {
      name: prevProd.name,
      purchasePrice: prevProd.purchasePrice,
      sellingPrice: prevProd.sellingPrice,
      minStockAlert: prevProd.minStockAlert,
      maxStock: prevProd.maxStock,
      isActive: prevProd.isActive,
    },
    {
      name: updatedProd.name,
      purchasePrice: updatedProd.purchasePrice,
      sellingPrice: updatedProd.sellingPrice,
      minStockAlert: updatedProd.minStockAlert,
      maxStock: updatedProd.maxStock,
      isActive: updatedProd.isActive,
    },
    ['name', 'purchasePrice', 'sellingPrice', 'minStockAlert', 'maxStock', 'isActive']
  );

  await writeAuditDoc(
    'PRODUCT_UPDATED',
    `products/${productId}`,
    { reference: updatedProd.reference, name: updatedProd.name },
    operator,
    'depot_principal',
    { previousValue: diff.previousValue, newValue: diff.newValue }
  );

  return updatedProd;
}

export async function importProductsBatchFallback(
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
  const created: ProductModel[] = [];
  for (const row of rows) {
    const p = await createProductFallback(
      {
        name: row.name,
        category: row.category,
        characteristics: row.characteristics,
        unit: row.unit,
        purchasePrice: row.purchasePrice,
        sellingPrice: row.sellingPrice,
        maxStock: row.maxStock,
        minStockAlert: row.minStockAlert,
        customMinFormula: 'MANUAL',
        isActive: row.isActive,
      },
      row.initialDepotStock,
      operator
    );
    created.push(p);
  }
  return { importedCount: created.length, products: created };
}

export async function saveStockAlertConfigFallback(
  config: Omit<StockAlertConfigModel, 'id' | 'updatedAt' | 'updatedBy'>,
  operator: UserModel
): Promise<StockAlertConfigModel> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Accès refusé.');
  }
  const nowIso = new Date().toISOString();
  const payload: StockAlertConfigModel = {
    id: 'stock_alerts',
    formulaMode: config.formulaMode,
    subtractOffset: Math.max(0, Math.floor(Number(config.subtractOffset || 0))),
    percentageOfMax: Math.max(0, Math.min(100, Number(config.percentageOfMax || 0))),
    lowStockBuffer: Math.max(0, Math.floor(Number(config.lowStockBuffer || 0))),
    updatedAt: nowIso,
    updatedBy: operator.id,
  };
  await setDoc(doc(db, 'settings', 'stock_alerts'), payload);
  await writeAuditDoc(
    'STOCK_ALERT_CONFIG_UPDATED',
    'settings/stock_alerts',
    payload as unknown as Record<string, unknown>,
    operator,
    'depot_principal',
    { newValue: payload as unknown as Record<string, unknown> }
  );
  return payload;
}

// -------------------------------------------------------------
// 3. TRANSFERS FALLBACKS
// -------------------------------------------------------------
export async function createTransferFallback(
  data: { destinationLocationId: string; items: { productId: string; quantity: number }[]; notes?: string },
  manager: UserModel
): Promise<TransferModel> {
  if (!canRoleCreateTransfer(manager.role)) {
    throw new Error('Seul le Manager du dépôt (ou Super Administrateur) peut créer un transfert.');
  }

  const cfRes = await tryCallable<typeof data, { transfer: TransferModel }>('createTransferOrder', data);
  if (cfRes?.transfer) return cfRes.transfer;

  if (data.destinationLocationId !== 'boutique_1' && data.destinationLocationId !== 'boutique_2') {
    throw new Error('Destination de transfert invalide (Boutique 1 ou Boutique 2 uniquement).');
  }
  if (!Array.isArray(data.items) || data.items.length === 0) {
    throw new Error('Ajoutez au moins un article au bon de transfert.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const transferRef = doc(collection(db, 'transfers'));

  const createdTransfer = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'transfers');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const transferNumber = formatTransferNumber(nextSeq, nowMs);

    const transferItems: TransferItem[] = [];
    let totalItemsCount = 0;
    let totalValue = 0;

    for (const rawItem of data.items) {
      const qty = Math.floor(Number(rawItem.quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Quantité invalide dans le bon de transfert.');
      }
      const pSnap = await tx.get(doc(db, 'products', rawItem.productId));
      if (!pSnap.exists()) throw new Error(`Article introuvable (${rawItem.productId}).`);
      const product = pSnap.data() as ProductModel;
      if (!product.isActive) throw new Error(`Article inactif : ${product.name}.`);

      const stockRef = doc(db, 'stocks', `depot_principal_${rawItem.productId}`);
      const sSnap = await tx.get(stockRef);
      if (!sSnap.exists()) throw new Error(`Stock dépôt inexistant pour ${product.name}.`);
      const stock = sSnap.data() as StockModel;
      const available = stock.currentStock - stock.reservedStock;
      if (qty > available) {
        throw new Error(`Stock disponible insuffisant au dépôt pour ${product.name} (${available} dispo).`);
      }

      const nextReserved = stock.reservedStock + qty;
      tx.update(stockRef, {
        reservedStock: nextReserved,
        availableStock: stock.currentStock - nextReserved,
        updatedAt: nowIso,
      });

      transferItems.push({
        productId: product.id,
        productReference: product.reference,
        productName: product.name,
        characteristics: product.characteristics || '',
        unit: product.unit || 'Pièce',
        quantity: qty,
        unitPrice: product.sellingPrice,
      });
      totalItemsCount += qty;
      totalValue += qty * product.sellingPrice;
    }

    const trDoc: TransferModel = {
      id: transferRef.id,
      transferNumber,
      sourceLocationId: 'depot_principal',
      sourceLocationName: getTransferLocationName('depot_principal'),
      destinationLocationId: data.destinationLocationId,
      destinationLocationName: getTransferLocationName(data.destinationLocationId),
      status: 'EN_ATTENTE',
      items: transferItems,
      totalItemsCount,
      totalValue,
      createdBy: manager.id,
      createdByName: manager.displayName,
      createdByMatricule: manager.matricule,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      notes: String(data.notes || '').trim(),
      reconciliationStatus: 'NON_REQUIS',
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(transferRef, trDoc);
    return trDoc;
  });

  await writeAuditDoc(
    'TRANSFER_CREATED',
    `transfers/${createdTransfer.id}`,
    {
      transferNumber: createdTransfer.transferNumber,
      destinationLocationId: createdTransfer.destinationLocationId,
      totalItemsCount: createdTransfer.totalItemsCount,
    },
    manager,
    createdTransfer.destinationLocationId,
    { newValue: { status: 'EN_ATTENTE', totalItemsCount: createdTransfer.totalItemsCount } }
  );

  await emitNotificationDoc({
    type: 'TRANSFER_PENDING',
    title: `Nouveau transfert ${createdTransfer.transferNumber}`,
    message: `${createdTransfer.totalItemsCount} unité(s) expédiées vers ${createdTransfer.destinationLocationName} par ${manager.displayName}.`,
    targetLocationId: createdTransfer.destinationLocationId,
    targetRole: 'boutique_lead_seller',
    targetPage: 'transferts',
    transferId: createdTransfer.id,
    transferNumber: createdTransfer.transferNumber,
    actorName: manager.displayName,
  });

  return createdTransfer;
}

export async function validateTransferFallback(
  transferId: string,
  leadSeller: UserModel,
  options?: { receivedItems?: ReceptionLineInput[]; receptionComment?: string }
): Promise<TransferModel> {
  const cfRes = await tryCallable<any, { transfer: TransferModel }>('validateTransferReception', {
    transferId,
    receivedItems: options?.receivedItems,
    receptionComment: options?.receptionComment || '',
  });
  if (cfRes?.transfer) return cfRes.transfer;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const alertNotifs: Array<{ product: ProductModel; locationId: string; previousStock: number | null; newStock: number }> = [];

  const updatedTransfer = await runTransaction(db, async (tx) => {
    const trRef = doc(db, 'transfers', transferId);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists()) throw new Error('Transfert introuvable.');
    const tr = trSnap.data() as TransferModel;

    const perm = canRoleApproveOrRejectTransfer(leadSeller, tr);
    if (!perm.allowed) throw new Error(perm.reason || 'Validation non autorisée.');

    const plan = computeTransferValidationPlan(tr, options?.receivedItems, options?.receptionComment || '');

    for (const item of plan.updatedItems) {
      const received = Number(item.receivedQuantity ?? item.quantity);
      const depotRef = doc(db, 'stocks', `depot_principal_${item.productId}`);
      const depotSnap = await tx.get(depotRef);
      if (!depotSnap.exists()) throw new Error(`Stock dépôt introuvable pour ${item.productName}.`);
      const depotStock = depotSnap.data() as StockModel;

      const nextDepotCurrent = depotStock.currentStock - received;
      const nextDepotReserved = Math.max(0, depotStock.reservedStock - received);
      if (nextDepotCurrent < 0) {
        throw new Error(`Stock physique dépôt insuffisant pour ${item.productName}.`);
      }

      tx.update(depotRef, {
        currentStock: nextDepotCurrent,
        reservedStock: nextDepotReserved,
        availableStock: nextDepotCurrent - nextDepotReserved,
        updatedAt: nowIso,
      });

      const destId = `${tr.destinationLocationId}_${item.productId}`;
      const destRef = doc(db, 'stocks', destId);
      const destSnap = await tx.get(destRef);
      const prevDest = destSnap.exists() ? (destSnap.data() as StockModel).currentStock : 0;
      const prevDestRes = destSnap.exists() ? (destSnap.data() as StockModel).reservedStock : 0;
      const nextDest = prevDest + received;

      if (received > 0) {
        if (destSnap.exists()) {
          tx.update(destRef, {
            currentStock: nextDest,
            availableStock: nextDest - prevDestRes,
            updatedAt: nowIso,
          });
        } else {
          tx.set(destRef, {
            id: destId,
            locationId: tr.destinationLocationId,
            productId: item.productId,
            productReference: item.productReference,
            productName: item.productName,
            currentStock: nextDest,
            reservedStock: 0,
            availableStock: nextDest,
            updatedAt: nowIso,
          });
        }

        const outMov = doc(collection(db, 'stock_movements'));
        tx.set(outMov, {
          id: outMov.id,
          movementType: 'TRANSFERT_SORTIE',
          locationId: 'depot_principal',
          productId: item.productId,
          productReference: item.productReference,
          productName: item.productName,
          quantity: -received,
          previousStock: depotStock.currentStock,
          newStock: nextDepotCurrent,
          referenceDocumentId: tr.transferNumber,
          operatorId: leadSeller.id,
          operatorName: leadSeller.displayName,
          operatorMatricule: leadSeller.matricule,
          reason: `Transfert ${tr.transferNumber} validé vers ${tr.destinationLocationName}`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });

        const inMov = doc(collection(db, 'stock_movements'));
        tx.set(inMov, {
          id: inMov.id,
          movementType: 'TRANSFERT_ENTREE',
          locationId: tr.destinationLocationId,
          productId: item.productId,
          productReference: item.productReference,
          productName: item.productName,
          quantity: received,
          previousStock: prevDest,
          newStock: nextDest,
          referenceDocumentId: tr.transferNumber,
          operatorId: leadSeller.id,
          operatorName: leadSeller.displayName,
          operatorMatricule: leadSeller.matricule,
          reason: `Réception transfert ${tr.transferNumber}`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });
      }

      const pSnap = await tx.get(doc(db, 'products', item.productId));
      if (pSnap.exists()) {
        alertNotifs.push({
          product: pSnap.data() as ProductModel,
          locationId: 'depot_principal',
          previousStock: depotStock.currentStock,
          newStock: nextDepotCurrent,
        });
      }
    }

    const updated: TransferModel = {
      ...tr,
      status: 'EFFECTUE',
      items: plan.updatedItems,
      totalReceivedCount: plan.totalReceivedCount,
      validatedBy: leadSeller.id,
      validatedByName: leadSeller.displayName,
      validatedByMatricule: leadSeller.matricule,
      validatedAt: nowIso,
      validatedAtMillis: nowMs,
      receptionComment: String(options?.receptionComment || '').trim(),
      hasDiscrepancy: plan.hasDiscrepancy,
      reconciliationStatus: plan.reconciliationStatus,
    };

    tx.set(trRef, updated);
    return updated;
  });

  await writeAuditDoc(
    'TRANSFER_VALIDATED',
    `transfers/${transferId}`,
    { transferNumber: updatedTransfer.transferNumber, hasDiscrepancy: updatedTransfer.hasDiscrepancy },
    leadSeller,
    updatedTransfer.destinationLocationId,
    { previousValue: { status: 'EN_ATTENTE' }, newValue: { status: 'EFFECTUE' } }
  );

  await emitNotificationDoc({
    type: 'TRANSFER_RECEIVED',
    title: `Transfert ${updatedTransfer.transferNumber} approuvé`,
    message: `Réception validée par ${leadSeller.displayName} (${updatedTransfer.totalReceivedCount ?? updatedTransfer.totalItemsCount} unité(s)).`,
    targetLocationId: 'depot_principal',
    targetRole: 'depot_manager',
    targetPage: 'transferts',
    transferId: updatedTransfer.id,
    transferNumber: updatedTransfer.transferNumber,
    actorName: leadSeller.displayName,
  });

  await emitStockAlertNotifs(alertNotifs, leadSeller.displayName);
  return updatedTransfer;
}

export async function rejectTransferFallback(
  transferId: string,
  rejectionReason: string,
  leadSeller: UserModel,
  observedItems?: ReceptionLineInput[]
): Promise<TransferModel> {
  const cfRes = await tryCallable<any, { transfer: TransferModel }>('rejectTransferOrder', {
    transferId,
    rejectionReason,
    observedItems,
  });
  if (cfRes?.transfer) return cfRes.transfer;

  const cleanReason = rejectionReason.trim();
  if (cleanReason.length < 3) {
    throw new Error('Le motif du rejet (minimum 3 caractères) est obligatoire.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const updatedTransfer = await runTransaction(db, async (tx) => {
    const trRef = doc(db, 'transfers', transferId);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists()) throw new Error('Transfert introuvable.');
    const tr = trSnap.data() as TransferModel;

    const perm = canRoleApproveOrRejectTransfer(leadSeller, tr);
    if (!perm.allowed) throw new Error(perm.reason || 'Rejet non autorisé.');

    const updatedItems = tr.items.map((item) => {
      const obs = observedItems?.find((o) => o.productId === item.productId);
      const observedQty = obs !== undefined ? Math.max(0, Math.min(item.quantity, Math.floor(obs.receivedQuantity))) : 0;
      return {
        ...item,
        receivedQuantity: 0,
        discrepancyQuantity: item.quantity - observedQty,
        itemObservation: obs?.observation || '',
      };
    });

    // Release reserved stock back to available at depot (or keep for reconciliation if partial missing)
    for (const item of tr.items) {
      const depotRef = doc(db, 'stocks', `depot_principal_${item.productId}`);
      const depotSnap = await tx.get(depotRef);
      if (depotSnap.exists()) {
        const st = depotSnap.data() as StockModel;
        const nextReserved = Math.max(0, st.reservedStock - item.quantity);
        tx.update(depotRef, {
          reservedStock: nextReserved,
          availableStock: st.currentStock - nextReserved,
          updatedAt: nowIso,
        });
      }
    }

    const updated: TransferModel = {
      ...tr,
      status: 'REJETE',
      items: updatedItems,
      totalReceivedCount: 0,
      validatedBy: leadSeller.id,
      validatedByName: leadSeller.displayName,
      validatedByMatricule: leadSeller.matricule,
      validatedAt: nowIso,
      validatedAtMillis: nowMs,
      rejectionReason: cleanReason,
      hasDiscrepancy: true,
      reconciliationStatus: 'A_RAPPROCHER',
    };

    tx.set(trRef, updated);
    return updated;
  });

  await writeAuditDoc(
    'TRANSFER_REJECTED',
    `transfers/${transferId}`,
    { transferNumber: updatedTransfer.transferNumber, reason: cleanReason },
    leadSeller,
    updatedTransfer.destinationLocationId,
    { previousValue: { status: 'EN_ATTENTE' }, newValue: { status: 'REJETE' }, reason: cleanReason }
  );

  await emitNotificationDoc({
    type: 'TRANSFER_REJECTED',
    title: `Transfert ${updatedTransfer.transferNumber} rejeté`,
    message: `Rejeté par ${leadSeller.displayName} : ${cleanReason}`,
    targetLocationId: 'depot_principal',
    targetRole: 'depot_manager',
    targetPage: 'transferts',
    transferId: updatedTransfer.id,
    transferNumber: updatedTransfer.transferNumber,
    actorName: leadSeller.displayName,
  });

  return updatedTransfer;
}

export async function reconcileTransferFallback(
  transferId: string,
  lines: Array<{ productId: string; returnedQuantity: number; lostQuantity: number }>,
  reconciliationNotes: string,
  manager: UserModel
): Promise<TransferModel> {
  const cfRes = await tryCallable<any, { transfer: TransferModel }>('reconcileTransferOrder', {
    transferId,
    lines,
    reconciliationNotes,
  });
  if (cfRes?.transfer) return cfRes.transfer;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const updatedTransfer = await runTransaction(db, async (tx) => {
    const trRef = doc(db, 'transfers', transferId);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists()) throw new Error('Transfert introuvable.');
    const tr = trSnap.data() as TransferModel;

    if (tr.reconciliationStatus !== 'A_RAPPROCHER') {
      throw new Error('Ce transfert ne nécessite pas ou plus de rapprochement.');
    }

    const updatedItems = tr.items.map((item) => {
      const line = lines.find((l) => l.productId === item.productId);
      if (!line) return item;
      const ret = Math.max(0, Math.floor(line.returnedQuantity));
      const lost = Math.max(0, Math.floor(line.lostQuantity));
      return {
        ...item,
        returnedQuantity: ret,
        discrepancyQuantity: lost,
      };
    });

    for (const item of updatedItems) {
      const line = lines.find((l) => l.productId === item.productId);
      const lost = line ? Math.max(0, Math.floor(line.lostQuantity)) : 0;
      const ret = line ? Math.max(0, Math.floor(line.returnedQuantity)) : 0;
      const depotRef = doc(db, 'stocks', `depot_principal_${item.productId}`);
      const dSnap = await tx.get(depotRef);
      if (dSnap.exists()) {
        const st = dSnap.data() as StockModel;
        const releaseQty = Math.min(st.reservedStock, ret + lost);
        const nextCurrent = Math.max(0, st.currentStock - lost);
        const nextReserved = Math.max(0, st.reservedStock - releaseQty);
        tx.update(depotRef, {
          currentStock: nextCurrent,
          reservedStock: nextReserved,
          availableStock: nextCurrent - nextReserved,
          updatedAt: nowIso,
        });
      }
    }

    const updated: TransferModel = {
      ...tr,
      items: updatedItems,
      reconciliationStatus: 'RAPPROCHE',
      reconciledBy: manager.id,
      reconciledByName: manager.displayName,
      reconciledAt: nowIso,
      reconciliationNotes: reconciliationNotes.trim(),
    };
    tx.set(trRef, updated);
    return updated;
  });

  await writeAuditDoc(
    'TRANSFER_RECONCILED',
    `transfers/${transferId}`,
    { transferNumber: updatedTransfer.transferNumber, notes: reconciliationNotes.trim() },
    manager,
    'depot_principal',
    { previousValue: { reconciliationStatus: 'A_RAPPROCHER' }, newValue: { reconciliationStatus: 'RAPPROCHE' }, reason: reconciliationNotes.trim() }
  );

  return updatedTransfer;
}

// -------------------------------------------------------------
// 4. SALES & DAILY REPORTS FALLBACKS
// -------------------------------------------------------------
export async function createSaleFallback(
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
  const cfRes = await tryCallable<typeof data, { sale: SaleModel }>('createAtomicSale', data);
  if (cfRes?.sale) return cfRes.sale;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const saleRef = doc(collection(db, 'sales'));
  const alertNotifs: Array<{ product: ProductModel; locationId: string; previousStock: number | null; newStock: number }> = [];

  const createdSale = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'sales');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const invoiceNumber = formatSaleReference(data.locationId, nextSeq);

    const productMap = new Map<string, ProductModel>();
    const stockMap = new Map<string, StockModel>();

    for (const line of data.items) {
      const pSnap = await tx.get(doc(db, 'products', line.productId));
      if (!pSnap.exists()) throw new Error(`Article introuvable (${line.productId}).`);
      productMap.set(line.productId, pSnap.data() as ProductModel);

      const sSnap = await tx.get(doc(db, 'stocks', `${data.locationId}_${line.productId}`));
      if (sSnap.exists()) {
        stockMap.set(`${data.locationId}_${line.productId}`, sSnap.data() as StockModel);
      }
    }

    const computed = validateAndComputeSaleLines(
      data.items,
      productMap,
      stockMap,
      data.locationId,
      data.discount || 0
    );

    const validMethods: PaymentMethod[] = ['ESPECES', 'WAVE', 'ORANGE_MONEY', 'MTN_MOMO', 'VIREMENT', 'AUTRE'];
    const rawCleanSplits: PaymentSplit[] =
      Array.isArray(data.paymentBreakdown) && data.paymentBreakdown.length > 0
        ? data.paymentBreakdown
            .map((sp) => ({
              method: validMethods.includes(sp.method) ? sp.method : ('ESPECES' as PaymentMethod),
              amount: Math.max(0, Math.round(Number(sp.amount || 0))),
            }))
            .filter((sp) => sp.amount > 0)
        : [];
    const fallbackPrimaryMethod: PaymentMethod = validMethods.includes(data.paymentMethod)
      ? data.paymentMethod
      : 'ESPECES';
    const paymentBreakdown: PaymentSplit[] =
      rawCleanSplits.length > 0
        ? rawCleanSplits
        : [{ method: fallbackPrimaryMethod, amount: computed.totalAmount }];
    if (rawCleanSplits.length > 0) {
      const splitSum = rawCleanSplits.reduce((acc, s) => acc + s.amount, 0);
      if (splitSum !== computed.totalAmount) {
        throw new Error(
          `La somme des paiements (${splitSum} FCFA) doit être égale au total net (${computed.totalAmount} FCFA).`
        );
      }
    }
    const primaryPaymentMethod: PaymentMethod = paymentBreakdown[0]?.method || fallbackPrimaryMethod;
    const amountReceived =
      data.amountReceived !== undefined
        ? Math.max(0, Math.round(Number(data.amountReceived)))
        : computed.totalAmount;
    if (
      primaryPaymentMethod === 'ESPECES' &&
      paymentBreakdown.length === 1 &&
      amountReceived < computed.totalAmount
    ) {
      throw new Error(
        `Montant reçu (${amountReceived} FCFA) insuffisant pour couvrir le total (${computed.totalAmount} FCFA).`
      );
    }
    const changeReturned = Math.max(0, amountReceived - computed.totalAmount);

    for (const item of computed.items) {
      const stockId = `${data.locationId}_${item.productId}`;
      const stockRef = doc(db, 'stocks', stockId);
      const curStock = stockMap.get(stockId)!;
      const nextCurrent = curStock.currentStock - item.quantity;
      tx.update(stockRef, {
        currentStock: nextCurrent,
        availableStock: nextCurrent - curStock.reservedStock,
        updatedAt: nowIso,
      });

      const movRef = doc(collection(db, 'stock_movements'));
      tx.set(movRef, {
        id: movRef.id,
        movementType: 'VENTE',
        locationId: data.locationId,
        productId: item.productId,
        productReference: item.productReference,
        productName: item.productName,
        quantity: -item.quantity,
        previousStock: curStock.currentStock,
        newStock: nextCurrent,
        referenceDocumentId: invoiceNumber,
        operatorId: seller.id,
        operatorName: seller.displayName,
        operatorMatricule: seller.matricule,
        reason: `Vente ${invoiceNumber}`,
        createdAt: nowIso,
        createdAtMillis: nowMs,
      });

      const prod = productMap.get(item.productId);
      if (prod) {
        alertNotifs.push({
          product: prod,
          locationId: data.locationId,
          previousStock: curStock.currentStock,
          newStock: nextCurrent,
        });
      }
    }

    const saleDoc: SaleModel = {
      id: saleRef.id,
      invoiceNumber,
      locationId: data.locationId,
      locationName: getLocationLabel(data.locationId),
      sellerId: seller.id,
      sellerName: seller.displayName,
      sellerMatricule: seller.matricule,
      clientName: data.clientName?.trim() || 'Client Comptant',
      clientPhone: data.clientPhone?.trim() || '',
      items: computed.items,
      subTotal: computed.subTotal,
      discount: computed.discount,
      totalAmount: computed.totalAmount,
      paymentMethod: primaryPaymentMethod,
      paymentBreakdown,
      amountReceived,
      changeReturned,
      status: 'COMPLETED',
      createdAt: nowIso,
      createdAtMillis: nowMs,
      isLocked: false,
      idempotencyKey: data.idempotencyKey || '',
      notes: data.notes?.trim() || '',
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(saleRef, saleDoc);
    return saleDoc;
  });

  await writeAuditDoc(
    'SALE_CREATED',
    `sales/${createdSale.id}`,
    {
      invoiceNumber: createdSale.invoiceNumber,
      totalAmount: createdSale.totalAmount,
      itemsCount: createdSale.items.length,
    },
    seller,
    data.locationId,
    { newValue: { invoiceNumber: createdSale.invoiceNumber, totalAmount: createdSale.totalAmount } }
  );

  await emitStockAlertNotifs(alertNotifs, seller.displayName);
  return createdSale;
}

export async function updateSaleFallback(
  saleId: string,
  updatedData: Partial<SaleModel>,
  operator: UserModel
): Promise<void> {
  const nowMs = Date.now();
  await runTransaction(db, async (tx) => {
    const ref = doc(db, 'sales', saleId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Vente introuvable.');
    const sale = snap.data() as SaleModel;
    if (nowMs - sale.createdAtMillis > EDIT_WINDOW_MS) {
      throw new Error('Délai de 30 minutes dépassé : facture verrouillée.');
    }
    tx.update(ref, {
      clientName: updatedData.clientName ?? sale.clientName,
      clientPhone: updatedData.clientPhone ?? sale.clientPhone,
      paymentMethod: updatedData.paymentMethod ?? sale.paymentMethod,
      notes: updatedData.notes ?? sale.notes,
      modifiedAt: new Date(nowMs).toISOString(),
      modifiedBy: operator.id,
    });
  });
}

export async function deleteSaleFallback(
  saleId: string,
  reason: string,
  operator: UserModel
): Promise<void> {
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new Error('Annulation réservée au Super Administrateur ou au Manager.');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await runTransaction(db, async (tx) => {
    const saleRef = doc(db, 'sales', saleId);
    const snap = await tx.get(saleRef);
    if (!snap.exists()) throw new Error('Vente introuvable.');
    const sale = snap.data() as SaleModel;
    if (sale.status === 'CANCELLED') throw new Error('Cette vente est déjà annulée.');

    for (const item of sale.items) {
      const sRef = doc(db, 'stocks', `${sale.locationId}_${item.productId}`);
      const sSnap = await tx.get(sRef);
      if (sSnap.exists()) {
        const st = sSnap.data() as StockModel;
        const nextCur = st.currentStock + item.quantity;
        tx.update(sRef, {
          currentStock: nextCur,
          availableStock: nextCur - st.reservedStock,
          updatedAt: nowIso,
        });
        const movRef = doc(collection(db, 'stock_movements'));
        tx.set(movRef, {
          id: movRef.id,
          movementType: 'RETOUR_CLIENT',
          locationId: sale.locationId,
          productId: item.productId,
          productReference: item.productReference,
          productName: item.productName,
          quantity: item.quantity,
          previousStock: st.currentStock,
          newStock: nextCur,
          referenceDocumentId: sale.invoiceNumber,
          operatorId: operator.id,
          operatorName: operator.displayName,
          operatorMatricule: operator.matricule,
          reason: `Annulation vente ${sale.invoiceNumber} : ${reason}`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });
      }
    }

    tx.update(saleRef, {
      status: 'CANCELLED',
      isLocked: true,
      cancellationReason: reason,
      cancelledBy: operator.id,
      cancelledAt: nowIso,
    });
  });

  await writeAuditDoc('SALE_CANCELLED', `sales/${saleId}`, { reason }, operator, undefined, { reason });
}

export async function createDailyReportFallback(
  data: {
    locationId: string;
    openingCash: number;
    closingCashCounted?: number;
    notes?: string;
    reportDateIso?: string;
  },
  operator: UserModel
): Promise<SalesReportModel> {
  const cfRes = await tryCallable<typeof data, { report: SalesReportModel }>('createDailyReport', data);
  if (cfRes?.report) return cfRes.report;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const reportDateIso = data.reportDateIso || formatAbidjanDateIso(nowMs);
  const reportDate = formatAbidjanDateFr(nowMs);

  const salesSnap = await getDocs(
    query(collection(db, 'sales'), where('locationId', '==', data.locationId))
  );
  const daySales: SaleModel[] = [];
  salesSnap.forEach((d) => {
    const s = d.data() as SaleModel;
    if (s.status === 'COMPLETED' && formatAbidjanDateIso(s.createdAtMillis) === reportDateIso) {
      daySales.push(s);
    }
  });

  const snapshot = buildDailyReportSnapshot(daySales, data.openingCash, data.closingCashCounted);
  const reportRef = doc(collection(db, 'daily_reports'));

  const createdReport = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'reports');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const reference = formatDailyReportReference(reportDateIso, data.locationId, nextSeq);

    const docData: SalesReportModel = {
      id: reportRef.id,
      reference,
      locationId: data.locationId,
      locationName: getLocationLabel(data.locationId),
      reportDate,
      reportDateIso,
      sellerId: operator.id,
      sellerName: operator.displayName,
      sellerMatricule: operator.matricule,
      ...snapshot,
      notes: String(data.notes || '').trim(),
      status: 'ACTIF',
      isDeleted: false,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      editableUntilMillis: nowMs + EDIT_WINDOW_MS,
      isLocked: false,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(reportRef, docData);
    return docData;
  });

  await writeAuditDoc(
    'DAILY_REPORT_CREATED',
    `daily_reports/${createdReport.id}`,
    { reference: createdReport.reference, totalGeneral: createdReport.totalGeneral },
    operator,
    data.locationId,
    { newValue: { reference: createdReport.reference, totalGeneral: createdReport.totalGeneral } }
  );

  await emitNotificationDoc({
    type: 'DAILY_REPORT_AVAILABLE',
    title: `Rapport journalier ${createdReport.reference}`,
    message: `Rapport établi pour ${createdReport.locationName} par ${operator.displayName} (${createdReport.totalGeneral} FCFA).`,
    targetLocationId: createdReport.locationId,
    targetRole: 'depot_manager',
    targetPage: 'rapports',
    referenceNumber: createdReport.reference,
    actorName: operator.displayName,
  });

  return createdReport;
}

export async function updateDailyReportFallback(
  reportId: string,
  data: { openingCash?: number; closingCashCounted?: number; notes?: string },
  operator?: UserModel
): Promise<SalesReportModel> {
  const cfRes = await tryCallable<any, { report: SalesReportModel }>('updateDailyReportWithin30Min', {
    reportId,
    ...data,
  });
  if (cfRes?.report) return cfRes.report;

  let resolvedOperator = operator;
  if (!resolvedOperator) {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('Session Firebase expirée.');
    const uSnap = await getDoc(doc(db, 'users', uid));
    if (!uSnap.exists()) throw new Error('Profil utilisateur introuvable.');
    resolvedOperator = uSnap.data() as UserModel;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const updatedReport = await runTransaction(db, async (tx) => {
    const ref = doc(db, 'daily_reports', reportId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Rapport introuvable.');
    const prev = snap.data() as SalesReportModel;

    assertDailyReportEditable(prev, resolvedOperator!, nowMs);

    const opening = data.openingCash !== undefined ? Math.max(0, Math.round(data.openingCash)) : prev.openingCash;
    const expectedCash = opening + prev.cashTotal;
    const counted =
      data.closingCashCounted !== undefined
        ? Math.max(0, Math.round(data.closingCashCounted))
        : prev.closingCashCounted;

    const updated: SalesReportModel = {
      ...prev,
      openingCash: opening,
      closingCashCounted: counted,
      cashVariance: counted - expectedCash,
      notes: data.notes !== undefined ? data.notes.trim() : prev.notes,
      updatedAt: nowIso,
      updatedBy: resolvedOperator!.id,
    };
    tx.set(ref, updated);
    return updated;
  });

  await writeAuditDoc(
    'DAILY_REPORT_UPDATED',
    `daily_reports/${reportId}`,
    { reference: updatedReport.reference },
    resolvedOperator,
    updatedReport.locationId
  );

  return updatedReport;
}

export async function softDeleteDailyReportFallback(
  reportId: string,
  reason: string,
  operator: UserModel
): Promise<SalesReportModel> {
  if (!canRoleSoftDeleteReport(operator.role)) {
    throw new Error('Seuls le Manager du Dépôt et le Super Administrateur peuvent supprimer un rapport.');
  }

  const cfRes = await tryCallable<any, { report: SalesReportModel }>('softDeleteDailyReport', {
    reportId,
    reason,
  });
  if (cfRes?.report) return cfRes.report;

  const nowIso = new Date().toISOString();
  const updatedReport = await runTransaction(db, async (tx) => {
    const ref = doc(db, 'daily_reports', reportId);
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Rapport introuvable.');
    const prev = snap.data() as SalesReportModel;
    if (prev.isDeleted) throw new Error('Ce rapport est déjà supprimé logiquement.');

    const updated: SalesReportModel = {
      ...prev,
      status: 'SUPPRIME',
      isDeleted: true,
      isLocked: true,
      deletedAt: nowIso,
      deletedBy: operator.displayName,
      deletedById: operator.id,
      deletionReason: reason.trim(),
    };
    tx.set(ref, updated);
    return updated;
  });

  await writeAuditDoc(
    'DAILY_REPORT_DELETED',
    `daily_reports/${reportId}`,
    { reference: updatedReport.reference, reason: reason.trim() },
    operator,
    updatedReport.locationId,
    { previousValue: { status: 'ACTIF' }, newValue: { status: 'SUPPRIME' }, reason: reason.trim() }
  );

  return updatedReport;
}

// -------------------------------------------------------------
// 5. EXPENSES FALLBACK
// -------------------------------------------------------------
export async function createExpenseFallback(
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
    throw new Error('Accès refusé pour cet emplacement.');
  }

  const cfRes = await tryCallable<typeof data, { expense: ExpenseModel }>('createExpenseRecord', data);
  if (cfRes?.expense) return cfRes.expense;

  const validated = validateExpenseInput({
    locationId: data.locationId,
    category: data.category,
    amount: data.amount,
    description: data.description,
    receiptRef: data.receiptRef,
    paymentMethod: data.paymentMethod,
  });

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Duplicate guard
  const recentSnap = await getDocs(
    query(collection(db, 'expenses'), where('locationId', '==', data.locationId))
  );
  const existingExpenses: ExpenseModel[] = [];
  recentSnap.forEach((d) => existingExpenses.push(d.data() as ExpenseModel));
  const duplicate = findRecentDuplicateExpense(
    existingExpenses,
    {
      locationId: data.locationId,
      category: validated.category,
      amount: validated.amount,
      description: validated.description,
      recordedBy: operator.id,
    },
    nowMs
  );
  if (duplicate) {
    throw new Error(
      `Dépense en doublon détectée (${duplicate.reference} enregistrée il y a moins de 5 minutes pour le même montant et libellé).`
    );
  }

  const expenseRef = doc(collection(db, 'expenses'));
  const createdExpense = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'expenses');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const reference = formatExpenseReference(nextSeq, nowMs);

    const expDoc: ExpenseModel = {
      id: expenseRef.id,
      reference,
      locationId: data.locationId,
      locationName: getLocationLabel(data.locationId),
      category: validated.category,
      amount: validated.amount,
      description: validated.description,
      receiptRef: validated.receiptRef || '',
      paymentMethod: validated.paymentMethod,
      recordedBy: operator.id,
      recordedByName: operator.displayName,
      recordedByMatricule: operator.matricule,
      date: formatAbidjanDateFr(nowMs),
      time: formatAbidjanTimeHHmm(nowMs),
      createdAt: nowIso,
      createdAtMillis: nowMs,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(expenseRef, expDoc);
    return expDoc;
  });

  await writeAuditDoc(
    'EXPENSE_CREATED',
    `expenses/${createdExpense.id}`,
    {
      reference: createdExpense.reference,
      amount: createdExpense.amount,
      category: createdExpense.category,
    },
    operator,
    createdExpense.locationId,
    { newValue: { reference: createdExpense.reference, amount: createdExpense.amount } }
  );

  await emitNotificationDoc({
    type: 'EXPENSE_CREATED',
    title: `Dépense ${createdExpense.reference} enregistrée`,
    message: `${createdExpense.amount} FCFA (${createdExpense.category}) — ${createdExpense.description}`,
    targetLocationId: createdExpense.locationId,
    targetRole: 'depot_manager',
    targetPage: 'depenses',
    referenceNumber: createdExpense.reference,
    actorName: operator.displayName,
  });

  return createdExpense;
}

// -------------------------------------------------------------
// 6. INVENTORIES & BOUTIQUE TARGETS FALLBACKS
// -------------------------------------------------------------
export async function saveBoutiqueTargetsFallback(
  locationId: 'boutique_1' | 'boutique_2',
  targets: Array<{ productId: string; targetQuantity: number }>,
  manager: UserModel
): Promise<BoutiqueTargetModel[]> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const batch = writeBatch(db);
  const updated: BoutiqueTargetModel[] = [];

  for (const t of targets) {
    const pSnap = await getDoc(doc(db, 'products', t.productId));
    if (!pSnap.exists()) continue;
    const p = pSnap.data() as ProductModel;
    const id = `${locationId}_${t.productId}`;
    const docData: BoutiqueTargetModel = {
      id,
      locationId,
      productId: t.productId,
      productReference: p.reference,
      productName: p.name,
      targetQuantity: Math.max(0, Math.floor(Number(t.targetQuantity || 0))),
      updatedAt: nowIso,
      updatedAtMillis: nowMs,
      updatedBy: manager.id,
    };
    batch.set(doc(db, 'boutique_targets', id), docData);
    updated.push(docData);
  }

  await batch.commit();
  return updated;
}

export async function validateInventorySessionFallback(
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
  const cfRes = await tryCallable<any, { session: InventorySessionModel }>('validateInventorySession', {
    locationId,
    lines,
    notes,
  });
  if (cfRes?.session) return cfRes.session;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const invRef = doc(collection(db, 'inventories'));
  const alertNotifs: Array<{ product: ProductModel; locationId: string; previousStock: number | null; newStock: number }> = [];

  const session = await runTransaction(db, async (tx) => {
    const counterRef = doc(db, 'counters', 'inventories');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists() ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const sessionNumber = formatInventoryNumber(nextSeq, nowMs);

    const productMap = new Map<string, ProductModel>();
    const stockMap = new Map<string, StockModel>();

    for (const l of lines) {
      const pSnap = await tx.get(doc(db, 'products', l.productId));
      if (pSnap.exists()) productMap.set(l.productId, pSnap.data() as ProductModel);
      const sSnap = await tx.get(doc(db, 'stocks', `${locationId}_${l.productId}`));
      if (sSnap.exists()) stockMap.set(`${locationId}_${l.productId}`, sSnap.data() as StockModel);
    }

    const validated = validateInventoryLines({
      locationId,
      lines,
      productsMap: productMap,
      stocksMap: stockMap,
    });

    for (const item of validated.items) {
      const stockId = `${locationId}_${item.productId}`;
      const stockRef = doc(db, 'stocks', stockId);
      const prev = stockMap.get(stockId);
      const reserved = prev ? prev.reservedStock : 0;

      tx.set(stockRef, {
        id: stockId,
        locationId,
        productId: item.productId,
        productReference: item.productReference,
        productName: item.productName,
        currentStock: item.physicalStock,
        reservedStock: reserved,
        availableStock: item.physicalStock - reserved,
        updatedAt: nowIso,
      });

      if (item.difference !== 0) {
        const movRef = doc(collection(db, 'stock_movements'));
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
          operatorId: operator.id,
          operatorName: operator.displayName,
          operatorMatricule: operator.matricule,
          reason: item.reason || `Inventaire physique ${sessionNumber}`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });
      }

      const prod = productMap.get(item.productId);
      if (prod) {
        alertNotifs.push({
          product: prod,
          locationId,
          previousStock: item.theoreticalStock,
          newStock: item.physicalStock,
        });
      }
    }

    const sessionDoc: InventorySessionModel = {
      id: invRef.id,
      locationId,
      locationName: getLocationLabel(locationId),
      sessionNumber,
      status: 'VALIDE',
      conductedBy: operator.id,
      conductedByName: operator.displayName,
      conductedByMatricule: operator.matricule,
      items: validated.items,
      totalItemsChecked: validated.items.length,
      discrepancyItemsCount: validated.discrepancyItemsCount,
      totalVarianceItems: validated.totalVarianceItems,
      totalVarianceValue: validated.totalVarianceValue,
      notes: notes.trim(),
      date: formatAbidjanDateFr(nowMs),
      createdAt: nowIso,
      createdAtMillis: nowMs,
      validatedAt: nowIso,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(invRef, sessionDoc);
    return sessionDoc;
  });

  await writeAuditDoc(
    'INVENTORY_VALIDATED',
    `inventories/${session.id}`,
    {
      sessionNumber: session.sessionNumber,
      discrepancyItemsCount: session.discrepancyItemsCount,
      totalVarianceValue: session.totalVarianceValue,
    },
    operator,
    locationId
  );

  await emitStockAlertNotifs(alertNotifs, operator.displayName);
  return session;
}

// -------------------------------------------------------------
// 7. BACKUP & RESTORE FALLBACKS (Super Admin)
// -------------------------------------------------------------
const BACKUP_COLLECTIONS = [
  'locations',
  'users',
  'products',
  'stocks',
  'transfers',
  'sales',
  'daily_reports',
  'expenses',
  'stock_movements',
  'boutique_targets',
  'inventories',
  'settings',
  'counters',
] as const;

async function computeSha256Hex(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

export async function exportSystemBackupFallback(admin: UserModel) {
  if (admin.role !== 'super_admin') {
    throw new Error('Accès refusé : réservé au Super Administrateur.');
  }
  const collections: Record<string, Array<Record<string, unknown>>> = {};
  const counts: Record<string, number> = {};

  for (const colName of BACKUP_COLLECTIONS) {
    const snap = await getDocs(collection(db, colName));
    const list: Array<Record<string, unknown>> = [];
    snap.forEach((d) => {
      list.push({ __docId: d.id, ...d.data() });
    });
    collections[colName] = list;
    counts[colName] = list.length;
  }

  const checksumSha256 = await computeSha256Hex(JSON.stringify(collections));
  return {
    format: 'GESTOCK_PRO_BACKUP_V1' as const,
    projectId: firebaseConfig.projectId,
    exportedAt: new Date().toISOString(),
    exportedBy: `${admin.displayName} (${admin.email})`,
    counts,
    checksumSha256,
    collections,
  };
}

export async function restoreSystemBackupFallback(
  backup: {
    format: string;
    checksumSha256?: string;
    collections: Record<string, Array<Record<string, unknown>>>;
  },
  admin: UserModel
): Promise<{ restoredCount: number; counts: Record<string, number> }> {
  if (admin.role !== 'super_admin') {
    throw new Error('Accès refusé : réservé au Super Administrateur.');
  }
  if (!backup || backup.format !== 'GESTOCK_PRO_BACKUP_V1' || !backup.collections) {
    throw new Error('Fichier de sauvegarde invalide.');
  }

  let restoredCount = 0;
  const counts: Record<string, number> = {};
  for (const colName of BACKUP_COLLECTIONS) {
    const docsList = backup.collections[colName] || [];
    counts[colName] = 0;
    for (let i = 0; i < docsList.length; i += 350) {
      const batch = writeBatch(db);
      for (const rawDoc of docsList.slice(i, i + 350)) {
        const { __docId, ...fields } = rawDoc;
        const docId = String(__docId || fields.id || '');
        if (!docId) continue;
        batch.set(doc(db, colName, docId), fields);
        restoredCount += 1;
        counts[colName] += 1;
      }
      await batch.commit();
    }
  }

  await writeAuditDoc(
    'SYSTEM_RESTORED',
    'backup/restore',
    { restoredCount, counts },
    admin,
    'depot_principal',
    { reason: `Restauration de sauvegarde (${restoredCount} documents)` }
  );

  return { restoredCount, counts };
}
