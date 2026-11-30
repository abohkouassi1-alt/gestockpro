import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  LocationModel,
  ProductModel,
  SaleModel,
  SalesReportModel,
  StockAlertConfigModel,
  StockModel,
  StockMovementModel,
  TransferModel,
  InventorySessionModel,
  ExpenseModel,
} from '../types';
import {
  calculateMinQuantity,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from './stockAlerts';
import {
  getTransferLocationName,
  getTransferStatusDisplayLabel,
} from './transferEngine';
import {
  EXPENSE_CATEGORY_META,
  FinancialAnalyticsResult,
  PAYMENT_METHOD_LABELS,
  formatAbidjanTimeHHmm,
} from './financeEngine';

export interface ParsedExcelArticleRow {
  rowIndex: number;
  name: string;
  category: string;
  characteristics: string;
  unit: string;
  purchasePrice: number;
  sellingPrice: number;
  maxStock: number;
  minStockAlert: number;
  isActive: boolean;
  initialDepotStock: number;
}

export interface ExcelImportParseResult {
  validRows: ParsedExcelArticleRow[];
  errors: { rowIndex: number; message: string }[];
  totalRowsRead: number;
}

function formatPdfNumber(num: number): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
    .format(num)
    .replace(/[\u00A0\u202F]/g, ' ');
}

function formatPdfFCFA(num: number): string {
  return `${formatPdfNumber(num)} FCFA`;
}

function formatAbidjanNow(): string {
  return new Date().toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Abidjan',
  });
}

function formatAbidjanShortDate(isoOrMillis: string | number): string {
  if (!isoOrMillis) return '-';
  const d = new Date(isoOrMillis);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Africa/Abidjan',
  });
}

function getFieldValue(row: Record<string, unknown>, candidates: string[]): unknown {
  const normalizedMap: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    normalizedMap[k.trim().toLowerCase().replace(/[\s_-]+/g, '')] = v;
  }
  for (const candidate of candidates) {
    const normKey = candidate.trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (normKey in normalizedMap && normalizedMap[normKey] !== undefined && normalizedMap[normKey] !== '') {
      return normalizedMap[normKey];
    }
  }
  return undefined;
}

const MAX_EXCEL_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_EXCEL_IMPORT_ROWS = 500;
const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Neutralise les préfixes de formules tableur (=, +, -, @, \t, \r) pour éviter toute injection CSV/Excel.
 */
export function sanitizeSpreadsheetCell(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmedStart = value.replace(/^[\uFEFF\xA0]+/, '');
  if (/^[=+\-@\t\r]/.test(trimmedStart)) {
    return `'${value}`;
  }
  return value;
}

function sanitizeSheetRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map((row) => {
    const cleanRow: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(row)) {
      if (DANGEROUS_OBJECT_KEYS.has(k)) continue;
      cleanRow[k] = sanitizeSpreadsheetCell(v);
    }
    return cleanRow as T;
  });
}

function sanitizeRawImportedRow(row: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(row)) {
    if (DANGEROUS_OBJECT_KEYS.has(k)) continue;
    safe[k] = v;
  }
  return safe;
}

/**
 * Télécharge le modèle Excel prêt à remplir pour l'import d'articles.
 */
