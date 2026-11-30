import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EDIT_WINDOW_MS,
  formatSaleReference,
  formatDailyReportReference,
  isWithinThirtyMinutes,
  getRemainingThirtyMinSeconds,
  canRoleSoftDeleteReport,
  validateAndComputeSaleLines,
  buildDailyReportSnapshot,
  assertDailyReportEditable,
  executeAtomicSaleInStore,
  type AtomicSalesStore,
} from '../src/utils/salesEngine.ts';
import type { ProductModel, StockModel } from '../src/types/index.ts';

function createFixtureStore(): AtomicSalesStore {
  const products = new Map<string, ProductModel>();
  const stocks = new Map<string, StockModel & { version: number }>();

  products.set('prod_1', {
    id: 'prod_1',
    reference: 'ART-000001',
    name: 'Laptop Pro 15',
    characteristics: '16Go RAM / SSD 512Go / Gris Sidéral',
    category: 'Informatique',
    purchasePrice: 350000,
    sellingPrice: 450000,
    minStockAlert: 3,
    maxStock: 15,
    unit: 'Pièce',
    isActive: true,
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
  });

  products.set('prod_inactive', {
    id: 'prod_inactive',
    reference: 'ART-000002',
    name: 'Ancien Chargeur USB',
    characteristics: 'Obsolète 15W',
    category: 'Accessoires',
    purchasePrice: 3000,
    sellingPrice: 5000,
    minStockAlert: 2,
    maxStock: 10,
    unit: 'Pièce',
    isActive: false,
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
  });

  // Boutique 1 : 8 unités en stock physique dont 3 réservées => 5 disponibles
  stocks.set('boutique_1_prod_1', {
    id: 'boutique_1_prod_1',
    locationId: 'boutique_1',
    productId: 'prod_1',
    productReference: 'ART-000001',
    productName: 'Laptop Pro 15',
    currentStock: 8,
    reservedStock: 3,
    availableStock: 5,
    updatedAt: '2026-11-01T09:00:00.000Z',
    version: 1,
  });

  return {
    products,
    stocks,
    sales: new Map(),
    idempotencyIndex: new Map(),
    saleSequence: 0,
    commitLock: Promise.resolve(),
  };
}

test('Références automatiques et calcul des lignes (caractéristiques, prix unitaire, total)', () => {
  assert.equal(formatSaleReference('boutique_1', 1), 'VTE-B1-000001');
  assert.equal(formatSaleReference('boutique_2', 42), 'VTE-B2-000042');
  assert.equal(formatSaleReference('depot_principal', 7), 'VTE-DEP-000007');
  assert.equal(formatDailyReportReference('2026-11-16', 'boutique_1', 3), 'RPT-20261116-B1-0003');

  const store = createFixtureStore();
  const result = validateAndComputeSaleLines(
    [
      { productId: 'prod_1', quantity: 2 },
      { productId: 'prod_1', quantity: 1 }, // Ligne dupliquée dans le panier -> cumul = 3
    ],
    store.products,
    store.stocks,
    'boutique_1',
    50000
  );

  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].productReference, 'ART-000001');
  assert.equal(result.items[0].productName, 'Laptop Pro 15');
  assert.equal(result.items[0].characteristics, '16Go RAM / SSD 512Go / Gris Sidéral');
  assert.equal(result.items[0].quantity, 3);
  assert.equal(result.items[0].unitPrice, 450000);
  assert.equal(result.items[0].total, 1350000);
  assert.equal(result.subTotal, 1350000);
  assert.equal(result.totalAmount, 1300000);
});

