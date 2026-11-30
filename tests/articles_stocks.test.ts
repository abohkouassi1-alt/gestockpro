import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  calculateMinQuantity,
  evaluateLocationStockStatus,
  formatArticleReference,
  isValidArticleReference,
  validateArticlePayload,
  validateStockAdjustment,
} from '../src/utils/stockAlerts';
import { parseArticlesExcelBuffer } from '../src/utils/exportImport';
import { UserModel } from '../src/types';

function makeActor(overrides: Partial<UserModel>): UserModel {
  return {
    id: 'uid-test',
    matricule: 'VND-00001',
    firstName: 'Test',
    lastName: 'USER',
    displayName: 'Test USER',
    email: 'test@gestockpro.ci',
    phone: '+2250700000000',
    role: 'super_admin',
    assignedLocationId: 'depot_principal',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('formatArticleReference génère strictement le format ART-000001 à 6 chiffres', () => {
  assert.equal(formatArticleReference(1), 'ART-000001');
  assert.equal(formatArticleReference(42), 'ART-000042');
  assert.equal(formatArticleReference(123456), 'ART-123456');
  assert.equal(isValidArticleReference('ART-000001'), true);
  assert.equal(isValidArticleReference('ART-00001'), false);
});

test('calculateMinQuantity applique qteMin = qteMax - 3 par défaut avec contrôle anti-négatif', () => {
  assert.equal(calculateMinQuantity(20, DEFAULT_STOCK_ALERT_CONFIG), 17);
  assert.equal(calculateMinQuantity(3, DEFAULT_STOCK_ALERT_CONFIG), 0);
  // Anti-négatif si qteMax < 3
  assert.equal(calculateMinQuantity(2, DEFAULT_STOCK_ALERT_CONFIG), 0);
  assert.equal(calculateMinQuantity(0, DEFAULT_STOCK_ALERT_CONFIG), 0);

  // Formule configurable : soustraction personnalisée et pourcentage
  assert.equal(
    calculateMinQuantity(20, { formulaMode: 'SUBTRACT', subtractOffset: 5 }),
    15
  );
  assert.equal(
    calculateMinQuantity(20, { formulaMode: 'PERCENTAGE', percentageOfMax: 25 }),
    5
  );
  assert.equal(
    calculateMinQuantity(10, { formulaMode: 'MANUAL' }, 4),
    4
  );
});

test('evaluateLocationStockStatus distingue les 5 niveaux + NON_AFFECTE indépendamment par site', () => {
  const qteMax = 10;
  const qteMin = calculateMinQuantity(qteMax, DEFAULT_STOCK_ALERT_CONFIG); // 7
  assert.equal(qteMin, 7);

  // Article au dépôt sans être présent en boutique -> NON_AFFECTE
  const boutiqueAbsente = evaluateLocationStockStatus(null, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(boutiqueAbsente.level, 'NON_AFFECTE');
  assert.equal(boutiqueAbsente.isAlert, false);

  // 1. Rupture (0)
  const rupture = evaluateLocationStockStatus(0, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(rupture.level, 'RUPTURE');
  assert.equal(rupture.label, 'Rupture');

  // 2. Stock sous le minimum (1..6)
  const sousMin = evaluateLocationStockStatus(5, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(sousMin.level, 'SOUS_MINIMUM');
  assert.equal(sousMin.label, 'Stock sous le minimum');
  assert.equal(sousMin.deficitToMin, 2);

  // 3. Stock faible (7..8 avec buffer 1)
  const faible = evaluateLocationStockStatus(7, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(faible.level, 'FAIBLE');
  assert.equal(faible.label, 'Stock faible');

  // 4. Stock normal (9..10)
  const normal = evaluateLocationStockStatus(9, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(normal.level, 'NORMAL');
  assert.equal(normal.label, 'Stock normal');
  assert.equal(normal.isAlert, false);

  // 5. Stock supérieur au maximum (> 10)
  const surstock = evaluateLocationStockStatus(15, qteMin, qteMax, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(surstock.level, 'SURSTOCK');
  assert.equal(surstock.label, 'Stock supérieur au maximum');
  assert.equal(surstock.excessOverMax, 5);
});

test('validateArticlePayload vérifie tous les champs obligatoires et calcule qteMin', () => {
  const valid = validateArticlePayload({
    name: 'Fer à Béton 12mm',
    category: 'Matériaux',
    characteristics: 'Barre 12m haute adhérence',
    unit: 'Barre',
    purchasePrice: 3500,
    sellingPrice: 4500,
    maxStock: 30,
    initialDepotStock: 25,
  });

  assert.equal(valid.minStockAlert, 27);
  assert.equal(valid.maxStock, 30);
  assert.equal(valid.initialDepotStock, 25);

  assert.throws(() =>
    validateArticlePayload({
      name: 'A',
      category: 'Matériaux',
      purchasePrice: 1000,
      sellingPrice: 1500,
      maxStock: 10,
    })
  );
  assert.throws(() =>
    validateArticlePayload({
      name: 'Ciment',
      category: 'Matériaux',
      purchasePrice: -10,
      sellingPrice: 1500,
      maxStock: 10,
    })
  );
});

test('validateStockAdjustment impose autorisation par rôle/site et justification obligatoire', () => {
  const admin = makeActor({ role: 'super_admin' });
  const manager = makeActor({ role: 'depot_manager', assignedLocationId: 'depot_principal' });
  const leadB1 = makeActor({ role: 'boutique_lead_seller', assignedLocationId: 'boutique_1' });
  const depotSeller = makeActor({ role: 'depot_seller', assignedLocationId: 'depot_principal' });

  // Motif vide ou trop court refusé même pour Admin
  assert.throws(() => validateStockAdjustment(admin, 'depot_principal', 10, ''));
  assert.throws(() => validateStockAdjustment(admin, 'depot_principal', 10, 'ok'));

  // Vendeur dépôt refusé pour ajustement manuel
  assert.throws(() =>
    validateStockAdjustment(depotSeller, 'depot_principal', 10, 'Correction inventaire')
  );

  // Lead seller Boutique 1 autorisé sur Boutique 1, refusé sur Boutique 2 & Dépôt
  const okLead = validateStockAdjustment(leadB1, 'boutique_1', 12, 'Casse déclarée rayon 2');
  assert.equal(okLead.cleanNewStock, 12);
  assert.throws(() => validateStockAdjustment(leadB1, 'boutique_2', 12, 'Casse déclarée rayon 2'));
  assert.throws(() => validateStockAdjustment(leadB1, 'depot_principal', 12, 'Casse déclarée'));

  // Manager et Super Admin autorisés avec justification
  assert.equal(
    validateStockAdjustment(manager, 'depot_principal', 50, 'Réception BL-2026-01').cleanNewStock,
    50
  );
});

test('parseArticlesExcelBuffer analyse un classeur Excel, valide les lignes et calcule qteMin par défaut', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet([
    {
      nomART: 'Peinture Mate 20L',
      catART: 'Peinture',
      caractART: 'Blanc mat lavable',
      unite: 'Seau',
      prixACHT: 18000,
      prixVENT: 23500,
      qteMax: 12,
      stockInitialDepot: 10,
    },
    {
      nomART: 'Article Invalide Prix Négatif',
      catART: 'Divers',
      prixACHT: -500,
      prixVENT: 1000,
      qteMax: 5,
    },
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Articles');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  const result = parseArticlesExcelBuffer(buf, DEFAULT_STOCK_ALERT_CONFIG);
  assert.equal(result.totalRowsRead, 2);
  assert.equal(result.validRows.length, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.validRows[0].name, 'Peinture Mate 20L');
  assert.equal(result.validRows[0].minStockAlert, 9); // 12 - 3 = 9
  assert.equal(result.validRows[0].initialDepotStock, 10);
});
