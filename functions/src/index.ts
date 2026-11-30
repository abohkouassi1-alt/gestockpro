import * as admin from 'firebase-admin';
import { onCall, HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import * as crypto from 'crypto';

admin.initializeApp();
const db = admin.firestore();

type UserRole = 'super_admin' | 'depot_manager' | 'boutique_lead_seller' | 'depot_seller';

const VALID_ROLES: UserRole[] = [
  'super_admin',
  'depot_manager',
  'boutique_lead_seller',
  'depot_seller',
];

const VALID_LOCATIONS = ['depot_principal', 'boutique_1', 'boutique_2'];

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

async function generateNextMatricule(): Promise<string> {
  const counterRef = db.doc('counters/users');
  const nextNumber = await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data()?.lastSequence || 0) : 0;
    const next = current + 1;
    tx.set(counterRef, { lastSequence: next, updatedAt: new Date().toISOString() }, { merge: true });
    return next;
  });
  return `VND-${String(nextNumber).padStart(5, '0')}`;
}

async function verifySuperAdmin(request: CallableRequest<unknown>): Promise<{ uid: string; email: string; displayName: string }> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }

  const callerUid = request.auth.uid;
  const userSnap = await db.doc(`users/${callerUid}`).get();
  const adminSnap = await db.doc(`admins/${callerUid}`).get();

  const userData = userSnap.exists ? userSnap.data()! : null;
  const isUserSuperAdmin = userData
    ? userData.role === 'super_admin' && userData.isActive === true
    : request.auth.token.role === 'super_admin' ||
      (adminSnap.exists && adminSnap.data()?.role === 'super_admin');

  if (!isUserSuperAdmin) {
    throw new HttpsError(
      'permission-denied',
      'Accès refusé : seul un Super Administrateur actif peut effectuer cette opération.'
    );
  }

  return {
    uid: callerUid,
    email: userData?.email || request.auth.token.email || '',
    displayName: userData?.displayName || 'Super Administrateur',
  };
}

async function writeAuditLog(
  action: string,
  targetResource: string,
  details: Record<string, unknown>,
  operator: { uid: string; email: string; role: string },
  locationId?: string
): Promise<void> {
  const logRef = db.collection('audit_logs').doc();
  const now = new Date();
  await logRef.set({
    id: logRef.id,
    userId: operator.uid,
    userEmail: operator.email,
    userRole: operator.role,
    action,
    locationId: locationId || null,
    targetResource,
    details,
    timestamp: now.toISOString(),
    timestampMillis: now.getTime(),
  });
}

/**
 * Bootstrap initial du premier Super Administrateur (uniquement si aucun super_admin n'existe)
 */
export const bootstrapSuperAdmin = onCall({ region: 'europe-west1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Connexion requise.');
  }

  const existingAdmins = await db
    .collection('users')
    .where('role', '==', 'super_admin')
    .limit(1)
    .get();

  const uid = request.auth.uid;
  const email = (request.auth.token.email || '').toLowerCase();

  if (!existingAdmins.empty && existingAdmins.docs[0].id !== uid) {
    throw new HttpsError(
      'permission-denied',
      'Un Super Administrateur existe déjà. Aucune auto-inscription n’est autorisée.'
    );
  }

  const existingUserDoc = await db.doc(`users/${uid}`).get();
  if (existingUserDoc.exists) {
    const data = existingUserDoc.data()!;
    await admin.auth().setCustomUserClaims(uid, {
      role: data.role,
      assignedLocationId: data.assignedLocationId,
      matricule: data.matricule,
    });
    return { user: data };
  }

  const matricule = await generateNextMatricule();
  const now = new Date().toISOString();
  const displayName = (request.data as { displayName?: string })?.displayName || 'Super Administrateur';
  const firstName = (request.data as { firstName?: string })?.firstName || 'Super';
  const lastName = (request.data as { lastName?: string })?.lastName || 'Administrateur';

  const newAdmin = {
    id: uid,
    matricule,
    firstName,
    lastName,
    displayName,
    email,
    phone: '+225 07 00 00 00 00',
    role: 'super_admin' as UserRole,
    assignedLocationId: 'depot_principal',
    isActive: true,
    mustChangePassword: false,
    createdAt: now,
    updatedAt: now,
    createdBy: 'SYSTEM_BOOTSTRAP',
  };

  await db.doc(`users/${uid}`).set(newAdmin);
  await db.doc(`admins/${uid}`).set({
    role: 'super_admin',
    email,
    createdAt: now,
  });

  await admin.auth().setCustomUserClaims(uid, {
    role: 'super_admin',
    assignedLocationId: 'depot_principal',
    matricule,
  });

  await writeAuditLog(
    'SUPER_ADMIN_BOOTSTRAPPED',
    `users/${uid}`,
    { matricule, email },
    { uid, email, role: 'super_admin' },
    'depot_principal'
  );

  return { user: newAdmin };
});

/**
 * Création d'un compte collaborateur par le Super Administrateur exclusivement
 */
export const createStaffAccount = onCall({ region: 'europe-west1' }, async (request) => {
  const caller = await verifySuperAdmin(request);
  const payload = request.data as {
    lastName?: string;
    firstName?: string;
    email?: string;
    phone?: string;
    role?: UserRole;
    assignedLocationId?: string;
    isActive?: boolean;
  };

  const lastName = (payload.lastName || '').trim().toUpperCase();
  const firstName = (payload.firstName || '').trim();
  const email = (payload.email || '').trim().toLowerCase();
  const phone = (payload.phone || '').trim();
  const role = payload.role;
  const assignedLocationId = payload.assignedLocationId;
  const isActive = payload.isActive !== false;

  if (!lastName || !firstName || !email || !phone || !role || !assignedLocationId) {
    throw new HttpsError('invalid-argument', 'Tous les champs obligatoires doivent être renseignés.');
  }
  if (!VALID_ROLES.includes(role)) {
    throw new HttpsError('invalid-argument', 'Rôle invalide.');
  }
  if (!VALID_LOCATIONS.includes(assignedLocationId)) {
    throw new HttpsError('invalid-argument', 'Emplacement d’affectation invalide.');
  }
  if ((role === 'depot_manager' || role === 'depot_seller') && assignedLocationId !== 'depot_principal') {
    throw new HttpsError('invalid-argument', 'Ce rôle doit être affecté au Dépôt Principal.');
  }
  if (role === 'boutique_lead_seller' && assignedLocationId === 'depot_principal') {
    throw new HttpsError('invalid-argument', 'Un Vendeur Principal doit être affecté à une boutique.');
  }

  const displayName = `${firstName} ${lastName}`;
  const temporaryPassword = generateSecurePassword(12);
  const matricule = await generateNextMatricule();
  const now = new Date().toISOString();

  // Création côté serveur dans Firebase Authentication avec Admin SDK
  const userRecord = await admin.auth().createUser({
    email,
    password: temporaryPassword,
    displayName,
    disabled: !isActive,
  });

  // Attribution des Custom Claims Firebase
  await admin.auth().setCustomUserClaims(userRecord.uid, {
    role,
    assignedLocationId,
    matricule,
  });

  // Enregistrement Firestore (AUCUN mot de passe en clair stocké)
  const userProfile = {
    id: userRecord.uid,
    matricule,
    firstName,
    lastName,
    displayName,
    email,
    phone,
    role,
    assignedLocationId,
    isActive,
    mustChangePassword: true,
    createdAt: now,
    updatedAt: now,
    createdBy: caller.displayName,
  };

  await db.doc(`users/${userRecord.uid}`).set(userProfile);

  if (role === 'super_admin') {
    await db.doc(`admins/${userRecord.uid}`).set({
      role: 'super_admin',
      email,
      createdAt: now,
    });
  }

  await writeAuditLog(
    'USER_CREATED',
    `users/${userRecord.uid}`,
    { matricule, email, role, assignedLocationId, isActive },
    { uid: caller.uid, email: caller.email, role: 'super_admin' },
    assignedLocationId
  );

  return {
    user: userProfile,
    temporaryPassword,
  };
});

