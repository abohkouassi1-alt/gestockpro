import React from 'react';
import { Printer, Download, X, ClipboardCheck } from 'lucide-react';
import { InventorySessionModel } from '../types';
import { formatDateTimeAbidjan, formatFCFA } from '../services/firebaseService';
import { exportInventoryReportPdf } from '../utils/exportImport';
import { getTransferLocationName } from '../utils/transferEngine';

interface InventoryReportPrintModalProps {
  session: InventorySessionModel | null;
  onClose: () => void;
}

export const InventoryReportPrintModal: React.FC<InventoryReportPrintModalProps> = ({
  session,
  onClose,
}) => {
  if (!session) return null;

  const handleBrowserPrint = () => {
    document.body.classList.add('printing-a4-inventory');
    const cleanup = () => {
      document.body.classList.remove('printing-a4-inventory');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  const locLabel = session.locationName || getTransferLocationName(session.locationId);
  const itemsChecked = session.totalItemsChecked ?? (session.items?.length || 0);
  const discrepancyCount =
    session.discrepancyItemsCount ?? (session.items || []).filter((it) => it.difference !== 0).length;

  return (
    <div className="fixed inset-0 bg-slate-900/75 backdrop-blur-xs z-50 flex flex-col items-center justify-start overflow-y-auto p-4 sm:p-6">
      <div className="w-full max-w-[210mm] bg-slate-900 text-white px-4 py-3 rounded-xl mb-4 flex flex-wrap items-center justify-between gap-3 border border-slate-700 shadow-lg">
        <div className="flex items-center gap-2.5">
          <ClipboardCheck className="w-4 h-4 text-blue-400" />
          <span className="text-xs font-bold">
            Rapport Officiel d’Inventaire — {session.sessionNumber}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => exportInventoryReportPdf(session)}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Télécharger PDF A4</span>
          </button>
          <button
            type="button"
            onClick={handleBrowserPrint}
            className="px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimer (A4)</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
            aria-label="Fermer le rapport d’inventaire"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        id="a4-inventory-report-printable"
        className="w-full max-w-[210mm] min-h-[265mm] bg-white text-slate-900 border border-slate-300 shadow-xl p-8 sm:p-10 flex flex-col justify-between"
      >
        <div className="space-y-6">
          <div className="flex items-start justify-between border-b-2 border-red-600 pb-5 gap-4">
            <div className="flex items-center gap-3.5">
              <svg
                width="48"
                height="48"
                viewBox="0 0 48 48"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-label="Logo GESTOCK PRO"
                className="shrink-0"
              >
                <rect width="48" height="48" rx="10" fill="#1D4ED8" />
                <rect x="34" y="0" width="14" height="14" rx="3" fill="#DC2626" />
                <path
                  d="M24 13C17.925 13 13 17.925 13 24C13 30.075 17.925 35 24 35C29.4 35 33.88 31.1 34.81 25.95H24V22.2H38.5C38.67 23.02 38.75 23.88 38.75 24.75C38.75 32.62 32.37 39 24 39C15.72 39 9 32.28 9 24C9 15.72 15.72 9 24 9C28.05 9 31.73 10.6 34.42 13.21L31.4 16.22C29.48 14.23 26.88 13 24 13Z"
                  fill="#FFFFFF"
                />
              </svg>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-black tracking-tight text-slate-900">GESTOCK PRO</h1>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-red-600">
                    Audit Stock
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Contrôle d’Inventaire Physique &amp; Rapprochement Multi-Sites
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Abidjan, Côte d’Ivoire · Fuseau : Africa/Abidjan
                </p>
              </div>
            </div>

            <div className="text-right">
              <h2 className="text-sm font-black text-blue-800 uppercase tracking-wide">
                Rapport d’Inventaire Physique
              </h2>
              <p className="font-mono text-sm font-black text-slate-900 mt-1 tabular-nums">
                {session.sessionNumber}
              </p>
              <span className="inline-block mt-1 text-[10px] font-bold px-2.5 py-0.5 rounded border bg-emerald-50 text-emerald-800 border-emerald-300">
                STATUT : VALIDÉ &amp; HISTORISÉ
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Emplacement inventorié :</span>
                <span className="font-bold text-slate-900 text-right">{locLabel}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Date &amp; heure validation :</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatDateTimeAbidjan(session.createdAtMillis || session.validatedAt || Date.now())}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Opérateur responsable :</span>
                <span className="font-bold text-slate-900 text-right">
                  {session.conductedByName}
                  {session.conductedByMatricule ? ` (${session.conductedByMatricule})` : ''}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Articles contrôlés :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {itemsChecked} référence(s)
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Lignes avec écart :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {discrepancyCount} ligne(s) ({session.totalVarianceItems} u.)
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Impact financier net :</span>
                <span
                  className={`font-mono font-black tabular-nums ${
                    session.totalVarianceValue >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {session.totalVarianceValue > 0 ? '+' : ''}
                  {formatFCFA(session.totalVarianceValue)}
                </span>
              </div>
            </div>
          </div>

          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Détail du comptage et justification des écarts
            </h3>
            <table className="w-full border-collapse border border-slate-300 text-[11px]">
              <thead>
                <tr className="bg-blue-700 text-white">
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Référence</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Désignation</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Théorique</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Physique</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Écart</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Impact FCFA</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Justification</th>
                </tr>
              </thead>
              <tbody>
                {(session.items || []).map((item, idx) => (
                  <tr key={`${item.productId}_${idx}`} className="even:bg-slate-50">
                    <td className="border border-slate-300 px-2.5 py-1.5 font-mono font-semibold text-blue-800 tabular-nums">
                      {item.productReference}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-900">
                      {item.productName}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono tabular-nums">
                      {item.theoreticalStock}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold tabular-nums">
                      {item.physicalStock}
                    </td>
                    <td
                      className={`border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold tabular-nums ${
                        item.difference > 0
                          ? 'text-emerald-700'
                          : item.difference < 0
                          ? 'text-red-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {item.difference > 0 ? `+${item.difference}` : item.difference}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono tabular-nums">
                      {item.difference === 0
                        ? '0 FCFA'
                        : `${item.totalVarianceValue > 0 ? '+' : ''}${formatFCFA(item.totalVarianceValue)}`}
                    </td>
                    <td className="border border-slate-300 px-2.5 py-1.5 text-slate-600">
                      {item.difference === 0 ? 'Conforme' : item.reason || 'Ajusté'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 text-xs">
            <p className="font-bold text-slate-800">Observations de session :</p>
            <p className="text-slate-700 mt-1">
              {session.notes || 'Session validée avec traçabilité complète des écarts et mouvements d’ajustement.'}
            </p>
          </div>
        </div>

        <div className="pt-8 mt-8 border-t border-slate-200 grid grid-cols-2 gap-8 text-xs">
          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Visa Responsable du Comptage</p>
              <p className="text-[11px] text-slate-500">
                {session.conductedByName}
                {session.conductedByMatricule ? ` · ${session.conductedByMatricule}` : ''}
              </p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>

          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Visa Direction / Contrôle Interne</p>
              <p className="text-[11px] text-slate-500">Approbation des écarts et ajustements</p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>
        </div>
      </div>
    </div>
  );
};
