import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  BoutiqueTargetModel,
  InventorySessionModel,
  ProductModel,
  SaleModel,
  SalesReportModel,
  StockModel,
  TransferModel,
} from '../src/types';
import {
  AtomicInventoryStore,
  calculateReplenishmentNeed,
  computeBoutiqueReplenishmentRows,
  executeValidateInventoryInStore,
  formatInventoryNumber,
  isValidInventoryNumber,
} from '../src/utils/inventoryReplenishmentEngine';

function buildTestCatalog(): ProductModel[] {
  return [
    {
      id: 'prod_pc',
      reference: 'ART-000001',
      name: 'Ordinateur Portable Pro 15',
      characteristics: 'Core i7 / 16 Go RAM / 512 Go SSD',
      category: 'Informatique',
      unit: 'Pièce',
      purchasePrice: 350000,
      sellingPrice: 450000,
      minStockAlert: 7,
      maxStock: 10,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'prod_ecran',
      reference: 'ART-000002',
      name: 'Écran IPS 27 Pouces',
      characteristics: 'Full HD 100Hz',
      category: 'Informatique',
      unit: 'Pièce',
      purchasePrice: 80000,
      sellingPrice: 110000,
      minStockAlert: 5,
      maxStock: 8,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
}

function createInventoryStore(): AtomicInventoryStore {
  const products = new Map<string, ProductModel>();
  for (const p of buildTestCatalog()) products.set(p.id, p);

  const stocks = new Map<string, StockModel>();
  stocks.set('depot_principal_prod_pc', {
    id: 'depot_principal_prod_pc',
    locationId: 'depot_principal',
    productId: 'prod_pc',
    productReference: 'ART-000001',
    productName: 'Ordinateur Portable Pro 15',
    currentStock: 15,
    reservedStock: 4,
    availableStock: 11,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  stocks.set('boutique_1_prod_pc', {
    id: 'boutique_1_prod_pc',
    locationId: 'boutique_1',
    productId: 'prod_pc',
    productReference: 'ART-000001',
    productName: 'Ordinateur Portable Pro 15',
    currentStock: 6,
    reservedStock: 0,
    availableStock: 6,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  stocks.set('boutique_1_prod_ecran', {
    id: 'boutique_1_prod_ecran',
    locationId: 'boutique_1',
    productId: 'prod_ecran',
    productReference: 'ART-000002',
    productName: 'Écran IPS 27 Pouces',
    currentStock: 8,
    reservedStock: 0,
    availableStock: 8,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  return {
    products,
    stocks,
    inventories: new Map<string, InventorySessionModel>(),
    movements: [],
    inventorySequence: 0,
    lock: Promise.resolve(),
  };
}

test('Formule officielle de réapprovisionnement et format INV-YYYY-00001', () => {
  const ref = formatInventoryNumber(1, new Date('2026-11-20T12:00:00Z').getTime());
  assert.equal(ref, 'INV-2026-00001');
  assert.equal(isValidInventoryNumber(ref), true);

  // Exemple du cahier des charges : Cible 10, Actuel 6, En transit 2 => Besoin 2
  assert.equal(
    calculateReplenishmentNeed({
      targetQuantity: 10,
      availableStock: 6,
      inTransitQuantity: 2,
    }),
    2
  );

  // Résultat négatif ramené à zéro (ex: Cible 5, Stock 6, En transit 2 => 0)
  assert.equal(
    calculateReplenishmentNeed({
      targetQuantity: 5,
      availableStock: 6,
      inTransitQuantity: 2,
    }),
    0
  );

  // Aucune cible configurée (0) => 0
  assert.equal(
    calculateReplenishmentNeed({
      targetQuantity: 0,
      availableStock: 3,
      inTransitQuantity: 0,
    }),
    0
  );
});

test('Calcul de réapprovisionnement boutique depuis rapports journaliers, ventes, transit et inventaires', () => {
  const products = buildTestCatalog();
  const stocks: StockModel[] = [
    {
      id: 'depot_principal_prod_pc',
      locationId: 'depot_principal',
      productId: 'prod_pc',
      productReference: 'ART-000001',
      productName: 'Ordinateur Portable Pro 15',
      currentStock: 20,
      reservedStock: 2,
      availableStock: 18,
      updatedAt: '2026-11-18T00:00:00.000Z',
    },
    {
      id: 'depot_principal_prod_ecran',
      locationId: 'depot_principal',
      productId: 'prod_ecran',
      productReference: 'ART-000002',
      productName: 'Écran IPS 27 Pouces',
      currentStock: 1,
      reservedStock: 0,
      availableStock: 1,
      updatedAt: '2026-11-18T00:00:00.000Z',
    },
    {
      id: 'boutique_1_prod_pc',
      locationId: 'boutique_1',
      productId: 'prod_pc',
      productReference: 'ART-000001',
      productName: 'Ordinateur Portable Pro 15',
      currentStock: 6,
      reservedStock: 0,
      availableStock: 6,
      updatedAt: '2026-11-18T00:00:00.000Z',
    },
    {
      id: 'boutique_1_prod_ecran',
      locationId: 'boutique_1',
      productId: 'prod_ecran',
      productReference: 'ART-000002',
      productName: 'Écran IPS 27 Pouces',
      currentStock: 2,
      reservedStock: 0,
      availableStock: 2,
      updatedAt: '2026-11-18T00:00:00.000Z',
    },
  ];

  const targets: BoutiqueTargetModel[] = [
    {
      id: 'boutique_1_prod_pc',
      locationId: 'boutique_1',
      productId: 'prod_pc',
      productReference: 'ART-000001',
      productName: 'Ordinateur Portable Pro 15',
      targetQuantity: 10,
      updatedAt: '2026-11-01T00:00:00.000Z',
      updatedAtMillis: 1700000000000,
      updatedBy: 'Manager',
    },
    {
      id: 'boutique_1_prod_ecran',
      locationId: 'boutique_1',
      productId: 'prod_ecran',
      productReference: 'ART-000002',
      productName: 'Écran IPS 27 Pouces',
      targetQuantity: 6,
      updatedAt: '2026-11-01T00:00:00.000Z',
      updatedAtMillis: 1700000000000,
      updatedBy: 'Manager',
    },
  ];

  const inventories: InventorySessionModel[] = [
    {
      id: 'inv_prev',
      locationId: 'boutique_1',
      sessionNumber: 'INV-2026-00001',
      status: 'VALIDE',
      conductedBy: 'mgr_1',
      conductedByName: 'Manager',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'Ordinateur Portable Pro 15',
          theoreticalStock: 9,
          physicalStock: 9,
          difference: 0,
          unitValue: 350000,
          totalVarianceValue: 0,
        },
      ],
      totalVarianceItems: 0,
      totalVarianceValue: 0,
      date: '10/11/2026',
      createdAtMillis: 1000,
    },
  ];

  const sales: SaleModel[] = [
    {
      id: 'sale_before',
      invoiceNumber: 'VTE-B1-000001',
      locationId: 'boutique_1',
      sellerId: 'v1',
      sellerName: 'Vendeur 1',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'Ordinateur Portable Pro 15',
          characteristics: '',
          quantity: 5,
          unitPrice: 450000,
          total: 2250000,
        },
      ],
      subTotal: 2250000,
      discount: 0,
      totalAmount: 2250000,
      paymentMethod: 'ESPECES',
      status: 'COMPLETED',
      createdAt: '2026-11-05T10:00:00.000Z',
      createdAtMillis: 500, // Avant l'inventaire -> ne doit PAS compter dans les ventes post-inventaire
      isLocked: true,
    },
    {
      id: 'sale_after',
      invoiceNumber: 'VTE-B1-000002',
      locationId: 'boutique_1',
      sellerId: 'v1',
      sellerName: 'Vendeur 1',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'Ordinateur Portable Pro 15',
          characteristics: '',
          quantity: 3,
          unitPrice: 450000,
          total: 1350000,
        },
      ],
      subTotal: 1350000,
      discount: 0,
      totalAmount: 1350000,
      paymentMethod: 'WAVE',
      status: 'COMPLETED',
      createdAt: '2026-11-18T10:00:00.000Z',
      createdAtMillis: 2000, // Après l'inventaire
      isLocked: false,
    },
  ];

  const dailyReports: SalesReportModel[] = [
    {
      id: 'rpt_1',
      reference: 'RPT-20261118-B1-0001',
      locationId: 'boutique_1',
      locationName: 'Boutique 1',
      reportDate: '18/11/2026',
      reportDateIso: '2026-11-18',
      sellerId: 'v1',
      sellerName: 'Vendeur 1',
      sellerMatricule: 'VND-00003',
      saleIds: ['sale_after'],
      salesSnapshot: [],
      totalSalesCount: 1,
      totalItemsQuantity: 3,
      totalGeneral: 1350000,
      cashTotal: 0,
      waveTotal: 1350000,
      orangeTotal: 0,
      mtnTotal: 0,
      bankTransferTotal: 0,
      openingCash: 50000,
      closingCashCounted: 50000,
      cashVariance: 0,
      notes: '',
      status: 'ACTIF',
      isDeleted: false,
      createdAt: '2026-11-18T18:00:00.000Z',
      createdAtMillis: 2500,
      editableUntilMillis: 2500 + 1800000,
      isLocked: false,
    },
  ];

  const transfers: TransferModel[] = [
    {
      id: 'trf_pending',
      transferNumber: 'TRF-2026-00001',
      sourceLocationId: 'depot_principal',
      destinationLocationId: 'boutique_1',
      status: 'EN_ATTENTE',
      items: [
        {
          productId: 'prod_pc',
          productReference: 'ART-000001',
          productName: 'Ordinateur Portable Pro 15',
          quantity: 2,
          unitPrice: 350000,
        },
      ],
      totalItemsCount: 2,
      totalValue: 700000,
      createdBy: 'mgr_1',
      createdByName: 'Manager',
      createdAt: '2026-11-19T09:00:00.000Z',
      createdAtMillis: 3000,
    },
  ];

  const { rows, summary } = computeBoutiqueReplenishmentRows({
    boutiqueId: 'boutique_1',
    products,
    stocks,
    targets,
    sales,
    dailyReports,
    transfers,
    inventories,
  });

  assert.equal(summary.reportsCount, 1);
  assert.equal(summary.activeReportsTotalAmount, 1350000);
  assert.equal(summary.totalUnitsSoldSinceControl, 3);

  const pcRow = rows.find((r) => r.productId === 'prod_pc')!;
  assert.equal(pcRow.salesSinceLastControl, 3);
  assert.equal(pcRow.theoreticalRemaining, 6); // 9 inventoriés - 3 vendus
  assert.equal(pcRow.inTransitQuantity, 2);
  assert.equal(pcRow.suggestedTransferQuantity, 2); // 10 - 6 - 2 = 2
  assert.equal(pcRow.isDepotShort, false);

  const ecranRow = rows.find((r) => r.productId === 'prod_ecran')!;
  assert.equal(ecranRow.suggestedTransferQuantity, 4); // 6 - 2 - 0 = 4
  assert.equal(ecranRow.depotAvailableStock, 1);
  assert.equal(ecranRow.isDepotShort, true); // 4 > 1
});

test('Inventaire physique boutique & dépôt : écarts, justification obligatoire, réservations et RBAC', async () => {
  const store = createInventoryStore();

  const manager = {
    id: 'mgr_1',
    displayName: 'Kouadio Manager',
    matricule: 'VND-00002',
    role: 'depot_manager',
    assignedLocationId: 'depot_principal',
  };
  const sellerB1 = {
    id: 'sel_b1',
    displayName: 'Koné Vendeuse B1',
    matricule: 'VND-00003',
    role: 'boutique_lead_seller',
    assignedLocationId: 'boutique_1',
  };
  const depotSeller = {
    id: 'sel_depot',
    displayName: 'Diallo Dépôt',
    matricule: 'VND-00005',
    role: 'depot_seller',
    assignedLocationId: 'depot_principal',
  };

  // 1. Vendeur B1 ne peut pas inventorier le Dépôt ou Boutique 2
  await assert.rejects(
    executeValidateInventoryInStore(store, sellerB1, {
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      lines: [{ productId: 'prod_pc', physicalStock: 15 }],
    }),
    /Accès refusé/
  );

  // 2. Vendeur du dépôt ne peut pas valider un inventaire
  await assert.rejects(
    executeValidateInventoryInStore(store, depotSeller, {
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      lines: [{ productId: 'prod_pc', physicalStock: 15 }],
    }),
    /Accès refusé/
  );

  // 3. Justification manquante sur écart refusée
  await assert.rejects(
    executeValidateInventoryInStore(store, sellerB1, {
      locationId: 'boutique_1',
      locationName: 'Boutique 1',
      lines: [
        { productId: 'prod_pc', physicalStock: 5, reason: 'ok' },
        { productId: 'prod_ecran', physicalStock: 8 },
      ],
    }),
    /Justification obligatoire/
  );

  // 4. Stock physique inférieur au stock réservé sur transfert au dépôt refusé (réservé = 4)
  await assert.rejects(
    executeValidateInventoryInStore(store, manager, {
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      lines: [{ productId: 'prod_pc', physicalStock: 2, reason: 'Erreur comptage manuel' }],
    }),
    /réservées sur un transfert/
  );

  // 5. Validation Boutique 1 avec 1 écart (-1 PC) et 1 article conforme (Écran 8)
  const b1Session = await executeValidateInventoryInStore(store, sellerB1, {
    locationId: 'boutique_1',
    locationName: 'Boutique 1',
    lines: [
      { productId: 'prod_pc', physicalStock: 5, reason: 'Un appareil endommagé isolé pour SAV' },
      { productId: 'prod_ecran', physicalStock: 8 },
    ],
    notes: 'Inventaire mensuel B1',
    nowMillis: new Date('2026-11-20T14:00:00Z').getTime(),
  });

  assert.equal(b1Session.sessionNumber, 'INV-2026-00001');
  assert.equal(b1Session.discrepancyItemsCount, 1);
  assert.equal(b1Session.totalVarianceItems, 1);
  assert.equal(b1Session.totalVarianceValue, -350000);
  assert.equal(store.stocks.get('boutique_1_prod_pc')?.currentStock, 5);
  // Seul l'article en écart génère un mouvement AJUSTEMENT
  assert.equal(store.movements.length, 1);
  assert.equal(store.movements[0].movementType, 'AJUSTEMENT');
  assert.equal(store.movements[0].quantity, -1);
  assert.equal(store.movements[0].referenceDocumentId, 'INV-2026-00001');

  // 6. Validation Dépôt par le Manager (surplus +2 PC, respecte les 4 réservés)
  const depotSession = await executeValidateInventoryInStore(store, manager, {
    locationId: 'depot_principal',
    locationName: 'Dépôt Principal',
    lines: [{ productId: 'prod_pc', physicalStock: 17, reason: 'Carton retrouvé en mezzanine B' }],
    nowMillis: new Date('2026-11-20T15:00:00Z').getTime(),
  });

  assert.equal(depotSession.sessionNumber, 'INV-2026-00002');
  assert.equal(store.stocks.get('depot_principal_prod_pc')?.currentStock, 17);
  assert.equal(store.stocks.get('depot_principal_prod_pc')?.reservedStock, 4);
  assert.equal(store.stocks.get('depot_principal_prod_pc')?.availableStock, 13);
  assert.equal(store.movements.length, 2);
});
