import {
  ProductModel,
  StockAlertConfigModel,
  StockAlertLevel,
  UserModel,
} from '../types';

export const DEFAULT_STOCK_ALERT_CONFIG: StockAlertConfigModel = {
  id: 'stock_alerts',
  formulaMode: 'SUBTRACT',
  subtractOffset: 3,
  percentageOfMax: 30,
  lowStockBuffer: 1,
  updatedAt: new Date(0).toISOString(),
};

/**
 * Formate un numéro séquentiel au standard serveur ART-000001 (6 chiffres).
 */
export function formatArticleReference(sequenceNumber: number): string {
  const safeSeq = Math.max(1, Math.floor(Number(sequenceNumber) || 1));
  return `ART-${String(safeSeq).padStart(6, '0')}`;
}

export function isValidArticleReference(ref: string): boolean {
  return /^ART-\d{6}$/.test(String(ref || '').trim());
}

/**
 * Calcule qteMin selon la formule configurée.
 * Par défaut : qteMin = Math.max(0, qteMax - 3) avec contrôle anti-négatif.
 */
export function calculateMinQuantity(
  qteMax: number,
  config?: Partial<StockAlertConfigModel>,
  manualMin?: number
): number {
  const safeMax = Math.max(0, Math.floor(Number(qteMax) || 0));
  const mode = config?.formulaMode || DEFAULT_STOCK_ALERT_CONFIG.formulaMode;

  if (mode === 'MANUAL') {
    const rawManual =
      manualMin !== undefined && !Number.isNaN(Number(manualMin))
        ? Math.floor(Number(manualMin))
        : Math.max(0, safeMax - (config?.subtractOffset ?? 3));
    return Math.max(0, Math.min(safeMax, rawManual));
  }

  if (mode === 'PERCENTAGE') {
    const pct = Math.max(0, Math.min(100, Number(config?.percentageOfMax ?? 30)));
    return Math.max(0, Math.min(safeMax, Math.round((safeMax * pct) / 100)));
  }

  // Default: SUBTRACT -> qteMin = qteMax - offset (default offset = 3), clamped >= 0
  const offset = Math.max(0, Math.floor(Number(config?.subtractOffset ?? 3)));
  return Math.max(0, safeMax - offset);
}

/**
 * Résout les seuils effectifs (qteMin, qteMax) d'un article selon la configuration globale
 * ou une surcharge manuelle par article.
 */
export function getEffectiveThresholds(
  product: Pick<ProductModel, 'minStockAlert' | 'maxStock' | 'customMinFormula'>,
  config?: Partial<StockAlertConfigModel>
): { qteMin: number; qteMax: number } {
  const fallbackMax = Math.max(0, Math.floor(Number(product.minStockAlert ?? 0) + 3));
  const qteMax = Math.max(
    0,
    Math.floor(
      product.maxStock !== undefined && product.maxStock !== null && !Number.isNaN(Number(product.maxStock))
        ? Number(product.maxStock)
        : fallbackMax
    )
  );

  if (product.customMinFormula === 'MANUAL') {
    const manualMin = Math.max(0, Math.min(qteMax, Math.floor(Number(product.minStockAlert ?? 0))));
    return { qteMin: manualMin, qteMax };
  }

  if (product.customMinFormula === 'SUBTRACT' || product.customMinFormula === 'PERCENTAGE') {
    const qteMin = calculateMinQuantity(
      qteMax,
      { ...config, formulaMode: product.customMinFormula },
      product.minStockAlert
    );
    return { qteMin, qteMax };
  }

  const effectiveMode = config?.formulaMode || DEFAULT_STOCK_ALERT_CONFIG.formulaMode;
  if (effectiveMode === 'MANUAL') {
    const manualMin = Math.max(0, Math.min(qteMax, Math.floor(Number(product.minStockAlert ?? 0))));
    return { qteMin: manualMin, qteMax };
  }

  const qteMin = calculateMinQuantity(qteMax, config, product.minStockAlert);
  return { qteMin, qteMax };
}

export interface StockAlertEvaluation {
  level: StockAlertLevel;
  label: string;
  shortLabel: string;
  isAlert: boolean;
  isCritical: boolean;
  severityRank: number;
  badgeClass: string;
  rowClass: string;
  deficitToMin: number;
  excessOverMax: number;
}

