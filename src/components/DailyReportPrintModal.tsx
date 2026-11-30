import React from 'react';
import { Printer, Download, X, FileText } from 'lucide-react';
import { SalesReportModel } from '../types';
import { formatFCFA, formatDateTimeAbidjan } from '../services/firebaseService';
import { exportDailyReportA4Pdf } from '../utils/exportImport';

interface DailyReportPrintModalProps {
  report: SalesReportModel | null;
  onClose: () => void;
}

export const DailyReportPrintModal: React.FC<DailyReportPrintModalProps> = ({
  report,
  onClose,
}) => {
  if (!report) return null;

  const handleBrowserPrint = () => {
    document.body.classList.add('printing-a4-report');
    const cleanup = () => {
      document.body.classList.remove('printing-a4-report');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  };

  const detailedLines = (report.salesSnapshot || []).flatMap((sale) =>
    (sale.items || []).map((item, idx) => ({
      key: `${sale.saleId}_${idx}`,
      invoiceNumber: sale.invoiceNumber,
      time: new Date(sale.createdAtMillis).toLocaleTimeString('fr-FR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Africa/Abidjan',
      }),
      paymentMethod: sale.paymentMethod,
      productReference: item.productReference,
      productName: item.productName,
      characteristics: item.characteristics || '-',
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      total: item.total,
    }))
  );

  return (
    <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs z-50 flex flex-col items-center justify-start overflow-y-auto p-4 sm:p-6">
      {/* Action Bar (hidden during print) */}
      <div className="w-full max-w-[210mm] bg-slate-900 text-white px-4 py-3 rounded-xl mb-4 flex flex-wrap items-center justify-between gap-3 border border-slate-700 shadow-lg">
        <div className="flex items-center gap-2.5">
          <FileText className="w-4 h-4 text-blue-400" />
          <span className="text-xs font-bold">
            Aperçu Format A4 — {report.reference}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => exportDailyReportA4Pdf(report)}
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
            aria-label="Fermer l’aperçu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Printable A4 Sheet */}
      <div
        id="a4-daily-report-printable"
        className="w-full max-w-[210mm] min-h-[270mm] bg-white text-slate-900 border border-slate-300 shadow-xl p-8 sm:p-10 flex flex-col justify-between"
      >
        <div className="space-y-6">
          {/* Header with Company Logo */}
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
                  <h1 className="text-xl font-black tracking-tight text-slate-900">
                    GESTOCK PRO
                  </h1>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-red-600">
                    Officiel
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Gestion Commerciale, Stock & Trésorerie Multi-Sites
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Abidjan, Côte d’Ivoire · Devise : FCFA · Fuseau : Africa/Abidjan
                </p>
              </div>
            </div>

            <div className="text-right">
              <h2 className="text-sm font-black text-blue-800 uppercase tracking-wide">
                Rapport Journalier des Ventes
              </h2>
              <p className="font-mono text-xs font-bold text-slate-900 mt-1 tabular-nums">
                {report.reference}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Établi le {formatDateTimeAbidjan(report.createdAtMillis)}
              </p>
            </div>
          </div>

          {/* Deleted notice if soft deleted */}
          {report.isDeleted && (
            <div className="border border-red-300 bg-red-50 px-4 py-2.5 rounded-lg text-xs text-red-900">
              <span className="font-bold">Document supprimé logiquement :</span> annulé par{' '}
              {report.deletedBy} le{' '}
              {report.deletedAt ? formatDateTimeAbidjan(report.deletedAt) : '-'} — Motif :{' '}
              {report.deletionReason}
            </div>
          )}

          {/* Metadata Grid */}
          <div className="grid grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Boutique / Emplacement :</span>
                <span className="font-bold text-slate-900 text-right">
                  {report.locationName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Date des ventes :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {report.reportDate}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Vendeur responsable :</span>
                <span className="font-bold text-slate-900 text-right">
                  {report.sellerName}{' '}
                  {report.sellerMatricule ? `(${report.sellerMatricule})` : ''}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Nombre de ventes :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {report.totalSalesCount}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Total articles vendus :</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  {report.totalItemsQuantity} unité(s)
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Total Général :</span>
                <span className="font-mono font-black text-blue-800 tabular-nums">
                  {formatFCFA(report.totalGeneral)}
                </span>
              </div>
            </div>
          </div>

          {/* Detailed Sales Table */}
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Détails des ventes et articles vendus
            </h3>
            <table className="w-full border-collapse border border-slate-300 text-[11px]">
              <thead>
                <tr className="bg-blue-700 text-white">
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Réf. Vente</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Réf. Article</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Désignation</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-left">Caractéristiques</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Qté</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Prix Unitaire</th>
                  <th className="border border-blue-800 px-2.5 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {detailedLines.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="border border-slate-300 px-3 py-6 text-center text-slate-500"
                    >
                      Aucune vente enregistrée pour cette journée.
                    </td>
                  </tr>
                ) : (
                  detailedLines.map((line) => (
                    <tr key={line.key} className="even:bg-slate-50">
                      <td className="border border-slate-300 px-2.5 py-1.5 font-mono tabular-nums">
                        <div className="font-semibold text-slate-900">{line.invoiceNumber}</div>
                        <div className="text-[10px] text-slate-500">{line.time}</div>
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 font-mono text-slate-700 tabular-nums">
                        {line.productReference}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-900">
                        {line.productName}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-slate-600">
                        {line.characteristics}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold tabular-nums">
                        {line.quantity}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono tabular-nums">
                        {formatFCFA(line.unitPrice)}
                      </td>
                      <td className="border border-slate-300 px-2.5 py-1.5 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatFCFA(line.total)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 font-bold">
                  <td colSpan={4} className="border border-slate-300 px-2.5 py-2 text-right">
                    TOTAUX DE LA JOURNÉE
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-right font-mono tabular-nums">
                    {report.totalItemsQuantity}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-right text-slate-500">
                    —
                  </td>
                  <td className="border border-slate-300 px-2.5 py-2 text-right font-mono text-blue-800 text-xs tabular-nums">
                    {formatFCFA(report.totalGeneral)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Financial & Cash Summary */}
          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="border border-slate-300 rounded-lg p-3.5 space-y-1">
              <p className="font-bold text-slate-800 mb-1.5">Ventilation des règlements</p>
              <div className="flex justify-between">
                <span className="text-slate-600">Espèces :</span>
                <span className="font-mono font-semibold tabular-nums">{formatFCFA(report.cashTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Wave :</span>
                <span className="font-mono font-semibold tabular-nums">{formatFCFA(report.waveTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Orange Money / MTN MoMo :</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatFCFA(report.orangeTotal + report.mtnTotal)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Virement / Autre :</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatFCFA(report.bankTransferTotal)}
                </span>
              </div>
            </div>

            <div className="border border-slate-300 rounded-lg p-3.5 space-y-1">
              <p className="font-bold text-slate-800 mb-1.5">Contrôle de caisse</p>
              <div className="flex justify-between">
                <span className="text-slate-600">Fond de caisse initial :</span>
                <span className="font-mono font-semibold tabular-nums">{formatFCFA(report.openingCash)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Espèces physiques comptées :</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatFCFA(report.closingCashCounted)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Écart de caisse :</span>
                <span className="font-mono font-bold tabular-nums">
                  {report.cashVariance > 0
                    ? `+${formatFCFA(report.cashVariance)}`
                    : formatFCFA(report.cashVariance)}
                </span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-200 font-black text-blue-800">
                <span>TOTAL GÉNÉRAL :</span>
                <span className="font-mono tabular-nums">{formatFCFA(report.totalGeneral)}</span>
              </div>
            </div>
          </div>

          {report.notes && (
            <div className="text-xs border border-slate-200 rounded-lg p-3 bg-slate-50">
              <span className="font-bold text-slate-700">Observations : </span>
              <span className="text-slate-700">{report.notes}</span>
            </div>
          )}
        </div>

        {/* Signatures Block */}
        <div className="pt-8 mt-8 border-t border-slate-200 grid grid-cols-2 gap-8 text-xs">
          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Signature du Vendeur</p>
              <p className="text-[11px] text-slate-500">
                {report.sellerName} {report.sellerMatricule ? `· ${report.sellerMatricule}` : ''}
              </p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>

          <div className="border border-slate-300 rounded-lg p-4 h-28 flex flex-col justify-between">
            <div>
              <p className="font-bold text-slate-900">Visa du Manager / Direction</p>
              <p className="text-[11px] text-slate-500">Validation & contrôle de conformité</p>
            </div>
            <p className="text-[10px] text-slate-400">Date et signature :</p>
          </div>
        </div>
      </div>
    </div>
  );
};
