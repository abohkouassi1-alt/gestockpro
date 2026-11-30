export type UserRole = 
  | 'super_admin' 
  | 'depot_manager' 
  | 'boutique_lead_seller' 
  | 'depot_seller';

export type PageId = 
  | 'dashboard'
  | 'articles'
  | 'depot'
  | 'boutiques'
  | 'ventes'
  | 'rapports'
  | 'transferts'
  | 'depenses'
  | 'finances'
  | 'personnel'
  | 'inventaires'
  | 'alertes'
  | 'historique'
  | 'parametres';

export interface LocationModel {
  id: string; // 'depot_principal' | 'boutique_1' | 'boutique_2'
  name: string;
  type: 'DEPOT' | 'BOUTIQUE';
  address: string;
  phone: string;
  isActive: boolean;
  createdAt: string;
}

export interface UserModel {
  id: string;
  matricule: string; // Format VND-00001
  firstName: string; // Prénom
  lastName: string;  // Nom
  displayName: string;
  email: string;
  phone: string;
  role: UserRole;
  assignedLocationId: string;
  isActive: boolean;
  mustChangePassword?: boolean;
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
  passwordResetAt?: string;
}

export type StockAlertFormulaMode = 'SUBTRACT' | 'PERCENTAGE' | 'MANUAL';

export type StockAlertLevel =
  | 'RUPTURE'
  | 'SOUS_MINIMUM'
  | 'FAIBLE'
  | 'NORMAL'
  | 'SURSTOCK'
  | 'NON_AFFECTE';

export interface StockAlertConfigModel {
  id: 'stock_alerts';
  formulaMode: StockAlertFormulaMode;
  subtractOffset: number; // Défaut : 3 -> qteMin = Math.max(0, qteMax - 3)
  percentageOfMax: number; // ex: 30 -> Math.max(0, Math.round(qteMax * 0.3))
  lowStockBuffer: number; // Marge au-dessus de qteMin considérée comme "Stock faible"
  updatedAt: string;
  updatedBy?: string;
}

export interface ProductModel {
  id: string;
  reference: string; // refART : Format serveur ART-000001
  name: string; // nomART
  characteristics: string; // caractART
  category: string; // catART
  unit: string; // Pièce, Carton, Sac, Paquet, etc.
  purchasePrice: number; // prixACHT (FCFA)
  sellingPrice: number; // prixVENT (FCFA)
  minStockAlert: number; // qteMin
  maxStock: number; // qteMax
  customMinFormula?: 'GLOBAL' | StockAlertFormulaMode;
  barcode?: string;
  isActive: boolean; // Statut actif ou inactif
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
}

export interface StockModel {
  id: string; // `${locationId}_${productId}`
  locationId: string;
  productId: string;
  productReference: string;
  productName: string;
  currentStock: number;
  reservedStock: number;
  availableStock: number;
  updatedAt: string;
}

export interface TransferItem {
  productId: string;
  productReference: string;
  productName: string;
  characteristics?: string;
  unit?: string;
  quantity: number; // Quantité expédiée
  receivedQuantity?: number; // Quantité réellement reçue
  returnedQuantity?: number; // Quantité physiquement retournée au dépôt (en cas de rejet ou écart)
  discrepancyQuantity?: number; // Écart non résolu ou perte constatée
  itemObservation?: string;
  unitPrice: number;
}

export type TransferStatus = 'EN_ATTENTE' | 'EFFECTUE' | 'VALIDE' | 'REJETE' | 'ANNULE';

