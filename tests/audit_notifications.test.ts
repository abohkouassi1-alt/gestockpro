import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AUDIT_ACTION_META,
  NOTIFICATION_TYPE_META,
  buildAuditLogPayload,
  computeObjectDiff,
  detectStockAlertNotification,
  filterAuditLogs,
  filterNotifications,
  getAuditActionMeta,
  getNotificationTargetPage,
} from '../src/utils/auditEngine.ts';
import type { AppNotificationModel, AuditLogModel, ProductModel } from '../src/types/index.ts';

const sampleProduct: ProductModel = {
  id: 'prod_pc_01',
  reference: 'ART-000001',
  name: 'HP ProBook 450 G10',
  characteristics: 'Core i7, 16 Go RAM',
  category: 'Informatique',
  unit: 'Pièce',
  purchasePrice: 450000,
  sellingPrice: 600000,
  minStockAlert: 4,
  maxStock: 10,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

test('AUDIT_ACTION_META couvre les 14 opérations sensibles obligatoires', () => {
  const requiredActions = [
    'PRODUCT_CREATED',
    'PRODUCT_UPDATED',
    'USER_CREATED',
    'USER_DEACTIVATED',
    'SALE_CREATED',
    'DAILY_REPORT_UPDATED',
    'DAILY_REPORT_SOFT_DELETED',
    'TRANSFER_CREATED',
    'TRANSFER_VALIDATED',
    'TRANSFER_REJECTED',
    'EXPENSE_CREATED',
    'INVENTORY_VALIDATED',
    'STOCK_ADJUSTED',
    'PASSWORD_RESET',
    'PASSWORD_CHANGED',
  ];

  for (const action of requiredActions) {
    assert.ok(AUDIT_ACTION_META[action], `Action manquante dans AUDIT_ACTION_META : ${action}`);
    const meta = getAuditActionMeta(action);
    assert.equal(meta.code, action);
    assert.ok(meta.label.length > 3);
  }
});

test('NOTIFICATION_TYPE_META couvre les 7 déclencheurs obligatoires et leurs pages cibles', () => {
  const requiredTypes = [
    'TRANSFER_PENDING',
    'TRANSFER_REJECTED',
    'TRANSFER_RECEIVED',
    'STOCK_LOW',
    'STOCK_OUT',
    'EXPENSE_CREATED',
    'DAILY_REPORT_AVAILABLE',
  ] as const;

  for (const type of requiredTypes) {
    assert.ok(NOTIFICATION_TYPE_META[type], `Type de notification manquant : ${type}`);
  }

  assert.equal(getNotificationTargetPage({ type: 'TRANSFER_PENDING' }), 'transferts');
  assert.equal(getNotificationTargetPage({ type: 'TRANSFER_REJECTED' }), 'transferts');
  assert.equal(getNotificationTargetPage({ type: 'TRANSFER_RECEIVED' }), 'transferts');
  assert.equal(getNotificationTargetPage({ type: 'STOCK_LOW' }), 'alertes');
  assert.equal(getNotificationTargetPage({ type: 'STOCK_OUT' }), 'alertes');
  assert.equal(getNotificationTargetPage({ type: 'EXPENSE_CREATED' }), 'depenses');
  assert.equal(getNotificationTargetPage({ type: 'DAILY_REPORT_AVAILABLE' }), 'rapports');
});

test('buildAuditLogPayload structure tous les champs obligatoires avec horodatage serveur', () => {
  const ts = Date.UTC(2026, 4, 15, 10, 30, 0);
  const payload = buildAuditLogPayload({
    id: 'log_001',
    action: 'USER_DEACTIVATED',
    targetResource: 'users/uid_vendeur_1',
    operator: {
      uid: 'uid_admin',
      name: 'KOUAME Jean',
      email: 'admin@gestockpro.ci',
      role: 'super_admin',
      matricule: 'VND-00001',
    },
    locationId: 'boutique_1',
    previousValue: { isActive: true },
    newValue: { isActive: false },
    reason: 'Suspension disciplinaire',
    details: { matricule: 'VND-00004' },
    nowMs: ts,
  });

  assert.equal(payload.userId, 'uid_admin');
  assert.equal(payload.userName, 'KOUAME Jean');
  assert.equal(payload.userRole, 'super_admin');
  assert.equal(payload.userMatricule, 'VND-00001');
  assert.equal(payload.action, 'USER_DEACTIVATED');
  assert.equal(payload.locationId, 'boutique_1');
  assert.match(payload.locationName || '', /Boutique 1/);
  assert.deepEqual(payload.previousValue, { isActive: true });
  assert.deepEqual(payload.newValue, { isActive: false });
  assert.equal(payload.reason, 'Suspension disciplinaire');
  assert.equal(payload.timestampMillis, ts);
  assert.equal(payload.timestamp, new Date(ts).toISOString());
});

test('computeObjectDiff capture uniquement les champs modifiés', () => {
  const diff = computeObjectDiff(
    { name: 'Clavier Logitech', sellingPrice: 15000, category: 'Accessoires' },
    { name: 'Clavier Logitech Pro', sellingPrice: 15000, category: 'Accessoires' },
    ['name', 'sellingPrice', 'category']
  );
  assert.deepEqual(diff.previousValue, { name: 'Clavier Logitech' });
  assert.deepEqual(diff.newValue, { name: 'Clavier Logitech Pro' });

  const noDiff = computeObjectDiff(
    { name: 'Clavier', sellingPrice: 15000 },
    { name: 'Clavier', sellingPrice: 15000 },
    ['name', 'sellingPrice']
  );
  assert.equal(noDiff.previousValue, null);
  assert.equal(noDiff.newValue, null);
});

test('detectStockAlertNotification déclenche STOCK_OUT et STOCK_LOW sans doublon lors de réapprovisionnement', () => {
  // Passage vers rupture (3 -> 0) => STOCK_OUT
  const rupture = detectStockAlertNotification({
    product: sampleProduct,
    locationId: 'boutique_1',
    previousStock: 3,
    newStock: 0,
  });
  assert.ok(rupture);
  assert.equal(rupture.type, 'STOCK_OUT');
  assert.equal(rupture.targetPage, 'alertes');
  assert.equal(rupture.targetLocationId, 'boutique_1');

  // Passage normal -> sous minimum (8 -> 3, min=4, max=10) => STOCK_LOW
  const low = detectStockAlertNotification({
    product: sampleProduct,
    locationId: 'boutique_2',
    previousStock: 8,
    newStock: 3,
  });
  assert.ok(low);
  assert.equal(low.type, 'STOCK_LOW');
  assert.equal(low.targetLocationId, 'boutique_2');

  // Réapprovisionnement (0 -> 3 ou 2 -> 9) => aucune alerte générée
  const restockStillLow = detectStockAlertNotification({
    product: sampleProduct,
    locationId: 'boutique_1',
    previousStock: 0,
    newStock: 3,
  });
  assert.equal(restockStillLow, null);

  const restockNormal = detectStockAlertNotification({
    product: sampleProduct,
    locationId: 'depot_principal',
    previousStock: 2,
    newStock: 9,
  });
  assert.equal(restockNormal, null);
});

test('filterAuditLogs et filterNotifications filtrent correctement multi-critères', () => {
  const logs: AuditLogModel[] = [
    buildAuditLogPayload({
      id: 'l1',
      action: 'SALE_CREATED',
      targetResource: 'sales/s1',
      operator: { uid: 'u1', name: 'Awa DIALLO', email: 'awa@gestock.ci', role: 'boutique_lead_seller', matricule: 'VND-00003' },
      locationId: 'boutique_1',
      newValue: { invoiceNumber: 'FAC-B1-0001' },
      nowMs: Date.UTC(2026, 4, 10, 12, 0, 0),
    }),
    buildAuditLogPayload({
      id: 'l2',
      action: 'DAILY_REPORT_SOFT_DELETED',
      targetResource: 'daily_reports/r1',
      operator: { uid: 'u2', name: 'Manager Dépôt', email: 'mgr@gestock.ci', role: 'depot_manager', matricule: 'VND-00002' },
      locationId: 'boutique_2',
      reason: 'Double saisie',
      nowMs: Date.UTC(2026, 4, 12, 14, 0, 0),
    }),
  ];

  assert.equal(filterAuditLogs(logs, { categoryFilter: 'RAPPORTS' }).length, 1);
  assert.equal(filterAuditLogs(logs, { locationFilter: 'boutique_1' }).length, 1);
  assert.equal(filterAuditLogs(logs, { searchTerm: 'double saisie' }).length, 1);
  assert.equal(filterAuditLogs(logs, { startDateIso: '2026-05-11', endDateIso: '2026-05-12' }).length, 1);

  const notifs: AppNotificationModel[] = [
    {
      id: 'n1',
      type: 'STOCK_OUT',
      title: 'Rupture HP ProBook',
      message: 'Stock à 0 sur Boutique 1',
      targetLocationId: 'boutique_1',
      targetRole: 'ALL',
      isRead: false,
      createdAt: '2026-05-12T10:00:00.000Z',
      createdAtMillis: Date.UTC(2026, 4, 12, 10, 0, 0),
    },
    {
      id: 'n2',
      type: 'EXPENSE_CREATED',
      title: 'Dépense DEP-2026-00001',
      message: 'Carburant',
      targetLocationId: 'depot_principal',
      targetRole: 'ALL',
      isRead: true,
      createdAt: '2026-05-12T11:00:00.000Z',
      createdAtMillis: Date.UTC(2026, 4, 12, 11, 0, 0),
    },
  ];

  assert.equal(filterNotifications(notifs, { unreadOnly: true }).length, 1);
  assert.equal(filterNotifications(notifs, { typeFilter: 'EXPENSE_CREATED' }).length, 1);
  assert.equal(filterNotifications(notifs, { locationFilter: 'boutique_1' }).length, 1);
  assert.equal(filterNotifications(notifs, { searchTerm: 'carburant' }).length, 1);
});

test('firestore.rules garantit limmuabilité stricte des journaux audit_logs', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');
  const auditMatch = rulesText.match(/match \/audit_logs\/\{logId\}\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(auditMatch, 'Bloc match /audit_logs/{logId} introuvable dans firestore.rules');
  const auditBlock = auditMatch[1];
  assert.match(auditBlock, /allow read:\s*if isManager\(\);/);
  assert.match(auditBlock, /allow update,\s*delete:\s*if false;/);
});