/**
 * Mise à jour d'un collaborateur (rôle, affectation, statut) par le Super Admin
 */
export const updateStaffAccount = onCall({ region: 'europe-west1' }, async (request) => {
  const caller = await verifySuperAdmin(request);
  const payload = request.data as {
    uid?: string;
    lastName?: string;
    firstName?: string;
    phone?: string;
    role?: UserRole;
    assignedLocationId?: string;
    isActive?: boolean;
  };

  const targetUid = payload.uid;
  if (!targetUid) {
    throw new HttpsError('invalid-argument', 'Identifiant utilisateur requis.');
  }

  const userRef = db.doc(`users/${targetUid}`);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new HttpsError('not-found', 'Collaborateur introuvable.');
  }

  const previous = userSnap.data()!;
  const firstName = (payload.firstName ?? previous.firstName).trim();
  const lastName = (payload.lastName ?? previous.lastName).trim().toUpperCase();
  const displayName = `${firstName} ${lastName}`;
  const phone = (payload.phone ?? previous.phone).trim();
  const role = payload.role ?? previous.role;
  const assignedLocationId = payload.assignedLocationId ?? previous.assignedLocationId;
  const isActive = payload.isActive !== undefined ? payload.isActive : previous.isActive;

  if (!VALID_ROLES.includes(role) || !VALID_LOCATIONS.includes(assignedLocationId)) {
    throw new HttpsError('invalid-argument', 'Rôle ou emplacement invalide.');
  }
  if ((role === 'depot_manager' || role === 'depot_seller') && assignedLocationId !== 'depot_principal') {
    throw new HttpsError('invalid-argument', 'Ce rôle doit être affecté au Dépôt Principal.');
  }
  if (role === 'boutique_lead_seller' && assignedLocationId === 'depot_principal') {
    throw new HttpsError('invalid-argument', 'Un Vendeur Principal doit être affecté à une boutique.');
  }

  if (targetUid === caller.uid && !isActive) {
    throw new HttpsError('failed-precondition', 'Vous ne pouvez pas désactiver votre propre compte.');
  }
  if (targetUid === caller.uid && role !== 'super_admin') {
    throw new HttpsError('failed-precondition', 'Vous ne pouvez pas rétrograder votre propre rôle Super Administrateur.');
  }

  await admin.auth().updateUser(targetUid, {
    displayName,
    disabled: !isActive,
  });

  await admin.auth().setCustomUserClaims(targetUid, {
    role,
    assignedLocationId,
    matricule: previous.matricule,
  });

  if (!isActive) {
    await admin.auth().revokeRefreshTokens(targetUid);
  }

  const now = new Date().toISOString();
  await userRef.update({
    firstName,
    lastName,
    displayName,
    phone,
    role,
    assignedLocationId,
    isActive,
    updatedAt: now,
  });

  if (role === 'super_admin') {
    await db.doc(`admins/${targetUid}`).set({
      role: 'super_admin',
      email: previous.email,
      updatedAt: now,
    }, { merge: true });
  } else {
    await db.doc(`admins/${targetUid}`).delete().catch(() => {});
  }

  const statusChanged = previous.isActive !== isActive;
  const action = statusChanged
    ? (isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED')
    : 'USER_UPDATED';

  await writeAuditLog(
    action,
    `users/${targetUid}`,
    {
      matricule: previous.matricule,
      previous: { role: previous.role, assignedLocationId: previous.assignedLocationId, isActive: previous.isActive },
      next: { role, assignedLocationId, isActive },
    },
    { uid: caller.uid, email: caller.email, role: 'super_admin' },
    assignedLocationId
  );

  return { success: true };
});

/**
 * Réinitialisation ou modification de mot de passe réservée au Super Administrateur
 */
export const resetStaffPassword = onCall({ region: 'europe-west1' }, async (request) => {
  const caller = await verifySuperAdmin(request);
  const payload = request.data as {
    uid?: string;
    customPassword?: string;
  };

  const targetUid = payload.uid;
  if (!targetUid) {
    throw new HttpsError('invalid-argument', 'Identifiant utilisateur requis.');
  }

  const userRef = db.doc(`users/${targetUid}`);
  const userSnap = await userRef.get();
  if (!userSnap.exists) {
    throw new HttpsError('not-found', 'Collaborateur introuvable.');
  }

  let newPassword = (payload.customPassword || '').trim();
  if (newPassword) {
    if (newPassword.length < 8) {
      throw new HttpsError('invalid-argument', 'Le mot de passe doit contenir au moins 8 caractères.');
    }
  } else {
    newPassword = generateSecurePassword(12);
  }

  await admin.auth().updateUser(targetUid, {
    password: newPassword,
  });
  await admin.auth().revokeRefreshTokens(targetUid);

  const now = new Date().toISOString();
  await userRef.update({
    mustChangePassword: true,
    passwordResetAt: now,
    updatedAt: now,
  });

  await writeAuditLog(
    'PASSWORD_RESET',
    `users/${targetUid}`,
    {
      matricule: userSnap.data()!.matricule,
      mode: payload.customPassword ? 'CUSTOM_BY_ADMIN' : 'AUTO_GENERATED',
      resetBy: caller.displayName,
    },
    { uid: caller.uid, email: caller.email, role: 'super_admin' },
    userSnap.data()!.assignedLocationId
  );

  return { temporaryPassword: newPassword };
});

async function verifyCatalogManager(request: CallableRequest<unknown>): Promise<{
  uid: string;
  email: string;
  displayName: string;
  role: string;
  matricule: string;
}> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }
  const callerUid = request.auth.uid;
  const userSnap = await db.doc(`users/${callerUid}`).get();
  const adminSnap = await db.doc(`admins/${callerUid}`).get();
  const userData = userSnap.exists ? userSnap.data()! : null;
  const role = userData
    ? String(userData.role || '')
    : String(request.auth.token.role || (adminSnap.exists ? 'super_admin' : ''));
  const isActive = userData ? userData.isActive === true : adminSnap.exists;

  if (!isActive || (role !== 'super_admin' && role !== 'depot_manager')) {
    throw new HttpsError('permission-denied', 'Accès refusé : réservé au Super Administrateur ou au Manager.');
  }

  return {
    uid: callerUid,
    email: userData?.email || request.auth.token.email || '',
    displayName: userData?.displayName || 'Gestionnaire',
    role,
    matricule: userData?.matricule || '',
  };
}

