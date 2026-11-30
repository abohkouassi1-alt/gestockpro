import type {
  ExpenseCategory,
  ExpenseModel,
  LocationModel,
  PaymentMethod,
  PaymentSplit,
  ProductModel,
  SaleModel,
  UserModel,
} from '../types';
import { formatAbidjanDateIso, getLocationLabel } from './salesEngine';

export const VALID_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'TRANSPORT',
  'FOURNITURES',
  'LOYER',
  'ENTRETIEN',
  'SALAIRES',
  'MARKETING',
  'DIVERS',
];

export const EXPENSE_CATEGORY_META: Record<
  ExpenseCategory,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  TRANSPORT: {
    label: 'Transport & Livraison matériel',
    shortLabel: 'Transport',
    badgeClass: 'bg-blue-100 text-blue-800 border border-blue-200',
  },
  FOURNITURES: {
    label: 'Fournitures & Consommables bureau',
    shortLabel: 'Fournitures',
    badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
  },
  LOYER: {
    label: 'Loyer, Électricité & Internet',
    shortLabel: 'Loyer & Charges',
    badgeClass: 'bg-purple-100 text-purple-800 border border-purple-200',
  },
  ENTRETIEN: {
    label: 'Entretien, SAV & Maintenance locaux',
    shortLabel: 'Entretien / SAV',
    badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
  },
  SALAIRES: {
    label: 'Salaires, Primes & Commissions',
    shortLabel: 'Salaires & Primes',
    badgeClass: 'bg-rose-100 text-rose-800 border border-rose-200',
  },
  MARKETING: {
    label: 'Publicité & Communication commerciale',
    shortLabel: 'Marketing',
    badgeClass: 'bg-sky-100 text-sky-800 border border-sky-200',
  },
  DIVERS: {
    label: 'Autres frais généraux',
    shortLabel: 'Divers',
    badgeClass: 'bg-slate-100 text-slate-800 border border-slate-200',
  },
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  ESPECES: 'Espèces',
  WAVE: 'Wave',
  ORANGE_MONEY: 'Orange Money',
  MTN_MOMO: 'MTN MoMo',
  VIREMENT: 'Virement / Chèque',
  AUTRE: 'Autre mode',
};

export function formatExpenseReference(sequence: number, nowMs: number = Date.now()): string {
  const year = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    timeZone: 'Africa/Abidjan',
  }).format(new Date(nowMs));
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `DEP-${year}-${String(safeSeq).padStart(5, '0')}`;
}

export function isValidExpenseReference(ref: string): boolean {
  return /^DEP-\d{4}-\d{5}$/.test(String(ref || '').trim());
}

export function formatAbidjanTimeHHmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Abidjan',
  });
}

export function canActorRecordExpense(
  actor: Pick<UserModel, 'role' | 'assignedLocationId' | 'isActive'> | null | undefined,
  targetLocationId: string
): boolean {
  if (!actor || !actor.isActive) return false;
  if (!['depot_principal', 'boutique_1', 'boutique_2'].includes(targetLocationId)) {
    return false;
  }
  if (actor.role === 'super_admin' || actor.role === 'depot_manager') {
    return true;
  }
  if (actor.role === 'boutique_lead_seller') {
    return (
      actor.assignedLocationId === targetLocationId &&
      targetLocationId !== 'depot_principal'
    );
  }
  if (actor.role === 'depot_seller') {
    return (
      actor.assignedLocationId === 'depot_principal' &&
      targetLocationId === 'depot_principal'
    );
  }
  return false;
}

