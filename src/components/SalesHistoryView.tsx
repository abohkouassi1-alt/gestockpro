import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Clock,
  Lock,
  Edit3,
  Trash2,
  AlertTriangle,
  Eye,
  Printer,
  CheckCircle2,
  X,
  FileSpreadsheet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SaleModel, LocationModel, PaymentMethod } from '../types';
import {
  formatFCFA,
  formatDateTimeAbidjan,
  isSaleEditable,
  getRemainingEditSeconds,
  updateSale,
  deleteSale,
} from '../services/firebaseService';
import { exportSalesHistoryToExcel } from '../utils/exportImport';
import { formatAbidjanDateIso } from '../utils/salesEngine';

interface SalesHistoryViewProps {
  sales: SaleModel[];
  locations: LocationModel[];
  selectedLocationFilter: string;
}

export const SalesHistoryView: React.FC<SalesHistoryViewProps> = ({
  sales,
  locations,
  selectedLocationFilter,
}) => {
  const { currentUser } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');

  // Modales
  const [selectedSaleForDetails, setSelectedSaleForDetails] = useState<SaleModel | null>(null);
  const [saleToEdit, setSaleToEdit] = useState<SaleModel | null>(null);
  const [saleToDelete, setSaleToDelete] = useState<SaleModel | null>(null);

  // Formulaire rectification (< 30 min)
  const [editClientName, setEditClientName] = useState('');
  const [editClientPhone, setEditClientPhone] = useState('');
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>('ESPECES');
  const [editNotes, setEditNotes] = useState('');

  // Formulaire annulation (Admin / Manager)
  const [deleteReason, setDeleteReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Feedback inline (zéro window.alert)
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);

  // Décompte 1s pour la règle des 30 minutes
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const filteredSales = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return sales.filter((s) => {
      if (
        currentUser?.role === 'boutique_lead_seller' ||
        currentUser?.role === 'depot_seller'
      ) {
        if (s.locationId !== currentUser.assignedLocationId) return false;
      } else if (
        selectedLocationFilter !== 'ALL' &&
        s.locationId !== selectedLocationFilter
      ) {
        return false;
      }

      const matchSearch =
        !q ||
        s.invoiceNumber.toLowerCase().includes(q) ||
        s.sellerName.toLowerCase().includes(q) ||
        (s.clientName && s.clientName.toLowerCase().includes(q)) ||
        s.items.some(
          (item) =>
            item.productName.toLowerCase().includes(q) ||
            item.productReference.toLowerCase().includes(q)
        );

      const matchMethod = methodFilter === 'ALL' || s.paymentMethod === methodFilter;
      const matchStatus = statusFilter === 'ALL' || s.status === statusFilter;
      const matchDate =
        !dateFilter || formatAbidjanDateIso(s.createdAtMillis) === dateFilter;

      return matchSearch && matchMethod && matchStatus && matchDate;
    });
  }, [sales, currentUser, selectedLocationFilter, searchTerm, methodFilter, statusFilter, dateFilter]);

  const handleOpenEdit = (sale: SaleModel) => {
    setFeedback(null);
    if (!isSaleEditable(sale)) {
      setFeedback({
        type: 'error',
        message:
          'Le délai légal de 30 minutes est expiré. Cette vente est définitivement verrouillée côté serveur.',
      });
      return;
    }
    setSaleToEdit(sale);
    setEditClientName(sale.clientName || '');
    setEditClientPhone(sale.clientPhone || '');
    setEditPaymentMethod(sale.paymentMethod);
    setEditNotes(sale.notes || '');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !saleToEdit) return;

    try {
      setIsSubmitting(true);
      await updateSale(
        saleToEdit.id,
        {
          clientName: editClientName.trim() || 'Client Comptant',
          clientPhone: editClientPhone.trim(),
          paymentMethod: editPaymentMethod,
          notes: editNotes.trim(),
        },
        currentUser
      );
      const inv = saleToEdit.invoiceNumber;
      setSaleToEdit(null);
      setFeedback({
        type: 'success',
        message: `Vente ${inv} rectifiée avec succès dans le délai des 30 minutes.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Erreur lors de la modification de la vente.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenDelete = (sale: SaleModel) => {
    setFeedback(null);
    if (currentUser?.role !== 'super_admin' && currentUser?.role !== 'depot_manager') {
      setFeedback({
        type: 'error',
        message:
          'Règle de sécurité : seul le Manager du Dépôt ou le Super Administrateur peut annuler une vente.',
      });
      return;
    }
    setSaleToDelete(sale);
    setDeleteReason('');
  };

  const handleDeleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !saleToDelete) return;
    if (!deleteReason.trim() || deleteReason.trim().length < 3) {
      setFeedback({
        type: 'error',
        message: 'Le motif d’annulation (minimum 3 caractères) est obligatoire.',
      });
      return;
    }

    try {
      setIsSubmitting(true);
      await deleteSale(saleToDelete.id, deleteReason, currentUser);
      const inv = saleToDelete.invoiceNumber;
      setSaleToDelete(null);
      setFeedback({
        type: 'success',
        message: `Vente ${inv} annulée et stocks réintégrés avec traçabilité.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Erreur lors de l’annulation de la vente.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatCountdown = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  };

  const getSiteName = (locId: string) =>
    locations.find((l) => l.id === locId)?.name ||
    (locId === 'depot_principal'
      ? 'Dépôt Principal'
      : locId === 'boutique_1'
      ? 'Boutique 1'
      : locId === 'boutique_2'
      ? 'Boutique 2'
      : locId);

  const canDeleteSales =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-slate-900 tracking-tight">
            Historique & Traçabilité des Ventes
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Références automatiques VTE • Date/heure serveur • Verrouillage automatique après 30 minutes
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportSalesHistoryToExcel(filteredSales, locations)}
            disabled={filteredSales.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-700 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>Exporter Excel</span>
          </button>

          <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-900 px-3 py-2 rounded-xl text-xs font-semibold">
            <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>Modifiable 30 min, puis verrouillée</span>
          </div>
        </div>
      </div>

      {/* Feedback Inline */}
      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filtres */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Réf. vente, article, vendeur, client..."
            className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">Date :</span>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 text-xs"
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="text-slate-400 hover:text-slate-700 text-[11px] underline cursor-pointer"
              >
                Effacer
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">Paiement :</span>
            <select
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 text-xs"
            >
              <option value="ALL">Tous</option>
              <option value="ESPECES">Espèces</option>
              <option value="WAVE">Wave</option>
              <option value="ORANGE_MONEY">Orange Money</option>
              <option value="MTN_MOMO">MTN MoMo</option>
              <option value="VIREMENT">Virement</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-600">Statut :</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium text-slate-700 text-xs"
            >
              <option value="ALL">Tous</option>
              <option value="COMPLETED">Encaissée</option>
              <option value="CANCELLED">Annulée</option>
            </select>
          </div>
        </div>
      </div>

      {/* Tableau des ventes */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Réf. Vente</th>
                <th className="py-3 px-4">Date & Heure Serveur</th>
                <th className="py-3 px-4">Emplacement</th>
                <th className="py-3 px-4">Vendeur</th>
                <th className="py-3 px-4">Articles</th>
                <th className="py-3 px-4">Paiement</th>
                <th className="py-3 px-4 text-center">Verrou 30 min</th>
                <th className="py-3 px-4 text-right">Total Général</th>
                <th className="py-3 px-4 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSales.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400">
                    Aucune vente ne correspond aux critères sélectionnés.
                  </td>
                </tr>
              ) : (
                filteredSales.map((sale) => {
                  const editable = isSaleEditable(sale);
                  const remainingSecs = getRemainingEditSeconds(sale);
                  const isCancelled = sale.status === 'CANCELLED';
                  const totalUnits = sale.items.reduce((sum, it) => sum + it.quantity, 0);

                  return (
                    <tr
                      key={sale.id}
                      className={`hover:bg-slate-50/80 transition ${
                        isCancelled ? 'bg-red-50/30 opacity-75' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-mono font-black text-blue-700 whitespace-nowrap">
                        {sale.invoiceNumber}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                        {formatDateTimeAbidjan(sale.createdAtMillis)}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-800 whitespace-nowrap">
                        {sale.locationName || getSiteName(sale.locationId)}
                      </td>
                      <td className="py-3 px-4 text-slate-700 font-medium">
                        {sale.sellerName}
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-mono tabular-nums">
                        {sale.items.length} réf. ({totalUnits} u.)
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-slate-100 text-slate-700">
                          {sale.paymentMethod}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-center">
                        {isCancelled ? (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-200">
                            ANNULÉE
                          </span>
                        ) : editable ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 font-mono tabular-nums">
                            <Clock className="w-3 h-3 text-emerald-700" />
                            <span>{formatCountdown(remainingSecs)}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            <Lock className="w-3 h-3 text-slate-400" />
                            <span>Verrouillée</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right font-black font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {formatFCFA(sale.totalAmount)}
                      </td>

                      <td className="py-3 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedSaleForDetails(sale)}
                            title="Consulter le détail"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {editable && !isCancelled && (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(sale)}
                              title="Rectifier (délai 30 min)"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {canDeleteSales && !isCancelled && (
                            <button
                              type="button"
                              onClick={() => handleOpenDelete(sale)}
                              title="Annuler la vente et restocker (Manager / Admin)"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50 transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Détails Complets d'une Vente */}
      {selectedSaleForDetails && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div>
                <h3 className="font-black text-sm text-slate-900">
                  Détail de la vente {selectedSaleForDetails.invoiceNumber}
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  {formatDateTimeAbidjan(selectedSaleForDetails.createdAtMillis)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSaleForDetails(null)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-3 border-b border-dashed border-slate-300 grid grid-cols-2 gap-2 text-[11px]">
              <div>
                <span className="text-slate-500 block">Emplacement :</span>
                <span className="font-bold text-slate-800">
                  {selectedSaleForDetails.locationName ||
                    getSiteName(selectedSaleForDetails.locationId)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Vendeur :</span>
                <span className="font-bold text-slate-800">
                  {selectedSaleForDetails.sellerName}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Client :</span>
                <span className="font-bold text-slate-800">
                  {selectedSaleForDetails.clientName || 'Client Comptant'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Paiement :</span>
                <span className="font-bold text-slate-800">
                  {selectedSaleForDetails.paymentMethod}
                </span>
              </div>
            </div>

            <div className="py-3 border-b border-dashed border-slate-300 max-h-60 overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-200">
                    <th className="text-left pb-1">Réf.</th>
                    <th className="text-left pb-1">Désignation & Caractéristiques</th>
                    <th className="text-right pb-1">Qté</th>
                    <th className="text-right pb-1">P.U.</th>
                    <th className="text-right pb-1">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedSaleForDetails.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 pr-2 font-mono font-bold text-blue-700 whitespace-nowrap">
                        {item.productReference}
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="font-bold text-slate-800">{item.productName}</div>
                        <div className="text-[10px] text-slate-500">
                          {item.characteristics || '-'}
                        </div>
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {item.quantity}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {formatFCFA(item.unitPrice)}
                      </td>
                      <td className="py-1.5 text-right font-mono font-bold tabular-nums text-slate-900">
                        {formatFCFA(item.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-3 font-mono font-black text-sm flex justify-between text-slate-900">
              <span>TOTAL GÉNÉRAL :</span>
              <span className="text-blue-700 tabular-nums">
                {formatFCFA(selectedSaleForDetails.totalAmount)}
              </span>
            </div>

            {selectedSaleForDetails.status === 'CANCELLED' && (
              <div className="mt-3 p-2.5 bg-red-50 border border-red-200 text-red-900 rounded-lg text-[11px]">
                <p className="font-bold">Vente annulée</p>
                <p>Motif : {selectedSaleForDetails.notes || 'Annulée par responsable'}</p>
              </div>
            )}

            <button
              type="button"
              onClick={() => window.print()}
              className="mt-4 w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimer le reçu</span>
            </button>
          </div>
        </div>
      )}

      {/* Modal Rectification (< 30 min) */}
      {saleToEdit && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Rectifier {saleToEdit.invoiceNumber}
                </h3>
                <p className="text-xs text-emerald-700 font-semibold font-mono">
                  Délai restant : {formatCountdown(getRemainingEditSeconds(saleToEdit))}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSaleToEdit(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-4 pt-4">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Nom du client</label>
                <input
                  type="text"
                  value={editClientName}
                  onChange={(e) => setEditClientName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Téléphone client
                </label>
                <input
                  type="text"
                  value={editClientPhone}
                  onChange={(e) => setEditClientPhone(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Mode de paiement
                </label>
                <select
                  value={editPaymentMethod}
                  onChange={(e) => setEditPaymentMethod(e.target.value as PaymentMethod)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                >
                  <option value="ESPECES">Espèces</option>
                  <option value="WAVE">Wave</option>
                  <option value="ORANGE_MONEY">Orange Money</option>
                  <option value="MTN_MOMO">MTN MoMo</option>
                  <option value="VIREMENT">Virement</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Notes / Motif de rectification
                </label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Ex: Correction moyen de règlement..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSaleToEdit(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Annulation (Admin / Manager uniquement) */}
      {saleToDelete && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="font-bold text-red-700 text-base">
                Annuler la vente {saleToDelete.invoiceNumber}
              </h3>
              <button
                type="button"
                onClick={() => setSaleToDelete(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDeleteSubmit} className="space-y-4 pt-4">
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-red-600" />
                  Opération réservée Super Admin & Manager
                </p>
                <p className="mt-1 text-[11px] text-red-800">
                  L’annulation réintégrera automatiquement les quantités vendues dans le stock du site et conservera la vente au journal d’audit.
                </p>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Motif obligatoire d’annulation *
                </label>
                <textarea
                  required
                  rows={3}
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Ex: Erreur de saisie, retour complet..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSaleToDelete(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Traitement...' : 'Confirmer l’annulation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
