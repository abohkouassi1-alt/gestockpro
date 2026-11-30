import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductModel, StockModel, TransferModel } from '../src/types';
import {
  AtomicTransferStore,
  canRoleApproveOrRejectTransfer,
  canRoleCreateTransfer,
  executeCreateTransferInStore,
  executeReconcileTransferInStore,
  executeRejectTransferInStore,
  executeValidateTransferInStore,
  formatTransferNumber,
  getTransferStatusDisplayLabel,
  isValidTransferNumber,
} from '../src/utils/transferEngine';

function createTestStore(): AtomicTransferStore {
  const products = new Map<string, ProductModel>();
  products.set('prod_1', {
    id: 'prod_1',
    reference: 'ART-000001',
    name: 'Ciment CPJ 45',
    characteristics: 'Sac 50kg haute résistance',
    category: 'Matériaux',
    unit: 'Sac',
    purchasePrice: 4500,
    sellingPrice: 5200,
    minStockAlert: 7,
    maxStock: 10,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  products.set('prod_2', {
    id: 'prod_2',
    reference: 'ART-000002',
    name: 'Câble Cuivre 2.5mm',
    characteristics: 'Rouleau 100m',
    category: 'Électricité',
    unit: 'Rouleau',
    purchasePrice: 22000,
    sellingPrice: 27500,
    minStockAlert: 5,
    maxStock: 8,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  products.set('prod_inactive', {
    id: 'prod_inactive',
    reference: 'ART-000003',
    name: 'Article Archivé',
    characteristics: 'Obsolète',
    category: 'Divers',
    unit: 'Pièce',
    purchasePrice: 1000,
    sellingPrice: 1500,
    minStockAlert: 2,
    maxStock: 5,
    isActive: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  const stocks = new Map<string, StockModel>();
  stocks.set('depot_principal_prod_1', {
    id: 'depot_principal_prod_1',
    locationId: 'depot_principal',
    productId: 'prod_1',
    productReference: 'ART-000001',
    productName: 'Ciment CPJ 45',
    currentStock: 50,
    reservedStock: 0,
    availableStock: 50,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  stocks.set('depot_principal_prod_2', {
    id: 'depot_principal_prod_2',
    locationId: 'depot_principal',
    productId: 'prod_2',
    productReference: 'ART-000002',
    productName: 'Câble Cuivre 2.5mm',
    currentStock: 20,
    reservedStock: 0,
    availableStock: 20,
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  return {
    products,
    stocks,
    transfers: new Map<string, TransferModel>(),
    movements: [],
    transferSequence: 0,
    lock: Promise.resolve(),
  };
}

const depotManager = {
  id: 'mgr_1',
  displayName: 'Kouassi Yao',
  matricule: 'VND-00002',
  role: 'depot_manager' as const,
  assignedLocationId: 'depot_principal',
  isActive: true,
};

const leadSellerB1 = {
  id: 'seller_b1',
  displayName: 'Awa Koné',
  matricule: 'VND-00003',
  role: 'boutique_lead_seller' as const,
  assignedLocationId: 'boutique_1',
  isActive: true,
};

const leadSellerB2 = {
  id: 'seller_b2',
  displayName: 'Moussa Traoré',
  matricule: 'VND-00004',
  role: 'boutique_lead_seller' as const,
  assignedLocationId: 'boutique_2',
  isActive: true,
};

const depotSeller = {
  id: 'seller_dep',
  displayName: 'Jean Bamba',
  matricule: 'VND-00005',
  role: 'depot_seller' as const,
  assignedLocationId: 'depot_principal',
  isActive: true,
};

test('Numérotation automatique TRF-2026-00001 et statuts officiels', () => {
  const num = formatTransferNumber(1, Date.UTC(2026, 5, 15, 10, 0, 0));
  assert.equal(num, 'TRF-2026-00001');
  assert.equal(isValidTransferNumber(num), true);
  assert.equal(isValidTransferNumber('TRF-2026-0001'), false);
  assert.equal(getTransferStatusDisplayLabel('EN_ATTENTE'), 'EN ATTENTE');
  assert.equal(getTransferStatusDisplayLabel('EFFECTUE'), 'EFFECTUÉ');
  assert.equal(getTransferStatusDisplayLabel('VALIDE'), 'EFFECTUÉ');
  assert.equal(getTransferStatusDisplayLabel('REJETE'), 'REJETÉ');
});

test('Scénario normal : réservation au dépôt, puis sortie atomique dépôt et entrée boutique à la validation', async () => {
  const store = createTestStore();

  const tr = await executeCreateTransferInStore(store, depotManager, {
    destinationLocationId: 'boutique_1',
    items: [
      { productId: 'prod_1', quantity: 12 },
      { productId: 'prod_2', quantity: 5 },
    ],
    notes: 'Livraison matinée Plateau',
    nowMillis: Date.UTC(2026, 6, 1, 9, 0, 0),
  });

  assert.equal(tr.transferNumber, 'TRF-2026-00001');
  assert.equal(tr.status, 'EN_ATTENTE');
  assert.equal(tr.totalItemsCount, 17);

  // Stock réservé au dépôt, boutique non encore créditée
  const depotAfterCreate = store.stocks.get('depot_principal_prod_1')!;
  assert.equal(depotAfterCreate.currentStock, 50);
  assert.equal(depotAfterCreate.reservedStock, 12);
  assert.equal(depotAfterCreate.availableStock, 38);
  assert.equal(store.stocks.get('boutique_1_prod_1'), undefined);

  // Empêcher un deuxième transfert dépassant le stock disponible (50 - 12 = 38)
  await assert.rejects(
    () =>
      executeCreateTransferInStore(store, depotManager, {
        destinationLocationId: 'boutique_2',
        items: [{ productId: 'prod_1', quantity: 39 }],
      }),
    /Stock disponible insuffisant/
  );

  // Validation par le vendeur principal de Boutique 1
  const validated = await executeValidateTransferInStore(store, tr.id, leadSellerB1);
  assert.equal(validated.status, 'EFFECTUE');
  assert.equal(validated.totalReceivedCount, 17);
  assert.equal(validated.hasDiscrepancy, false);
  assert.equal(validated.reconciliationStatus, 'NON_REQUIS');

  const depotFinal = store.stocks.get('depot_principal_prod_1')!;
  assert.equal(depotFinal.currentStock, 38);
  assert.equal(depotFinal.reservedStock, 0);
  assert.equal(depotFinal.availableStock, 38);

  const b1Final = store.stocks.get('boutique_1_prod_1')!;
  assert.equal(b1Final.currentStock, 12);
  assert.equal(b1Final.availableStock, 12);

  // 4 mouvements historisés (2 sorties dépôt + 2 entrées boutique)
  assert.equal(store.movements.length, 4);
  assert.equal(store.movements.filter((m) => m.movementType === 'TRANSFERT_SORTIE').length, 2);
  assert.equal(store.movements.filter((m) => m.movementType === 'TRANSFERT_ENTREE').length, 2);
});

test('Quantités manquantes à la réception : conservation du stock sans disparition et rapprochement physique', async () => {
  const store = createTestStore();

  const tr = await executeCreateTransferInStore(store, depotManager, {
    destinationLocationId: 'boutique_2',
    items: [{ productId: 'prod_1', quantity: 10 }],
    notes: 'Expédition 10 sacs',
    nowMillis: Date.UTC(2026, 6, 2, 10, 0, 0),
  });

  // Doit exiger un commentaire si reçu (7) < envoyé (10)
  await assert.rejects(
    () =>
      executeValidateTransferInStore(store, tr.id, leadSellerB2, {
        receivedItems: [{ productId: 'prod_1', receivedQuantity: 7 }],
        receptionComment: '',
      }),
    /commentaire détaillant l’anomalie/i
  );

  // Validation partielle avec commentaire obligatoire
  const partial = await executeValidateTransferInStore(store, tr.id, leadSellerB2, {
    receivedItems: [
      {
        productId: 'prod_1',
        receivedQuantity: 7,
        observation: '3 sacs déchirés restés dans le camion',
      },
    ],
    receptionComment: '3 sacs manquants à la livraison',
  });

  assert.equal(partial.status, 'EFFECTUE');
  assert.equal(partial.totalReceivedCount, 7);
  assert.equal(partial.hasDiscrepancy, true);
  assert.equal(partial.reconciliationStatus, 'A_RAPPROCHER');

  // Vérification conservation : Boutique reçoit 7, Dépôt sort 7 et conserve 3 en réserve jusqu'au rapprochement
  assert.equal(store.stocks.get('boutique_2_prod_1')!.currentStock, 7);
  const depotMid = store.stocks.get('depot_principal_prod_1')!;
  assert.equal(depotMid.currentStock, 43); // 50 - 7 (les 3 unités n'ont PAS disparu!)
  assert.equal(depotMid.reservedStock, 3);
  assert.equal(depotMid.availableStock, 40);

  // Rapprochement physique : 2 sacs retournés au dépôt + 1 sac perdu/avarie (ajustement explicite)
  const reconciled = await executeReconcileTransferInStore(store, tr.id, depotManager, {
    lines: [{ productId: 'prod_1', returnedQuantity: 2, lostQuantity: 1 }],
    reconciliationNotes: '2 sacs revenus au dépôt, 1 sac perdu déclaré en avarie transport',
  });

  assert.equal(reconciled.reconciliationStatus, 'RAPPROCHE');
  const depotEnd = store.stocks.get('depot_principal_prod_1')!;
  assert.equal(depotEnd.currentStock, 42); // 50 - 7 livrés - 1 avarie justifiée
  assert.equal(depotEnd.reservedStock, 0);
  assert.equal(depotEnd.availableStock, 42);

  const adjMovements = store.movements.filter((m) => m.movementType === 'AJUSTEMENT');
  assert.equal(adjMovements.length, 1);
  assert.equal(adjMovements[0].quantity, -1);
});

test('Rejet d’un transfert : annulation de la réservation dépôt, stock boutique inchangé et rapprochement physique', async () => {
  const store = createTestStore();

  const tr = await executeCreateTransferInStore(store, depotManager, {
    destinationLocationId: 'boutique_1',
    items: [{ productId: 'prod_2', quantity: 8 }],
    notes: 'Envoi câbles',
    nowMillis: Date.UTC(2026, 6, 3, 11, 0, 0),
  });

  assert.equal(store.stocks.get('depot_principal_prod_2')!.reservedStock, 8);
  assert.equal(store.stocks.get('depot_principal_prod_2')!.availableStock, 12);

  // Motif obligatoire
  await assert.rejects(
    () =>
      executeRejectTransferInStore(store, tr.id, leadSellerB1, {
        rejectionReason: ' ',
      }),
    /motif du rejet/i
  );

  const rejected = await executeRejectTransferInStore(store, tr.id, leadSellerB1, {
    rejectionReason: 'Référence non commandée par Boutique 1',
    observedItems: [{ productId: 'prod_2', receivedQuantity: 8, observation: 'Colis intact refusé' }],
  });

  assert.equal(rejected.status, 'REJETE');
  assert.equal(rejected.reconciliationStatus, 'A_RAPPROCHER');

  // Stock boutique toujours absent / inchangé
  assert.equal(store.stocks.get('boutique_1_prod_2'), undefined);
  // Réservation dépôt annulée, aucune quantité perdue
  const depotAfterReject = store.stocks.get('depot_principal_prod_2')!;
  assert.equal(depotAfterReject.currentStock, 20);
  assert.equal(depotAfterReject.reservedStock, 0);
  assert.equal(depotAfterReject.availableStock, 20);

  // Clôture du rapprochement physique suite au retour total au dépôt
  const reconciled = await executeReconcileTransferInStore(store, tr.id, depotManager, {
    lines: [{ productId: 'prod_2', returnedQuantity: 8, lostQuantity: 0 }],
    reconciliationNotes: '8 rouleaux rentrés physiquement en rayon dépôt',
  });
  assert.equal(reconciled.reconciliationStatus, 'RAPPROCHE');
  assert.equal(store.stocks.get('depot_principal_prod_2')!.currentStock, 20);
});

test('Sécurité stricte RBAC et prévention des doubles validations concurrentes', async () => {
  const store = createTestStore();

  // 1. Vendeur principal / vendeur dépôt ne peuvent pas créer de transfert
  assert.equal(canRoleCreateTransfer('depot_manager'), true);
  assert.equal(canRoleCreateTransfer('boutique_lead_seller'), false);
  assert.equal(canRoleCreateTransfer('depot_seller'), false);

  await assert.rejects(
    () =>
      executeCreateTransferInStore(store, leadSellerB1, {
        destinationLocationId: 'boutique_1',
        items: [{ productId: 'prod_1', quantity: 5 }],
      }),
    /Seul le Manager du dépôt/
  );

  // 2. Destination invalide ou article inactif bloqués
  await assert.rejects(
    () =>
      executeCreateTransferInStore(store, depotManager, {
        destinationLocationId: 'depot_principal',
        items: [{ productId: 'prod_1', quantity: 5 }],
      }),
    /Destination invalide/
  );
  await assert.rejects(
    () =>
      executeCreateTransferInStore(store, depotManager, {
        destinationLocationId: 'boutique_1',
        items: [{ productId: 'prod_inactive', quantity: 1 }],
      }),
    /inactif/
  );

  const tr = await executeCreateTransferInStore(store, depotManager, {
    destinationLocationId: 'boutique_1',
    items: [{ productId: 'prod_1', quantity: 6 }],
    nowMillis: Date.UTC(2026, 6, 4, 14, 0, 0),
  });

  // 3. Le Manager ne peut JAMAIS approuver ou rejeter
  assert.equal(canRoleApproveOrRejectTransfer(depotManager, tr).allowed, false);
  await assert.rejects(
    () => executeValidateTransferInStore(store, tr.id, depotManager),
    /Manager du dépôt ne peut jamais/i
  );
  await assert.rejects(
    () =>
      executeRejectTransferInStore(store, tr.id, depotManager, {
        rejectionReason: 'Tentative manager',
      }),
    /Manager du dépôt ne peut jamais/i
  );

  // 4. Vendeur d'une autre boutique (Boutique 2) bloqué pour un transfert destiné à Boutique 1
  assert.equal(canRoleApproveOrRejectTransfer(leadSellerB2, tr).allowed, false);
  await assert.rejects(
    () => executeValidateTransferInStore(store, tr.id, leadSellerB2),
    /propre boutique/i
  );

  // 5. Vendeur dépôt bloqué
  assert.equal(canRoleApproveOrRejectTransfer(depotSeller, tr).allowed, false);

  // 6. Double validation concurrente : 1 seule réussit, la seconde échoue atomiquement
  const [res1, res2] = await Promise.allSettled([
    executeValidateTransferInStore(store, tr.id, leadSellerB1),
    executeValidateTransferInStore(store, tr.id, leadSellerB1),
  ]);

  const fulfilledCount = [res1, res2].filter((r) => r.status === 'fulfilled').length;
  const rejectedCount = [res1, res2].filter((r) => r.status === 'rejected').length;
  assert.equal(fulfilledCount, 1);
  assert.equal(rejectedCount, 1);

  // Stock boutique incrémenté UNE SEULE FOIS (+6 et non +12)
  assert.equal(store.stocks.get('boutique_1_prod_1')!.currentStock, 6);
  assert.equal(store.stocks.get('depot_principal_prod_1')!.currentStock, 44);
});
