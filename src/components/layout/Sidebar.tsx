import React from 'react';
import {
  LayoutDashboard,
  Package,
  Building2,
  Store,
  ShoppingCart,
  ReceiptText,
  ArrowLeftRight,
  Receipt,
  Coins,
  Users,
  ClipboardCheck,
  AlertTriangle,
  History,
  Settings,
  LogOut,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PageId, UserRole } from '../../types';
import { canUserAccessPage } from '../../utils/rbac';

interface SidebarProps {
  currentPage: PageId;
  onNavigate: (page: PageId) => void;
  pendingTransfersCount: number;
  criticalAlertsCount: number;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
  tag?: string;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  onNavigate,
  pendingTransfersCount,
  criticalAlertsCount,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const { currentUser, currentLocation, logout, dbConnected } = useAuth();

  const navItems: NavItem[] = [
    { id: 'dashboard', label: 'Tableau de bord', icon: LayoutDashboard },
    { id: 'articles', label: 'Articles & Catalogue', icon: Package },
    { id: 'depot', label: 'Dépôt Central', icon: Building2 },
    { id: 'boutiques', label: 'Boutiques 1 & 2', icon: Store },
    { id: 'ventes', label: 'Point de Vente (Caisse)', icon: ShoppingCart },
    { id: 'rapports', label: 'Rapports Journaliers', icon: ReceiptText },
    {
      id: 'transferts',
      label: 'Transferts Inter-sites',
      icon: ArrowLeftRight,
      badge: pendingTransfersCount > 0 ? pendingTransfersCount : undefined,
    },
    { id: 'depenses', label: 'Dépenses', icon: Receipt },
    { id: 'finances', label: 'Finances & Trésorerie', icon: Coins },
    { id: 'personnel', label: 'Personnel & Accès', icon: Users, tag: 'Admin' },
    { id: 'inventaires', label: 'Inventaires Physiques', icon: ClipboardCheck },
    {
      id: 'alertes',
      label: 'Alertes de Stock',
      icon: AlertTriangle,
      badge: criticalAlertsCount > 0 ? criticalAlertsCount : undefined,
    },
    { id: 'historique', label: 'Historique & Audit', icon: History },
    { id: 'parametres', label: 'Paramètres', icon: Settings },
  ];

  const getRoleBadge = (role?: UserRole) => {
    switch (role) {
      case 'super_admin':
        return { label: 'Super Admin', bg: 'bg-red-500/20 text-red-300 border-red-500/30' };
      case 'depot_manager':
        return { label: 'Manager Dépôt', bg: 'bg-blue-500/20 text-blue-300 border-blue-500/30' };
      case 'boutique_lead_seller':
        return { label: 'Vendeur Principal', bg: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' };
      case 'depot_seller':
        return { label: 'Vendeur Dépôt', bg: 'bg-amber-500/20 text-amber-300 border-amber-500/30' };
      default:
        return { label: 'Collaborateur', bg: 'bg-slate-700 text-slate-300 border-slate-600' };
    }
  };

  const roleBadge = getRoleBadge(currentUser?.role);

  const visibleNavItems = navItems.filter((item) =>
    canUserAccessPage(currentUser, item.id)
  );

  const handleSelectPage = (page: PageId) => {
    onNavigate(page);
    if (onCloseMobile) onCloseMobile();
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-slate-950/60 z-30 lg:hidden"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 lg:static w-72 bg-slate-900 text-slate-200 flex flex-col h-screen border-r border-slate-800 shrink-0 select-none transform transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Brand Header */}
        <div className="p-4 border-b border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 via-blue-700 to-red-600 flex items-center justify-center text-white shadow-lg shadow-blue-900/40 font-black text-xl tracking-wider">
                G
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="font-extrabold text-lg text-white tracking-tight">GESTOCK</span>
                  <span className="text-xs font-black px-1.5 py-0.5 rounded bg-red-600 text-white tracking-widest">
                    PRO
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 font-medium">
                  Matériel Informatique · Multi-Sites
                </p>
              </div>
            </div>

            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-lg"
                aria-label="Fermer le menu"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700/60 text-[11px]">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  dbConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span className="text-slate-300 font-medium">Firebase Auth & DB</span>
            </div>
            <span className="text-[10px] text-slate-400 font-mono">gestockpro-cc72c</span>
          </div>
        </div>

        {/* User Profile Card */}
        <div className="p-3.5 border-b border-slate-800 bg-slate-900/60">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs font-bold text-white truncate">
                {currentUser?.displayName || 'Collaborateur'}
              </p>
              <p className="text-[10px] text-slate-400 font-mono">
                {currentUser?.matricule || 'VND-00001'}
              </p>
            </div>
            <span
              className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${roleBadge.bg}`}
            >
              {roleBadge.label}
            </span>
          </div>

          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-300 bg-slate-800/50 px-2 py-1 rounded border border-slate-700/50">
            {currentLocation?.type === 'DEPOT' || currentUser?.assignedLocationId === 'depot_principal' ? (
              <Building2 className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            ) : (
              <Store className="w-3.5 h-3.5 text-red-400 shrink-0" />
            )}
            <span className="truncate font-medium">
              {currentLocation?.name || currentUser?.assignedLocationId || 'Site affecté'}
            </span>
          </div>
        </div>

        {/* Navigation items strictly filtered by RBAC */}
        <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = currentPage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => handleSelectPage(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
                }`}
              >
                <div className="flex items-center gap-2.5 truncate">
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {item.badge !== undefined && (
                    <span className="bg-red-600 text-white text-[10px] font-black px-1.5 py-0.2 rounded-full shadow-xs">
                      {item.badge}
                    </span>
                  )}
                  {item.tag && (
                    <span className="text-[9px] bg-slate-800 text-blue-300 border border-blue-500/30 px-1 py-0.2 rounded font-mono">
                      {item.tag}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </nav>

        {/* Security Status + Logout */}
        <div className="p-2.5 border-t border-slate-800 bg-slate-950 space-y-2">
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">Session vérifiée Firebase Auth</span>
          </div>
          <button
            onClick={logout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold text-slate-300 hover:text-red-400 hover:bg-slate-800/80 rounded-lg transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Déconnexion</span>
          </button>
        </div>
      </aside>
    </>
  );
};
