import {
  AppNotificationModel,
  AppNotificationType,
  AuditLogModel,
  PageId,
  ProductModel,
  StockAlertConfigModel,
} from '../types';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from './stockAlerts';
import { formatAbidjanDateIso, getLocationLabel } from './salesEngine';

export type AuditActionCategory =
  | 'CATALOGUE'
  | 'UTILISATEURS'
  | 'VENTES'
  | 'RAPPORTS'
  | 'TRANSFERTS'
  | 'FINANCES'
  | 'STOCKS'
  | 'SECURITE';

export interface AuditActionMeta {
  code: string;
  label: string;
  category: AuditActionCategory;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS';
}

export const AUDIT_ACTION_META: Record<string, AuditActionMeta> = {
  PRODUCT_CREATED: {
    code: 'PRODUCT_CREATED',
    label: "Création d'article",
    category: 'CATALOGUE',
    severity: 'SUCCESS',
  },
  PRODUCT_UPDATED: {
    code: 'PRODUCT_UPDATED',
    label: "Modification d'article",
    category: 'CATALOGUE',
    severity: 'INFO',
  },
  PRODUCTS_IMPORTED_EXCEL: {
    code: 'PRODUCTS_IMPORTED_EXCEL',
    label: 'Import catalogue Excel',
    category: 'CATALOGUE',
    severity: 'INFO',
  },
  USER_CREATED: {
    code: 'USER_CREATED',
    label: "Création d'utilisateur",
    category: 'UTILISATEURS',
    severity: 'SUCCESS',
  },
  USER_DEACTIVATED: {
    code: 'USER_DEACTIVATED',
    label: "Désactivation d'utilisateur",
    category: 'UTILISATEURS',
    severity: 'CRITICAL',
  },
  USER_ACTIVATED: {
    code: 'USER_ACTIVATED',
    label: "Réactivation d'utilisateur",
    category: 'UTILISATEURS',
    severity: 'SUCCESS',
  },
  USER_UPDATED: {
    code: 'USER_UPDATED',
    label: "Modification d'utilisateur",
    category: 'UTILISATEURS',
    severity: 'INFO',
  },
  SUPER_ADMIN_BOOTSTRAPPED: {
    code: 'SUPER_ADMIN_BOOTSTRAPPED',
    label: 'Initialisation Super Admin',
    category: 'SECURITE',
    severity: 'WARNING',
  },
  PASSWORD_RESET: {
    code: 'PASSWORD_RESET',
    label: 'Réinitialisation mot de passe',
    category: 'SECURITE',
    severity: 'WARNING',
  },
  PASSWORD_CHANGED: {
    code: 'PASSWORD_CHANGED',
    label: 'Changement de mot de passe',
    category: 'SECURITE',
    severity: 'WARNING',
  },
  SALE_CREATED: {
    code: 'SALE_CREATED',
    label: 'Vente enregistrée',
    category: 'VENTES',
    severity: 'SUCCESS',
  },
  SALE_MODIFIED: {
    code: 'SALE_MODIFIED',
    label: 'Modification de vente (<= 30 min)',
    category: 'VENTES',
    severity: 'WARNING',
  },
  SALE_CANCELLED: {
    code: 'SALE_CANCELLED',
    label: 'Annulation de vente',
    category: 'VENTES',
    severity: 'CRITICAL',
  },
  SALE_DELETED: {
    code: 'SALE_DELETED',
    label: 'Suppression de vente',
    category: 'VENTES',
    severity: 'CRITICAL',
  },
  DAILY_REPORT_CREATED: {
    code: 'DAILY_REPORT_CREATED',
    label: 'Rapport journalier établi',
    category: 'RAPPORTS',
    severity: 'SUCCESS',
  },
  DAILY_REPORT_UPDATED: {
    code: 'DAILY_REPORT_UPDATED',
    label: "Modification d'un rapport",
    category: 'RAPPORTS',
    severity: 'WARNING',
  },
  DAILY_REPORT_SOFT_DELETED: {
    code: 'DAILY_REPORT_SOFT_DELETED',
    label: "Suppression d'un rapport",
    category: 'RAPPORTS',
    severity: 'CRITICAL',
  },
  TRANSFER_CREATED: {
    code: 'TRANSFER_CREATED',
    label: "Création d'un transfert",
    category: 'TRANSFERTS',
    severity: 'INFO',
  },
  TRANSFER_VALIDATED: {
    code: 'TRANSFER_VALIDATED',
    label: "Approbation d'un transfert",
    category: 'TRANSFERTS',
    severity: 'SUCCESS',
  },
  TRANSFER_REJECTED: {
    code: 'TRANSFER_REJECTED',
    label: "Rejet d'un transfert",
    category: 'TRANSFERTS',
    severity: 'CRITICAL',
  },
  TRANSFER_RECONCILED: {
    code: 'TRANSFER_RECONCILED',
    label: 'Rapprochement transfert',
    category: 'TRANSFERTS',
    severity: 'INFO',
  },
  EXPENSE_CREATED: {
    code: 'EXPENSE_CREATED',
    label: 'Dépense enregistrée',
    category: 'FINANCES',
    severity: 'INFO',
  },
  INVENTORY_VALIDATED: {
    code: 'INVENTORY_VALIDATED',
    label: 'Inventaire physique validé',
    category: 'STOCKS',
    severity: 'INFO',
  },
  TARGET_STOCK_UPDATED: {
    code: 'TARGET_STOCK_UPDATED',
    label: 'Quantités cibles réapprovisionnement',
    category: 'STOCKS',
    severity: 'INFO',
  },
  STOCK_ADJUSTED: {
    code: 'STOCK_ADJUSTED',
    label: 'Ajustement de stock',
    category: 'STOCKS',
    severity: 'WARNING',
  },
  STOCK_SUPPLIED: {
    code: 'STOCK_SUPPLIED',
    label: 'Approvisionnement de stock',
    category: 'STOCKS',
    severity: 'SUCCESS',
  },
  ALERT_FORMULA_UPDATED: {
    code: 'ALERT_FORMULA_UPDATED',
    label: 'Formule alertes stock modifiée',
    category: 'STOCKS',
    severity: 'INFO',
  },
};

