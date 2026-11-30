import type {
  ProductModel,
  StockModel,
  TransferItem,
  TransferModel,
  UserRole,
} from '../types';

export const VALID_TRANSFER_DESTINATIONS = ['boutique_1', 'boutique_2'] as const;

export function getTransferLocationName(locationId: string): string {
  if (locationId === 'depot_principal') return 'Dépôt Principal';
  if (locationId === 'boutique_1') return 'Boutique 1 — Plateau Centre';
  if (locationId === 'boutique_2') return 'Boutique 2 — Cocody Angré';
  return locationId;
}

export function getTransferYearAbidjan(ms: number = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    timeZone: 'Africa/Abidjan',
  }).format(new Date(ms));
}

/**
 * Format officiel imposé : TRF-2026-00001 (5 chiffres)
 */
export function formatTransferNumber(sequence: number, nowMillis: number = Date.now()): string {
  const year = getTransferYearAbidjan(nowMillis);
  const safeSeq = Math.max(1, Math.floor(sequence));
  return `TRF-${year}-${String(safeSeq).padStart(5, '0')}`;
}

export function isValidTransferNumber(num: string): boolean {
  return /^TRF-\d{4}-\d{5}$/.test(num.trim());
}

export function getTransferStatusDisplayLabel(status: TransferModel['status']): string {
  if (status === 'EN_ATTENTE') return 'EN ATTENTE';
  if (status === 'EFFECTUE' || status === 'VALIDE') return 'EFFECTUÉ';
  if (status === 'REJETE') return 'REJETÉ';
  return 'ANNULÉ';
}

export function isTransferCompletedStatus(status: TransferModel['status']): boolean {
  return status === 'EFFECTUE' || status === 'VALIDE';
}

export function canRoleCreateTransfer(role?: UserRole): boolean {
  return role === 'depot_manager' || role === 'super_admin';
}

export function canRoleApproveOrRejectTransfer(
  actor: { id: string; role?: UserRole; assignedLocationId?: string; isActive?: boolean },
  transfer: Pick<TransferModel, 'destinationLocationId' | 'createdBy' | 'status'>
): { allowed: boolean; reason?: string } {
  if (actor.isActive === false) {
    return { allowed: false, reason: 'Compte utilisateur désactivé.' };
  }
  if (transfer.status !== 'EN_ATTENTE') {
    return {
      allowed: false,
      reason: `Double validation impossible : ce transfert a déjà le statut ${getTransferStatusDisplayLabel(transfer.status)}.`,
    };
  }
  if (actor.role === 'depot_manager' || actor.role === 'depot_seller') {
    return {
      allowed: false,
      reason: 'Règle de sécurité : le Manager du dépôt ne peut jamais approuver ou rejeter une réception boutique.',
    };
  }
  if (actor.role === 'boutique_lead_seller') {
    if (actor.assignedLocationId !== transfer.destinationLocationId) {
      return {
        allowed: false,
        reason: 'Sécurité emplacement : un vendeur principal ne peut traiter qu’un transfert destiné à sa propre boutique.',
      };
    }
    if (transfer.createdBy === actor.id) {
      return {
        allowed: false,
        reason: 'Incompatibilité de fonction : le créateur ne peut pas approuver son propre transfert.',
      };
    }
    return { allowed: true };
  }
  if (actor.role === 'super_admin') {
    return { allowed: true };
  }
  return { allowed: false, reason: 'Rôle non autorisé pour valider une réception.' };
}

export interface RawTransferLineInput {
  productId: string;
  quantity: number;
}

