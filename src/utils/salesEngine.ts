import type {
  DailyReportSaleSnapshot,
  PaymentMethod,
  PaymentSplit,
  ProductModel,
  SaleItem,
  SaleModel,
  SalesReportModel,
  StockModel,
  UserRole,
} from '../types';

export const EDIT_WINDOW_MS = 30 * 60 * 1000; // 30 minutes exactes (1 800 000 ms)

export function getLocationCode(locationId: string): string {
  if (locationId === 'depot_principal') return 'DEP';
  if (locationId === 'boutique_1') return 'B1';
  if (locationId === 'boutique_2') return 'B2';
  return 'SITE';
}

export function getLocationLabel(locationId: string): string {
  if (locationId === 'depot_principal') return 'Dépôt Principal';
  if (locationId === 'boutique_1') return 'Boutique 1 — Plateau Centre';
  if (locationId === 'boutique_2') return 'Boutique 2 — Cocody Angré';
  return locationId;
}

export function formatSaleReference(locationId: string, sequence: number): string {
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `VTE-${getLocationCode(locationId)}-${String(safeSeq).padStart(6, '0')}`;
}

export function formatDailyReportReference(
  dateIso: string,
  locationId: string,
  sequence: number
): string {
  const compactDate = dateIso.replace(/-/g, '');
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `RPT-${compactDate}-${getLocationCode(locationId)}-${String(safeSeq).padStart(4, '0')}`;
}

export function formatAbidjanDateIso(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Africa/Abidjan',
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function formatAbidjanDateFr(ms: number): string {
  return new Date(ms).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Africa/Abidjan',
  });
}

export function isWithinThirtyMinutes(
  createdAtMillis: number,
  referenceNowMillis: number = Date.now()
): boolean {
  if (!Number.isFinite(createdAtMillis) || createdAtMillis <= 0) return false;
  return referenceNowMillis <= createdAtMillis + EDIT_WINDOW_MS;
}

export function getRemainingThirtyMinSeconds(
  createdAtMillis: number,
  referenceNowMillis: number = Date.now()
): number {
  const remaining = createdAtMillis + EDIT_WINDOW_MS - referenceNowMillis;
  return Math.max(0, Math.floor(remaining / 1000));
}

export function canRoleSoftDeleteReport(role?: UserRole): boolean {
  return role === 'super_admin' || role === 'depot_manager';
}

export interface RawCartLineInput {
  productId: string;
  quantity: number;
}

export interface ValidatedCartResult {
  consolidatedLines: RawCartLineInput[];
  items: SaleItem[];
  subTotal: number;
  discount: number;
  totalAmount: number;
}

/**
 * Agrège les quantités par article, vérifie les stocks disponibles (current - reserved)
 * et calcule les montants exacts côté serveur/moteur.
 */
export function validateAndComputeSaleLines(
  rawLines: RawCartLineInput[],
  productsMap: Map<string, ProductModel>,
  stocksMap: Map<string, StockModel>,
  locationId: string,
  discountInput = 0
): ValidatedCartResult {
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new Error('Le panier ne peut pas être vide.');
  }

  const aggregated = new Map<string, number>();
  for (const line of rawLines) {
    const productId = String(line.productId || '').trim();
    const qty = Math.floor(Number(line.quantity));
    if (!productId) {
      throw new Error('Identifiant d’article invalide dans le panier.');
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error('La quantité vendue doit être un entier supérieur ou égal à 1.');
    }
    aggregated.set(productId, (aggregated.get(productId) || 0) + qty);
  }

  const items: SaleItem[] = [];
  const consolidatedLines: RawCartLineInput[] = [];
  let subTotal = 0;

  for (const [productId, quantity] of aggregated.entries()) {
    const product = productsMap.get(productId);
    if (!product) {
      throw new Error(`Article introuvable (${productId}).`);
    }
    if (!product.isActive) {
      throw new Error(`L’article "${product.name}" (${product.reference}) est inactif et ne peut pas être vendu.`);
    }

    const stockKey = `${locationId}_${productId}`;
    const stock = stocksMap.get(stockKey);
    const currentStock = stock ? Number(stock.currentStock || 0) : 0;
    const reservedStock = stock ? Number(stock.reservedStock || 0) : 0;
    const availableStock = Math.max(0, currentStock - reservedStock);

    if (availableStock < quantity) {
      throw new Error(
        `Stock insuffisant pour "${product.name}" (${product.reference}) sur ce site : disponible ${availableStock}, demandé ${quantity}.`
      );
    }

    const unitPrice = Math.max(0, Math.round(Number(product.sellingPrice || 0)));
    const unitPurchasePrice = Math.max(0, Math.round(Number(product.purchasePrice || 0)));
    const total = quantity * unitPrice;
    const costTotal = quantity * unitPurchasePrice;
    subTotal += total;

    consolidatedLines.push({ productId, quantity });
    items.push({
      productId,
      productReference: product.reference,
      productName: product.name,
      characteristics: product.characteristics || '',
      unit: product.unit || 'Pièce',
      quantity,
      unitPrice,
      unitPurchasePrice,
      costTotal,
      total,
    });
  }

  const cleanDiscount = Math.max(0, Math.round(Number(discountInput || 0)));
  if (cleanDiscount > subTotal) {
    throw new Error('La remise ne peut pas dépasser le sous-total de la vente.');
  }

  return {
    consolidatedLines,
    items,
    subTotal,
    discount: cleanDiscount,
    totalAmount: Math.max(0, subTotal - cleanDiscount),
  };
}

