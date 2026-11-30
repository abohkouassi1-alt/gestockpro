import React, { useState, useMemo, useEffect } from 'react';
import {
  ClipboardCheck,
  Search,
  CheckCircle2,
  AlertCircle,
  Save,
  RotateCcw,
  SlidersHorizontal,
  Truck,
  FileText,
  Download,
  Printer,
  Target,
  ArrowRight,
  PackageCheck,
  AlertTriangle,
  History,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  BoutiqueTargetModel,
  InventorySessionModel,
  LocationModel,
  PageId,
  ProductModel,
  SaleModel,
  SalesReportModel,
  StockModel,
  TransferModel,
} from '../types';
import {
  formatFCFA,
  formatDateTimeAbidjan,
  saveBoutiqueTargets,
  validateInventorySession,
  createTransfer,
} from '../services/firebaseService';
import {
  computeBoutiqueReplenishmentRows,
  BoutiqueReplenishmentRow,
} from '../utils/inventoryReplenishmentEngine';
import { exportInventoryReportPdf } from '../utils/exportImport';
import { InventoryReportPrintModal } from '../components/InventoryReportPrintModal';
import { Card } from '../components/common/Card';
import { StatCard } from '../components/common/StatCard';

interface InventairesPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
  sales: SaleModel[];
  dailyReports: SalesReportModel[];
  transfers: TransferModel[];
  boutiqueTargets: BoutiqueTargetModel[];
  inventories: InventorySessionModel[];
  selectedLocationFilter: string;
  onNavigate?: (page: PageId) => void;
}

type ActiveTab = 'replenishment' | 'physical_inventory' | 'history';