test('Blocage strict des quantités supérieures au stock disponible et des articles inactifs', () => {
  const store = createFixtureStore();

  // Disponible = 8 - 3 = 5. Demande = 6 -> refus strict
  assert.throws(
    () =>
      validateAndComputeSaleLines(
        [{ productId: 'prod_1', quantity: 6 }],
        store.products,
        store.stocks,
        'boutique_1'
      ),
    /Stock insuffisant.*disponible 5, demandé 6/i
  );

  // Article inactif -> refus strict
  assert.throws(
    () =>
      validateAndComputeSaleLines(
        [{ productId: 'prod_inactive', quantity: 1 }],
        store.products,
        store.stocks,
        'boutique_1'
      ),
    /inactif/i
  );
});

test('Ventes simultanées concurrentes : zéro stock négatif et refus des conflits', async () => {
  const store = createFixtureStore();
  // Disponible initial : 5 unités sur boutique_1 (current=8, reserved=3)
  // Deux vendeurs tentent chacun d'acheter 3 unités au même instant (total demandé = 6 > 5)
  const [resA, resB] = await Promise.allSettled([
    executeAtomicSaleInStore(store, {
      idempotencyKey: 'key-concurrent-seller-A',
      locationId: 'boutique_1',
      sellerId: 'u1',
      sellerName: 'Vendeur A',
      sellerMatricule: 'VND-00003',
      paymentMethod: 'ESPECES',
      lines: [{ productId: 'prod_1', quantity: 3 }],
    }),
    executeAtomicSaleInStore(store, {
      idempotencyKey: 'key-concurrent-seller-B',
      locationId: 'boutique_1',
      sellerId: 'u2',
      sellerName: 'Vendeur B',
      sellerMatricule: 'VND-00004',
      paymentMethod: 'WAVE',
      lines: [{ productId: 'prod_1', quantity: 3 }],
    }),
  ]);

  const fulfilled = [resA, resB].filter((r) => r.status === 'fulfilled');
  const rejected = [resA, resB].filter((r) => r.status === 'rejected');

  assert.equal(fulfilled.length, 1, 'Une seule des deux ventes concurrentes doit passer');
  assert.equal(rejected.length, 1, 'La seconde vente concurrente doit être rejetée');

  const finalStock = store.stocks.get('boutique_1_prod_1')!;
  assert.equal(finalStock.currentStock, 5);
  assert.equal(finalStock.availableStock, 2);
  assert.ok(finalStock.availableStock >= 0);
});

test('Double-clic / réessai réseau avec même clé d’idempotence : décrémentation unique garantie', async () => {
  const store = createFixtureStore();

  const payload = {
    idempotencyKey: 'double-click-same-tx-001',
    locationId: 'boutique_1',
    sellerId: 'u1',
    sellerName: 'Vendeur Principal',
    sellerMatricule: 'VND-00003',
    paymentMethod: 'ESPECES' as const,
    lines: [{ productId: 'prod_1', quantity: 2 }],
  };

  // 5 requêtes parallèles avec la même clé d'idempotence
  const results = await Promise.all([
    executeAtomicSaleInStore(store, payload),
    executeAtomicSaleInStore(store, payload),
    executeAtomicSaleInStore(store, payload),
    executeAtomicSaleInStore(store, payload),
    executeAtomicSaleInStore(store, payload),
  ]);

  const freshWrites = results.filter((r) => !r.idempotentReplay);
  const replays = results.filter((r) => r.idempotentReplay);

  assert.equal(freshWrites.length, 1);
  assert.equal(replays.length, 4);
  assert.equal(store.sales.size, 1);

  const invoiceNumbers = new Set(results.map((r) => r.sale.invoiceNumber));
  assert.equal(invoiceNumbers.size, 1);

  const finalStock = store.stocks.get('boutique_1_prod_1')!;
  assert.equal(finalStock.currentStock, 6, 'Le stock physique doit être décrémenté de 2 une seule fois (8 -> 6)');
  assert.equal(finalStock.availableStock, 3, 'Le stock disponible doit être 3 (5 -> 3)');
});