/**
 * Construit le résumé structuré d'un rapport journalier à partir des ventes valides de la journée.
 */
export function buildDailyReportSnapshot(
  salesForDay: SaleModel[],
  openingCash = 0,
  closingCashCounted?: number
): {
  saleIds: string[];
  salesSnapshot: DailyReportSaleSnapshot[];
  totalSalesCount: number;
  totalItemsQuantity: number;
  totalGeneral: number;
  cashTotal: number;
  waveTotal: number;
  orangeTotal: number;
  mtnTotal: number;
  bankTransferTotal: number;
  openingCash: number;
  closingCashCounted: number;
  cashVariance: number;
} {
  const validSales = salesForDay
    .filter((s) => s.status === 'COMPLETED')
    .sort((a, b) => a.createdAtMillis - b.createdAtMillis);

  let totalItemsQuantity = 0;
  let totalGeneral = 0;
  let cashTotal = 0;
  let waveTotal = 0;
  let orangeTotal = 0;
  let mtnTotal = 0;
  let bankTransferTotal = 0;

  const salesSnapshot: DailyReportSaleSnapshot[] = validSales.map((s) => {
    const qtySum = s.items.reduce((acc, it) => acc + Number(it.quantity || 0), 0);
    totalItemsQuantity += qtySum;
    totalGeneral += Number(s.totalAmount || 0);

    const splits: PaymentSplit[] =
      Array.isArray(s.paymentBreakdown) && s.paymentBreakdown.length > 0
        ? s.paymentBreakdown
        : [{ method: s.paymentMethod, amount: Number(s.totalAmount || 0) }];

    for (const sp of splits) {
      const amt = Number(sp.amount || 0);
      switch (sp.method) {
        case 'ESPECES':
          cashTotal += amt;
          break;
        case 'WAVE':
          waveTotal += amt;
          break;
        case 'ORANGE_MONEY':
          orangeTotal += amt;
          break;
        case 'MTN_MOMO':
          mtnTotal += amt;
          break;
        case 'VIREMENT':
        case 'AUTRE':
          bankTransferTotal += amt;
          break;
      }
    }

    return {
      saleId: s.id,
      invoiceNumber: s.invoiceNumber,
      createdAt: s.createdAt,
      createdAtMillis: s.createdAtMillis,
      sellerName: s.sellerName,
      clientName: s.clientName || 'Client Comptant',
      paymentMethod: s.paymentMethod,
      paymentBreakdown: splits,
      totalAmount: Number(s.totalAmount || 0),
      items: s.items.map((it) => ({
        ...it,
        characteristics: it.characteristics || '',
      })),
    };
  });

  const cleanOpening = Math.max(0, Math.round(Number(openingCash || 0)));
  const expectedCash = cleanOpening + cashTotal;
  const cleanCounted =
    closingCashCounted !== undefined && Number.isFinite(Number(closingCashCounted))
      ? Math.max(0, Math.round(Number(closingCashCounted)))
      : expectedCash;

  return {
    saleIds: validSales.map((s) => s.id),
    salesSnapshot,
    totalSalesCount: validSales.length,
    totalItemsQuantity,
    totalGeneral,
    cashTotal,
    waveTotal,
    orangeTotal,
    mtnTotal,
    bankTransferTotal,
    openingCash: cleanOpening,
    closingCashCounted: cleanCounted,
    cashVariance: cleanCounted - expectedCash,
  };
}

/**
 * Évalue côté serveur si un rapport journalier est modifiable (règle stricte des 30 minutes).
 */
export function assertDailyReportEditable(
  report: Pick<SalesReportModel, 'createdAtMillis' | 'isDeleted' | 'status' | 'sellerId' | 'locationId'>,
  actor: { id: string; role: UserRole; assignedLocationId: string },
  serverNowMillis: number = Date.now()
): void {
  if (report.isDeleted || report.status === 'SUPPRIME') {
    throw new Error('Ce rapport a été supprimé logiquement et ne peut plus être modifié.');
  }

  const isManager = actor.role === 'super_admin' || actor.role === 'depot_manager';
  if (!isManager) {
    if (report.locationId !== actor.assignedLocationId) {
      throw new Error('Accès refusé : vous ne pouvez modifier que les rapports de votre emplacement.');
    }
    if (report.sellerId !== actor.id) {
      throw new Error('Accès refusé : seul le créateur du rapport peut le modifier pendant le délai légal.');
    }
  }

  if (!isWithinThirtyMinutes(report.createdAtMillis, serverNowMillis)) {
    throw new Error(
      'Verrouillage serveur : le délai de 30 minutes après la création du rapport est expiré. Modification impossible.'
    );
  }
}