/**
 * Évalue indépendamment l'état du stock sur un emplacement donné selon les 5 niveaux requis :
 * 1. Rupture (qty <= 0)
 * 2. Stock sous le minimum (0 < qty < qteMin)
 * 3. Stock faible (qteMin <= qty <= lowUpperBound)
 * 4. Stock normal (lowUpperBound < qty <= qteMax)
 * 5. Stock supérieur au maximum (qty > qteMax)
 * + NON_AFFECTE si l'article existe au dépôt sans être encore présent dans la boutique.
 */
export function evaluateLocationStockStatus(
  currentStock: number | null | undefined,
  qteMin: number,
  qteMax: number,
  config?: Partial<StockAlertConfigModel>
): StockAlertEvaluation {
  if (currentStock === null || currentStock === undefined) {
    return {
      level: 'NON_AFFECTE',
      label: 'Non présent sur ce site',
      shortLabel: 'Non présent',
      isAlert: false,
      isCritical: false,
      severityRank: 99,
      badgeClass: 'bg-slate-100 text-slate-500 border-slate-200',
      rowClass: '',
      deficitToMin: 0,
      excessOverMax: 0,
    };
  }

  const qty = Math.max(0, Number(currentStock) || 0);
  const safeMax = Math.max(0, Math.floor(Number(qteMax) || 0));
  const safeMin = Math.max(0, Math.min(safeMax, Math.floor(Number(qteMin) || 0)));
  const lowBuffer = Math.max(0, Math.floor(Number(config?.lowStockBuffer ?? DEFAULT_STOCK_ALERT_CONFIG.lowStockBuffer)));

  if (qty <= 0) {
    return {
      level: 'RUPTURE',
      label: 'Rupture',
      shortLabel: 'Rupture',
      isAlert: true,
      isCritical: true,
      severityRank: 0,
      badgeClass: 'bg-red-600 text-white border-red-700',
      rowClass: 'bg-red-50/50',
      deficitToMin: Math.max(1, safeMin),
      excessOverMax: 0,
    };
  }

  if (qty > safeMax) {
    return {
      level: 'SURSTOCK',
      label: 'Stock supérieur au maximum',
      shortLabel: 'Sup. au max',
      isAlert: true,
      isCritical: false,
      severityRank: 3,
      badgeClass: 'bg-purple-100 text-purple-900 border-purple-300',
      rowClass: 'bg-purple-50/30',
      deficitToMin: 0,
      excessOverMax: qty - safeMax,
    };
  }

  if (qty < safeMin) {
    return {
      level: 'SOUS_MINIMUM',
      label: 'Stock sous le minimum',
      shortLabel: 'Sous minimum',
      isAlert: true,
      isCritical: true,
      severityRank: 1,
      badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
      rowClass: 'bg-orange-50/40',
      deficitToMin: safeMin - qty,
      excessOverMax: 0,
    };
  }

  // Ici safeMin <= qty <= safeMax et qty > 0.
  // Si safeMax > safeMin, on borne la zone "faible" à au plus (safeMax - 1) afin de laisser au moins safeMax en "Stock normal".
  const lowUpperBound =
    safeMax > safeMin
      ? Math.min(safeMax - 1, safeMin + lowBuffer)
      : safeMin;

  if (qty <= lowUpperBound) {
    return {
      level: 'FAIBLE',
      label: 'Stock faible',
      shortLabel: 'Faible',
      isAlert: true,
      isCritical: false,
      severityRank: 2,
      badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
      rowClass: 'bg-amber-50/30',
      deficitToMin: 0,
      excessOverMax: 0,
    };
  }

  return {
    level: 'NORMAL',
    label: 'Stock normal',
    shortLabel: 'Normal',
    isAlert: false,
    isCritical: false,
    severityRank: 4,
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    rowClass: '',
    deficitToMin: 0,
    excessOverMax: 0,
  };
}

export interface ArticleValidationInput {
  name: string;
  characteristics?: string;
  category: string;
  unit?: string;
  purchasePrice: number;
  sellingPrice: number;
  maxStock: number;
  minStockAlert?: number;
  customMinFormula?: 'GLOBAL' | StockAlertConfigModel['formulaMode'];
  isActive?: boolean;
  initialDepotStock?: number;
}

export interface ValidatedArticlePayload {
  name: string;
  characteristics: string;
  category: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  maxStock: number;
  minStockAlert: number;
  customMinFormula: 'GLOBAL' | StockAlertConfigModel['formulaMode'];
  isActive: boolean;
  initialDepotStock: number;
}

