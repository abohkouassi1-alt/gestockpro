import React, { useMemo, useState } from 'react';
import {
  Coins,
  TrendingUp,
  TrendingDown,
  Building2,
  Store,
  ShieldCheck,
  Calendar,
  Filter,
  FileSpreadsheet,
  FileText,
  Wallet,
  Layers,
  BarChart3,
  Info,
} from 'lucide-react';
import {
  ExpenseModel,
  LocationModel,
  PaymentMethod,
  ProductModel,
  SaleModel,
} from '../types';
import { formatFCFA } from '../services/firebaseService';
import {
  computeFinancialAnalytics,
  FinancePeriodPreset,
  PAYMENT_METHOD_LABELS,
} from '../utils/financeEngine';
import {
  exportFinancesToExcel,
  exportFinancesToPdf,
} from '../utils/exportImport';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';

interface FinancesPageProps {
  sales: SaleModel[];
  expenses: ExpenseModel[];
  products: ProductModel[];
  locations: LocationModel[];
  selectedLocationFilter: string;
}

const PAYMENT_BAR_STYLES: Record<PaymentMethod, string> = {
  ESPECES: 'bg-blue-700',
  WAVE: 'bg-sky-500',
  ORANGE_MONEY: 'bg-orange-500',
  MTN_MOMO: 'bg-amber-500',
  VIREMENT: 'bg-emerald-600',
  AUTRE: 'bg-slate-500',
};