export function validateExpenseInput(input: {
  locationId: string;
  category: string;
  amount: number;
  description: string;
  receiptRef?: string;
  paymentMethod?: string;
}): {
  locationId: string;
  category: ExpenseCategory;
  amount: number;
  description: string;
  receiptRef: string;
  paymentMethod: PaymentMethod;
} {
  const locationId = String(input.locationId || '').trim();
  if (!['depot_principal', 'boutique_1', 'boutique_2'].includes(locationId)) {
    throw new Error('Emplacement invalide pour la dépense.');
  }

  const category = String(input.category || 'DIVERS').trim().toUpperCase() as ExpenseCategory;
  if (!VALID_EXPENSE_CATEGORIES.includes(category)) {
    throw new Error('Catégorie de dépense invalide.');
  }

  const amount = Math.round(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Le montant de la dépense en FCFA doit être strictement supérieur à 0.');
  }

  const description = String(input.description || '').trim();
  if (description.length < 3) {
    throw new Error('La description de la dépense doit contenir au moins 3 caractères.');
  }

  const receiptRef = String(input.receiptRef || '').trim();
  const rawMethod = String(input.paymentMethod || 'ESPECES').trim().toUpperCase() as PaymentMethod;
  const paymentMethod: PaymentMethod = (
    ['ESPECES', 'WAVE', 'ORANGE_MONEY', 'MTN_MOMO', 'VIREMENT', 'AUTRE'] as PaymentMethod[]
  ).includes(rawMethod)
    ? rawMethod
    : 'ESPECES';

  return {
    locationId,
    category,
    amount,
    description,
    receiptRef,
    paymentMethod,
  };
}

export const EXPENSE_DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