export function getAuditActionMeta(action: string): AuditActionMeta {
  return (
    AUDIT_ACTION_META[action] || {
      code: action,
      label: action,
      category: 'SECURITE',
      severity: 'INFO',
    }
  );
}

export interface NotificationTypeMeta {
  type: AppNotificationType;
  label: string;
  targetPage: PageId;
  tone: 'info' | 'success' | 'warning' | 'danger';
}

export const NOTIFICATION_TYPE_META: Record<AppNotificationType, NotificationTypeMeta> = {
  TRANSFER_PENDING: {
    type: 'TRANSFER_PENDING',
    label: 'Nouveau transfert',
    targetPage: 'transferts',
    tone: 'info',
  },
  TRANSFER_RECEIVED: {
    type: 'TRANSFER_RECEIVED',
    label: 'Transfert approuvé',
    targetPage: 'transferts',
    tone: 'success',
  },
  TRANSFER_REJECTED: {
    type: 'TRANSFER_REJECTED',
    label: 'Transfert rejeté',
    targetPage: 'transferts',
    tone: 'danger',
  },
  TRANSFER_RECONCILED: {
    type: 'TRANSFER_RECONCILED',
    label: 'Transfert rapproché',
    targetPage: 'transferts',
    tone: 'info',
  },
  STOCK_LOW: {
    type: 'STOCK_LOW',
    label: 'Stock faible',
    targetPage: 'alertes',
    tone: 'warning',
  },
  STOCK_OUT: {
    type: 'STOCK_OUT',
    label: 'Rupture de stock',
    targetPage: 'alertes',
    tone: 'danger',
  },
  EXPENSE_CREATED: {
    type: 'EXPENSE_CREATED',
    label: 'Dépense enregistrée',
    targetPage: 'depenses',
    tone: 'info',
  },
  DAILY_REPORT_AVAILABLE: {
    type: 'DAILY_REPORT_AVAILABLE',
    label: 'Rapport journalier disponible',
    targetPage: 'rapports',
    tone: 'success',
  },
};