export const FinancesPage: React.FC<FinancesPageProps> = ({
  sales,
  expenses,
  products,
  locations,
  selectedLocationFilter,
}) => {
  const [periodPreset, setPeriodPreset] = useState<FinancePeriodPreset>('ALL');
  const [startDateIso, setStartDateIso] = useState<string>('');
  const [endDateIso, setEndDateIso] = useState<string>('');
  const [siteFilter, setSiteFilter] = useState<string>(selectedLocationFilter || 'ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [productFilter, setProductFilter] = useState<string>('ALL');

  const activeSiteFilter =
    siteFilter !== 'ALL' ? siteFilter : selectedLocationFilter || 'ALL';

  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return Array.from(set).sort();
  }, [products]);

  const selectableProducts = useMemo(() => {
    return products
      .filter((p) => categoryFilter === 'ALL' || p.category === categoryFilter)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, categoryFilter]);

  const analytics = useMemo(() => {
    return computeFinancialAnalytics({
      sales,
      expenses,
      products,
      locations,
      filters: {
        periodPreset,
        startDateIso,
        endDateIso,
        locationId: activeSiteFilter,
        category: categoryFilter,
        productId: productFilter,
      },
    });
  }, [
    sales,
    expenses,
    products,
    locations,
    periodPreset,
    startDateIso,
    endDateIso,
    activeSiteFilter,
    categoryFilter,
    productFilter,
  ]);

  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (periodPreset === 'TODAY') parts.push("Aujourd'hui");
    else if (periodPreset === 'WEEK') parts.push('Cette semaine');
    else if (periodPreset === 'MONTH') parts.push('Ce mois');
    else if (periodPreset === 'CUSTOM') {
      parts.push(`Du ${startDateIso || '...'} au ${endDateIso || '...'}`);
    } else parts.push('Toutes périodes');

    if (activeSiteFilter !== 'ALL') {
      const loc = locations.find((l) => l.id === activeSiteFilter);
      parts.push(loc?.name || activeSiteFilter);
    } else {
      parts.push('Réseau Dépôt + 2 Boutiques');
    }
    if (categoryFilter !== 'ALL') parts.push(`Catégorie: ${categoryFilter}`);
    if (productFilter !== 'ALL') {
      const prod = products.find((p) => p.id === productFilter);
      if (prod) parts.push(`Article: ${prod.reference}`);
    }
    return parts.join(' · ');
  }, [
    periodPreset,
    startDateIso,
    endDateIso,
    activeSiteFilter,
    locations,
    categoryFilter,
    productFilter,
    products,
  ]);

  const handleResetFilters = () => {
    setPeriodPreset('ALL');
    setStartDateIso('');
    setEndDateIso('');
    setSiteFilter('ALL');
    setCategoryFilter('ALL');
    setProductFilter('ALL');
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Finances & Performance Commerciale
            </h1>
            <span className="text-xs bg-blue-100 text-blue-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              Devise : FCFA
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Chiffre d'affaires, CMV au coût d'achat historique, marge commerciale, dépenses opérationnelles et résultat
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl text-xs font-semibold text-emerald-900">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Transferts exclus du CA · Zéro double comptage</span>
          </div>

          <button
            type="button"
            onClick={() => exportFinancesToExcel(analytics, filterSummary)}
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            <span>Excel</span>
          </button>

          <button
            type="button"
            onClick={() => exportFinancesToPdf(analytics, filterSummary)}
            className="flex items-center gap-1.5 px-3 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Rapport PDF A4</span>
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 mr-1 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5" /> Période :
            </span>
            {(
              [
                { id: 'ALL', label: 'Tout' },
                { id: 'TODAY', label: "Aujourd'hui" },
                { id: 'WEEK', label: 'Semaine' },
                { id: 'MONTH', label: 'Ce mois' },
                { id: 'CUSTOM', label: 'Personnalisée' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriodPreset(p.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                  periodPreset === p.id
                    ? 'bg-blue-700 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {(periodPreset !== 'ALL' ||
            activeSiteFilter !== 'ALL' ||
            categoryFilter !== 'ALL' ||
            productFilter !== 'ALL') && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
            >
              Réinitialiser les filtres
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
              Emplacement / Boutique
            </label>
            <select
              value={activeSiteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
            >
              <option value="ALL">Tous les sites (Dépôt + B1 + B2)</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
              Catégorie d'articles (catART)
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setProductFilter('ALL');
              }}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
            >
              <option value="ALL">Toutes les catégories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
              Article spécifique
            </label>
            <select
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-800"
            >
              <option value="ALL">Tous les articles</option>
              {selectableProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.reference} — {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                Du
              </label>
              <input
                type="date"
                value={startDateIso}
                onChange={(e) => {
                  setStartDateIso(e.target.value);
                  setPeriodPreset('CUSTOM');
                }}
                className="w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                Au
              </label>
              <input
                type="date"
                value={endDateIso}
                onChange={(e) => {
                  setEndDateIso(e.target.value);
                  setPeriodPreset('CUSTOM');
                }}
                className="w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono text-xs"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Period CA Cards: Jour / Semaine / Mois */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Chiffre d'Affaires du Jour"
          value={formatFCFA(analytics.todayRevenue)}
          subValue={`${analytics.todaySalesCount} vente(s) validée(s) aujourd'hui`}
          icon={TrendingUp}
          variant="blue"
        />
        <StatCard
          label="Chiffre d'Affaires de la Semaine"
          value={formatFCFA(analytics.weekRevenue)}
          subValue={`${analytics.weekSalesCount} vente(s) depuis lundi`}
          icon={BarChart3}
          variant="emerald"
        />
        <StatCard
          label="Chiffre d'Affaires du Mois"
          value={formatFCFA(analytics.monthRevenue)}
          subValue={`${analytics.monthSalesCount} vente(s) sur le mois courant`}
          icon={Coins}
          variant="amber"
        />
      </div>

      {/* Accounting P&L Chain: CA -> CMV -> Marge Commerciale -> Dépenses -> Résultat Opérationnel */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            1. Chiffre d'Affaires (CA)
          </span>
          <p className="text-xl font-black text-slate-900 font-mono tabular-nums mt-1">
            {formatFCFA(analytics.revenue)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            {analytics.periodSalesCount} vente(s) · {analytics.periodUnitsSold} unité(s)
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            2. Coût Marchandises (CMV)
          </span>
          <p className="text-xl font-black text-slate-800 font-mono tabular-nums mt-1">
            {formatFCFA(analytics.cogs)}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Coût d'achat historique figé
          </p>
        </div>

        <div className="bg-blue-50/70 rounded-2xl border border-blue-200 p-4 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700">
            3. Marge Commerciale (CA - CMV)
          </span>
          <p className="text-xl font-black text-blue-900 font-mono tabular-nums mt-1">
            {formatFCFA(analytics.grossMargin)}
          </p>
          <p className="text-[11px] font-bold text-blue-700 mt-1 tabular-nums">
            Taux de marge : {analytics.grossMarginRate}%
          </p>
        </div>

        <div className="bg-red-50/60 rounded-2xl border border-red-200 p-4 shadow-2xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-red-700">
            4. Dépenses Opérationnelles
          </span>
          <p className="text-xl font-black text-red-700 font-mono tabular-nums mt-1">
            - {formatFCFA(analytics.totalExpenses)}
          </p>
          <p className="text-[11px] text-red-600 mt-1">
            {analytics.expensesCount} écriture(s) de charge
          </p>
        </div>

        <div
          className={`rounded-2xl border p-4 shadow-2xs ${
            analytics.operatingProfit >= 0
              ? 'bg-emerald-50/70 border-emerald-200'
              : 'bg-red-50 border-red-300'
          }`}
        >
          <span
            className={`text-[10px] font-bold uppercase tracking-wider ${
              analytics.operatingProfit >= 0 ? 'text-emerald-800' : 'text-red-800'
            }`}
          >
            5. Résultat Opérationnel
          </span>
          <p
            className={`text-xl font-black font-mono tabular-nums mt-1 ${
              analytics.operatingProfit >= 0 ? 'text-emerald-800' : 'text-red-700'
            }`}
          >
            {formatFCFA(analytics.operatingProfit)}
          </p>
          <p className="text-[11px] font-semibold text-slate-600 mt-1 tabular-nums">
            Marge nette : {analytics.operatingMarginRate}%
          </p>
        </div>
      </div>

      {/* Distinction comptable explicite : CA vs Encaissements vs Marge vs Bénéfice */}
      <div className="bg-slate-900 text-slate-200 rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
        <div className="flex items-start gap-2.5">
          <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            <strong className="text-white">Rigueur comptable :</strong> Le{' '}
            <span className="text-blue-300 font-semibold">Chiffre d'affaires</span> ({formatFCFA(analytics.revenue)}) représente les ventes commerciales validées ; les{' '}
            <span className="text-sky-300 font-semibold">Encaissements</span> ({formatFCFA(analytics.totalCollected)}) représentent les flux reçus par canal de paiement ; la{' '}
            <span className="text-emerald-300 font-semibold">Marge commerciale</span> ({formatFCFA(analytics.grossMargin)}) déduit le coût d'achat historique des articles ; le{' '}
            <span className="text-amber-300 font-semibold">Résultat opérationnel</span> ({formatFCFA(analytics.operatingProfit)}) déduit les charges d'exploitation.
            {analytics.isCategoryOrProductFiltered && (
              <span className="block text-amber-300 mt-1">
                Note : filtre catégorie/article actif — le CA et le CMV portent sur les articles sélectionnés, tandis que les dépenses opérationnelles restent celles des emplacements sur la période.
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Dépôt Principal vs Boutiques Comparative Summary + Per-Site Table */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-blue-100 text-blue-700">
                <Building2 className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Performance Dépôt Principal
                </h3>
                <p className="text-[11px] text-slate-500">
                  Ventes directes dépôt uniquement (transferts vers boutiques exclus)
                </p>
              </div>
            </div>
            <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800">
              {analytics.depotPerformance.salesCount} vente(s)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">CA Dépôt</span>
              <p className="font-mono font-black text-slate-900 tabular-nums">
                {formatFCFA(analytics.depotPerformance.revenue)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Marge Comm.</span>
              <p className="font-mono font-bold text-blue-700 tabular-nums">
                {formatFCFA(analytics.depotPerformance.grossMargin)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Dépenses</span>
              <p className="font-mono font-bold text-red-600 tabular-nums">
                {formatFCFA(analytics.depotPerformance.expensesTotal)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Résultat</span>
              <p
                className={`font-mono font-black tabular-nums ${
                  analytics.depotPerformance.operatingProfit >= 0
                    ? 'text-emerald-700'
                    : 'text-red-700'
                }`}
              >
                {formatFCFA(analytics.depotPerformance.operatingProfit)}
              </p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-xl bg-red-100 text-red-700">
                <Store className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-black text-slate-900">
                  Performance Boutiques (Boutique 1 + Boutique 2)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Ventes au détail en point de vente
                </p>
              </div>
            </div>
            <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-red-50 text-red-800">
              {analytics.boutiquesAggregate.salesCount} vente(s)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">CA Boutiques</span>
              <p className="font-mono font-black text-slate-900 tabular-nums">
                {formatFCFA(analytics.boutiquesAggregate.revenue)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Marge Comm.</span>
              <p className="font-mono font-bold text-blue-700 tabular-nums">
                {formatFCFA(analytics.boutiquesAggregate.grossMargin)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Dépenses</span>
              <p className="font-mono font-bold text-red-600 tabular-nums">
                {formatFCFA(analytics.boutiquesAggregate.expensesTotal)}
              </p>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 uppercase font-bold">Résultat</span>
              <p
                className={`font-mono font-black tabular-nums ${
                  analytics.boutiquesAggregate.operatingProfit >= 0
                    ? 'text-emerald-700'
                    : 'text-red-700'
                }`}
              >
                {formatFCFA(analytics.boutiquesAggregate.operatingProfit)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Detailed Performance Table per Site */}
      <Card
        title="Tableau Comparatif par Emplacement (Dépôt, Boutique 1, Boutique 2)"
        subtitle="Ventilation complète du chiffre d'affaires, CMV historique, marge commerciale, dépenses et résultat opérationnel"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Emplacement</th>
                <th className="py-3 px-4 text-right">Ventes / Qté</th>
                <th className="py-3 px-4 text-right">Chiffre d'Affaires</th>
                <th className="py-3 px-4 text-right">CMV Historique</th>
                <th className="py-3 px-4 text-right">Marge Commerciale</th>
                <th className="py-3 px-4 text-right">Dépenses</th>
                <th className="py-3 px-4 text-right">Résultat Opérationnel</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {analytics.sitePerformance.map((site) => (
                <tr key={site.locationId} className="hover:bg-slate-50/80 transition">
                  <td className="py-3 px-4 font-bold text-slate-900">
                    <div className="flex items-center gap-2">
                      {site.type === 'DEPOT' ? (
                        <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
                      ) : (
                        <Store className="w-4 h-4 text-red-600 shrink-0" />
                      )}
                      <div>
                        <div>{site.locationName}</div>
                        <div className="text-[10px] font-normal text-slate-400">
                          {site.type === 'DEPOT' ? 'Entrepôt & Gros' : 'Point de Vente Détail'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                    <div className="font-bold">{site.salesCount} vte(s)</div>
                    <div className="text-[10px] text-slate-400">{site.unitsSold} article(s)</div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {formatFCFA(site.revenue)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-slate-600 tabular-nums">
                    {formatFCFA(site.cogs)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    <div className="font-bold text-blue-700">{formatFCFA(site.grossMargin)}</div>
                    <div className="text-[10px] text-blue-500">{site.grossMarginRate}%</div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-red-600 tabular-nums">
                    - {formatFCFA(site.expensesTotal)}
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono font-black tabular-nums ${
                      site.operatingProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatFCFA(site.operatingProfit)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Split Grid: Payment Collections + Expenses by Category */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card
          title="Encaissements par Mode de Paiement"
          subtitle={`Total encaissé : ${formatFCFA(analytics.totalCollected)} (inclut paiements mixtes)`}
          action={<Wallet className="w-4 h-4 text-blue-600" />}
        >
          <div className="space-y-3.5 text-xs">
            {(Object.keys(analytics.paymentCollections) as PaymentMethod[]).map((method) => {
              const amount = analytics.paymentCollections[method] || 0;
              const pct =
                analytics.totalCollected > 0
                  ? Math.round((amount / analytics.totalCollected) * 1000) / 10
                  : 0;
              return (
                <div key={method}>
                  <div className="flex justify-between font-bold mb-1">
                    <span className="text-slate-800">{PAYMENT_METHOD_LABELS[method]}</span>
                    <span className="font-mono text-slate-900 tabular-nums">
                      {formatFCFA(amount)}{' '}
                      <span className="text-[10px] text-slate-400 font-normal">({pct}%)</span>
                    </span>
                  </div>
                  <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                    <div
                      className={`${PAYMENT_BAR_STYLES[method]} h-full rounded-full transition-all`}
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card
          title="Répartition des Dépenses par Catégorie"
          subtitle={`Total charges : ${formatFCFA(analytics.totalExpenses)}`}
          action={<TrendingDown className="w-4 h-4 text-red-600" />}
        >
          {analytics.expensesByCategory.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              Aucune dépense enregistrée sur le périmètre filtré.
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {analytics.expensesByCategory.map((row) => (
                <div key={row.category}>
                  <div className="flex justify-between font-bold mb-1">
                    <span className="text-slate-800">
                      {row.label}{' '}
                      <span className="text-[10px] text-slate-400 font-normal">
                        ({row.count} écriture(s))
                      </span>
                    </span>
                    <span className="font-mono text-red-700 tabular-nums">
                      {formatFCFA(row.totalAmount)}{' '}
                      <span className="text-[10px] text-slate-400 font-normal">
                        ({row.sharePercent}%)
                      </span>
                    </span>
                  </div>
                  <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-red-600 h-full rounded-full transition-all"
                      style={{ width: `${Math.min(100, row.sharePercent)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Product Margins Table */}
      <Card
        title="Rentabilité & Marge par Article (Coût d'Achat Historique)"
        subtitle="Calculé exclusivement à partir des ventes validées et des prix d'achat conservés au moment de chaque vente"
        action={<Layers className="w-4 h-4 text-blue-600" />}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Réf.</th>
                <th className="py-3 px-4">Article</th>
                <th className="py-3 px-4">Catégorie</th>
                <th className="py-3 px-4 text-right">Qté Vendue</th>
                <th className="py-3 px-4 text-right">Chiffre d'Affaires</th>
                <th className="py-3 px-4 text-right">CMV Historique</th>
                <th className="py-3 px-4 text-right">Marge Commerciale</th>
                <th className="py-3 px-4 text-right">Taux Marge</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {analytics.productMargins.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    Aucune vente enregistrée pour ces critères.
                  </td>
                </tr>
              ) : (
                analytics.productMargins.slice(0, 20).map((pm) => (
                  <tr key={pm.productId} className="hover:bg-slate-50/80 transition">
                    <td className="py-2.5 px-4 font-mono font-bold text-blue-700 whitespace-nowrap">
                      {pm.reference}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{pm.name}</td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                        {pm.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                      {pm.unitsSold}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatFCFA(pm.revenue)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                      {formatFCFA(pm.cogs)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-700 tabular-nums">
                      {formatFCFA(pm.grossMargin)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-blue-700 tabular-nums">
                      {pm.marginRate}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};
