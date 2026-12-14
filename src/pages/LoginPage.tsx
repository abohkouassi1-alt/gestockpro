import React, { useState, useEffect } from 'react';
import {
  Lock,
  Mail,
  KeyRound,
  LogIn,
  ShieldAlert,
  ShieldCheck,
  Eye,
  EyeOff,
  ExternalLink,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface LoginPageProps {
  onLoginSuccess?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const {
    loginWithEmail,
    setupInitialSuperAdmin,
    loginWithGoogle,
    authError,
    clearAuthError,
    isAuthenticated,
  } = useAuth();

  const [mode, setMode] = useState<'login' | 'bootstrap'>('login');
  const [needsBootstrap, setNeedsBootstrap] = useState<boolean | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run Super Admin setup fields (only when zero admins exist)
  const [adminFirstName, setAdminFirstName] = useState('');
  const [adminLastName, setAdminLastName] = useState('');
  const [adminPhone, setAdminPhone] = useState('');
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState('');

  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [providerBlocked, setProviderBlocked] = useState(false);

  useEffect(() => {
    if (isAuthenticated && onLoginSuccess) {
      onLoginSuccess();
    }
  }, [isAuthenticated, onLoginSuccess]);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/bootstrap-status')
      .then((res) => {
        const contentType = res.headers.get('content-type') || '';
        return res.ok && contentType.includes('application/json') ? res.json() : null;
      })
      .then((data) => {
        if (!active || !data) return;
        if (typeof data.needsBootstrap === 'boolean') {
          setNeedsBootstrap(data.needsBootstrap);
          if (data.needsBootstrap) {
            setMode('bootstrap');
          }
        }
      })
      .catch(() => {
        // Non-blocking
      });
    return () => {
      active = false;
    };
  }, []);

  const displayedError = errorMessage || authError;

  const mapAuthError = (err: any) => {
    const code = err?.code || '';
    if (code === 'auth/operation-not-allowed') {
      setProviderBlocked(true);
      return "Le fournisseur Email/Mot de passe n'est pas encore activé dans votre console Firebase Authentication. Activez-le en 1 clic ou connectez-vous avec votre compte Google Propriétaire.";
    }
    if (
      code === 'auth/invalid-credential' ||
      code === 'auth/user-not-found' ||
      code === 'auth/wrong-password' ||
      code === 'auth/invalid-login-credentials'
    ) {
      return 'Email ou mot de passe incorrect. Seul le Super Administrateur peut créer ou réinitialiser vos accès.';
    }
    if (code === 'auth/user-disabled') {
      return 'Ce compte a été désactivé par le Super Administrateur.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Cette adresse email est déjà enregistrée. Utilisez le formulaire de connexion standard.';
    }
    if (code === 'auth/too-many-requests') {
      return 'Trop de tentatives échouées. Veuillez patienter quelques instants avant de réessayer.';
    }
    return err?.message || 'Erreur lors de l’authentification.';
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setProviderBlocked(false);
    clearAuthError();
    setLoading(true);

    try {
      await loginWithEmail(email.trim(), password);
      if (onLoginSuccess) onLoginSuccess();
    } catch (err: any) {
      setErrorMessage(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleInitialAdminSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setProviderBlocked(false);
    clearAuthError();

    if (password.length < 8) {
      setErrorMessage('Le mot de passe doit comporter au moins 8 caractères.');
      return;
    }
    if (password !== adminPasswordConfirm) {
      setErrorMessage('La confirmation du mot de passe ne correspond pas.');
      return;
    }

    setLoading(true);
    try {
      await setupInitialSuperAdmin({
        email: email.trim(),
        password,
        firstName: adminFirstName.trim(),
        lastName: adminLastName.trim(),
        phone: adminPhone.trim(),
      });
      if (onLoginSuccess) onLoginSuccess();
    } catch (err: any) {
      setErrorMessage(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-transparent flex flex-col justify-center items-center p-4">
      <div className="max-w-md w-full">
        {/* Brand Header */}
        <div className="text-center mb-7">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#2F8FE8] via-[#1B4F8A] to-[#E8492B] flex items-center justify-center text-white shadow-xl shadow-sky-900/20 font-black text-3xl mx-auto mb-3 tracking-wider">
            G
          </div>
          <div className="flex items-center justify-center gap-2">
            <span className="text-3xl font-black text-[#1B4F8A] tracking-tight">GESTOCK</span>
            <span className="text-xs font-black px-2 py-0.5 rounded bg-[#E8492B] text-white tracking-widest shadow-sm">
              PRO
            </span>
          </div>
          <p className="text-xs font-medium text-[#1B4F8A]/80 mt-1">
            Gestion Commerciale, Stocks & Finances — Matériel Informatique Multi-Sites
          </p>
        </div>

        {/* Login Card */}
        <div className="bg-white/90 backdrop-blur-xl rounded-2xl p-6 sm:p-7 shadow-2xl shadow-sky-900/10 border border-sky-200/80">
          <div className="mb-5">
            <h2 className="text-lg font-black text-slate-900 tracking-tight">
              {mode === 'login' ? 'Connexion Sécurisée' : 'Initialiser le Super Administrateur'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {mode === 'login'
                ? 'Connectez-vous avec votre compte professionnel attribué par le Super Administrateur'
                : 'Configuration initiale unique lorsque aucun Super Administrateur n’existe encore'}
            </p>
          </div>

          {displayedError && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs space-y-2">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{displayedError}</span>
              </div>
              {providerBlocked && (
                <a
                  href="https://console.firebase.google.com/project/gestockpro-cc72c/authentication/providers"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-bold text-blue-700 hover:underline ml-6"
                >
                  <span>Activer Email/Mot de passe dans Firebase Console</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {(displayedError.includes('counters/users') || displayedError.includes('users/')) && (
                <a
                  href="https://console.firebase.google.com/project/gestockpro-cc72c/firestore/data"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-bold text-blue-700 hover:underline ml-6"
                >
                  <span>Ouvrir Firestore dans Firebase Console</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleEmailLogin} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Adresse Email Professionnelle
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="nom@gestockpro.ci"
                    className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 font-medium"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Mot de Passe
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full pl-9 pr-10 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 font-medium"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Afficher ou masquer le mot de passe"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white py-3 rounded-xl font-bold shadow-md shadow-blue-600/30 transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <LogIn className="w-4 h-4" />
                <span>{loading ? 'Authentification Firebase...' : 'Se Connecter'}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleInitialAdminSetup} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Prénom *</label>
                  <input
                    type="text"
                    required
                    value={adminFirstName}
                    onChange={(e) => setAdminFirstName(e.target.value)}
                    placeholder="Ex: Kouassi"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nom *</label>
                  <input
                    type="text"
                    required
                    value={adminLastName}
                    onChange={(e) => setAdminLastName(e.target.value)}
                    placeholder="Ex: KOUAME"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Email Admin *</label>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="direction@entreprise.ci"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Téléphone</label>
                  <input
                    type="tel"
                    value={adminPhone}
                    onChange={(e) => setAdminPhone(e.target.value)}
                    placeholder="+225 07..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Mot de passe *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Min. 8 caractères"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Confirmer *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={adminPasswordConfirm}
                    onChange={(e) => setAdminPasswordConfirm(e.target.value)}
                    placeholder="Ressaisir"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full bg-red-600 hover:bg-red-700 text-white py-3 rounded-xl font-bold shadow-md transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <UserPlus className="w-4 h-4" />
                <span>{loading ? 'Initialisation...' : 'Créer le Premier Super Administrateur'}</span>
              </button>
            </form>
          )}

          {/* Divider */}
          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Ou accès propriétaire
            </span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          {/* Google Sign-In */}
          <button
            type="button"
            disabled={loading}
            onClick={loginWithGoogle}
            className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4 text-blue-600" />
            <span>Continuer avec Google (Compte Super Admin)</span>
          </button>

          {/* Strict No-Self-Signup Notice & Optional First-Run Bootstrap Toggle */}
          <div className="mt-5 pt-4 border-t border-slate-100 text-center space-y-2">
            <p className="text-[11px] text-slate-500 font-medium">
              <strong>Sécurité stricte :</strong> Aucune auto-inscription autorisée. Seul le Super Administrateur crée les comptes et attribue les rôles.
            </p>
            {needsBootstrap !== false && (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage('');
                  clearAuthError();
                  setMode((prev) => (prev === 'login' ? 'bootstrap' : 'login'));
                }}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>
                  {mode === 'login'
                    ? 'Première installation ? Initialiser le 1er Super Administrateur'
                    : 'Retour à la connexion standard'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