export function validateArticlePayload(
  input: ArticleValidationInput,
  config?: Partial<StockAlertConfigModel>
): ValidatedArticlePayload {
  const name = String(input.name || '').trim();
  const category = String(input.category || '').trim();
  const characteristics = String(input.characteristics || '').trim();
  const unit = String(input.unit || 'Pièce').trim() || 'Pièce';
  const purchasePrice = Number(input.purchasePrice);
  const sellingPrice = Number(input.sellingPrice);
  const maxStock = Math.floor(Number(input.maxStock));
  const initialDepotStock = Math.max(0, Math.floor(Number(input.initialDepotStock ?? 0) || 0));
  const customMinFormula = input.customMinFormula || 'GLOBAL';
  const isActive = input.isActive !== false;

  if (name.length < 2) {
    throw new Error('Le nom de l’article (nomART) doit contenir au moins 2 caractères.');
  }
  if (category.length < 2) {
    throw new Error('La catégorie de l’article (catART) est obligatoire.');
  }
  if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
    throw new Error('Le prix d’achat (prixACHT) doit être supérieur ou égal à 0 FCFA.');
  }
  if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
    throw new Error('Le prix de vente (prixVENT) doit être supérieur ou égal à 0 FCFA.');
  }
  if (!Number.isFinite(maxStock) || maxStock < 0) {
    throw new Error('La quantité maximale (qteMax) ne peut pas être négative.');
  }

  let minStockAlert: number;
  if (customMinFormula === 'MANUAL' || (customMinFormula === 'GLOBAL' && config?.formulaMode === 'MANUAL')) {
    const rawMin = input.minStockAlert !== undefined ? Number(input.minStockAlert) : calculateMinQuantity(maxStock, { formulaMode: 'SUBTRACT', subtractOffset: 3 });
    if (!Number.isFinite(rawMin) || rawMin < 0) {
      throw new Error('La quantité minimale (qteMin) ne peut pas être négative.');
    }
    if (rawMin > maxStock) {
      throw new Error('La quantité minimale (qteMin) ne peut pas dépasser la quantité maximale (qteMax).');
    }
    minStockAlert = Math.floor(rawMin);
  } else {
    const effectiveMode = customMinFormula === 'GLOBAL' ? config?.formulaMode : customMinFormula;
    minStockAlert = calculateMinQuantity(
      maxStock,
      { ...config, formulaMode: effectiveMode || 'SUBTRACT' },
      input.minStockAlert
    );
  }

  return {
    name,
    characteristics,
    category,
    unit,
    purchasePrice: Math.round(purchasePrice),
    sellingPrice: Math.round(sellingPrice),
    maxStock,
    minStockAlert,
    customMinFormula,
    isActive,
    initialDepotStock,
  };
}

/**
 * Contrôle strict d'autorisation et de justification avant toute modification manuelle du stock.
 */
export function validateStockAdjustment(
  actor: Pick<UserModel, 'id' | 'role' | 'assignedLocationId' | 'isActive' | 'displayName'> | null | undefined,
  locationId: string,
  newStock: number,
  reason: string
): { cleanNewStock: number; cleanReason: string } {
  if (!actor || !actor.isActive) {
    throw new Error('Opérateur non authentifié ou compte désactivé.');
  }

  const isGlobal = actor.role === 'super_admin' || actor.role === 'depot_manager';
  const isAuthorizedLead =
    actor.role === 'boutique_lead_seller' && actor.assignedLocationId === locationId;

  if (!isGlobal && !isAuthorizedLead) {
    throw new Error(
      'Opération refusée : vous n’êtes pas autorisé à modifier manuellement le stock de cet emplacement.'
    );
  }

  if (!['depot_principal', 'boutique_1', 'boutique_2'].includes(locationId)) {
    throw new Error('Emplacement de stock invalide.');
  }

  const cleanNewStock = Math.floor(Number(newStock));
  if (!Number.isFinite(cleanNewStock) || cleanNewStock < 0) {
    throw new Error('La nouvelle quantité en stock doit être un entier positif ou nul.');
  }

  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    throw new Error(
      'Justification obligatoire : indiquez un motif détaillé (au moins 5 caractères) pour tracer ce mouvement d’ajustement.'
    );
  }

  return { cleanNewStock, cleanReason };
}