function formatArtReference(seq: number): string {
  return `ART-${String(Math.max(1, Math.floor(seq))).padStart(6, '0')}`;
}

export const createProductRecord = onCall({ region: 'europe-west1' }, async (request) => {
  const caller = await verifyCatalogManager(request);
  const p = (request.data || {}) as Record<string, any>;
  const name = String(p.name || p.nomART || '').trim();
  const category = String(p.category || p.catART || '').trim();
  const characteristics = String(p.characteristics || p.caractART || '').trim();
  const unit = String(p.unit || 'Pièce').trim() || 'Pièce';
  const purchasePrice = Math.round(Number(p.purchasePrice ?? p.prixACHT ?? 0));
  const sellingPrice = Math.round(Number(p.sellingPrice ?? p.prixVENT ?? 0));
  const maxStock = Math.max(0, Math.floor(Number(p.maxStock ?? p.qteMax ?? 0)));
  const minStockAlert = Math.max(0, Math.min(maxStock, Math.floor(Number(p.minStockAlert ?? Math.max(0, maxStock - 3)))));
  const initialDepotStock = Math.max(0, Math.floor(Number(p.initialDepotStock ?? 0)));
  const isActive = p.isActive !== false;

  if (name.length < 2 || category.length < 2 || purchasePrice < 0 || sellingPrice < 0) {
    throw new HttpsError('invalid-argument', 'Données article invalides.');
  }

  const now = new Date().toISOString();
  const nowMillis = Date.now();
  const counterRef = db.doc('counters/products');
  const nextSeq = await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const cur = snap.exists ? Number(snap.data()?.lastSequence || 0) : 0;
    const next = cur + 1;
    tx.set(counterRef, { lastSequence: next, updatedAt: now }, { merge: true });
    return next;
  });

  const reference = formatArtReference(nextSeq);
  const prodRef = db.collection('products').doc();
  const productDoc = {
    id: prodRef.id,
    reference,
    name,
    characteristics,
    category,
    unit,
    purchasePrice,
    sellingPrice,
    minStockAlert,
    maxStock,
    customMinFormula: p.customMinFormula || 'GLOBAL',
    isActive,
    createdAt: now,
    updatedAt: now,
    createdBy: caller.displayName,
  };

  const batch = db.batch();
  batch.set(prodRef, productDoc);
  const depotStockId = `depot_principal_${prodRef.id}`;
  batch.set(db.doc(`stocks/${depotStockId}`), {
    id: depotStockId,
    locationId: 'depot_principal',
    productId: prodRef.id,
    productReference: reference,
    productName: name,
    currentStock: initialDepotStock,
    reservedStock: 0,
    availableStock: initialDepotStock,
    updatedAt: now,
  });

  if (initialDepotStock > 0) {
    const movRef = db.collection('stock_movements').doc();
    batch.set(movRef, {
      id: movRef.id,
      movementType: 'APPROVISIONNEMENT',
      locationId: 'depot_principal',
      productId: prodRef.id,
      productReference: reference,
      productName: name,
      quantity: initialDepotStock,
      previousStock: 0,
      newStock: initialDepotStock,
      referenceDocumentId: `INIT-${reference}`,
      operatorId: caller.uid,
      operatorName: caller.displayName,
      operatorMatricule: caller.matricule,
      reason: `Stock initial à la création (${reference})`,
      createdAt: now,
      createdAtMillis: nowMillis,
    });
  }

  await batch.commit();
  await writeAuditLog('PRODUCT_CREATED', `products/${prodRef.id}`, { reference, name }, caller, 'depot_principal');
  return { product: productDoc };
});

const THIRTY_MINUTES_MS = 30 * 60 * 1000;

async function verifyActiveStaff(request: CallableRequest<unknown>) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentification requise.');
  }
  const callerUid = request.auth.uid;
  const userSnap = await db.doc(`users/${callerUid}`).get();
  const adminSnap = await db.doc(`admins/${callerUid}`).get();
  const userData = userSnap.exists ? userSnap.data()! : null;
  const role = (
    userData
      ? String(userData.role || '')
      : String(request.auth.token.role || (adminSnap.exists ? 'super_admin' : ''))
  ) as UserRole;
  const assignedLocationId = String(
    userData
      ? userData.assignedLocationId || 'depot_principal'
      : request.auth.token.assignedLocationId || 'depot_principal'
  );
  const isActive = userData ? userData.isActive === true : adminSnap.exists;
  if (!isActive || !VALID_ROLES.includes(role)) {
    throw new HttpsError('permission-denied', 'Compte collaborateur inactif ou non autorisé.');
  }
  return {
    uid: callerUid,
    email: userData?.email || request.auth.token.email || '',
    displayName: userData?.displayName || 'Collaborateur',
    matricule: userData?.matricule || '',
    role,
    assignedLocationId,
  };
}

function getLocCode(locId: string): string {
  if (locId === 'depot_principal') return 'DEP';
  if (locId === 'boutique_1') return 'B1';
  if (locId === 'boutique_2') return 'B2';
  return 'SITE';
}

