import React, { useState, useMemo } from 'react';
import { 
  Building2, 
  Package, 
  Plus, 
  Search, 
  ArrowUpRight, 
  ArrowLeftRight, 
  CheckCircle2, 
  AlertCircle,
  Truck
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ProductModel, StockModel, TransferModel, StockAlertConfigModel } from '../types';
import { formatFCFA, adjustStock } from '../services/firebaseService';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from '../utils/stockAlerts';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';
import { Modal } from '../components/common/Modal';

interface DepotPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  transfers: TransferModel[];
  alertConfig?: StockAlertConfigModel;
}

export const DepotPage: React.FC<DepotPageProps> = ({
  products,
  stocks,
  transfers,
  alertConfig = DEFAULT_STOCK_ALERT_CONFIG,
}) => {
  const { currentUser } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [showSupplyModal, setShowSupplyModal] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [suppliedQty, setSuppliedQty] = useState<number>(50);
  const [supplierName, setSupplierName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Depot stocks
  const depotStocks = useMemo(() => {
    return stocks.filter(s => s.locationId === 'depot_principal');
  }, [stocks]);

  const totalPhysicalItems = useMemo(() => {
    return depotStocks.reduce((sum, s) => sum + s.currentStock, 0);
  }, [depotStocks]);

  const totalReservedItems = useMemo(() => {
    return depotStocks.reduce((sum, s) => sum + s.reservedStock, 0);
  }, [depotStocks]);

  const filteredDepotStocks = useMemo(() => {
    return depotStocks.filter(st => {
      const matchSearch = st.productName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          st.productReference.toLowerCase().includes(searchTerm.toLowerCase());
      return matchSearch;
    });
  }, [depotStocks, searchTerm]);

  const handleSupplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !selectedProductId) return;

    try {
      setIsSubmitting(true);
      const currentStockObj = depotStocks.find(s => s.productId === selectedProductId);
      const currentQty = currentStockObj?.currentStock || 0;
      const newQty = currentQty + Number(suppliedQty);

      await adjustStock(
        'depot_principal',
        selectedProductId,
        newQty,
        `Réception fournisseur : ${supplierName.trim() || 'Fournisseur direct'} (+${suppliedQty})`,
        currentUser,
        'APPROVISIONNEMENT'
      );

      setShowSupplyModal(false);
      setSupplierName('');
      setFeedback({ type: 'success', text: 'Entrée en stock enregistrée et historisée au Dépôt Principal.' });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Erreur lors de la réception.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const canManageDepot = currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-bold flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline ml-4 cursor-pointer">
            Fermer
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">Dépôt Central — Zone Industrielle</h1>
            <span className="text-xs bg-blue-100 text-blue-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              Site Central
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Plateforme logistique d'approvisionnement et réservoir des boutiques
          </p>
        </div>

        {canManageDepot && (
          <button
            onClick={() => {
              if (products.length > 0) setSelectedProductId(products[0].id);
              setShowSupplyModal(true);
            }}
            className="flex items-center gap-2 bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-md shadow-blue-600/20 transition cursor-pointer active:scale-95"
          >
            <Truck className="w-4 h-4" />
            <span>Réception Fournisseur</span>
          </button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Stock Physique Global Dépôt"
          value={`${totalPhysicalItems} unités`}
          subValue="Tous articles confondus en entrepôt"
          icon={Building2}
          variant="blue"
        />

        <StatCard
          label="Unités Réservées en Transit"
          value={`${totalReservedItems} unités`}
          subValue="Bloquées dans les transferts vers les boutiques"
          icon={ArrowLeftRight}
          variant={totalReservedItems > 0 ? 'amber' : 'slate'}
          pulse={totalReservedItems > 0}
        />

        <StatCard
          label="Disponible pour Nouveaux Transferts"
          value={`${totalPhysicalItems - totalReservedItems} unités`}
          subValue="Stock libre d'affectation immédiate"
          icon={Package}
          variant="emerald"
        />
      </div>

      {/* Stocks Table at Depot */}
      <Card
        title="Inventaire Physique du Dépôt Central"
        subtitle="Suivi des quantités réelles, réservées et disponibles"
        action={
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filtrer les articles..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
            />
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Réf.</th>
                <th className="py-3 px-4">Article</th>
                <th className="py-3 px-4 text-center">Stock Physique</th>
                <th className="py-3 px-4 text-center">Réservé (Transfert)</th>
                <th className="py-3 px-4 text-center">Disponible Net</th>
                <th className="py-3 px-4 text-center">État Alerte</th>
                <th className="py-3 px-4 text-right">Valeur Estimée</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDepotStocks.map((st) => {
                const prod = products.find(p => p.id === st.productId);
                const value = st.currentStock * (prod?.purchasePrice || 0);
                const { qteMin, qteMax } = prod
                  ? getEffectiveThresholds(prod, alertConfig)
                  : { qteMin: 0, qteMax: 10 };
                const evalRes = evaluateLocationStockStatus(st.currentStock, qteMin, qteMax, alertConfig);

                return (
                  <tr key={st.id} className="hover:bg-slate-50/80 transition">
                    <td className="py-3 px-4 font-mono font-bold text-blue-700">{st.productReference}</td>
                    <td className="py-3 px-4 font-bold text-slate-900">{st.productName}</td>
                    <td className="py-3 px-4 text-center font-mono font-bold text-slate-900">{st.currentStock}</td>
                    <td className="py-3 px-4 text-center font-mono text-amber-700 font-semibold">{st.reservedStock}</td>
                    <td className="py-3 px-4 text-center font-mono font-black text-emerald-700">
                      {st.currentStock - st.reservedStock}
                    </td>
                    <td className="py-3 px-4 text-center">
                      <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] border ${evalRes.badgeClass}`}>
                        {evalRes.label}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-800">
                      {formatFCFA(value)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Modal: Supply entry */}
      <Modal
        isOpen={showSupplyModal}
        onClose={() => setShowSupplyModal(false)}
        title="Réception de Marchandise Fournisseur"
        subtitle="Entrée directe dans le stock physique du Dépôt Central"
      >
        <form onSubmit={handleSupplySubmit} className="space-y-4 text-xs">
          <div>
            <label className="block font-bold text-slate-700 mb-1">Sélectionner l'article *</label>
            <select
              required
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.reference} — {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">Quantité réceptionnée *</label>
            <input
              type="number"
              min="1"
              required
              value={suppliedQty}
              onChange={(e) => setSuppliedQty(Number(e.target.value))}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono font-bold"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">Nom du Fournisseur / N° Bon de Livraison *</label>
            <input
              type="text"
              required
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder="Ex: Cimenterie d'Abidjan — BL-2026-99"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowSupplyModal(false)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Validation...' : 'Valider la Réception (+Stock)'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