export function downloadArticleImportTemplate(alertConfig?: Partial<StockAlertConfigModel>): void {
  const sampleMax = 20;
  const sampleMin = calculateMinQuantity(sampleMax, alertConfig);

  const templateRows = [
    {
      nomART: 'PC Portable Dell Latitude 5440',
      catART: 'Ordinateurs Portables',
      caractART: 'Intel Core i5 13e Gén, 16 Go RAM, SSD 512 Go, 14" FHD',
      unite: 'Pièce',
      prixACHT: 420000,
      prixVENT: 495000,
      qteMax: sampleMax,
      qteMin: sampleMin,
      statut: 'ACTIF',
      stockInitialDepot: 15,
    },
    {
      nomART: 'Switch TP-Link TL-SG108 8 Ports',
      catART: 'Réseaux & Connectique',
      caractART: '8 ports RJ45 Gigabit 10/100/1000 Mbps boîtier métal',
      unite: 'Pièce',
      prixACHT: 18500,
      prixVENT: 24500,
      qteMax: 15,
      qteMin: calculateMinQuantity(15, alertConfig),
      statut: 'ACTIF',
      stockInitialDepot: 12,
    },
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(templateRows));
  ws['!cols'] = [
    { wch: 32 },
    { wch: 24 },
    { wch: 48 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Articles');

  const infoSheet = XLSX.utils.aoa_to_sheet([
    ['GESTOCK PRO — Guide d’importation Excel du matériel informatique'],
    [''],
    ['Colonne', 'Obligatoire', 'Description'],
    ['nomART', 'Oui', 'Désignation de l’article (ex: PC Portable HP ProBook 450 G10)'],
    ['catART', 'Oui', 'Catégorie (ex: Ordinateurs Portables, Imprimantes, Réseaux, Périphériques)'],
    ['caractART', 'Non', 'Caractéristiques techniques (CPU, RAM, SSD, capacité, modèle)'],
    ['unite', 'Non', 'Unité de conditionnement (défaut : Pièce)'],
    ['prixACHT', 'Oui', 'Prix d’achat unitaire en FCFA (>= 0)'],
    ['prixVENT', 'Oui', 'Prix de vente unitaire en FCFA (>= 0)'],
    ['qteMax', 'Oui', 'Seuil maximal en stock (>= 0)'],
    ['qteMin', 'Non', 'Optionnel : calculé automatiquement selon la formule configurée (défaut qteMax - 3) si omis'],
    ['statut', 'Non', 'ACTIF ou INACTIF (défaut : ACTIF)'],
    ['stockInitialDepot', 'Non', 'Stock de départ placé uniquement au Dépôt Principal (>= 0)'],
    [''],
    ['Note', '', 'La référence refART (format ART-000001) est générée automatiquement par le serveur.'],
  ]);
  infoSheet['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, infoSheet, 'Instructions');

  XLSX.writeFile(wb, 'GESTOCK_Modele_Import_Articles.xlsx');
}

/**
 * Analyse un buffer Excel (.xlsx / .xls / .csv) et valide chaque ligne d'article.
 */
export function parseArticlesExcelBuffer(
  buffer: ArrayBuffer,
  alertConfig?: Partial<StockAlertConfigModel>
): ExcelImportParseResult {
  if (!buffer || buffer.byteLength === 0) {
    return { validRows: [], errors: [{ rowIndex: 1, message: 'Le fichier importé est vide.' }], totalRowsRead: 0 };
  }
  if (buffer.byteLength > MAX_EXCEL_IMPORT_BYTES) {
    return {
      validRows: [],
      errors: [{ rowIndex: 1, message: 'Fichier trop volumineux (limite maximale : 5 Mo).' }],
      totalRowsRead: 0,
    };
  }

  const wb = XLSX.read(buffer, { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    return { validRows: [], errors: [{ rowIndex: 1, message: 'Le fichier Excel est vide.' }], totalRowsRead: 0 };
  }

  const sheet = wb.Sheets[firstSheetName];
  const rawRowsAll = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  if (rawRowsAll.length > MAX_EXCEL_IMPORT_ROWS) {
    return {
      validRows: [],
      errors: [
        {
          rowIndex: 1,
          message: `Trop de lignes dans le fichier (${rawRowsAll.length}). Limite autorisée par import : ${MAX_EXCEL_IMPORT_ROWS} articles.`,
        },
      ],
      totalRowsRead: rawRowsAll.length,
    };
  }
  const rawRows = rawRowsAll.map(sanitizeRawImportedRow);

  const validRows: ParsedExcelArticleRow[] = [];
  const errors: { rowIndex: number; message: string }[] = [];

  rawRows.forEach((raw, idx) => {
    const excelRow = idx + 2; // +1 header, +1 1-indexed
    const nameVal = getFieldValue(raw, ['nomART', 'nom', 'designation', 'désignation', 'article', 'name']);
    const catVal = getFieldValue(raw, ['catART', 'categorie', 'catégorie', 'category']);
    const caractVal = getFieldValue(raw, ['caractART', 'caracteristiques', 'caractéristiques', 'description', 'characteristics']);
    const unitVal = getFieldValue(raw, ['unite', 'unité', 'unit', 'conditionnement']);
    const prixAchtVal = getFieldValue(raw, ['prixACHT', 'prixachat', 'purchasePrice', 'pamp']);
    const prixVentVal = getFieldValue(raw, ['prixVENT', 'prixvente', 'sellingPrice', 'prix']);
    const qteMaxVal = getFieldValue(raw, ['qteMax', 'quantitemax', 'maxStock', 'stockmax']);
    const qteMinVal = getFieldValue(raw, ['qteMin', 'quantitemin', 'minStock', 'minStockAlert', 'seuilmin']);
    const statutVal = getFieldValue(raw, ['statut', 'status', 'actif', 'isActive']);
    const initStockVal = getFieldValue(raw, ['stockInitialDepot', 'stockDepot', 'initialDepotStock', 'stockInitial']);

    const name = String(nameVal || '').trim();
    const category = String(catVal || '').trim();
    const characteristics = String(caractVal || '').trim();
    const unit = String(unitVal || 'Pièce').trim() || 'Pièce';

    if (!name && !category) {
      return; // Skip empty trailing row
    }

    if (name.length < 2) {
      errors.push({ rowIndex: excelRow, message: 'nomART manquant ou trop court (min 2 caractères).' });
      return;
    }
    if (category.length < 2) {
      errors.push({ rowIndex: excelRow, message: `Article "${name}" : catART manquant.` });
      return;
    }

    const purchasePrice = Number(prixAchtVal ?? 0);
    const sellingPrice = Number(prixVentVal ?? 0);
    if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
      errors.push({ rowIndex: excelRow, message: `Article "${name}" : prixACHT invalide.` });
      return;
    }
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
      errors.push({ rowIndex: excelRow, message: `Article "${name}" : prixVENT invalide.` });
      return;
    }

    const maxStock = qteMaxVal !== undefined ? Math.floor(Number(qteMaxVal)) : 10;
    if (!Number.isFinite(maxStock) || maxStock < 0) {
      errors.push({ rowIndex: excelRow, message: `Article "${name}" : qteMax doit être >= 0.` });
      return;
    }

    let minStockAlert: number;
    if (qteMinVal !== undefined && qteMinVal !== '') {
      const parsedMin = Math.floor(Number(qteMinVal));
      if (!Number.isFinite(parsedMin) || parsedMin < 0 || parsedMin > maxStock) {
        errors.push({
          rowIndex: excelRow,
          message: `Article "${name}" : qteMin doit être compris entre 0 et qteMax (${maxStock}).`,
        });
        return;
      }
      minStockAlert = parsedMin;
    } else {
      minStockAlert = calculateMinQuantity(maxStock, alertConfig);
    }

    const initialDepotStock = initStockVal !== undefined ? Math.max(0, Math.floor(Number(initStockVal) || 0)) : 0;

    const statusStr = String(statutVal ?? 'ACTIF').trim().toUpperCase();
    const isActive = !['INACTIF', 'FALSE', '0', 'NON', 'DESACTIVE', 'DÉSACTIVÉ'].includes(statusStr);

    validRows.push({
      rowIndex: excelRow,
      name,
      category,
      characteristics,
      unit,
      purchasePrice: Math.round(purchasePrice),
      sellingPrice: Math.round(sellingPrice),
      maxStock,
      minStockAlert,
      isActive,
      initialDepotStock,
    });
  });

  return { validRows, errors, totalRowsRead: rawRows.length };
}

export async function parseArticlesExcelFile(
  file: File,
  alertConfig?: Partial<StockAlertConfigModel>
): Promise<ExcelImportParseResult> {
  const buffer = await file.arrayBuffer();
  return parseArticlesExcelBuffer(buffer, alertConfig);
}

/**
 * Exporte la liste des articles vers Excel (.xlsx).
 */
export function exportArticlesToExcel(
  products: ProductModel[],
  stocks: StockModel[],
  alertConfig?: Partial<StockAlertConfigModel>
): void {
  const rows = products.map((p) => {
    const { qteMin, qteMax } = getEffectiveThresholds(p, alertConfig);
    const depot = stocks.find((s) => s.productId === p.id && s.locationId === 'depot_principal');
    const b1 = stocks.find((s) => s.productId === p.id && s.locationId === 'boutique_1');
    const b2 = stocks.find((s) => s.productId === p.id && s.locationId === 'boutique_2');
    const total = (depot?.currentStock || 0) + (b1?.currentStock || 0) + (b2?.currentStock || 0);

    return {
      refART: p.reference,
      nomART: p.name,
      caractART: p.characteristics || '',
      catART: p.category,
      Unite: p.unit,
      prixACHT_FCFA: p.purchasePrice,
      prixVENT_FCFA: p.sellingPrice,
      Marge_FCFA: p.sellingPrice - p.purchasePrice,
      qteMin,
      qteMax,
      Statut: p.isActive ? 'ACTIF' : 'INACTIF',
      DateCreation: formatAbidjanShortDate(p.createdAt),
      Stock_Depot: depot ? depot.currentStock : 'Non affecté',
      Stock_Boutique_1: b1 ? b1.currentStock : 'Non présent',
      Stock_Boutique_2: b2 ? b2.currentStock : 'Non présent',
      Stock_Total_Reseau: total,
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(rows));
  XLSX.utils.book_append_sheet(wb, ws, 'Catalogue_Articles');
  XLSX.writeFile(wb, `GESTOCK_Articles_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Exporte l'état des stocks (par site ou consolidé) vers Excel (.xlsx).
 */
export function exportStocksToExcel(
  products: ProductModel[],
  stocks: StockModel[],
  locations: LocationModel[],
  alertConfig: Partial<StockAlertConfigModel>,
  scopeLabel = 'Tous_Emplacements'
): void {
  const rows: Record<string, unknown>[] = [];

  for (const prod of products) {
    const { qteMin, qteMax } = getEffectiveThresholds(prod, alertConfig);
    for (const loc of locations) {
      const st = stocks.find((s) => s.productId === prod.id && s.locationId === loc.id);
      const evalStatus = evaluateLocationStockStatus(st ? st.currentStock : null, qteMin, qteMax, alertConfig);
      rows.push({
        Emplacement: loc.name,
        refART: prod.reference,
        nomART: prod.name,
        catART: prod.category,
        Presence: st ? 'Présent' : 'Non présent',
        StockPhysique: st ? st.currentStock : 0,
        Reserve: st ? st.reservedStock : 0,
        Disponible: st ? st.availableStock : 0,
        qteMin,
        qteMax,
        EtatAlerte: evalStatus.label,
        ValeurAchat_FCFA: st ? st.currentStock * prod.purchasePrice : 0,
        ValeurVente_FCFA: st ? st.currentStock * prod.sellingPrice : 0,
      });
    }
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(rows));
  XLSX.utils.book_append_sheet(wb, ws, 'Stocks_MultiSites');
  XLSX.writeFile(wb, `GESTOCK_Stocks_${scopeLabel}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Exporte l'historique des mouvements de stock vers Excel (.xlsx).
 */
export function exportMovementsToExcel(
  movements: StockMovementModel[],
  locations: LocationModel[]
): void {
  const rows = movements.map((m) => {
    const locName = locations.find((l) => l.id === m.locationId)?.name || m.locationId;
    return {
      Date_Abidjan: formatAbidjanShortDate(m.createdAtMillis || m.createdAt),
      TypeMouvement: m.movementType,
      Emplacement: locName,
      refART: m.productReference || '-',
      Article: m.productName,
      QuantiteVar: m.quantity,
      StockAvant: m.previousStock,
      StockApres: m.newStock,
      DocumentRef: m.referenceDocumentId,
      Operateur: m.operatorName,
      Motif_Justification: m.reason,
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(rows));
  XLSX.utils.book_append_sheet(wb, ws, 'Mouvements_Stock');
  XLSX.writeFile(wb, `GESTOCK_Mouvements_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function addPdfHeader(doc: jsPDF, title: string, subtitle: string) {
  doc.setFillColor(15, 23, 42); // Slate 900
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 24, 'F');
  doc.setFillColor(220, 38, 38); // Red accent
  doc.rect(0, 24, doc.internal.pageSize.getWidth(), 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('GESTOCK PRO', 14, 11);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(title, 14, 18);

  doc.setFontSize(8);
  doc.text(
    `Édité le ${formatAbidjanNow()} (Africa/Abidjan)`,
    doc.internal.pageSize.getWidth() - 14,
    11,
    { align: 'right' }
  );
  doc.text(subtitle, doc.internal.pageSize.getWidth() - 14, 18, { align: 'right' });
}

/**
 * Exporte la liste des articles au format PDF.
 */
export function exportArticlesToPdf(
  products: ProductModel[],
  stocks: StockModel[],
  alertConfig?: Partial<StockAlertConfigModel>
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  addPdfHeader(doc, 'Catalogue Central des Articles', `${products.length} références`);

  const body = products.map((p) => {
    const { qteMin, qteMax } = getEffectiveThresholds(p, alertConfig);
    const total = stocks
      .filter((s) => s.productId === p.id)
      .reduce((sum, s) => sum + s.currentStock, 0);

    return [
      p.reference,
      p.name,
      p.category,
      p.characteristics || '-',
      formatPdfFCFA(p.purchasePrice),
      formatPdfFCFA(p.sellingPrice),
      `${qteMin} / ${qteMax}`,
      `${formatPdfNumber(total)} ${p.unit}`,
      p.isActive ? 'Actif' : 'Inactif',
      formatAbidjanShortDate(p.createdAt),
    ];
  });

  autoTable(doc, {
    startY: 30,
    head: [[
      'Réf. (refART)',
      'Désignation (nomART)',
      'Catégorie',
      'Caractéristiques',
      'Prix Achat',
      'Prix Vente',
      'Min / Max',
      'Stock Total',
      'Statut',
      'Créé le',
    ]],
    body,
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`GESTOCK_Catalogue_Articles_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Exporte l'état des stocks multi-sites (avec alertes) au format PDF.
 */
export function exportStocksToPdf(
  products: ProductModel[],
  stocks: StockModel[],
  locations: LocationModel[],
  alertConfig: Partial<StockAlertConfigModel>,
  scopeLabel = 'Réseau Complet'
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  addPdfHeader(doc, `État des Stocks & Alertes — ${scopeLabel}`, `${locations.length} emplacement(s)`);

  const body: string[][] = [];
  for (const prod of products) {
    const { qteMin, qteMax } = getEffectiveThresholds(prod, alertConfig);
    for (const loc of locations) {
      const st = stocks.find((s) => s.productId === prod.id && s.locationId === loc.id);
      const evalStatus = evaluateLocationStockStatus(st ? st.currentStock : null, qteMin, qteMax, alertConfig);
      body.push([
        loc.name,
        prod.reference,
        prod.name,
        st ? formatPdfNumber(st.currentStock) : 'Non présent',
        st ? formatPdfNumber(st.availableStock) : '-',
        `${qteMin} / ${qteMax}`,
        evalStatus.label,
        st ? formatPdfFCFA(st.currentStock * prod.sellingPrice) : '0 FCFA',
      ]);
    }
  }

  autoTable(doc, {
    startY: 30,
    head: [[
      'Emplacement',
      'Réf.',
      'Article',
      'Physique',
      'Disponible',
      'Min / Max',
      'État Alerte',
      'Valeur Vente',
    ]],
    body,
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`GESTOCK_Stocks_${scopeLabel.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Exporte les mouvements de stock historisés au format PDF.
 */
export function exportMovementsToPdf(
  movements: StockMovementModel[],
  locations: LocationModel[]
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  addPdfHeader(doc, 'Journal des Mouvements de Stock', `${movements.length} mouvements`);

  const body = movements.map((m) => {
    const locName = locations.find((l) => l.id === m.locationId)?.name || m.locationId;
    return [
      formatAbidjanShortDate(m.createdAtMillis || m.createdAt),
      m.movementType,
      locName,
      m.productName,
      m.quantity > 0 ? `+${m.quantity}` : String(m.quantity),
      `${m.previousStock} -> ${m.newStock}`,
      m.operatorName,
      m.reason,
    ];
  });

  autoTable(doc, {
    startY: 30,
    head: [[
      'Date',
      'Type',
      'Emplacement',
      'Article',
      'Variation',
      'Avant -> Après',
      'Opérateur',
      'Motif / Justification',
    ]],
    body,
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [185, 28, 28], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`GESTOCK_Mouvements_Stock_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Exporte un rapport journalier officiel au format A4 Portrait avec logo, boutique, date, vendeur,
 * détails complets des ventes, quantités, prix unitaires, total général et zone de signatures.
 */
export function exportDailyReportA4Pdf(report: SalesReportModel): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Bandeau entête bleu/rouge/blanc GESTOCK PRO
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(0, 28, pageWidth, 1.8, 'F');

  // Logo vectoriel GESTOCK PRO (carré bleu + accent rouge + G blanc)
  doc.setFillColor(29, 78, 216);
  doc.roundedRect(14, 6, 15, 15, 2.5, 2.5, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(25, 6, 4, 4, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('G', 21.5, 16, { align: 'center' });

  doc.setFontSize(14);
  doc.text('GESTOCK PRO', 33, 13);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Gestion Commerciale, Stocks & Finances Multi-Sites', 33, 19);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RAPPORT JOURNALIER DES VENTES', pageWidth - 14, 12, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Réf : ${report.reference}`, pageWidth - 14, 18, { align: 'right' });
  doc.text(`Édité le ${formatAbidjanNow()} (Abidjan)`, pageWidth - 14, 23, { align: 'right' });

  // Bloc métadonnées boutique / date / vendeur
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 34, pageWidth - 28, 26, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text('Boutique / Emplacement :', 18, 41);
  doc.text('Date du rapport :', 18, 47);
  doc.text('Vendeur :', 18, 53);

  doc.setFont('helvetica', 'normal');
  doc.text(report.locationName || report.locationId, 60, 41);
  doc.text(`${report.reportDate} (Serveur : ${formatAbidjanShortDate(report.createdAtMillis)})`, 60, 47);
  doc.text(`${report.sellerName}${report.sellerMatricule ? ` (${report.sellerMatricule})` : ''}`, 60, 53);

  doc.setFont('helvetica', 'bold');
  doc.text('Nombre de ventes :', 124, 41);
  doc.text('Quantité totale vendue :', 124, 47);
  doc.text('Statut du document :', 124, 53);

  doc.setFont('helvetica', 'normal');
  doc.text(String(report.totalSalesCount), 166, 41);
  doc.text(`${formatPdfNumber(report.totalItemsQuantity)} unité(s)`, 166, 47);
  doc.text(report.isDeleted ? 'SUPPRIMÉ LOGIQUEMENT' : 'ACTIF', 166, 53);

  // Tableau détaillé de toutes les lignes de vente
  const tableRows: string[][] = [];
  for (const sale of report.salesSnapshot || []) {
    const heure = new Date(sale.createdAtMillis).toLocaleTimeString('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Africa/Abidjan',
    });
    for (const item of sale.items || []) {
      tableRows.push([
        `${sale.invoiceNumber}\n(${heure})`,
        item.productReference || '-',
        item.productName,
        item.characteristics || '-',
        formatPdfNumber(item.quantity),
        formatPdfFCFA(item.unitPrice),
        formatPdfFCFA(item.total),
      ]);
    }
  }

  if (tableRows.length === 0) {
    tableRows.push(['-', '-', 'Aucune vente enregistrée sur cette journée', '-', '0', '0 FCFA', '0 FCFA']);
  }

  autoTable(doc, {
    startY: 65,
    head: [[
      'Réf. Vente',
      'Réf. Art.',
      'Désignation',
      'Caractéristiques',
      'Qté',
      'Prix Unitaire',
      'Total Ligne',
    ]],
    body: tableRows,
    styles: { fontSize: 7.5, cellPadding: 2.2, valign: 'middle' },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 26 },
      1: { cellWidth: 22 },
      4: { halign: 'right', cellWidth: 14 },
      5: { halign: 'right', cellWidth: 26 },
      6: { halign: 'right', cellWidth: 28 },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  const finalY = (doc as any).lastAutoTable?.finalY ? Number((doc as any).lastAutoTable.finalY) + 8 : 130;
  const pageHeight = doc.internal.pageSize.getHeight();
  const blockY = finalY + 56 > pageHeight ? 24 : finalY;
  if (finalY + 56 > pageHeight) {
    doc.addPage();
  }

  // Synthèse financière et caisse
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, blockY, pageWidth - 28, 28, 2, 2, 'FD');

  doc.setFontSize(8.5);
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.text(`Espèces : ${formatPdfFCFA(report.cashTotal)}`, 18, blockY + 7);
  doc.text(`Wave : ${formatPdfFCFA(report.waveTotal)}`, 18, blockY + 13);
  doc.text(`Orange / MTN / Virement : ${formatPdfFCFA(report.orangeTotal + report.mtnTotal + report.bankTransferTotal)}`, 18, blockY + 19);
  doc.text(`Fond de caisse : ${formatPdfFCFA(report.openingCash)} | Compté : ${formatPdfFCFA(report.closingCashCounted)} | Écart : ${formatPdfFCFA(report.cashVariance)}`, 18, blockY + 25);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(29, 78, 216);
  doc.text('TOTAL GÉNÉRAL :', pageWidth - 18, blockY + 12, { align: 'right' });
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(formatPdfFCFA(report.totalGeneral), pageWidth - 18, blockY + 21, { align: 'right' });

  // Zone de signatures A4
  const sigY = blockY + 36;
  doc.setDrawColor(148, 163, 184);
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.setFont('helvetica', 'bold');

  doc.rect(14, sigY, 82, 26);
  doc.text('Signature du Vendeur', 18, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(`${report.sellerName} (${report.sellerMatricule || 'Vendeur'})`, 18, sigY + 12);
  doc.text('Date et signature :', 18, sigY + 23);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.rect(pageWidth - 96, sigY, 82, 26);
  doc.text('Visa du Manager / Direction', pageWidth - 92, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('Contrôle de caisse et validation', pageWidth - 92, sigY + 12);
  doc.text('Date et signature :', pageWidth - 92, sigY + 23);

  doc.save(`GESTOCK_${report.reference}.pdf`);
}

export function exportSalesHistoryToExcel(sales: SaleModel[], locations: LocationModel[]): void {
  const rows: Record<string, unknown>[] = [];
  for (const s of sales) {
    const locName = locations.find((l) => l.id === s.locationId)?.name || s.locationName || s.locationId;
    for (const item of s.items) {
      rows.push({
        ReferenceVente: s.invoiceNumber,
        DateServeur: formatAbidjanShortDate(s.createdAtMillis),
        Emplacement: locName,
        Vendeur: s.sellerName,
        Client: s.clientName || 'Client Comptant',
        ModePaiement: s.paymentMethod,
        RefArticle: item.productReference,
        Designation: item.productName,
        Caracteristiques: item.characteristics || '',
        Quantite: item.quantity,
        PrixUnitaire_FCFA: item.unitPrice,
        TotalLigne_FCFA: item.total,
        TotalVente_FCFA: s.totalAmount,
        Statut: s.status === 'COMPLETED' ? 'Valide' : 'Annulee',
      });
    }
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(rows));
  XLSX.utils.book_append_sheet(wb, ws, 'Ventes_Detaillees');
  XLSX.writeFile(wb, `GESTOCK_Ventes_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function formatAbidjanDateTime(isoOrMillis?: string | number): string {
  if (!isoOrMillis) return '-';
  const d = new Date(isoOrMillis);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Abidjan',
  });
}

/**
 * Exporte un reçu officiel A4 imprimable de transfert inter-sites contenant :
 * référence, date/heure, dépôt, boutique, manager, vendeur réceptionnaire,
 * articles, références, caractéristiques, quantités envoyées & reçues, observations, statut et signatures.
 */
export function exportTransferReceiptPdf(transfer: TransferModel): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Bandeau entête bleu/rouge/blanc GESTOCK PRO
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(0, 28, pageWidth, 1.8, 'F');

  // Logo vectoriel GESTOCK PRO
  doc.setFillColor(29, 78, 216);
  doc.roundedRect(14, 6, 15, 15, 2.5, 2.5, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(25, 6, 4, 4, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('G', 21.5, 16, { align: 'center' });

  doc.setFontSize(14);
  doc.text('GESTOCK PRO', 33, 13);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Logistique & Transferts Inter-Sites', 33, 19);

  const statusLabel = getTransferStatusDisplayLabel(transfer.status);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('REÇU DE TRANSFERT INTER-SITES', pageWidth - 14, 11, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Réf : ${transfer.transferNumber}`, pageWidth - 14, 17, { align: 'right' });
  doc.text(`Statut : ${statusLabel}`, pageWidth - 14, 22.5, { align: 'right' });

  const sourceLabel = transfer.sourceLocationName || getTransferLocationName(transfer.sourceLocationId);
  const destLabel = transfer.destinationLocationName || getTransferLocationName(transfer.destinationLocationId);
  const emittedAtStr = formatAbidjanDateTime(transfer.createdAtMillis || transfer.createdAt);
  const validatedAtStr = transfer.validatedAtMillis || transfer.validatedAt
    ? formatAbidjanDateTime(transfer.validatedAtMillis || transfer.validatedAt)
    : 'En attente de réception';

  // Bloc métadonnées complet
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 34, pageWidth - 28, 34, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text('Dépôt émetteur :', 18, 41);
  doc.text('Boutique destinataire :', 18, 47.5);
  doc.text('Manager émetteur :', 18, 54);
  doc.text('Vendeur réceptionnaire :', 18, 60.5);

  doc.setFont('helvetica', 'normal');
  doc.text(sourceLabel, 58, 41);
  doc.text(destLabel, 58, 47.5);
  doc.text(
    `${transfer.createdByName}${transfer.createdByMatricule ? ` (${transfer.createdByMatricule})` : ''}`,
    58,
    54
  );
  doc.text(
    transfer.validatedByName
      ? `${transfer.validatedByName}${transfer.validatedByMatricule ? ` (${transfer.validatedByMatricule})` : ''}`
      : 'Non encore réceptionné',
    58,
    60.5
  );

  doc.setFont('helvetica', 'bold');
  doc.text('Date & heure émission :', 122, 41);
  doc.text('Date & heure réception :', 122, 47.5);
  doc.text('Total envoyé :', 122, 54);
  doc.text('Total reçu :', 122, 60.5);

  doc.setFont('helvetica', 'normal');
  doc.text(emittedAtStr, 162, 41);
  doc.text(validatedAtStr, 162, 47.5);
  doc.text(`${formatPdfNumber(transfer.totalItemsCount)} unité(s)`, 162, 54);
  const totalReceived =
    transfer.totalReceivedCount !== undefined
      ? transfer.totalReceivedCount
      : transfer.status === 'REJETE'
      ? 0
      : transfer.totalItemsCount;
  doc.text(`${formatPdfNumber(totalReceived)} unité(s)`, 162, 60.5);

  // Tableau des articles
  const rows = (transfer.items || []).map((item) => {
    const sent = Number(item.quantity || 0);
    const rec =
      item.receivedQuantity !== undefined
        ? Number(item.receivedQuantity)
        : transfer.status === 'REJETE'
        ? 0
        : sent;
    const diff = sent - rec;
    const obsParts: string[] = [];
    if (diff > 0) obsParts.push(`Écart: -${diff}`);
    if (item.itemObservation) obsParts.push(item.itemObservation);
    return [
      item.productReference || '-',
      item.productName,
      item.characteristics || '-',
      `${formatPdfNumber(sent)} ${item.unit || ''}`.trim(),
      `${formatPdfNumber(rec)} ${item.unit || ''}`.trim(),
      obsParts.join(' · ') || 'Conforme',
    ];
  });

  autoTable(doc, {
    startY: 73,
    head: [[
      'Référence',
      'Désignation Article',
      'Caractéristiques',
      'Qté Envoyée',
      'Qté Reçue',
      'Observation',
    ]],
    body: rows,
    styles: { fontSize: 7.5, cellPadding: 2.3, valign: 'middle' },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 24 },
      1: { cellWidth: 42 },
      2: { cellWidth: 42 },
      3: { halign: 'right', cellWidth: 22 },
      4: { halign: 'right', cellWidth: 22 },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  let currentY = (doc as any).lastAutoTable?.finalY ? Number((doc as any).lastAutoTable.finalY) + 8 : 135;
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + 72 > pageHeight) {
    doc.addPage();
    currentY = 20;
  }

  // Bloc Observations
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, currentY, pageWidth - 28, 26, 2, 2, 'FD');

  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.text('Observations & Traçabilité :', 18, currentY + 6.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);

  const obsLines = [
    `• Note d’expédition (Manager) : ${transfer.notes || 'Aucune observation'}`,
    `• Commentaire réception (Boutique) : ${transfer.receptionComment || transfer.rejectionReason || 'Réception conforme sans anomalie'}`,
    transfer.reconciliationNotes
      ? `• Rapprochement physique (${transfer.reconciledByName || 'Manager'}) : ${transfer.reconciliationNotes}`
      : `• Statut de rapprochement : ${transfer.reconciliationStatus === 'A_RAPPROCHER' ? 'À rapprocher' : transfer.reconciliationStatus === 'RAPPROCHE' ? 'Rapproché physiquement' : 'Non requis'}`,
  ];
  doc.text(obsLines, 18, currentY + 12, { maxWidth: pageWidth - 36 });

  // Double signature Manager Dépôt + Vendeur Réceptionnaire
  const sigY = currentY + 33;
  doc.setDrawColor(148, 163, 184);
  doc.setFontSize(8.5);
  doc.setTextColor(30, 41, 59);

  doc.rect(14, sigY, 84, 28);
  doc.setFont('helvetica', 'bold');
  doc.text('Signature du Manager Émetteur', 18, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(
    `${transfer.createdByName}${transfer.createdByMatricule ? ` · ${transfer.createdByMatricule}` : ''}`,
    18,
    sigY + 12
  );
  doc.text(`Émis le ${emittedAtStr}`, 18, sigY + 17.5);
  doc.text('Signature :', 18, sigY + 24.5);

  doc.rect(pageWidth - 98, sigY, 84, 28);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Signature du Vendeur Réceptionnaire', pageWidth - 94, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(
    transfer.validatedByName
      ? `${transfer.validatedByName}${transfer.validatedByMatricule ? ` · ${transfer.validatedByMatricule}` : ''}`
      : 'En attente de validation boutique',
    pageWidth - 94,
    sigY + 12
  );
  doc.text(`Date : ${validatedAtStr}`, pageWidth - 94, sigY + 17.5);
  doc.text('Signature :', pageWidth - 94, sigY + 24.5);

  doc.save(`GESTOCK_Recu_${transfer.transferNumber}.pdf`);
}

/**
 * Exporte un rapport d'inventaire physique officiel au format A4 Portrait (PDF).
 */
export function exportInventoryReportPdf(session: InventorySessionModel): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Bandeau entête bleu/rouge/blanc GESTOCK PRO
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(0, 28, pageWidth, 1.8, 'F');

  // Logo vectoriel GESTOCK PRO
  doc.setFillColor(29, 78, 216);
  doc.roundedRect(14, 6, 15, 15, 2.5, 2.5, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(25, 6, 4, 4, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('G', 21.5, 16, { align: 'center' });

  doc.setFontSize(14);
  doc.text('GESTOCK PRO', 33, 13);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Contrôle d’Inventaire Physique & Rapprochement', 33, 19);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RAPPORT D’INVENTAIRE PHYSIQUE', pageWidth - 14, 11, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Réf : ${session.sessionNumber}`, pageWidth - 14, 17, { align: 'right' });
  doc.text(`Édité le ${formatAbidjanNow()} (Abidjan)`, pageWidth - 14, 22.5, { align: 'right' });

  const locLabel = session.locationName || getTransferLocationName(session.locationId);
  const conductedAtStr = formatAbidjanDateTime(session.createdAtMillis || session.validatedAt || session.createdAt);
  const itemsChecked = session.totalItemsChecked ?? (session.items?.length || 0);
  const discrepancyCount =
    session.discrepancyItemsCount ?? (session.items || []).filter((it) => it.difference !== 0).length;

  // Bloc métadonnées
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 34, pageWidth - 28, 28, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text('Site inventorié :', 18, 41);
  doc.text('Date & heure validation :', 18, 47.5);
  doc.text('Responsable comptage :', 18, 54);

  doc.setFont('helvetica', 'normal');
  doc.text(locLabel, 58, 41);
  doc.text(conductedAtStr, 58, 47.5);
  doc.text(
    `${session.conductedByName}${session.conductedByMatricule ? ` (${session.conductedByMatricule})` : ''}`,
    58,
    54
  );

  doc.setFont('helvetica', 'bold');
  doc.text('Articles contrôlés :', 124, 41);
  doc.text('Lignes en écart :', 124, 47.5);
  doc.text('Impact net (FCFA) :', 124, 54);

  doc.setFont('helvetica', 'normal');
  doc.text(`${formatPdfNumber(itemsChecked)} réf.`, 164, 41);
  doc.text(`${formatPdfNumber(discrepancyCount)} (${formatPdfNumber(session.totalVarianceItems)} u.)`, 164, 47.5);
  const signPrefix = session.totalVarianceValue > 0 ? '+' : '';
  doc.text(`${signPrefix}${formatPdfFCFA(session.totalVarianceValue)}`, 164, 54);

  const tableRows = (session.items || []).map((item) => {
    const diffStr = item.difference > 0 ? `+${item.difference}` : String(item.difference);
    const valSign = item.totalVarianceValue > 0 ? '+' : '';
    return [
      item.productReference || '-',
      item.productName,
      formatPdfNumber(item.theoreticalStock),
      formatPdfNumber(item.physicalStock),
      diffStr,
      item.difference === 0 ? '0 FCFA' : `${valSign}${formatPdfFCFA(item.totalVarianceValue)}`,
      item.difference === 0 ? 'Conforme' : (item.reason || 'Ajusté'),
    ];
  });

  if (tableRows.length === 0) {
    tableRows.push(['-', 'Aucune ligne enregistrée', '0', '0', '0', '0 FCFA', '-']);
  }

  autoTable(doc, {
    startY: 67,
    head: [[
      'Réf.',
      'Désignation',
      'Théorique',
      'Physique',
      'Écart',
      'Impact FCFA',
      'Justification / Motif',
    ]],
    body: tableRows,
    styles: { fontSize: 7.5, cellPadding: 2.2, valign: 'middle' },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { cellWidth: 42 },
      2: { halign: 'right', cellWidth: 18 },
      3: { halign: 'right', cellWidth: 18 },
      4: { halign: 'right', cellWidth: 15 },
      5: { halign: 'right', cellWidth: 26 },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  let currentY = (doc as any).lastAutoTable?.finalY ? Number((doc as any).lastAutoTable.finalY) + 8 : 135;
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + 62 > pageHeight) {
    doc.addPage();
    currentY = 20;
  }

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, currentY, pageWidth - 28, 20, 2, 2, 'FD');

  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.text('Observations générales de session :', 18, currentY + 6.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(
    session.notes || 'Session validée avec traçabilité complète des écarts et mouvements d’ajustement.',
    18,
    currentY + 12.5,
    { maxWidth: pageWidth - 36 }
  );

  const sigY = currentY + 27;
  doc.setDrawColor(148, 163, 184);
  doc.setFontSize(8.5);
  doc.setTextColor(30, 41, 59);

  doc.rect(14, sigY, 84, 26);
  doc.setFont('helvetica', 'bold');
  doc.text('Visa Responsable Inventaire', 18, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(
    `${session.conductedByName}${session.conductedByMatricule ? ` · ${session.conductedByMatricule}` : ''}`,
    18,
    sigY + 12
  );
  doc.text('Date et signature :', 18, sigY + 22.5);

  doc.rect(pageWidth - 98, sigY, 84, 26);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Visa Direction / Contrôle Interne', pageWidth - 94, sigY + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('Approbation des écarts et écritures', pageWidth - 94, sigY + 12);
  doc.text('Date et signature :', pageWidth - 94, sigY + 22.5);

  doc.save(`GESTOCK_Inventaire_${session.sessionNumber}.pdf`);
}

/**
 * Exporte le journal des dépenses vers Excel (.xlsx).
 */
export function exportExpensesToExcel(
  expenses: ExpenseModel[],
  locations: LocationModel[],
  scopeLabel = 'Toutes_Depenses'
): void {
  const rows = expenses.map((e) => {
    const locName = locations.find((l) => l.id === e.locationId)?.name || e.locationName || e.locationId;
    const catLabel = EXPENSE_CATEGORY_META[e.category]?.shortLabel || e.category;
    const timeStr = e.time || formatAbidjanTimeHHmm(e.createdAtMillis);
    return {
      Reference: e.reference || e.id,
      Date: e.date || formatAbidjanShortDate(e.createdAtMillis),
      Heure: timeStr,
      Emplacement: locName,
      Categorie: catLabel,
      Description: e.description,
      Justificatif: e.receiptRef || '-',
      ModeReglement: e.paymentMethod ? PAYMENT_METHOD_LABELS[e.paymentMethod] : 'Espèces',
      Auteur: `${e.recordedByName}${e.recordedByMatricule ? ` (${e.recordedByMatricule})` : ''}`,
      Montant_FCFA: e.amount,
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sanitizeSheetRows(rows));
  XLSX.utils.book_append_sheet(wb, ws, 'Depenses');
  XLSX.writeFile(wb, `GESTOCK_Depenses_${scopeLabel}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Exporte le journal des dépenses au format A4 Portrait (PDF).
 */
export function exportExpensesToPdf(
  expenses: ExpenseModel[],
  locations: LocationModel[],
  scopeLabel = 'Toutes Dépenses'
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const totalAmount = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  addPdfHeader(
    doc,
    `Journal des Dépenses Opérationnelles — ${scopeLabel}`,
    `${expenses.length} écriture(s) · Total : ${formatPdfFCFA(totalAmount)}`
  );

  const body = expenses.map((e) => {
    const locName = locations.find((l) => l.id === e.locationId)?.name || e.locationName || e.locationId;
    const catLabel = EXPENSE_CATEGORY_META[e.category]?.shortLabel || e.category;
    const timeStr = e.time || formatAbidjanTimeHHmm(e.createdAtMillis);
    return [
      e.reference || '-',
      `${e.date || formatAbidjanShortDate(e.createdAtMillis)} ${timeStr}`,
      locName,
      catLabel,
      e.description,
      e.receiptRef || '-',
      e.recordedByName,
      formatPdfFCFA(e.amount),
    ];
  });

  if (body.length === 0) {
    body.push(['-', '-', '-', '-', 'Aucune dépense sur la période sélectionnée', '-', '-', '0 FCFA']);
  }

  autoTable(doc, {
    startY: 30,
    head: [[
      'Référence',
      'Date & Heure',
      'Emplacement',
      'Catégorie',
      'Description',
      'Justificatif',
      'Auteur',
      'Montant (FCFA)',
    ]],
    body,
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [185, 28, 28], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      0: { cellWidth: 28 },
      1: { cellWidth: 28 },
      7: { halign: 'right', cellWidth: 28, fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`GESTOCK_Depenses_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Exporte le bilan financier complet (Compte de résultat, Encaissements, Dépôt vs Boutiques, Marges) vers Excel (.xlsx).
 */
export function exportFinancesToExcel(
  analytics: FinancialAnalyticsResult,
  filterSummary = 'Global'
): void {
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    { Indicateur: 'Périmètre analysé', Valeur: filterSummary },
    { Indicateur: "Chiffre d'affaires du jour (FCFA)", Valeur: analytics.todayRevenue },
    { Indicateur: "Chiffre d'affaires de la semaine (FCFA)", Valeur: analytics.weekRevenue },
    { Indicateur: "Chiffre d'affaires du mois (FCFA)", Valeur: analytics.monthRevenue },
    { Indicateur: "Chiffre d'affaires période filtrée (FCFA)", Valeur: analytics.revenue },
    { Indicateur: 'Coût des marchandises vendues - CMV historique (FCFA)', Valeur: analytics.cogs },
    { Indicateur: 'Marge commerciale (FCFA)', Valeur: analytics.grossMargin },
    { Indicateur: 'Taux de marge commerciale (%)', Valeur: analytics.grossMarginRate },
    { Indicateur: 'Dépenses opérationnelles (FCFA)', Valeur: analytics.totalExpenses },
    { Indicateur: 'Résultat opérationnel (FCFA)', Valeur: analytics.operatingProfit },
    { Indicateur: 'Total encaissements tous modes (FCFA)', Valeur: analytics.totalCollected },
    { Indicateur: 'Encaissements Espèces (FCFA)', Valeur: analytics.paymentCollections.ESPECES },
    { Indicateur: 'Encaissements Wave (FCFA)', Valeur: analytics.paymentCollections.WAVE },
    { Indicateur: 'Encaissements Orange Money (FCFA)', Valeur: analytics.paymentCollections.ORANGE_MONEY },
    { Indicateur: 'Encaissements MTN MoMo (FCFA)', Valeur: analytics.paymentCollections.MTN_MOMO },
    { Indicateur: 'Encaissements Virement / Autre (FCFA)', Valeur: analytics.paymentCollections.VIREMENT + analytics.paymentCollections.AUTRE },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeSheetRows(summaryRows)), 'Compte_Exploitation');

  const siteRows = analytics.sitePerformance.map((s) => ({
    Site: s.locationName,
    Type: s.type,
    NbVentes: s.salesCount,
    UnitesVendues: s.unitsSold,
    ChiffreAffaires_FCFA: s.revenue,
    CMV_Historique_FCFA: s.cogs,
    MargeCommerciale_FCFA: s.grossMargin,
    TauxMarge_Pct: s.grossMarginRate,
    Depenses_FCFA: s.expensesTotal,
    ResultatOperationnel_FCFA: s.operatingProfit,
    Encaissements_FCFA: s.collectedTotal,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeSheetRows(siteRows)), 'Performance_Sites');

  const prodRows = analytics.productMargins.map((pm) => ({
    RefArticle: pm.reference,
    Designation: pm.name,
    Categorie: pm.category,
    QuantiteVendue: pm.unitsSold,
    ChiffreAffaires_FCFA: pm.revenue,
    CMV_Historique_FCFA: pm.cogs,
    MargeCommerciale_FCFA: pm.grossMargin,
    TauxMarge_Pct: pm.marginRate,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitizeSheetRows(prodRows)), 'Marges_Articles');

  XLSX.writeFile(wb, `GESTOCK_Finances_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Exporte le rapport financier officiel (P&L, Dépôt vs Boutiques, Encaissements, Marges) au format A4 Portrait (PDF).
 */
export function exportFinancesToPdf(
  analytics: FinancialAnalyticsResult,
  filterSummary = 'Réseau Complet'
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Entête corporate GESTOCK PRO
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(0, 28, pageWidth, 1.8, 'F');

  doc.setFillColor(29, 78, 216);
  doc.roundedRect(14, 6, 15, 15, 2.5, 2.5, 'F');
  doc.setFillColor(220, 38, 38);
  doc.rect(25, 6, 4, 4, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('G', 21.5, 16, { align: 'center' });

  doc.setFontSize(14);
  doc.text('GESTOCK PRO', 33, 13);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'normal');
  doc.text('Matériel Informatique · Direction Financière & Contrôle de Gestion', 33, 19);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RAPPORT FINANCIER & RÉSULTAT', pageWidth - 14, 11, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(`Périmètre : ${filterSummary}`, pageWidth - 14, 17, { align: 'right' });
  doc.text(`Édité le ${formatAbidjanNow()} (Abidjan)`, pageWidth - 14, 22.5, { align: 'right' });

  // Bloc CA Jour / Semaine / Mois + P&L
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, 34, pageWidth - 28, 32, 2, 2, 'FD');

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`CA du Jour : ${formatPdfFCFA(analytics.todayRevenue)}`, 18, 41);
  doc.text(`CA Semaine : ${formatPdfFCFA(analytics.weekRevenue)}`, 78, 41);
  doc.text(`CA du Mois : ${formatPdfFCFA(analytics.monthRevenue)}`, 138, 41);

  doc.setDrawColor(203, 213, 225);
  doc.line(18, 45, pageWidth - 18, 45);

  doc.setFont('helvetica', 'normal');
  doc.text(`Chiffre d'affaires (période) : ${formatPdfFCFA(analytics.revenue)}`, 18, 51);
  doc.text(`Coût des marchandises vendues (CMV) : ${formatPdfFCFA(analytics.cogs)}`, 18, 57);
  doc.text(`Dépenses opérationnelles : ${formatPdfFCFA(analytics.totalExpenses)}`, 18, 63);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(29, 78, 216);
  doc.text(`Marge commerciale (${analytics.grossMarginRate}%) : ${formatPdfFCFA(analytics.grossMargin)}`, 112, 51);
  if (analytics.operatingProfit >= 0) {
    doc.setTextColor(5, 150, 105);
  } else {
    doc.setTextColor(185, 28, 28);
  }
  doc.text(`Résultat opérationnel : ${formatPdfFCFA(analytics.operatingProfit)}`, 112, 57);
  doc.setTextColor(30, 41, 59);
  doc.text(`Encaissements reçus : ${formatPdfFCFA(analytics.totalCollected)}`, 112, 63);

  // Tableau performance Dépôt vs Boutiques
  autoTable(doc, {
    startY: 72,
    head: [[
      'Site / Emplacement',
      'Ventes',
      'CA (FCFA)',
      'CMV Historique',
      'Marge Comm.',
      'Dépenses',
      'Résultat Opér.',
    ]],
    body: analytics.sitePerformance.map((s) => [
      s.locationName,
      String(s.salesCount),
      formatPdfFCFA(s.revenue),
      formatPdfFCFA(s.cogs),
      `${formatPdfFCFA(s.grossMargin)} (${s.grossMarginRate}%)`,
      formatPdfFCFA(s.expensesTotal),
      formatPdfFCFA(s.operatingProfit),
    ]),
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [29, 78, 216], textColor: 255, fontStyle: 'bold' },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right' },
      6: { halign: 'right', fontStyle: 'bold' },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  const nextY = (doc as any).lastAutoTable?.finalY ? Number((doc as any).lastAutoTable.finalY) + 8 : 130;

  // Tableau Encaissements par mode de paiement
  autoTable(doc, {
    startY: nextY,
    head: [['Mode de Règlement / Encaissement', 'Montant Encaissé (FCFA)', 'Part (%)']],
    body: (Object.keys(analytics.paymentCollections) as Array<keyof typeof analytics.paymentCollections>)
      .map((m) => {
        const amt = analytics.paymentCollections[m];
        const pct = analytics.totalCollected > 0 ? Math.round((amt / analytics.totalCollected) * 1000) / 10 : 0;
        return [PAYMENT_METHOD_LABELS[m] || m, formatPdfFCFA(amt), `${pct}%`];
      }),
    styles: { fontSize: 7.5, cellPadding: 2.2 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(`GESTOCK_Rapport_Financier_${new Date().toISOString().slice(0, 10)}.pdf`);
}


