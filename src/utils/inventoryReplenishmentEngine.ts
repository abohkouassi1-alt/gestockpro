import type {
  BoutiqueTargetModel,
  InventoryItemModel,
  InventorySessionModel,
  ProductModel,
  SaleModel,
  SalesReportModel,
  StockModel,
  StockMovementModel,
  TransferModel,
} from '../types';

export function getInventoryYearAbidjan(ms: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    timeZone: 'Africa/Abidjan',
  }).format(new Date(ms));
}

export function formatInventoryNumber(sequence: number, nowMillis: number = Date.now()): string {
  const year = getInventoryYearAbidjan(nowMillis);
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `INV-${year}-${String(safeSeq).padStart(5, '0')}`;
}

export function isValidInventoryNumber(num: string): boolean {
  return /^INV-\d{4}-\d{5}$/.test(num.trim());
}

/**
 * Formule officielle de réapprovisionnement GESTOCK PRO :
 * Quantité à transférer = max(0, Quantité cible - Stock disponible - Quantité déjà en transit)
 */
export function calculateReplenishmentNeed(params: {
  targetQuantity: number;
  availableStock: number;
  inTransitQuantity: number;
}): number {
  const target = Math.max(0, Math.floor(Number(params.targetQuantity || 0)));
  const available = Math.max(0, Math.floor(Number(params.availableStock || 0)));
  const inTransit = Math.max(0, Math.floor(Number(params.inTransitQuantity || 0)));
  return Math.max(0, target - available - inTransit);
}

export interface BoutiqueReplenishmentRow {
  productId: string;
  productReference: string;
  productName: string;
  characteristics: string;
  unit: string;
  targetQuantity: number;
  hasCustomTarget: boolean;
  currentStock: number;
  reservedStock: number;
  availableStock: number;
  inTransitQuantity: number;
  salesSinceLastControl: number;
  theoreticalRemaining: number;
  lastControlAtMillis: number;
  lastControlType: 'INVENTAIRE' | 'REAPPROVISIONNEMENT' | 'AUCUN';
  suggestedTransferQuantity: number;
  depotAvailableStock: number;
  isDepotShort: boolean;
  unitPurchasePrice: number;
}

export interface BoutiqueDailySalesSummary {
  locationId: string;
  reportsCount: number;
  activeReportsTotalAmount: number;
  activeReportsItemsSold: number;
  totalSalesCountSinceControl: number;
  totalUnitsSoldSinceControl: number;
}

/**
 * Calcule les besoins de réapprovisionnement d'une boutique à partir :
 * - des stocks actuels / disponibles
 * - des ventes & rapports journaliers depuis le dernier inventaire ou réapprovisionnement
 * - des quantités en transit (transferts EN_ATTENTE)
 * - de la quantité cible configurée par article
 */