export interface TransferModel {
  id: string;
  transferNumber: string; // TRF-2026-00001
  sourceLocationId: string;
  sourceLocationName?: string;
  destinationLocationId: string;
  destinationLocationName?: string;
  status: TransferStatus;
  items: TransferItem[];
  totalItemsCount: number;
  totalReceivedCount?: number;
  totalValue: number;
  createdBy: string;
  createdByName: string;
  createdByMatricule?: string;
  createdAt: string;
  createdAtMillis: number;
  validatedBy?: string;
  validatedByName?: string;
  validatedByMatricule?: string;
  validatedAt?: string;
  validatedAtMillis?: number;
  rejectionReason?: string;
  notes?: string;
  receptionComment?: string;
  hasDiscrepancy?: boolean;
  reconciliationStatus?: 'NON_REQUIS' | 'A_RAPPROCHER' | 'RAPPROCHE';
  reconciledBy?: string;
  reconciledByName?: string;
  reconciledAt?: string;
  reconciliationNotes?: string;
}

export type AppNotificationType =
  | 'TRANSFER_PENDING'
  | 'TRANSFER_RECEIVED'
  | 'TRANSFER_REJECTED'
  | 'TRANSFER_RECONCILED'
  | 'STOCK_LOW'
  | 'STOCK_OUT'
  | 'EXPENSE_CREATED'
  | 'DAILY_REPORT_AVAILABLE';

export interface AppNotificationModel {
  id: string;
  type: AppNotificationType;
  title: string;
  message: string;
  targetLocationId: string;
  targetRole: UserRole | 'ALL';
  targetPage?: PageId;
  transferId?: string;
  transferNumber?: string;
  productId?: string;
  productReference?: string;
  referenceNumber?: string;
  actorName?: string;
  isRead: boolean;
  createdAt: string;
  createdAtMillis: number;
}

export interface SaleItem {
  productId: string;
  productReference: string;
  productName: string;
  characteristics: string;
  unit?: string;
  quantity: number;
  unitPrice: number;
  unitPurchasePrice?: number; // Coût d'achat historique figé au moment de la vente (FCFA)
  costTotal?: number; // quantity * unitPurchasePrice
  total: number;
}

export type PaymentMethod = 'ESPECES' | 'WAVE' | 'ORANGE_MONEY' | 'MTN_MOMO' | 'VIREMENT' | 'AUTRE';

export interface PaymentSplit {
  method: PaymentMethod;
  amount: number;
}

export interface SaleModel {
  id: string;
  invoiceNumber: string; // Référence automatique serveur (ex: VTE-B1-000001)
  locationId: string;
  locationName?: string;
  sellerId: string;
  sellerName: string;
  sellerMatricule?: string;
  clientName?: string;
  clientPhone?: string;
  items: SaleItem[];
  subTotal: number;
  discount: number;
  totalAmount: number; // FCFA
  paymentMethod: PaymentMethod;
  paymentBreakdown?: PaymentSplit[]; // Support multi-paiements (ex: Espèces + Wave)
  amountReceived?: number;
  changeReturned?: number;
  status: 'COMPLETED' | 'CANCELLED';
  createdAt: string;
  createdAtMillis: number;
  isLocked: boolean;
  idempotencyKey?: string;
  notes?: string;
  modifiedAt?: string;
  modifiedBy?: string;
  cancellationReason?: string;
  cancelledBy?: string;
  cancelledAt?: string;
}

export interface DailyReportSaleSnapshot {
  saleId: string;
  invoiceNumber: string;
  createdAt: string;
  createdAtMillis: number;
  sellerName: string;
  clientName: string;
  paymentMethod: PaymentMethod;
  paymentBreakdown?: PaymentSplit[];
  totalAmount: number;
  items: SaleItem[];
}

