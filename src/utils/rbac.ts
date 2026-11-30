import { PageId, UserModel, UserRole } from '../types';

export interface RolePermissionMatrix {
  allowedPages: PageId[];
  canAccessAllLocations: boolean;
  canManageUsers: boolean;
  canManagePasswords: boolean;
  canManageCatalog: boolean;
  canCreateTransfers: boolean;
  canValidateTransfers: boolean;
  canDeleteSales: boolean;
  canViewAuditLogs: boolean;
  canViewFinances: boolean;
  label: string;
  description: string;
}

export const ROLE_PERMISSIONS: Record<UserRole, RolePermissionMatrix> = {
  super_admin: {
    allowedPages: [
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
    ],
    canAccessAllLocations: true,
    canManageUsers: true,
    canManagePasswords: true,
    canManageCatalog: true,
    canCreateTransfers: true,
    canValidateTransfers: true,
    canDeleteSales: true,
    canViewAuditLogs: true,
    canViewFinances: true,
    label: 'Super Administrateur',
    description: 'Accès total multi-sites, gestion du personnel, mots de passe et sécurité',
  },
  depot_manager: {
    allowedPages: [
      'dashboard',
      'articles',
      'depot',
      'boutiques',
      'ventes',
      'rapports',
      'transferts',
      'depenses',
      'finances',
      'inventaires',
      'alertes',
      'historique',
      'parametres',
    ],
    canAccessAllLocations: true,
    canManageUsers: false,
    canManagePasswords: false,
    canManageCatalog: true,
    canCreateTransfers: true,
    canValidateTransfers: false, // Règle fondamentale : le manager ne valide jamais les réceptions
    canDeleteSales: true,
    canViewAuditLogs: true,
    canViewFinances: true,
    label: 'Manager du Dépôt',
    description: 'Accès aux données de tous les emplacements et création des transferts, sans gestion des comptes',
  },
  boutique_lead_seller: {
    allowedPages: [
      'dashboard',
      'articles',
      'boutiques',
      'ventes',
      'rapports',
      'transferts',
      'depenses',
      'inventaires',
      'alertes',
      'parametres',
    ],
    canAccessAllLocations: false,
    canManageUsers: false,
    canManagePasswords: false,
    canManageCatalog: false,
    canCreateTransfers: false,
    canValidateTransfers: true, // Uniquement pour sa boutique d'affectation
    canDeleteSales: false,
    canViewAuditLogs: false,
    canViewFinances: false,
    label: 'Vendeur Principal Boutique',
    description: 'Accès exclusif aux données de sa boutique et validation des réceptions entrantes',
  },
  depot_seller: {
    allowedPages: [
      'dashboard',
      'articles',
      'depot',
      'ventes',
      'rapports',
      'depenses',
      'alertes',
      'parametres',
    ],
    canAccessAllLocations: false,
    canManageUsers: false,
    canManagePasswords: false,
    canManageCatalog: false,
    canCreateTransfers: false,
    canValidateTransfers: false,
    canDeleteSales: false,
    canViewAuditLogs: false,
    canViewFinances: false,
    label: 'Vendeur du Dépôt',
    description: 'Accès exclusif aux données commerciales et dépenses du Dépôt Principal',
  },
};

export const VALID_LOCATIONS = ['depot_principal', 'boutique_1', 'boutique_2'] as const;

export function formatMatricule(sequence: number): string {
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `VND-${String(safeSeq).padStart(5, '0')}`;
}

export function isValidMatricule(matricule: string): boolean {
  return /^VND-\d{5}$/.test(matricule.trim());
}

export function canUserAccessPage(user: UserModel | null, pageId: PageId): boolean {
  if (!user || !user.isActive) return false;
  return ROLE_PERMISSIONS[user.role]?.allowedPages.includes(pageId) ?? false;
}

export function canUserAccessLocation(user: UserModel | null, locationId: string): boolean {
  if (!user || !user.isActive) return false;
  if (ROLE_PERMISSIONS[user.role]?.canAccessAllLocations) {
    return VALID_LOCATIONS.includes(locationId as any);
  }
  return user.assignedLocationId === locationId;
}

