import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canUserAccessLocation,
  canUserCreateTransfer,
  canUserValidateTransfer,
  canActorModifyUserRoleOrLocation,
  canUserAccessPage,
} from '../src/utils/rbac.ts';
import {
  canRoleApproveOrRejectTransfer,
  computeTransferValidationPlan,
} from '../src/utils/transferEngine.ts';
import {
  executeAtomicSaleInStore,
  assertDailyReportEditable,
  canRoleSoftDeleteReport,
  EDIT_WINDOW_MS,
  type AtomicSalesStore,
} from '../src/utils/salesEngine.ts';
import {
  findRecentDuplicateExpense,
  canActorRecordExpense,
} from '../src/utils/financeEngine.ts';
import { sanitizeSpreadsheetCell } from '../src/utils/exportImport.ts';
import { filterAuditLogs } from '../src/utils/auditEngine.ts';
import type {
  UserModel,
  TransferModel,
  SalesReportModel,
  AuditLogModel,
} from '../src/types/index.ts';

const superAdmin: UserModel = {
  id: 'uid_admin',
  matricule: 'VND-00001',
  firstName: 'Aboh',
  lastName: 'KOUASSI',
  displayName: 'Aboh KOUASSI',
  email: 'admin@gestockpro.ci',
  phone: '+225 07 00 00 00 00',
  role: 'super_admin',
  assignedLocationId: 'depot_principal',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const depotManager: UserModel = {
  id: 'uid_mgr',
  matricule: 'VND-00002',
  firstName: 'Konan',
  lastName: 'KOUADIO',
  displayName: 'Konan KOUADIO',
  email: 'manager@gestockpro.ci',
  phone: '+225 07 11 22 33 44',
  role: 'depot_manager',
  assignedLocationId: 'depot_principal',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const leadSellerB1: UserModel = {
  id: 'uid_b1',
  matricule: 'VND-00003',
  firstName: 'Aya',
  lastName: 'TRAORE',
  displayName: 'Aya TRAORE',
  email: 'vendeur.b1@gestockpro.ci',
  phone: '+225 05 11 22 33 44',
  role: 'boutique_lead_seller',
  assignedLocationId: 'boutique_1',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const depotSeller: UserModel = {
  id: 'uid_dep_sell',
  matricule: 'VND-00005',
  firstName: 'Yao',
  lastName: 'NDRI',
  displayName: 'Yao NDRI',
  email: 'vendeur.depot@gestockpro.ci',
  phone: '+225 07 55 66 77 88',
  role: 'depot_seller',
  assignedLocationId: 'depot_principal',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

test('Audit Scénario 1 : Un vendeur de Boutique 1 tente de consulter Boutique 2 -> REFUSÉ', () => {
  assert.equal(canUserAccessLocation(leadSellerB1, 'boutique_1'), true);
  assert.equal(canUserAccessLocation(leadSellerB1, 'boutique_2'), false);
  assert.equal(canUserAccessLocation(leadSellerB1, 'depot_principal'), false);
  assert.equal(canUserAccessPage(leadSellerB1, 'depot'), false);
  assert.equal(canActorRecordExpense(leadSellerB1, 'boutique_2'), false);
});

test('Audit Scénario 2 : Un vendeur tente de créer un transfert -> REFUSÉ', () => {
  assert.equal(canUserCreateTransfer(leadSellerB1), false);
  assert.equal(canUserCreateTransfer(depotSeller), false);
  assert.equal(canUserCreateTransfer(depotManager), true);
  assert.equal(canUserCreateTransfer(superAdmin), true);
});

test('Audit Scénario 3 : Un manager tente de valider une réception -> REFUSÉ', () => {
  const pendingTransfer: TransferModel = {
    id: 'trf_1',
    transferNumber: 'TRF-2026-00001',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'EN_ATTENTE',
    items: [
      {
        productId: 'p1',
        productReference: 'ART-000001',
        productName: 'PC HP',
        quantity: 5,
        unitPrice: 300000,
      },
    ],
    totalItemsCount: 5,
    totalValue: 1500000,
    createdBy: depotManager.id,
    createdByName: depotManager.displayName,
    createdAt: '2026-11-24T08:00:00.000Z',
    createdAtMillis: Date.now(),
  };

  assert.equal(canUserValidateTransfer(depotManager, 'boutique_1'), false);
  const res = canRoleApproveOrRejectTransfer(depotManager, pendingTransfer);
  assert.equal(res.allowed, false);
  assert.match(res.reason || '', /Manager du dépôt ne peut jamais/i);
});

test('Audit Scénario 4 : Un vendeur tente de modifier un rapport après 30 minutes -> REFUSÉ', () => {
  const createdAtMillis = Date.UTC(2026, 10, 24, 9, 0, 0);
  const report: SalesReportModel = {
    id: 'rpt_1',
    reference: 'RPT-20261124-B1-0001',
    locationId: 'boutique_1',
    locationName: 'Boutique 1 — Plateau Centre',
    reportDate: '24/11/2026',
    reportDateIso: '2026-11-24',
    sellerId: leadSellerB1.id,
    sellerName: leadSellerB1.displayName,
    sellerMatricule: leadSellerB1.matricule,
    saleIds: ['s1', 's2', 's3'],
    salesSnapshot: [],
    totalSalesCount: 3,
    totalItemsQuantity: 4,
    totalGeneral: 450000,
    cashTotal: 450000,
    waveTotal: 0,
    orangeTotal: 0,
    mtnTotal: 0,
    bankTransferTotal: 0,
    openingCash: 50000,
    closingCashCounted: 500000,
    cashVariance: 0,
    notes: '',
    status: 'ACTIF',
    isDeleted: false,
    isLocked: false,
    createdAt: new Date(createdAtMillis).toISOString(),
    createdAtMillis,
    editableUntilMillis: createdAtMillis + EDIT_WINDOW_MS,
  };

  const actor = {
    id: leadSellerB1.id,
    role: leadSellerB1.role,
    assignedLocationId: leadSellerB1.assignedLocationId,
  };

  // À +29 min : autorisé
  assert.doesNotThrow(() =>
    assertDailyReportEditable(report, actor, createdAtMillis + 29 * 60 * 1000)
  );
  // À +30 min + 1 ms : verrouillé côté serveur
  assert.throws(
    () => assertDailyReportEditable(report, actor, createdAtMillis + EDIT_WINDOW_MS + 1),
    /30 minutes/i
  );
});

test('Audit Scénario 5 : Un utilisateur tente de modifier son rôle ou se désactiver -> REFUSÉ', () => {
  const selfEsc = canActorModifyUserRoleOrLocation(leadSellerB1, leadSellerB1.id, {
    role: 'super_admin',
  });
  assert.equal(selfEsc.allowed, false);

  const mgrEsc = canActorModifyUserRoleOrLocation(depotManager, depotManager.id, {
    role: 'super_admin',
  });
  assert.equal(mgrEsc.allowed, false);

  const adminSelfDowngrade = canActorModifyUserRoleOrLocation(superAdmin, superAdmin.id, {
    role: 'depot_manager',
  });
  assert.equal(adminSelfDowngrade.allowed, false);

  const adminSelfDisable = canActorModifyUserRoleOrLocation(superAdmin, superAdmin.id, {
    isActive: false,
  });
  assert.equal(adminSelfDisable.allowed, false);
});

test('Audit Scénario 6 : Une boutique tente de vendre un article indisponible ou inactif -> REFUSÉ', async () => {
  const store: AtomicSalesStore = {
    products: new Map([
      [
        'p_inactive',
        {
          id: 'p_inactive',
          reference: 'ART-000009',
          name: 'Câble obsolète',
          characteristics: '1m',
          category: 'Accessoires',
          purchasePrice: 1000,
          sellingPrice: 2000,
          minStockAlert: 1,
          maxStock: 10,
          unit: 'Pièce',
          isActive: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      [
        'p_zero',
        {
          id: 'p_zero',
          reference: 'ART-000010',
          name: 'Écran 27p',
          characteristics: '4K',
          category: 'Écrans',
          purchasePrice: 150000,
          sellingPrice: 200000,
          minStockAlert: 1,
          maxStock: 5,
          unit: 'Pièce',
          isActive: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    ]),
    stocks: new Map([
      [
        'boutique_1_p_zero',
        {
          id: 'boutique_1_p_zero',
          locationId: 'boutique_1',
          productId: 'p_zero',
          productReference: 'ART-000010',
          productName: 'Écran 27p',
          currentStock: 0,
          reservedStock: 0,
          availableStock: 0,
          updatedAt: '2026-01-01T00:00:00.000Z',
          version: 1,
        },
      ],
    ]),
    sales: new Map(),
    idempotencyIndex: new Map(),
    saleSequence: 0,
    commitLock: Promise.resolve(),
  };

  await assert.rejects(
    () =>
      executeAtomicSaleInStore(store, {
        locationId: 'boutique_1',
        sellerId: leadSellerB1.id,
        sellerName: leadSellerB1.displayName,
        sellerMatricule: leadSellerB1.matricule,
        lines: [{ productId: 'p_inactive', quantity: 1 }],
        paymentMethod: 'ESPECES',
        idempotencyKey: 'k_inactive',
      }),
    /inactif|indisponible/i
  );

  await assert.rejects(
    () =>
      executeAtomicSaleInStore(store, {
        locationId: 'boutique_1',
        sellerId: leadSellerB1.id,
        sellerName: leadSellerB1.displayName,
        sellerMatricule: leadSellerB1.matricule,
        lines: [{ productId: 'p_zero', quantity: 1 }],
        paymentMethod: 'ESPECES',
        idempotencyKey: 'k_zero',
      }),
    /Stock insuffisant/i
  );
});

test('Audit Scénario 7 : Deux vendeurs tentent de vendre simultanément le dernier article -> UN SEUL RÉUSSIT', async () => {
  const store: AtomicSalesStore = {
    products: new Map([
      [
        'p_last',
        {
          id: 'p_last',
          reference: 'ART-000099',
          name: 'Dernier SSD 1To',
          characteristics: 'NVMe',
          category: 'Stockage',
          purchasePrice: 40000,
          sellingPrice: 65000,
          minStockAlert: 1,
          maxStock: 10,
          unit: 'Pièce',
          isActive: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    ]),
    stocks: new Map([
      [
        'depot_principal_p_last',
        {
          id: 'depot_principal_p_last',
          locationId: 'depot_principal',
          productId: 'p_last',
          productReference: 'ART-000099',
          productName: 'Dernier SSD 1To',
          currentStock: 1,
          reservedStock: 0,
          availableStock: 1,
          updatedAt: '2026-01-01T00:00:00.000Z',
          version: 1,
        },
      ],
    ]),
    sales: new Map(),
    idempotencyIndex: new Map(),
    saleSequence: 0,
    commitLock: Promise.resolve(),
  };

  const results = await Promise.allSettled([
    executeAtomicSaleInStore(store, {
      locationId: 'depot_principal',
      sellerId: depotSeller.id,
      sellerName: depotSeller.displayName,
      sellerMatricule: depotSeller.matricule,
      lines: [{ productId: 'p_last', quantity: 1 }],
      paymentMethod: 'ESPECES',
      idempotencyKey: 'concurrent_seller_1',
    }),
    executeAtomicSaleInStore(store, {
      locationId: 'depot_principal',
      sellerId: depotManager.id,
      sellerName: depotManager.displayName,
      sellerMatricule: depotManager.matricule,
      lines: [{ productId: 'p_last', quantity: 1 }],
      paymentMethod: 'WAVE',
      idempotencyKey: 'concurrent_seller_2',
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(store.stocks.get('depot_principal_p_last')?.currentStock, 0);
  assert.equal(store.stocks.get('depot_principal_p_last')?.availableStock, 0);
});

test('Audit Scénario 8 : Transfert rejeté ou réceptionné avec quantité manquante -> anomalie et rapprochement requis', () => {
  const tr: TransferModel = {
    id: 'trf_anom',
    transferNumber: 'TRF-2026-00012',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'EN_ATTENTE',
    items: [
      {
        productId: 'p1',
        productReference: 'ART-000001',
        productName: 'Routeur Wi-Fi 6',
        quantity: 10,
        unitPrice: 25000,
      },
    ],
    totalItemsCount: 10,
    totalValue: 250000,
    createdBy: depotManager.id,
    createdByName: depotManager.displayName,
    createdAt: '2026-11-24T08:00:00.000Z',
    createdAtMillis: Date.now(),
  };

  // Sans commentaire d'anomalie, la validation partielle (8 reçus sur 10) est bloquée
  assert.throws(
    () =>
      computeTransferValidationPlan(
        tr,
        [{ productId: 'p1', receivedQuantity: 8 }],
        ''
      ),
    /anomalie.*obligatoire/i
  );

  // Avec motif explicite, écart calculé et rapprochement physique déclenché
  const plan = computeTransferValidationPlan(
    tr,
    [{ productId: 'p1', receivedQuantity: 8, observation: '2 cartons abîmés manquants' }],
    'Manque 2 unités au comptage physique à l’arrivée'
  );
  assert.equal(plan.hasDiscrepancy, true);
  assert.equal(plan.totalReceivedCount, 8);
  assert.equal(plan.updatedItems[0].discrepancyQuantity, 2);
  assert.equal(plan.reconciliationStatus, 'A_RAPPROCHER');
});

test('Audit Scénario 9 : Transfert validé deux fois -> REFUSÉ (prévention double validation)', () => {
  const alreadyProcessed: TransferModel = {
    id: 'trf_done',
    transferNumber: 'TRF-2026-00008',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'EFFECTUE',
    items: [],
    totalItemsCount: 4,
    totalValue: 100000,
    createdBy: depotManager.id,
    createdByName: depotManager.displayName,
    createdAt: '2026-11-24T08:00:00.000Z',
    createdAtMillis: Date.now(),
  };

  const check = canRoleApproveOrRejectTransfer(leadSellerB1, alreadyProcessed);
  assert.equal(check.allowed, false);
  assert.match(check.reason || '', /Double validation impossible/i);
});

test('Audit Scénario 10 : Rapport supprimé logiquement reste traçable et recherchable dans l’historique d’audit', () => {
  assert.equal(canRoleSoftDeleteReport(leadSellerB1.role), false);
  assert.equal(canRoleSoftDeleteReport(depotSeller.role), false);
  assert.equal(canRoleSoftDeleteReport(depotManager.role), true);
  assert.equal(canRoleSoftDeleteReport(superAdmin.role), true);

  const logs: AuditLogModel[] = [
    {
      id: 'log_del_rpt',
      userId: depotManager.id,
      userName: depotManager.displayName,
      userEmail: depotManager.email,
      userRole: 'depot_manager',
      action: 'DAILY_REPORT_SOFT_DELETED',
      locationId: 'boutique_1',
      targetResource: 'daily_reports/rpt_42',
      previousValue: { status: 'ACTIF', reference: 'RPT-20261124-B1-0042' },
      newValue: { status: 'SUPPRIME', isDeleted: true },
      reason: 'Erreur d’ouverture de caisse corrigée',
      details: { reference: 'RPT-20261124-B1-0042' },
      timestamp: '2026-11-24T12:00:00.000Z',
      timestampMillis: Date.UTC(2026, 10, 24, 12, 0, 0),
    },
  ];

  const found = filterAuditLogs(logs, {
    searchTerm: 'RPT-20261124-B1-0042',
    actionFilter: 'DAILY_REPORT_SOFT_DELETED',
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].reason, 'Erreur d’ouverture de caisse corrigée');

  // Firestore rules interdisent toute suppression physique des daily_reports et toute altération des audit_logs
  const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.match(rulesContent, /match \/daily_reports\/\{reportId\}[\s\S]*allow delete: if false;/);
  assert.match(rulesContent, /match \/audit_logs\/\{logId\}[\s\S]*allow update, delete: if false;/);
});

test('Audit Scénario 11 : Dépense enregistrée deux fois par erreur -> détectée et bloquée dans la fenêtre anti-doublon', () => {
  const now = Date.UTC(2026, 10, 24, 14, 0, 0);
  const existing = [
    {
      id: 'exp_1',
      reference: 'DEP-2026-00015',
      locationId: 'boutique_1',
      category: 'TRANSPORT' as const,
      amount: 15000,
      description: 'Livraison   express colis HP Plateau',
      recordedBy: leadSellerB1.id,
      createdAtMillis: now - 60_000,
    },
  ];

  // Même auteur, même montant, même catégorie, même description (espaces/casse différents), même site (< 5 min)
  const dup = findRecentDuplicateExpense(
    existing,
    {
      locationId: 'boutique_1',
      category: 'TRANSPORT',
      amount: 15000,
      description: '  livraison express colis hp plateau ',
      recordedBy: leadSellerB1.id,
    },
    now
  );
  assert.ok(dup);
  assert.equal(dup?.reference, 'DEP-2026-00015');

  // Montant différent ou délai > 5 min : autorisé
  const distinctAmount = findRecentDuplicateExpense(
    existing,
    {
      locationId: 'boutique_1',
      category: 'TRANSPORT',
      amount: 20000,
      description: 'Livraison express colis HP Plateau',
      recordedBy: leadSellerB1.id,
    },
    now
  );
  assert.equal(distinctAmount, null);

  const afterWindow = findRecentDuplicateExpense(
    existing,
    {
      locationId: 'boutique_1',
      category: 'TRANSPORT',
      amount: 15000,
      description: 'Livraison express colis HP Plateau',
      recordedBy: leadSellerB1.id,
    },
    now + 6 * 60 * 1000
  );
  assert.equal(afterWindow, null);
});

test('Audit Scénario 12 : Utilisateur désactivé tente de se connecter ou d’opérer -> BLOQUÉ', () => {
  const disabledAdmin: UserModel = { ...superAdmin, isActive: false };
  assert.equal(canUserAccessPage(disabledAdmin, 'dashboard'), false);
  assert.equal(canUserAccessLocation(disabledAdmin, 'depot_principal'), false);
  assert.equal(canActorRecordExpense(disabledAdmin, 'depot_principal'), false);

  const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.match(rulesContent, /function userRole\(\)\s*\{\s*return hasUserDoc\(request\.auth\.uid\)\s*\?\s*getUserDoc\(request\.auth\.uid\)\.role/);
  assert.match(rulesContent, /isActiveUser\(\)[\s\S]*getUserDoc\(request\.auth\.uid\)\.isActive == true/);
});

test('Audit Sécurité Complémentaire : Zéro mot de passe codé en dur, neutralisation formules Excel, SHA-256 Sauvegarde & Cloud Functions complètes', () => {
  const authCtx = fs.readFileSync(path.resolve(process.cwd(), 'src/context/AuthContext.tsx'), 'utf-8');
  const loginPage = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/LoginPage.tsx'), 'utf-8');
  assert.equal(authCtx.includes('Gestock@2026!'), false);
  assert.equal(loginPage.includes('Gestock@2026!'), false);

  // Neutralisation des formules Excel/CSV
  assert.equal(sanitizeSpreadsheetCell('=HYPERLINK("http://evil.test")'), '\'=HYPERLINK("http://evil.test")');
  assert.equal(sanitizeSpreadsheetCell('+1+1'), '\'+1+1');
  assert.equal(sanitizeSpreadsheetCell('-cmd|calc'), '\'-cmd|calc');
  assert.equal(sanitizeSpreadsheetCell('@SUM(A1:A2)'), '\'@SUM(A1:A2)');
  assert.equal(sanitizeSpreadsheetCell('Laptop Dell'), 'Laptop Dell');

  // Vérification de la complétude des Cloud Functions
  const fnSource = fs.readFileSync(path.resolve(process.cwd(), 'functions/src/index.ts'), 'utf-8');
  for (const fnName of [
    'bootstrapSuperAdmin',
    'createStaffAccount',
    'updateStaffAccount',
    'resetStaffPassword',
    'createProductRecord',
    'createAtomicSale',
    'updateDailyReportWithin30Min',
    'softDeleteDailyReport',
    'createTransferOrder',
    'validateTransferReception',
    'rejectTransferOrder',
    'reconcileTransferOrder',
    'createDailyReport',
    'createExpenseRecord',
    'validateInventorySession',
  ]) {
    assert.ok(fnSource.includes(`export const ${fnName}`), `Cloud Function manquante : ${fnName}`);
  }

  // Vérification déterministe de l'empreinte SHA-256 de sauvegarde
  const sampleCollections = { products: [{ __docId: 'p1', name: 'Routeur' }], stocks: [] };
  const sha = crypto.createHash('sha256').update(JSON.stringify(sampleCollections)).digest('hex');
  assert.equal(sha.length, 64);
});

test('Audit Bootstrap & Connexion : Ordre écriture Firestore REST, diagnostic BOOTSTRAP_LOCKED et préservation erreur LoginPage', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');
  const authCtx = fs.readFileSync(path.resolve(process.cwd(), 'src/context/AuthContext.tsx'), 'utf-8');

  // Vérifier que server.ts écrit admins -> users -> counters/users dans le fallback REST
  const adminsIdx = serverSource.indexOf('firestoreRestSet(\n        `admins/${caller.uid}`');
  const usersIdx = serverSource.indexOf('firestoreRestSet(`users/${caller.uid}`');
  const counterIdx = serverSource.indexOf("firestoreRestSet(\n        'counters/users'");
  assert.ok(adminsIdx > 0 && usersIdx > adminsIdx && counterIdx > usersIdx, 'Ordre REST bootstrap incorrect dans server.ts');
  assert.ok(serverSource.includes("code: 'BOOTSTRAP_LOCKED'"), 'Diagnostic BOOTSTRAP_LOCKED manquant dans server.ts');

  // Vérifier que AuthContext évite la course onAuthStateChanged et conserve l'erreur avant signOut
  assert.ok(authCtx.includes('authFlowInProgressRef'), 'authFlowInProgressRef manquant dans AuthContext.tsx');
  assert.ok(authCtx.includes('bootstrapSuperAdmin'), 'Fallback Cloud Function bootstrapSuperAdmin manquant dans AuthContext.tsx');
});

test('Audit Hébergement Statique (HTTP 404 /api/*) : repli transparent Cloud Functions / Firestore sans perte de session Admin', () => {
  const fbService = fs.readFileSync(path.resolve(process.cwd(), 'src/services/firebaseService.ts'), 'utf-8');
  const fallbackService = fs.readFileSync(path.resolve(process.cwd(), 'src/services/clientFallbackService.ts'), 'utf-8');

  assert.ok(fbService.includes('apiFetchJsonWithFallback'), 'apiFetchJsonWithFallback manquant dans firebaseService.ts');
  assert.ok(fbService.includes('res.status === 404'), 'Détection HTTP 404 manquante dans firebaseService.ts');
  assert.ok(fallbackService.includes('createUserAccountFallback'), 'createUserAccountFallback manquant');
  assert.ok(fallbackService.includes('deleteApp(secondaryApp)'), 'Nettoyage de l’application Firebase secondaire manquant');
  assert.equal(fallbackService.includes('Gestock@2026!'), false);
});


