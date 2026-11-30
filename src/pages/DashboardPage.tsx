import React, { useMemo, useState } from 'react';
import {
  TrendingUp,
  Package,
  AlertTriangle,
  ArrowLeftRight,
  Store,
  Building2,
  ShoppingBag,
  ExternalLink,
  Receipt,
  Calendar,
  Wallet,
  CheckCircle2,
  XCircle,
  Clock,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ExpenseModel,
  LocationModel,
  PageId,
  ProductModel,
  SaleModel,
  StockAlertConfigModel,
  StockModel,
  TransferModel,
} from '../types';
import { formatFCFA, formatDateTimeAbidjan } from '../services/firebaseService';
import { DEFAULT_STOCK_ALERT_CONFIG } from '../utils/stockAlerts';
import {
  computeDashboardAnalytics,
  DashboardPeriodPreset,
} from '../utils/dashboardEngine';
import { EXPENSE_CATEGORY_META } from '../utils/financeEngine';
import { getLocationLabel } from '../utils/salesEngine';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';
import {
  BoutiqueComparisonHistogram,
  ExpensesDonutChart,
  SalesCurveChart,
  TopProductsChart,
} from '../components/dashboard/DashboardCharts';

interface DashboardPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  sales: SaleModel[];
  expenses: ExpenseModel[];
  transfers: TransferModel[];
  locations: LocationModel[];
  onNavigate: (page: PageId) => void;
  selectedLocationFilter: string;
  alertConfig?: StockAlertConfigModel;
}

const PERIOD_OPTIONS: Array<{ id: DashboardPeriodPreset; label: string }> = [
  { id: 'ALL', label: 'Toutes périodes' },
  { id: 'TODAY', label: "Aujourd'hui" },
  { id: '7D', label: '7 derniers jours' },
  { id: 'MONTH', label: 'Ce mois' },
  { id: '30D', label: '30 derniers jours' },
  { id: 'CUSTOM', label: 'Personnalisée' },
];

