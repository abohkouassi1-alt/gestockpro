import React from 'react';
import { ShieldX, ArrowLeft } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { UserRole } from '../../types';

interface ProtectedRouteProps {
  allowedRoles: UserRole[];
  children: React.ReactNode;
  onNavigateToDashboard: () => void;
  pageTitle?: string;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  allowedRoles,
  children,
  onNavigateToDashboard,
  pageTitle,
}) => {
  const { currentUser } = useAuth();

  if (!currentUser || !currentUser.isActive || !allowedRoles.includes(currentUser.role)) {
    return (
      <div className="p-8 max-w-lg mx-auto my-12 bg-white rounded-2xl border border-red-200 shadow-md text-center">
        <div className="w-14 h-14 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-4">
          <ShieldX className="w-8 h-8" />
        </div>
        <h2 className="text-lg font-black text-slate-900 tracking-tight">Accès Restreint</h2>
        <p className="text-xs text-slate-600 mt-2 leading-relaxed">
          Votre profil actuel (<strong>{currentUser?.displayName}</strong> — {currentUser?.role}) ne dispose pas des habilitations nécessaires pour accéder au module{' '}
          <strong>{pageTitle || 'demandé'}</strong>.
        </p>
        <div className="mt-6">
          <button
            onClick={onNavigateToDashboard}
            className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Retour au Tableau de Bord</span>
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};