export function getNotificationTargetPage(notif: Pick<AppNotificationModel, 'type' | 'targetPage'>): PageId {
  if (notif.targetPage) return notif.targetPage;
  return NOTIFICATION_TYPE_META[notif.type]?.targetPage || 'dashboard';
}

export interface AuditLogBuilderInput {
  id: string;
  action: string;
  targetResource: string;
  operator: {
    uid: string;
    name?: string;
    email: string;
    role: string;
    matricule?: string;
  };
  locationId?: string;
  previousValue?: Record<string, unknown> | string | number | null;
  newValue?: Record<string, unknown> | string | number | null;
  reason?: string | null;
  details?: Record<string, unknown>;
  nowMs?: number;
}

export function buildAuditLogPayload(input: AuditLogBuilderInput): AuditLogModel {
  const ts = typeof input.nowMs === 'number' ? input.nowMs : Date.now();
  const cleanLocationId = input.locationId ? String(input.locationId).trim() : '';
  const cleanReason =
    input.reason !== undefined && input.reason !== null && String(input.reason).trim().length > 0
      ? String(input.reason).trim()
      : null;

  return {
    id: input.id,
    userId: input.operator.uid,
    userName: (input.operator.name || input.operator.email || 'Système').trim(),
    userEmail: input.operator.email,
    userMatricule: input.operator.matricule || '',
    userRole: input.operator.role,
    action: input.action,
    locationId: cleanLocationId,
    locationName: cleanLocationId ? getLocationLabel(cleanLocationId) : 'Global / Tous sites',
    targetResource: input.targetResource,
    previousValue: input.previousValue ?? null,
    newValue: input.newValue ?? null,
    reason: cleanReason,
    details: input.details || {},
    timestamp: new Date(ts).toISOString(),
    timestampMillis: ts,
  };
}

/**
 * Calcule uniquement les champs modifiés entre deux objets pour tracer proprement
 * previousValue et newValue dans le journal d'audit.
 */
export function computeObjectDiff(
  previousObj: Record<string, unknown>,
  nextObj: Record<string, unknown>,
  keys: string[]
): {
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
} {
  const prevDiff: Record<string, unknown> = {};
  const nextDiff: Record<string, unknown> = {};

  for (const key of keys) {
    const a = previousObj[key];
    const b = nextObj[key];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) {
      prevDiff[key] = a ?? null;
      nextDiff[key] = b ?? null;
    }
  }

  if (Object.keys(prevDiff).length === 0) {
    return { previousValue: null, newValue: null };
  }
  return { previousValue: prevDiff, newValue: nextDiff };
}

export interface StockAlertNotificationCandidate {
  product: Pick<ProductModel, 'id' | 'reference' | 'name' | 'minStockAlert' | 'maxStock' | 'customMinFormula' | 'isActive'>;
  locationId: string;
  previousStock: number | null;
  newStock: number;
  alertConfig?: Partial<StockAlertConfigModel>;
}

export interface StockNotificationSpec {
  type: 'STOCK_LOW' | 'STOCK_OUT';
  title: string;
  message: string;
  targetLocationId: string;
  targetPage: 'alertes';
  productId: string;
  productReference: string;
}

/**
 * Détermine si une variation de stock déclenche une notification "Stock faible" ou "Rupture de stock".
 * Évite les doublons lors d'opérations qui augmentent ou laissent un stock déjà normal.
 */
