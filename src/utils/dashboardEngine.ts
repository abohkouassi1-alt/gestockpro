import type {
  ExpenseModel,
  LocationModel,
  ProductModel,
  SaleModel,
  StockAlertConfigModel,
  StockAlertLevel,
  StockModel,
  TransferModel,
  UserModel,
} from '../types';
import {
  computeFinancialAnalytics,
  getAbidjanPeriodBounds,
  type ExpenseCategoryBreakdownRow,
  type SiteFinancialPerformance,
} from './financeEngine';
import { formatAbidjanDateIso, getLocationLabel } from './salesEngine';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from './stockAlerts';

export type DashboardPeriodPreset = 'ALL' | 'TODAY' | '7D' | 'MONTH' | '30D' | 'CUSTOM';

export interface DashboardFilterOptions {
  periodPreset?: DashboardPeriodPreset;
  startDateIso?: string;
  endDateIso?: string;
  locationId?: string;
}

export interface SalesCurvePoint {
  key: string;
  label: string;
  fullLabel: string;
  revenue: number;
  salesCount: number;
  cogs: number;
  grossMargin: number;
}

export interface SiteStockSummary {
  locationId: string;
  locationName: string;
  type: 'DEPOT' | 'BOUTIQUE';
  totalUnits: number;
  availableUnits: number;
  reservedUnits: number;
  activeSkus: number;
  stockCostValue: number;
  stockSellingValue: number;
  alertsCount: number;
}

export interface DashboardStockAlertItem {
  stockId: string;
  locationId: string;
  locationName: string;
  productId: string;
  reference: string;
  name: string;
  category: string;
  currentStock: number;
  availableStock: number;
  qteMin: number;
  qteMax: number;
  status: StockAlertLevel;
  label: string;
}

export interface TopSoldProductRow {
  productId: string;
  reference: string;
  name: string;
  category: string;
  unitsSold: number;
  revenue: number;
  cogs: number;
  grossMargin: number;
}

export interface DashboardTransferStats {
  pendingCount: number;
  rejectedCount: number;
  receivedCount: number;
  pendingTransfers: TransferModel[];
  rejectedTransfers: TransferModel[];
  receivedTransfers: TransferModel[];
}

export interface DashboardAnalyticsResult {
  scopeMode: 'GLOBAL' | 'BOUTIQUE' | 'DEPOT';
  effectiveLocationId: string;
  effectiveDateRange: { startIso: string | null; endIso: string | null };

  // Revenus temps réel du jour (toujours calculés sur aujourd'hui Africa/Abidjan)
  todayRevenue: number;
  todaySalesCount: number;

  // Agrégats sur la période & le périmètre sélectionnés
  periodRevenue: number;
  periodSalesCount: number;
  periodUnitsSold: number;
  cogs: number;
  grossMargin: number;
  grossMarginRate: number;
  totalExpenses: number;
  expensesCount: number;
  operatingProfit: number;
  operatingMarginRate: number;

  // Ventilation multi-sites (strictement cloisonnée selon le rôle)
  sitePerformance: SiteFinancialPerformance[];
  boutiqueComparison: SiteFinancialPerformance[];
  siteStocks: SiteStockSummary[];
  totalStockSummary: {
    totalUnits: number;
    availableUnits: number;
    reservedUnits: number;
    activeSkus: number;
    stockCostValue: number;
    stockSellingValue: number;
  };

  // Transferts & Alertes
  transferStats: DashboardTransferStats;
  stockAlerts: DashboardStockAlertItem[];

  // Données des graphiques modernes
  salesCurve: SalesCurvePoint[];
  expensesByCategory: ExpenseCategoryBreakdownRow[];
  topProducts: TopSoldProductRow[];

