import React from 'react';
import { Printer, Download, X, FileText } from 'lucide-react';
import { TransferModel } from '../types';
import { formatDateTimeAbidjan } from '../services/firebaseService';
import { exportTransferReceiptPdf } from '../utils/exportImport';
import {
  getTransferLocationName,
  getTransferStatusDisplayLabel,
  isTransferCompletedStatus,
} from '../utils/transferEngine';

interface TransferReceiptPrintModalProps {
  transfer: TransferModel | null;
  onClose: () => void;
}

export const TransferReceiptPrintModal: React.FC<TransferReceiptPrintModalProps> = ({
  transfer,
  onClose,
}) => {
  if (!transfer) return null;

  const handleBrowserPrint = () => {
    document.body.classList.add('printing-a4-transfer');
    const cleanup = () => {
      document.body.classList.remove('printing-a4-transfer');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  const sourceLabel = transfer.sourceLocationName || getTransferLocationName(transfer.sourceLocationId);
  const destLabel = transfer.destinationLocationName || getTransferLocationName(transfer.destinationLocationId);
  const statusLabel = getTransferStatusDisplayLabel(transfer.status);
  const isCompleted = isTransferCompletedStatus(transfer.status);
  const totalReceived =
    transfer.totalReceivedCount !== undefined
      ? transfer.totalReceivedCount
      : transfer.status === 'REJETE'
      ? 0
      : transfer.totalItemsCount;

  return (
    <div className="fixed inset-0 bg-slate-900/75 backdrop-blur-xs z-50 flex flex-col items-center justify-start overflow-y-auto p-4 sm:p-6">
      {/* Barre d'actions */}
      <div className="w-full max-w-[210mm] bg-slate-900 text-white px-4 py-3 rounded-xl mb-4 flex flex-wrap items-center justify-between gap-3 border border-slate-700 shadow-lg">
        <div className="flex items-center gap-2.5">
          <FileText className="w-4 h-4 text-blue-400" />
          <span className="text-xs font-bold">
            Reçu Officiel de Transfert — {transfer.transferNumber}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => exportTransferReceiptPdf(transfer)}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Télécharger PDF A4</span>
          </button>
          <button
            type="button"
            onClick={handleBrowserPrint}
            className="px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Imprimer (A4)</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition cursor-pointer"
            aria-label="Fermer le reçu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Feuille A4 Imprimable */}
      <div
        id="a4-transfer-receipt-printable"
        className="w-full max-w-[210mm] min-h-[265mm] bg-white text-slate-900 border border-slate-300 shadow-xl p-8 sm:p-10 flex flex-col justify-between"
      >
        <div className="space-y-6">
          {/* En-tête entreprise */}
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
                    Logistique
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Gestion Commerciale, Stock &amp; Transferts Multi-Sites
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Abidjan, Côte d’Ivoire · Fuseau : Africa/Abidjan
                </p>
              </div>
            </div>

            <div className="text-right">
              <h2 className="text-sm font-black text-blue-800 uppercase tracking-wide">
                Reçu de Transfert Inter-Sites
              </h2>
              <p className="font-mono text-sm font-black text-slate-900 mt-1 tabular-nums">
                {transfer.transferNumber}
              </p>
              <span
                className={`inline-block mt-1 text-[10px] font-bold px-2.5 py-0.5 rounded border ${
                  isCompleted
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                    : transfer.status === 'REJETE'
                    ? 'bg-red-50 text-red-800 border-red-300'
                    : 'bg-amber-50 text-amber-800 border-amber-300'
                }`}
              >
                STATUT : {statusLabel}
              </span>
            </div>
          </div>

          {/* Bloc métadonnées complet */}
          <div className="grid grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Dépôt émetteur :</span>
                <span className="font-bold text-slate-900 text-right">{sourceLabel}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Boutique destinataire :</span>
                <span className="font-bold text-slate-900 text-right">{destLabel}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Manager émetteur :</span>
                <span className="font-bold text-slate-900 text-right">
                  {transfer.createdByName}
                  {transfer.createdByMatricule ? ` (${transfer.createdByMatricule})` : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Vendeur réceptionnaire :</span>
                <span className="font-bold text-slate-900 text-right">
                  {transfer.validatedByName
                    ? `${transfer.validatedByName}${transfer.validatedByMatricule ? ` (${transfer.validatedByMatricule})` : ''}`
                    : 'En attente de réception'}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Date &amp; heure émission :</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatDateTimeAbidjan(transfer.createdAtMillis || transfer.createdAt)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Date &amp; heure réception :</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {transfer.validatedAtMillis || transfer.validatedAt
                    ? formatDateTimeAbidjan(transfer.validatedAtMillis || transfer.validatedAt!)
                    : 'Non réceptionné'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Quantité totale envoyée :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {transfer.totalItemsCount} unité(s)
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Quantité totale reçue :</span>
                <span className="font-mono font-black text-blue-800 tabular-nums">
                  {totalReceived} unité(s)
                </span>
              </div>
            </div>
          </div>

          {/* Tableau détaillé des articles */}
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Détails des articles transférés
            </h3>
            <table className="w-full border-collapse border border-slate-300 text-[11px]">
              <thead>
                <tr className="bg-blue-700 text-white">
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Référence</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Article</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Caractéristiques</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Qté Envoyée</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Qté Reçue</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Observations / Écart</th>
                </tr>
              </thead>
              <tbody>
                {(transfer.items || []).map((item, idx) => {
                  const sent = Number(item.quantity || 0);
                  const rec =
                    item.receivedQuantity !== undefined
                      ? Number(item.receivedQuantity)
                      : transfer.status === 'REJETE'
                      ? 0
                      : sent;
                  const diff = sent - rec;

                  return (
                    <tr key={`${item.productId}_${idx}`} className="even:bg-slate-50">
                      <td className="border border-slate-300 px-2.5 py-1.5 font-mono font-semibold text-blue-800 tabular-nums">
                        {item.productReference}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-900">
                        {item.productName}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-slate-600">
                        {item.characteristics || '-'}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold tabular-nums">
                        {sent} {item.unit || ''}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold tabular-nums text-slate-900">
                        {rec} {item.unit || ''}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-slate-600">
                        {diff > 0 ? (
                          <span className="text-red-700 font-semibold">
                            Manquant : {diff}
                            {item.returnedQuantity ? ` (Retourné dépôt : ${item.returnedQuantity})` : ''}
                            {item.itemObservation ? ` · ${item.itemObservation}` : ''}
                          </span>
                        ) : (
                          item.itemObservation || 'Conforme'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 font-bold">
                  <td colSpan={3} className="border border-slate-300 px-2.5 py-2 text-right">
                    TOTAUX DU TRANSFERT
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-right font-mono tabular-nums">
                    {transfer.totalItemsCount}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-right font-mono text-blue-800 tabular-nums">
                    {totalReceived}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-slate-600">
                    {transfer.hasDiscrepancy ? 'Avec écart constaté' : 'Livraison conforme'}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Bloc Observations */}
          <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 text-xs space-y-1.5">
            <p className="font-bold text-slate-800">Observations et traçabilité :</p>
            <p className="text-slate-700">
              <span className="font-semibold">Observation à l’expédition (Manager) :</span>{' '}
              {transfer.notes || 'Aucune observation particulière'}
            </p>
            {(transfer.receptionComment || transfer.rejectionReason) && (
              <p className="text-slate-700">
                <span className="font-semibold">
                  {transfer.status === 'REJETE' ? 'Motif du rejet (Boutique) :' : 'Observation à la réception (Boutique) :'}
                </span>{' '}
                {transfer.receptionComment || transfer.rejectionReason}
              </p>
            )}
            {transfer.reconciliationNotes && (
              <p className="text-slate-700">
                <span className="font-semibold">Rapprochement physique ({transfer.reconciledByName}) :</span>{' '}
                {transfer.reconciliationNotes}
              </p>
            )}
          </div>
        </div>

        {/* Zone de signatures */}
        <div className="pt-8 mt-8 border-t border-slate-200 grid grid-cols-2 gap-8 text-xs">
          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Signature du Manager Dépôt</p>
              <p className="text-[11px] text-slate-500">
                {transfer.createdByName}
                {transfer.createdByMatricule ? ` · ${transfer.createdByMatricule}` : ''}
              </p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>

          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Signature du Vendeur Réceptionnaire</p>
              <p className="text-[11px] text-slate-500">
                {transfer.validatedByName
                  ? `${transfer.validatedByName}${transfer.validatedByMatricule ? ` · ${transfer.validatedByMatricule}` : ''}`
                  : 'En attente de validation boutique'}
              </p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>
        </div>
      </div>
    </div>
  );
};
