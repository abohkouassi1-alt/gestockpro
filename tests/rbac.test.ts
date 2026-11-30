import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatMatricule,
  isValidMatricule,
  canUserAccessPage,
  canUserAccessLocation,
  canUserManageUsers,
  canUserResetPassword,
  canUserCreateTransfer,
  canUserValidateTransfer,
  canUserDeleteSale,
  validateStaffPayload,
  canActorModifyUserRoleOrLocation,
  canUserRecordExpenseForLocation,
} from '../src/utils/rbac.ts';
import type { PageId, UserModel } from '../src/types/index.ts';

const ALL_PAGES: PageId[] = [
  'dashboard',
  'articles',
  'depot',
  'boutiques',
  'ventes',
  'rapports',
  'transferts',
  'depenses',
  'finances',
  'personnel',
  'inventaires',
  'alertes',
  'historique',
  'parametres',
];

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

const leadSellerB2: UserModel = {
  id: 'uid_b2',
  matricule: 'VND-00004',
  firstName: 'Mamadou',
  lastName: 'DIABATE',
  displayName: 'Mamadou DIABATE',
  email: 'vendeur.b2@gestockpro.ci',
  phone: '+225 01 11 22 33 44',
  role: 'boutique_lead_seller',
  assignedLocationId: 'boutique_2',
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

const inactiveSeller: UserModel = {
  ...leadSellerB1,
  id: 'uid_inactive',
  matricule: 'VND-00006',
  isActive: false,
};

test('Matricule format VND-00001 generation & validation', () => {
  assert.equal(formatMatricule(1), 'VND-00001');
  assert.equal(formatMatricule(25), 'VND-00025');
  assert.equal(formatMatricule(12345), 'VND-12345');
  assert.equal(isValidMatricule('VND-00001'), true);
  assert.equal(isValidMatricule('EMP-2026-0001'), false);
  assert.equal(isValidMatricule('VND-001'), false);
});

test('Scénario 1 : Super Administrateur dispose d’un accès total et exclusif sur le personnel/mots de passe', () => {
  for (const page of ALL_PAGES) {
    assert.equal(canUserAccessPage(superAdmin, page), true, `Super Admin doit accéder à ${page}`);
  }
  assert.equal(canUserAccessLocation(superAdmin, 'depot_principal'), true);
  assert.equal(canUserAccessLocation(superAdmin, 'boutique_1'), true);
  assert.equal(canUserAccessLocation(superAdmin, 'boutique_2'), true);
  assert.equal(canUserManageUsers(superAdmin), true);
  assert.equal(canUserResetPassword(superAdmin), true);
  assert.equal(canUserCreateTransfer(superAdmin), true);
  assert.equal(canUserValidateTransfer(superAdmin, 'boutique_1'), true);
  assert.equal(canUserDeleteSale(superAdmin), true);

  // Ne peut pas se désactiver ou se rétrograder lui-même
  assert.equal(canActorModifyUserRoleOrLocation(superAdmin, superAdmin.id, { isActive: false }).allowed, false);
  assert.equal(canActorModifyUserRoleOrLocation(superAdmin, superAdmin.id, { role: 'depot_manager' }).allowed, false);
  assert.equal(canActorModifyUserRoleOrLocation(superAdmin, depotManager.id, { isActive: false }).allowed, true);
});

test('Scénario 2 : Manager du Dépôt accède à tous les emplacements sans gestion des comptes ni validation de réception', () => {
  assert.equal(canUserAccessLocation(depotManager, 'depot_principal'), true);
  assert.equal(canUserAccessLocation(depotManager, 'boutique_1'), true);
  assert.equal(canUserAccessLocation(depotManager, 'boutique_2'), true);

  assert.equal(canUserAccessPage(depotManager, 'personnel'), false);
  assert.equal(canUserAccessPage(depotManager, 'finances'), true);
  assert.equal(canUserAccessPage(depotManager, 'historique'), true);
  assert.equal(canUserAccessPage(depotManager, 'transferts'), true);

  assert.equal(canUserManageUsers(depotManager), false);
  assert.equal(canUserResetPassword(depotManager), false);
  assert.equal(canUserCreateTransfer(depotManager), true);
  assert.equal(canUserValidateTransfer(depotManager, 'boutique_1'), false);
  assert.equal(canUserValidateTransfer(depotManager, 'boutique_2'), false);
  assert.equal(canUserDeleteSale(depotManager), true);
  assert.equal(canActorModifyUserRoleOrLocation(depotManager, leadSellerB1.id, { role: 'super_admin' }).allowed, false);
});

test('Scénario 3 : Vendeurs Principaux (Boutique 1 & Boutique 2) isolés exclusivement sur leur boutique', () => {
  assert.equal(canUserAccessLocation(leadSellerB1, 'boutique_1'), true);
  assert.equal(canUserAccessLocation(leadSellerB1, 'boutique_2'), false);
  assert.equal(canUserAccessLocation(leadSellerB1, 'depot_principal'), false);

  assert.equal(canUserAccessLocation(leadSellerB2, 'boutique_2'), true);
  assert.equal(canUserAccessLocation(leadSellerB2, 'boutique_1'), false);
  assert.equal(canUserAccessLocation(leadSellerB2, 'depot_principal'), false);

  // Validation de réception strictement limitée à la boutique d'affectation
  assert.equal(canUserValidateTransfer(leadSellerB1, 'boutique_1'), true);
  assert.equal(canUserValidateTransfer(leadSellerB1, 'boutique_2'), false);
  assert.equal(canUserValidateTransfer(leadSellerB2, 'boutique_2'), true);
  assert.equal(canUserValidateTransfer(leadSellerB2, 'boutique_1'), false);

  // Restrictions modules & administration
  assert.equal(canUserAccessPage(leadSellerB1, 'boutiques'), true);
  assert.equal(canUserAccessPage(leadSellerB1, 'transferts'), true);
  assert.equal(canUserAccessPage(leadSellerB1, 'depot'), false);
  assert.equal(canUserAccessPage(leadSellerB1, 'finances'), false);
  assert.equal(canUserAccessPage(leadSellerB1, 'personnel'), false);
  assert.equal(canUserAccessPage(leadSellerB1, 'historique'), false);
  assert.equal(canUserCreateTransfer(leadSellerB1), false);
  assert.equal(canUserManageUsers(leadSellerB1), false);
  assert.equal(canUserResetPassword(leadSellerB1), false);
  assert.equal(canUserDeleteSale(leadSellerB1), false);
});

test('Scénario 4 : Vendeur du Dépôt limité aux données commerciales du Dépôt Principal uniquement', () => {
  assert.equal(canUserAccessLocation(depotSeller, 'depot_principal'), true);
  assert.equal(canUserAccessLocation(depotSeller, 'boutique_1'), false);
  assert.equal(canUserAccessLocation(depotSeller, 'boutique_2'), false);

  const allowedDepotSellerPages: PageId[] = [
    'dashboard',
    'articles',
    'depot',
    'ventes',
    'rapports',
    'depenses',
    'alertes',
    'parametres',
  ];
  const forbiddenDepotSellerPages: PageId[] = [
    'boutiques',
    'transferts',
    'finances',
    'personnel',
    'inventaires',
    'historique',
  ];

  for (const p of allowedDepotSellerPages) {
    assert.equal(canUserAccessPage(depotSeller, p), true, `Vendeur dépôt doit accéder à ${p}`);
  }
  for (const p of forbiddenDepotSellerPages) {
    assert.equal(canUserAccessPage(depotSeller, p), false, `Vendeur dépôt NE doit PAS accéder à ${p}`);
  }

  assert.equal(canUserCreateTransfer(depotSeller), false);
  assert.equal(canUserValidateTransfer(depotSeller, 'boutique_1'), false);
  assert.equal(canUserManageUsers(depotSeller), false);
  assert.equal(canUserResetPassword(depotSeller), false);
  assert.equal(canUserDeleteSale(depotSeller), false);

  // Permissions d'enregistrement des dépenses par emplacement
  assert.equal(canUserRecordExpenseForLocation(superAdmin, 'depot_principal'), true);
  assert.equal(canUserRecordExpenseForLocation(superAdmin, 'boutique_1'), true);
  assert.equal(canUserRecordExpenseForLocation(depotManager, 'boutique_2'), true);
  assert.equal(canUserRecordExpenseForLocation(leadSellerB1, 'boutique_1'), true);
  assert.equal(canUserRecordExpenseForLocation(leadSellerB1, 'boutique_2'), false);
  assert.equal(canUserRecordExpenseForLocation(leadSellerB1, 'depot_principal'), false);
  assert.equal(canUserRecordExpenseForLocation(depotSeller, 'depot_principal'), true);
  assert.equal(canUserRecordExpenseForLocation(depotSeller, 'boutique_1'), false);
  assert.equal(canUserRecordExpenseForLocation(inactiveSeller, 'boutique_1'), false);
});

test('Scénario 5 : Compte désactivé bloqué et validation stricte des créations/affectations', () => {
  for (const page of ALL_PAGES) {
    assert.equal(canUserAccessPage(inactiveSeller, page), false);
  }
  assert.equal(canUserAccessLocation(inactiveSeller, 'boutique_1'), false);
  assert.equal(canUserValidateTransfer(inactiveSeller, 'boutique_1'), false);

  // Cohérence rôle <-> emplacement
  assert.equal(
    validateStaffPayload({
      firstName: 'Jean',
      lastName: 'KOUAME',
      email: 'jean@gestockpro.ci',
      phone: '+225 07 00 11 22',
      role: 'depot_seller',
      assignedLocationId: 'boutique_1',
      isActive: true,
    }).valid,
    false
  );
  assert.equal(
    validateStaffPayload({
      firstName: 'Jean',
      lastName: 'KOUAME',
      email: 'jean@gestockpro.ci',
      phone: '+225 07 00 11 22',
      role: 'boutique_lead_seller',
      assignedLocationId: 'depot_principal',
      isActive: true,
    }).valid,
    false
  );
  assert.equal(
    validateStaffPayload({
      firstName: 'Jean',
      lastName: 'KOUAME',
      email: 'jean@gestockpro.ci',
      phone: '+225 07 00 11 22',
      role: 'depot_seller',
      assignedLocationId: 'depot_principal',
      isActive: true,
    }).valid,
    true
  );
});

test('Sécurité Firestore Rules : interdiction de stocker des mots de passe en clair, default-deny et règles métier strictes', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rulesContent = fs.readFileSync(rulesPath, 'utf-8');

  assert.match(rulesContent, /allow read, write: if false;/);
  assert.match(rulesContent, /hasNoPlaintextPasswordFields/);
  assert.match(rulesContent, /sign_in_provider != 'anonymous'/);
  assert.match(rulesContent, /isActive == true/);
  assert.match(rulesContent, /isRoleConsistentWithLocation/);
  assert.match(rulesContent, /\^VND-\\\\d\{5\}\$/);
  assert.match(rulesContent, /\^ART-\\\\d\{6\}\$/);
  assert.match(rulesContent, /\^DEP-\\\\d\{4\}-\\\\d\{5\}\$/);
  assert.match(rulesContent, /request\.resource\.data\.availableStock == request\.resource\.data\.currentStock - request\.resource\.data\.reservedStock/);
  assert.match(rulesContent, /request\.time\.toMillis\(\) <= resource\.data\.createdAtMillis \+ 1800000/);
  assert.match(rulesContent, /request\.resource\.data\.reason\.size\(\) >= 3/);
  assert.match(rulesContent, /allow update, delete: if false;/);
});
