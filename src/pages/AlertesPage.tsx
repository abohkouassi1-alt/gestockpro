import React, { useState, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  PackageX,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ProductModel,
  StockModel,
  LocationModel,
  PageId,
  StockAlertConfigModel,
  StockAlertLevel,
} from '../types';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from '../utils/stockAlerts';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';

interface AlertesPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
  onNavigate: (page: PageId) => void;
  alertConfig?: StockAlertConfigModel;
}

export const AlertesPage: React.FC<AlertesPageProps> = ({
  products,
  stocks,
  locations,
  onNavigate,
  alertConfig = DEFAULT_STOCK_ALERT_CONFIG,
}) => {
  const { currentUser } = useAuth();
  const [severityFilter, setSeverityFilter] = useState<'ALL' | StockAlertLevel>('ALL');
  const [locationFilter, setLocationFilter] = useState('ALL');

  const isScopedSeller =
    currentUser?.role === 'boutique_lead_seller' || currentUser?.role === 'depot_seller';

  // Calcul indépendant des 5 états de stock pour chaque emplacement où l'article existe
  const locationEvaluations = useMemo(() => {
    const list: Array<{
      stock: StockModel;
      product: ProductModel;
      location: LocationModel;
      qteMin: number;
      qteMax: number;
      evaluation: ReturnType<typeof evaluateLocationStockStatus>;
    }> = [];

    for (const st of stocks) {
      const prod = products.find((p) => p.id === st.productId);
      const loc = locations.find((l) => l.id === st.locationId);
      if (!prod || !loc || !prod.isActive) continue;
      if (isScopedSeller && currentUser?.assignedLocationId !== loc.id) continue;

      const { qteMin, qteMax } = getEffectiveThresholds(prod, alertConfig);
      const evaluation = evaluateLocationStockStatus(st.currentStock, qteMin, qteMax, alertConfig);

      list.push({
        stock: st,
        product: prod,
        location: loc,
        qteMin,
        qteMax,
        evaluation,
      });
    }

    return list.sort((a, b) => a.evaluation.severityRank - b.evaluation.severityRank);
  }, [stocks, products, locations, alertConfig, isScopedSeller, currentUser]);

  const filteredItems = useMemo(() => {
    return locationEvaluations.filter((item) => {
      if (severityFilter === 'ALL') {
        if (!item.evaluation.isAlert) return false;
      } else if (item.evaluation.level !== severityFilter) {
        return false;
      }
      if (!isScopedSeller && locationFilter !== 'ALL' && item.location.id !== locationFilter) {
        return false;
      }
      return true;
    });
  }, [locationEvaluations, severityFilter, locationFilter, isScopedSeller]);

  const ruptureCount = locationEvaluations.filter((i) => i.evaluation.level === 'RUPTURE').length;
  const sousMinCount = locationEvaluations.filter((i) => i.evaluation.level === 'SOUS_MINIMUM').length;
  const faibleCount = locationEvaluations.filter((i) => i.evaluation.level === 'FAIBLE').length;
  const normalCount = locationEvaluations.filter((i) => i.evaluation.level === 'NORMAL').length;
  const surstockCount = locationEvaluations.filter((i) => i.evaluation.level === 'SURSTOCK').length;

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Alertes & Seuils de Stock Multi-Sites
            </h1>
            <span className="text-xs bg-red-100 text-red-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              {ruptureCount + sousMinCount + faibleCount + surstockCount} alertes
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Calcul indépendant par emplacement • Formule active :{' '}
            <strong className="font-mono">
              {alertConfig.formulaMode === 'SUBTRACT'
                ? `qteMin = max(0, qteMax - ${alertConfig.subtractOffset})`
                : alertConfig.formulaMode === 'PERCENTAGE'
                ? `qteMin = ${alertConfig.percentageOfMax}% de qteMax`
                : 'Saisie manuelle par article'}
            </strong>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => onNavigate('articles')}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold cursor-pointer"
          >
            Configurer / Voir Articles
          </button>
          {(currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager') && (
            <button
              onClick={() => onNavigate('transferts')}
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-md shadow-blue-600/20 transition cursor-pointer"
            >
              <ArrowLeftRight className="w-4 h-4" />
              <span>Transfert de Réapprovisionnement</span>
            </button>
          )}
        </div>
      </div>

      {/* 5 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <StatCard
          label="Rupture (= 0)"
          value={ruptureCount}
          subValue="Indisponible sur le site"
          icon={PackageX}
          variant="red"
          pulse={ruptureCount > 0}
        />
        <StatCard
          label="Sous le minimum"
          value={sousMinCount}
          subValue="0 < stock < qteMin"
          icon={AlertTriangle}
          variant="amber"
          pulse={sousMinCount > 0}
        />
        <StatCard
          label="Stock faible"
          value={faibleCount}
          subValue="Proche de qteMin"
          icon={AlertTriangle}
          variant="blue"
        />
        <StatCard
          label="Stock normal"
          value={normalCount}
          subValue="Niveau sain ≤ qteMax"
          icon={CheckCircle2}
          variant="emerald"
        />
        <StatCard
          label="Supérieur au max"
          value={surstockCount}
          subValue="Surstock (> qteMax)"
          icon={TrendingUp}
          variant="slate"
        />
      </div>

      {/* Filters bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-slate-600">État affiché :</span>
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'ALL' | StockAlertLevel)}
            className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-bold text-slate-700"
          >
            <option value="ALL">Toutes les alertes ({ruptureCount + sousMinCount + faibleCount + surstockCount})</option>
            <option value="RUPTURE">Rupture ({ruptureCount})</option>
            <option value="SOUS_MINIMUM">Stock sous le minimum ({sousMinCount})</option>
            <option value="FAIBLE">Stock faible ({faibleCount})</option>
            <option value="NORMAL">Stock normal ({normalCount})</option>
            <option value="SURSTOCK">Stock supérieur au maximum ({surstockCount})</option>
          </select>
        </div>

        {!isScopedSeller && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-600">Emplacement :</span>
            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-bold text-slate-700"
            >
              <option value="ALL">Tous les emplacements</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.type === 'DEPOT' ? '🏢 ' : '🏪 '} {loc.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Alerts Table */}
      <Card
        title="Surveillance Indépendante par Site"
        subtitle="Les articles non affectés aux boutiques ne génèrent pas de fausse alerte tant qu'ils restent uniquement au dépôt."
      >
        {filteredItems.length === 0 ? (
          <div className="py-8 text-center text-slate-400">
            <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
            <p className="text-sm font-bold text-slate-700">Aucun article dans cette catégorie</p>
            <p className="text-xs text-slate-400 mt-1">Tous les stocks suivis respectent leurs seuils.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">État du Stock</th>
                  <th className="py-3 px-4">refART</th>
                  <th className="py-3 px-4">nomART</th>
                  <th className="py-3 px-4">Emplacement</th>
                  <th className="py-3 px-4 text-center">Stock Actuel</th>
                  <th className="py-3 px-4 text-center">qteMin / qteMax</th>
                  <th className="py-3 px-4 text-center">Écart Seuil</th>
                  {currentUser?.role !== 'depot_seller' && (
                    <th className="py-3 px-4 text-center">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => (
                  <tr key={item.stock.id} className={`hover:bg-slate-50/80 transition ${item.evaluation.rowClass}`}>
                    <td className="py-3 px-4">
                      <span className={`px-2.5 py-0.5 rounded-full font-bold text-[10px] border ${item.evaluation.badgeClass}`}>
                        {item.evaluation.label}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono font-bold text-blue-700">{item.product.reference}</td>
                    <td className="py-3 px-4 font-bold text-slate-900">{item.product.name}</td>
                    <td className="py-3 px-4 font-medium text-slate-700">
                      {item.location.type === 'DEPOT' ? '🏢 ' : '🏪 '} {item.location.name}
                    </td>
                    <td className="py-3 px-4 text-center font-mono font-black text-slate-900">
                      {item.stock.currentStock} {item.product.unit}
                    </td>
                    <td className="py-3 px-4 text-center font-mono text-slate-600">
                      {item.qteMin} / {item.qteMax} {item.product.unit}
                    </td>
                    <td className="py-3 px-4 text-center font-mono font-bold">
                      {item.evaluation.deficitToMin > 0 ? (
                        <span className="text-red-600">-{item.evaluation.deficitToMin} (min)</span>
                      ) : item.evaluation.excessOverMax > 0 ? (
                        <span className="text-purple-700">+{item.evaluation.excessOverMax} (max)</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    {currentUser?.role !== 'depot_seller' && (
                      <td className="py-3 px-4 text-center">
                        <button
                          onClick={() => onNavigate(item.location.type === 'DEPOT' ? 'depot' : 'transferts')}
                          className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                        >
                          Gérer
                        </button>
                      </td>
                    )}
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