export function normalizeExpenseDescriptionForMatch(description: string): string {
  return String(description || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function findRecentDuplicateExpense(
  existingExpenses: Array<
    Pick<
      ExpenseModel,
      'id' | 'reference' | 'locationId' | 'category' | 'amount' | 'description' | 'recordedBy' | 'createdAtMillis'
    >
  >,
  candidate: {
    locationId: string;
    category: string;
    amount: number;
    description: string;
    recordedBy: string;
  },
  nowMillis: number = Date.now()
): { id: string; reference: string } | null {
  const normDesc = normalizeExpenseDescriptionForMatch(candidate.description);
  const roundedAmount = Math.round(Number(candidate.amount || 0));
  for (const exp of existingExpenses) {
    const createdMs = Number(exp.createdAtMillis || 0);
    if (nowMillis - createdMs > EXPENSE_DUPLICATE_WINDOW_MS || createdMs > nowMillis + 60000) {
      continue;
    }
    if (
      exp.locationId === candidate.locationId &&
      exp.category === candidate.category &&
      Math.round(Number(exp.amount || 0)) === roundedAmount &&
      exp.recordedBy === candidate.recordedBy &&
      normalizeExpenseDescriptionForMatch(exp.description) === normDesc
    ) {
      return { id: exp.id, reference: exp.reference || exp.id };
    }
  }
  return null;
}

/**
 * Calcule les bornes calendaires ISO (YYYY-MM-DD) sur Africa/Abidjan (UTC+0) :
 * Jour courant, début de semaine (Lundi), début du mois.
 */
export function getAbidjanPeriodBounds(nowMillis: number = Date.now()): {
  todayIso: string;
  weekStartIso: string;
  monthStartIso: string;
} {
  const todayIso = formatAbidjanDateIso(nowMillis);
  const [yStr, mStr, dStr] = todayIso.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);

  // Date UTC midi pour éviter tout glissement horaire
  const utcDate = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayOfWeek = utcDate.getUTCDay(); // 0=Dimanche, 1=Lundi...6=Samedi
  const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const mondayDate = new Date(utcDate.getTime() - diffToMonday * 86400000);
  const weekStartIso = mondayDate.toISOString().slice(0, 10);
  const monthStartIso = `${yStr}-${mStr}-01`;

  return { todayIso, weekStartIso, monthStartIso };
}

export function getSalePaymentBreakdown(sale: SaleModel): PaymentSplit[] {
  if (Array.isArray(sale.paymentBreakdown) && sale.paymentBreakdown.length > 0) {
    const valid = sale.paymentBreakdown
      .map((sp) => ({
        method: sp.method,
        amount: Math.max(0, Math.round(Number(sp.amount || 0))),
      }))
      .filter((sp) => sp.amount > 0);
    if (valid.length > 0) {
      return valid;
    }
  }
  return [
    {
      method: sale.paymentMethod || 'ESPECES',
      amount: Math.max(0, Math.round(Number(sale.totalAmount || 0))),
    },
  ];
}

export type FinancePeriodPreset = 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'CUSTOM';

export interface FinanceFilterOptions {
  periodPreset?: FinancePeriodPreset;
  startDateIso?: string; // YYYY-MM-DD
  endDateIso?: string; // YYYY-MM-DD
  locationId?: string; // 'ALL' | 'depot_principal' | 'boutique_1' | 'boutique_2'
  category?: string; // 'ALL' | catART
  productId?: string; // 'ALL' | productId
}

export interface SiteFinancialPerformance {
  locationId: string;
  locationName: string;
  type: 'DEPOT' | 'BOUTIQUE';
  salesCount: number;
  unitsSold: number;
  revenue: number; // CA
  cogs: number; // Coût des marchandises vendues
  grossMargin: number; // Marge commerciale
  grossMarginRate: number; // %
  expensesTotal: number;
  operatingProfit: number; // Résultat opérationnel
  collectedTotal: number; // Encaissements
}

export interface ProductMarginRow {
  productId: string;
  reference: string;
  name: string;
  category: string;
  unitsSold: number;
  revenue: number;
  cogs: number;
  grossMargin: number;
  marginRate: number;
}

export interface ExpenseCategoryBreakdownRow {
  category: ExpenseCategory;
  label: string;
  count: number;
  totalAmount: number;
  sharePercent: number;
}

export interface FinancialAnalyticsResult {
  // Chiffre d'affaires sur les périodes clés (selon filtres site/catégorie/article)
  todayRevenue: number;
  todaySalesCount: number;
  weekRevenue: number;
  weekSalesCount: number;
  monthRevenue: number;
  monthSalesCount: number;

  // Compte d'exploitation de la période filtrée
  periodSalesCount: number;
  periodUnitsSold: number;
  revenue: number; // Chiffre d'affaires (somme des ventes COMPLETED uniquement)
  cogs: number; // Coût des marchandises vendues (coût d'achat historique * qté)
  grossMargin: number; // Marge commerciale = CA - CMV
  grossMarginRate: number; // %
  totalExpenses: number; // Total des dépenses opérationnelles
  expensesCount: number;
  operatingProfit: number; // Résultat opérationnel = Marge commerciale - Dépenses
  operatingMarginRate: number; // %

  // Encaissements (trésorerie encaissée par mode de paiement, distinct du CA et du bénéfice)
  totalCollected: number;
  paymentCollections: Record<PaymentMethod, number>;

  // Ventilation par site & comparaison Dépôt vs Boutiques
  sitePerformance: SiteFinancialPerformance[];
  depotPerformance: SiteFinancialPerformance;
  boutiquesAggregate: {
    salesCount: number;
    unitsSold: number;
    revenue: number;
    cogs: number;
    grossMargin: number;
    grossMarginRate: number;
    expensesTotal: number;
    operatingProfit: number;
    collectedTotal: number;
  };

  expensesByCategory: ExpenseCategoryBreakdownRow[];
  productMargins: ProductMarginRow[];
  isCategoryOrProductFiltered: boolean;
  effectiveDateRange: { startIso: string | null; endIso: string | null };
}

function deduplicateById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Map<string, T>();
  for (const item of items) {
    if (!item || !item.id) continue;
    if (!seen.has(item.id)) {
      seen.set(item.id, item);
    }
  }
  return Array.from(seen.values());
}

/**
 * Moteur comptable & financier certifié GESTOCK PRO :
 * - Déduplication stricte des ventes et dépenses par ID (aucun double comptage)
 * - Exclusion totale des transferts (les transferts ne sont jamais des ventes)
 * - Calcul du CMV basé sur le coût d'achat historique conservé sur chaque ligne de vente
 * - Prise en charge des paiements multiples (paymentBreakdown)
 * - Distinction explicite entre Chiffre d'Affaires, Encaissements, Marge Commerciale et Résultat Opérationnel
 */
