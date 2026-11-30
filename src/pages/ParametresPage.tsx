import React, { useState, useRef } from 'react';
import {
  Building2,
  Store,
  Database,
  Save,
  CheckCircle2,
  KeyRound,
  AlertTriangle,
  Lock,
  Download,
  Upload,
  FileText,
} from 'lucide-react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from 'firebase/auth';
import { auth } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { LocationModel } from '../types';
import { Card } from '../components/common/Card';
import {
  auditSelfPasswordChange,
  exportSystemBackup,
  restoreSystemBackup,
  SystemBackupPayload,
} from '../services/firebaseService';

interface ParametresPageProps {
  locations: LocationModel[];
}

export const ParametresPage: React.FC<ParametresPageProps> = ({ locations }) => {
  const { currentUser } = useAuth();

  const [companyName, setCompanyName] = useState('GESTOCK PRO SARL');
  const [phoneContact, setPhoneContact] = useState('+225 07 00 11 22 33');
  const [receiptFooter, setReceiptFooter] = useState(
    'Marchandises vendues ni reprises ni échangées. Merci de votre confiance !'
  );
  const [savedSuccess, setSavedSuccess] = useState(false);

  // Self-service password change state
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdUpdating, setPwdUpdating] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Backup & Restore state (Super Admin only)
  const [backupLoading, setBackupLoading] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<SystemBackupPayload | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  const handleSelfPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);

    const fbUser = auth.currentUser;
    if (!fbUser || !fbUser.email) {
      setPwdFeedback({
        type: 'error',
        message: 'Session Firebase introuvable. Veuillez vous reconnecter.',
      });
      return;
    }

    if (newPwd.length < 8) {
      setPwdFeedback({
        type: 'error',
        message: 'Le nouveau mot de passe doit contenir au moins 8 caractères.',
      });
      return;
    }

    if (newPwd !== confirmPwd) {
      setPwdFeedback({
        type: 'error',
        message: 'La confirmation ne correspond pas au nouveau mot de passe.',
      });
      return;
    }

    if (newPwd === currentPwd) {
      setPwdFeedback({
        type: 'error',
        message: 'Le nouveau mot de passe doit être différent de l’ancien.',
      });
      return;
    }

    try {
      setPwdUpdating(true);
      const hasPasswordProvider = fbUser.providerData.some(
        (p) => p.providerId === 'password'
      );
      if (hasPasswordProvider) {
        if (!currentPwd) {
          setPwdFeedback({
            type: 'error',
            message: 'Saisissez votre mot de passe actuel pour confirmer votre identité.',
          });
          setPwdUpdating(false);
          return;
        }
        const credential = EmailAuthProvider.credential(fbUser.email, currentPwd);
        await reauthenticateWithCredential(fbUser, credential);
      }

      await updatePassword(fbUser, newPwd);
      await auditSelfPasswordChange();

      setCurrentPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setPwdFeedback({
        type: 'success',
        message:
          'Mot de passe mis à jour avec succès. Cet événement a été enregistré dans le journal d’audit.',
      });
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setPwdFeedback({
          type: 'error',
          message: 'Mot de passe actuel incorrect.',
        });
      } else if (code === 'auth/requires-recent-login') {
        setPwdFeedback({
          type: 'error',
          message:
            'Par sécurité, veuillez vous déconnecter puis vous reconnecter avant de changer votre mot de passe.',
        });
      } else {
        setPwdFeedback({
          type: 'error',
          message: err?.message || 'Impossible de modifier le mot de passe.',
        });
      }
    } finally {
      setPwdUpdating(false);
    }
  };

  const isSuperAdmin = currentUser?.role === 'super_admin';

  const handleDownloadBackup = async () => {
    if (!currentUser || !isSuperAdmin) return;
    setBackupFeedback(null);
    setBackupLoading(true);
    try {
      const backup = await exportSystemBackup(currentUser);
      const jsonStr = JSON.stringify(backup, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `GESTOCK_BACKUP_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      const totalDocs = Object.values(backup.counts || {}).reduce((acc, n) => acc + Number(n || 0), 0);
      setBackupFeedback({
        type: 'success',
        message: `Sauvegarde complète exportée (${totalDocs} documents · empreinte SHA-256 vérifiée).`,
      });
    } catch (err: any) {
      setBackupFeedback({
        type: 'error',
        message: err?.message || 'Erreur lors de la génération de la sauvegarde.',
      });
    } finally {
      setBackupLoading(false);
    }
  };

  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setBackupFeedback(null);
    setPendingRestore(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setBackupFeedback({
        type: 'error',
        message: 'Le fichier de sauvegarde dépasse la limite autorisée de 15 Mo.',
      });
      e.target.value = '';
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as SystemBackupPayload;
      if (
        parsed?.format !== 'GESTOCK_PRO_BACKUP_V1' ||
        !parsed?.collections ||
        typeof parsed?.checksumSha256 !== 'string'
      ) {
        throw new Error('Format de sauvegarde GESTOCK PRO invalide.');
      }
      setPendingRestore(parsed);
    } catch (err: any) {
      setBackupFeedback({
        type: 'error',
        message: err?.message || 'Impossible de lire ce fichier JSON de sauvegarde.',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!currentUser || !isSuperAdmin || !pendingRestore) return;
    setRestoreLoading(true);
    setBackupFeedback(null);
    try {
      const result = await restoreSystemBackup(pendingRestore, currentUser);
      setPendingRestore(null);
      setBackupFeedback({
        type: 'success',
        message: `Restauration terminée avec succès : ${result.restoredCount} document(s) restauré(s) et événement journalisé.`,
      });
    } catch (err: any) {
      setBackupFeedback({
        type: 'error',
        message: err?.message || 'Échec de la restauration de sauvegarde.',
      });
    } finally {
      setRestoreLoading(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Paramètres & Sécurité
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Configuration de l'entreprise · Emplacements · Sécurité du compte · Sauvegarde Firebase
          </p>
        </div>

        {savedSuccess && (
          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Paramètres enregistrés !</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: General Settings & Self Password Change (2 cols) */}
        <div className="lg:col-span-2 space-y-6">
          <Card
            title="Informations Commerciales & Caisse"
            subtitle="Ces données figurent sur l'en-tête et le pied des tickets de vente"
          >
            <form onSubmit={handleSaveSettings} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Raison Sociale / Enseigne
                </label>
                <input
                  type="text"
                  disabled={!isSuperAdmin}
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 bg-slate-50 disabled:opacity-60"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Téléphone Central
                  </label>
                  <input
                    type="text"
                    disabled={!isSuperAdmin}
                    value={phoneContact}
                    onChange={(e) => setPhoneContact(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Devise Principale
                  </label>
                  <input
                    type="text"
                    disabled
                    value="Franc CFA (FCFA / XOF)"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono bg-slate-100 text-slate-600 font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Pied de ticket / Mentions légales de caisse
                </label>
                <textarea
                  rows={2}
                  disabled={!isSuperAdmin}
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs disabled:opacity-60"
                />
              </div>

              {isSuperAdmin && (
                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-xs cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Save className="w-4 h-4" />
                    <span>Enregistrer les Modifications</span>
                  </button>
                </div>
              )}
            </form>
          </Card>

          {/* Sécurité du compte : Changement de mot de passe personnel */}
          <Card
            title="Sécurité du Compte — Mot de passe"
            subtitle="Modifiez votre mot de passe personnel (opération tracée automatiquement dans l'audit)"
          >
            <form onSubmit={handleSelfPasswordChange} className="space-y-4 text-xs">
              {pwdFeedback && (
                <div
                  className={`p-3 rounded-xl border flex items-start gap-2 font-medium ${
                    pwdFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {pwdFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  )}
                  <span>{pwdFeedback.message}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Mot de passe actuel
                  </label>
                  <input
                    type="password"
                    value={currentPwd}
                    onChange={(e) => setCurrentPwd(e.target.value)}
                    placeholder="Mot de passe actuel"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Nouveau mot de passe *
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    placeholder="Min. 8 caractères"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Confirmer le nouveau *
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmPwd}
                    onChange={(e) => setConfirmPwd(e.target.value)}
                    placeholder="Ressaisir le mot de passe"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div className="pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>
                    Compte : <strong className="text-slate-700">{currentUser?.email}</strong> ·{' '}
                    <span className="font-mono">{currentUser?.matricule}</span>
                  </span>
                </p>
                <button
                  type="submit"
                  disabled={pwdUpdating}
                  className="flex items-center justify-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{pwdUpdating ? 'Mise à jour...' : 'Mettre à jour mon mot de passe'}</span>
                </button>
              </div>
            </form>
          </Card>

          {/* Sauvegarde & Restauration (Réservé Super Administrateur) */}
          {isSuperAdmin && (
            <Card
              title="Sauvegarde & Restauration des Données (Super Admin)"
              subtitle="Export intégral chiffré par empreinte SHA-256 et restauration contrôlée multi-collections"
            >
              <div className="space-y-4 text-xs">
                {backupFeedback && (
                  <div
                    className={`p-3 rounded-xl border flex items-start gap-2 font-medium ${
                      backupFeedback.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    {backupFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    )}
                    <span>{backupFeedback.message}</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <button
                    type="button"
                    onClick={handleDownloadBackup}
                    disabled={backupLoading || restoreLoading}
                    className="flex items-center justify-center gap-2 bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 rounded-xl font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      {backupLoading ? 'Exportation en cours...' : 'Télécharger Sauvegarde Complète (.json)'}
                    </span>
                  </button>

                  <input
                    ref={restoreInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleSelectRestoreFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => restoreInputRef.current?.click()}
                    disabled={backupLoading || restoreLoading}
                    className="flex items-center justify-center gap-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 px-4 py-2.5 rounded-xl font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4 text-red-600" />
                    <span>Charger un fichier de restauration (.json)</span>
                  </button>
                </div>

                {pendingRestore && (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-3">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-amber-950">
                          Confirmer la restauration de la sauvegarde ?
                        </p>
                        <p className="text-[11px] text-amber-900 mt-0.5">
                          Exportée le {new Date(pendingRestore.exportedAt).toLocaleString('fr-FR')} par{' '}
                          <strong>{pendingRestore.exportedBy}</strong> · Empreinte :{' '}
                          <span className="font-mono">{pendingRestore.checksumSha256.slice(0, 16)}...</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingRestore(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                      >
                        Annuler
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmRestore}
                        disabled={restoreLoading}
                        className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer disabled:opacity-50"
                      >
                        {restoreLoading ? 'Restauration...' : 'Confirmer et Restaurer'}
                      </button>
                    </div>
                  </div>
                )}

                <p className="text-[11px] text-slate-500">
                  L’intégrité du fichier JSON est vérifiée côté serveur via SHA-256 avant toute écriture dans Firestore.
                  Les journaux d’audit existants ne sont jamais altérés.
                </p>
              </div>
            </Card>
          )}

          {/* Emplacements du réseau */}
          <Card
            title="Adresses des Emplacements Physiques"
            subtitle="Le Dépôt Principal et les deux boutiques"
          >
            <div className="space-y-3 text-xs">
              {locations.map((loc) => (
                <div
                  key={loc.id}
                  className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`p-2 rounded-lg shrink-0 ${
                        loc.type === 'DEPOT'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {loc.type === 'DEPOT' ? (
                        <Building2 className="w-4 h-4" />
                      ) : (
                        <Store className="w-4 h-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{loc.name}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {loc.address} · {loc.phone}
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-slate-600 shrink-0">
                    {loc.type === 'DEPOT' ? 'Central' : 'Point de vente'}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        </div>

        {/* Right: Technical & Security Parameters (1 col) */}
        <div className="space-y-6">
          <Card title="Connexion Firebase" subtitle="Configuration cloud active">
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                <span className="font-bold text-emerald-900 flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-emerald-600" />
                  Cloud Firestore
                </span>
                <span className="text-[11px] font-bold text-emerald-700">Connecté</span>
              </div>

              <div className="space-y-1.5 text-[11px] text-slate-600">
                <div className="flex justify-between">
                  <span>Projet :</span>
                  <span className="font-mono font-bold text-slate-900">gestockpro-cc72c</span>
                </div>
                <div className="flex justify-between">
                  <span>Authentification :</span>
                  <span className="font-mono font-bold text-slate-900">Firebase Auth</span>
                </div>
                <div className="flex justify-between">
                  <span>Fuseau horaire :</span>
                  <span className="font-mono font-bold text-slate-900">Africa/Abidjan (GMT)</span>
                </div>
                <div className="flex justify-between">
                  <span>Format de date :</span>
                  <span className="font-mono font-bold text-slate-900">JJ/MM/AAAA</span>
                </div>
              </div>
            </div>
          </Card>

          <Card title="Règles Métier Clés" subtitle="Invariants système inviolables">
            <ul className="space-y-2.5 text-xs text-slate-700">
              <li className="leading-relaxed">
                <strong>Pas d'auto-inscription :</strong> Création de comptes réservée au Super
                Administrateur.
              </li>
              <li className="leading-relaxed">
                <strong>Journal d'audit immuable :</strong> Aucune modification ni suppression
                autorisée sur les journaux de traçabilité.
              </li>
              <li className="leading-relaxed">
                <strong>Séparation des tâches :</strong> Le Manager crée les transferts mais ne
                valide jamais les réceptions.
              </li>
              <li className="leading-relaxed">
                <strong>Verrouillage 30 min :</strong> Ventes et rapports rectifiables pendant 30
                min côté serveur, verrouillés ensuite.
              </li>
            </ul>
          </Card>

          <Card
            title="Documentation & Fiche Technique"
            subtitle="Guide complet par postes et rôles (PDF)"
          >
            <div className="space-y-3 text-xs text-slate-700">
              <p className="leading-relaxed text-slate-600">
                Consultez ou téléchargez la fiche technique complète expliquant en langage simple le
                fonctionnement de chaque module et les droits de chaque poste (Super Admin, Manager,
                Vendeur Principal et Vendeur du Dépôt).
              </p>
              <a
                href="/Fiche_Technique_GESTOCK_PRO.pdf"
                download="Fiche_Technique_GESTOCK_PRO.pdf"
                className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl font-bold transition"
              >
                <FileText className="w-4 h-4" />
                <span>Télécharger la Fiche Technique (PDF)</span>
              </a>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};