export const createAtomicSale = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  const payload = (request.data || {}) as Record<string, any>;
  const locationId = String(payload.locationId || operator.assignedLocationId).trim();
  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const discount = Math.max(0, Math.round(Number(payload.discount || 0)));

  if (!VALID_LOCATIONS.includes(locationId)) {
    throw new HttpsError('invalid-argument', 'Emplacement de vente invalide.');
  }
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager' && locationId !== operator.assignedLocationId) {
    throw new HttpsError('permission-denied', 'Vous ne pouvez vendre que dans votre emplacement affecté.');
  }
  if (!idempotencyKey || rawItems.length === 0) {
    throw new HttpsError('invalid-argument', 'Panier vide ou clé d’idempotence manquante.');
  }

  const cleanSaleId = `sale_${crypto.createHash('sha256').update(`${operator.uid}:${idempotencyKey}`).digest('hex').slice(0, 24)}`;
  const saleRef = db.doc(`sales/${cleanSaleId}`);
  const counterRef = db.doc('counters/sales');

  const aggregated = new Map<string, number>();
  for (const row of rawItems) {
    const pid = String(row?.productId || '').trim();
    const qty = Math.floor(Number(row?.quantity || 0));
    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      throw new HttpsError('invalid-argument', 'Quantité ou article invalide.');
    }
    aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
  }

  const result = await db.runTransaction(async (tx) => {
    const existingSale = await tx.get(saleRef);
    if (existingSale.exists) {
      return { sale: existingSale.data(), idempotentReplay: true };
    }

    const counterSnap = await tx.get(counterRef);
    const entries = Array.from(aggregated.entries());
    const prodSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`products/${pid}`))));
    const stockSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`stocks/${locationId}_${pid}`))));

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextSeq = (counterSnap.exists ? Number(counterSnap.data()?.lastSequence || 0) : 0) + 1;
    const invoiceNumber = `VTE-${getLocCode(locationId)}-${String(nextSeq).padStart(6, '0')}`;

    const saleItems: any[] = [];
    let subTotal = 0;

    for (let i = 0; i < entries.length; i++) {
      const [pid, qty] = entries[i];
      const pSnap = prodSnaps[i];
      const sSnap = stockSnaps[i];
      if (!pSnap.exists || pSnap.data()?.isActive !== true) {
        throw new HttpsError('failed-precondition', `Article indisponible ou inactif (${pid}).`);
      }
      const prod = pSnap.data()!;
      const curStock = sSnap.exists ? Number(sSnap.data()?.currentStock || 0) : 0;
      const resStock = sSnap.exists ? Number(sSnap.data()?.reservedStock || 0) : 0;
      const avail = Math.max(0, curStock - resStock);
      if (avail < qty) {
        throw new HttpsError('failed-precondition', `Stock insuffisant pour ${prod.name} (disponible : ${avail}).`);
      }

      const unitPrice = Math.max(0, Math.round(Number(prod.sellingPrice || 0)));
      const lineTotal = unitPrice * qty;
      subTotal += lineTotal;
      saleItems.push({
        productId: pid,
        productReference: prod.reference,
        productName: prod.name,
        characteristics: prod.characteristics || '',
        unit: prod.unit || 'Pièce',
        quantity: qty,
        unitPrice,
        total: lineTotal,
      });

      const nextCurrent = curStock - qty;
      tx.set(db.doc(`stocks/${locationId}_${pid}`), {
        id: `${locationId}_${pid}`,
        locationId,
        productId: pid,
        productReference: prod.reference,
        productName: prod.name,
        currentStock: nextCurrent,
        reservedStock: resStock,
        availableStock: nextCurrent - resStock,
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
        previousStock: curStock,
        newStock: nextCurrent,
        referenceDocumentId: invoiceNumber,
        operatorId: operator.uid,
        operatorName: operator.displayName,
        operatorMatricule: operator.matricule,
        reason: `Vente ${invoiceNumber}`,
        createdAt: nowIso,
        createdAtMillis: nowMs,
      });
    }

    if (discount > subTotal) {
      throw new HttpsError('invalid-argument', 'Remise supérieure au sous-total.');
    }
    const totalAmount = Math.max(0, subTotal - discount);
    const saleDoc = {
      id: cleanSaleId,
      invoiceNumber,
      locationId,
      sellerId: operator.uid,
      sellerName: operator.displayName,
      sellerMatricule: operator.matricule,
      clientName: String(payload.clientName || 'Client Comptant').trim() || 'Client Comptant',
      clientPhone: String(payload.clientPhone || '').trim(),
      items: saleItems,
      subTotal,
      discount,
      totalAmount,
      paymentMethod: String(payload.paymentMethod || 'ESPECES'),
      amountReceived: Number(payload.amountReceived ?? totalAmount),
      changeReturned: Math.max(0, Number(payload.amountReceived ?? totalAmount) - totalAmount),
      status: 'COMPLETED',
      createdAt: nowIso,
      createdAtMillis: nowMs,
      isLocked: false,
      idempotencyKey,
      notes: String(payload.notes || '').trim(),
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(saleRef, saleDoc);
    return { sale: saleDoc, idempotentReplay: false };
  });

  if (!result.idempotentReplay) {
    await writeAuditLog('SALE_CREATED', `sales/${cleanSaleId}`, { invoiceNumber: result.sale?.invoiceNumber, totalAmount: result.sale?.totalAmount }, operator, locationId);
  }
  return result;
});

export const updateDailyReportWithin30Min = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  const { reportId, openingCash, closingCashCounted, notes } = (request.data || {}) as Record<string, any>;
  if (!reportId) {
    throw new HttpsError('invalid-argument', 'Identifiant du rapport requis.');
  }

  const reportRef = db.doc(`daily_reports/${reportId}`);
  const snap = await reportRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Rapport journalier introuvable.');
  }
  const report = snap.data()!;
  if (report.isDeleted || report.status === 'SUPPRIME') {
    throw new HttpsError('failed-precondition', 'Ce rapport a été supprimé logiquement.');
  }
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    if (report.locationId !== operator.assignedLocationId || report.sellerId !== operator.uid) {
      throw new HttpsError('permission-denied', 'Accès refusé sur ce rapport.');
    }
  }
  if (Date.now() > Number(report.createdAtMillis) + THIRTY_MINUTES_MS) {
    throw new HttpsError('permission-denied', 'Verrouillage serveur : délai légal de 30 minutes expiré.');
  }

  const nowIso = new Date().toISOString();
  const cleanOpening = Math.max(0, Math.round(Number(openingCash ?? report.openingCash ?? 0)));
  const expectedCash = cleanOpening + Number(report.cashTotal || 0);
  const cleanCounted = Math.max(0, Math.round(Number(closingCashCounted ?? expectedCash)));

  await reportRef.update({
    openingCash: cleanOpening,
    closingCashCounted: cleanCounted,
    cashVariance: cleanCounted - expectedCash,
    notes: String(notes ?? report.notes ?? '').trim(),
    updatedAt: nowIso,
    updatedBy: operator.displayName,
  });

  await writeAuditLog('DAILY_REPORT_UPDATED', `daily_reports/${reportId}`, { reference: report.reference }, operator, report.locationId);
  return { success: true };
});

export const softDeleteDailyReport = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager') {
    throw new HttpsError('permission-denied', 'Seuls le Manager et le Super Administrateur peuvent supprimer un rapport.');
  }
  const { reportId, reason } = (request.data || {}) as Record<string, any>;
  const cleanReason = String(reason || '').trim();
  if (!reportId || cleanReason.length < 3) {
    throw new HttpsError('invalid-argument', 'Identifiant et motif de suppression (>= 3 caractères) obligatoires.');
  }

  const reportRef = db.doc(`daily_reports/${reportId}`);
  const snap = await reportRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Rapport journalier introuvable.');
  }
  const report = snap.data()!;
  if (report.isDeleted) {
    throw new HttpsError('failed-precondition', 'Ce rapport est déjà marqué supprimé.');
  }

  const nowIso = new Date().toISOString();
  await reportRef.update({
    status: 'SUPPRIME',
    isDeleted: true,
    isLocked: true,
    deletedAt: nowIso,
    deletedBy: operator.displayName,
    deletedById: operator.uid,
    deletionReason: cleanReason,
  });

  await writeAuditLog('DAILY_REPORT_SOFT_DELETED', `daily_reports/${reportId}`, { reference: report.reference, reason: cleanReason }, operator, report.locationId);
  return { success: true };
});

// -------------------------------------------------------------
// MODULE TRANSFERTS INTER-SITES (Cloud Functions atomiques)
// -------------------------------------------------------------
function formatTransferRef(seq: number, nowMs: number): string {
  const year = new Intl.DateTimeFormat('en-CA', { year: 'numeric', timeZone: 'Africa/Abidjan' }).format(new Date(nowMs));
  return `TRF-${year}-${String(Math.max(1, Math.floor(seq))).padStart(5, '0')}`;
}

