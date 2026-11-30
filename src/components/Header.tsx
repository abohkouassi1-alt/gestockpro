import React, { useState, useEffect } from 'react';
import { 
  Building2, 
  Store, 
  Clock, 
  Plus, 
  LogIn, 
  UserCheck, 
  MapPin, 
  ShieldCheck,
  ChevronDown
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { LocationModel } from '../types';

interface HeaderProps {
  onQuickAction: (action: string) => void;
  selectedLocationFilter: string;
  setSelectedLocationFilter: (locId: string) => void;
}

export const Header: React.FC<HeaderProps> = ({
  onQuickAction,
  selectedLocationFilter,
  setSelectedLocationFilter
}) => {
  const { currentUser, currentLocation, allLocations, firebaseUser, loginWithGoogle } = useAuth();
  const [abidjanTime, setAbidjanTime] = useState<string>('');

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const timeStr = now.toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'Africa/Abidjan'
      });
      const dateStr = now.toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: 'Africa/Abidjan'
      });
      setAbidjanTime(`${dateStr} • ${timeStr}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  const canFilterLocations = currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';

  return (
    <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between shrink-0 shadow-xs z-10">
      {/* Left: Location indicator & selector */}
      <div className="flex items-center gap-3">
        {canFilterLocations ? (
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-blue-600" /> Site actif :
            </span>
            <select
              value={selectedLocationFilter}
              onChange={(e) => setSelectedLocationFilter(e.target.value)}
              className="bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 transition cursor-pointer"
            >
              <option value="ALL">🌐 Tous les sites (Vue Globale)</option>
              {allLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.type === 'DEPOT' ? '🏢 ' : '🏪 '} {loc.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 text-blue-900 px-3 py-1.5 rounded-lg text-xs font-semibold">
            <Store className="w-4 h-4 text-red-600" />
            <span>{currentLocation?.name || 'Boutique assignée'}</span>
            <span className="bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded">
              Périmètre Strict
            </span>
          </div>
        )}
      </div>

      {/* Right: Clock & Quick Actions */}
      <div className="flex items-center gap-4">
        {/* Abidjan Timezone Clock */}
        <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 bg-slate-100 rounded-lg text-xs font-medium text-slate-600 border border-slate-200">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span className="font-mono">{abidjanTime} (GMT)</span>
        </div>

        {/* Quick Action Button: New Sale */}
        <button
          onClick={() => onQuickAction('new_sale')}
          className="flex items-center gap-2 bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white px-3.5 py-1.5 rounded-lg text-xs font-bold shadow-xs hover:shadow-md transition active:scale-95 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 stroke-[3]" />
          <span>Nouvelle Vente</span>
        </button>

        {/* Quick Action Button: New Transfer (Manager/Admin) */}
        {(currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager') && (
          <button
            onClick={() => onQuickAction('new_transfer')}
            className="hidden md:flex items-center gap-2 bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 stroke-[3] text-red-400" />
            <span>Nouveau Transfert</span>
          </button>
        )}

        {/* Google Authentication Status */}
        {firebaseUser ? (
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span className="truncate max-w-[120px]">{firebaseUser.email}</span>
          </div>
        ) : (
          <button
            onClick={loginWithGoogle}
            className="flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 px-3 py-1.5 rounded-lg text-xs font-semibold shadow-2xs transition cursor-pointer"
          >
            <LogIn className="w-3.5 h-3.5 text-blue-600" />
            <span>Connexion Google</span>
          </button>
        )}
      </div>
    </header>
  );
};
