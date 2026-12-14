import React, { useState, useMemo, useEffect } from 'react';
import {
  ReceiptText,
  Clock,
  Lock,
  DollarSign,
  CheckCircle2,
  AlertTriangle,
  Printer,
  Download,
  Edit3,
  Trash2,
  Plus,
  Search,
  X,
  FileText,
  Archive,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SaleModel, LocationModel, SalesReportModel } from '../types';
import {
  formatFCFA,
  formatDateTimeAbidjan,
  isReportEditable,
  getReportRemainingEditSeconds,
  createDailyReport,
  updateDailyReport,
  softDeleteDailyReport,
} from '../services/firebaseService';
import {
  formatAbidjanDateIso,
  formatAbidjanDateFr,
  canRoleSoftDeleteReport,
} from '../utils/salesEngine';
import { exportDailyReportA4Pdf } from '../utils/exportImport';
import { StatCard } from '../components/common/StatCard';
import { Modal } from '../components/common/Modal';
import { DailyReportPrintModal } from '../components/DailyReportPrintModal';

interface RapportsJournaliersPageProps {
  sales: SaleModel[];
  dailyReports: SalesReportModel[];
  locations: LocationModel[];
  selectedLocationFilter: string;
}

export const RapportsJournaliersPage: React.FC<RapportsJournaliersPageProps> = ({
  sales,
  dailyReports,
  locations,
  selectedLocationFilter,
}) => {
  const { currentUser } = useAuth();
  const isGlobalRole =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';
  const canSoftDelete = canRoleSoftDeleteReport(currentUser?.role);

  const [reportSiteId, setReportSiteId] = useState<string>(() => {
    if (!isGlobalRole) return currentUser?.assignedLocationId || 'boutique_1';
    if (selectedLocationFilter && selectedLocationFilter !== 'ALL') {
      return selectedLocationFilter;
    }
    return 'boutique_1';
  });

  useEffect(() => {
    if (!isGlobalRole && currentUser?.assignedLocationId) {
      setReportSiteId(currentUser.assignedLocationId);
    } else if (isGlobalRole && selectedLocationFilter && selectedLocationFilter !== 'ALL') {
      setReportSiteId(selectedLocationFilter);
    }
  }, [isGlobalRole, currentUser?.assignedLocationId, selectedLocationFilter]);

  // Filtres liste des rapports
  const [statusTab, setStatusTab] = useState<'ACTIF' | 'SUPPRIME' | 'ALL'>('ACTIF');
  const [searchTerm, setSearchTerm] = useState('');

  // Modales
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [reportToEdit, setReportToEdit] = useState<SalesReportModel | null>(null);
  const [reportToDelete, setReportToDelete] = useState<SalesReportModel | null>(null);
  const [reportToPrint, setReportToPrint] = useState<SalesReportModel | null>(null);

  // Champs formulaires création / modification
  const [openingCash, setOpeningCash] = useState<number>(25000);
  const [closingCashCounted, setClosingCashCounted] = useState<number>(0);
  const [reportNotes, setReportNotes] = useState('');
  const [deleteReason, setDeleteReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Feedback inline (zéro window.alert)
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);

  // Horloge 1s pour le décompte des 30 minutes
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const todayIso = useMemo(() => formatAbidjanDateIso(Date.now()), []);
  const todayFr = useMemo(() => formatAbidjanDateFr(Date.now()), []);

  const targetLocationId = isGlobalRole
    ? reportSiteId
    : currentUser?.assignedLocationId || 'boutique_1';

  const targetLocationName = useMemo(() => {
    return (
      locations.find((l) => l.id === targetLocationId)?.name || targetLocationId
    );
  }, [locations, targetLocationId]);

  // Ventes du jour sur l'emplacement cible (pour prévisualisation avant établissement du rapport)
  const todaySalesForSite = useMemo(() => {
    return sales.filter(
      (s) =>
        s.status === 'COMPLETED' &&
        s.locationId === targetLocationId &&
        formatAbidjanDateIso(s.createdAtMillis) === todayIso
    );
  }, [sales, targetLocationId, todayIso]);

  const todaySummary = useMemo(() => {
    let cashTotal = 0;
    let waveTotal = 0;
    let orangeTotal = 0;
    let mtnTotal = 0;
    let bankTransferTotal = 0;
    let totalItemsQuantity = 0;
    let totalGeneral = 0;

    for (const s of todaySalesForSite) {
      totalGeneral += s.totalAmount;
      for (const item of s.items) {
        totalItemsQuantity += item.quantity;
      }
      if (s.paymentMethod === 'ESPECES') cashTotal += s.totalAmount;
      else if (s.paymentMethod === 'WAVE') waveTotal += s.totalAmount;
      else if (s.paymentMethod === 'ORANGE_MONEY') orangeTotal += s.totalAmount;
      else if (s.paymentMethod === 'MTN_MOMO') mtnTotal += s.totalAmount;
      else if (s.paymentMethod === 'VIREMENT') bankTransferTotal += s.totalAmount;
    }

    return {
      totalSalesCount: todaySalesForSite.length,
      totalItemsQuantity,
      totalGeneral,
      cashTotal,
      waveTotal,
      orangeTotal,
      mtnTotal,
      bankTransferTotal,
    };
  }, [todaySalesForSite]);

  // Rapports filtrés selon rôle, onglet Actifs/Supprimés et recherche
  const filteredReports = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return dailyReports.filter((r) => {
      if (!isGlobalRole && r.locationId !== currentUser?.assignedLocationId) {
        return false;
      }
      if (
        isGlobalRole &&
        selectedLocationFilter !== 'ALL' &&
        r.locationId !== selectedLocationFilter
      ) {
        return false;
      }

      if (statusTab === 'ACTIF' && r.isDeleted) return false;
      if (statusTab === 'SUPPRIME' && !r.isDeleted) return false;

      if (!q) return true;
      return (
        r.reference.toLowerCase().includes(q) ||
        r.sellerName.toLowerCase().includes(q) ||
        (r.locationName || r.locationId).toLowerCase().includes(q) ||
        r.reportDate.toLowerCase().includes(q)
      );
    });
  }, [dailyReports, isGlobalRole, currentUser?.assignedLocationId, selectedLocationFilter, statusTab, searchTerm]);

  const activeReportsCount = useMemo(
    () => dailyReports.filter((r) => !r.isDeleted).length,
    [dailyReports]
  );
  const deletedReportsCount = useMemo(
    () => dailyReports.filter((r) => r.isDeleted).length,
    [dailyReports]
  );

  const theoreticalCashCreate = openingCash + todaySummary.cashTotal;
  const createVariance = closingCashCounted - theoreticalCashCreate;

  const formatCountdown = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  };

  const handleOpenCreateModal = () => {
    setFeedback(null);
    setClosingCashCounted(openingCash + todaySummary.cashTotal);
    setReportNotes('');
    setShowCreateModal(true);
  };

  const handleCreateReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;

    try {
      setIsSubmitting(true);
      const created = await createDailyReport(
        {
          locationId: targetLocationId,
          openingCash: Number(openingCash) || 0,
          closingCashCounted: Number(closingCashCounted) || 0,
          notes: reportNotes.trim(),
          reportDateIso: todayIso,
        },
        currentUser
      );
      setShowCreateModal(false);
      setFeedback({
        type: 'success',
        message: `Rapport journalier ${created.reference} établi avec horodatage serveur. Modifiable pendant 30 minutes.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Erreur lors de la création du rapport journalier.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenEditModal = (report: SalesReportModel) => {
    setFeedback(null);
    if (!isReportEditable(report)) {
      setFeedback({
        type: 'error',
        message:
          'Règle des 30 minutes : le délai de modification côté serveur est expiré pour ce rapport.',
      });
      return;
    }
    setReportToEdit(report);
    setOpeningCash(report.openingCash);
    setClosingCashCounted(report.closingCashCounted);
    setReportNotes(report.notes || '');
  };

  const handleEditReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportToEdit) return;

    try {
      setIsSubmitting(true);
      const updated = await updateDailyReport(
        reportToEdit.id,
        {
          openingCash: Number(openingCash) || 0,
          closingCashCounted: Number(closingCashCounted) || 0,
          notes: reportNotes.trim(),
        },
        currentUser || undefined
      );
      setReportToEdit(null);
      setFeedback({
        type: 'success',
        message: `Rapport ${updated.reference} mis à jour avec succès dans la fenêtre légale de 30 minutes.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Modification refusée par le serveur.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenDeleteModal = (report: SalesReportModel) => {
    setFeedback(null);
    if (!canSoftDelete) {
      setFeedback({
        type: 'error',
        message:
          'Accès refusé : seuls le Manager et le Super Administrateur peuvent supprimer logiquement un rapport.',
      });
      return;
    }
    setReportToDelete(report);
    setDeleteReason('');
  };

  const handleSoftDeleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !reportToDelete) return;
    if (!deleteReason.trim() || deleteReason.trim().length < 3) {
      setFeedback({
        type: 'error',
        message: 'Le motif de suppression logique (min. 3 caractères) est obligatoire.',
      });
      return;
    }

    try {
      setIsSubmitting(true);
      const archived = await softDeleteDailyReport(
        reportToDelete.id,
        deleteReason,
        currentUser
      );
      setReportToDelete(null);
      setFeedback({
        type: 'success',
        message: `Rapport ${archived.reference} supprimé logiquement. L’historique complet est conservé.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Erreur lors de la suppression logique du rapport.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto">
      {/* En-tête */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Rapports Journaliers & Impressions A4
            </h1>
            <span className="text-xs bg-blue-50 text-blue-800 border border-blue-200 font-bold px-2.5 py-0.5 rounded-lg font-mono">
              Journée du {todayFr}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Établissement du bilan journalier • Verrouillage strict côté serveur après 30 minutes • Suppression logique Manager/Admin uniquement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isGlobalRole && (
            <select
              value={targetLocationId}
              onChange={(e) => setReportSiteId(e.target.value)}
              className="bg-white border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 cursor-pointer"
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="inline-flex items-center gap-2 bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Établir le rapport journalier</span>
          </button>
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

      {/* KPIs de la journée en cours pour l'emplacement sélectionné */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label={`Recettes du jour (${targetLocationName})`}
          value={formatFCFA(todaySummary.totalGeneral)}
          subValue={`${todaySummary.totalSalesCount} vente(s) conclue(s)`}
          icon={ReceiptText}
          variant="blue"
        />

        <StatCard
          label="Quantités vendues aujourd’hui"
          value={`${todaySummary.totalItemsQuantity} u.`}
          subValue="Total unités sorties en vente"
          icon={FileText}
          variant="emerald"
        />

        <StatCard
          label="Espèces & Mobile Money"
          value={formatFCFA(todaySummary.cashTotal)}
          subValue={`Mobile : ${formatFCFA(
            todaySummary.waveTotal + todaySummary.orangeTotal + todaySummary.mtnTotal
          )}`}
          icon={DollarSign}
          variant="amber"
        />

        <StatCard
          label="Règle de verrouillage serveur"
          value="30 minutes"
          subValue="Après 30 min : lecture seule & A4"
          icon={Clock}
          variant="slate"
        />
      </div>

      {/* Barre d'onglets & recherche rapports */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setStatusTab('ACTIF')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              statusTab === 'ACTIF'
                ? 'bg-blue-700 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Rapports Actifs ({activeReportsCount})
          </button>

          <button
            type="button"
            onClick={() => setStatusTab('SUPPRIME')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              statusTab === 'SUPPRIME'
                ? 'bg-red-700 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            <span>Supprimés — Historique ({deletedReportsCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusTab('ALL')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              statusTab === 'ALL'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Tous ({dailyReports.length})
          </button>
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Réf. RPT, vendeur, boutique, date..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Tableau des Rapports Journaliers */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Référence</th>
                <th className="py-3 px-4">Date & Horodatage Serveur</th>
                <th className="py-3 px-4">Boutique / Site</th>
                <th className="py-3 px-4">Vendeur</th>
                <th className="py-3 px-4 text-right">Ventes / Qtés</th>
                <th className="py-3 px-4 text-right">Total Général</th>
                <th className="py-3 px-4 text-center">Règle 30 min / État</th>
                <th className="py-3 px-4 text-center">Actions & A4</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredReports.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Aucun rapport journalier enregistré dans cette vue.
                  </td>
                </tr>
              ) : (
                filteredReports.map((report) => {
                  const editable = isReportEditable(report);
                  const remainingSecs = getReportRemainingEditSeconds(report);

                  return (
                    <tr
                      key={report.id}
                      className={`hover:bg-slate-50/80 transition ${
                        report.isDeleted ? 'bg-red-50/35' : ''
                      }`}
                    >
                      <td className="py-3 px-4 font-mono font-black text-blue-700 whitespace-nowrap">
                        {report.reference}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-800">{report.reportDate}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          Créé : {formatDateTimeAbidjan(report.createdAtMillis)}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-800">
                        {report.locationName || report.locationId}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-800">{report.sellerName}</div>
                        {report.sellerMatricule && (
                          <div className="text-[10px] font-mono text-slate-500">
                            {report.sellerMatricule}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        <div>{report.totalSalesCount} vente(s)</div>
                        <div className="text-[10px] text-slate-500">
                          {report.totalItemsQuantity} unité(s)
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-black font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {formatFCFA(report.totalGeneral)}
                      </td>

                      <td className="py-3 px-4 text-center">
                        {report.isDeleted ? (
                          <div className="inline-flex flex-col items-center gap-0.5">
                            <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 border border-red-200 font-bold text-[10px]">
                              SUPPRIMÉ LOGIQUEMENT
                            </span>
                            {report.deletionReason && (
                              <span
                                title={report.deletionReason}
                                className="text-[10px] text-red-700 max-w-[170px] truncate"
                              >
                                {report.deletionReason}
                              </span>
                            )}
                          </div>
                        ) : editable ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-[10px] font-mono tabular-nums">
                            <Clock className="w-3 h-3 text-emerald-700" />
                            <span>Modifiable ({formatCountdown(remainingSecs)})</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-bold text-[10px]">
                            <Lock className="w-3 h-3 text-slate-400" />
                            <span>Verrouillé (&gt; 30 min)</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setReportToPrint(report)}
                            title="Aperçu & Impression A4"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 font-bold text-[11px] transition cursor-pointer whitespace-nowrap"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>A4</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => exportDailyReportA4Pdf(report)}
                            title="Télécharger PDF A4"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 transition cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>

                          {!report.isDeleted && editable && (
                            <button
                              type="button"
                              onClick={() => handleOpenEditModal(report)}
                              title="Modifier (dans les 30 minutes)"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 transition cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {!report.isDeleted && canSoftDelete && (
                            <button
                              type="button"
                              onClick={() => handleOpenDeleteModal(report)}
                              title="Suppression logique (Manager / Admin)"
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

      {/* Modal: Établir un rapport journalier */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Établir le Rapport Journalier"
        subtitle={`${targetLocationName} • Journée du ${todayFr}`}
      >
        <form onSubmit={handleCreateReportSubmit} className="space-y-4 text-xs">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex justify-between">
              <span className="text-slate-600">Ventes conclues ce jour :</span>
              <span className="font-mono font-bold text-slate-900">
                {todaySummary.totalSalesCount} vente(s) • {todaySummary.totalItemsQuantity} unité(s)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Encaissements Espèces :</span>
              <span className="font-mono font-bold text-slate-900">
                {formatFCFA(todaySummary.cashTotal)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Wave / Orange / MTN / Virement :</span>
              <span className="font-mono font-bold text-slate-900">
                {formatFCFA(
                  todaySummary.waveTotal +
                    todaySummary.orangeTotal +
                    todaySummary.mtnTotal +
                    todaySummary.bankTransferTotal
                )}
              </span>
            </div>
            <div className="flex justify-between pt-2 border-t border-slate-200 font-black text-sm">
              <span className="text-slate-900">Total Général des Ventes :</span>
              <span className="font-mono text-blue-700">
                {formatFCFA(todaySummary.totalGeneral)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Fond de caisse initial (FCFA)
              </label>
              <input
                type="number"
                min={0}
                value={openingCash}
                onChange={(e) => setOpeningCash(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold text-xs"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Espèces comptées en caisse (FCFA) *
              </label>
              <input
                type="number"
                min={0}
                required
                value={closingCashCounted}
                onChange={(e) =>
                  setClosingCashCounted(Math.max(0, Number(e.target.value) || 0))
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold text-xs"
              />
            </div>
          </div>

          <div
            className={`p-3 rounded-xl border flex justify-between items-center font-bold ${
              createVariance === 0
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : createVariance > 0
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>
              Écart de caisse (Attendu : {formatFCFA(theoreticalCashCreate)}) :
            </span>
            <span className="font-mono text-sm">
              {createVariance > 0
                ? `+${formatFCFA(createVariance)}`
                : formatFCFA(createVariance)}
            </span>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Observations du vendeur
            </label>
            <textarea
              rows={2}
              value={reportNotes}
              onChange={(e) => setReportNotes(e.target.value)}
              placeholder="R.A.S ou explication sur la journée..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900">
            <strong>Règle des 30 minutes :</strong> La date serveur sera enregistrée à la création. Le rapport restera modifiable pendant 30 minutes, puis sera verrouillé côté serveur.
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Enregistrement serveur...' : 'Valider le Rapport'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Modifier le rapport (strictement dans les 30 minutes) */}
      <Modal
        isOpen={Boolean(reportToEdit)}
        onClose={() => setReportToEdit(null)}
        title={`Modifier le rapport ${reportToEdit?.reference || ''}`}
        subtitle={
          reportToEdit
            ? `Temps restant autorisé : ${formatCountdown(
                getReportRemainingEditSeconds(reportToEdit)
              )}`
            : ''
        }
      >
        <form onSubmit={handleEditReportSubmit} className="space-y-4 text-xs">
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-[11px]">
            La sauvegarde recalculera automatiquement toutes les ventes actives de la journée{' '}
            <strong>{reportToEdit?.reportDate}</strong> côté serveur si le délai des 30 minutes est encore valide.
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Fond de caisse initial (FCFA)
              </label>
              <input
                type="number"
                min={0}
                value={openingCash}
                onChange={(e) => setOpeningCash(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold text-xs"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Espèces comptées (FCFA)
              </label>
              <input
                type="number"
                min={0}
                value={closingCashCounted}
                onChange={(e) =>
                  setClosingCashCounted(Math.max(0, Number(e.target.value) || 0))
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">Observations</label>
            <textarea
              rows={3}
              value={reportNotes}
              onChange={(e) => setReportNotes(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setReportToEdit(null)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Mise à jour...' : 'Enregistrer les modifications'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Suppression Logique (Manager / Super Admin uniquement) */}
      <Modal
        isOpen={Boolean(reportToDelete)}
        onClose={() => setReportToDelete(null)}
        title={`Suppression logique : ${reportToDelete?.reference || ''}`}
        subtitle="Réservé au Manager et au Super Administrateur"
      >
        <form onSubmit={handleSoftDeleteSubmit} className="space-y-4 text-xs">
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900">
            <p className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-600" />
              Conservation obligatoire de l’historique
            </p>
            <p className="mt-1 text-[11px]">
              Ce rapport ne sera jamais effacé physiquement. Son statut passera à{' '}
              <strong>SUPPRIME</strong> avec traçabilité complète (auteur, date et motif).
            </p>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Motif obligatoire de suppression *
            </label>
            <textarea
              required
              rows={3}
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="Ex: Doublon de clôture, erreur de caisse signalée..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setReportToDelete(null)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Fermer
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Archivage...' : 'Confirmer la suppression logique'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Impression A4 */}
      <DailyReportPrintModal
        report={reportToPrint}
        onClose={() => setReportToPrint(null)}
      />
    </div>
  );
};