export const createTransferOrder = onCall({ region: 'europe-west1' }, async (request) => {
  const manager = await verifyCatalogManager(request);
  const { destinationLocationId, items, notes } = (request.data || {}) as Record<string, any>;
  if (!['boutique_1', 'boutique_2'].includes(destinationLocationId)) {
    throw new HttpsError('invalid-argument', 'Destination invalide : Boutique 1 ou Boutique 2 uniquement.');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpsError('invalid-argument', 'Aucun article sélectionné pour le transfert.');
  }

  const aggregated = new Map<string, number>();
  for (const row of items) {
    const pid = String(row?.productId || '').trim();
    const qty = Math.floor(Number(row?.quantity || 0));
    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      throw new HttpsError('invalid-argument', 'Article ou quantité invalide.');
    }
    aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
  }
  const entries = Array.from(aggregated.entries());
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const transferDoc = await db.runTransaction(async (tx) => {
    const counterRef = db.doc('counters/transfers');
    const counterSnap = await tx.get(counterRef);
    const prodSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`products/${pid}`))));
    const stockSnaps = await Promise.all(entries.map(([pid]) => tx.get(db.doc(`stocks/depot_principal_${pid}`))));

    const nextSeq = (counterSnap.exists ? Number(counterSnap.data()?.lastSequence || 0) : 0) + 1;
    const transferNumber = formatTransferRef(nextSeq, nowMs);

    const trItems: any[] = [];
    let totalItemsCount = 0;
    let totalValue = 0;

    for (let i = 0; i < entries.length; i++) {
      const [pid, qty] = entries[i];
      const pSnap = prodSnaps[i];
      const sSnap = stockSnaps[i];
      if (!pSnap.exists || pSnap.data()?.isActive !== true) {
        throw new HttpsError('failed-precondition', `Article introuvable ou inactif (${pid}).`);
      }
      if (!sSnap.exists) {
        throw new HttpsError('failed-precondition', `Stock dépôt inexistant pour ${pSnap.data()?.name}.`);
      }
      const prod = pSnap.data()!;
      const st = sSnap.data()!;
      const avail = Math.max(0, Number(st.currentStock || 0) - Number(st.reservedStock || 0));
      if (avail < qty) {
        throw new HttpsError('failed-precondition', `Stock disponible insuffisant pour ${prod.name}.`);
      }
      const nextRes = Number(st.reservedStock || 0) + qty;
      tx.update(db.doc(`stocks/depot_principal_${pid}`), {
        reservedStock: nextRes,
        availableStock: Number(st.currentStock || 0) - nextRes,
        updatedAt: nowIso,
      });

      const unitPrice = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
      trItems.push({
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

    const trRef = db.collection('transfers').doc();
    const notifRef = db.collection('notifications').doc();
    const docData = {
      id: trRef.id,
      transferNumber,
      sourceLocationId: 'depot_principal',
      destinationLocationId,
      status: 'EN_ATTENTE',
      items: trItems,
      totalItemsCount,
      totalValue,
      createdBy: manager.uid,
      createdByName: manager.displayName,
      createdByMatricule: manager.matricule,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      notes: String(notes || '').trim(),
      reconciliationStatus: 'NON_REQUIS',
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(trRef, docData);
    tx.set(notifRef, {
      id: notifRef.id,
      type: 'TRANSFER_PENDING',
      title: `Nouveau transfert ${transferNumber}`,
      message: `${manager.displayName} a expédié ${totalItemsCount} article(s) vers ${destinationLocationId}.`,
      targetLocationId: destinationLocationId,
      targetRole: 'boutique_lead_seller',
      transferId: trRef.id,
      transferNumber,
      isRead: false,
      createdAt: nowIso,
      createdAtMillis: nowMs,
    });
    return docData;
  });

  await writeAuditLog('TRANSFER_CREATED', `transfers/${transferDoc.id}`, { transferNumber: transferDoc.transferNumber, destinationLocationId }, manager, 'depot_principal');
  return { transfer: transferDoc };
});

