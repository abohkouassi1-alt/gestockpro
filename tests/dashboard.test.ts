import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDashboardAnalytics } from '../src/utils/dashboardEngine.ts';
import type {
  ExpenseModel,
  LocationModel,
  ProductModel,
  SaleModel,
  StockModel,
  TransferModel,
  UserModel,
} from '../src/types/index.ts';

const locations: LocationModel[] = [
  {
    id: 'depot_principal',
    name: 'Dépôt Principal — Zone Industrielle',
    type: 'DEPOT',
    address: 'Zone Industrielle',
    phone: '',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'boutique_1',
    name: 'Boutique 1 — Plateau Centre',
    type: 'BOUTIQUE',
    address: 'Plateau',
    phone: '',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'boutique_2',
    name: 'Boutique 2 — Cocody Angré',
    type: 'BOUTIQUE',
    address: 'Cocody',
    phone: '',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

const products: ProductModel[] = [
  {
    id: 'p_pc',
    reference: 'ART-000001',
    name: 'PC Portable HP ProBook 450 G10',
    characteristics: 'Core i7, 16 Go, 512 Go SSD',
    category: 'Ordinateurs',
    unit: 'Pièce',
    purchasePrice: 450000,
    sellingPrice: 600000,
    minStockAlert: 3,
    maxStock: 10,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'p_mon',
    reference: 'ART-000002',
    name: 'Écran Dell 24" IPS Full HD',
    characteristics: 'HDMI / DisplayPort',
    category: 'Écrans',
    unit: 'Pièce',
    purchasePrice: 80000,
    sellingPrice: 120000,
    minStockAlert: 4,
    maxStock: 12,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

const stocks: StockModel[] = [
  {
    id: 'depot_principal_p_pc',
    locationId: 'depot_principal',
    productId: 'p_pc',
    productReference: 'ART-000001',
    productName: 'PC Portable HP ProBook 450 G10',
    currentStock: 12,
    reservedStock: 2,
    availableStock: 10,
    updatedAt: '2026-05-14T10:00:00.000Z',
  },
  {
    id: 'boutique_1_p_pc',
    locationId: 'boutique_1',
    productId: 'p_pc',
    productReference: 'ART-000001',
    productName: 'PC Portable HP ProBook 450 G10',
    currentStock: 1, // Sous minimum (min=3)
    reservedStock: 0,
    availableStock: 1,
    updatedAt: '2026-05-14T10:00:00.000Z',
  },
  {
    id: 'boutique_2_p_mon',
    locationId: 'boutique_2',
    productId: 'p_mon',
    productReference: 'ART-000002',
    productName: 'Écran Dell 24" IPS Full HD',
    currentStock: 0, // Rupture
    reservedStock: 0,
    availableStock: 0,
    updatedAt: '2026-05-14T10:00:00.000Z',
  },
];

const nowMillis = Date.UTC(2026, 4, 14, 15, 0, 0); // 14/05/2026
const todayMillis = Date.UTC(2026, 4, 14, 11, 0, 0);
const threeDaysAgoMillis = Date.UTC(2026, 4, 11, 10, 0, 0);
const twentyDaysAgoMillis = Date.UTC(2026, 3, 24, 10, 0, 0); // 24/04/2026

const sales: SaleModel[] = [
  {
    id: 's_b1_today',
    invoiceNumber: 'VTE-B1-000001',
    locationId: 'boutique_1',
    locationName: 'Boutique 1 — Plateau Centre',
    sellerId: 'u_b1',
    sellerName: 'Vendeur B1',
    items: [
      {
        productId: 'p_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable HP ProBook 450 G10',
        characteristics: 'Core i7, 16 Go, 512 Go SSD',
        quantity: 2,
        unitPrice: 600000,
        unitPurchasePrice: 430000,
        costTotal: 860000,
        total: 1200000,
      },
    ],
    subTotal: 1200000,
    discount: 0,
    totalAmount: 1200000,
    paymentMethod: 'WAVE',
    status: 'COMPLETED',
    isLocked: false,
    createdAt: '2026-05-14T11:00:00.000Z',
    createdAtMillis: todayMillis,
  },
  // Doublon volontaire pour vérifier l'anti-double comptabilisation
  {
    id: 's_b1_today',
    invoiceNumber: 'VTE-B1-000001',
    locationId: 'boutique_1',
    locationName: 'Boutique 1 — Plateau Centre',
    sellerId: 'u_b1',
    sellerName: 'Vendeur B1',
    items: [
      {
        productId: 'p_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable HP ProBook 450 G10',
        characteristics: 'Core i7, 16 Go, 512 Go SSD',
        quantity: 2,
        unitPrice: 600000,
        unitPurchasePrice: 430000,
        costTotal: 860000,
        total: 1200000,
      },
    ],
    subTotal: 1200000,
    discount: 0,
    totalAmount: 1200000,
    paymentMethod: 'WAVE',
    status: 'COMPLETED',
    isLocked: false,
    createdAt: '2026-05-14T11:00:00.000Z',
    createdAtMillis: todayMillis,
  },
  {
    id: 's_b2_week',
    invoiceNumber: 'VTE-B2-000001',
    locationId: 'boutique_2',
    locationName: 'Boutique 2 — Cocody Angré',
    sellerId: 'u_b2',
    sellerName: 'Vendeur B2',
    items: [
      {
        productId: 'p_mon',
        productReference: 'ART-000002',
        productName: 'Écran Dell 24" IPS Full HD',
        characteristics: 'HDMI / DisplayPort',
        quantity: 3,
        unitPrice: 120000,
        unitPurchasePrice: 80000,
        costTotal: 240000,
        total: 360000,
      },
    ],
    subTotal: 360000,
    discount: 0,
    totalAmount: 360000,
    paymentMethod: 'ESPECES',
    status: 'COMPLETED',
    isLocked: true,
    createdAt: '2026-05-11T10:00:00.000Z',
    createdAtMillis: threeDaysAgoMillis,
  },
  {
    id: 's_dep_old',
    invoiceNumber: 'VTE-DEP-000001',
    locationId: 'depot_principal',
    locationName: 'Dépôt Principal',
    sellerId: 'u_dep',
    sellerName: 'Vendeur Dépôt',
    items: [
      {
        productId: 'p_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable HP ProBook 450 G10',
        characteristics: 'Core i7, 16 Go, 512 Go SSD',
        quantity: 1,
        unitPrice: 600000,
        unitPurchasePrice: 450000,
        costTotal: 450000,
        total: 600000,
      },
    ],
    subTotal: 600000,
    discount: 0,
    totalAmount: 600000,
    paymentMethod: 'VIREMENT',
    status: 'COMPLETED',
    isLocked: true,
    createdAt: '2026-04-24T10:00:00.000Z',
    createdAtMillis: twentyDaysAgoMillis,
  },
  {
    id: 's_cancelled',
    invoiceNumber: 'VTE-B1-000099',
    locationId: 'boutique_1',
    locationName: 'Boutique 1',
    sellerId: 'u_b1',
    sellerName: 'Vendeur B1',
    items: [
      {
        productId: 'p_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable HP ProBook 450 G10',
        characteristics: 'Core i7, 16 Go, 512 Go SSD',
        quantity: 5,
        unitPrice: 600000,
        unitPurchasePrice: 450000,
        costTotal: 2250000,
        total: 3000000,
      },
    ],
    subTotal: 3000000,
    discount: 0,
    totalAmount: 3000000,
    paymentMethod: 'ESPECES',
    status: 'CANCELLED',
    isLocked: true,
    createdAt: '2026-05-14T12:00:00.000Z',
    createdAtMillis: todayMillis,
  },
];

const expenses: ExpenseModel[] = [
  {
    id: 'e_b1',
    reference: 'DEP-2026-00001',
    locationId: 'boutique_1',
    locationName: 'Boutique 1',
    category: 'TRANSPORT',
    description: 'Livraison express client Plateau',
    amount: 20000,
    date: '14/05/2026',
    time: '12:15',
    recordedBy: 'u_b1',
    recordedByName: 'Vendeur B1',
    createdAt: '2026-05-14T12:15:00.000Z',
    createdAtMillis: todayMillis,
  },
  {
    id: 'e_dep',
    reference: 'DEP-2026-00002',
    locationId: 'depot_principal',
    locationName: 'Dépôt Principal',
    category: 'LOYER',
    description: 'Facture CIE Dépôt',
    amount: 80000,
    date: '11/05/2026',
    time: '09:30',
    recordedBy: 'u_dep',
    recordedByName: 'Vendeur Dépôt',
    createdAt: '2026-05-11T09:30:00.000Z',
    createdAtMillis: threeDaysAgoMillis,
  },
];

const transfers: TransferModel[] = [
  {
    id: 'tr_pending_b1',
    transferNumber: 'TRF-2026-00001',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'EN_ATTENTE',
    items: [
      {
        productId: 'p_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable HP ProBook 450 G10',
        quantity: 2,
        unitPrice: 600000,
      },
    ],
    totalItemsCount: 2,
    totalValue: 1200000,
    createdBy: 'u_mgr',
    createdByName: 'Manager',
    createdAt: '2026-05-14T08:00:00.000Z',
    createdAtMillis: todayMillis,
  },
  {
    id: 'tr_received_b1',
    transferNumber: 'TRF-2026-00002',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_1',
    status: 'EFFECTUE',
    items: [
      {
        productId: 'p_mon',
        productReference: 'ART-000002',
        productName: 'Écran Dell 24" IPS Full HD',
        quantity: 4,
        receivedQuantity: 4,
        unitPrice: 120000,
      },
    ],
    totalItemsCount: 4,
    totalReceivedCount: 4,
    totalValue: 480000,
    createdBy: 'u_mgr',
    createdByName: 'Manager',
    createdAt: '2026-05-11T08:00:00.000Z',
    createdAtMillis: threeDaysAgoMillis,
    validatedAtMillis: threeDaysAgoMillis,
  },
  {
    id: 'tr_rejected_b2',
    transferNumber: 'TRF-2026-00003',
    sourceLocationId: 'depot_principal',
    destinationLocationId: 'boutique_2',
    status: 'REJETE',
    items: [
      {
        productId: 'p_mon',
        productReference: 'ART-000002',
        productName: 'Écran Dell 24" IPS Full HD',
        quantity: 2,
        unitPrice: 120000,
      },
    ],
    totalItemsCount: 2,
    totalValue: 240000,
    createdBy: 'u_mgr',
    createdByName: 'Manager',
    createdAt: '2026-05-11T09:00:00.000Z',
    createdAtMillis: threeDaysAgoMillis,
    validatedAtMillis: threeDaysAgoMillis,
    rejectionReason: 'Écran fissuré au transport',
  },
];

const superAdmin: UserModel = {
  id: 'u_admin',
  matricule: 'VND-00001',
  firstName: 'Aboh',
  lastName: 'KOUASSI',
  displayName: 'Aboh KOUASSI',
  email: 'admin@gestockpro.ci',
  phone: '',
  role: 'super_admin',
  assignedLocationId: 'depot_principal',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const leadSellerB1: UserModel = {
  ...superAdmin,
  id: 'u_b1',
  role: 'boutique_lead_seller',
  assignedLocationId: 'boutique_1',
};

const depotSeller: UserModel = {
  ...superAdmin,
  id: 'u_dep',
  role: 'depot_seller',
  assignedLocationId: 'depot_principal',
};

test('Tableau de bord Super Admin / Manager : vue globale consolidée sans double comptabilisation', () => {
  const res = computeDashboardAnalytics({
    user: superAdmin,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: { periodPreset: 'ALL' },
    nowMillis,
  });

  assert.equal(res.scopeMode, 'GLOBAL');
  // CA global = 1 200 000 + 360 000 + 600 000 = 2 160 000 (sans doublon et sans vente annulée)
  assert.equal(res.periodRevenue, 2160000);
  assert.equal(res.todayRevenue, 1200000);
  // CMV = 860 000 + 240 000 + 450 000 = 1 550 000
  assert.equal(res.cogs, 1550000);
  // Marge commerciale = 2 160 000 - 1 550 000 = 610 000
  assert.equal(res.grossMargin, 610000);
  // Dépenses = 20 000 + 80 000 = 100 000
  assert.equal(res.totalExpenses, 100000);
  // Résultat opérationnel = 610 000 - 100 000 = 510 000
  assert.equal(res.operatingProfit, 510000);

  // CA & stocks par emplacement
  assert.equal(res.sitePerformance.length, 3);
  assert.equal(res.boutiqueComparison.length, 2);
  const depotStock = res.siteStocks.find((s) => s.locationId === 'depot_principal');
  const b1Stock = res.siteStocks.find((s) => s.locationId === 'boutique_1');
  const b2Stock = res.siteStocks.find((s) => s.locationId === 'boutique_2');
  assert.equal(depotStock?.totalUnits, 12);
  assert.equal(depotStock?.availableUnits, 10);
  assert.equal(b1Stock?.totalUnits, 1);
  assert.equal(b2Stock?.totalUnits, 0);

  // Transferts en attente et rejetés
  assert.equal(res.transferStats.pendingCount, 1);
  assert.equal(res.transferStats.rejectedCount, 1);

  // Alertes stock triées par sévérité (Rupture B2 -> Sous-minimum B1 -> Surstock Dépôt)
  assert.equal(res.stockAlerts.length, 3);
  assert.equal(res.stockAlerts[0].status, 'RUPTURE');
  assert.equal(res.stockAlerts[1].status, 'SOUS_MINIMUM');
  assert.equal(res.stockAlerts[2].status, 'SURSTOCK');

  // Top 10 des articles vendus (PC: 3 unités / Écran: 3 unités, PC prioritaire par CA)
  assert.equal(res.topProducts.length, 2);
  assert.equal(res.topProducts[0].productId, 'p_pc');
  assert.equal(res.topProducts[0].unitsSold, 3);
});

test('Tableau de bord Vendeur Principal : isolation stricte sur Boutique 1 uniquement', () => {
  const res = computeDashboardAnalytics({
    user: leadSellerB1,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: { periodPreset: 'ALL' },
    nowMillis,
  });

  assert.equal(res.scopeMode, 'BOUTIQUE');
  assert.equal(res.effectiveLocationId, 'boutique_1');
  assert.equal(res.periodRevenue, 1200000);
  assert.equal(res.todayRevenue, 1200000);
  assert.equal(res.todaySalesCount, 1);
  assert.equal(res.totalExpenses, 20000);
  assert.equal(res.totalStockSummary.totalUnits, 1);
  // Ne voit aucun comparatif inter-boutiques ni aucune alerte de Boutique 2
  assert.equal(res.boutiqueComparison.length, 0);
  assert.equal(res.siteStocks.length, 1);
  assert.equal(res.stockAlerts.length, 1);
  assert.equal(res.stockAlerts[0].locationId, 'boutique_1');
  // Transferts reçus et en attente de Boutique 1 uniquement (jamais le rejet de Boutique 2)
  assert.equal(res.transferStats.pendingCount, 1);
  assert.equal(res.transferStats.receivedCount, 1);
  assert.equal(res.transferStats.rejectedCount, 0);
});

test('Tableau de bord Vendeur du Dépôt : uniquement données commerciales du Dépôt Principal', () => {
  const res = computeDashboardAnalytics({
    user: depotSeller,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: { periodPreset: 'ALL' },
    nowMillis,
  });

  assert.equal(res.scopeMode, 'DEPOT');
  assert.equal(res.effectiveLocationId, 'depot_principal');
  assert.equal(res.periodRevenue, 600000);
  assert.equal(res.todayRevenue, 0);
  assert.equal(res.totalExpenses, 80000);
  assert.equal(res.totalStockSummary.availableUnits, 10);
  assert.equal(res.boutiqueComparison.length, 0);
  assert.equal(res.transferStats.pendingCount, 0);
  assert.equal(res.transferStats.rejectedCount, 0);
  assert.equal(res.transferStats.receivedCount, 0);
});

test('Filtres par période (Aujourd’hui, 7 jours, Personnalisée) : filtrage exact des courbes et KPIs', () => {
  const todayRes = computeDashboardAnalytics({
    user: superAdmin,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: { periodPreset: 'TODAY' },
    nowMillis,
  });
  assert.equal(todayRes.periodRevenue, 1200000);
  assert.equal(todayRes.totalExpenses, 20000);
  assert.equal(todayRes.salesCurve.length, 1);
  assert.equal(todayRes.salesCurve[0].revenue, 1200000);

  const week7Res = computeDashboardAnalytics({
    user: superAdmin,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: { periodPreset: '7D' },
    nowMillis,
  });
  // Exclut la vente du dépôt vieille de 20 jours (600 000)
  assert.equal(week7Res.periodRevenue, 1560000);
  assert.equal(week7Res.salesCurve.length, 7);
  // Conserve le transfert EN_ATTENTE même si les transferts rejetés sont filtrés sur la période
  assert.equal(week7Res.transferStats.pendingCount, 1);

  const customRes = computeDashboardAnalytics({
    user: superAdmin,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    filters: {
      periodPreset: 'CUSTOM',
      startDateIso: '2026-04-20',
      endDateIso: '2026-04-30',
    },
    nowMillis,
  });
  assert.equal(customRes.periodRevenue, 600000);
  assert.equal(customRes.totalExpenses, 0);
});
