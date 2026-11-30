import React, { useState, useMemo } from 'react';
import { 
  Store, 
  TrendingUp, 
  Package, 
  Users, 
  MapPin, 
  Phone, 
  CheckCircle2, 
  ShoppingCart,
  Calendar,
  AlertTriangle
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ProductModel, StockModel, SaleModel, LocationModel, UserModel, StockAlertConfigModel } from '../types';
import { formatFCFA, formatDateAbidjan } from '../services/firebaseService';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from '../utils/stockAlerts';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';

interface BoutiquesPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  sales: SaleModel[];
  locations: LocationModel[];
  allUsers: UserModel[];
  alertConfig?: StockAlertConfigModel;
}

export const BoutiquesPage: React.FC<BoutiquesPageProps> = ({
  products,
  stocks,
  sales,
  locations,
  allUsers,
  alertConfig = DEFAULT_STOCK_ALERT_CONFIG
}) => {
  const { currentUser } = useAuth();

  // If user is lead seller, lock to their assigned boutique
  const initialTab = (currentUser?.role === 'boutique_lead_seller' && currentUser.assignedLocationId)
    ? currentUser.assignedLocationId
    : 'boutique_1';

  const [activeBoutiqueId, setActiveBoutiqueId] = useState<string>(initialTab);

  const boutiqueLocations = useMemo(() => {
    return locations.filter(l => l.type === 'BOUTIQUE');
  }, [locations]);

  const activeBoutique = useMemo(() => {
    return locations.find(l => l.id === activeBoutiqueId) || boutiqueLocations[0];
  }, [locations, activeBoutiqueId, boutiqueLocations]);

  const boutiqueStocks = useMemo(() => {
    return stocks.filter(s => s.locationId === activeBoutiqueId);
  }, [stocks, activeBoutiqueId]);

  const todayStr = useMemo(() => {
    return new Date().toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'Africa/Abidjan'
    });
  }, []);

  const boutiqueSalesToday = useMemo(() => {
    return sales.filter(s => 
      s.locationId === activeBoutiqueId && 
      formatDateAbidjan(s.createdAtMillis) === todayStr && 
      s.status === 'COMPLETED'
    );
  }, [sales, activeBoutiqueId, todayStr]);

  const todayRevenue = useMemo(() => {
    return boutiqueSalesToday.reduce((acc, s) => acc + s.totalAmount, 0);
  }, [boutiqueSalesToday]);

  const boutiqueValue = useMemo(() => {
    return boutiqueStocks.reduce((sum, s) => {
      const prod = products.find(p => p.id === s.productId);
      return sum + (s.currentStock * (prod?.sellingPrice || 0));
    }, 0);
  }, [boutiqueStocks, products]);

  const boutiqueStaff = useMemo(() => {
    return allUsers.filter(u => u.assignedLocationId === activeBoutiqueId && u.isActive);
  }, [allUsers, activeBoutiqueId]);

  const isBoutiqueLocked = currentUser?.role === 'boutique_lead_seller';

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">Réseau des Boutiques</h1>
            <span className="text-xs bg-red-100 text-red-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              2 Points de Vente
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Supervision locale des stocks, chiffres d'affaires et équipes de vente
          </p>
        </div>

        {/* Boutique Switcher (unless locked to specific boutique for lead seller) */}
        {!isBoutiqueLocked ? (
          <div className="flex items-center gap-1 bg-slate-200/80 p-1 rounded-xl">
            {boutiqueLocations.map((b) => (
              <button
                key={b.id}
                onClick={() => setActiveBoutiqueId(b.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  activeBoutiqueId === b.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                🏪 {b.name}
              </button>
            ))}
          </div>
        ) : (
          <div className="bg-blue-50 border border-blue-200 text-blue-900 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-2">
            <Store className="w-4 h-4 text-red-600" />
            <span>Accès exclusif : {activeBoutique?.name}</span>
          </div>
        )}
      </div>

      {/* Boutique Info Card */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center font-bold text-xl border border-red-100 shrink-0">
            <Store className="w-7 h-7" />
          </div>
          <div>
            <h2 className="text-lg font-black text-slate-900">{activeBoutique?.name}</h2>
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 mt-1">
              <span className="flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-blue-600" /> {activeBoutique?.address}
              </span>
              <span className="flex items-center gap-1">
                <Phone className="w-3.5 h-3.5 text-emerald-600" /> {activeBoutique?.phone}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Point de Vente Ouvert
          </span>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Chiffre d'Affaires du Jour"
          value={formatFCFA(todayRevenue)}
          subValue={`${boutiqueSalesToday.length} tickets de caisse validés`}
          icon={TrendingUp}
          variant="emerald"
        />

        <StatCard
          label="Valeur Marchande en Rayon"
          value={formatFCFA(boutiqueValue)}
          subValue="Valorisation aux prix de vente publics"
          icon={Package}
          variant="blue"
        />

        <StatCard
          label="Collaborateurs Affectés"
          value={`${boutiqueStaff.length} vendeurs`}
          subValue={boutiqueStaff.map(s => s.displayName).join(', ') || 'Équipe active'}
          icon={Users}
          variant="slate"
        />
      </div>

      {/* Boutique Stock list */}
      <Card
        title={`Stock en Rayon — ${activeBoutique?.name}`}
        subtitle="Quantités disponibles immédiatement à la vente en boutique"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Réf.</th>
                <th className="py-3 px-4">Désignation</th>
                <th className="py-3 px-4 text-center">Quantité Disponible</th>
                <th className="py-3 px-4 text-right">Prix Unitaire</th>
                <th className="py-3 px-4 text-right">Valeur en Rayon</th>
                <th className="py-3 px-4 text-center">État</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {boutiqueStocks.map((st) => {
                const prod = products.find(p => p.id === st.productId);
                const price = prod?.sellingPrice || 0;
                const lineValue = st.currentStock * price;
                const { qteMin, qteMax } = prod
                  ? getEffectiveThresholds(prod, alertConfig)
                  : { qteMin: 0, qteMax: 10 };
                const evalRes = evaluateLocationStockStatus(st.currentStock, qteMin, qteMax, alertConfig);

                return (
                  <tr key={st.id} className="hover:bg-slate-50/80 transition">
                    <td className="py-3 px-4 font-mono font-bold text-blue-700">{st.productReference}</td>
                    <td className="py-3 px-4 font-bold text-slate-900">{st.productName}</td>
                    <td className="py-3 px-4 text-center font-mono font-black text-slate-900">{st.currentStock}</td>
                    <td className="py-3 px-4 text-right font-mono text-slate-700">{formatFCFA(price)}</td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">{formatFCFA(lineValue)}</td>
                    <td className="py-3 px-4 text-center">
                      <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] border ${evalRes.badgeClass}`}>
                        {evalRes.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};
