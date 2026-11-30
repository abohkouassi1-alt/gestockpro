import React, { useState } from 'react';
import { ShieldAlert, ExternalLink, Copy, Check, ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';

interface FirebasePermissionAlertProps {
  onRetry: () => void;
}

export const FirebasePermissionAlert: React.FC<FirebasePermissionAlertProps> = ({ onRetry }) => {
  const [copied, setCopied] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const recommendedRules = `// Déployez le fichier complet /firestore.rules du projet :
//   firebase deploy --only firestore:rules
// Vérifiez que :
// 1. match /{document=**} { allow read, write: if false; } est actif en tête.
// 2. Les rôles (super_admin, depot_manager, boutique_lead_seller, depot_seller)
//    et l'isolement par emplacement sont appliqués via users/{uid} + Custom Claims.
// 3. Aucune règle permissive globale n'est publiée en production.`;

  const copyRules = () => {
    navigator.clipboard.writeText(recommendedRules);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleRetry = async () => {
    setRetrying(true);
    await onRetry();
    setTimeout(() => setRetrying(false), 1000);
  };

  return (
    <div className="bg-amber-500 text-slate-950 px-4 py-3 shadow-md border-b border-amber-600/30">
      <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-start md:items-center justify-between gap-3 text-xs">
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="w-5 h-5 text-slate-950 shrink-0 mt-0.5" />
          <div>
            <p className="font-black text-sm text-slate-950">
              Permissions Firebase à autoriser dans votre console (gestockpro-cc72c)
            </p>
            <p className="text-slate-900 mt-0.5">
              Par défaut, Firestore bloque les lectures avec <code>Missing or insufficient permissions</code>. 
              Publiez la règle d'accès dans votre console Firebase pour activer la synchronisation en temps réel.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={copyRules}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg transition flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Règles Copiées !' : '1. Copier la règle'}</span>
          </button>

          <a
            href="https://console.firebase.google.com/project/gestockpro-cc72c/firestore/rules"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-900 font-bold rounded-lg border border-slate-300 transition flex items-center gap-1 cursor-pointer shadow-2xs"
          >
            <span>2. Ouvrir Console Firebase</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>

          <button
            onClick={handleRetry}
            disabled={retrying}
            className="px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-bold rounded-lg transition flex items-center gap-1 cursor-pointer shadow-xs disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
            <span>3. Réessayer</span>
          </button>

          <button
            onClick={() => setShowRules(!showRules)}
            className="p-1.5 text-slate-900 hover:bg-amber-600/30 rounded-lg transition"
            title="Afficher les règles"
          >
            {showRules ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {showRules && (
        <div className="max-w-7xl mx-auto mt-3 p-3 bg-slate-900 text-slate-200 rounded-xl font-mono text-[11px] border border-amber-600/30 animate-in fade-in">
          <p className="text-amber-400 font-bold mb-1">
            Collez ce bloc dans l'onglet "Règles" de votre base Firestore Cloud puis cliquez sur "Publier" :
          </p>
          <pre className="text-emerald-400 bg-slate-950 p-2.5 rounded-lg overflow-x-auto">{recommendedRules}</pre>
        </div>
      )}
    </div>
  );
};