export const validateTransferReception = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  if (operator.role === 'depot_manager' || operator.role === 'depot_seller') {
    throw new HttpsError('permission-denied', 'Règle de sécurité : le Manager du dépôt ne peut jamais approuver une réception.');
  }
  const { transferId, receivedItems, receptionComment } = (request.data || {}) as Record<string, any>;
  if (!transferId) {
    throw new HttpsError('invalid-argument', 'Identifiant transfert requis.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const updated = await db.runTransaction(async (tx) => {
    const trRef = db.doc(`transfers/${transferId}`);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists) throw new HttpsError('not-found', 'Transfert introuvable.');
    const tr = trSnap.data()!;
    if (tr.status !== 'EN_ATTENTE') {
      throw new HttpsError('failed-precondition', 'Double validation impossible : ce transfert a déjà été traité.');
    }
    if (operator.role === 'boutique_lead_seller' && operator.assignedLocationId !== tr.destinationLocationId) {
      throw new HttpsError('permission-denied', 'Vous ne pouvez approuver qu’un transfert destiné à votre boutique.');
    }

    const inputMap = new Map<string, any>();
    for (const r of Array.isArray(receivedItems) ? receivedItems : []) {
      if (r?.productId) inputMap.set(r.productId, r);
    }

    let hasDiscrepancy = false;
    let totalReceivedCount = 0;
    const updatedItems = (tr.items || []).map((it: any) => {
      const ov = inputMap.get(it.productId);
      const recQty = ov !== undefined ? Math.floor(Number(ov.receivedQuantity)) : Number(it.quantity);
      if (!Number.isFinite(recQty) || recQty < 0 || recQty > Number(it.quantity)) {
        throw new HttpsError('invalid-argument', `Quantité reçue invalide pour ${it.productName}.`);
      }
      const disc = Number(it.quantity) - recQty;
      if (disc > 0) hasDiscrepancy = true;
      totalReceivedCount += recQty;
      return {
        ...it,
        receivedQuantity: recQty,
        discrepancyQuantity: disc,
        returnedQuantity: 0,
        itemObservation: String(ov?.observation || '').trim(),
      };
    });

    if (hasDiscrepancy && String(receptionComment || '').trim().length < 3) {
      throw new HttpsError('invalid-argument', 'Commentaire d’anomalie obligatoire en cas d’écart.');
    }

    const depotSnaps = await Promise.all(updatedItems.map((it: any) => tx.get(db.doc(`stocks/depot_principal_${it.productId}`))));
    const destSnaps = await Promise.all(updatedItems.map((it: any) => tx.get(db.doc(`stocks/${tr.destinationLocationId}_${it.productId}`))));

    for (let i = 0; i < updatedItems.length; i++) {
      const it = updatedItems[i];
      const rec = Number(it.receivedQuantity);
      const dSnap = depotSnaps[i];
      const bSnap = destSnaps[i];
      if (!dSnap.exists) throw new HttpsError('failed-precondition', `Stock dépôt manquant pour ${it.productName}.`);
      const dStock = dSnap.data()!;
      const nextDepCur = Math.max(0, Number(dStock.currentStock || 0) - rec);
      const nextDepRes = Math.max(0, Number(dStock.reservedStock || 0) - rec);

      tx.update(db.doc(`stocks/depot_principal_${it.productId}`), {
        currentStock: nextDepCur,
        reservedStock: nextDepRes,
        availableStock: nextDepCur - nextDepRes,
        updatedAt: nowIso,
      });

      if (rec > 0) {
        const prevDestCur = bSnap.exists ? Number(bSnap.data()?.currentStock || 0) : 0;
        const prevDestRes = bSnap.exists ? Number(bSnap.data()?.reservedStock || 0) : 0;
        const nextDestCur = prevDestCur + rec;

        tx.set(db.doc(`stocks/${tr.destinationLocationId}_${it.productId}`), {
          id: `${tr.destinationLocationId}_${it.productId}`,
          locationId: tr.destinationLocationId,
          productId: it.productId,
          productReference: it.productReference,
          productName: it.productName,
          currentStock: nextDestCur,
          reservedStock: prevDestRes,
          availableStock: nextDestCur - prevDestRes,
          updatedAt: nowIso,
        });

        const movOut = db.collection('stock_movements').doc();
        tx.set(movOut, {
          id: movOut.id,
          movementType: 'TRANSFERT_SORTIE',
          locationId: 'depot_principal',
          productId: it.productId,
          productReference: it.productReference,
          productName: it.productName,
          quantity: -rec,
          previousStock: Number(dStock.currentStock || 0),
          newStock: nextDepCur,
          referenceDocumentId: tr.transferNumber,
          operatorId: operator.uid,
          operatorName: operator.displayName,
          operatorMatricule: operator.matricule,
          reason: `Expédié vers ${tr.destinationLocationId} (${rec}/${it.quantity})`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });

        const movIn = db.collection('stock_movements').doc();
        tx.set(movIn, {
          id: movIn.id,
          movementType: 'TRANSFERT_ENTREE',
          locationId: tr.destinationLocationId,
          productId: it.productId,
          productReference: it.productReference,
          productName: it.productName,
          quantity: rec,
          previousStock: prevDestCur,
          newStock: nextDestCur,
          referenceDocumentId: tr.transferNumber,
          operatorId: operator.uid,
          operatorName: operator.displayName,
          operatorMatricule: operator.matricule,
          reason: `Reçu depuis Dépôt Principal (${rec}/${it.quantity})`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });
      }
    }

    const updatedDoc = {
      ...tr,
      status: 'EFFECTUE',
      items: updatedItems,
      totalReceivedCount,
      hasDiscrepancy,
      reconciliationStatus: hasDiscrepancy ? 'A_RAPPROCHER' : 'NON_REQUIS',
      receptionComment: String(receptionComment || '').trim(),
      validatedBy: operator.uid,
      validatedByName: operator.displayName,
      validatedByMatricule: operator.matricule,
      validatedAt: nowIso,
      validatedAtMillis: nowMs,
    };
    tx.set(trRef, updatedDoc);
    return updatedDoc;
  });

  await writeAuditLog('TRANSFER_VALIDATED', `transfers/${transferId}`, { transferNumber: updated.transferNumber }, operator, updated.destinationLocationId);
  return { transfer: updated };
});

export const rejectTransferOrder = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  if (operator.role === 'depot_manager' || operator.role === 'depot_seller') {
    throw new HttpsError('permission-denied', 'Règle de sécurité : le Manager du dépôt ne peut pas rejeter une réception boutique.');
  }
  const { transferId, rejectionReason, observedItems } = (request.data || {}) as Record<string, any>;
  const cleanReason = String(rejectionReason || '').trim();
  if (!transferId || cleanReason.length < 3) {
    throw new HttpsError('invalid-argument', 'Identifiant du transfert et motif de rejet (>= 3 caractères) obligatoires.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const obsMap = new Map<string, any>();
  for (const row of Array.isArray(observedItems) ? observedItems : []) {
    if (row?.productId) obsMap.set(row.productId, row);
  }

  const rejected = await db.runTransaction(async (tx) => {
    const trRef = db.doc(`transfers/${transferId}`);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists) throw new HttpsError('not-found', 'Transfert introuvable.');
    const tr = trSnap.data()!;
    if (tr.status !== 'EN_ATTENTE') {
      throw new HttpsError('failed-precondition', 'Ce transfert a déjà été traité.');
    }
    if (operator.role === 'boutique_lead_seller' && operator.assignedLocationId !== tr.destinationLocationId) {
      throw new HttpsError('permission-denied', 'Vous ne pouvez rejeter qu’un transfert destiné à votre boutique.');
    }

    const depotSnaps = await Promise.all(
      (tr.items || []).map((it: any) => tx.get(db.doc(`stocks/depot_principal_${it.productId}`)))
    );

    const updatedItems = (tr.items || []).map((item: any, idx: number) => {
      const dSnap = depotSnaps[idx];
      if (dSnap.exists) {
        const dStock = dSnap.data()!;
        const cur = Number(dStock.currentStock || 0);
        const nextRes = Math.max(0, Number(dStock.reservedStock || 0) - Number(item.quantity || 0));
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
      message: `${operator.displayName} a rejeté le bon ${tr.transferNumber} (${cleanReason}).`,
      targetLocationId: 'depot_principal',
      targetRole: 'depot_manager',
      transferId,
      transferNumber: tr.transferNumber,
      isRead: false,
      createdAt: nowIso,
      createdAtMillis: nowMs,
    });
    return updatedDoc;
  });

  await writeAuditLog('TRANSFER_REJECTED', `transfers/${transferId}`, { transferNumber: rejected.transferNumber, reason: cleanReason }, operator, rejected.destinationLocationId);
  return { transfer: rejected };
});