export function computeBoutiqueReplenishmentRows(params: {
  boutiqueId: 'boutique_1' | 'boutique_2';
  products: ProductModel[];
  stocks: StockModel[];
  targets: BoutiqueTargetModel[];
  sales: SaleModel[];
  dailyReports: SalesReportModel[];
  transfers: TransferModel[];
  inventories: InventorySessionModel[];
}): {
  rows: BoutiqueReplenishmentRow[];
  summary: BoutiqueDailySalesSummary;
} {
  const { boutiqueId, products, stocks, targets, sales, dailyReports, transfers, inventories } = params;

  const targetMap = new Map<string, BoutiqueTargetModel>();
  for (const t of targets) {
    if (t.locationId === boutiqueId) {
      targetMap.set(t.productId, t);
    }
  }

  const boutiqueStockMap = new Map<string, StockModel>();
  const depotStockMap = new Map<string, StockModel>();
  for (const st of stocks) {
    if (st.locationId === boutiqueId) boutiqueStockMap.set(st.productId, st);
    if (st.locationId === 'depot_principal') depotStockMap.set(st.productId, st);
  }

  // Quantités en transit vers cette boutique (statut EN_ATTENTE)
  const inTransitByProduct = new Map<string, number>();
  for (const tr of transfers) {
    if (tr.status === 'EN_ATTENTE' && tr.destinationLocationId === boutiqueId) {
      for (const item of tr.items || []) {
        inTransitByProduct.set(
          item.productId,
          (inTransitByProduct.get(item.productId) || 0) + Number(item.quantity || 0)
        );
      }
    }
  }

  // Dernier inventaire validé pour la boutique (horodatage et stock constaté par article)
  const sortedInventories = inventories
    .filter((inv) => inv.locationId === boutiqueId && inv.status === 'VALIDE')
    .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
  const latestInventory = sortedInventories[0] || null;
  const latestInvItemMap = new Map<string, InventoryItemModel>();
  if (latestInventory) {
    for (const it of latestInventory.items || []) {
      latestInvItemMap.set(it.productId, it);
    }
  }

  // Dernier réapprovisionnement reçu (transfert EFFECTUE / VALIDE) par article
  const latestReceiptByProduct = new Map<string, { atMillis: number; qty: number }>();
  const receiptsAfterInventoryByProduct = new Map<string, number>();

  for (const tr of transfers) {
    if (
      tr.destinationLocationId === boutiqueId &&
      (tr.status === 'EFFECTUE' || tr.status === 'VALIDE')
    ) {
      const trMillis = Number(tr.validatedAtMillis || tr.createdAtMillis || 0);
      for (const it of tr.items || []) {
        const recQty =
          it.receivedQuantity !== undefined ? Number(it.receivedQuantity) : Number(it.quantity || 0);
        const existing = latestReceiptByProduct.get(it.productId);
        if (!existing || trMillis > existing.atMillis) {
          latestReceiptByProduct.set(it.productId, { atMillis: trMillis, qty: recQty });
        }
        if (latestInventory && trMillis > (latestInventory.createdAtMillis || 0)) {
          receiptsAfterInventoryByProduct.set(
            it.productId,
            (receiptsAfterInventoryByProduct.get(it.productId) || 0) + recQty
          );
        }
      }
    }
  }

  // Ventes validées de la boutique
  const completedSales = sales.filter(
    (s) => s.locationId === boutiqueId && s.status === 'COMPLETED'
  );

  // Rapports journaliers actifs de la boutique (pour contrôle journalier du manager)
  const activeReports = dailyReports.filter(
    (r) => r.locationId === boutiqueId && !r.isDeleted && r.status === 'ACTIF'
  );
  const activeReportsTotalAmount = activeReports.reduce((sum, r) => sum + Number(r.totalGeneral || 0), 0);
  const activeReportsItemsSold = activeReports.reduce(
    (sum, r) => sum + Number(r.totalItemsQuantity || 0),
    0
  );

  let totalSalesCountSinceControl = 0;
  let totalUnitsSoldSinceControl = 0;

  const globalBoutiqueCheckpoint = latestInventory ? Number(latestInventory.createdAtMillis || 0) : 0;
  for (const s of completedSales) {
    if (Number(s.createdAtMillis || 0) > globalBoutiqueCheckpoint) {
      totalSalesCountSinceControl += 1;
    }
  }

  const activeProducts = products.filter((p) => p.isActive);
  const rows: BoutiqueReplenishmentRow[] = activeProducts.map((product) => {
    const bStock = boutiqueStockMap.get(product.id);
    const dStock = depotStockMap.get(product.id);
    const targetDoc = targetMap.get(product.id);

    const currentStock = bStock ? Number(bStock.currentStock || 0) : 0;
    const reservedStock = bStock ? Number(bStock.reservedStock || 0) : 0;
    const availableStock = bStock
      ? Math.max(0, Number(bStock.availableStock ?? currentStock - reservedStock))
      : 0;
    const depotAvailableStock = dStock
      ? Math.max(0, Number(dStock.currentStock || 0) - Number(dStock.reservedStock || 0))
      : 0;

    const targetQuantity = targetDoc ? Math.max(0, Math.floor(Number(targetDoc.targetQuantity || 0))) : 0;
    const hasCustomTarget = Boolean(targetDoc);
    const inTransitQuantity = inTransitByProduct.get(product.id) || 0;

    // Point de contrôle le plus récent (dernier inventaire ou dernier réapprovisionnement)
    const invAt = latestInventory ? Number(latestInventory.createdAtMillis || 0) : 0;
    const recInfo = latestReceiptByProduct.get(product.id);
    const recAt = recInfo ? recInfo.atMillis : 0;

    let lastControlAtMillis = 0;
    let lastControlType: BoutiqueReplenishmentRow['lastControlType'] = 'AUCUN';
    if (invAt >= recAt && invAt > 0) {
      lastControlAtMillis = invAt;
      lastControlType = 'INVENTAIRE';
    } else if (recAt > invAt && recAt > 0) {
      lastControlAtMillis = recAt;
      lastControlType = 'REAPPROVISIONNEMENT';
    }

    // Ventes depuis le dernier inventaire ou réapprovisionnement
    let salesSinceLastControl = 0;
    let salesSinceInventory = 0;
    for (const s of completedSales) {
      const sMs = Number(s.createdAtMillis || 0);
      for (const it of s.items || []) {
        if (it.productId === product.id) {
          const qty = Number(it.quantity || 0);
          if (sMs > lastControlAtMillis) {
            salesSinceLastControl += qty;
          }
          if (invAt > 0 && sMs > invAt) {
            salesSinceInventory += qty;
          }
        }
      }
    }

    totalUnitsSoldSinceControl += salesSinceLastControl;

    // Quantité théorique restante :
    // Si un inventaire validé existe : (Stock physique inventorié + réapprovisionnements reçus - ventes depuis inventaire)
    // Sinon : stock disponible actuel (déjà calculé après ventes et réservations).
    let theoreticalRemaining = availableStock;
    const invItem = latestInvItemMap.get(product.id);
    if (invItem) {
      const receiptsAfter = receiptsAfterInventoryByProduct.get(product.id) || 0;
      theoreticalRemaining = Math.max(
        0,
        Number(invItem.physicalStock || 0) + receiptsAfter - salesSinceInventory
      );
    }

    const suggestedTransferQuantity = calculateReplenishmentNeed({
      targetQuantity,
      availableStock,
      inTransitQuantity,
    });

    return {
      productId: product.id,
      productReference: product.reference,
      productName: product.name,
      characteristics: product.characteristics || '',
      unit: product.unit || 'Pièce',
      targetQuantity,
      hasCustomTarget,
      currentStock,
      reservedStock,
      availableStock,
      inTransitQuantity,
      salesSinceLastControl,
      theoreticalRemaining,
      lastControlAtMillis,
      lastControlType,
      suggestedTransferQuantity,
      depotAvailableStock,
      isDepotShort: suggestedTransferQuantity > depotAvailableStock,
      unitPurchasePrice: Number(product.purchasePrice || 0),
    };
  });

  // Trier par besoin de réapprovisionnement décroissant, puis référence
  rows.sort((a, b) => {
    if (b.suggestedTransferQuantity !== a.suggestedTransferQuantity) {
      return b.suggestedTransferQuantity - a.suggestedTransferQuantity;
    }
    return a.productReference.localeCompare(b.productReference);
  });

  return {
    rows,
    summary: {
      locationId: boutiqueId,
      reportsCount: activeReports.length,
      activeReportsTotalAmount,
      activeReportsItemsSold,
      totalSalesCountSinceControl,
      totalUnitsSoldSinceControl,
    },
  };
}