  // Listes récentes
  recentSales: SaleModel[];
  recentExpenses: ExpenseModel[];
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

function shiftIsoDays(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function enumerateIsoDates(startIso: string, endIso: string): string[] {
  const result: string[] = [];
  let cursor = startIso;
  let guard = 0;
  while (cursor <= endIso && guard < 90) {
    result.push(cursor);
    cursor = shiftIsoDays(cursor, 1);
    guard += 1;
  }
  return result;
}

function formatShortFrDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function formatFullFrDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

const ALERT_SEVERITY_ORDER: Record<StockAlertLevel, number> = {
  RUPTURE: 0,
  SOUS_MINIMUM: 1,
  FAIBLE: 2,
  SURSTOCK: 3,
  NORMAL: 4,
  NON_AFFECTE: 5,
};

/**
 * Résout les bornes ISO (YYYY-MM-DD, Africa/Abidjan) pour les filtres du tableau de bord.
 */
export function resolveDashboardDateRange(
  filters: DashboardFilterOptions,
  nowMillis: number = Date.now()
): { startIso: string | null; endIso: string | null } {
  const preset = filters.periodPreset || 'ALL';
  const { todayIso, monthStartIso } = getAbidjanPeriodBounds(nowMillis);

  if (preset === 'TODAY') {
    return { startIso: todayIso, endIso: todayIso };
  }
  if (preset === '7D') {
    return { startIso: shiftIsoDays(todayIso, -6), endIso: todayIso };
  }
  if (preset === 'MONTH') {
    return { startIso: monthStartIso, endIso: todayIso };
  }
  if (preset === '30D') {
    return { startIso: shiftIsoDays(todayIso, -29), endIso: todayIso };
  }
  if (preset === 'CUSTOM') {
    const startIso = filters.startDateIso?.trim() || null;
    const endIso = filters.endDateIso?.trim() || null;
    if (startIso && endIso && startIso > endIso) {
      return { startIso: endIso, endIso: startIso };
    }
    return { startIso, endIso };
  }
  return { startIso: null, endIso: null };
}

/**
 * Moteur analytique unifié du tableau de bord GESTOCK PRO.
 * - Adapte strictement le périmètre au rôle (Super Admin / Manager vs Vendeur Principal vs Vendeur du Dépôt).
 * - Calcule toutes les statistiques directement à partir des collections Firebase dédupliquées.
 * - Exclut les ventes annulées et ne compte jamais les transferts comme des ventes.
 */
export function computeDashboardAnalytics(params: {
  user: Pick<UserModel, 'role' | 'assignedLocationId' | 'isActive'> | null | undefined;
  products: ProductModel[];
  stocks: StockModel[];
  sales: SaleModel[];
  expenses: ExpenseModel[];
  transfers: TransferModel[];
  locations: LocationModel[];
  alertConfig?: StockAlertConfigModel;
  filters?: DashboardFilterOptions;
  nowMillis?: number;
}): DashboardAnalyticsResult {
  const {
    user,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    alertConfig = DEFAULT_STOCK_ALERT_CONFIG,
    filters = {},
    nowMillis = Date.now(),
  } = params;

  const isGlobalRole = user?.role === 'super_admin' || user?.role === 'depot_manager';
  const isLeadSeller = user?.role === 'boutique_lead_seller';
  const isDepotSeller = user?.role === 'depot_seller';

  const scopeMode: 'GLOBAL' | 'BOUTIQUE' | 'DEPOT' = isGlobalRole
    ? 'GLOBAL'
    : isLeadSeller
    ? 'BOUTIQUE'
    : 'DEPOT';

  // Verrouillage strict du périmètre d'emplacement selon le rôle
  const effectiveLocationId = isGlobalRole
    ? filters.locationId && filters.locationId !== 'ALL'
      ? filters.locationId
      : 'ALL'
    : isLeadSeller
    ? user?.assignedLocationId || 'boutique_1'
    : 'depot_principal';

  const { startIso, endIso } = resolveDashboardDateRange(filters, nowMillis);
  const { todayIso } = getAbidjanPeriodBounds(nowMillis);

  const isDateInRange = (isoDate: string): boolean => {
    if (startIso && isoDate < startIso) return false;
    if (endIso && isoDate > endIso) return false;
    return true;
  };

  // Déduplication stricte par ID
  const uniqueProducts = deduplicateById(products);
  const productMap = new Map<string, ProductModel>();
  for (const p of uniqueProducts) {
    productMap.set(p.id, p);
  }

  const canonicalLocations: LocationModel[] =
    locations.length > 0
      ? locations
      : [
          {
            id: 'depot_principal',
            name: 'Dépôt Principal — Zone Industrielle',
            type: 'DEPOT',
            address: 'Zone Industrielle',
            phone: '',
            isActive: true,
            createdAt: '',
          },
          {
            id: 'boutique_1',
            name: 'Boutique 1 — Plateau Centre',
            type: 'BOUTIQUE',
            address: 'Plateau',
            phone: '',
            isActive: true,
            createdAt: '',
          },
          {
            id: 'boutique_2',
            name: 'Boutique 2 — Cocody Angré',
            type: 'BOUTIQUE',
            address: 'Cocody Angré',
            phone: '',
            isActive: true,
            createdAt: '',
          },
        ];

  const visibleLocations = canonicalLocations.filter((loc) => {
    if (isGlobalRole) return true;
    return loc.id === effectiveLocationId;
  });

  // Filtrage strict par rôle AVANT calcul financier (garantit 0 fuite cross-site)
  const scopedSales = deduplicateById(sales).filter((s) => {
    if (s.status !== 'COMPLETED') return false;
    if (!isGlobalRole && s.locationId !== effectiveLocationId) return false;
    return true;
  });

  const scopedExpenses = deduplicateById(expenses).filter((e) => {
    if (!isGlobalRole && e.locationId !== effectiveLocationId) return false;
    return true;
  });

  const scopedStocks = deduplicateById(stocks).filter((st) => {
    if (!isGlobalRole && st.locationId !== effectiveLocationId) return false;
    return true;
  });

  // 1. Calculs financiers principaux via le moteur certifié (avec période personnalisée résolue)
  const financeMain = computeFinancialAnalytics({
    sales: scopedSales,
    expenses: scopedExpenses,
    products: uniqueProducts,
    locations: visibleLocations,
    filters: {
      periodPreset: startIso || endIso ? 'CUSTOM' : 'ALL',
      startDateIso: startIso || undefined,
      endDateIso: endIso || undefined,
      locationId: effectiveLocationId,
    },
    nowMillis,
  });

  // Pour les cartes de comparaison multi-sites Admin/Manager, calculer sur toutes les locations si locationId filtre une boutique
  const financeBySiteAll = isGlobalRole
    ? computeFinancialAnalytics({
        sales: scopedSales,
        expenses: scopedExpenses,
        products: uniqueProducts,
        locations: canonicalLocations,
        filters: {
          periodPreset: startIso || endIso ? 'CUSTOM' : 'ALL',
          startDateIso: startIso || undefined,
          endDateIso: endIso || undefined,
          locationId: 'ALL',
        },
        nowMillis,
      })
    : financeMain;

  const sitePerformance = isGlobalRole
    ? financeBySiteAll.sitePerformance
    : financeMain.sitePerformance;
  const boutiqueComparison = isGlobalRole
    ? sitePerformance.filter((s) => s.type === 'BOUTIQUE')
    : [];

  // 2. Ventes & dépenses filtrées par période et emplacement sélectionné
  const filteredSales = scopedSales.filter((s) => {
    if (effectiveLocationId !== 'ALL' && s.locationId !== effectiveLocationId) return false;
    const iso = formatAbidjanDateIso(Number(s.createdAtMillis || 0));
    return isDateInRange(iso);
  });

  const filteredExpenses = scopedExpenses.filter((e) => {
    if (effectiveLocationId !== 'ALL' && e.locationId !== effectiveLocationId) return false;
    const iso = formatAbidjanDateIso(Number(e.createdAtMillis || 0));
    return isDateInRange(iso);
  });

  // 3. Courbe des ventes (chronologique)
  const dailyMap = new Map<
    string,
    { revenue: number; salesCount: number; cogs: number }
  >();

  for (const sale of filteredSales) {
    const iso = formatAbidjanDateIso(Number(sale.createdAtMillis || 0));
    const entry = dailyMap.get(iso) || { revenue: 0, salesCount: 0, cogs: 0 };
    entry.revenue += Math.max(0, Number(sale.totalAmount || 0));
    entry.salesCount += 1;

    let saleCogs = 0;
    for (const item of sale.items || []) {
      const prod = productMap.get(item.productId);
      const unitPurchase =
        item.unitPurchasePrice !== undefined && Number.isFinite(Number(item.unitPurchasePrice))
          ? Math.max(0, Number(item.unitPurchasePrice))
          : Math.max(0, Number(prod?.purchasePrice || 0));
      const lineCost =
        item.costTotal !== undefined &&
        Number.isFinite(Number(item.costTotal)) &&
        item.unitPurchasePrice !== undefined
          ? Math.max(0, Number(item.costTotal))
          : Math.max(0, Number(item.quantity || 0)) * unitPurchase;
      saleCogs += lineCost;
    }
    entry.cogs += saleCogs;
    dailyMap.set(iso, entry);
  }

  let curveDates: string[] = [];
  if (startIso && endIso) {
    const enumerated = enumerateIsoDates(startIso, endIso);
    if (enumerated.length > 0 && enumerated.length <= 45) {
      curveDates = enumerated;
    } else {
      curveDates = Array.from(dailyMap.keys()).sort();
    }
  } else {
    const sortedActive = Array.from(dailyMap.keys()).sort();
    if (sortedActive.length > 0) {
      curveDates = sortedActive.slice(-30);
    } else {
      curveDates = enumerateIsoDates(shiftIsoDays(todayIso, -6), todayIso);
    }
  }

  const salesCurve: SalesCurvePoint[] = curveDates.map((iso) => {
    const bucket = dailyMap.get(iso) || { revenue: 0, salesCount: 0, cogs: 0 };
    return {
      key: iso,
      label: formatShortFrDate(iso),
      fullLabel: formatFullFrDate(iso),
      revenue: bucket.revenue,
      salesCount: bucket.salesCount,
      cogs: bucket.cogs,
      grossMargin: bucket.revenue - bucket.cogs,
    };
  });

  // 4. Top 10 des articles les plus vendus
  const topProducts: TopSoldProductRow[] = [...financeMain.productMargins]
    .sort((a, b) => {
      if (b.unitsSold !== a.unitsSold) return b.unitsSold - a.unitsSold;
      return b.revenue - a.revenue;
    })
    .slice(0, 10)
    .map((p) => ({
      productId: p.productId,
      reference: p.reference,
      name: p.name,
      category: p.category,
      unitsSold: p.unitsSold,
      revenue: p.revenue,
      cogs: p.cogs,
      grossMargin: p.grossMargin,
    }));

  // 5. Stocks par emplacement + alertes de stock
  const siteStockMap = new Map<string, SiteStockSummary>();
  for (const loc of visibleLocations) {
    siteStockMap.set(loc.id, {
      locationId: loc.id,
      locationName: loc.name || getLocationLabel(loc.id),
      type: loc.type,
      totalUnits: 0,
      availableUnits: 0,
      reservedUnits: 0,
      activeSkus: 0,
      stockCostValue: 0,
      stockSellingValue: 0,
      alertsCount: 0,
    });
  }

  const stockAlerts: DashboardStockAlertItem[] = [];

  for (const st of scopedStocks) {
    const prod = productMap.get(st.productId);
    const siteEntry = siteStockMap.get(st.locationId);
    if (!siteEntry) continue;

    const current = Math.max(0, Number(st.currentStock || 0));
    const reserved = Math.max(0, Number(st.reservedStock || 0));
    const available = Math.max(0, Number(st.availableStock ?? current - reserved));

    siteEntry.totalUnits += current;
    siteEntry.reservedUnits += reserved;
    siteEntry.availableUnits += available;
    if (current > 0) {
      siteEntry.activeSkus += 1;
    }

    if (prod) {
      siteEntry.stockCostValue += current * Math.max(0, Number(prod.purchasePrice || 0));
      siteEntry.stockSellingValue += current * Math.max(0, Number(prod.sellingPrice || 0));

      if (prod.isActive) {
        const { qteMin, qteMax } = getEffectiveThresholds(prod, alertConfig);
        const evaluation = evaluateLocationStockStatus(current, qteMin, qteMax, alertConfig);
        if (evaluation.isAlert) {
          siteEntry.alertsCount += 1;
          if (effectiveLocationId === 'ALL' || st.locationId === effectiveLocationId) {
            stockAlerts.push({
              stockId: st.id,
              locationId: st.locationId,
              locationName: siteEntry.locationName,
              productId: prod.id,
              reference: prod.reference,
              name: prod.name,
              category: prod.category,
              currentStock: current,
              availableStock: available,
              qteMin,
              qteMax,
              status: evaluation.level,
              label: evaluation.label,
            });
          }
        }
      }
    }
  }

  stockAlerts.sort((a, b) => {
    const diff = ALERT_SEVERITY_ORDER[a.status] - ALERT_SEVERITY_ORDER[b.status];
    if (diff !== 0) return diff;
    return a.currentStock - b.currentStock;
  });

  const siteStocks = Array.from(siteStockMap.values());
  const relevantSiteStocks =
    effectiveLocationId === 'ALL'
      ? siteStocks
      : siteStocks.filter((s) => s.locationId === effectiveLocationId);

  const totalStockSummary = relevantSiteStocks.reduce(
    (acc, s) => ({
      totalUnits: acc.totalUnits + s.totalUnits,
      availableUnits: acc.availableUnits + s.availableUnits,
      reservedUnits: acc.reservedUnits + s.reservedUnits,
      activeSkus: acc.activeSkus + s.activeSkus,
      stockCostValue: acc.stockCostValue + s.stockCostValue,
      stockSellingValue: acc.stockSellingValue + s.stockSellingValue,
    }),
    {
      totalUnits: 0,
      availableUnits: 0,
      reservedUnits: 0,
      activeSkus: 0,
      stockCostValue: 0,
      stockSellingValue: 0,
    }
  );

  // 6. Transferts (strictement masqués pour depot_seller ; filtrés destination pour boutique_lead_seller)
  let transferStats: DashboardTransferStats = {
    pendingCount: 0,
    rejectedCount: 0,
    receivedCount: 0,
    pendingTransfers: [],
    rejectedTransfers: [],
    receivedTransfers: [],
  };

  if (!isDepotSeller) {
    const uniqueTransfers = deduplicateById(transfers)
      .filter((t) => {
        if (isLeadSeller) {
          return t.destinationLocationId === effectiveLocationId;
        }
        if (effectiveLocationId !== 'ALL') {
          return (
            t.sourceLocationId === effectiveLocationId ||
            t.destinationLocationId === effectiveLocationId
          );
        }
        return true;
      })
      .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));

    // Les transferts EN ATTENTE sont toujours affichés en temps réel (file active à traiter)
    const pendingTransfers = uniqueTransfers.filter((t) => t.status === 'EN_ATTENTE');

    // Les transferts rejetés et reçus respectent le filtre de période s'il est défini
    const rejectedTransfers = uniqueTransfers.filter((t) => {
      if (t.status !== 'REJETE') return false;
      const iso = formatAbidjanDateIso(Number(t.validatedAtMillis || t.createdAtMillis || 0));
      return isDateInRange(iso);
    });

    const receivedTransfers = uniqueTransfers.filter((t) => {
      if (t.status !== 'EFFECTUE' && t.status !== 'VALIDE') return false;
      const iso = formatAbidjanDateIso(Number(t.validatedAtMillis || t.createdAtMillis || 0));
      return isDateInRange(iso);
    });

    transferStats = {
      pendingCount: pendingTransfers.length,
      rejectedCount: rejectedTransfers.length,
      receivedCount: receivedTransfers.length,
      pendingTransfers,
      rejectedTransfers,
      receivedTransfers,
    };
  }

  // 7. Listes récentes triées par date décroissante
  const recentSales = [...filteredSales]
    .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0))
    .slice(0, 8);

  const recentExpenses = [...filteredExpenses]
    .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0))
    .slice(0, 8);

  return {
    scopeMode,
    effectiveLocationId,
    effectiveDateRange: { startIso, endIso },
    todayRevenue: financeMain.todayRevenue,
    todaySalesCount: financeMain.todaySalesCount,
    periodRevenue: financeMain.revenue,
    periodSalesCount: financeMain.periodSalesCount,
    periodUnitsSold: financeMain.periodUnitsSold,
    cogs: financeMain.cogs,
    grossMargin: financeMain.grossMargin,
    grossMarginRate: financeMain.grossMarginRate,
    totalExpenses: financeMain.totalExpenses,
    expensesCount: financeMain.expensesCount,
    operatingProfit: financeMain.operatingProfit,
    operatingMarginRate: financeMain.operatingMarginRate,
    sitePerformance,
    boutiqueComparison,
    siteStocks,
    totalStockSummary,
    transferStats,
    stockAlerts,
    salesCurve,
    expensesByCategory: financeMain.expensesByCategory,
    topProducts,
    recentSales,
    recentExpenses,
  };
}