export const reconcileTransferOrder = onCall({ region: 'europe-west1' }, async (request) => {
  const manager = await verifyCatalogManager(request);
  const { transferId, lines, reconciliationNotes } = (request.data || {}) as Record<string, any>;
  const cleanNotes = String(reconciliationNotes || '').trim();
  if (!transferId || cleanNotes.length < 3) {
    throw new HttpsError('invalid-argument', 'Identifiant du transfert et note de rapprochement (>= 3 caractères) obligatoires.');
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

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const reconciled = await db.runTransaction(async (tx) => {
    const trRef = db.doc(`transfers/${transferId}`);
    const trSnap = await tx.get(trRef);
    if (!trSnap.exists) throw new HttpsError('not-found', 'Transfert introuvable.');
    const tr = trSnap.data()!;
    if (tr.reconciliationStatus !== 'A_RAPPROCHER') {
      throw new HttpsError('failed-precondition', 'Ce transfert ne nécessite pas de rapprochement ou a déjà été rapproché.');
    }

    const itemsList = Array.isArray(tr.items) ? tr.items : [];
    const depotSnaps = await Promise.all(
      itemsList.map((it: any) => tx.get(db.doc(`stocks/depot_principal_${it.productId}`)))
    );

    const updatedItems = itemsList.map((item: any, idx: number) => {
      const sent = Number(item.quantity || 0);
      const received = tr.status === 'REJETE' ? 0 : Number(item.receivedQuantity ?? sent);
      const toAccount = sent - received;
      if (toAccount <= 0) return item;

      const rec = lineMap.get(item.productId) || { returnedQuantity: toAccount, lostQuantity: 0 };
      if (rec.returnedQuantity < 0 || rec.lostQuantity < 0 || rec.returnedQuantity + rec.lostQuantity !== toAccount) {
        throw new HttpsError('invalid-argument', `Écart invalide pour ${item.productName} : retourné + manquant doit égaler ${toAccount}.`);
      }

      const dSnap = depotSnaps[idx];
      if (dSnap.exists) {
        const d = dSnap.data()!;
        const prevCur = Number(d.currentStock || 0);
        const prevRes = Number(d.reservedStock || 0);
        const releaseRes = tr.status === 'REJETE' ? 0 : Math.min(prevRes, toAccount);
        const nextCur = Math.max(0, prevCur - rec.lostQuantity);
        const nextRes = Math.max(0, prevRes - releaseRes);

        tx.update(db.doc(`stocks/depot_principal_${item.productId}`), {
          currentStock: nextCur,
          reservedStock: nextRes,
          availableStock: nextCur - nextRes,
          updatedAt: nowIso,
        });

        if (rec.lostQuantity > 0) {
          const mRef = db.collection('stock_movements').doc();
          tx.set(mRef, {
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
            reason: `Rapprochement physique ${tr.transferNumber} (${rec.lostQuantity} manquant/perdu) : ${cleanNotes}`,
            createdAt: nowIso,
            createdAtMillis: nowMs,
          });
        }
      }

      return {
        ...item,
        returnedQuantity: rec.returnedQuantity,
        discrepancyQuantity: rec.lostQuantity,
      };
    });

    const updatedDoc = {
      ...tr,
      items: updatedItems,
      reconciliationStatus: 'RAPPROCHE',
      reconciliationNotes: cleanNotes,
      reconciledBy: manager.uid,
      reconciledByName: manager.displayName,
      reconciledAt: nowIso,
      reconciledAtMillis: nowMs,
    };

    tx.set(trRef, updatedDoc);
    return updatedDoc;
  });

  await writeAuditLog('TRANSFER_RECONCILED', `transfers/${transferId}`, { transferNumber: reconciled.transferNumber, notes: cleanNotes }, manager, 'depot_principal');
  return { transfer: reconciled };
});

export const createDailyReport = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  const { locationId: rawLoc, openingCash, closingCashCounted, notes, reportDateIso } = (request.data || {}) as Record<string, any>;
  const locationId = String(rawLoc || operator.assignedLocationId).trim();

  if (!VALID_LOCATIONS.includes(locationId)) {
    throw new HttpsError('invalid-argument', 'Emplacement de rapport invalide.');
  }
  if (operator.role !== 'super_admin' && operator.role !== 'depot_manager' && locationId !== operator.assignedLocationId) {
    throw new HttpsError('permission-denied', 'Vous ne pouvez établir un rapport que pour votre emplacement.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dateIso = String(reportDateIso || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Abidjan' }).format(new Date(nowMs)));

  const salesSnap = await db.collection('sales').where('locationId', '==', locationId).get();
  const daySales = salesSnap.docs
    .map((d) => d.data())
    .filter((s) => {
      if (s.status !== 'COMPLETED') return false;
      const sIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Abidjan' }).format(new Date(Number(s.createdAtMillis || 0)));
      return sIso === dateIso;
    });

  let totalRevenue = 0;
  let totalItemsSold = 0;
  let cashTotal = 0;
  let mobileMoneyTotal = 0;
  for (const s of daySales) {
    const amt = Math.round(Number(s.totalAmount || 0));
    totalRevenue += amt;
    totalItemsSold += Array.isArray(s.items) ? s.items.reduce((acc: number, it: any) => acc + Number(it.quantity || 0), 0) : 0;
    if (String(s.paymentMethod || 'ESPECES') === 'ESPECES') cashTotal += amt;
    else mobileMoneyTotal += amt;
  }

  const cleanOpening = Math.max(0, Math.round(Number(openingCash || 0)));
  const expectedCash = cleanOpening + cashTotal;
  const cleanCounted = closingCashCounted !== undefined ? Math.max(0, Math.round(Number(closingCashCounted))) : expectedCash;

  const counterRef = db.doc('counters/reports');
  const reportRef = db.collection('daily_reports').doc();
  const reportDoc = await db.runTransaction(async (tx) => {
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const reference = `RPT-${getLocCode(locationId)}-${dateIso.replace(/-/g, '')}-${String(nextSeq).padStart(4, '0')}`;

    const docPayload = {
      id: reportRef.id,
      reference,
      locationId,
      reportDateIso: dateIso,
      sellerId: operator.uid,
      sellerName: operator.displayName,
      sellerMatricule: operator.matricule,
      salesCount: daySales.length,
      totalItemsSold,
      totalRevenue,
      cashTotal,
      mobileMoneyTotal,
      openingCash: cleanOpening,
      closingCashExpected: expectedCash,
      closingCashCounted: cleanCounted,
      cashVariance: cleanCounted - expectedCash,
      notes: String(notes || '').trim(),
      status: 'ACTIF',
      isDeleted: false,
      isLocked: false,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      editableUntilMillis: nowMs + THIRTY_MINUTES_MS,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(reportRef, docPayload);
    return docPayload;
  });

  await writeAuditLog('DAILY_REPORT_CREATED', `daily_reports/${reportDoc.id}`, { reference: reportDoc.reference, totalRevenue }, operator, locationId);
  return { report: reportDoc };
});