export interface InventoryLineSubmissionInput {
  productId: string;
  physicalStock: number;
  reason?: string;
}

export function validateInventoryLines(params: {
  locationId: string;
  lines: InventoryLineSubmissionInput[];
  productsMap: Map<string, ProductModel>;
  stocksMap: Map<string, StockModel>;
  salesSinceByProduct?: Map<string, number>;
}): {
  items: InventoryItemModel[];
  discrepancyItemsCount: number;
  totalVarianceItems: number;
  totalVarianceValue: number;
} {
  const { locationId, lines, productsMap, stocksMap, salesSinceByProduct } = params;

  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Aucun article fourni pour la session d’inventaire.');
  }

  const seen = new Set<string>();
  const items: InventoryItemModel[] = [];
  let discrepancyItemsCount = 0;
  let totalVarianceItems = 0;
  let totalVarianceValue = 0;

  for (const row of lines) {
    const pid = String(row?.productId || '').trim();
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);

    const product = productsMap.get(pid);
    if (!product) {
      throw new Error(`Article introuvable (${pid}).`);
    }

    const physicalStock = Number(row.physicalStock);
    if (!Number.isFinite(physicalStock) || !Number.isInteger(physicalStock) || physicalStock < 0) {
      throw new Error(
        `Quantité physique invalide pour "${product.name}" (${product.reference}) : doit être un entier >= 0.`
      );
    }

    const stock = stocksMap.get(`${locationId}_${pid}`);
    const theoreticalStock = stock ? Number(stock.currentStock || 0) : 0;
    const reservedStock = stock ? Number(stock.reservedStock || 0) : 0;

    if (physicalStock < reservedStock) {
      throw new Error(
        `Impossible d’enregistrer ${physicalStock} unité(s) pour "${product.name}" : ${reservedStock} unité(s) sont actuellement réservées sur un transfert en attente.`
      );
    }

    const difference = physicalStock - theoreticalStock;
    const cleanReason = String(row.reason || '').trim();
    if (difference !== 0 && cleanReason.length < 5) {
      throw new Error(
        `Justification obligatoire (min. 5 caractères) pour l’écart constaté sur "${product.name}" (${difference > 0 ? `+${difference}` : difference}).`
      );
    }

    const unitValue = Math.max(0, Math.round(Number(product.purchasePrice || 0)));
    const totalLineVariance = difference * unitValue;

    if (difference !== 0) {
      discrepancyItemsCount += 1;
      totalVarianceItems += Math.abs(difference);
      totalVarianceValue += totalLineVariance;
    }

    items.push({
      productId: pid,
      productReference: product.reference,
      productName: product.name,
      characteristics: product.characteristics || '',
      theoreticalStock,
      physicalStock,
      reservedStock,
      salesSinceLastInventory: salesSinceByProduct?.get(pid) || 0,
      difference,
      unitValue,
      totalVarianceValue: totalLineVariance,
      reason: difference !== 0 ? cleanReason : 'Conforme',
    });
  }

  return {
    items,
    discrepancyItemsCount,
    totalVarianceItems,
    totalVarianceValue,
  };
}