export interface SalesReportModel {
  id: string;
  reference: string; // Ex: RPT-20261116-B1-0001
  locationId: string;
  locationName: string;
  reportDate: string; // JJ/MM/AAAA
  reportDateIso: string; // YYYY-MM-DD (Africa/Abidjan)
  sellerId: string;
  sellerName: string;
  sellerMatricule: string;
  saleIds: string[];
  salesSnapshot: DailyReportSaleSnapshot[];
  totalSalesCount: number;
  totalItemsQuantity: number;
  totalGeneral: number; // FCFA
  cashTotal: number;
  waveTotal: number;
  orangeTotal: number;
  mtnTotal: number;
  bankTransferTotal: number;
  openingCash: number;
  closingCashCounted: number;
  cashVariance: number;
  notes: string;
  status: 'ACTIF' | 'SUPPRIME';
  isDeleted: boolean;
  createdAt: string;
  createdAtMillis: number; // Date serveur utilisée pour la règle stricte des 30 minutes
  editableUntilMillis: number; // createdAtMillis + 1800000
  isLocked: boolean;
  updatedAt?: string;
  updatedBy?: string;
  deletedAt?: string;
  deletedBy?: string;
  deletedById?: string;
  deletionReason?: string;
}

export type ExpenseCategory =
  | 'TRANSPORT'
  | 'FOURNITURES'
  | 'LOYER'
  | 'ENTRETIEN'
  | 'SALAIRES'
  | 'MARKETING'
  | 'DIVERS';

export interface ExpenseModel {
  id: string;
  reference: string; // Format DEP-2026-00001
  locationId: string;
  locationName?: string;
  category: ExpenseCategory;
  amount: number; // FCFA
  description: string;
  receiptRef?: string; // Justificatif facultatif (numéro reçu / facture / note)
  paymentMethod?: PaymentMethod;
  recordedBy: string;
  recordedByName: string;
  recordedByMatricule?: string;
  date: string; // JJ/MM/AAAA
  time?: string; // HH:mm (Africa/Abidjan)
  createdAt?: string;
  createdAtMillis: number;
}

export interface BoutiqueTargetModel {
  id: string; // ${locationId}_${productId}
  locationId: 'boutique_1' | 'boutique_2';
  productId: string;
  productReference: string;
  productName: string;
  targetQuantity: number;
  updatedAt: string;
  updatedAtMillis: number;
  updatedBy: string;
}

export interface InventoryItemModel {
  productId: string;
  productReference: string;
  productName: string;
  characteristics?: string;
  theoreticalStock: number;
  physicalStock: number;
  reservedStock?: number;
  salesSinceLastInventory?: number;
  difference: number;
  unitValue: number;
  totalVarianceValue: number;
  reason?: string;
}

export interface InventorySessionModel {
  id: string;
  locationId: string;
  locationName?: string;
  sessionNumber: string; // INV-2026-00001
  status: 'EN_COURS' | 'VALIDE';
  conductedBy: string;
  conductedByName: string;
  conductedByMatricule?: string;
  items: InventoryItemModel[];
  totalItemsChecked?: number;
  discrepancyItemsCount?: number;
  totalVarianceItems: number;
  totalVarianceValue: number;
  notes?: string;
  date: string;
  createdAt?: string;
  createdAtMillis: number;
  validatedAt?: string;
}

export interface StockMovementModel {
  id: string;
  movementType: 'APPROVISIONNEMENT' | 'TRANSFERT_SORTIE' | 'TRANSFERT_ENTREE' | 'VENTE' | 'RETOUR_CLIENT' | 'AJUSTEMENT';
  locationId: string;
  productId: string;
  productReference?: string;
  productName: string;
  quantity: number;
  previousStock: number;
  newStock: number;
  referenceDocumentId: string;
  operatorId: string;
  operatorName: string;
  operatorMatricule?: string;
  reason: string;
  createdAt: string;
  createdAtMillis: number;
}

export interface AuditLogModel {
  id: string;
  userId: string;
  userName?: string;
  userEmail: string;
  userMatricule?: string;
  userRole: string;
  action: string;
  locationId?: string;
  locationName?: string;
  targetResource: string;
  previousValue?: Record<string, any> | string | number | null;
  newValue?: Record<string, any> | string | number | null;
  reason?: string | null;
  details: Record<string, any>;
  timestamp: string;
  timestampMillis: number;
}