export function validateTransferCreationLines(
  rawLines: RawTransferLineInput[],
  destinationLocationId: string,
  productsMap: Map<string, ProductModel>,
  stocksMap: Map<string, StockModel>
): { items: TransferItem[]; totalItemsCount: number; totalValue: number } {
  if (!VALID_TRANSFER_DESTINATIONS.includes(destinationLocationId as any)) {
    throw new Error('Destination invalide : les transferts sont uniquement destinés à Boutique 1 ou Boutique 2.');
  }
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    throw new Error('Veuillez sélectionner au moins un article à transférer.');
  }

  const aggregated = new Map<string, number>();
  for (const row of rawLines) {
    const pid = String(row?.productId || '').trim();
    const qty = Math.floor(Number(row?.quantity || 0));
    if (!pid || !Number.isFinite(qty) || qty <= 0) {
      throw new Error('Chaque article transféré doit avoir une quantité entière supérieure ou égale à 1.');
    }
    aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
  }

  const items: TransferItem[] = [];
  let totalItemsCount = 0;
  let totalValue = 0;

  for (const [pid, qty] of aggregated.entries()) {
    const product = productsMap.get(pid);
    if (!product) {
      throw new Error(`Article introuvable (${pid}).`);
    }
    if (!product.isActive) {
      throw new Error(`L’article "${product.name}" (${product.reference}) est inactif et ne peut pas être transféré.`);
    }

    const depotStock = stocksMap.get(`depot_principal_${pid}`);
    const current = depotStock ? Number(depotStock.currentStock || 0) : 0;
    const reserved = depotStock ? Number(depotStock.reservedStock || 0) : 0;
    const available = Math.max(0, current - reserved);

    if (available < qty) {
      throw new Error(
        `Stock disponible insuffisant au Dépôt pour "${product.name}" (${product.reference}) : disponible ${available}, demandé ${qty}.`
      );
    }

    const unitPrice = Math.max(0, Math.round(Number(product.purchasePrice || 0)));
    items.push({
      productId: pid,
      productReference: product.reference,
      productName: product.name,
      characteristics: product.characteristics || '',
      unit: product.unit || 'Pièce',
      quantity: qty,
      unitPrice,
    });
    totalItemsCount += qty;
    totalValue += qty * unitPrice;
  }

  return { items, totalItemsCount, totalValue };
}

export interface ReceptionLineInput {
  productId: string;
  receivedQuantity: number;
  observation?: string;
}

export function computeTransferValidationPlan(
  transfer: TransferModel,
  receivedInputs: ReceptionLineInput[] | undefined,
  receptionComment: string
): {
  updatedItems: TransferItem[];
  totalSentCount: number;
  totalReceivedCount: number;
  hasDiscrepancy: boolean;
  reconciliationStatus: 'NON_REQUIS' | 'A_RAPPROCHER';
} {
  const inputMap = new Map<string, ReceptionLineInput>();
  for (const row of receivedInputs || []) {
    if (row?.productId) {
      inputMap.set(row.productId, row);
    }
  }

  let totalSentCount = 0;
  let totalReceivedCount = 0;
  let hasDiscrepancy = false;

  const updatedItems: TransferItem[] = transfer.items.map((item) => {
    const sent = Math.floor(Number(item.quantity || 0));
    const override = inputMap.get(item.productId);
    const rawRec = override !== undefined ? Number(override.receivedQuantity) : sent;
    if (!Number.isFinite(rawRec) || !Number.isInteger(rawRec) || rawRec < 0 || rawRec > sent) {
      throw new Error(
        `Quantité reçue invalide pour ${item.productName} : doit être un entier entre 0 et ${sent} (quantité expédiée).`
      );
    }

    const discrepancy = sent - rawRec;
    if (discrepancy > 0) {
      hasDiscrepancy = true;
    }

    totalSentCount += sent;
    totalReceivedCount += rawRec;

    return {
      ...item,
      receivedQuantity: rawRec,
      discrepancyQuantity: discrepancy,
      returnedQuantity: 0,
      itemObservation: String(override?.observation || '').trim(),
    };
  });

  if (hasDiscrepancy && String(receptionComment || '').trim().length < 3) {
    throw new Error(
      'Un commentaire détaillant l’anomalie (min. 3 caractères) est obligatoire lorsque les quantités reçues diffèrent des quantités expédiées.'
    );
  }

  return {
    updatedItems,
    totalSentCount,
    totalReceivedCount,
    hasDiscrepancy,
    reconciliationStatus: hasDiscrepancy ? 'A_RAPPROCHER' : 'NON_REQUIS',
  };
}

export interface AtomicTransferStore {
  products: Map<string, ProductModel>;
  stocks: Map<string, StockModel>;
  transfers: Map<string, TransferModel>;
  movements: Array<{
    movementType: string;
    locationId: string;
    productId: string;
    quantity: number;
    previousStock: number;
    newStock: number;
    referenceDocumentId: string;
    reason: string;
  }>;
  transferSequence: number;
  lock: Promise<void>;
}

