import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Building2,
  Store,
  Clock,
  Plus,
  LogOut,
  MapPin,
  Menu,
  Bell,
  ArrowLeftRight,
  Check,
  CheckCheck,
  AlertTriangle,
  PackageX,
  Receipt,
  FileText,
  X,
  ArrowRight,
  Search,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { AppNotificationModel, AppNotificationType, PageId } from '../../types';
import {
  formatDateTimeAbidjan,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '../../services/firebaseService';
import { canUserAccessPage } from '../../utils/rbac';
import {
  NOTIFICATION_TYPE_META,
  filterNotifications,
  getNotificationTargetPage,
} from '../../utils/auditEngine';

interface HeaderProps {
  onQuickAction: (action: string) => void;
  selectedLocationFilter: string;
  setSelectedLocationFilter: (locId: string) => void;
  onOpenMobileMenu?: () => void;
  notifications?: AppNotificationModel[];
  onNavigate?: (page: PageId) => void;
  onOpenNotificationsPage?: () => void;
}

function getNotifVisual(type: AppNotificationType) {
  switch (type) {
    case 'TRANSFER_REJECTED':
      return {
        icon: <AlertTriangle className="w-3.5 h-3.5" />,
        cls: 'bg-red-100 text-red-700',
      };
    case 'STOCK_OUT':
      return {
        icon: <PackageX className="w-3.5 h-3.5" />,
        cls: 'bg-red-100 text-red-700',
      };
    case 'STOCK_LOW':
      return {
        icon: <AlertTriangle className="w-3.5 h-3.5" />,
        cls: 'bg-amber-100 text-amber-700',
      };
    case 'TRANSFER_RECEIVED':
    case 'DAILY_REPORT_AVAILABLE':
      return {
        icon: type === 'DAILY_REPORT_AVAILABLE' ? <FileText className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />,
        cls: 'bg-emerald-100 text-emerald-700',
      };
    case 'EXPENSE_CREATED':
      return {
        icon: <Receipt className="w-3.5 h-3.5" />,
        cls: 'bg-blue-100 text-blue-700',
      };
    default:
      return {
        icon: <ArrowLeftRight className="w-3.5 h-3.5" />,
        cls: 'bg-blue-100 text-blue-700',
      };
  }
}

export const Header: React.FC<HeaderProps> = ({
  onQuickAction,
  selectedLocationFilter,
  setSelectedLocationFilter,
  onOpenMobileMenu,
  notifications = [],
  onNavigate,
  onOpenNotificationsPage,
}) => {
  const { currentUser, currentLocation, allLocations, logout } = useAuth();
  const [abidjanTime, setAbidjanTime] = useState<string>('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifModalOpen, setNotifModalOpen] = useState(false);
  const [modalSearch, setModalSearch] = useState('');
  const [modalTypeFilter, setModalTypeFilter] = useState<AppNotificationType | 'ALL'>('ALL');
  const [modalUnreadOnly, setModalUnreadOnly] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const timeStr = now.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'Africa/Abidjan',
      });
      const dateStr = now.toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: 'Africa/Abidjan',
      });
      setAbidjanTime(`${dateStr} · ${timeStr}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const modalFilteredNotifs = useMemo(() => {
    return filterNotifications(notifications, {
      searchTerm: modalSearch,
      typeFilter: modalTypeFilter,
      unreadOnly: modalUnreadOnly,
    });
  }, [notifications, modalSearch, modalTypeFilter, modalUnreadOnly]);

  const handleNotificationClick = async (notif: AppNotificationModel) => {
    if (!notif.isRead) {
      await markNotificationAsRead(notif.id);
    }
    setNotifOpen(false);
    setNotifModalOpen(false);
    const target = getNotificationTargetPage(notif);
    const resolvedTarget =
      currentUser && canUserAccessPage(currentUser, target) ? target : 'dashboard';
    if (onNavigate) {
      onNavigate(resolvedTarget);
    } else {
      onQuickAction(resolvedTarget);
    }
  };

  const handleOpenAllNotifications = () => {
    setNotifOpen(false);
    if (currentUser && canUserAccessPage(currentUser, 'historique') && onOpenNotificationsPage) {
      onOpenNotificationsPage();
    } else {
      setNotifModalOpen(true);
    }
  };

  const canFilterLocations =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';

  const getRoleDisplayName = (role?: string) => {
    switch (role) {
      case 'super_admin':
        return 'Super Administrateur';
      case 'depot_manager':
        return 'Manager Dépôt';
      case 'boutique_lead_seller':
        return 'Vendeur Principal';
      case 'depot_seller':
        return 'Vendeur Dépôt';
      default:
        return 'Collaborateur';
    }
  };

  const isDepotUser =
    currentLocation?.type === 'DEPOT' || currentUser?.assignedLocationId === 'depot_principal';

  const showNotifications = Boolean(currentUser);

  return (
    <>
      <header className="h-16 bg-white/85 backdrop-blur-md border-b border-sky-200/70 px-4 sm:px-6 flex items-center justify-between shrink-0 shadow-2xs z-20 gap-3">
        {/* Left: Mobile toggle + Location indicator / selector */}
        <div className="flex items-center gap-3 min-w-0">
          {onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
              aria-label="Ouvrir la navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}

          {canFilterLocations ? (
            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden sm:flex text-[11px] font-bold text-slate-500 tracking-wide items-center gap-1 shrink-0">
                <MapPin className="w-3.5 h-3.5 text-blue-600" /> Emplacement :
              </span>
              <select
                value={selectedLocationFilter}
                onChange={(e) => setSelectedLocationFilter(e.target.value)}
                className="bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-500 transition cursor-pointer max-w-[230px] sm:max-w-none truncate"
              >
                <option value="ALL">Vue consolidée (Tous les sites)</option>
                {allLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.type === 'DEPOT' ? 'Dépôt : ' : 'Boutique : '}
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-900 px-3 py-1.5 rounded-lg text-xs font-semibold truncate">
              {isDepotUser ? (
                <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
              ) : (
                <Store className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span className="font-bold truncate">
                {currentLocation?.name || currentUser?.assignedLocationId}
              </span>
              <span className="hidden md:inline text-blue-700 text-[11px] font-semibold shrink-0">
                · Périmètre Strict
              </span>
            </div>
          )}
        </div>

        {/* Right: Clock, Notification Bell, Quick Action, User Card, Logout */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden xl:flex items-center gap-2 px-3 py-1.5 bg-slate-100 rounded-lg text-xs font-medium text-slate-600 border border-slate-200 font-mono tabular-nums">
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            <span>{abidjanTime} (GMT)</span>
          </div>

          {showNotifications && (
            <div className="relative" ref={notifContainerRef}>
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label="Notifications"
                className="relative p-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 transition cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-black flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-900 text-white flex items-center justify-between gap-2">
                    <span className="text-xs font-bold flex items-center gap-2">
                      <Bell className="w-3.5 h-3.5 text-blue-400" />
                      Centre de Notifications
                    </span>
                    <div className="flex items-center gap-2">
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={() => markAllNotificationsAsRead(notifications)}
                          className="text-[11px] font-semibold text-blue-300 hover:text-white cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0"
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          <span>Tout lire</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400">
                        Aucune notification pour le moment.
                      </div>
                    ) : (
                      notifications.slice(0, 15).map((notif) => {
                        const vis = getNotifVisual(notif.type);
                        return (
                          <button
                            key={notif.id}
                            type="button"
                            onClick={() => handleNotificationClick(notif)}
                            className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition cursor-pointer flex items-start gap-2.5 ${
                              !notif.isRead ? 'bg-blue-50/60' : 'bg-white'
                            }`}
                          >
                            <div className={`mt-0.5 p-1.5 rounded-lg shrink-0 ${vis.cls}`}>
                              {vis.icon}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-bold text-slate-900 truncate">
                                  {notif.title}
                                </p>
                                {!notif.isRead && (
                                  <span className="text-[10px] font-bold text-blue-700 shrink-0">
                                    Nouveau
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">
                                {notif.message}
                              </p>
                              <p className="text-[10px] text-slate-400 font-mono mt-1 tabular-nums">
                                {NOTIFICATION_TYPE_META[notif.type]?.label || notif.type} ·{' '}
                                {formatDateTimeAbidjan(notif.createdAtMillis || notif.createdAt)}
                              </p>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>

                  <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {unreadCount} non lue(s) sur {notifications.length}
                    </span>
                    <button
                      type="button"
                      onClick={handleOpenAllNotifications}
                      className="text-xs font-bold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <span>Tout consulter</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <button
            onClick={() => onQuickAction('ventes')}
            className="flex items-center gap-1.5 bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 stroke-[3]" />
            <span className="hidden sm:inline">Nouvelle Vente</span>
            <span className="sm:hidden">Caisse</span>
          </button>

          <div className="hidden sm:flex items-center gap-2.5 pl-3 border-l border-slate-200">
            <div className="text-right">
              <p className="text-xs font-bold text-slate-900 leading-tight">
                {currentUser?.displayName}
              </p>
              <p className="text-[10px] text-slate-500 font-medium">
                {getRoleDisplayName(currentUser?.role)} ·{' '}
                <span className="font-mono text-blue-700 font-bold">{currentUser?.matricule}</span>
              </p>
            </div>
            <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-xs border border-blue-200">
              {currentUser?.firstName?.charAt(0) || currentUser?.displayName?.charAt(0) || 'U'}
            </div>
            <button
              type="button"
              onClick={logout}
              title="Se déconnecter"
              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Notification Center Modal for Sellers (boutique_lead_seller & depot_seller) */}
      {notifModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 text-xs max-h-[88vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  Notifications de votre site
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {currentLocation?.name || currentUser?.assignedLocationId} · {unreadCount} non lue(s)
                </p>
              </div>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => markAllNotificationsAsRead(notifications)}
                    className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Tout lire</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setNotifModalOpen(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 py-3 border-b border-slate-100">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={modalSearch}
                  onChange={(e) => setModalSearch(e.target.value)}
                  placeholder="Rechercher..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                />
              </div>
              <select
                value={modalTypeFilter}
                onChange={(e) => setModalTypeFilter(e.target.value as AppNotificationType | 'ALL')}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium"
              >
                <option value="ALL">Tous les types</option>
                {(Object.keys(NOTIFICATION_TYPE_META) as AppNotificationType[]).map((t) => (
                  <option key={t} value={t}>
                    {NOTIFICATION_TYPE_META[t].label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setModalUnreadOnly((v) => !v)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                  modalUnreadOnly
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-slate-50 text-slate-700 border-slate-200'
                }`}
              >
                {modalUnreadOnly ? 'Non lues uniquement' : 'Afficher tout'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 my-2">
              {modalFilteredNotifs.length === 0 ? (
                <div className="py-10 text-center text-slate-400">
                  Aucune notification disponible.
                </div>
              ) : (
                modalFilteredNotifs.map((notif) => {
                  const vis = getNotifVisual(notif.type);
                  return (
                    <div
                      key={notif.id}
                      className={`py-3 px-2 flex items-start justify-between gap-3 ${
                        !notif.isRead ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className={`p-1.5 rounded-lg shrink-0 ${vis.cls}`}>{vis.icon}</div>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900">{notif.title}</p>
                          <p className="text-slate-600 mt-0.5">{notif.message}</p>
                          <p className="text-[11px] text-slate-400 font-mono mt-1 tabular-nums">
                            {NOTIFICATION_TYPE_META[notif.type]?.label || notif.type} ·{' '}
                            {formatDateTimeAbidjan(notif.createdAtMillis || notif.createdAt)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!notif.isRead && (
                          <button
                            type="button"
                            onClick={() => markNotificationAsRead(notif.id)}
                            className="px-2.5 py-1 border border-slate-200 rounded-lg text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            Lu
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleNotificationClick(notif)}
                          className="px-2.5 py-1 bg-slate-900 text-white rounded-lg text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Ouvrir
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
