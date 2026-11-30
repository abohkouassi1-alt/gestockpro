import React, { useState, useMemo } from 'react';
import {
  ArrowLeftRight,
  Plus,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  Building2,
  Store,
  Search,
  Trash2,
  X,
  FileText,
  Download,
  ShieldCheck,
  BellRing,
  ClipboardCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { TransferModel, ProductModel, StockModel, LocationModel } from '../types';
import {
  formatFCFA,
  formatDateTimeAbidjan,
  createTransfer,
  validateTransfer,
  rejectTransfer,
  reconcileTransfer,
  getNextTransferNumber,
} from '../services/firebaseService';
import {
  canRoleCreateTransfer,
  canRoleApproveOrRejectTransfer,
  getTransferLocationName,
  getTransferStatusDisplayLabel,
  isTransferCompletedStatus,
  ReceptionLineInput,
} from '../utils/transferEngine';
import { exportTransferReceiptPdf } from '../utils/exportImport';
import { TransferReceiptPrintModal } from './TransferReceiptPrintModal';

interface TransfersViewProps {
  transfers: TransferModel[];
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
}

interface FeedbackBanner {
  type: 'success' | 'error';
  message: string;
}

export const TransfersView: React.FC<TransfersViewProps> = ({
  transfers,
  products,
  stocks,
  locations,
}) => {
  const { currentUser } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Create Modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [nextTransferPreview, setNextTransferPreview] = useState('TRF-2026-00001');
  const [destinationLocationId, setDestinationLocationId] = useState<'boutique_1' | 'boutique_2'>('boutique_1');
  const [createItemSearch, setCreateItemSearch] = useState('');
  const [transferNotes, setTransferNotes] = useState('');
  const [selectedItems, setSelectedItems] = useState<{ productId: string; quantity: number }[]>([]);
  const [modalError, setModalError] = useState<string | null>(null);

  // Reception (Inspection & Approval) Modal state
  const [transferToReceive, setTransferToReceive] = useState<TransferModel | null>(null);
  const [receptionLines, setReceptionLines] = useState<
    Record<string, { receivedQuantity: number; observation: string }>
  >({});
  const [receptionComment, setReceptionComment] = useState('');

  // Reject Modal state
  const [transferToReject, setTransferToReject] = useState<TransferModel | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejectObservedLines, setRejectObservedLines] = useState<
    Record<string, { receivedQuantity: number; observation: string }>
  >({});

  // Physical Reconciliation Modal state
  const [transferToReconcile, setTransferToReconcile] = useState<TransferModel | null>(null);
  const [reconcileLines, setReconcileLines] = useState<
    Record<string, { returnedQuantity: number; lostQuantity: number }>
  >({});
  const [reconciliationNotes, setReconciliationNotes] = useState('');

  // Receipt Print Preview Modal
  const [receiptTransfer, setReceiptTransfer] = useState<TransferModel | null>(null);

  const canCreateTransfer = canRoleCreateTransfer(currentUser?.role);
  const isDepotManager = currentUser?.role === 'depot_manager';

  const depotStocks = useMemo(() => {
    return stocks.filter((s) => s.locationId === 'depot_principal');
  }, [stocks]);

  const activeDepotProducts = useMemo(() => {
    const q = createItemSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (!p.isActive) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.reference.toLowerCase().includes(q) ||
        (p.characteristics || '').toLowerCase().includes(q)
      );
    });
  }, [products, createItemSearch]);

  const scopedTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (currentUser?.role === 'boutique_lead_seller') {
        return t.destinationLocationId === currentUser.assignedLocationId;
      }
      return true;
    });
  }, [transfers, currentUser]);

  const pendingForCurrentBoutique = useMemo(() => {
    if (currentUser?.role !== 'boutique_lead_seller') return [];
    return scopedTransfers.filter(
      (t) => t.status === 'EN_ATTENTE' && t.destinationLocationId === currentUser.assignedLocationId
    );
  }, [scopedTransfers, currentUser]);

  const summaryCounts = useMemo(() => {
    let pending = 0;
    let completed = 0;
    let rejected = 0;
    let toReconcile = 0;
    for (const t of scopedTransfers) {
      if (t.status === 'EN_ATTENTE') pending++;
      else if (isTransferCompletedStatus(t.status)) completed++;
      else if (t.status === 'REJETE') rejected++;
      if (t.reconciliationStatus === 'A_RAPPROCHER') toReconcile++;
    }
    return { pending, completed, rejected, toReconcile };
  }, [scopedTransfers]);

  const filteredTransfers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return scopedTransfers.filter((t) => {
      const matchSearch =
        !q ||
        t.transferNumber.toLowerCase().includes(q) ||
        t.createdByName.toLowerCase().includes(q) ||
        (t.destinationLocationName || getTransferLocationName(t.destinationLocationId)).toLowerCase().includes(q) ||
        (t.items || []).some(
          (it) =>
            it.productName.toLowerCase().includes(q) ||
            it.productReference.toLowerCase().includes(q)
        );

      let matchStatus = true;
      if (statusFilter === 'EN_ATTENTE') matchStatus = t.status === 'EN_ATTENTE';
      else if (statusFilter === 'EFFECTUE') matchStatus = isTransferCompletedStatus(t.status);
      else if (statusFilter === 'REJETE') matchStatus = t.status === 'REJETE';
      else if (statusFilter === 'A_RAPPROCHER') matchStatus = t.reconciliationStatus === 'A_RAPPROCHER';

      return matchSearch && matchStatus;
    });
  }, [scopedTransfers, searchTerm, statusFilter]);

  const resolveLocLabel = (locId: string, fallbackName?: string) => {
    return locations.find((l) => l.id === locId)?.name || fallbackName || getTransferLocationName(locId);
  };

  // --- Creation Handlers ---
  const handleOpenCreateModal = async () => {
    setModalError(null);
    setSelectedItems([]);
    setTransferNotes('');
    setCreateItemSearch('');
    setShowCreateModal(true);
    const preview = await getNextTransferNumber();
    setNextTransferPreview(preview);
  };

  const handleAddItemToTransfer = (productId: string) => {
    if (selectedItems.some((i) => i.productId === productId)) return;
    setSelectedItems((prev) => [...prev, { productId, quantity: 1 }]);
    setModalError(null);
  };

  const handleUpdateItemQty = (productId: string, qty: number) => {
    const stock = depotStocks.find((s) => s.productId === productId);
    const maxAvailable = stock ? Math.max(0, stock.currentStock - stock.reservedStock) : 0;
    const clampedQty = Math.max(1, Math.min(Math.floor(qty || 1), Math.max(1, maxAvailable)));
    setSelectedItems((prev) =>
      prev.map((item) => (item.productId === productId ? { ...item, quantity: clampedQty } : item))
    );
  };

  const handleRemoveItem = (productId: string) => {
    setSelectedItems((prev) => prev.filter((i) => i.productId !== productId));
  };

  const handleCreateTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setModalError(null);

    if (selectedItems.length === 0) {
      setModalError('Veuillez ajouter au moins un article à transférer.');
      return;
    }

    try {
      setIsSubmitting(true);
      const created = await createTransfer(
        {
          sourceLocationId: 'depot_principal',
          destinationLocationId,
          items: selectedItems,
          notes: transferNotes,
        },
        currentUser
      );
      setShowCreateModal(false);
      setSelectedItems([]);
      setTransferNotes('');
      setFeedback({
        type: 'success',
        message: `Transfert ${created.transferNumber} créé (EN ATTENTE). ${created.totalItemsCount} unité(s) réservée(s) au Dépôt Principal et notification envoyée à ${resolveLocLabel(created.destinationLocationId)}.`,
      });
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors de la création du transfert.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Reception / Inspection Handlers ---
  const handleOpenReceiveModal = (tr: TransferModel) => {
    setModalError(null);
    const initial: Record<string, { receivedQuantity: number; observation: string }> = {};
    for (const item of tr.items || []) {
      initial[item.productId] = {
        receivedQuantity: item.quantity,
        observation: '',
      };
    }
    setReceptionLines(initial);
    setReceptionComment('');
    setTransferToReceive(tr);
  };

  const receptionHasDiscrepancy = useMemo(() => {
    if (!transferToReceive) return false;
    return (transferToReceive.items || []).some((it) => {
      const entry = receptionLines[it.productId];
      return entry !== undefined && entry.receivedQuantity < it.quantity;
    });
  }, [transferToReceive, receptionLines]);

  const handleConfirmReceptionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !transferToReceive) return;
    setModalError(null);

    if (receptionHasDiscrepancy && receptionComment.trim().length < 3) {
      setModalError(
        'Des quantités reçues sont inférieures aux quantités envoyées : un commentaire détaillant l’anomalie est obligatoire.'
      );
      return;
    }

    const receivedItems: ReceptionLineInput[] = (transferToReceive.items || []).map((it) => {
      const entry = receptionLines[it.productId];
      return {
        productId: it.productId,
        receivedQuantity: entry ? entry.receivedQuantity : it.quantity,
        observation: entry?.observation || '',
      };
    });

    try {
      setIsSubmitting(true);
      const updated = await validateTransfer(transferToReceive.id, currentUser, {
        receivedItems,
        receptionComment: receptionComment.trim(),
      });
      setTransferToReceive(null);
      setFeedback({
        type: 'success',
        message: updated.hasDiscrepancy
          ? `Transfert ${updated.transferNumber} validé avec écart (${updated.totalReceivedCount}/${updated.totalItemsCount} reçus). Le stock boutique a été crédité et un rapprochement physique a été ouvert.`
          : `Transfert ${updated.transferNumber} validé (EFFECTUÉ). ${updated.totalReceivedCount} unité(s) transférée(s) atomiquement vers la boutique.`,
      });
      setReceiptTransfer(updated);
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors de la validation de la réception.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Reject Handlers ---
  const handleOpenRejectModal = (tr: TransferModel) => {
    setModalError(null);
    const initial: Record<string, { receivedQuantity: number; observation: string }> = {};
    for (const item of tr.items || []) {
      initial[item.productId] = { receivedQuantity: 0, observation: '' };
    }
    setRejectObservedLines(initial);
    setRejectionReason('');
    setTransferToReject(tr);
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !transferToReject) return;
    setModalError(null);

    if (rejectionReason.trim().length < 3) {
      setModalError('Le motif du rejet (minimum 3 caractères) est obligatoire.');
      return;
    }

    const observedItems: ReceptionLineInput[] = (transferToReject.items || []).map((it) => ({
      productId: it.productId,
      receivedQuantity: rejectObservedLines[it.productId]?.receivedQuantity ?? 0,
      observation: rejectObservedLines[it.productId]?.observation || '',
    }));

    try {
      setIsSubmitting(true);
      const rejected = await rejectTransfer(
        transferToReject.id,
        rejectionReason.trim(),
        currentUser,
        observedItems
      );
      setTransferToReject(null);
      setFeedback({
        type: 'success',
        message: `Transfert ${rejected.transferNumber} rejeté (REJETÉ). La réservation au Dépôt a été annulée et la procédure de rapprochement physique est ouverte.`,
      });
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors du rejet du transfert.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // --- Physical Reconciliation Handlers ---
  const handleOpenReconcileModal = (tr: TransferModel) => {
    setModalError(null);
    const initial: Record<string, { returnedQuantity: number; lostQuantity: number }> = {};
    for (const item of tr.items || []) {
      const sent = Number(item.quantity || 0);
      const rec = tr.status === 'REJETE' ? 0 : Number(item.receivedQuantity ?? sent);
      const toAccount = Math.max(0, sent - rec);
      if (toAccount > 0) {
        initial[item.productId] = { returnedQuantity: toAccount, lostQuantity: 0 };
      }
    }
    setReconcileLines(initial);
    setReconciliationNotes('');
    setTransferToReconcile(tr);
  };

  const handleConfirmReconcileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !transferToReconcile) return;
    setModalError(null);

    if (reconciliationNotes.trim().length < 3) {
      setModalError('Une note explicative de rapprochement physique (min. 3 caractères) est obligatoire.');
      return;
    }

    const lines = Object.entries(reconcileLines).map(([productId, vals]) => ({
      productId,
      returnedQuantity: vals.returnedQuantity,
      lostQuantity: vals.lostQuantity,
    }));

    try {
      setIsSubmitting(true);
      const updated = await reconcileTransfer(
        transferToReconcile.id,
        lines,
        reconciliationNotes.trim(),
        currentUser
      );
      setTransferToReconcile(null);
      setFeedback({
        type: 'success',
        message: `Rapprochement physique clôturé pour ${updated.transferNumber}. Tous les écarts sont justifiés et tracés dans les mouvements de stock.`,
      });
    } catch (err: any) {
      setModalError(err.message || 'Erreur lors du rapprochement physique.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-7xl mx-auto">
      {/* En-tête */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Transferts de Marchandises
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Émission depuis le Dépôt Principal vers Boutique 1 ou Boutique 2 · Numérotation serveur TRF-AAAA-00001
          </p>
        </div>

        {canCreateTransfer && (
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-sm transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Nouveau Transfert</span>
          </button>
        )}
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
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
            className="p-1 rounded hover:bg-black/5 cursor-pointer shrink-0"
            aria-label="Fermer la notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Alerte notification temps réel pour le Vendeur Principal destinataire */}
      {pendingForCurrentBoutique.length > 0 && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-blue-600 text-white shrink-0">
              <BellRing className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-bold text-blue-950">
                {pendingForCurrentBoutique.length} transfert(s) en attente de réception dans votre boutique
              </p>
              <p className="text-[11px] text-blue-800 mt-0.5">
                Vérifiez physiquement les articles et quantités reçues avant de valider ou de rejeter chaque livraison.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleOpenReceiveModal(pendingForCurrentBoutique[0])}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inspecter {pendingForCurrentBoutique[0].transferNumber}
          </button>
        </div>
      )}

      {/* Bandeau résumé + règle de séparation des tâches */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">En attente</p>
          <p className="text-xl font-black text-amber-600 font-mono tabular-nums mt-0.5">
            {summaryCounts.pending}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Effectués</p>
          <p className="text-xl font-black text-emerald-700 font-mono tabular-nums mt-0.5">
            {summaryCounts.completed}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">Rejetés</p>
          <p className="text-xl font-black text-red-600 font-mono tabular-nums mt-0.5">
            {summaryCounts.rejected}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3.5">
          <p className="text-[11px] font-semibold text-slate-500">À rapprocher</p>
          <p className="text-xl font-black text-blue-700 font-mono tabular-nums mt-0.5">
            {summaryCounts.toReconcile}
          </p>
        </div>
      </div>

      {/* Filtres */}
      <div className="bg-white p-3.5 rounded-xl border border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Référence TRF-, article, boutique, émetteur..."
            className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
          <span className="text-xs font-semibold text-slate-600 shrink-0">Statut :</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-medium text-slate-700"
          >
            <option value="ALL">Tous les statuts</option>
            <option value="EN_ATTENTE">EN ATTENTE</option>
            <option value="EFFECTUE">EFFECTUÉ</option>
            <option value="REJETE">REJETÉ</option>
            <option value="A_RAPPROCHER">À RAPPROCHER</option>
          </select>
        </div>
      </div>

      {/* Liste des transferts */}
      <div className="space-y-4">
        {filteredTransfers.length === 0 ? (
          <div className="bg-white rounded-xl p-10 text-center text-slate-400 border border-slate-200">
            <ArrowLeftRight className="w-10 h-10 mx-auto text-slate-300 mb-2" />
            <p className="text-sm font-semibold text-slate-600">Aucun transfert correspondant</p>
            <p className="text-xs text-slate-400 mt-1">
              Les bons de transfert inter-sites apparaîtront ici dès leur émission.
            </p>
          </div>
        ) : (
          filteredTransfers.map((tr) => {
            const isPending = tr.status === 'EN_ATTENTE';
            const isCompleted = isTransferCompletedStatus(tr.status);
            const isRejected = tr.status === 'REJETE';
            const needsReconciliation = tr.reconciliationStatus === 'A_RAPPROCHER';
            const statusText = getTransferStatusDisplayLabel(tr.status);

            const actionPerm = currentUser
              ? canRoleApproveOrRejectTransfer(currentUser, tr)
              : { allowed: false };

            const totalReceived =
              tr.totalReceivedCount !== undefined
                ? tr.totalReceivedCount
                : isRejected
                ? 0
                : tr.totalItemsCount;

            return (
              <div
                key={tr.id}
                className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-4"
              >
                {/* En-tête carte transfert */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-mono font-black text-blue-700 text-sm tabular-nums">
                      {tr.transferNumber}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded border ${
                        isPending
                          ? 'bg-amber-50 text-amber-800 border-amber-300'
                          : isCompleted
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                          : 'bg-red-50 text-red-800 border-red-300'
                      }`}
                    >
                      {isPending && <Clock className="w-3 h-3" />}
                      {isCompleted && <CheckCircle2 className="w-3 h-3" />}
                      {isRejected && <XCircle className="w-3 h-3" />}
                      {statusText}
                    </span>

                    {needsReconciliation && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded border bg-red-50 text-red-700 border-red-300">
                        <AlertTriangle className="w-3 h-3" />
                        Rapprochement physique requis
                      </span>
                    )}
                    {tr.reconciliationStatus === 'RAPPROCHE' && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-0.5 rounded border bg-blue-50 text-blue-800 border-blue-200">
                        <ClipboardCheck className="w-3 h-3" />
                        Rapproché physiquement
                      </span>
                    )}
                  </div>

                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    Émis le {formatDateTimeAbidjan(tr.createdAtMillis || tr.createdAt)}
                  </span>
                </div>

                {/* Flux & Métadonnées */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-500 uppercase">Dépôt Émetteur</span>
                    <p className="font-bold text-slate-900 mt-0.5 flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>{resolveLocLabel(tr.sourceLocationId, tr.sourceLocationName)}</span>
                    </p>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Manager : <span className="font-semibold">{tr.createdByName}</span>
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-500 uppercase">Boutique Destinataire</span>
                    <p className="font-bold text-slate-900 mt-0.5 flex items-center gap-1.5">
                      <Store className="w-3.5 h-3.5 text-red-600 shrink-0" />
                      <span>{resolveLocLabel(tr.destinationLocationId, tr.destinationLocationName)}</span>
                    </p>
                    <p className="text-[11px] text-slate-600 mt-1">
                      {tr.validatedByName ? (
                        <span>
                          Réceptionnaire : <span className="font-semibold text-slate-900">{tr.validatedByName}</span>
                          {tr.validatedAtMillis ? ` · ${formatDateTimeAbidjan(tr.validatedAtMillis)}` : ''}
                        </span>
                      ) : (
                        <span className="text-amber-700 font-medium">En attente de vérification boutique</span>
                      )}
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold text-slate-500 uppercase">Quantités</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {isPending
                          ? `${tr.totalItemsCount} envoyée(s)`
                          : `${totalReceived} / ${tr.totalItemsCount} reçue(s)`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-slate-200">
                      <span className="text-[11px] text-slate-500">Valeur stock :</span>
                      <span className="font-mono font-black text-blue-800 tabular-nums">
                        {formatFCFA(tr.totalValue)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Tableau détaillé des articles */}
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Réf.</th>
                        <th className="px-3 py-2">Article</th>
                        <th className="px-3 py-2">Caractéristiques</th>
                        <th className="px-3 py-2 text-right">Envoyé</th>
                        {!isPending && <th className="px-3 py-2 text-right">Reçu</th>}
                        {!isPending && <th className="px-3 py-2">Observation / Écart</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(tr.items || []).map((item, idx) => {
                        const sent = Number(item.quantity || 0);
                        const rec =
                          item.receivedQuantity !== undefined
                            ? Number(item.receivedQuantity)
                            : isRejected
                            ? 0
                            : sent;
                        const diff = sent - rec;

                        return (
                          <tr key={`${item.productId}_${idx}`} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-mono font-bold text-blue-700 tabular-nums whitespace-nowrap">
                              {item.productReference}
                            </td>
                            <td className="px-3 py-2 font-semibold text-slate-900">
                              {item.productName}
                            </td>
                            <td className="px-3 py-2 text-slate-500">
                              {item.characteristics || '-'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {sent}
                            </td>
                            {!isPending && (
                              <td
                                className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                                  diff > 0 ? 'text-red-600' : 'text-emerald-700'
                                }`}
                              >
                                {rec}
                              </td>
                            )}
                            {!isPending && (
                              <td className="px-3 py-2 text-slate-600">
                                {diff > 0 ? (
                                  <span className="text-red-700 font-semibold">
                                    Écart : -{diff}
                                    {item.returnedQuantity ? ` (${item.returnedQuantity} retourné(s))` : ''}
                                    {item.itemObservation ? ` · ${item.itemObservation}` : ''}
                                  </span>
                                ) : (
                                  item.itemObservation || 'Conforme'
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Observations / Commentaires */}
                {(tr.notes || tr.receptionComment || tr.rejectionReason || tr.reconciliationNotes) && (
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                    {tr.notes && (
                      <p className="text-slate-700">
                        <span className="font-bold text-slate-800">Observation Manager :</span> {tr.notes}
                      </p>
                    )}
                    {isRejected && tr.rejectionReason && (
                      <p className="text-red-700">
                        <span className="font-bold">Motif du rejet :</span> {tr.rejectionReason}
                      </p>
                    )}
                    {!isRejected && tr.receptionComment && (
                      <p className="text-slate-700">
                        <span className="font-bold text-slate-800">Commentaire réception :</span>{' '}
                        {tr.receptionComment}
                      </p>
                    )}
                    {tr.reconciliationNotes && (
                      <p className="text-blue-800">
                        <span className="font-bold">Rapprochement ({tr.reconciledByName}) :</span>{' '}
                        {tr.reconciliationNotes}
                      </p>
                    )}
                  </div>
                )}

                {/* Actions */}
                <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
                  <div className="text-[11px] text-slate-500">
                    {isPending && isDepotManager ? (
                      <span className="inline-flex items-center gap-1.5 text-amber-800 font-medium">
                        <ShieldCheck className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        Sécurité : le Manager du dépôt ne peut pas approuver ou rejeter une réception boutique.
                      </span>
                    ) : isPending && actionPerm.allowed ? (
                      <span>
                        Contrôlez les quantités reçues et les caractéristiques avant validation.
                      </span>
                    ) : (
                      <span>Traçabilité complète enregistrée dans le journal d’audit.</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isPending && actionPerm.allowed && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleOpenRejectModal(tr)}
                          className="px-3.5 py-2 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Rejeter
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenReceiveModal(tr)}
                          className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-xs transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Inspecter &amp; Réceptionner</span>
                        </button>
                      </>
                    )}

                    {needsReconciliation && canCreateTransfer && (
                      <button
                        type="button"
                        onClick={() => handleOpenReconcileModal(tr)}
                        className="px-3.5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <ClipboardCheck className="w-4 h-4" />
                        <span>Rapprochement Physique</span>
                      </button>
                    )}

                    {isCompleted && (
                      <>
                        <button
                          type="button"
                          onClick={() => exportTransferReceiptPdf(tr)}
                          className="px-3 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Reçu PDF</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setReceiptTransfer(tr)}
                          className="px-3 py-2 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Aperçu A4</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Modal 1 : Créer un Transfert */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Créer un Bon de Transfert ({nextTransferPreview})
                </h3>
                <p className="text-xs text-slate-500">
                  Réservation immédiate au Dépôt Principal sans modifier le stock boutique avant réception
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateTransferSubmit} className="space-y-4 pt-4 text-xs overflow-y-auto flex-1">
              {modalError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 font-medium">
                  {modalError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Source</label>
                  <div className="px-3 py-2 bg-slate-100 border border-slate-200 rounded-lg font-semibold text-slate-700">
                    Dépôt Principal
                  </div>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Boutique Destinataire *
                  </label>
                  <select
                    value={destinationLocationId}
                    onChange={(e) => setDestinationLocationId(e.target.value as 'boutique_1' | 'boutique_2')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                  >
                    <option value="boutique_1">Boutique 1 — Plateau Centre</option>
                    <option value="boutique_2">Boutique 2 — Cocody Angré</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="font-bold text-slate-700">
                    Articles disponibles au Dépôt Principal :
                  </label>
                  <input
                    type="text"
                    value={createItemSearch}
                    onChange={(e) => setCreateItemSearch(e.target.value)}
                    placeholder="Filtrer par nom ou référence..."
                    className="px-2.5 py-1 border border-slate-200 rounded-lg text-xs w-56"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto border border-slate-200 rounded-lg p-2 bg-slate-50">
                  {activeDepotProducts.map((p) => {
                    const st = depotStocks.find((s) => s.productId === p.id);
                    const available = st ? Math.max(0, st.currentStock - st.reservedStock) : 0;
                    const isAdded = selectedItems.some((i) => i.productId === p.id);

                    return (
                      <div
                        key={p.id}
                        className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                          available <= 0
                            ? 'opacity-45 bg-slate-100 border-slate-200'
                            : isAdded
                            ? 'bg-blue-50 border-blue-300'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 truncate">{p.name}</p>
                          <p className="text-[10px] text-slate-500 font-mono">
                            {p.reference} · Dispo : <span className="font-bold text-slate-800">{available}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={available <= 0 || isAdded}
                          onClick={() => handleAddItemToTransfer(p.id)}
                          className="px-2.5 py-1 text-[11px] font-bold rounded bg-blue-600 text-white disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {isAdded ? 'Ajouté' : '+ Ajouter'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {selectedItems.length > 0 && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Articles sélectionnés ({selectedItems.length}) :
                  </label>
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200">
                        <tr>
                          <th className="p-2.5">Article</th>
                          <th className="p-2.5 text-center">Quantité envoyée</th>
                          <th className="p-2.5 text-right">Retirer</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {selectedItems.map((item) => {
                          const p = products.find((x) => x.id === item.productId);
                          const st = depotStocks.find((x) => x.productId === item.productId);
                          const maxAvailable = st ? Math.max(0, st.currentStock - st.reservedStock) : 0;

                          return (
                            <tr key={item.productId}>
                              <td className="p-2.5">
                                <p className="font-bold text-slate-800">
                                  <span className="font-mono text-blue-700 mr-1.5">{p?.reference}</span>
                                  {p?.name}
                                </p>
                                <p className="text-[10px] text-slate-500">
                                  {p?.characteristics || 'Standard'} · Disponible : {maxAvailable}
                                </p>
                              </td>
                              <td className="p-2.5 text-center">
                                <input
                                  type="number"
                                  min={1}
                                  max={maxAvailable}
                                  value={item.quantity}
                                  onChange={(e) => handleUpdateItemQty(item.productId, Number(e.target.value))}
                                  className="w-20 px-2 py-1 border border-slate-300 rounded text-center font-bold font-mono tabular-nums"
                                />
                              </td>
                              <td className="p-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(item.productId)}
                                  className="text-red-500 hover:text-red-700 p-1 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Observation (transport, consignes, bordereau) :
                </label>
                <textarea
                  rows={2}
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="Ex : Expédition véhicule utilitaire 10h30, cartons scellés..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || selectedItems.length === 0}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Enregistrement...' : 'Émettre & Réserver au Dépôt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2 : Inspection & Réception Boutique (Quantités réellement reçues + anomalie) */}
      {transferToReceive && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Réception du transfert {transferToReceive.transferNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Vérifiez chaque article et saisissez les quantités réellement reçues en boutique.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferToReceive(null)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReceptionSubmit} className="space-y-4 pt-4 text-xs overflow-y-auto flex-1">
              {modalError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 font-medium">
                  {modalError}
                </div>
              )}

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">Réf. &amp; Article</th>
                      <th className="p-2.5">Caractéristiques</th>
                      <th className="p-2.5 text-right">Envoyé</th>
                      <th className="p-2.5 text-center">Reçu réel</th>
                      <th className="p-2.5">Note ligne</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(transferToReceive.items || []).map((item) => {
                      const entry = receptionLines[item.productId] || {
                        receivedQuantity: item.quantity,
                        observation: '',
                      };
                      const diff = item.quantity - entry.receivedQuantity;
                      return (
                        <tr key={item.productId}>
                          <td className="p-2.5">
                            <span className="font-mono font-bold text-blue-700 block">
                              {item.productReference}
                            </span>
                            <span className="font-semibold text-slate-900">{item.productName}</span>
                          </td>
                          <td className="p-2.5 text-slate-500">{item.characteristics || '-'}</td>
                          <td className="p-2.5 text-right font-mono font-bold tabular-nums">
                            {item.quantity}
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={item.quantity}
                              value={entry.receivedQuantity}
                              onChange={(e) => {
                                const val = Math.max(
                                  0,
                                  Math.min(item.quantity, Math.floor(Number(e.target.value) || 0))
                                );
                                setReceptionLines((prev) => ({
                                  ...prev,
                                  [item.productId]: { ...entry, receivedQuantity: val },
                                }));
                              }}
                              className={`w-20 px-2 py-1 border rounded text-center font-mono font-bold tabular-nums ${
                                diff > 0
                                  ? 'border-red-400 bg-red-50 text-red-700'
                                  : 'border-slate-300'
                              }`}
                            />
                            {diff > 0 && (
                              <span className="block text-[10px] text-red-600 font-semibold mt-0.5">
                                Manquant : {diff}
                              </span>
                            )}
                          </td>
                          <td className="p-2.5">
                            <input
                              type="text"
                              value={entry.observation}
                              onChange={(e) =>
                                setReceptionLines((prev) => ({
                                  ...prev,
                                  [item.productId]: { ...entry, observation: e.target.value },
                                }))
                              }
                              placeholder={diff > 0 ? 'Préciser l’anomalie...' : 'Optionnel'}
                              className="w-full px-2 py-1 border border-slate-200 rounded text-xs"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {receptionHasDiscrepancy && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px]">
                  <strong>Écart détecté :</strong> Seules les quantités réellement reçues seront entrées en boutique et sorties définitivement du dépôt. Les unités manquantes resteront tracées pour rapprochement physique (aucune unité ne disparaît automatiquement).
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Commentaire de réception {receptionHasDiscrepancy ? '* (obligatoire en cas d’anomalie)' : '(optionnel)'}
                </label>
                <textarea
                  rows={2}
                  required={receptionHasDiscrepancy}
                  value={receptionComment}
                  onChange={(e) => setReceptionComment(e.target.value)}
                  placeholder="Ex : 2 unités manquantes dans le carton n°2, bon signé avec réserve..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setTransferToReceive(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Validation atomique...' : 'Confirmer la Réception (EFFECTUÉ)'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3 : Rejet du Transfert */}
      {transferToReject && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="font-bold text-red-700 text-base">
                Rejeter le Transfert {transferToReject.transferNumber}
              </h3>
              <button
                type="button"
                onClick={() => setTransferToReject(null)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleRejectSubmit} className="space-y-4 pt-4 text-xs overflow-y-auto flex-1">
              {modalError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 font-medium">
                  {modalError}
                </div>
              )}

              <p className="text-slate-600">
                Le rejet libère la réservation au Dépôt Principal sans incrémenter le stock de la boutique et déclenche une procédure de rapprochement physique.
              </p>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                    <tr>
                      <th className="p-2">Article</th>
                      <th className="p-2 text-right">Envoyé</th>
                      <th className="p-2 text-center">Qté constatée à l’arrivée</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(transferToReject.items || []).map((item) => {
                      const obs = rejectObservedLines[item.productId] || { receivedQuantity: 0, observation: '' };
                      return (
                        <tr key={item.productId}>
                          <td className="p-2 font-semibold text-slate-800">{item.productName}</td>
                          <td className="p-2 text-right font-mono tabular-nums">{item.quantity}</td>
                          <td className="p-2 text-center">
                            <input
                              type="number"
                              min={0}
                              max={item.quantity}
                              value={obs.receivedQuantity}
                              onChange={(e) => {
                                const val = Math.max(
                                  0,
                                  Math.min(item.quantity, Math.floor(Number(e.target.value) || 0))
                                );
                                setRejectObservedLines((prev) => ({
                                  ...prev,
                                  [item.productId]: { ...obs, receivedQuantity: val },
                                }));
                              }}
                              className="w-20 px-2 py-1 border border-slate-300 rounded text-center font-mono tabular-nums"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Motif obligatoire du rejet / anomalie *
                </label>
                <textarea
                  required
                  rows={3}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Ex : Marchandise endommagée pendant le transport, erreur d’articles..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setTransferToReject(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Traitement...' : 'Confirmer le Rejet (REJETÉ)'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4 : Rapprochement Physique (Manager / Super Admin) */}
      {transferToReconcile && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Rapprochement Physique — {transferToReconcile.transferNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Comptabilisez chaque unité non réceptionnée en boutique (retour au dépôt ou perte justifiée).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferToReconcile(null)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReconcileSubmit} className="space-y-4 pt-4 text-xs overflow-y-auto flex-1">
              {modalError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 font-medium">
                  {modalError}
                </div>
              )}

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                    <tr>
                      <th className="p-2.5">Article</th>
                      <th className="p-2.5 text-right">À justifier</th>
                      <th className="p-2.5 text-center">Retourné au Dépôt</th>
                      <th className="p-2.5 text-center">Manquant / Perte</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(transferToReconcile.items || []).map((item) => {
                      const sent = Number(item.quantity || 0);
                      const rec =
                        transferToReconcile.status === 'REJETE'
                          ? 0
                          : Number(item.receivedQuantity ?? sent);
                      const toAccount = Math.max(0, sent - rec);
                      if (toAccount === 0) return null;

                      const line = reconcileLines[item.productId] || {
                        returnedQuantity: toAccount,
                        lostQuantity: 0,
                      };

                      return (
                        <tr key={item.productId}>
                          <td className="p-2.5">
                            <span className="font-mono font-bold text-blue-700 mr-1.5">
                              {item.productReference}
                            </span>
                            <span className="font-semibold text-slate-900">{item.productName}</span>
                          </td>
                          <td className="p-2.5 text-right font-mono font-bold tabular-nums">
                            {toAccount}
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={toAccount}
                              value={line.returnedQuantity}
                              onChange={(e) => {
                                const ret = Math.max(
                                  0,
                                  Math.min(toAccount, Math.floor(Number(e.target.value) || 0))
                                );
                                setReconcileLines((prev) => ({
                                  ...prev,
                                  [item.productId]: {
                                    returnedQuantity: ret,
                                    lostQuantity: toAccount - ret,
                                  },
                                }));
                              }}
                              className="w-20 px-2 py-1 border border-slate-300 rounded text-center font-mono font-bold tabular-nums"
                            />
                          </td>
                          <td className="p-2.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={toAccount}
                              value={line.lostQuantity}
                              onChange={(e) => {
                                const lost = Math.max(
                                  0,
                                  Math.min(toAccount, Math.floor(Number(e.target.value) || 0))
                                );
                                setReconcileLines((prev) => ({
                                  ...prev,
                                  [item.productId]: {
                                    returnedQuantity: toAccount - lost,
                                    lostQuantity: lost,
                                  },
                                }));
                              }}
                              className="w-20 px-2 py-1 border border-slate-300 rounded text-center font-mono font-bold tabular-nums text-red-700"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Compte-rendu du rapprochement physique *
                </label>
                <textarea
                  required
                  rows={3}
                  value={reconciliationNotes}
                  onChange={(e) => setReconciliationNotes(e.target.value)}
                  placeholder="Ex : Colis revenu physiquement au dépôt central après contrôle contradictoire..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setTransferToReconcile(null)}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Clôture...' : 'Clôturer le Rapprochement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 5 : Aperçu & Impression Reçu A4 */}
      <TransferReceiptPrintModal
        transfer={receiptTransfer}
        onClose={() => setReceiptTransfer(null)}
      />
    </div>
  );
};