async function withStoreLock<T>(store: AtomicTransferStore, fn: () => Promise<T> | T): Promise<T> {
  let release!: () => void;
  const prev = store.lock;
  store.lock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function executeCreateTransferInStore(
  store: AtomicTransferStore,
  actor: { id: string; displayName: string; matricule: string; role: UserRole },
  input: { destinationLocationId: string; items: RawTransferLineInput[]; notes?: string; nowMillis?: number }
): Promise<TransferModel> {
  if (!canRoleCreateTransfer(actor.role)) {
    throw new Error('Seul le Manager du dépôt (ou Super Admin) peut créer un transfert.');
  }

  return withStoreLock(store, () => {
    const nowMs = input.nowMillis ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const validated = validateTransferCreationLines(
      input.items,
      input.destinationLocationId,
      store.products,
      store.stocks
    );

    store.transferSequence += 1;
    const transferNumber = formatTransferNumber(store.transferSequence, nowMs);
    const id = `trf_${store.transferSequence}`;

    // Reserve stock at Depot ONLY (boutique stock untouched!)
    for (const item of validated.items) {
      const stockKey = `depot_principal_${item.productId}`;
      const cur = store.stocks.get(stockKey)!;
      const nextReserved = cur.reservedStock + item.quantity;
      store.stocks.set(stockKey, {
        ...cur,
        reservedStock: nextReserved,
        availableStock: cur.currentStock - nextReserved,
        updatedAt: nowIso,
      });
    }

    const tr: TransferModel = {
      id,
      transferNumber,
      sourceLocationId: 'depot_principal',
      sourceLocationName: getTransferLocationName('depot_principal'),
      destinationLocationId: input.destinationLocationId,
      destinationLocationName: getTransferLocationName(input.destinationLocationId),
      status: 'EN_ATTENTE',
      items: validated.items,
      totalItemsCount: validated.totalItemsCount,
      totalValue: validated.totalValue,
      createdBy: actor.id,
      createdByName: actor.displayName,
      createdByMatricule: actor.matricule,
      createdAt: nowIso,
      createdAtMillis: nowMs,
      notes: String(input.notes || '').trim(),
      reconciliationStatus: 'NON_REQUIS',
    };
    store.transfers.set(id, tr);
    return tr;
  });
}

export async function executeValidateTransferInStore(
  store: AtomicTransferStore,
  transferId: string,
  actor: { id: string; displayName: string; matricule: string; role: UserRole; assignedLocationId: string; isActive?: boolean },
  input?: { receivedItems?: ReceptionLineInput[]; receptionComment?: string; nowMillis?: number }
): Promise<TransferModel> {
  return withStoreLock(store, () => {
    const tr = store.transfers.get(transferId);
    if (!tr) throw new Error('Transfert introuvable.');
    const perm = canRoleApproveOrRejectTransfer(actor, tr);
    if (!perm.allowed) throw new Error(perm.reason || 'Validation refusée.');

    const nowMs = input?.nowMillis ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const plan = computeTransferValidationPlan(tr, input?.receivedItems, input?.receptionComment || '');

    for (const item of plan.updatedItems) {
      const received = Number(item.receivedQuantity ?? item.quantity);
      const depotKey = `depot_principal_${item.productId}`;
      const depotStock = store.stocks.get(depotKey);
      if (!depotStock) throw new Error(`Stock dépôt introuvable pour ${item.productName}.`);

      // Sortie définitive uniquement pour la quantité réellement reçue.
      // La réserve correspondant à l'écart manquant reste bloquée pour rapprochement physique : aucune quantité ne disparaît.
      const nextDepotCurrent = depotStock.currentStock - received;
      const nextDepotReserved = Math.max(0, depotStock.reservedStock - received);
      store.stocks.set(depotKey, {
        ...depotStock,
        currentStock: nextDepotCurrent,
        reservedStock: nextDepotReserved,
        availableStock: nextDepotCurrent - nextDepotReserved,
        updatedAt: nowIso,
      });

      if (received > 0) {
        store.movements.push({
          movementType: 'TRANSFERT_SORTIE',
          locationId: 'depot_principal',
          productId: item.productId,
          quantity: -received,
          previousStock: depotStock.currentStock,
          newStock: nextDepotCurrent,
          referenceDocumentId: tr.transferNumber,
          reason: `Expédition confirmée vers ${tr.destinationLocationId} (${received}/${item.quantity})`,
        });

        const destKey = `${tr.destinationLocationId}_${item.productId}`;
        const destStock = store.stocks.get(destKey);
        const prevDest = destStock ? destStock.currentStock : 0;
        const destReserved = destStock ? destStock.reservedStock : 0;
        const nextDest = prevDest + received;
        store.stocks.set(destKey, {
          id: destKey,
          locationId: tr.destinationLocationId,
          productId: item.productId,
          productReference: item.productReference,
          productName: item.productName,
          currentStock: nextDest,
          reservedStock: destReserved,
          availableStock: nextDest - destReserved,
          updatedAt: nowIso,
        });

        store.movements.push({
          movementType: 'TRANSFERT_ENTREE',
          locationId: tr.destinationLocationId,
          productId: item.productId,
          quantity: received,
          previousStock: prevDest,
          newStock: nextDest,
          referenceDocumentId: tr.transferNumber,
          reason: `Réception validée depuis Dépôt Principal (${received}/${item.quantity})`,
        });
      }
    }

    const updated: TransferModel = {
      ...tr,
      status: 'EFFECTUE',
      items: plan.updatedItems,
      totalReceivedCount: plan.totalReceivedCount,
      hasDiscrepancy: plan.hasDiscrepancy,
      reconciliationStatus: plan.reconciliationStatus,
      receptionComment: String(input?.receptionComment || '').trim(),
      validatedBy: actor.id,
      validatedByName: actor.displayName,
      validatedByMatricule: actor.matricule,
      validatedAt: nowIso,
      validatedAtMillis: nowMs,
    };
    store.transfers.set(transferId, updated);
    return updated;
  });
}

export async function executeRejectTransferInStore(
  store: AtomicTransferStore,
  transferId: string,
  actor: { id: string; displayName: string; matricule: string; role: UserRole; assignedLocationId: string; isActive?: boolean },
  input: { rejectionReason: string; observedItems?: ReceptionLineInput[]; nowMillis?: number }
): Promise<TransferModel> {
  if (!String(input.rejectionReason || '').trim() || String(input.rejectionReason).trim().length < 3) {
    throw new Error('Le motif du rejet (minimum 3 caractères) est obligatoire.');
  }

  return withStoreLock(store, () => {
    const tr = store.transfers.get(transferId);
    if (!tr) throw new Error('Transfert introuvable.');
    const perm = canRoleApproveOrRejectTransfer(actor, tr);
    if (!perm.allowed) throw new Error(perm.reason || 'Rejet refusé.');

    const nowMs = input.nowMillis ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const obsMap = new Map<string, ReceptionLineInput>();
    for (const row of input.observedItems || []) {
      if (row?.productId) obsMap.set(row.productId, row);
    }

    const updatedItems: TransferItem[] = tr.items.map((item) => {
      const depotKey = `depot_principal_${item.productId}`;
      const depotStock = store.stocks.get(depotKey);
      if (depotStock) {
        const nextReserved = Math.max(0, depotStock.reservedStock - item.quantity);
        store.stocks.set(depotKey, {
          ...depotStock,
          reservedStock: nextReserved,
          availableStock: depotStock.currentStock - nextReserved,
          updatedAt: nowIso,
        });
      }
      const obs = obsMap.get(item.productId);
      const observedQty = obs !== undefined ? Math.max(0, Math.min(item.quantity, Math.floor(Number(obs.receivedQuantity)))) : 0;
      return {
        ...item,
        receivedQuantity: observedQty,
        returnedQuantity: 0,
        discrepancyQuantity: item.quantity - observedQty,
        itemObservation: String(obs?.observation || '').trim(),
      };
    });

    const updated: TransferModel = {
      ...tr,
      status: 'REJETE',
      items: updatedItems,
      totalReceivedCount: updatedItems.reduce((s, it) => s + Number(it.receivedQuantity || 0), 0),
      hasDiscrepancy: true,
      reconciliationStatus: 'A_RAPPROCHER',
      rejectionReason: String(input.rejectionReason).trim(),
      receptionComment: String(input.rejectionReason).trim(),
      validatedBy: actor.id,
      validatedByName: actor.displayName,
      validatedByMatricule: actor.matricule,
      validatedAt: nowIso,
      validatedAtMillis: nowMs,
    };
    store.transfers.set(transferId, updated);
    return updated;
  });
}

export async function executeReconcileTransferInStore(
  store: AtomicTransferStore,
  transferId: string,
  actor: { id: string; displayName: string; matricule: string; role: UserRole },
  input: {
    lines: Array<{ productId: string; returnedQuantity: number; lostQuantity: number }>;
    reconciliationNotes: string;
    nowMillis?: number;
  }
): Promise<TransferModel> {
  if (!canRoleCreateTransfer(actor.role)) {
    throw new Error('Seul le Manager du dépôt ou le Super Administrateur peut effectuer le rapprochement physique.');
  }
  if (!String(input.reconciliationNotes || '').trim() || String(input.reconciliationNotes).trim().length < 3) {
    throw new Error('Une note de rapprochement physique (minimum 3 caractères) est obligatoire.');
  }

  return withStoreLock(store, () => {
    const tr = store.transfers.get(transferId);
    if (!tr) throw new Error('Transfert introuvable.');
    if (tr.reconciliationStatus !== 'A_RAPPROCHER') {
      throw new Error('Ce transfert ne nécessite pas de rapprochement ou a déjà été rapproché.');
    }

    const nowMs = input.nowMillis ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const lineMap = new Map(input.lines.map((l) => [l.productId, l]));

    const updatedItems = tr.items.map((item) => {
      const sent = item.quantity;
      const received = tr.status === 'REJETE' ? 0 : Number(item.receivedQuantity ?? sent);
      const toAccountFor = sent - received;
      if (toAccountFor <= 0) return item;

      const recLine = lineMap.get(item.productId);
      const returned = Math.floor(Number(recLine?.returnedQuantity ?? toAccountFor));
      const lost = Math.floor(Number(recLine?.lostQuantity ?? 0));

      if (returned < 0 || lost < 0 || returned + lost !== toAccountFor) {
        throw new Error(
          `Rapprochement invalide pour ${item.productName} : retourné (${returned}) + écart/perte (${lost}) doit égaler ${toAccountFor}.`
        );
      }

      const depotKey = `depot_principal_${item.productId}`;
      const depotStock = store.stocks.get(depotKey);
      if (depotStock) {
        // Pour un transfert EFFECTUE avec manquants : les unités manquantes étaient encore dans reservedStock -> on les libère ou on passe l'ajustement.
        const releaseRes = tr.status === 'REJETE' ? 0 : Math.min(depotStock.reservedStock, toAccountFor);
        const nextCurrent = Math.max(0, depotStock.currentStock - lost);
        const nextReserved = Math.max(0, depotStock.reservedStock - releaseRes);

        store.stocks.set(depotKey, {
          ...depotStock,
          currentStock: nextCurrent,
          reservedStock: nextReserved,
          availableStock: nextCurrent - nextReserved,
          updatedAt: nowIso,
        });

        if (lost > 0) {
          store.movements.push({
            movementType: 'AJUSTEMENT',
            locationId: 'depot_principal',
            productId: item.productId,
            quantity: -lost,
            previousStock: depotStock.currentStock,
            newStock: nextCurrent,
            referenceDocumentId: tr.transferNumber,
            reason: `Rapprochement physique ${tr.transferNumber} (${lost} non retourné/perdu) : ${input.reconciliationNotes}`,
          });
        }
      }

      return {
        ...item,
        returnedQuantity: returned,
        discrepancyQuantity: lost,
      };
    });

    const updated: TransferModel = {
      ...tr,
      items: updatedItems,
      reconciliationStatus: 'RAPPROCHE',
      reconciledBy: actor.id,
      reconciledByName: actor.displayName,
      reconciledAt: nowIso,
      reconciliationNotes: String(input.reconciliationNotes).trim(),
    };
    store.transfers.set(transferId, updated);
    return updated;
  });
}
