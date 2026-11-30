import React, { useState, useMemo, useEffect } from 'react';
import {
  Search,
  Eye,
  X,
  Bell,
  CheckCheck,
  ArrowRight,
  RotateCcw,
  Lock,
  ArrowLeftRight,
  AlertTriangle,
  PackageX,
  Receipt,
  FileText,
  Check,
  Shield,
} from 'lucide-react';
import {
  AppNotificationModel,
  AppNotificationType,
  AuditLogModel,
  LocationModel,
  PageId,
} from '../types';
import {
  formatDateTimeAbidjan,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '../services/firebaseService';
import {
  AUDIT_ACTION_META,
  AuditActionCategory,
  NOTIFICATION_TYPE_META,
  filterAuditLogs,
  filterNotifications,
  getAuditActionMeta,
  getNotificationTargetPage,
} from '../utils/auditEngine';
import { formatAbidjanDateIso } from '../utils/salesEngine';

interface AuditLogsViewProps {
  logs: AuditLogModel[];
  notifications: AppNotificationModel[];
  locations: LocationModel[];
  onNavigate?: (page: PageId) => void;
  initialTab?: 'audit' | 'notifications';
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Super Administrateur',
  depot_manager: 'Manager Dépôt',
  boutique_lead_seller: 'Vendeur Principal',
  depot_seller: 'Vendeur Dépôt',
  system: 'Système',
};

const CATEGORY_LABELS: Record<AuditActionCategory, string> = {
  CATALOGUE: 'Articles & Catalogue',
  UTILISATEURS: 'Personnel & Comptes',
  VENTES: 'Ventes & Caisse',
  RAPPORTS: 'Rapports Journaliers',
  TRANSFERTS: 'Transferts Inter-sites',
  FINANCES: 'Dépenses & Finances',
  STOCKS: 'Stocks & Inventaires',
  SECURITE: 'Sécurité & Accès',
};

const SEVERITY_TEXT_STYLES: Record<'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS', string> = {
  INFO: 'text-blue-700 font-semibold',
  SUCCESS: 'text-emerald-700 font-semibold',
  WARNING: 'text-amber-700 font-semibold',
  CRITICAL: 'text-red-700 font-bold',
};

function formatValueSummary(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0) return '—';
    return entries
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(' · ');
  }
  return String(val);
}

function renderNotifIcon(type: AppNotificationType) {
  switch (type) {
    case 'TRANSFER_PENDING':
    case 'TRANSFER_RECEIVED':
    case 'TRANSFER_RECONCILED':
      return <ArrowLeftRight className="w-4 h-4" />;
    case 'TRANSFER_REJECTED':
      return <AlertTriangle className="w-4 h-4" />;
    case 'STOCK_LOW':
      return <AlertTriangle className="w-4 h-4" />;
    case 'STOCK_OUT':
      return <PackageX className="w-4 h-4" />;
    case 'EXPENSE_CREATED':
      return <Receipt className="w-4 h-4" />;
    case 'DAILY_REPORT_AVAILABLE':
      return <FileText className="w-4 h-4" />;
    default:
      return <Bell className="w-4 h-4" />;
  }
}

function getNotifIconSurface(type: AppNotificationType): string {
  const tone = NOTIFICATION_TYPE_META[type]?.tone || 'info';
  switch (tone) {
    case 'danger':
      return 'bg-red-50 text-red-700 border border-red-200';
    case 'warning':
      return 'bg-amber-50 text-amber-700 border border-amber-200';
    case 'success':
      return 'bg-emerald-50 text-emerald-700 border border-emerald-200';
    default:
      return 'bg-blue-50 text-blue-700 border border-blue-200';
  }
}

