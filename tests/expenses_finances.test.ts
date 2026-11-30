import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatExpenseReference,
  isValidExpenseReference,
  canActorRecordExpense,
  validateExpenseInput,
  computeFinancialAnalytics,
} from '../src/utils/financeEngine.ts';
import { validateAndComputeSaleLines } from '../src/utils/salesEngine.ts';
import type {
  ExpenseModel,
  LocationModel,
  ProductModel,
  SaleModel,
  UserModel,
} from '../src/types/index.ts';

const locations: LocationModel[] = [
  {
    id: 'depot_principal',
    name: 'Dépôt Principal — Zone Industrielle',
    type: 'DEPOT',
    address: 'Abidjan',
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
    id: 'prod_pc',
    reference: 'ART-000001',
    name: 'PC Portable Dell Latitude 5440',
    characteristics: 'Core i5, 16 Go, 512 Go SSD',
    category: 'Ordinateurs',
    unit: 'Pièce',
    purchasePrice: 420000, // Coût catalogue actuel modifié plus tard dans un test
    sellingPrice: 520000,
    minStockAlert: 2,
    maxStock: 10,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prod_sw',
    reference: 'ART-000002',
    name: 'Switch TP-Link 8 Ports Gigabit',
    characteristics: 'Métal PoE',
    category: 'Réseaux',
    unit: 'Pièce',
    purchasePrice: 20000,
    sellingPrice: 35000,
    minStockAlert: 3,
    maxStock: 20,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

const adminUser: UserModel = {
  id: 'u_admin',
  matricule: 'VND-00001',
  firstName: 'Admin',
  lastName: 'GESTOCK',
  displayName: 'Admin GESTOCK',
  email: 'admin@gestockpro.ci',
  phone: '',
  role: 'super_admin',
  assignedLocationId: 'depot_principal',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const managerUser: UserModel = {
  ...adminUser,
  id: 'u_mgr',
  role: 'depot_manager',
};

const b1Seller: UserModel = {
  ...adminUser,
  id: 'u_b1',
  role: 'boutique_lead_seller',
  assignedLocationId: 'boutique_1',
};

const depotSeller: UserModel = {
  ...adminUser,
  id: 'u_dep',
  role: 'depot_seller',
  assignedLocationId: 'depot_principal',
};

test('Dépenses : format référence DEP-YYYY-00001, validation stricte et RBAC par emplacement', () => {
  const fixed2026 = Date.UTC(2026, 4, 14, 10, 0, 0);
  const ref = formatExpenseReference(7, fixed2026);
  assert.equal(ref, 'DEP-2026-00007');
  assert.equal(isValidExpenseReference(ref), true);
  assert.equal(isValidExpenseReference('EXP-2026-00007'), false);

  // Contrôle RBAC sur l'enregistrement des dépenses
  assert.equal(canActorRecordExpense(adminUser, 'boutique_2'), true);
  assert.equal(canActorRecordExpense(managerUser, 'boutique_1'), true);
  assert.equal(canActorRecordExpense(b1Seller, 'boutique_1'), true);
  assert.equal(canActorRecordExpense(b1Seller, 'boutique_2'), false);
  assert.equal(canActorRecordExpense(b1Seller, 'depot_principal'), false);
  assert.equal(canActorRecordExpense(depotSeller, 'depot_principal'), true);
  assert.equal(canActorRecordExpense(depotSeller, 'boutique_1'), false);
  assert.equal(canActorRecordExpense({ ...depotSeller, isActive: false }, 'depot_principal'), false);

  // Validation des entrées
  const valid = validateExpenseInput({
    locationId: 'boutique_1',
    category: 'TRANSPORT',
    amount: 15000.4,
    description: 'Livraison PC Plateau',
    receiptRef: 'REC-098',
    paymentMethod: 'WAVE',
  });
  assert.equal(valid.amount, 15000);
  assert.equal(valid.category, 'TRANSPORT');
  assert.equal(valid.paymentMethod, 'WAVE');

  assert.throws(() =>
    validateExpenseInput({
      locationId: 'boutique_1',
      category: 'TRANSPORT',
      amount: 0,
      description: 'Livraison invalide',
    })
  );
  assert.throws(() =>
    validateExpenseInput({
      locationId: 'boutique_1',
      category: 'INVALIDE',
      amount: 5000,
      description: 'Test',
    })
  );
  assert.throws(() =>
    validateExpenseInput({
      locationId: 'boutique_1',
      category: 'DIVERS',
      amount: 5000,
      description: 'ab',
    })
  );
});

test('Ventes : fige le coût d’achat historique unitPurchasePrice et costTotal sur chaque ligne', () => {
  const productsMap = new Map(products.map((p) => [p.id, p]));
  const stocksMap = new Map([
    [
      'boutique_1_prod_pc',
      {
        id: 'boutique_1_prod_pc',
        locationId: 'boutique_1',
        productId: 'prod_pc',
        productReference: 'ART-000001',
        productName: 'PC Portable Dell Latitude 5440',
        currentStock: 10,
        reservedStock: 0,
        availableStock: 10,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  ]);
  const computed = validateAndComputeSaleLines(
    [{ productId: 'prod_pc', quantity: 2 }],
    productsMap,
    stocksMap,
    'boutique_1',
    0
  );
  assert.equal(computed.totalAmount, 1040000);
  assert.equal(computed.items[0].unitPurchasePrice, 420000);
  assert.equal(computed.items[0].costTotal, 840000);
});

test('Finances : formules exactes CA / CMV / Marge / Résultat, coût historique immuable, déduplication et paiements mixtes', () => {
  // Date de référence : Jeudi 14 Mai 2026 à 14:00:00 UTC (Abidjan)
  const nowMillis = Date.UTC(2026, 4, 14, 14, 0, 0);
  const todaySaleMillis = Date.UTC(2026, 4, 14, 10, 30, 0); // Aujourd'hui
  const weekSaleMillis = Date.UTC(2026, 4, 12, 11, 0, 0); // Mardi de la même semaine
  const monthSaleMillis = Date.UTC(2026, 4, 3, 9, 0, 0); // Début du mois (semaine précédente)

  // Simulation : le catalogue a augmenté le prix d'achat du PC à 420 000 FCFA,
  // mais la vente de Boutique 1 a été conclue quand le coût d'achat historique était de 390 000 FCFA.
  const sales: SaleModel[] = [
    {
      id: 'sale_1',
      invoiceNumber: 'VTE-2026-00001',
      locationId: 'boutique_1',
      locationName: 'Boutique 1 — Plateau Centre',
      sellerId: 'u_b1',
      sellerName: 'Vendeur B1',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'PC Portable Dell Latitude 5440',
          characteristics: 'Core i5, 16 Go, 512 Go SSD',
          quantity: 1,
          unitPrice: 520000,
          unitPurchasePrice: 390000, // Coût historique figé !
          costTotal: 390000,
          total: 520000,
        },
      ],
      subTotal: 520000,
      discount: 20000,
      totalAmount: 500000,
      paymentMethod: 'WAVE',
      paymentBreakdown: [
        { method: 'WAVE', amount: 300000 },
        { method: 'ESPECES', amount: 200000 },
      ],
      status: 'COMPLETED',
      isLocked: false,
      createdAt: '2026-05-14T10:30:00.000Z',
      createdAtMillis: todaySaleMillis,
    },
    // Doublon volontaire de sale_1 pour tester la protection anti double-comptage
    {
      id: 'sale_1',
      invoiceNumber: 'VTE-2026-00001',
      locationId: 'boutique_1',
      locationName: 'Boutique 1 — Plateau Centre',
      sellerId: 'u_b1',
      sellerName: 'Vendeur B1',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'PC Portable Dell Latitude 5440',
          characteristics: 'Core i5, 16 Go, 512 Go SSD',
          quantity: 1,
          unitPrice: 520000,
          unitPurchasePrice: 390000,
          costTotal: 390000,
          total: 520000,
        },
      ],
      subTotal: 520000,
      discount: 20000,
      totalAmount: 500000,
      paymentMethod: 'WAVE',
      paymentBreakdown: [
        { method: 'WAVE', amount: 300000 },
        { method: 'ESPECES', amount: 200000 },
      ],
      status: 'COMPLETED',
      isLocked: false,
      createdAt: '2026-05-14T10:30:00.000Z',
      createdAtMillis: todaySaleMillis,
    },
    // Vente au Dépôt Principal (semaine)
    {
      id: 'sale_2',
      invoiceNumber: 'VTE-2026-00002',
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      sellerId: 'u_dep',
      sellerName: 'Vendeur Dépôt',
      items: [
        {
          productId: 'prod_sw',
          productReference: 'ART-000002',
          productName: 'Switch TP-Link 8 Ports Gigabit',
          characteristics: 'Métal PoE',
          quantity: 4,
          unitPrice: 35000,
          unitPurchasePrice: 20000,
          costTotal: 80000,
          total: 140000,
        },
      ],
      subTotal: 140000,
      discount: 0,
      totalAmount: 140000,
      paymentMethod: 'ORANGE_MONEY',
      status: 'COMPLETED',
      isLocked: true,
      createdAt: '2026-05-12T11:00:00.000Z',
      createdAtMillis: weekSaleMillis,
    },
    // Vente en Boutique 2 (mois)
    {
      id: 'sale_3',
      invoiceNumber: 'VTE-2026-00003',
      locationId: 'boutique_2',
      locationName: 'Boutique 2 — Cocody Angré',
      sellerId: 'u_b2',
      sellerName: 'Vendeur B2',
      items: [
        {
          productId: 'prod_sw',
          productReference: 'ART-000002',
          productName: 'Switch TP-Link 8 Ports Gigabit',
          characteristics: 'Métal PoE',
          quantity: 2,
          unitPrice: 35000,
          unitPurchasePrice: 18000, // Coût historique 18 000 FCFA
          costTotal: 36000,
          total: 70000,
        },
      ],
      subTotal: 70000,
      discount: 0,
      totalAmount: 70000,
      paymentMethod: 'ESPECES',
      status: 'COMPLETED',
      isLocked: true,
      createdAt: '2026-05-03T09:00:00.000Z',
      createdAtMillis: monthSaleMillis,
    },
    // Vente annulée : doit être strictement ignorée
    {
      id: 'sale_cancelled',
      invoiceNumber: 'VTE-2026-00004',
      locationId: 'boutique_1',
      locationName: 'Boutique 1 — Plateau Centre',
      sellerId: 'u_b1',
      sellerName: 'Vendeur B1',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'PC Portable Dell Latitude 5440',
          characteristics: 'Core i5, 16 Go, 512 Go SSD',
          quantity: 3,
          unitPrice: 520000,
          unitPurchasePrice: 420000,
          costTotal: 1260000,
          total: 1560000,
        },
      ],
      subTotal: 1560000,
      discount: 0,
      totalAmount: 1560000,
      paymentMethod: 'ESPECES',
      status: 'CANCELLED',
      isLocked: true,
      createdAt: '2026-05-14T11:00:00.000Z',
      createdAtMillis: todaySaleMillis,
    },
  ];

  const expenses: ExpenseModel[] = [
    {
      id: 'exp_1',
      reference: 'DEP-2026-00001',
      locationId: 'boutique_1',
      locationName: 'Boutique 1',
      category: 'TRANSPORT',
      description: 'Carburant livraison client',
      amount: 25000,
      date: '14/05/2026',
      time: '12:00',
      recordedBy: 'u_b1',
      recordedByName: 'Vendeur B1',
      createdAt: '2026-05-14T12:00:00.000Z',
      createdAtMillis: todaySaleMillis,
    },
    // Doublon volontaire de exp_1
    {
      id: 'exp_1',
      reference: 'DEP-2026-00001',
      locationId: 'boutique_1',
      locationName: 'Boutique 1',
      category: 'TRANSPORT',
      description: 'Carburant livraison client',
      amount: 25000,
      date: '14/05/2026',
      time: '12:00',
      recordedBy: 'u_b1',
      recordedByName: 'Vendeur B1',
      createdAt: '2026-05-14T12:00:00.000Z',
      createdAtMillis: todaySaleMillis,
    },
    {
      id: 'exp_2',
      reference: 'DEP-2026-00002',
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      category: 'LOYER',
      description: 'Électricité entrepôt',
      amount: 45000,
      date: '12/05/2026',
      time: '09:15',
      recordedBy: 'u_dep',
      recordedByName: 'Vendeur Dépôt',
      createdAt: '2026-05-12T09:15:00.000Z',
      createdAtMillis: weekSaleMillis,
    },
  ];

  const allStats = computeFinancialAnalytics({
    sales,
    expenses,
    products,
    locations,
    filters: { periodPreset: 'ALL' },
    nowMillis,
  });

  // CA du jour / semaine / mois
  assert.equal(allStats.todayRevenue, 500000);
  assert.equal(allStats.weekRevenue, 500000 + 140000);
  assert.equal(allStats.monthRevenue, 500000 + 140000 + 70000);

  // Vérification exacte des agrégats comptables
  assert.equal(allStats.revenue, 710000); // 500k + 140k + 70k
  // CMV = 390k (historique!) + 80k + 36k = 506k (et NON 420k + 80k + 40k)
  assert.equal(allStats.cogs, 506000);
  // Marge commerciale = 710 000 - 506 000 = 204 000
  assert.equal(allStats.grossMargin, 204000);
  // Dépenses = 25 000 + 45 000 = 70 000
  assert.equal(allStats.totalExpenses, 70000);
  // Résultat opérationnel = 204 000 - 70 000 = 134 000
  assert.equal(allStats.operatingProfit, 134000);

  // Encaissements multi-paiements (Wave 300k + Espèces 200k + OM 140k + Espèces 70k)
  assert.equal(allStats.totalCollected, 710000);
  assert.equal(allStats.paymentCollections.WAVE, 300000);
  assert.equal(allStats.paymentCollections.ESPECES, 270000);
  assert.equal(allStats.paymentCollections.ORANGE_MONEY, 140000);

  // Distinction Dépôt vs Boutiques
  assert.equal(allStats.depotPerformance.revenue, 140000);
  assert.equal(allStats.depotPerformance.cogs, 80000);
  assert.equal(allStats.depotPerformance.grossMargin, 60000);
  assert.equal(allStats.depotPerformance.expensesTotal, 45000);
  assert.equal(allStats.depotPerformance.operatingProfit, 15000);

  assert.equal(allStats.boutiquesAggregate.revenue, 570000);
  assert.equal(allStats.boutiquesAggregate.cogs, 426000);
  assert.equal(allStats.boutiquesAggregate.grossMargin, 144000);
  assert.equal(allStats.boutiquesAggregate.expensesTotal, 25000);
  assert.equal(allStats.boutiquesAggregate.operatingProfit, 119000);

  // Filtre par boutique uniquement
  const b1Stats = computeFinancialAnalytics({
    sales,
    expenses,
    products,
    locations,
    filters: { periodPreset: 'ALL', locationId: 'boutique_1' },
    nowMillis,
  });
  assert.equal(b1Stats.revenue, 500000);
  assert.equal(b1Stats.cogs, 390000);
  assert.equal(b1Stats.totalExpenses, 25000);
  assert.equal(b1Stats.operatingProfit, 85000);

  // Filtre par catégorie article (Réseaux)
  const netStats = computeFinancialAnalytics({
    sales,
    expenses,
    products,
    locations,
    filters: { periodPreset: 'ALL', category: 'Réseaux' },
    nowMillis,
  });
  assert.equal(netStats.revenue, 210000); // 140k + 70k
  assert.equal(netStats.cogs, 116000); // 80k + 36k
  assert.equal(netStats.grossMargin, 94000);

  // Filtre par article spécifique (prod_pc)
  const pcStats = computeFinancialAnalytics({
    sales,
    expenses,
    products,
    locations,
    filters: { periodPreset: 'ALL', productId: 'prod_pc' },
    nowMillis,
  });
  assert.equal(pcStats.revenue, 500000);
  assert.equal(pcStats.cogs, 390000);
  assert.equal(pcStats.grossMargin, 110000);
});