/**
 * Simulateur transactionnel atomique (verrouillage optimiste + idempotence)
 * utilisé pour vérifier les ventes concurrentes et l'absence de double décrémentation.
 */
export interface AtomicSalesStore {
  products: Map<string, ProductModel>;
  stocks: Map<string, StockModel & { version: number }>;
  sales: Map<string, SaleModel>;
  idempotencyIndex: Map<string, string>;
  saleSequence: number;
  commitLock: Promise<void>;
}

export async function executeAtomicSaleInStore(
  store: AtomicSalesStore,
  input: {
    idempotencyKey: string;
    locationId: string;
    sellerId: string;
    sellerName: string;
    sellerMatricule: string;
    clientName?: string;
    clientPhone?: string;
    paymentMethod: PaymentMethod;
    paymentBreakdown?: PaymentSplit[];
    discount?: number;
    amountReceived?: number;
    lines: RawCartLineInput[];
    nowMillis?: number;
  }
): Promise<{ sale: SaleModel; idempotentReplay: boolean }> {
  const key = input.idempotencyKey.trim();
  if (!key) {
    throw new Error('Clé d’idempotence manquante.');
  }

  // Serialise the atomic commit phase (equivalent to Firestore transaction serialization on contended docs)
  let release!: () => void;
  const prevLock = store.commitLock;
  store.commitLock = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prevLock;
  try {
    const existingSaleId = store.idempotencyIndex.get(key);
    if (existingSaleId) {
      const existing = store.sales.get(existingSaleId);
      if (existing) {
        return { sale: existing, idempotentReplay: true };
      }
    }

    const validated = validateAndComputeSaleLines(
      input.lines,
      store.products,
      store.stocks,
      input.locationId,
      input.discount || 0
    );

    const paymentBreakdown: PaymentSplit[] =
      Array.isArray(input.paymentBreakdown) && input.paymentBreakdown.length > 0
        ? input.paymentBreakdown.map((sp) => ({
            method: sp.method,
            amount: Math.max(0, Math.round(Number(sp.amount || 0))),
          }))
        : [{ method: input.paymentMethod, amount: validated.totalAmount }];

    const splitSum = paymentBreakdown.reduce((acc, sp) => acc + sp.amount, 0);
    if (splitSum !== validated.totalAmount) {
      throw new Error(
        `La somme des paiements (${splitSum} FCFA) doit correspondre exactement au total de la vente (${validated.totalAmount} FCFA).`
      );
    }

    const nowMs = input.nowMillis ?? Date.now();
    store.saleSequence += 1;
    const invoiceNumber = formatSaleReference(input.locationId, store.saleSequence);
    const saleId = `sale_${key}`;

    // Check optimistic versions & commit stock decrements atomically
    const updates: Array<{ stockKey: string; nextStock: StockModel & { version: number } }> = [];
    for (const line of validated.consolidatedLines) {
      const stockKey = `${input.locationId}_${line.productId}`;
      const st = store.stocks.get(stockKey);
      if (!st) {
        throw new Error(`Stock inexistant pour ${line.productId}`);
      }
      const nextCurrent = st.currentStock - line.quantity;
      const nextAvailable = nextCurrent - st.reservedStock;
      if (nextAvailable < 0) {
        throw new Error(`Conflit transactionnel : stock disponible insuffisant.`);
      }
      updates.push({
        stockKey,
        nextStock: {
          ...st,
          currentStock: nextCurrent,
          availableStock: nextAvailable,
          updatedAt: new Date(nowMs).toISOString(),
          version: st.version + 1,
        },
      });
    }

    for (const u of updates) {
      store.stocks.set(u.stockKey, u.nextStock);
    }

    const amountReceived =
      input.amountReceived !== undefined ? Number(input.amountReceived) : validated.totalAmount;

    const sale: SaleModel = {
      id: saleId,
      invoiceNumber,
      locationId: input.locationId,
      locationName: getLocationLabel(input.locationId),
      sellerId: input.sellerId,
      sellerName: input.sellerName,
      sellerMatricule: input.sellerMatricule,
      clientName: input.clientName?.trim() || 'Client Comptant',
      clientPhone: input.clientPhone?.trim() || '',
      items: validated.items,
      subTotal: validated.subTotal,
      discount: validated.discount,
      totalAmount: validated.totalAmount,
      paymentMethod: paymentBreakdown[0]?.method || input.paymentMethod,
      paymentBreakdown,
      amountReceived,
      changeReturned: Math.max(0, amountReceived - validated.totalAmount),
      status: 'COMPLETED',
      createdAt: new Date(nowMs).toISOString(),
      createdAtMillis: nowMs,
      isLocked: false,
      idempotencyKey: key,
    };

    store.sales.set(saleId, sale);
    store.idempotencyIndex.set(key, saleId);
    return { sale, idempotentReplay: false };
  } finally {
    release();
  }
}