export function canUserManageUsers(user: UserModel | null): boolean {
  if (!user || !user.isActive) return false;
  return ROLE_PERMISSIONS[user.role]?.canManageUsers ?? false;
}

export function canUserResetPassword(user: UserModel | null): boolean {
  if (!user || !user.isActive) return false;
  return ROLE_PERMISSIONS[user.role]?.canManagePasswords ?? false;
}

export function canUserCreateTransfer(user: UserModel | null): boolean {
  if (!user || !user.isActive) return false;
  return ROLE_PERMISSIONS[user.role]?.canCreateTransfers ?? false;
}

export function canUserValidateTransfer(user: UserModel | null, destinationLocationId: string): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'depot_manager' || user.role === 'depot_seller') return false;
  if (user.role === 'super_admin') return true;
  if (user.role === 'boutique_lead_seller') {
    return user.assignedLocationId === destinationLocationId;
  }
  return false;
}

export function canUserDeleteSale(user: UserModel | null): boolean {
  if (!user || !user.isActive) return false;
  return ROLE_PERMISSIONS[user.role]?.canDeleteSales ?? false;
}

export function canUserRecordExpenseForLocation(
  user: UserModel | null,
  locationId: string
): boolean {
  if (!user || !user.isActive) return false;
  if (!VALID_LOCATIONS.includes(locationId as any)) return false;
  if (user.role === 'super_admin' || user.role === 'depot_manager') return true;
  if (user.role === 'boutique_lead_seller') {
    return user.assignedLocationId === locationId && locationId !== 'depot_principal';
  }
  if (user.role === 'depot_seller') {
    return user.assignedLocationId === 'depot_principal' && locationId === 'depot_principal';
  }
  return false;
}

export interface StaffPayloadInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: UserRole;
  assignedLocationId: string;
  isActive: boolean;
}

export function validateStaffPayload(input: StaffPayloadInput): { valid: boolean; error?: string } {
  if (!input.lastName?.trim() || !input.firstName?.trim()) {
    return { valid: false, error: 'Le nom et le prénom sont obligatoires.' };
  }
  if (!input.email?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    return { valid: false, error: 'Adresse email professionnelle invalide.' };
  }
  if (!input.phone?.trim() || input.phone.trim().length < 6) {
    return { valid: false, error: 'Numéro de téléphone invalide.' };
  }
  if (!(input.role in ROLE_PERMISSIONS)) {
    return { valid: false, error: 'Rôle utilisateur invalide.' };
  }
  if (!VALID_LOCATIONS.includes(input.assignedLocationId as any)) {
    return { valid: false, error: 'Emplacement d’affectation invalide.' };
  }
  if ((input.role === 'depot_manager' || input.role === 'depot_seller') && input.assignedLocationId !== 'depot_principal') {
    return {
      valid: false,
      error: 'Le Manager du dépôt et le Vendeur du dépôt doivent obligatoirement être affectés au Dépôt Principal.',
    };
  }
  if (input.role === 'boutique_lead_seller' && input.assignedLocationId === 'depot_principal') {
    return {
      valid: false,
      error: 'Un Vendeur Principal doit obligatoirement être affecté à Boutique 1 ou Boutique 2.',
    };
  }
  return { valid: true };
}

export function canActorModifyUserRoleOrLocation(
  actor: UserModel | null,
  targetUid: string,
  updates: Partial<Pick<UserModel, 'role' | 'assignedLocationId' | 'isActive'>>
): { allowed: boolean; error?: string } {
  if (!actor || !actor.isActive) {
    return { allowed: false, error: 'Session inactive.' };
  }
  if (actor.role !== 'super_admin') {
    return {
      allowed: false,
      error: 'Seul le Super Administrateur peut modifier un rôle, une affectation ou un statut de compte.',
    };
  }
  if (actor.id === targetUid && updates.isActive === false) {
    return {
      allowed: false,
      error: 'Un Super Administrateur ne peut pas désactiver son propre compte.',
    };
  }
  if (actor.id === targetUid && updates.role && updates.role !== 'super_admin') {
    return {
      allowed: false,
      error: 'Un Super Administrateur ne peut pas rétrograder son propre rôle.',
    };
  }
  return { allowed: true };
}