export const createExpenseRecord = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  const { locationId: rawLoc, category: rawCat, amount: rawAmount, description: rawDesc, receiptRef: rawReceipt, paymentMethod: rawMethod, idempotencyKey: rawKey } =
    (request.data || {}) as Record<string, any>;

  const locationId = String(rawLoc || operator.assignedLocationId).trim();
  if (!VALID_LOCATIONS.includes(locationId)) {
    throw new HttpsError('invalid-argument', 'Emplacement invalide pour la dépense.');
  }
  if (operator.role === 'boutique_lead_seller' && (operator.assignedLocationId !== locationId || locationId === 'depot_principal')) {
    throw new HttpsError('permission-denied', 'Vous ne pouvez enregistrer une dépense que pour votre boutique.');
  }
  if (operator.role === 'depot_seller' && locationId !== 'depot_principal') {
    throw new HttpsError('permission-denied', 'Vous ne pouvez enregistrer une dépense que pour le Dépôt Principal.');
  }

  const amount = Math.round(Number(rawAmount));
  const description = String(rawDesc || '').trim();
  const category = String(rawCat || 'DIVERS').trim().toUpperCase();
  if (!Number.isFinite(amount) || amount <= 0 || description.length < 3) {
    throw new HttpsError('invalid-argument', 'Montant (> 0) et description (>= 3 caractères) obligatoires.');
  }

  const cleanKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  const deterministicId = cleanKey
    ? `exp_${crypto.createHash('sha256').update(`${operator.uid}:${cleanKey}`).digest('hex').slice(0, 24)}`
    : null;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (deterministicId) {
    const existingSnap = await db.doc(`expenses/${deterministicId}`).get();
    if (existingSnap.exists) {
      return { expense: existingSnap.data(), idempotentReplay: true };
    }
  }

  // Détection de doublon accidentel dans les 5 dernières minutes
  const recentSnap = await db
    .collection('expenses')
    .where('locationId', '==', locationId)
    .where('createdAtMillis', '>=', nowMs - 5 * 60 * 1000)
    .get();
  const normDesc = description.toLowerCase().replace(/\s+/g, ' ');
  for (const d of recentSnap.docs) {
    const e = d.data();
    if (
      e.category === category &&
      Math.round(Number(e.amount || 0)) === amount &&
      e.recordedBy === operator.uid &&
      String(e.description || '').trim().toLowerCase().replace(/\s+/g, ' ') === normDesc
    ) {
      throw new HttpsError('already-exists', `Doublon détecté : dépense identique (${e.reference}) enregistrée il y a moins de 5 minutes.`);
    }
  }

  const counterRef = db.doc('counters/expenses');
  const expRef = deterministicId ? db.doc(`expenses/${deterministicId}`) : db.collection('expenses').doc();
  const expenseDoc = await db.runTransaction(async (tx) => {
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const year = new Intl.DateTimeFormat('en-CA', { year: 'numeric', timeZone: 'Africa/Abidjan' }).format(new Date(nowMs));
    const reference = `DEP-${year}-${String(nextSeq).padStart(5, '0')}`;

    const docPayload = {
      id: expRef.id,
      reference,
      locationId,
      category,
      amount,
      description,
      receiptRef: String(rawReceipt || '').trim(),
      paymentMethod: String(rawMethod || 'ESPECES').trim().toUpperCase(),
      recordedBy: operator.uid,
      recordedByName: operator.displayName,
      recordedByMatricule: operator.matricule,
      createdAt: nowIso,
      createdAtMillis: nowMs,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(expRef, docPayload);
    return docPayload;
  });

  await writeAuditLog('EXPENSE_CREATED', `expenses/${expenseDoc.id}`, { reference: expenseDoc.reference, amount, category }, operator, locationId);
  return { expense: expenseDoc, idempotentReplay: false };
});

export const validateInventorySession = onCall({ region: 'europe-west1' }, async (request) => {
  const operator = await verifyActiveStaff(request);
  const { locationId, lines, notes } = (request.data || {}) as Record<string, any>;
  if (!VALID_LOCATIONS.includes(locationId)) {
    throw new HttpsError('invalid-argument', 'Emplacement d’inventaire invalide.');
  }
  if (operator.role === 'depot_seller') {
    throw new HttpsError('permission-denied', 'Un Vendeur du dépôt ne peut pas valider un inventaire.');
  }
  if (operator.role === 'boutique_lead_seller' && operator.assignedLocationId !== locationId) {
    throw new HttpsError('permission-denied', 'Vous ne pouvez valider un inventaire que pour votre boutique.');
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new HttpsError('invalid-argument', 'Aucune ligne d’inventaire fournie.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const sessionDoc = await db.runTransaction(async (tx) => {
    const counterRef = db.doc('counters/inventories');
    const cSnap = await tx.get(counterRef);
    const nextSeq = (cSnap.exists ? Number(cSnap.data()?.lastSequence || 0) : 0) + 1;
    const year = new Intl.DateTimeFormat('en-CA', { year: 'numeric', timeZone: 'Africa/Abidjan' }).format(new Date(nowMs));
    const sessionNumber = `INV-${year}-${String(nextSeq).padStart(5, '0')}`;

    const prodSnaps = await Promise.all(lines.map((l: any) => tx.get(db.doc(`products/${l.productId}`))));
    const stockSnaps = await Promise.all(lines.map((l: any) => tx.get(db.doc(`stocks/${locationId}_${l.productId}`))));

    const invItems: any[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const phys = Math.floor(Number(l.physicalStock));
      if (!Number.isFinite(phys) || phys < 0) {
        throw new HttpsError('invalid-argument', `Stock physique invalide pour ${l.productId}.`);
      }
      const pSnap = prodSnaps[i];
      const sSnap = stockSnaps[i];
      if (!pSnap.exists) throw new HttpsError('not-found', `Article introuvable (${l.productId}).`);
      const prod = pSnap.data()!;
      const prevCur = sSnap.exists ? Number(sSnap.data()?.currentStock || 0) : 0;
      const resv = sSnap.exists ? Number(sSnap.data()?.reservedStock || 0) : 0;
      if (phys < resv) {
        throw new HttpsError('failed-precondition', `Stock physique (${phys}) inférieur au stock réservé (${resv}) pour ${prod.name}.`);
      }
      const variance = phys - prevCur;
      if (variance !== 0 && String(l.reason || '').trim().length < 3) {
        throw new HttpsError('invalid-argument', `Motif obligatoire (>= 3 caractères) pour l’écart sur ${prod.name}.`);
      }

      tx.set(db.doc(`stocks/${locationId}_${l.productId}`), {
        id: `${locationId}_${l.productId}`,
        locationId,
        productId: l.productId,
        productReference: prod.reference,
        productName: prod.name,
        currentStock: phys,
        reservedStock: resv,
        availableStock: phys - resv,
        updatedAt: nowIso,
      });

      if (variance !== 0) {
        const mRef = db.collection('stock_movements').doc();
        tx.set(mRef, {
          id: mRef.id,
          movementType: 'AJUSTEMENT',
          locationId,
          productId: l.productId,
          productReference: prod.reference,
          productName: prod.name,
          quantity: variance,
          previousStock: prevCur,
          newStock: phys,
          referenceDocumentId: sessionNumber,
          operatorId: operator.uid,
          operatorName: operator.displayName,
          operatorMatricule: operator.matricule,
          reason: `Inventaire ${sessionNumber} : ${String(l.reason || '').trim()}`,
          createdAt: nowIso,
          createdAtMillis: nowMs,
        });
      }

      invItems.push({
        productId: l.productId,
        productReference: prod.reference,
        productName: prod.name,
        theoreticalStock: prevCur,
        physicalStock: phys,
        variance,
        reason: String(l.reason || '').trim(),
      });
    }

    const invRef = db.collection('inventories').doc();
    const docPayload = {
      id: invRef.id,
      sessionNumber,
      locationId,
      status: 'VALIDE',
      conductedBy: operator.uid,
      conductedByName: operator.displayName,
      conductedByMatricule: operator.matricule,
      items: invItems,
      notes: String(notes || '').trim(),
      createdAt: nowIso,
      createdAtMillis: nowMs,
    };

    tx.set(counterRef, { lastSequence: nextSeq, updatedAt: nowIso }, { merge: true });
    tx.set(invRef, docPayload);
    return docPayload;
  });

  await writeAuditLog('INVENTORY_VALIDATED', `inventories/${sessionDoc.id}`, { sessionNumber: sessionDoc.sessionNumber, itemsCount: sessionDoc.items.length }, operator, locationId);
  return { session: sessionDoc };
});