export const AuditLogsView: React.FC<AuditLogsViewProps> = ({
  logs,
  notifications,
  locations,
  onNavigate,
  initialTab = 'audit',
}) => {
  const [activeTab, setActiveTab] = useState<'audit' | 'notifications'>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Audit filters
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<AuditActionCategory | 'ALL'>('ALL');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [locationFilter, setLocationFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [startDateIso, setStartDateIso] = useState('');
  const [endDateIso, setEndDateIso] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogModel | null>(null);

  // Notification filters
  const [notifSearch, setNotifSearch] = useState('');
  const [notifTypeFilter, setNotifTypeFilter] = useState<AppNotificationType | 'ALL'>('ALL');
  const [notifLocationFilter, setNotifLocationFilter] = useState('ALL');
  const [notifStatusFilter, setNotifStatusFilter] = useState<'ALL' | 'UNREAD' | 'READ'>('ALL');
  const [markingAll, setMarkingAll] = useState(false);

  const todayIso = useMemo(() => formatAbidjanDateIso(Date.now()), []);

  const filteredLogs = useMemo(() => {
    return filterAuditLogs(logs, {
      searchTerm,
      categoryFilter,
      actionFilter,
      locationFilter,
      roleFilter,
      startDateIso: startDateIso || undefined,
      endDateIso: endDateIso || undefined,
    });
  }, [logs, searchTerm, categoryFilter, actionFilter, locationFilter, roleFilter, startDateIso, endDateIso]);

  const filteredNotifications = useMemo(() => {
    const base = filterNotifications(notifications, {
      searchTerm: notifSearch,
      typeFilter: notifTypeFilter,
      locationFilter: notifLocationFilter,
      unreadOnly: notifStatusFilter === 'UNREAD',
    });
    if (notifStatusFilter === 'READ') {
      return base.filter((n) => n.isRead);
    }
    return base;
  }, [notifications, notifSearch, notifTypeFilter, notifLocationFilter, notifStatusFilter]);

  const unreadNotificationsCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const auditStats = useMemo(() => {
    let todayCount = 0;
    let criticalCount = 0;
    for (const log of logs) {
      if (formatAbidjanDateIso(log.timestampMillis) === todayIso) {
        todayCount++;
      }
      if (getAuditActionMeta(log.action).severity === 'CRITICAL') {
        criticalCount++;
      }
    }
    return {
      total: logs.length,
      todayCount,
      criticalCount,
      filtered: filteredLogs.length,
    };
  }, [logs, filteredLogs, todayIso]);

  const handleResetAuditFilters = () => {
    setSearchTerm('');
    setCategoryFilter('ALL');
    setActionFilter('ALL');
    setLocationFilter('ALL');
    setRoleFilter('ALL');
    setStartDateIso('');
    setEndDateIso('');
  };

  const handleResetNotifFilters = () => {
    setNotifSearch('');
    setNotifTypeFilter('ALL');
    setNotifLocationFilter('ALL');
    setNotifStatusFilter('ALL');
  };

  const handleMarkAllRead = async () => {
    setMarkingAll(true);
    try {
      await markAllNotificationsAsRead(notifications);
    } finally {
      setMarkingAll(false);
    }
  };

  const handleOpenNotifTarget = async (notif: AppNotificationModel) => {
    if (!notif.isRead) {
      await markNotificationAsRead(notif.id);
    }
    if (onNavigate) {
      onNavigate(getNotificationTargetPage(notif));
    }
  };

  const actionOptions = useMemo(() => Object.values(AUDIT_ACTION_META), []);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Page Header & Tab Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Historique, Audit & Notifications
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Traçabilité serveur inviolable · Horodatage Africa/Abidjan · Centre d'alertes multi-sites
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl self-start lg:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-2 ${
              activeTab === 'audit'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Shield className="w-3.5 h-3.5 text-blue-600" />
            <span>Journal d'Audit ({logs.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('notifications')}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-2 ${
              activeTab === 'notifications'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Bell className="w-3.5 h-3.5 text-red-600" />
            <span>
              Notifications ({notifications.length}
              {unreadNotificationsCount > 0 ? ` · ${unreadNotificationsCount} non lue(s)` : ''})
            </span>
          </button>
        </div>
      </div>

      {activeTab === 'audit' ? (
        <div className="space-y-5">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="bg-white p-4 rounded-xl border border-slate-200">
              <p className="text-slate-500 font-semibold">Total événements</p>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {auditStats.total}
              </p>
            </div>
            <div className="bg-white p-4 rounded-xl border border-slate-200">
              <p className="text-slate-500 font-semibold">Opérations aujourd'hui</p>
              <p className="text-2xl font-black text-blue-700 mt-1 tabular-nums">
                {auditStats.todayCount}
              </p>
            </div>
            <div className="bg-white p-4 rounded-xl border border-slate-200">
              <p className="text-slate-500 font-semibold">Actions critiques</p>
              <p className="text-2xl font-black text-red-700 mt-1 tabular-nums">
                {auditStats.criticalCount}
              </p>
            </div>
            <div className="bg-white p-4 rounded-xl border border-slate-200">
              <p className="text-slate-500 font-semibold">Résultats filtrés</p>
              <p className="text-2xl font-black text-slate-800 mt-1 tabular-nums">
                {auditStats.filtered}
              </p>
            </div>
          </div>

          {/* Immutability Notice */}
          <div className="bg-slate-900 text-slate-100 px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
              <p className="truncate sm:whitespace-normal">
                Journal d'audit inviolable : aucune modification ni suppression n'est autorisée pour les vendeurs et managers (règles serveur Firestore strictes).
              </p>
            </div>
          </div>

          {/* Multi-criteria Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="relative lg:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Rechercher opérateur, matricule, référence, motif..."
                  className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value as AuditActionCategory | 'ALL');
                  setActionFilter('ALL');
                }}
                aria-label="Filtrer par module"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les modules</option>
                {(Object.keys(CATEGORY_LABELS) as AuditActionCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>

              <select
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                aria-label="Filtrer par type d'opération"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les types d'opérations</option>
                {actionOptions
                  .filter((a) => categoryFilter === 'ALL' || a.category === categoryFilter)
                  .map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.label}
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
              <select
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                aria-label="Filtrer par emplacement"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les emplacements</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>

              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                aria-label="Filtrer par rôle"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les rôles</option>
                <option value="super_admin">Super Administrateur</option>
                <option value="depot_manager">Manager Dépôt</option>
                <option value="boutique_lead_seller">Vendeur Principal</option>
                <option value="depot_seller">Vendeur Dépôt</option>
              </select>

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500 shrink-0">Du :</span>
                <input
                  type="date"
                  value={startDateIso}
                  onChange={(e) => setStartDateIso(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-500 shrink-0">Au :</span>
                <input
                  type="date"
                  value={endDateIso}
                  onChange={(e) => setEndDateIso(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-mono"
                />
              </div>

              <button
                type="button"
                onClick={handleResetAuditFilters}
                className="flex items-center justify-center gap-1.5 px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Réinitialiser</span>
              </button>
            </div>
          </div>

          {/* Audit Logs Table */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Date & Heure serveur</th>
                    <th className="py-3 px-4">Opérateur</th>
                    <th className="py-3 px-4">Type d'opération</th>
                    <th className="py-3 px-4">Emplacement</th>
                    <th className="py-3 px-4">Valeurs / Motif</th>
                    <th className="py-3 px-4 text-center">Détail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        Aucun événement d'audit ne correspond aux filtres sélectionnés.
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((log) => {
                      const meta = getAuditActionMeta(log.action);
                      const roleLabel = ROLE_LABELS[log.userRole] || log.userRole;
                      const operatorDisplay = log.userName || log.userEmail;
                      return (
                        <tr key={log.id} className="hover:bg-slate-50/70 transition align-top">
                          <td className="py-3 px-4 text-slate-600 font-mono text-[11px] whitespace-nowrap tabular-nums">
                            {formatDateTimeAbidjan(log.timestampMillis)}
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-bold text-slate-900">{operatorDisplay}</p>
                            <p className="text-[11px] text-slate-500">
                              {roleLabel}
                              {log.userMatricule ? ` · ${log.userMatricule}` : ''}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <p className={`text-xs ${SEVERITY_TEXT_STYLES[meta.severity]}`}>
                              {meta.label}
                            </p>
                            <p className="text-[11px] text-slate-400 font-mono">
                              {log.targetResource}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {log.locationName || log.locationId || 'Global'}
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            {log.reason && (
                              <p className="text-slate-800 font-medium line-clamp-1">
                                Motif : {log.reason}
                              </p>
                            )}
                            {log.previousValue && (
                              <p className="text-[11px] text-slate-500 line-clamp-1">
                                Avant : {formatValueSummary(log.previousValue)}
                              </p>
                            )}
                            {log.newValue && (
                              <p className="text-[11px] text-slate-600 line-clamp-1">
                                Après : {formatValueSummary(log.newValue)}
                              </p>
                            )}
                            {!log.reason && !log.previousValue && !log.newValue && (
                              <span className="text-[11px] text-slate-400">
                                {formatValueSummary(log.details)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <button
                              type="button"
                              onClick={() => setSelectedLog(log)}
                              aria-label={`Consulter l'événement ${meta.label}`}
                              className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-lg cursor-pointer transition"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Tab 2 : Centre de Notifications */
        <div className="space-y-5">
          {/* Notification Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3 text-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
                <button
                  type="button"
                  onClick={() => setNotifStatusFilter('ALL')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
                    notifStatusFilter === 'ALL'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Toutes ({notifications.length})
                </button>
                <button
                  type="button"
                  onClick={() => setNotifStatusFilter('UNREAD')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
                    notifStatusFilter === 'UNREAD'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Non lues ({unreadNotificationsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setNotifStatusFilter('READ')}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0 ${
                    notifStatusFilter === 'READ'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Lues ({notifications.length - unreadNotificationsCount})
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleResetNotifFilters}
                  className="flex items-center gap-1.5 px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Réinitialiser</span>
                </button>
                {unreadNotificationsCount > 0 && (
                  <button
                    type="button"
                    disabled={markingAll}
                    onClick={handleMarkAllRead}
                    className="flex items-center gap-1.5 px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>{markingAll ? 'Traitement...' : 'Tout marquer comme lu'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={notifSearch}
                  onChange={(e) => setNotifSearch(e.target.value)}
                  placeholder="Rechercher référence, article, message..."
                  className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <select
                value={notifTypeFilter}
                onChange={(e) => setNotifTypeFilter(e.target.value as AppNotificationType | 'ALL')}
                aria-label="Filtrer par type de notification"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les types d'alertes</option>
                {(Object.keys(NOTIFICATION_TYPE_META) as AppNotificationType[]).map((t) => (
                  <option key={t} value={t}>
                    {NOTIFICATION_TYPE_META[t].label}
                  </option>
                ))}
              </select>

              <select
                value={notifLocationFilter}
                onChange={(e) => setNotifLocationFilter(e.target.value)}
                aria-label="Filtrer par site"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700"
              >
                <option value="ALL">Tous les emplacements</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Notifications List */}
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
            {filteredNotifications.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                Aucune notification ne correspond aux critères sélectionnés.
              </div>
            ) : (
              filteredNotifications.map((notif) => {
                const meta = NOTIFICATION_TYPE_META[notif.type];
                const locName =
                  locations.find((l) => l.id === notif.targetLocationId)?.name ||
                  notif.targetLocationId;

                return (
                  <div
                    key={notif.id}
                    className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition ${
                      !notif.isRead ? 'bg-blue-50/40' : 'bg-white'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`p-2 rounded-lg shrink-0 ${getNotifIconSurface(notif.type)}`}>
                        {renderNotifIcon(notif.type)}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-500">
                          <span className="font-bold text-slate-800">
                            {meta?.label || notif.type}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{locName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDateTimeAbidjan(notif.createdAtMillis || notif.createdAt)}
                          </span>
                          {!notif.isRead && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-bold text-blue-700">Non lue</span>
                            </>
                          )}
                        </div>
                        <p className="text-sm font-bold text-slate-900">{notif.title}</p>
                        <p className="text-xs text-slate-600 leading-relaxed">{notif.message}</p>
                        {notif.actorName && (
                          <p className="text-[11px] text-slate-400">
                            Déclenchée par : {notif.actorName}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {!notif.isRead && (
                        <button
                          type="button"
                          onClick={() => markNotificationAsRead(notif.id)}
                          className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Marquer lu</span>
                        </button>
                      )}
                      {onNavigate && (
                        <button
                          type="button"
                          onClick={() => handleOpenNotifTarget(notif)}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <span>Ouvrir le module</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Detail Modal for Audit Event */}
      {selectedLog && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  {getAuditActionMeta(selectedLog.action).label}
                </h3>
                <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                  {selectedLog.action} · {selectedLog.targetResource}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[11px] text-slate-500 font-semibold">Identifiant utilisateur :</span>
                  <p className="font-mono text-slate-900 break-all">{selectedLog.userId}</p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 font-semibold">Date & Heure serveur :</span>
                  <p className="font-mono font-bold text-slate-900 tabular-nums">
                    {formatDateTimeAbidjan(selectedLog.timestampMillis)}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 font-semibold">Nom & Matricule :</span>
                  <p className="font-bold text-slate-900">
                    {selectedLog.userName || selectedLog.userEmail}
                    {selectedLog.userMatricule ? ` (${selectedLog.userMatricule})` : ''}
                  </p>
                  <p className="text-[11px] text-slate-500">{selectedLog.userEmail}</p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 font-semibold">Rôle & Emplacement :</span>
                  <p className="font-bold text-slate-900">
                    {ROLE_LABELS[selectedLog.userRole] || selectedLog.userRole}
                  </p>
                  <p className="text-[11px] text-slate-600">
                    {selectedLog.locationName || selectedLog.locationId || 'Global / Tous sites'}
                  </p>
                </div>
              </div>

              {selectedLog.reason && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                  <span className="text-[11px] font-bold text-amber-900 block mb-0.5">
                    Motif enregistré :
                  </span>
                  <p className="text-slate-800">{selectedLog.reason}</p>
                </div>
              )}

              {(selectedLog.previousValue !== null && selectedLog.previousValue !== undefined) ||
              (selectedLog.newValue !== null && selectedLog.newValue !== undefined) ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
                    <span className="text-[11px] font-bold text-slate-600 block mb-1.5">
                      Ancienne valeur
                    </span>
                    <pre className="text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-words">
                      {selectedLog.previousValue !== null && selectedLog.previousValue !== undefined
                        ? JSON.stringify(selectedLog.previousValue, null, 2)
                        : '—'}
                    </pre>
                  </div>
                  <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl">
                    <span className="text-[11px] font-bold text-emerald-900 block mb-1.5">
                      Nouvelle valeur
                    </span>
                    <pre className="text-[11px] font-mono text-slate-800 whitespace-pre-wrap break-words">
                      {selectedLog.newValue !== null && selectedLog.newValue !== undefined
                        ? JSON.stringify(selectedLog.newValue, null, 2)
                        : '—'}
                    </pre>
                  </div>
                </div>
              ) : null}

              <div>
                <span className="font-bold text-slate-700 block mb-1.5">
                  Détails complémentaires de l'événement :
                </span>
                <pre className="p-3 bg-slate-900 text-slate-200 rounded-xl overflow-x-auto text-[11px] font-mono">
                  {JSON.stringify(selectedLog.details || {}, null, 2)}
                </pre>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