test('Règle serveur des 30 minutes sur les rapports journaliers', () => {
  const createdAt = 1_760_000_000_000;
  const actor = {
    id: 'seller_1',
    role: 'boutique_lead_seller' as const,
    assignedLocationId: 'boutique_1',
  };
  const report = {
    createdAtMillis: createdAt,
    isDeleted: false,
    status: 'ACTIF' as const,
    sellerId: 'seller_1',
    locationId: 'boutique_1',
  };

  // À +29m59s : modifiable
  const within = createdAt + EDIT_WINDOW_MS - 1000;
  assert.equal(isWithinThirtyMinutes(createdAt, within), true);
  assert.equal(getRemainingThirtyMinSeconds(createdAt, within), 1);
  assert.doesNotThrow(() => assertDailyReportEditable(report, actor, within));

  // À +30m01s : strictement verrouillé côté serveur
  const expired = createdAt + EDIT_WINDOW_MS + 1000;
  assert.equal(isWithinThirtyMinutes(createdAt, expired), false);
  assert.equal(getRemainingThirtyMinSeconds(createdAt, expired), 0);
  assert.throws(
    () => assertDailyReportEditable(report, actor, expired),
    /délai de 30 minutes.*expiré/i
  );
});

test('Agrégation du rapport journalier et droits de suppression logique', async () => {
  const store = createFixtureStore();
  const now = 1_760_000_000_000;

  const { sale: s1 } = await executeAtomicSaleInStore(store, {
    idempotencyKey: 'rpt-s1',
    locationId: 'boutique_1',
    sellerId: 'seller_1',
    sellerName: 'Binta TRAORÉ',
    sellerMatricule: 'VND-00003',
    paymentMethod: 'ESPECES',
    lines: [{ productId: 'prod_1', quantity: 1 }],
    nowMillis: now,
  });

  const { sale: s2 } = await executeAtomicSaleInStore(store, {
    idempotencyKey: 'rpt-s2',
    locationId: 'boutique_1',
    sellerId: 'seller_1',
    sellerName: 'Binta TRAORÉ',
    sellerMatricule: 'VND-00003',
    paymentMethod: 'WAVE',
    lines: [{ productId: 'prod_1', quantity: 2 }],
    nowMillis: now + 5000,
  });

  const snap = buildDailyReportSnapshot([s1, s2], 25000, 475000);
  assert.equal(snap.totalSalesCount, 2);
  assert.equal(snap.totalItemsQuantity, 3);
  assert.equal(snap.cashTotal, 450000);
  assert.equal(snap.waveTotal, 900000);
  assert.equal(snap.totalGeneral, 1350000);
  assert.equal(snap.cashVariance, 0); // 25000 + 450000 = 475000

  assert.equal(canRoleSoftDeleteReport('super_admin'), true);
  assert.equal(canRoleSoftDeleteReport('depot_manager'), true);
  assert.equal(canRoleSoftDeleteReport('boutique_lead_seller'), false);
  assert.equal(canRoleSoftDeleteReport('depot_seller'), false);
});

test('Vérification statique des garanties serveur (firestore.rules, server.ts, Cloud Functions)', () => {
  const root = process.cwd();
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const fn = fs.readFileSync(path.join(root, 'functions/src/index.ts'), 'utf8');

  // Règles Firestore : 30 min serveur et aucune suppression physique sur daily_reports
  assert.match(rules, /match \/daily_reports\/\{reportId\}/);
  assert.match(rules, /1800000/);
  assert.match(rules, /allow delete: if false;/);

  // Serveur Express & Cloud Functions : routes atomiques, 30 min et suppression logique Manager/Admin
  assert.match(server, /\/api\/sales\/create/);
  assert.match(server, /\/api\/reports\/create/);
  assert.match(server, /\/api\/reports\/update/);
  assert.match(server, /\/api\/reports\/delete/);
  assert.match(server, /withLocationQueue/);

  assert.match(fn, /createAtomicSale/);
  assert.match(fn, /updateDailyReportWithin30Min/);
  assert.match(fn, /softDeleteDailyReport/);
});
