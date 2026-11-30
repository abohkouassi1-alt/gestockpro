import React, { useState, useMemo, useRef } from 'react';
import {
  Receipt,
  Plus,
  Search,
  Filter,
  Building2,
  Store,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Calendar,
  Paperclip,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ExpenseCategory,
  ExpenseModel,
  LocationModel,
  PaymentMethod,
} from '../types';
import {
  formatFCFA,
  formatDateAbidjan,
  createExpense,
} from '../services/firebaseService';
import {
  EXPENSE_CATEGORY_META,
  PAYMENT_METHOD_LABELS,
  VALID_EXPENSE_CATEGORIES,
  formatAbidjanTimeHHmm,
} from '../utils/financeEngine';
import { formatAbidjanDateIso } from '../utils/salesEngine';
import {
  exportExpensesToExcel,
  exportExpensesToPdf,
} from '../utils/exportImport';
import { StatCard } from '../components/common/StatCard';
import { Card } from '../components/common/Card';
import { Modal } from '../components/common/Modal';

interface DepensesPageProps {
  expenses: ExpenseModel[];
  locations: LocationModel[];
  selectedLocationFilter: string;
}

export const DepensesPage: React.FC<DepensesPageProps> = ({
  expenses,
  locations,
  selectedLocationFilter,
}) => {
  const { currentUser } = useAuth();
  const isGlobalRole =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';
  const isScopedRole =
    currentUser?.role === 'boutique_lead_seller' || currentUser?.role === 'depot_seller';

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ExpenseCategory>('ALL');
  const [localSiteFilter, setLocalSiteFilter] = useState<string>('ALL');
  const [startDateIso, setStartDateIso] = useState<string>('');
  const [endDateIso, setEndDateIso] = useState<string>('');

  const effectiveSiteFilter = useMemo(() => {
    if (isScopedRole) return currentUser?.assignedLocationId || 'depot_principal';
    if (localSiteFilter !== 'ALL') return localSiteFilter;
    return selectedLocationFilter;
  }, [isScopedRole, currentUser?.assignedLocationId, localSiteFilter, selectedLocationFilter]);

  // Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [locationId, setLocationId] = useState(
    currentUser?.assignedLocationId || 'boutique_1'
  );
  const [category, setCategory] = useState<ExpenseCategory>('TRANSPORT');
  const [amount, setAmount] = useState<number>(5000);
  const [description, setDescription] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('ESPECES');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const expenseIdempotencyKeyRef = useRef<string>('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const filteredExpenses = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return expenses
      .filter((exp) => {
        if (isScopedRole && exp.locationId !== currentUser?.assignedLocationId) {
          return false;
        }
        if (effectiveSiteFilter !== 'ALL' && exp.locationId !== effectiveSiteFilter) {
          return false;
        }
        if (categoryFilter !== 'ALL' && exp.category !== categoryFilter) {
          return false;
        }

        const expIso = formatAbidjanDateIso(Number(exp.createdAtMillis || 0));
        if (startDateIso && expIso < startDateIso) return false;
        if (endDateIso && expIso > endDateIso) return false;

        if (q) {
          const matchRef = (exp.reference || '').toLowerCase().includes(q);
          const matchDesc = (exp.description || '').toLowerCase().includes(q);
          const matchAuthor = (exp.recordedByName || '').toLowerCase().includes(q);
          const matchReceipt = (exp.receiptRef || '').toLowerCase().includes(q);
          if (!matchRef && !matchDesc && !matchAuthor && !matchReceipt) return false;
        }
        return true;
      })
      .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
  }, [
    expenses,
    isScopedRole,
    currentUser?.assignedLocationId,
    effectiveSiteFilter,
    categoryFilter,
    startDateIso,
    endDateIso,
    searchTerm,
  ]);

  const totalExpenseAmount = useMemo(() => {
    return filteredExpenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  }, [filteredExpenses]);

  const depotExpenseAmount = useMemo(() => {
    return filteredExpenses
      .filter((e) => e.locationId === 'depot_principal')
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  }, [filteredExpenses]);

  const boutiquesExpenseAmount = useMemo(() => {
    return filteredExpenses
      .filter((e) => e.locationId !== 'depot_principal')
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  }, [filteredExpenses]);

  const handleOpenAddModal = () => {
    const defaultLoc = isScopedRole
      ? currentUser?.assignedLocationId || 'depot_principal'
      : effectiveSiteFilter !== 'ALL'
      ? effectiveSiteFilter
      : currentUser?.assignedLocationId || 'depot_principal';
    setLocationId(defaultLoc);
    setCategory('TRANSPORT');
    setAmount(5000);
    setDescription('');
    setReceiptRef('');
    setPaymentMethod('ESPECES');
    setFeedback(null);
    expenseIdempotencyKeyRef.current =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `exp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    setShowAddModal(true);
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || submitLockRef.current) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setFeedback(null);

    try {
      const targetLoc = isScopedRole ? currentUser.assignedLocationId : locationId;
      const created = await createExpense(
        {
          locationId: targetLoc,
          category,
          amount: Number(amount),
          description: description.trim(),
          receiptRef: receiptRef.trim(),
          paymentMethod,
          idempotencyKey: expenseIdempotencyKeyRef.current,
        },
        currentUser
      );
      setShowAddModal(false);
      setDescription('');
      setReceiptRef('');
      setFeedback({
        type: 'success',
        message: `Dépense ${created.reference} enregistrée avec succès (${formatFCFA(created.amount)}).`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || "Erreur lors de l'enregistrement de la dépense.",
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const allowedLocations = isScopedRole
    ? locations.filter((l) => l.id === currentUser?.assignedLocationId)
    : locations;

  const getSiteName = (locId: string, fallbackName?: string) => {
    return (
      locations.find((l) => l.id === locId)?.name ||
      fallbackName ||
      (locId === 'depot_principal'
        ? 'Dépôt Principal'
        : locId === 'boutique_1'
        ? 'Boutique 1'
        : 'Boutique 2')
    );
  };

  const scopeLabel =
    effectiveSiteFilter === 'ALL' ? 'Tous_Sites' : getSiteName(effectiveSiteFilter);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Gestion des Dépenses
            </h1>
            <span className="text-xs bg-red-100 text-red-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              DEP-YYYY-00001
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {isGlobalRole
              ? 'Consultation et saisie centralisées des dépenses du Dépôt Principal et des Boutiques 1 & 2'
              : `Enregistrement et suivi des charges opérationnelles — ${getSiteName(
                  currentUser?.assignedLocationId || ''
                )}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportExpensesToExcel(filteredExpenses, locations, scopeLabel)}
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            <span>Excel</span>
          </button>

          <button
            type="button"
            onClick={() => exportExpensesToPdf(filteredExpenses, locations, scopeLabel)}
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5 text-red-600" />
            <span>PDF</span>
          </button>

          <button
            type="button"
            onClick={handleOpenAddModal}
            className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-sm transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[3]" />
            <span>Enregistrer une Dépense</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 font-semibold ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* KPI Stats */}
      <div className={`grid grid-cols-1 ${isGlobalRole ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4`}>
        <StatCard
          label="Total Dépenses (Sélection)"
          value={formatFCFA(totalExpenseAmount)}
          subValue={`${filteredExpenses.length} dépense(s) enregistrée(s)`}
          icon={Receipt}
          variant="red"
        />

        {(!isScopedRole || currentUser?.assignedLocationId === 'depot_principal') && (
          <StatCard
            label="Dépenses Dépôt Principal"
            value={formatFCFA(depotExpenseAmount)}
            subValue="Logistique, transport matériel & entretien dépôt"
            icon={Building2}
            variant="blue"
          />
        )}

        {(!isScopedRole || currentUser?.assignedLocationId !== 'depot_principal') && (
          <StatCard
            label={isGlobalRole ? 'Dépenses Boutiques (B1 + B2)' : 'Dépenses de ma Boutique'}
            value={formatFCFA(boutiquesExpenseAmount)}
            subValue="Fournitures caisse, charges locales & SAV"
            icon={Store}
            variant="amber"
          />
        )}
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Rechercher par réf. DEP-..., description, justificatif, auteur..."
            className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isGlobalRole && (
            <select
              value={localSiteFilter}
              onChange={(e) => setLocalSiteFilter(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold text-slate-700"
            >
              <option value="ALL">Tous les emplacements</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | ExpenseCategory)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold text-slate-700"
            >
              <option value="ALL">Toutes catégories</option>
              {VALID_EXPENSE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {EXPENSE_CATEGORY_META[cat].label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <input
              type="date"
              value={startDateIso}
              onChange={(e) => setStartDateIso(e.target.value)}
              aria-label="Date de début"
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono text-slate-700"
            />
            <span className="text-slate-400">au</span>
            <input
              type="date"
              value={endDateIso}
              onChange={(e) => setEndDateIso(e.target.value)}
              aria-label="Date de fin"
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 font-mono text-slate-700"
            />
            {(startDateIso || endDateIso || categoryFilter !== 'ALL' || localSiteFilter !== 'ALL' || searchTerm) && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setCategoryFilter('ALL');
                  setLocalSiteFilter('ALL');
                  setStartDateIso('');
                  setEndDateIso('');
                }}
                className="text-[11px] font-bold text-blue-700 hover:underline px-1.5 cursor-pointer"
              >
                Réinitialiser
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Expenses Table */}
      <Card
        title="Journal des Dépenses Opérationnelles"
        subtitle="Chaque écriture possède une référence unique serveur, une date/heure Abidjan et l'auteur identifié"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4">Référence</th>
                <th className="py-3 px-4">Date & Heure</th>
                <th className="py-3 px-4">Emplacement</th>
                <th className="py-3 px-4">Catégorie</th>
                <th className="py-3 px-4">Description & Justificatif</th>
                <th className="py-3 px-4">Auteur</th>
                <th className="py-3 px-4 text-right">Montant (FCFA)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredExpenses.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    Aucune dépense enregistrée pour ces critères.
                  </td>
                </tr>
              ) : (
                filteredExpenses.map((exp) => {
                  const meta = EXPENSE_CATEGORY_META[exp.category] || EXPENSE_CATEGORY_META.DIVERS;
                  const timeStr = exp.time || formatAbidjanTimeHHmm(exp.createdAtMillis);
                  const dateStr = exp.date || formatDateAbidjan(exp.createdAtMillis);
                  return (
                    <tr key={exp.id} className="hover:bg-slate-50/80 transition">
                      <td className="py-3 px-4 font-mono font-bold text-blue-700 whitespace-nowrap">
                        {exp.reference || 'DEP-ARCHIVE'}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap tabular-nums">
                        <div>{dateStr}</div>
                        <div className="text-[10px] text-slate-400">{timeStr} (GMT)</div>
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-800 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {exp.locationId === 'depot_principal' ? (
                            <Building2 className="w-3.5 h-3.5 text-blue-600" />
                          ) : (
                            <Store className="w-3.5 h-3.5 text-red-600" />
                          )}
                          <span>
                            {exp.locationId === 'depot_principal'
                              ? 'Dépôt Principal'
                              : exp.locationId === 'boutique_1'
                              ? 'Boutique 1'
                              : 'Boutique 2'}
                          </span>
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${meta.badgeClass}`}>
                          {meta.shortLabel}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900">{exp.description}</p>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px] text-slate-500">
                          {exp.receiptRef && (
                            <span className="inline-flex items-center gap-1 font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">
                              <Paperclip className="w-2.5 h-2.5" />
                              Réf. pièce : {exp.receiptRef}
                            </span>
                          )}
                          {exp.paymentMethod && (
                            <span className="font-medium text-slate-500">
                              Réglé par : {PAYMENT_METHOD_LABELS[exp.paymentMethod] || exp.paymentMethod}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-800">{exp.recordedByName}</div>
                        {exp.recordedByMatricule && (
                          <div className="text-[10px] font-mono text-slate-400">
                            {exp.recordedByMatricule}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-black text-red-600 whitespace-nowrap tabular-nums">
                        - {formatFCFA(exp.amount)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Modal: Add Expense */}
      <Modal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        title="Enregistrer une Dépense"
        subtitle="Attribution automatique d'une référence DEP-YYYY-00001 et horodatage serveur"
      >
        <form onSubmit={handleCreateExpense} className="space-y-4 text-xs">
          <div>
            <label className="block font-bold text-slate-700 mb-1">Emplacement concerné *</label>
            <select
              required
              disabled={isScopedRole}
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800 disabled:bg-slate-100"
            >
              {allowedLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
            {isScopedRole && (
              <p className="text-[10px] text-slate-500 mt-1">
                Votre profil limite l'enregistrement aux dépenses de votre site d'affectation.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Catégorie *</label>
              <select
                required
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800"
              >
                {VALID_EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {EXPENSE_CATEGORY_META[cat].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Montant (FCFA) *</label>
              <input
                type="number"
                min={1}
                required
                value={amount}
                onChange={(e) => setAmount(Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono font-black text-red-600 tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Mode de décaissement</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800"
              >
                <option value="ESPECES">Espèces</option>
                <option value="WAVE">Wave</option>
                <option value="ORANGE_MONEY">Orange Money</option>
                <option value="MTN_MOMO">MTN MoMo</option>
                <option value="VIREMENT">Virement / Chèque</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Justificatif (facultatif)
              </label>
              <input
                type="text"
                value={receiptRef}
                onChange={(e) => setReceiptRef(e.target.value)}
                placeholder="Ex: Facture CIE #4521, Reçu coursier..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Description détaillée de la dépense *
            </label>
            <textarea
              required
              minLength={3}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ex: Frais de livraison express lots PC HP vers Boutique Plateau..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowAddModal(false)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-sm cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Enregistrement...' : 'Valider la Dépense'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