export function detectStockAlertNotification(
  input: StockAlertNotificationCandidate
): StockNotificationSpec | null {
  if (input.product.isActive === false) return null;

  const cfg = input.alertConfig || DEFAULT_STOCK_ALERT_CONFIG;
  const { qteMin, qteMax } = getEffectiveThresholds(input.product, cfg);
  const nextEval = evaluateLocationStockStatus(input.newStock, qteMin, qteMax, cfg);
  const prevEval =
    input.previousStock !== null
      ? evaluateLocationStockStatus(input.previousStock, qteMin, qteMax, cfg)
      : null;

  const locName = getLocationLabel(input.locationId);

  if (nextEval.level === 'RUPTURE') {
    const enteredRupture =
      prevEval === null || prevEval.level !== 'RUPTURE' || input.newStock < (input.previousStock ?? 0);
    if (!enteredRupture) return null;
    return {
      type: 'STOCK_OUT',
      title: `Rupture de stock : ${input.product.name}`,
      message: `${input.product.reference} est en rupture (0 unité) sur ${locName}. Seuil minimum : ${qteMin}.`,
      targetLocationId: input.locationId,
      targetPage: 'alertes',
      productId: input.product.id,
      productReference: input.product.reference,
    };
  }

  if (nextEval.level === 'FAIBLE' || nextEval.level === 'SOUS_MINIMUM') {
    const crossedOrDropped =
      prevEval === null ||
      (prevEval.level !== 'FAIBLE' && prevEval.level !== 'SOUS_MINIMUM' && prevEval.level !== 'RUPTURE') ||
      (input.previousStock !== null && input.newStock < input.previousStock);

    if (!crossedOrDropped) return null;
    return {
      type: 'STOCK_LOW',
      title: `${nextEval.label} : ${input.product.name}`,
      message: `${input.product.reference} ne compte plus que ${input.newStock} unité(s) sur ${locName} (Min : ${qteMin}).`,
      targetLocationId: input.locationId,
      targetPage: 'alertes',
      productId: input.product.id,
      productReference: input.product.reference,
    };
  }

  return null;
}

export interface AuditFilterOptions {
  searchTerm?: string;
  actionFilter?: string;
  categoryFilter?: AuditActionCategory | 'ALL';
  locationFilter?: string;
  roleFilter?: string;
  startDateIso?: string;
  endDateIso?: string;
}

export function filterAuditLogs(logs: AuditLogModel[], filters: AuditFilterOptions): AuditLogModel[] {
  const q = (filters.searchTerm || '').trim().toLowerCase();

  return logs.filter((log) => {
    if (filters.actionFilter && filters.actionFilter !== 'ALL' && log.action !== filters.actionFilter) {
      return false;
    }

    if (filters.categoryFilter && filters.categoryFilter !== 'ALL') {
      const meta = getAuditActionMeta(log.action);
      if (meta.category !== filters.categoryFilter) return false;
    }

    if (filters.locationFilter && filters.locationFilter !== 'ALL') {
      if ((log.locationId || '') !== filters.locationFilter) return false;
    }

    if (filters.roleFilter && filters.roleFilter !== 'ALL') {
      if (log.userRole !== filters.roleFilter) return false;
    }

    if (filters.startDateIso || filters.endDateIso) {
      const logDateIso = formatAbidjanDateIso(log.timestampMillis);
      if (filters.startDateIso && logDateIso < filters.startDateIso) return false;
      if (filters.endDateIso && logDateIso > filters.endDateIso) return false;
    }

    if (q) {
      const haystack = [
        log.userName,
        log.userEmail,
        log.userMatricule,
        log.userId,
        log.action,
        getAuditActionMeta(log.action).label,
        log.targetResource,
        log.locationName,
        log.reason,
        JSON.stringify(log.details || {}),
        JSON.stringify(log.previousValue ?? ''),
        JSON.stringify(log.newValue ?? ''),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

export interface NotificationFilterOptions {
  searchTerm?: string;
  typeFilter?: AppNotificationType | 'ALL';
  locationFilter?: string;
  unreadOnly?: boolean;
}

export function filterNotifications(
  notifications: AppNotificationModel[],
  filters: NotificationFilterOptions
): AppNotificationModel[] {
  const q = (filters.searchTerm || '').trim().toLowerCase();

  return notifications.filter((notif) => {
    if (filters.unreadOnly && notif.isRead) return false;
    if (filters.typeFilter && filters.typeFilter !== 'ALL' && notif.type !== filters.typeFilter) {
      return false;
    }
    if (filters.locationFilter && filters.locationFilter !== 'ALL') {
      if (notif.targetLocationId !== filters.locationFilter) return false;
    }
    if (q) {
      const haystack = [
        notif.title,
        notif.message,
        notif.transferNumber,
        notif.productReference,
        notif.referenceNumber,
        notif.actorName,
        NOTIFICATION_TYPE_META[notif.type]?.label,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