export function computeFinancialAnalytics(params: {
  sales: SaleModel[];
  expenses: ExpenseModel[];
  products: ProductModel[];
  locations: LocationModel[];
  filters?: FinanceFilterOptions;
  nowMillis?: number;
}): FinancialAnalyticsResult {
  const {
    sales,
    expenses,
    products,
    locations,
    filters = {},
    nowMillis = Date.now(),
  } = params;

  const productMap = new Map<string, ProductModel>();
  for (const p of products) {
    productMap.set(p.id, p);
  }

  const { todayIso, weekStartIso, monthStartIso } = getAbidjanPeriodBounds(nowMillis);

  const preset = filters.periodPreset || 'ALL';
  let rangeStartIso: string | null = null;
  let rangeEndIso: string | null = null;

  if (preset === 'TODAY') {
    rangeStartIso = todayIso;
    rangeEndIso = todayIso;
  } else if (preset === 'WEEK') {
    rangeStartIso = weekStartIso;
    rangeEndIso = todayIso;
  } else if (preset === 'MONTH') {
    rangeStartIso = monthStartIso;
    rangeEndIso = todayIso;
  } else if (preset === 'CUSTOM') {
    rangeStartIso = filters.startDateIso?.trim() || null;
    rangeEndIso = filters.endDateIso?.trim() || null;
  }

  const locFilter = filters.locationId && filters.locationId !== 'ALL' ? filters.locationId : null;
  const catFilter = filters.category && filters.category !== 'ALL' ? filters.category : null;
  const prodFilter = filters.productId && filters.productId !== 'ALL' ? filters.productId : null;
  const isCategoryOrProductFiltered = Boolean(catFilter || prodFilter);

  // 1. Déduplication stricte et filtrage des ventes valides uniquement (jamais CANCELLED, jamais transferts)
  const uniqueCompletedSales = deduplicateById(sales).filter((s) => s.status === 'COMPLETED');
  const uniqueExpenses = deduplicateById(expenses);

  const isDateInRange = (isoDate: string): boolean => {
    if (rangeStartIso && isoDate < rangeStartIso) return false;
    if (rangeEndIso && isoDate > rangeEndIso) return false;
    return true;
  };

  /**
   * Calcule la contribution d'une vente selon les filtres catégorie / article.
   * Si aucun filtre catégorie/article : prend strictement sale.totalAmount (CA net après remise)
   * et somme exactement (qty * unitPurchasePrice) sur toutes les lignes.
   * Si un filtre catégorie/article est actif : proratise proportionnellement toute remise de facture.
   */
  const extractSaleContribution = (sale: SaleModel) => {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const saleSubTotal =
      Number(sale.subTotal || 0) > 0
        ? Number(sale.subTotal)
        : items.reduce((acc, it) => acc + Number(it.total || 0), 0);
    const saleTotal = Math.max(0, Number(sale.totalAmount || 0));
    const saleDiscount = Math.max(0, Number(sale.discount || 0));

    let matchedUnits = 0;
    let matchedRevenue = 0;
    let matchedCogs = 0;
    let hasMatch = false;

    const lineContributions: Array<{
      productId: string;
      reference: string;
      name: string;
      category: string;
      qty: number;
      lineRevenue: number;
      lineCogs: number;
    }> = [];

    for (const item of items) {
      const catalogProd = productMap.get(item.productId);
      const itemCategory = catalogProd?.category || 'Non classé';

      if (catFilter && itemCategory !== catFilter) continue;
      if (prodFilter && item.productId !== prodFilter) continue;

      hasMatch = true;
      const qty = Math.max(0, Number(item.quantity || 0));
      const grossLine = Math.max(0, Number(item.total || qty * Number(item.unitPrice || 0)));

      // Proratisation exacte de la remise si filtre article/catégorie ou pour analytique produit
      const proratedDiscount =
        saleSubTotal > 0 && saleDiscount > 0 ? Math.round((grossLine / saleSubTotal) * saleDiscount) : 0;
      const netLineRevenue = Math.max(0, grossLine - proratedDiscount);

      // Coût d'achat historique figé prioritaire ; repli sur coût catalogue uniquement pour anciennes ventes sans snapshot
      const historicalPurchaseUnit =
        item.unitPurchasePrice !== undefined && Number.isFinite(Number(item.unitPurchasePrice))
          ? Math.max(0, Number(item.unitPurchasePrice))
          : Math.max(0, Number(catalogProd?.purchasePrice || 0));

      const lineCogs =
        item.costTotal !== undefined && Number.isFinite(Number(item.costTotal)) && item.unitPurchasePrice !== undefined
          ? Math.max(0, Number(item.costTotal))
          : qty * historicalPurchaseUnit;

      matchedUnits += qty;
      matchedRevenue += netLineRevenue;
      matchedCogs += lineCogs;

      lineContributions.push({
        productId: item.productId,
        reference: item.productReference || catalogProd?.reference || '-',
        name: item.productName || catalogProd?.name || 'Article',
        category: itemCategory,
        qty,
        lineRevenue: netLineRevenue,
        lineCogs,
      });
    }

    // Quand aucun filtre catégorie/article, on garantit que le CA de la vente correspond au centime près à sale.totalAmount
    if (!isCategoryOrProductFiltered) {
      matchedRevenue = saleTotal;
      hasMatch = true;
    }

    // Encaissements : si non filtré par article/catégorie, somme exacte des modes de paiement
    const splits = getSalePaymentBreakdown(sale);
    const paymentRatio =
      !isCategoryOrProductFiltered || saleTotal === 0 ? 1 : Math.min(1, matchedRevenue / saleTotal);

    return {
      hasMatch,
      matchedUnits,
      matchedRevenue,
      matchedCogs,
      lineContributions,
      splits,
      paymentRatio,
    };
  };

  let todayRevenue = 0;
  let todaySalesCount = 0;
  let weekRevenue = 0;
  let weekSalesCount = 0;
  let monthRevenue = 0;
  let monthSalesCount = 0;

  let periodSalesCount = 0;
  let periodUnitsSold = 0;
  let revenue = 0;
  let cogs = 0;

  const paymentCollections: Record<PaymentMethod, number> = {
    ESPECES: 0,
    WAVE: 0,
    ORANGE_MONEY: 0,
    MTN_MOMO: 0,
    VIREMENT: 0,
    AUTRE: 0,
  };

  // Préparer les 3 sites canoniques (ou locations passées)
  const effectiveLocations: LocationModel[] =
    locations.length > 0
      ? locations
      : [
          {
            id: 'depot_principal',
            name: 'Dépôt Principal — Zone Industrielle',
            type: 'DEPOT',
            address: '',
            phone: '',
            isActive: true,
            createdAt: '',
          },
          {
            id: 'boutique_1',
            name: 'Boutique 1 — Plateau Centre',
            type: 'BOUTIQUE',
            address: '',
            phone: '',
            isActive: true,
            createdAt: '',
          },
          {
            id: 'boutique_2',
            name: 'Boutique 2 — Cocody Angré',
            type: 'BOUTIQUE',
            address: '',
            phone: '',
            isActive: true,
            createdAt: '',
          },
        ];

  const siteAccum = new Map<
    string,
    {
      locationId: string;
      locationName: string;
      type: 'DEPOT' | 'BOUTIQUE';
      salesCount: number;
      unitsSold: number;
      revenue: number;
      cogs: number;
      expensesTotal: number;
      collectedTotal: number;
    }
  >();

  for (const loc of effectiveLocations) {
    siteAccum.set(loc.id, {
      locationId: loc.id,
      locationName: loc.name || getLocationLabel(loc.id),
      type: loc.type,
      salesCount: 0,
      unitsSold: 0,
      revenue: 0,
      cogs: 0,
      expensesTotal: 0,
      collectedTotal: 0,
    });
  }

  const productMarginAccum = new Map<string, ProductMarginRow>();

  for (const sale of uniqueCompletedSales) {
    if (locFilter && sale.locationId !== locFilter) continue;

    const contrib = extractSaleContribution(sale);
    if (!contrib.hasMatch) continue;

    const saleIsoDate = formatAbidjanDateIso(Number(sale.createdAtMillis || 0));

    // KPIs calendaires Aujourd'hui / Semaine / Mois (indépendants du sélecteur de période pour les 3 cartes du haut)
    if (saleIsoDate === todayIso) {
      todayRevenue += contrib.matchedRevenue;
      todaySalesCount += 1;
    }
    if (saleIsoDate >= weekStartIso && saleIsoDate <= todayIso) {
      weekRevenue += contrib.matchedRevenue;
      weekSalesCount += 1;
    }
    if (saleIsoDate >= monthStartIso && saleIsoDate <= todayIso) {
      monthRevenue += contrib.matchedRevenue;
      monthSalesCount += 1;
    }

    // Période filtrée
    if (!isDateInRange(saleIsoDate)) continue;

    periodSalesCount += 1;
    periodUnitsSold += contrib.matchedUnits;
    revenue += contrib.matchedRevenue;
    cogs += contrib.matchedCogs;

    let saleCollected = 0;
    for (const sp of contrib.splits) {
      const part = Math.round(sp.amount * contrib.paymentRatio);
      paymentCollections[sp.method] = (paymentCollections[sp.method] || 0) + part;
      saleCollected += part;
    }

    const siteEntry = siteAccum.get(sale.locationId) || {
      locationId: sale.locationId,
      locationName: sale.locationName || getLocationLabel(sale.locationId),
      type: sale.locationId === 'depot_principal' ? ('DEPOT' as const) : ('BOUTIQUE' as const),
      salesCount: 0,
      unitsSold: 0,
      revenue: 0,
      cogs: 0,
      expensesTotal: 0,
      collectedTotal: 0,
    };
    siteEntry.salesCount += 1;
    siteEntry.unitsSold += contrib.matchedUnits;
    siteEntry.revenue += contrib.matchedRevenue;
    siteEntry.cogs += contrib.matchedCogs;
    siteEntry.collectedTotal += saleCollected;
    siteAccum.set(sale.locationId, siteEntry);

    for (const line of contrib.lineContributions) {
      const existingProd = productMarginAccum.get(line.productId) || {
        productId: line.productId,
        reference: line.reference,
        name: line.name,
        category: line.category,
        unitsSold: 0,
        revenue: 0,
        cogs: 0,
        grossMargin: 0,
        marginRate: 0,
      };
      existingProd.unitsSold += line.qty;
      existingProd.revenue += line.lineRevenue;
      existingProd.cogs += line.lineCogs;
      existingProd.grossMargin = existingProd.revenue - existingProd.cogs;
      existingProd.marginRate =
        existingProd.revenue > 0
          ? Math.round((existingProd.grossMargin / existingProd.revenue) * 1000) / 10
          : 0;
      productMarginAccum.set(line.productId, existingProd);
    }
  }

  // 2. Dépenses opérationnelles (filtrées par site et date)
  let totalExpenses = 0;
  let expensesCount = 0;
  const expCatAccum = new Map<ExpenseCategory, { count: number; totalAmount: number }>();

  for (const exp of uniqueExpenses) {
    if (locFilter && exp.locationId !== locFilter) continue;
    const expIsoDate = formatAbidjanDateIso(Number(exp.createdAtMillis || 0));
    if (!isDateInRange(expIsoDate)) continue;

    const amt = Math.max(0, Math.round(Number(exp.amount || 0)));
    totalExpenses += amt;
    expensesCount += 1;

    const siteEntry = siteAccum.get(exp.locationId);
    if (siteEntry) {
      siteEntry.expensesTotal += amt;
    }

    const cat = (exp.category || 'DIVERS') as ExpenseCategory;
    const curCat = expCatAccum.get(cat) || { count: 0, totalAmount: 0 };
    curCat.count += 1;
    curCat.totalAmount += amt;
    expCatAccum.set(cat, curCat);
  }

  const grossMargin = revenue - cogs;
  const grossMarginRate = revenue > 0 ? Math.round((grossMargin / revenue) * 1000) / 10 : 0;
  const operatingProfit = grossMargin - totalExpenses;
  const operatingMarginRate = revenue > 0 ? Math.round((operatingProfit / revenue) * 1000) / 10 : 0;

  const totalCollected = Object.values(paymentCollections).reduce((a, b) => a + b, 0);

  const sitePerformance: SiteFinancialPerformance[] = Array.from(siteAccum.values()).map((st) => {
    const gm = st.revenue - st.cogs;
    const gmRate = st.revenue > 0 ? Math.round((gm / st.revenue) * 1000) / 10 : 0;
    const op = gm - st.expensesTotal;
    return {
      ...st,
      grossMargin: gm,
      grossMarginRate: gmRate,
      operatingProfit: op,
    };
  });

  const depotPerformance =
    sitePerformance.find((s) => s.locationId === 'depot_principal') || {
      locationId: 'depot_principal',
      locationName: 'Dépôt Principal',
      type: 'DEPOT' as const,
      salesCount: 0,
      unitsSold: 0,
      revenue: 0,
      cogs: 0,
      grossMargin: 0,
      grossMarginRate: 0,
      expensesTotal: 0,
      operatingProfit: 0,
      collectedTotal: 0,
    };

  const boutiqueSites = sitePerformance.filter((s) => s.type === 'BOUTIQUE');
  const boutiquesRev = boutiqueSites.reduce((a, b) => a + b.revenue, 0);
  const boutiquesCogs = boutiqueSites.reduce((a, b) => a + b.cogs, 0);
  const boutiquesGm = boutiquesRev - boutiquesCogs;
  const boutiquesExp = boutiqueSites.reduce((a, b) => a + b.expensesTotal, 0);

  const boutiquesAggregate = {
    salesCount: boutiqueSites.reduce((a, b) => a + b.salesCount, 0),
    unitsSold: boutiqueSites.reduce((a, b) => a + b.unitsSold, 0),
    revenue: boutiquesRev,
    cogs: boutiquesCogs,
    grossMargin: boutiquesGm,
    grossMarginRate: boutiquesRev > 0 ? Math.round((boutiquesGm / boutiquesRev) * 1000) / 10 : 0,
    expensesTotal: boutiquesExp,
    operatingProfit: boutiquesGm - boutiquesExp,
    collectedTotal: boutiqueSites.reduce((a, b) => a + b.collectedTotal, 0),
  };

  const expensesByCategory: ExpenseCategoryBreakdownRow[] = VALID_EXPENSE_CATEGORIES.map((cat) => {
    const entry = expCatAccum.get(cat) || { count: 0, totalAmount: 0 };
    return {
      category: cat,
      label: EXPENSE_CATEGORY_META[cat].label,
      count: entry.count,
      totalAmount: entry.totalAmount,
      sharePercent:
        totalExpenses > 0 ? Math.round((entry.totalAmount / totalExpenses) * 1000) / 10 : 0,
    };
  })
    .filter((r) => r.totalAmount > 0)
    .sort((a, b) => b.totalAmount - a.totalAmount);

  const productMargins = Array.from(productMarginAccum.values()).sort(
    (a, b) => b.revenue - a.revenue
  );

  return {
    todayRevenue,
    todaySalesCount,
    weekRevenue,
    weekSalesCount,
    monthRevenue,
    monthSalesCount,
    periodSalesCount,
    periodUnitsSold,
    revenue,
    cogs,
    grossMargin,
    grossMarginRate,
    totalExpenses,
    expensesCount,
    operatingProfit,
    operatingMarginRate,
    totalCollected,
    paymentCollections,
    sitePerformance,
    depotPerformance,
    boutiquesAggregate,
    expensesByCategory,
    productMargins,
    isCategoryOrProductFiltered,
    effectiveDateRange: { startIso: rangeStartIso, endIso: rangeEndIso },
  };
}