export interface AtomicInventoryStore {
  products: Map<string, ProductModel>;
  stocks: Map<string, StockModel>;
  inventories: Map<string, InventorySessionModel>;
  movements: StockMovementModel[];
  inventorySequence: number;
  lock: Promise<void>;
}

export async function executeValidateInventoryInStore(
  store: AtomicInventoryStore,
  actor: { id: string; displayName: string; matricule: string; role: string; assignedLocationId: string },
  input: {
    locationId: string;
    locationName: string;
    lines: InventoryLineSubmissionInput[];
    notes?: string;
    nowMillis?: number;
  }
): Promise<InventorySessionModel> {
  if (
    actor.role !== 'super_admin' &&
    actor.role !== 'depot_manager' &&
    (actor.role !== 'boutique_lead_seller' || actor.assignedLocationId !== input.locationId)
  ) {
    throw new Error('Accès refusé : vous ne pouvez valider un inventaire que pour votre emplacement autorisé.');
  }

  let release!: () => void;
  const prev = store.lock;
  store.lock = new Promise<void>((res) => {
    release = res;
  });
  await prev;

  try {
    const nowMs = input.nowMillis ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const dateFr = new Date(nowMs).toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      timeZone: 'Africa/Abidjan',
    });

    const validated = validateInventoryLines({
      locationId: input.locationId,
      lines: input.lines,
      productsMap: store.products,
      stocksMap: store.stocks,
    });

    store.inventorySequence += 1;
    const sessionNumber = formatInventoryNumber(store.inventorySequence, nowMs);
    const id = `inv_${store.inventorySequence}`;

    for (const item of validated.items) {
      if (item.difference === 0) continue;
      const key = `${input.locationId}_${item.productId}`;
      const existing = store.stocks.get(key);
      const reserved = existing ? existing.reservedStock : 0;

      store.stocks.set(key, {
        id: key,
        locationId: input.locationId,
        productId: item.productId,
        productReference: item.productReference,
        productName: item.productName,
        currentStock: item.physicalStock,
        reservedStock: reserved,
        availableStock: item.physicalStock - reserved,
        updatedAt: nowIso,
      });

      store.movements.push({
        id: `mov_${store.movements.length + 1}`,
        movementType: 'AJUSTEMENT',
        locationId: input.locationId,
        productId: item.productId,
        productReference: item.productReference,
        productName: item.productName,
        quantity: item.difference,
        previousStock: item.theoreticalStock,
        newStock: item.physicalStock,
        referenceDocumentId: sessionNumber,
        operatorId: actor.id,
        operatorName: actor.displayName,
        operatorMatricule: actor.matricule,
        reason: `Inventaire ${sessionNumber} : ${item.reason}`,
        createdAt: nowIso,
        createdAtMillis: nowMs,
      });
    }

    const session: InventorySessionModel = {
      id,
      locationId: input.locationId,
      locationName: input.locationName,
      sessionNumber,
      status: 'VALIDE',
      conductedBy: actor.id,
      conductedByName: actor.displayName,
      conductedByMatricule: actor.matricule,
      items: validated.items,
      totalItemsChecked: validated.items.length,
      discrepancyItemsCount: validated.discrepancyItemsCount,
      totalVarianceItems: validated.totalVarianceItems,
      totalVarianceValue: validated.totalVarianceValue,
      notes: String(input.notes || '').trim(),
      date: dateFr,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      validatedAt: nowIso,
    };

    store.inventories.set(id, session);
    return session;
  } finally {
    release();
  }
}