export const InventairesPage: React.FC<InventairesPageProps> = ({
  products,
  stocks,
  locations,
  sales,
  dailyReports,
  transfers,
  boutiqueTargets,
  inventories,
  selectedLocationFilter,
  onNavigate,
}) => {
  const { currentUser } = useAuth();
  const isManagerOrAdmin =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';
  const isBoutiqueLocked = currentUser?.role === 'boutique_lead_seller';

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    isManagerOrAdmin ? 'replenishment' : 'physical_inventory'
  );

  useEffect(() => {
    if (!isManagerOrAdmin && activeTab === 'replenishment') {
      setActiveTab('physical_inventory');
    }
  }, [isManagerOrAdmin, activeTab]);

  // -----------------------------------------------------------
  // ÉTAT GLOBAL FEEDBACK & MODALES
  // -----------------------------------------------------------
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    createdSession?: InventorySessionModel;
    createdTransferNumber?: string;
  } | null>(null);
  const [printSession, setPrintSession] = useState<InventorySessionModel | null>(null);

  // -----------------------------------------------------------
  // ONGLET 1 : RÉAPPROVISIONNEMENT BOUTIQUES
  // -----------------------------------------------------------
  const initialBoutique: 'boutique_1' | 'boutique_2' =
    selectedLocationFilter === 'boutique_2' ? 'boutique_2' : 'boutique_1';
  const [selectedBoutiqueId, setSelectedBoutiqueId] = useState<'boutique_1' | 'boutique_2'>(
    initialBoutique
  );
  const [replSearch, setReplSearch] = useState('');
  const [onlyNeedsFilter, setOnlyNeedsFilter] = useState(false);

  // Cibles modifiées (draft non encore sauvegardé)
  const [draftTargets, setDraftTargets] = useState<Record<string, number>>({});
  const [savingTargets, setSavingTargets] = useState(false);

  // Sélection & quantités pour transfert de réapprovisionnement
  const [selectedForTransfer, setSelectedForTransfer] = useState<Record<string, boolean>>({});
  const [customTransferQtys, setCustomTransferQtys] = useState<Record<string, number>>({});
  const [transferNote, setTransferNote] = useState('');
  const [showTransferConfirm, setShowTransferConfirm] = useState(false);
  const [creatingTransfer, setCreatingTransfer] = useState(false);

  const effectiveTargets = useMemo(() => {
    if (Object.keys(draftTargets).length === 0) return boutiqueTargets;
    const map = new Map<string, BoutiqueTargetModel>();
    for (const t of boutiqueTargets) {
      map.set(`${t.locationId}_${t.productId}`, t);
    }
    for (const [pid, qty] of Object.entries(draftTargets)) {
      const key = `${selectedBoutiqueId}_${pid}`;
      const existing = map.get(key);
      const prod = products.find((p) => p.id === pid);
      map.set(key, {
        id: key,
        locationId: selectedBoutiqueId,
        productId: pid,
        productReference: existing?.productReference || prod?.reference || '',
        productName: existing?.productName || prod?.name || '',
        targetQuantity: qty,
        updatedAt: existing?.updatedAt || new Date().toISOString(),
        updatedAtMillis: existing?.updatedAtMillis || Date.now(),
        updatedBy: existing?.updatedBy || '',
      });
    }
    return Array.from(map.values());
  }, [boutiqueTargets, draftTargets, selectedBoutiqueId, products]);

  const { rows: replenishmentRows, summary: boutiqueSalesSummary } = useMemo(
    () =>
      computeBoutiqueReplenishmentRows({
        boutiqueId: selectedBoutiqueId,
        products,
        stocks,
        targets: effectiveTargets,
        sales,
        dailyReports,
        transfers,
        inventories,
      }),
    [
      selectedBoutiqueId,
      products,
      stocks,
      effectiveTargets,
      sales,
      dailyReports,
      transfers,
      inventories,
    ]
  );

  const filteredReplenishmentRows = useMemo(() => {
    const q = replSearch.trim().toLowerCase();
    return replenishmentRows.filter((row) => {
      if (onlyNeedsFilter && row.suggestedTransferQuantity <= 0) return false;
      if (!q) return true;
      return (
        row.productName.toLowerCase().includes(q) ||
        row.productReference.toLowerCase().includes(q) ||
        row.characteristics.toLowerCase().includes(q)
      );
    });
  }, [replenishmentRows, replSearch, onlyNeedsFilter]);

  const replStats = useMemo(() => {
    let neededArticlesCount = 0;
    let totalSuggestedUnits = 0;
    let shortDepotCount = 0;
    for (const r of replenishmentRows) {
      if (r.suggestedTransferQuantity > 0) {
        neededArticlesCount += 1;
        totalSuggestedUnits += r.suggestedTransferQuantity;
        if (r.isDepotShort) shortDepotCount += 1;
      }
    }
    return { neededArticlesCount, totalSuggestedUnits, shortDepotCount };
  }, [replenishmentRows]);

  const handleBoutiqueSwitch = (bId: 'boutique_1' | 'boutique_2') => {
    setSelectedBoutiqueId(bId);
    setDraftTargets({});
    setSelectedForTransfer({});
    setCustomTransferQtys({});
    setFeedback(null);
  };

  const handleDraftTargetChange = (productId: string, val: number) => {
    const safeVal = Math.max(0, Math.floor(Number(val) || 0));
    setDraftTargets((prev) => ({ ...prev, [productId]: safeVal }));
  };

  const handlePrefillTargetsFromMax = () => {
    const nextDrafts: Record<string, number> = { ...draftTargets };
    let count = 0;
    for (const row of replenishmentRows) {
      if (!row.hasCustomTarget && nextDrafts[row.productId] === undefined) {
        const prod = products.find((p) => p.id === row.productId);
        if (prod && prod.maxStock > 0) {
          nextDrafts[row.productId] = prod.maxStock;
          count += 1;
        }
      }
    }
    if (count === 0) {
      setFeedback({
        type: 'error',
        text: 'Tous les articles actifs possèdent déjà une quantité cible configurée.',
      });
      return;
    }
    setDraftTargets(nextDrafts);
    setFeedback({
      type: 'success',
      text: `${count} quantité(s) cible(s) pré-remplie(s) depuis qteMax. Cliquez sur « Enregistrer les cibles » pour confirmer.`,
    });
  };

  const handleSaveTargets = async () => {
    if (!currentUser || Object.keys(draftTargets).length === 0) return;
    try {
      setSavingTargets(true);
      const payload = Object.entries(draftTargets).map(([productId, targetQuantity]) => ({
        productId,
        targetQuantity: Math.max(0, Math.floor(Number(targetQuantity) || 0)),
      }));
      await saveBoutiqueTargets(selectedBoutiqueId, payload, currentUser);
      setDraftTargets({});
      setFeedback({
        type: 'success',
        text: `${payload.length} quantité(s) cible(s) enregistrée(s) pour ${
          locations.find((l) => l.id === selectedBoutiqueId)?.name || selectedBoutiqueId
        }.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Erreur lors de la sauvegarde des cibles.' });
    } finally {
      setSavingTargets(false);
    }
  };

  const getPlannedTransferQty = (row: BoutiqueReplenishmentRow): number => {
    if (customTransferQtys[row.productId] !== undefined) {
      return Math.max(0, Math.floor(customTransferQtys[row.productId]));
    }
    return Math.min(row.suggestedTransferQuantity, row.depotAvailableStock);
  };

  const isRowCheckedForTransfer = (row: BoutiqueReplenishmentRow): boolean => {
    if (selectedForTransfer[row.productId] !== undefined) {
      return selectedForTransfer[row.productId];
    }
    return row.suggestedTransferQuantity > 0 && row.depotAvailableStock > 0;
  };

  const selectedTransferLines = useMemo(() => {
    const lines: Array<{ row: BoutiqueReplenishmentRow; qty: number }> = [];
    for (const row of replenishmentRows) {
      if (!isRowCheckedForTransfer(row)) continue;
      const qty = getPlannedTransferQty(row);
      if (qty > 0) {
        lines.push({ row, qty });
      }
    }
    return lines;
  }, [replenishmentRows, selectedForTransfer, customTransferQtys]);

  const handleSelectRecommendedAll = () => {
    const nextSel: Record<string, boolean> = {};
    const nextQty: Record<string, number> = {};
    for (const r of replenishmentRows) {
      const qty = Math.min(r.suggestedTransferQuantity, r.depotAvailableStock);
      if (qty > 0) {
        nextSel[r.productId] = true;
        nextQty[r.productId] = qty;
      } else {
        nextSel[r.productId] = false;
      }
    }
    setSelectedForTransfer(nextSel);
    setCustomTransferQtys(nextQty);
  };

  const handleOpenTransferConfirm = () => {
    if (selectedTransferLines.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Aucun article sélectionné avec une quantité > 0 et du stock disponible au dépôt.',
      });
      return;
    }
    const overDepot = selectedTransferLines.find((l) => l.qty > l.row.depotAvailableStock);
    if (overDepot) {
      setFeedback({
        type: 'error',
        text: `Stock disponible insuffisant au Dépôt Principal pour "${overDepot.row.productName}" (Dispo : ${overDepot.row.depotAvailableStock}, demandé : ${overDepot.qty}).`,
      });
      return;
    }
    setShowTransferConfirm(true);
  };

  const handleConfirmCreateReplenishmentTransfer = async () => {
    if (!currentUser || selectedTransferLines.length === 0) return;
    try {
      setCreatingTransfer(true);
      const created = await createTransfer(
        {
          destinationLocationId: selectedBoutiqueId,
          items: selectedTransferLines.map((l) => ({
            productId: l.row.productId,
            quantity: l.qty,
          })),
          notes:
            transferNote.trim() ||
            `Réapprovisionnement calculé depuis rapports journaliers et cibles (${selectedTransferLines.length} art.)`,
        },
        currentUser
      );
      setShowTransferConfirm(false);
      setSelectedForTransfer({});
      setCustomTransferQtys({});
      setTransferNote('');
      setFeedback({
        type: 'success',
        text: `Transfert de réapprovisionnement ${created.transferNumber} créé en attente de réception boutique.`,
        createdTransferNumber: created.transferNumber,
      });
    } catch (err: any) {
      setShowTransferConfirm(false);
      setFeedback({ type: 'error', text: err.message || 'Erreur lors de la création du transfert.' });
    } finally {
      setCreatingTransfer(false);
    }
  };

  // -----------------------------------------------------------
  // ONGLET 2 : INVENTAIRE PHYSIQUE (DÉPÔT & BOUTIQUES)
  // -----------------------------------------------------------
  const defaultInvLocation =
    currentUser?.role === 'boutique_lead_seller' && currentUser.assignedLocationId
      ? currentUser.assignedLocationId
      : selectedLocationFilter !== 'ALL'
      ? selectedLocationFilter
      : 'depot_principal';

  const [invLocationId, setInvLocationId] = useState<string>(defaultInvLocation);
  const [invSearch, setInvSearch] = useState('');
  const [onlyDiscrepancies, setOnlyDiscrepancies] = useState(false);
  const [countedQuantities, setCountedQuantities] = useState<Record<string, number>>({});
  const [justifications, setJustifications] = useState<Record<string, string>>({});
  const [sessionNotes, setSessionNotes] = useState('');
  const [showInvConfirmModal, setShowInvConfirmModal] = useState(false);
  const [isValidatingInv, setIsValidatingInv] = useState(false);

  const activeInvLocObj = useMemo(
    () => locations.find((l) => l.id === invLocationId),
    [locations, invLocationId]
  );

  // Ventes depuis le dernier inventaire validé pour le site inspecté
  const latestInvForSite = useMemo(() => {
    return (
      inventories
        .filter((inv) => inv.locationId === invLocationId && inv.status === 'VALIDE')
        .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0))[0] || null
    );
  }, [inventories, invLocationId]);

  const salesSinceInvByProduct = useMemo(() => {
    const map = new Map<string, number>();
    const checkpointMs = latestInvForSite ? Number(latestInvForSite.createdAtMillis || 0) : 0;
    for (const s of sales) {
      if (s.locationId !== invLocationId || s.status !== 'COMPLETED') continue;
      if (Number(s.createdAtMillis || 0) <= checkpointMs) continue;
      for (const it of s.items || []) {
        map.set(it.productId, (map.get(it.productId) || 0) + Number(it.quantity || 0));
      }
    }
    return map;
  }, [sales, invLocationId, latestInvForSite]);

  const inventoryRows = useMemo(() => {
    const stockByPid = new Map<string, StockModel>();
    for (const st of stocks) {
      if (st.locationId === invLocationId) {
        stockByPid.set(st.productId, st);
      }
    }

    return products
      .filter((p) => p.isActive || stockByPid.has(p.id))
      .map((prod) => {
        const st = stockByPid.get(prod.id);
        const theoretical = st ? Number(st.currentStock || 0) : 0;
        const reserved = st ? Number(st.reservedStock || 0) : 0;
        const physical =
          countedQuantities[prod.id] !== undefined ? countedQuantities[prod.id] : theoretical;
        const diff = physical - theoretical;
        const unitCost = Math.max(0, Math.round(Number(prod.purchasePrice || 0)));
        return {
          productId: prod.id,
          productReference: prod.reference,
          productName: prod.name,
          characteristics: prod.characteristics || '',
          unit: prod.unit || 'Pièce',
          theoreticalStock: theoretical,
          reservedStock: reserved,
          physicalStock: physical,
          difference: diff,
          varianceValue: diff * unitCost,
          salesSinceLastInv: salesSinceInvByProduct.get(prod.id) || 0,
          hasStockRecord: Boolean(st),
        };
      })
      .sort((a, b) => {
        if (a.hasStockRecord !== b.hasStockRecord) return a.hasStockRecord ? -1 : 1;
        return a.productReference.localeCompare(b.productReference);
      });
  }, [products, stocks, invLocationId, countedQuantities, salesSinceInvByProduct]);

  const filteredInvRows = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return inventoryRows.filter((r) => {
      if (onlyDiscrepancies && r.difference === 0) return false;
      if (!q) return true;
      return (
        r.productName.toLowerCase().includes(q) ||
        r.productReference.toLowerCase().includes(q) ||
        r.characteristics.toLowerCase().includes(q)
      );
    });
  }, [inventoryRows, invSearch, onlyDiscrepancies]);

  const invStats = useMemo(() => {
    let discrepancyLines = 0;
    let totalVarianceUnits = 0;
    let totalVarianceValue = 0;
    for (const r of inventoryRows) {
      if (r.difference !== 0) {
        discrepancyLines += 1;
        totalVarianceUnits += Math.abs(r.difference);
        totalVarianceValue += r.varianceValue;
      }
    }
    return {
      totalChecked: inventoryRows.length,
      discrepancyLines,
      totalVarianceUnits,
      totalVarianceValue,
    };
  }, [inventoryRows]);

  const handleInvCountChange = (productId: string, val: number) => {
    const safeVal = Math.max(0, Math.floor(Number(val) || 0));
    setCountedQuantities((prev) => ({ ...prev, [productId]: safeVal }));
  };

  const handleInvReasonChange = (productId: string, reason: string) => {
    setJustifications((prev) => ({ ...prev, [productId]: reason }));
  };

  const handleResetInventoryDraft = () => {
    setCountedQuantities({});
    setJustifications({});
    setSessionNotes('');
    setFeedback(null);
  };

  const handlePreValidateInventory = () => {
    if (!currentUser) return;
    if (inventoryRows.length === 0) {
      setFeedback({ type: 'error', text: 'Aucun article actif à inventorier sur cet emplacement.' });
      return;
    }
    for (const row of inventoryRows) {
      if (row.physicalStock < row.reservedStock) {
        setFeedback({
          type: 'error',
          text: `Quantité invalide sur "${row.productName}" : ${row.reservedStock} unité(s) sont réservées sur un transfert en attente.`,
        });
        return;
      }
      if (row.difference !== 0 && (justifications[row.productId] || '').trim().length < 5) {
        setFeedback({
          type: 'error',
          text: `Justification obligatoire (min. 5 caractères) pour l’écart sur "${row.productName}" (${
            row.difference > 0 ? `+${row.difference}` : row.difference
          }).`,
        });
        return;
      }
    }
    setShowInvConfirmModal(true);
  };

  const handleConfirmValidateInventory = async () => {
    if (!currentUser) return;
    try {
      setIsValidatingInv(true);
      const payloadLines = inventoryRows.map((row) => ({
        productId: row.productId,
        physicalStock: row.physicalStock,
        reason: row.difference !== 0 ? (justifications[row.productId] || '').trim() : 'Conforme',
        salesSinceLastInventory: row.salesSinceLastInv,
      }));
      const session = await validateInventorySession(
        invLocationId,
        payloadLines,
        sessionNotes,
        currentUser
      );
      setShowInvConfirmModal(false);
      setCountedQuantities({});
      setJustifications({});
      setSessionNotes('');
      setFeedback({
        type: 'success',
        text: `Session d’inventaire ${session.sessionNumber} validée et historisée (${session.discrepancyItemsCount || 0} écart(s) ajusté(s)).`,
        createdSession: session,
      });
    } catch (err: any) {
      setShowInvConfirmModal(false);
      setFeedback({
        type: 'error',
        text: err.message || 'Erreur lors de la validation de la session d’inventaire.',
      });
    } finally {
      setIsValidatingInv(false);
    }
  };

  // -----------------------------------------------------------
  // ONGLET 3 : HISTORIQUE DES INVENTAIRES
  // -----------------------------------------------------------
  const [historyLocFilter, setHistoryLocFilter] = useState<string>(
    isBoutiqueLocked ? currentUser?.assignedLocationId || 'ALL' : 'ALL'
  );
  const [historySearch, setHistorySearch] = useState('');

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return inventories.filter((inv) => {
      if (isBoutiqueLocked && inv.locationId !== currentUser?.assignedLocationId) return false;
      if (historyLocFilter !== 'ALL' && inv.locationId !== historyLocFilter) return false;
      if (!q) return true;
      return (
        inv.sessionNumber.toLowerCase().includes(q) ||
        (inv.locationName || '').toLowerCase().includes(q) ||
        inv.conductedByName.toLowerCase().includes(q)
      );
    });
  }, [inventories, isBoutiqueLocked, currentUser, historyLocFilter, historySearch]);

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto">
      <InventoryReportPrintModal
        session={printSession}
        onClose={() => setPrintSession(null)}
      />

      {/* En-tête */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Inventaires &amp; Réapprovisionnement
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Contrôle des stocks via rapports journaliers, cibles boutiques, calcul des besoins et inventaires physiques traçables
          </p>
        </div>

        {/* Sélecteur d'onglets */}
        <div className="inline-flex flex-wrap bg-slate-200/80 p-1 rounded-xl border border-slate-300/70 gap-1 self-start">
          {isManagerOrAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('replenishment')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === 'replenishment'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-700 hover:bg-white/70'
              }`}
            >
              <Target className="w-3.5 h-3.5" />
              <span>Réapprovisionnement Boutiques</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('physical_inventory')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'physical_inventory'
                ? 'bg-blue-700 text-white shadow-xs'
                : 'text-slate-700 hover:bg-white/70'
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span>Inventaire Physique</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'history'
                ? 'bg-blue-700 text-white shadow-xs'
                : 'text-slate-700 hover:bg-white/70'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Historique &amp; PDF ({filteredHistory.length})</span>
          </button>
        </div>
      </div>

      {/* Bandeau feedback */}
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {feedback.createdSession && (
              <button
                type="button"
                onClick={() => setPrintSession(feedback.createdSession!)}
                className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Rapport A4 / PDF</span>
              </button>
            )}
            {feedback.createdTransferNumber && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('transferts')}
                className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Truck className="w-3.5 h-3.5" />
                <span>Voir dans Transferts</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="underline text-xs cursor-pointer px-2"
            >
              Fermer
            </button>
          </div>
        </div>
      )}

      {/* =========================================================== */}
      {/* ONGLET 1 : RÉAPPROVISIONNEMENT BOUTIQUES                     */}
      {/* =========================================================== */}
      {activeTab === 'replenishment' && isManagerOrAdmin && (
        <div className="space-y-6">
          {/* Contrôle Boutique & Formule */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-bold text-slate-600">Boutique contrôlée :</span>
              <div className="inline-flex bg-slate-100 p-1 rounded-lg border border-slate-200">
                {(['boutique_1', 'boutique_2'] as const).map((bId) => {
                  const locName =
                    locations.find((l) => l.id === bId)?.name ||
                    (bId === 'boutique_1' ? 'Boutique 1' : 'Boutique 2');
                  return (
                    <button
                      key={bId}
                      type="button"
                      onClick={() => handleBoutiqueSwitch(bId)}
                      className={`px-3 py-1.5 rounded-md text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                        selectedBoutiqueId === bId
                          ? 'bg-blue-700 text-white'
                          : 'text-slate-700 hover:bg-white'
                      }`}
                    >
                      {locName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2 font-medium">
              <span className="font-bold text-blue-800">Formule :</span>{' '}
              <span className="font-mono">
                Qté à transférer = max(0, Cible − Stock disponible − En transit)
              </span>
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard
              label="Rapports Journaliers Actifs"
              value={`${boutiqueSalesSummary.reportsCount} rapport(s)`}
              subValue={`CA cumulé : ${formatFCFA(boutiqueSalesSummary.activeReportsTotalAmount)}`}
              icon={FileText}
              variant="blue"
            />
            <StatCard
              label="Ventes Depuis Contrôle"
              value={`${boutiqueSalesSummary.totalUnitsSoldSinceControl} unité(s)`}
              subValue={`${boutiqueSalesSummary.totalSalesCountSinceControl} ticket(s) validé(s)`}
              icon={History}
              variant="slate"
            />
            <StatCard
              label="Articles en Besoin"
              value={`${replStats.neededArticlesCount} réf.`}
              subValue={
                replStats.shortDepotCount > 0
                  ? `${replStats.shortDepotCount} limité(s) par stock dépôt`
                  : 'Couverture dépôt suffisante'
              }
              icon={AlertTriangle}
              variant={replStats.neededArticlesCount > 0 ? 'amber' : 'emerald'}
            />
            <StatCard
              label="Total Proposé à Transférer"
              value={`${replStats.totalSuggestedUnits} unité(s)`}
              subValue="Validation manuelle requise par le Manager"
              icon={Truck}
              variant={replStats.totalSuggestedUnits > 0 ? 'red' : 'slate'}
            />
          </div>

          {/* Confirmation Création Transfert */}
          {showTransferConfirm && (
            <div className="bg-blue-50 border border-blue-300 rounded-xl p-4 space-y-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="font-black text-blue-950 text-sm">
                    Confirmer la création du transfert de réapprovisionnement
                  </h3>
                  <p className="text-blue-800 mt-0.5">
                    Destination :{' '}
                    <strong>
                      {locations.find((l) => l.id === selectedBoutiqueId)?.name || selectedBoutiqueId}
                    </strong>{' '}
                    · {selectedTransferLines.length} article(s) ·{' '}
                    <strong className="font-mono tabular-nums">
                      {selectedTransferLines.reduce((s, l) => s + l.qty, 0)} unité(s)
                    </strong>
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowTransferConfirm(false)}
                    className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-bold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    disabled={creatingTransfer}
                    onClick={handleConfirmCreateReplenishmentTransfer}
                    className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {creatingTransfer ? 'Création en cours...' : 'Créer le transfert EN ATTENTE'}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-bold text-blue-900 mb-1">
                  Observation / Référence contrôle (optionnel) :
                </label>
                <input
                  type="text"
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder="Ex: Réapprovisionnement hebdomadaire suite aux rapports journaliers..."
                  className="w-full px-3 py-2 bg-white border border-blue-200 rounded-lg text-xs"
                />
              </div>
            </div>
          )}

          <Card
            title={`Calcul de Réapprovisionnement — ${
              locations.find((l) => l.id === selectedBoutiqueId)?.name || selectedBoutiqueId
            }`}
            subtitle="Ajustez les quantités cibles par article, vérifiez les ventes et les quantités en transit, puis créez le transfert validé."
            action={
              <div className="flex flex-wrap items-center gap-2">
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('rapports')}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Voir Rapports</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handlePrefillTargetsFromMax}
                  className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Pré-remplir cibles (qteMax)
                </button>
                {Object.keys(draftTargets).length > 0 && (
                  <button
                    type="button"
                    disabled={savingTargets}
                    onClick={handleSaveTargets}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>
                      {savingTargets
                        ? 'Enregistrement...'
                        : `Enregistrer cibles (${Object.keys(draftTargets).length})`}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSelectRecommendedAll}
                  className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                >
                  Sélectionner besoins
                </button>
                <button
                  type="button"
                  onClick={handleOpenTransferConfirm}
                  disabled={selectedTransferLines.length === 0}
                  className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Créer transfert ({selectedTransferLines.length})</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            }
          >
            {/* Barre de recherche et filtres */}
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={replSearch}
                  onChange={(e) => setReplSearch(e.target.value)}
                  placeholder="Rechercher par référence ou désignation..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyNeedsFilter}
                  onChange={(e) => setOnlyNeedsFilter(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                <span>Afficher uniquement les articles à réapprovisionner (Besoin &gt; 0)</span>
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-3 text-center">Sel.</th>
                    <th className="py-3 px-3">Réf. &amp; Article</th>
                    <th className="py-3 px-3 text-center">Cible</th>
                    <th className="py-3 px-3 text-right">Ventes / Contrôle</th>
                    <th className="py-3 px-3 text-right">Stock Dispo</th>
                    <th className="py-3 px-3 text-right">Théor. Restant</th>
                    <th className="py-3 px-3 text-right">En Transit</th>
                    <th className="py-3 px-3 text-right">Besoin Calculé</th>
                    <th className="py-3 px-3 text-right">Dispo Dépôt</th>
                    <th className="py-3 px-3 text-center">Qté à Transférer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredReplenishmentRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-500 text-xs">
                        Aucun article correspondant aux critères sélectionnés.
                      </td>
                    </tr>
                  ) : (
                    filteredReplenishmentRows.map((row) => {
                      const checked = isRowCheckedForTransfer(row);
                      const transferQty = getPlannedTransferQty(row);
                      const targetInputVal =
                        draftTargets[row.productId] !== undefined
                          ? draftTargets[row.productId]
                          : row.targetQuantity;
                      const isTargetDirty = draftTargets[row.productId] !== undefined;

                      return (
                        <tr
                          key={row.productId}
                          className={`hover:bg-slate-50/90 transition ${
                            row.suggestedTransferQuantity > 0 ? 'bg-blue-50/20' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={row.depotAvailableStock <= 0}
                              onChange={(e) => {
                                const isCh = e.target.checked;
                                setSelectedForTransfer((prev) => ({
                                  ...prev,
                                  [row.productId]: isCh,
                                }));
                                if (isCh && transferQty === 0 && row.depotAvailableStock > 0) {
                                  setCustomTransferQtys((prev) => ({
                                    ...prev,
                                    [row.productId]: Math.max(
                                      1,
                                      Math.min(
                                        row.suggestedTransferQuantity || 1,
                                        row.depotAvailableStock
                                      )
                                    ),
                                  }));
                                }
                              }}
                              className="rounded border-slate-300 text-blue-700 cursor-pointer"
                            />
                          </td>

                          <td className="py-2.5 px-3">
                            <div className="font-mono font-bold text-blue-700 text-[11px]">
                              {row.productReference}
                            </div>
                            <div className="font-bold text-slate-900">{row.productName}</div>
                            {row.characteristics && (
                              <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                                {row.characteristics}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="number"
                              min={0}
                              value={targetInputVal}
                              onChange={(e) =>
                                handleDraftTargetChange(row.productId, Number(e.target.value))
                              }
                              aria-label={`Quantité cible ${row.productName}`}
                              className={`w-20 px-2 py-1 text-center font-mono font-bold rounded-lg border tabular-nums ${
                                isTargetDirty
                                  ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                                  : row.hasCustomTarget
                                  ? 'bg-white border-slate-300 text-slate-900'
                                  : 'bg-slate-50 border-dashed border-slate-300 text-slate-500'
                              }`}
                            />
                            {!row.hasCustomTarget && !isTargetDirty && (
                              <div className="text-[10px] text-slate-400 mt-0.5">Non définie</div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <div className="font-bold text-slate-800">
                              {row.salesSinceLastControl} u.
                            </div>
                            <div className="text-[10px] text-slate-400 font-sans">
                              {row.lastControlType === 'INVENTAIRE'
                                ? 'Depuis inventaire'
                                : row.lastControlType === 'REAPPROVISIONNEMENT'
                                ? 'Depuis réappro.'
                                : 'Cumul total'}
                            </div>
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                            {row.availableStock}
                            {row.reservedStock > 0 && (
                              <div className="text-[10px] text-amber-700 font-normal">
                                ({row.reservedStock} rés.)
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono text-slate-700 tabular-nums">
                            {row.theoreticalRemaining}
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono font-semibold text-blue-700 tabular-nums">
                            {row.inTransitQuantity}
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <span
                              className={`inline-block px-2 py-0.5 rounded font-black ${
                                row.suggestedTransferQuantity > 0
                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                  : 'text-slate-400'
                              }`}
                            >
                              {row.suggestedTransferQuantity}
                            </span>
                          </td>

                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                row.isDepotShort
                                  ? 'text-red-600'
                                  : row.depotAvailableStock > 0
                                  ? 'text-emerald-700'
                                  : 'text-slate-400'
                              }`}
                            >
                              {row.depotAvailableStock}
                            </span>
                            {row.isDepotShort && (
                              <div className="text-[10px] text-red-600 font-sans font-semibold">
                                Stock dépôt partiel
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="number"
                              min={0}
                              max={row.depotAvailableStock}
                              disabled={!checked || row.depotAvailableStock <= 0}
                              value={checked ? transferQty : 0}
                              onChange={(e) => {
                                const v = Math.max(
                                  0,
                                  Math.min(
                                    row.depotAvailableStock,
                                    Math.floor(Number(e.target.value) || 0)
                                  )
                                );
                                setCustomTransferQtys((prev) => ({
                                  ...prev,
                                  [row.productId]: v,
                                }));
                              }}
                              aria-label={`Quantité à transférer ${row.productName}`}
                              className="w-20 px-2 py-1 text-center font-mono font-black border border-blue-300 bg-white text-blue-900 rounded-lg disabled:opacity-40 disabled:bg-slate-100 tabular-nums"
                            />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* =========================================================== */}
      {/* ONGLET 2 : INVENTAIRE PHYSIQUE (DÉPÔT & BOUTIQUES)           */}
      {/* =========================================================== */}
      {activeTab === 'physical_inventory' && (
        <div className="space-y-6">
          {/* Sélecteur de site */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-bold text-slate-600">Emplacement inventorié :</span>
              {!isBoutiqueLocked ? (
                <select
                  value={invLocationId}
                  onChange={(e) => {
                    setInvLocationId(e.target.value);
                    handleResetInventoryDraft();
                  }}
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-900"
                >
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="px-3 py-1.5 bg-blue-50 border border-blue-200 text-blue-900 rounded-lg text-xs font-bold">
                  {activeInvLocObj?.name || invLocationId}
                </span>
              )}
            </div>

            <div className="text-xs text-slate-500">
              {latestInvForSite ? (
                <span>
                  Dernier inventaire validé :{' '}
                  <strong className="font-mono text-slate-800">
                    {latestInvForSite.sessionNumber}
                  </strong>{' '}
                  ({formatDateTimeAbidjan(latestInvForSite.createdAtMillis)})
                </span>
              ) : (
                <span>Aucun inventaire précédent enregistré sur ce site</span>
              )}
            </div>
          </div>

          {/* KPI Inventaire */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatCard
              label="Articles en Session"
              value={`${invStats.totalChecked} réf.`}
              subValue={activeInvLocObj?.name || invLocationId}
              icon={ClipboardCheck}
              variant="blue"
            />
            <StatCard
              label="Écarts Détectés"
              value={`${invStats.discrepancyLines} ligne(s)`}
              subValue={`${invStats.totalVarianceUnits} unité(s) d’écart cumulé`}
              icon={AlertCircle}
              variant={invStats.discrepancyLines > 0 ? 'amber' : 'emerald'}
            />
            <StatCard
              label="Impact Financier des Écarts"
              value={`${invStats.totalVarianceValue > 0 ? '+' : ''}${formatFCFA(
                invStats.totalVarianceValue
              )}`}
              subValue={
                invStats.totalVarianceValue >= 0
                  ? 'Valorisation au prix d’achat'
                  : 'Perte / Manquant valorisé'
              }
              icon={SlidersHorizontal}
              variant={invStats.totalVarianceValue >= 0 ? 'emerald' : 'red'}
            />
          </div>

          {/* Confirmation Validation Inventaire */}
          {showInvConfirmModal && (
            <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl space-y-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="font-black text-amber-950 text-sm">
                    Valider définitivement la session d’inventaire sur{' '}
                    {activeInvLocObj?.name || invLocationId} ?
                  </p>
                  <p className="text-amber-800 mt-0.5">
                    {invStats.totalChecked} article(s) contrôlé(s), dont{' '}
                    <strong>{invStats.discrepancyLines} écart(s)</strong>. Un mouvement d’ajustement
                    traçable sera généré uniquement pour les articles en écart.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowInvConfirmModal(false)}
                    className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-bold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    disabled={isValidatingInv}
                    onClick={handleConfirmValidateInventory}
                    className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {isValidatingInv ? 'Enregistrement...' : 'Confirmer & Enregistrer'}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-bold text-amber-950 mb-1">
                  Observations générales de la session (optionnel) :
                </label>
                <input
                  type="text"
                  value={sessionNotes}
                  onChange={(e) => setSessionNotes(e.target.value)}
                  placeholder="Ex: Inventaire mensuel complet en présence du responsable..."
                  className="w-full px-3 py-2 bg-white border border-amber-200 rounded-lg text-xs"
                />
              </div>
            </div>
          )}

          <Card
            title={`Comptage Physique — ${activeInvLocObj?.name || invLocationId}`}
            subtitle="Aucune modification du stock physique n'est appliquée avant votre validation explicite et la justification des écarts."
            action={
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleResetInventoryDraft}
                  className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Réinitialiser</span>
                </button>
                <button
                  type="button"
                  onClick={handlePreValidateInventory}
                  disabled={isValidatingInv || inventoryRows.length === 0}
                  className="px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  <span>Valider &amp; Enregistrer l’Inventaire</span>
                </button>
              </div>
            }
          >
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={invSearch}
                  onChange={(e) => setInvSearch(e.target.value)}
                  placeholder="Filtrer par référence ou désignation..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyDiscrepancies}
                  onChange={(e) => setOnlyDiscrepancies(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                <span>Afficher uniquement les lignes avec écart</span>
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">Réf. &amp; Article</th>
                    <th className="py-3 px-3 text-right">Ventes Depuis Inv.</th>
                    <th className="py-3 px-3 text-right">Stock Théorique</th>
                    <th className="py-3 px-3 text-center">Comptage Réel</th>
                    <th className="py-3 px-3 text-center">Écart</th>
                    <th className="py-3 px-3 text-right">Impact FCFA</th>
                    <th className="py-3 px-4">Justification obligatoire si écart</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredInvRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-500">
                        Aucun article trouvé.
                      </td>
                    </tr>
                  ) : (
                    filteredInvRows.map((row) => (
                      <tr
                        key={row.productId}
                        className={`hover:bg-slate-50/80 transition ${
                          row.difference !== 0 ? 'bg-amber-50/30' : ''
                        }`}
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-bold text-blue-700 text-[11px]">
                            {row.productReference}
                          </div>
                          <div className="font-bold text-slate-900">{row.productName}</div>
                          {row.characteristics && (
                            <div className="text-[11px] text-slate-500 truncate max-w-[220px]">
                              {row.characteristics}
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono text-slate-600 tabular-nums">
                          {row.salesSinceLastInv} u.
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-800 tabular-nums">
                          {row.theoreticalStock}
                          {row.reservedStock > 0 && (
                            <div className="text-[10px] text-amber-700 font-normal">
                              Min. {row.reservedStock} rés.
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-center">
                          <input
                            type="number"
                            min={row.reservedStock}
                            value={row.physicalStock}
                            onChange={(e) =>
                              handleInvCountChange(row.productId, Number(e.target.value))
                            }
                            aria-label={`Comptage réel ${row.productName}`}
                            className="w-20 px-2 py-1 text-center font-mono font-black text-slate-900 bg-slate-50 border border-slate-300 rounded-lg focus:bg-white focus:border-blue-600 tabular-nums"
                          />
                        </td>

                        <td className="py-2.5 px-3 text-center font-mono font-black tabular-nums">
                          {row.difference === 0 ? (
                            <span className="text-slate-400">0</span>
                          ) : row.difference > 0 ? (
                            <span className="text-emerald-700">+{row.difference}</span>
                          ) : (
                            <span className="text-red-600">{row.difference}</span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                          {row.difference === 0 ? (
                            <span className="text-slate-400">0 FCFA</span>
                          ) : (
                            <span
                              className={
                                row.varianceValue >= 0 ? 'text-emerald-700' : 'text-red-600'
                              }
                            >
                              {row.varianceValue > 0 ? '+' : ''}
                              {formatFCFA(row.varianceValue)}
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-4">
                          {row.difference !== 0 ? (
                            <input
                              type="text"
                              placeholder="Obligatoire (min. 5 car.) : casse, erreur saisie..."
                              value={justifications[row.productId] || ''}
                              onChange={(e) =>
                                handleInvReasonChange(row.productId, e.target.value)
                              }
                              className={`w-full px-2.5 py-1.5 text-xs rounded-lg border ${
                                (justifications[row.productId] || '').trim().length >= 5
                                  ? 'border-emerald-300 bg-white'
                                  : 'border-amber-400 bg-amber-50'
                              }`}
                            />
                          ) : (
                            <span className="text-[11px] text-slate-400">Conforme</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {/* =========================================================== */}
      {/* ONGLET 3 : HISTORIQUE DES INVENTAIRES & RAPPORTS PDF         */}
      {/* =========================================================== */}
      {activeTab === 'history' && (
        <Card
          title="Historique des Sessions d’Inventaire"
          subtitle="Sessions validées, écarts constatés, justifications et exports PDF A4 officiels"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Référence INV, site ou agent..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white"
                />
              </div>
              {!isBoutiqueLocked && (
                <select
                  value={historyLocFilter}
                  onChange={(e) => setHistoryLocFilter(e.target.value)}
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
                >
                  <option value="ALL">Tous les emplacements</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">Réf. Session</th>
                  <th className="py-3 px-4">Emplacement</th>
                  <th className="py-3 px-4">Date &amp; Heure</th>
                  <th className="py-3 px-4">Responsable</th>
                  <th className="py-3 px-3 text-right">Contrôlés</th>
                  <th className="py-3 px-3 text-right">Écarts</th>
                  <th className="py-3 px-3 text-right">Impact FCFA</th>
                  <th className="py-3 px-4 text-right">Rapports</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-500">
                      Aucune session d’inventaire enregistrée pour le moment.
                    </td>
                  </tr>
                ) : (
                  filteredHistory.map((inv) => {
                    const checked = inv.totalItemsChecked ?? inv.items?.length ?? 0;
                    const discrepancies =
                      inv.discrepancyItemsCount ??
                      (inv.items || []).filter((i) => i.difference !== 0).length;

                    return (
                      <tr key={inv.id} className="hover:bg-slate-50/80 transition">
                        <td className="py-3 px-4 font-mono font-black text-blue-700 tabular-nums">
                          {inv.sessionNumber}
                        </td>
                        <td className="py-3 px-4 font-bold text-slate-900">
                          {inv.locationName ||
                            locations.find((l) => l.id === inv.locationId)?.name ||
                            inv.locationId}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600 tabular-nums">
                          {formatDateTimeAbidjan(inv.createdAtMillis || inv.validatedAt || Date.now())}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{inv.conductedByName}</div>
                          {inv.conductedByMatricule && (
                            <div className="text-[10px] font-mono text-slate-500">
                              {inv.conductedByMatricule}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          {checked} réf.
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          <span
                            className={`font-bold ${
                              discrepancies > 0 ? 'text-amber-700' : 'text-emerald-700'
                            }`}
                          >
                            {discrepancies} ({inv.totalVarianceItems} u.)
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold tabular-nums">
                          <span
                            className={
                              inv.totalVarianceValue > 0
                                ? 'text-emerald-700'
                                : inv.totalVarianceValue < 0
                                ? 'text-red-600'
                                : 'text-slate-500'
                            }
                          >
                            {inv.totalVarianceValue > 0 ? '+' : ''}
                            {formatFCFA(inv.totalVarianceValue)}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setPrintSession(inv)}
                              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Printer className="w-3 h-3" />
                              <span>A4</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => exportInventoryReportPdf(inv)}
                              className="px-2.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <Download className="w-3 h-3" />
                              <span>PDF</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
};