export const DashboardPage: React.FC<DashboardPageProps> = ({
  products,
  stocks,
  sales,
  expenses,
  transfers,
  locations,
  onNavigate,
  selectedLocationFilter,
  alertConfig = DEFAULT_STOCK_ALERT_CONFIG,
}) => {
  const { currentUser } = useAuth();

  const [periodPreset, setPeriodPreset] = useState<DashboardPeriodPreset>('ALL');
  const [startDateIso, setStartDateIso] = useState<string>('');
  const [endDateIso, setEndDateIso] = useState<string>('');
  const [transferTab, setTransferTab] = useState<'PENDING' | 'REJECTED' | 'RECEIVED'>('PENDING');

  const analytics = useMemo(() => {
    return computeDashboardAnalytics({
      user: currentUser,
      products,
      stocks,
      sales,
      expenses,
      transfers,
      locations,
      alertConfig,
      filters: {
        periodPreset,
        startDateIso,
        endDateIso,
        locationId: selectedLocationFilter,
      },
    });
  }, [
    currentUser,
    products,
    stocks,
    sales,
    expenses,
    transfers,
    locations,
    alertConfig,
    periodPreset,
    startDateIso,
    endDateIso,
    selectedLocationFilter,
  ]);

  const isGlobalScope = analytics.scopeMode === 'GLOBAL';
  const isBoutiqueScope = analytics.scopeMode === 'BOUTIQUE';
  const isDepotScope = analytics.scopeMode === 'DEPOT';

  const activeScopeLabel = useMemo(() => {
    if (isGlobalScope) {
      return analytics.effectiveLocationId === 'ALL'
        ? 'Réseau Dépôt Principal & 2 Boutiques'
        : getLocationLabel(analytics.effectiveLocationId);
    }
    return getLocationLabel(analytics.effectiveLocationId);
  }, [isGlobalScope, analytics.effectiveLocationId]);

  const periodSummaryLabel = useMemo(() => {
    if (periodPreset === 'TODAY') return "Aujourd'hui";
    if (periodPreset === '7D') return '7 derniers jours';
    if (periodPreset === 'MONTH') return 'Mois en cours';
    if (periodPreset === '30D') return '30 derniers jours';
    if (periodPreset === 'CUSTOM') {
      return `Du ${startDateIso || '...'} au ${endDateIso || '...'}`;
    }
    return 'Historique complet Firebase';
  }, [periodPreset, startDateIso, endDateIso]);

  const handleResetFilters = () => {
    setPeriodPreset('ALL');
    setStartDateIso('');
    setEndDateIso('');
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* En-tête Exécutif */}
      <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 rounded-2xl p-6 text-white border border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300 mb-1.5">
            <span className="font-semibold text-sky-300">{activeScopeLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{periodSummaryLabel}</span>
            <span aria-hidden="true">·</span>
            <span>Heure Africa/Abidjan (GMT)</span>
          </div>
          <h1 className="text-2xl font-black tracking-tight text-white">
            {isGlobalScope
              ? 'Tableau de Bord Direction & Pilotage'
              : isBoutiqueScope
              ? `Tableau de Bord — ${getLocationLabel(analytics.effectiveLocationId)}`
              : 'Tableau de Bord Commercial — Dépôt Principal'}
          </h1>
          <p className="text-xs text-slate-300 mt-1">
            {isGlobalScope
              ? 'Suivi consolidé du chiffre d’affaires, de la marge commerciale, des dépenses, des stocks et des transferts inter-sites.'
              : isBoutiqueScope
              ? 'Suivi temps réel des ventes, dépenses, stocks, alertes et réceptions de votre boutique uniquement.'
              : 'Suivi temps réel des ventes, dépenses, stocks et alertes commerciales du Dépôt Principal uniquement.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('ventes')}
            className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <ShoppingBag className="w-4 h-4" />
            <span>Nouvelle vente</span>
          </button>
        </div>
      </div>

      {/* Barre de Filtres par Période */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700 shrink-0">
          <Calendar className="w-4 h-4 text-blue-700" />
          <span>Période d’analyse :</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriodPreset(opt.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  periodPreset === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {periodPreset === 'CUSTOM' && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={startDateIso}
                onChange={(e) => setStartDateIso(e.target.value)}
                aria-label="Date de début"
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg font-mono text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <span className="text-xs text-slate-400">au</span>
              <input
                type="date"
                value={endDateIso}
                onChange={(e) => setEndDateIso(e.target.value)}
                aria-label="Date de fin"
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg font-mono text-slate-800 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}
        </div>

        {periodPreset !== 'ALL' && (
          <button
            type="button"
            onClick={handleResetFilters}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 border border-slate-200 rounded-lg hover:bg-slate-50 transition whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Réinitialiser</span>
          </button>
        )}
      </div>

      {/* ===================================================================
          BLOC 1 : INDICATEURS CLÉS ADAPTÉS AU RÔLE
          =================================================================== */}
      {isGlobalScope ? (
        <>
          {/* 4 KPIs Financiers Direction (CA, Marge, Dépenses, Résultat) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              label="Chiffre d'Affaires Global"
              value={formatFCFA(analytics.periodRevenue)}
              subValue={
                <span className="font-mono tabular-nums">
                  Aujourd’hui : <strong className="text-slate-900">{formatFCFA(analytics.todayRevenue)}</strong> · {analytics.periodSalesCount} vente(s)
                </span>
              }
              icon={TrendingUp}
              variant="blue"
            />

            <StatCard
              label="Marge Commerciale"
              value={formatFCFA(analytics.grossMargin)}
              subValue={
                <span className="font-mono tabular-nums">
                  Taux : <strong className="text-emerald-700">{analytics.grossMarginRate.toFixed(1)}%</strong> · CMV : {formatFCFA(analytics.cogs)}
                </span>
              }
              icon={Wallet}
              variant="emerald"
            />

            <StatCard
              label="Dépenses Opérationnelles"
              value={formatFCFA(analytics.totalExpenses)}
              subValue={
                <span className="font-mono tabular-nums">
                  {analytics.expensesCount} dépense(s) validée(s)
                </span>
              }
              icon={Receipt}
              variant="red"
            />

            <StatCard
              label="Résultat Opérationnel"
              value={formatFCFA(analytics.operatingProfit)}
              subValue={
                <span className="font-mono tabular-nums">
                  Marge nette :{' '}
                  <strong className={analytics.operatingProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                    {analytics.operatingMarginRate.toFixed(1)}%
                  </strong>
                </span>
              }
              icon={TrendingUp}
              variant={analytics.operatingProfit >= 0 ? 'emerald' : 'red'}
            />
          </div>

          {/* CA & Stock par Emplacement (Dépôt + Boutique 1 + Boutique 2) */}
          <Card
            title="Performance & Stocks par Emplacement"
            subtitle="Chiffre d'affaires de la période et inventaire valorisé en direct par site"
            action={
              <button
                type="button"
                onClick={() => onNavigate('finances')}
                className="text-xs text-blue-700 font-bold hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>Analyse financière</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {analytics.sitePerformance.map((site) => {
                const isDepot = site.type === 'DEPOT';
                const stockInfo = analytics.siteStocks.find(
                  (s) => s.locationId === site.locationId
                );
                return (
                  <div
                    key={site.locationId}
                    className="rounded-xl border border-slate-200 p-4 bg-slate-50/60 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`p-2 rounded-lg shrink-0 ${
                            isDepot
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-red-100 text-red-700'
                          }`}
                        >
                          {isDepot ? (
                            <Building2 className="w-4 h-4" />
                          ) : (
                            <Store className="w-4 h-4" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <h4 className="font-bold text-sm text-slate-900 truncate">
                            {site.locationName}
                          </h4>
                          <p className="text-[11px] text-slate-500">
                            {isDepot ? 'Dépôt central' : 'Point de vente'} · {site.salesCount} vente(s)
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-200 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600">Chiffre d’affaires</span>
                        <span className="font-mono font-bold tabular-nums text-blue-700">
                          {formatFCFA(site.revenue)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600">
                          {isDepot ? 'Stock du dépôt' : 'Stock de la boutique'}
                        </span>
                        <span className="font-mono font-bold tabular-nums text-slate-900">
                          {stockInfo?.totalUnits ?? 0} u. ({stockInfo?.availableUnits ?? 0} disp.)
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600">Valeur stock (vente)</span>
                        <span className="font-mono font-semibold tabular-nums text-slate-800">
                          {formatFCFA(stockInfo?.stockSellingValue ?? 0)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-600">Alertes de stock</span>
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            (stockInfo?.alertsCount ?? 0) > 0
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {stockInfo?.alertsCount ?? 0}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onNavigate(isDepot ? 'depot' : 'boutiques')}
                      className="w-full py-1.5 bg-white hover:bg-slate-100 text-slate-800 border border-slate-200 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                    >
                      {isDepot ? 'Ouvrir le Dépôt' : 'Ouvrir les Boutiques'}
                    </button>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* 3 KPIs Flux & Vigilance (Transferts en attente, Transferts rejetés, Alertes stock) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatCard
              label="Transferts en Attente"
              value={analytics.transferStats.pendingCount}
              subValue="Bons expédiés en attente de validation boutique"
              icon={Clock}
              variant={analytics.transferStats.pendingCount > 0 ? 'amber' : 'slate'}
            />
            <StatCard
              label="Transferts Rejetés"
              value={analytics.transferStats.rejectedCount}
              subValue="Écarts ou retours nécessitant rapprochement"
              icon={XCircle}
              variant={analytics.transferStats.rejectedCount > 0 ? 'red' : 'slate'}
            />
            <StatCard
              label="Alertes de Stock"
              value={analytics.stockAlerts.length}
              subValue={
                analytics.stockAlerts.length > 0
                  ? 'Articles en rupture, sous minimum ou stock faible'
                  : 'Tous les seuils de stock sont conformes'
              }
              icon={AlertTriangle}
              variant={analytics.stockAlerts.length > 0 ? 'red' : 'emerald'}
            />
          </div>
        </>
      ) : isBoutiqueScope ? (
        <>
          {/* VENDEUR PRINCIPAL : Uniquement les données de sa boutique */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              label="Chiffre d'Affaires Boutique"
              value={formatFCFA(analytics.periodRevenue)}
              subValue={
                <span className="font-mono tabular-nums">
                  {analytics.periodSalesCount} vente(s) sur la période
                </span>
              }
              icon={TrendingUp}
              variant="blue"
            />
            <StatCard
              label="Ventes du Jour"
              value={formatFCFA(analytics.todayRevenue)}
              subValue={
                <span className="font-mono tabular-nums">
                  <strong className="text-emerald-700">{analytics.todaySalesCount}</strong> ticket(s) validé(s) aujourd’hui
                </span>
              }
              icon={ShoppingBag}
              variant="emerald"
            />
            <StatCard
              label="Dépenses de la Boutique"
              value={formatFCFA(analytics.totalExpenses)}
              subValue={
                <span className="font-mono tabular-nums">
                  {analytics.expensesCount} dépense(s) enregistrée(s)
                </span>
              }
              icon={Receipt}
              variant="red"
            />
            <StatCard
              label="Stock de la Boutique"
              value={`${analytics.totalStockSummary.totalUnits} u.`}
              subValue={
                <span className="font-mono tabular-nums">
                  Valeur : {formatFCFA(analytics.totalStockSummary.stockSellingValue)} · {analytics.totalStockSummary.activeSkus} réf.
                </span>
              }
              icon={Package}
              variant="slate"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatCard
              label="Transferts Reçus"
              value={analytics.transferStats.receivedCount}
              subValue="Approvisionnements réceptionnés en boutique"
              icon={CheckCircle2}
              variant="emerald"
            />
            <StatCard
              label="Transferts en Attente"
              value={analytics.transferStats.pendingCount}
              subValue="Livraisons du dépôt à contrôler"
              icon={ArrowLeftRight}
              variant={analytics.transferStats.pendingCount > 0 ? 'amber' : 'slate'}
            />
            <StatCard
              label="Alertes de Stock Boutique"
              value={analytics.stockAlerts.length}
              subValue={
                analytics.stockAlerts.length > 0
                  ? 'Articles à réapprovisionner'
                  : 'Niveaux de stock conformes'
              }
              icon={AlertTriangle}
              variant={analytics.stockAlerts.length > 0 ? 'red' : 'emerald'}
            />
          </div>
        </>
      ) : (
        <>
          {/* VENDEUR DU DÉPÔT : Uniquement les données commerciales du dépôt */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              label="Chiffre d'Affaires Dépôt"
              value={formatFCFA(analytics.periodRevenue)}
              subValue={
                <span className="font-mono tabular-nums">
                  {analytics.periodSalesCount} vente(s) validée(s)
                </span>
              }
              icon={TrendingUp}
              variant="blue"
            />
            <StatCard
              label="Ventes du Jour (Dépôt)"
              value={formatFCFA(analytics.todayRevenue)}
              subValue={
                <span className="font-mono tabular-nums">
                  <strong className="text-emerald-700">{analytics.todaySalesCount}</strong> vente(s) aujourd’hui
                </span>
              }
              icon={ShoppingBag}
              variant="emerald"
            />
            <StatCard
              label="Dépenses du Dépôt"
              value={formatFCFA(analytics.totalExpenses)}
              subValue={
                <span className="font-mono tabular-nums">
                  {analytics.expensesCount} dépense(s) du dépôt
                </span>
              }
              icon={Receipt}
              variant="red"
            />
            <StatCard
              label="Stock Disponible Dépôt"
              value={`${analytics.totalStockSummary.availableUnits} u.`}
              subValue={
                <span className="font-mono tabular-nums">
                  Physique : {analytics.totalStockSummary.totalUnits} u. · {analytics.stockAlerts.length} alerte(s)
                </span>
              }
              icon={Package}
              variant={analytics.stockAlerts.length > 0 ? 'amber' : 'slate'}
            />
          </div>
        </>
      )}

      {/* ===================================================================
          BLOC 2 : GRAPHIQUES MODERNES (Firebase temps réel)
          =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Courbe des ventes */}
        <Card
          className={isGlobalScope ? 'lg:col-span-7' : 'lg:col-span-12'}
          title="Courbe des Ventes"
          subtitle={
            isGlobalScope
              ? 'Évolution quotidienne du chiffre d’affaires et de la marge commerciale (FCFA)'
              : 'Évolution quotidienne du chiffre d’affaires de votre emplacement (FCFA)'
          }
        >
          <SalesCurveChart
            data={analytics.salesCurve}
            showMargin={isGlobalScope}
          />
        </Card>

        {/* Histogramme comparatif des boutiques (strictement réservé à Admin & Manager) */}
        {isGlobalScope && (
          <Card
            className="lg:col-span-5"
            title="Comparatif des Boutiques & Sites"
            subtitle="Chiffre d'affaires, marge brute et dépenses comparés"
          >
            <BoutiqueComparisonHistogram sites={analytics.sitePerformance} />
          </Card>
        )}

        {/* Répartition des dépenses */}
        <Card
          className="lg:col-span-6"
          title="Répartition des Dépenses"
          subtitle="Ventilation par nature de dépense opérationnelle"
          action={
            <button
              type="button"
              onClick={() => onNavigate('depenses')}
              className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Gérer les dépenses
            </button>
          }
        >
          <ExpensesDonutChart
            data={analytics.expensesByCategory}
            totalExpenses={analytics.totalExpenses}
          />
        </Card>

        {/* Top 10 des articles vendus */}
        <Card
          className="lg:col-span-6"
          title="Top 10 des Articles les Plus Vendus"
          subtitle="Classement par quantités vendues et chiffre d’affaires généré"
          action={
            <button
              type="button"
              onClick={() => onNavigate('articles')}
              className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Voir le catalogue
            </button>
          }
        >
          <TopProductsChart
            items={analytics.topProducts}
            showMargin={isGlobalScope}
          />
        </Card>
      </div>

      {/* ===================================================================
          BLOC 3 : LISTES OPÉRATIONNELLES DÉTAILLÉES PAR RÔLE
          =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Alertes de stock */}
        <Card
          className={isDepotScope ? 'lg:col-span-6' : 'lg:col-span-4'}
          title="Alertes de Stock"
          subtitle="Articles en rupture, sous le minimum ou en stock faible"
          action={
            <button
              type="button"
              onClick={() => onNavigate('alertes')}
              className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Tout voir ({analytics.stockAlerts.length})
            </button>
          }
        >
          {analytics.stockAlerts.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Aucune alerte de stock active sur ce périmètre.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {analytics.stockAlerts.slice(0, 6).map((al) => (
                <div
                  key={al.stockId}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {al.name}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      <span className="font-mono text-slate-700">{al.reference}</span>
                      {' · '}
                      {al.locationName}
                      {' · '}
                      <span
                        className={
                          al.status === 'RUPTURE' || al.status === 'SOUS_MINIMUM'
                            ? 'text-red-600 font-semibold'
                            : 'text-amber-700 font-semibold'
                        }
                      >
                        {al.label}
                      </span>
                    </p>
                  </div>
                  <div className="text-right shrink-0 font-mono tabular-nums">
                    <span className="font-bold text-slate-900">
                      {al.currentStock}
                    </span>
                    <span className="text-slate-400"> / min {al.qteMin}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Transferts (Admin/Manager : En attente + Rejetés ; Vendeur Principal : En attente + Reçus) */}
        {!isDepotScope && (
          <Card
            className="lg:col-span-4"
            title="Suivi des Transferts"
            subtitle={
              isGlobalScope
                ? 'Bons en attente de réception et transferts rejetés'
                : 'Transferts en attente et reçus pour votre boutique'
            }
            action={
              <button
                type="button"
                onClick={() => onNavigate('transferts')}
                className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Ouvrir
              </button>
            }
          >
            <div className="space-y-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setTransferTab('PENDING')}
                  className={`flex-1 py-1.5 px-2 text-[11px] font-semibold rounded-md transition whitespace-nowrap cursor-pointer ${
                    transferTab === 'PENDING'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  En attente ({analytics.transferStats.pendingCount})
                </button>
                {isGlobalScope ? (
                  <button
                    type="button"
                    onClick={() => setTransferTab('REJECTED')}
                    className={`flex-1 py-1.5 px-2 text-[11px] font-semibold rounded-md transition whitespace-nowrap cursor-pointer ${
                      transferTab === 'REJECTED'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Rejetés ({analytics.transferStats.rejectedCount})
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setTransferTab('RECEIVED')}
                    className={`flex-1 py-1.5 px-2 text-[11px] font-semibold rounded-md transition whitespace-nowrap cursor-pointer ${
                      transferTab === 'RECEIVED'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Reçus ({analytics.transferStats.receivedCount})
                  </button>
                )}
              </div>

              {(() => {
                const list =
                  transferTab === 'PENDING'
                    ? analytics.transferStats.pendingTransfers
                    : transferTab === 'REJECTED'
                    ? analytics.transferStats.rejectedTransfers
                    : analytics.transferStats.receivedTransfers;

                if (list.length === 0) {
                  return (
                    <p className="text-xs text-slate-500 py-5 text-center">
                      {transferTab === 'PENDING'
                        ? 'Aucun transfert en attente.'
                        : transferTab === 'REJECTED'
                        ? 'Aucun transfert rejeté sur cette période.'
                        : 'Aucun transfert reçu sur cette période.'}
                    </p>
                  );
                }

                return (
                  <div className="divide-y divide-slate-100">
                    {list.slice(0, 5).map((tr) => (
                      <div
                        key={tr.id}
                        className="py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-slate-900">
                            {tr.transferNumber}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {getLocationLabel(tr.destinationLocationId)} ·{' '}
                            {tr.totalItemsCount} art.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('transferts')}
                          className="px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Détails
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </Card>
        )}

        {/* Dépenses récentes (ou Dernières ventes + Dépenses récentes pour Dépôt) */}
        <Card
          className={isDepotScope ? 'lg:col-span-6' : 'lg:col-span-4'}
          title="Dépenses Récentes"
          subtitle="Dernières sorties opérationnelles enregistrées"
          action={
            <button
              type="button"
              onClick={() => onNavigate('depenses')}
              className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Toutes les dépenses
            </button>
          }
        >
          {analytics.recentExpenses.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Aucune dépense enregistrée sur cette période.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {analytics.recentExpenses.slice(0, 6).map((exp) => (
                <div
                  key={exp.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">
                      {exp.description}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      <span className="font-mono text-slate-700">
                        {exp.reference || '-'}
                      </span>
                      {' · '}
                      {EXPENSE_CATEGORY_META[exp.category]?.shortLabel ||
                        exp.category}
                      {isGlobalScope
                        ? ` · ${exp.locationName || getLocationLabel(exp.locationId)}`
                        : ''}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono font-bold tabular-nums text-red-600">
                      -{formatFCFA(exp.amount)}
                    </p>
                    <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {exp.date}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Dernières ventes enregistrées (tous rôles, strictement scoped) */}
      <Card
        title="Dernières Ventes Enregistrées"
        subtitle="Transactions validées sur votre périmètre d'accès"
        action={
          <button
            type="button"
            onClick={() => onNavigate('rapports')}
            className="text-xs text-blue-700 font-bold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Rapports & Historique
          </button>
        }
      >
        {analytics.recentSales.length === 0 ? (
          <p className="text-xs text-slate-500 py-5 text-center">
            Aucune vente validée sur cette période.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-4 font-semibold">Facture</th>
                  <th className="py-2.5 pr-4 font-semibold">Date & Heure</th>
                  {isGlobalScope && (
                    <th className="py-2.5 pr-4 font-semibold">Emplacement</th>
                  )}
                  <th className="py-2.5 pr-4 font-semibold">Vendeur</th>
                  <th className="py-2.5 pr-4 font-semibold">Règlement</th>
                  <th className="py-2.5 text-right font-semibold">Montant</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analytics.recentSales.map((sale) => (
                  <tr key={sale.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 pr-4 font-mono font-bold text-blue-700 whitespace-nowrap">
                      {sale.invoiceNumber}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatDateTimeAbidjan(sale.createdAtMillis)}
                    </td>
                    {isGlobalScope && (
                      <td className="py-2.5 pr-4 text-slate-700 whitespace-nowrap">
                        {sale.locationName || getLocationLabel(sale.locationId)}
                      </td>
                    )}
                    <td className="py-2.5 pr-4 text-slate-700 whitespace-nowrap">
                      {sale.sellerName}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-600 whitespace-nowrap">
                      {sale.paymentBreakdown && sale.paymentBreakdown.length > 1
                        ? `Mixte (${sale.paymentBreakdown.length})`
                        : sale.paymentMethod}
                    </td>
                    <td className="py-2.5 text-right font-mono font-bold tabular-nums text-slate-900 whitespace-nowrap">
                      {formatFCFA(sale.totalAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
};
