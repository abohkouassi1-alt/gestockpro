import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  ShoppingCart,
  Search,
  Plus,
  Minus,
  Trash2,
  CheckCircle2,
  Printer,
  AlertTriangle,
  Clock,
  MapPin,
  Package,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ProductModel,
  StockModel,
  PaymentMethod,
  PaymentSplit,
  SaleModel,
  LocationModel,
} from '../types';
import {
  formatFCFA,
  formatDateTimeAbidjan,
  createSale,
} from '../services/firebaseService';

interface POSViewProps {
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
  selectedLocationFilter?: string;
  onSaleCompleted?: (sale: SaleModel) => void;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `vte-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const POSView: React.FC<POSViewProps> = ({
  products,
  stocks,
  locations,
  selectedLocationFilter = 'ALL',
  onSaleCompleted,
}) => {
  const { currentUser, currentLocation } = useAuth();
  const isGlobalRole =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';

  const [selectedSiteId, setSelectedSiteId] = useState<string>(() => {
    if (!isGlobalRole) return currentUser?.assignedLocationId || 'boutique_1';
    if (selectedLocationFilter && selectedLocationFilter !== 'ALL') {
      return selectedLocationFilter;
    }
    return 'boutique_1';
  });

  useEffect(() => {
    if (!isGlobalRole && currentUser?.assignedLocationId) {
      setSelectedSiteId(currentUser.assignedLocationId);
    } else if (isGlobalRole && selectedLocationFilter && selectedLocationFilter !== 'ALL') {
      setSelectedSiteId(selectedLocationFilter);
      setCart([]);
    }
  }, [isGlobalRole, currentUser?.assignedLocationId, selectedLocationFilter]);

  const activeLocationId = isGlobalRole
    ? selectedSiteId
    : currentUser?.assignedLocationId || 'boutique_1';

  const activeLocationName = useMemo(() => {
    return (
      locations.find((l) => l.id === activeLocationId)?.name ||
      currentLocation?.name ||
      activeLocationId
    );
  }, [locations, activeLocationId, currentLocation]);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [showOutOfStock, setShowOutOfStock] = useState(false);

  // Panier
  const [cart, setCart] = useState<{ productId: string; quantity: number }[]>([]);
  const [clientName, setClientName] = useState('Client Comptant');
  const [clientPhone, setClientPhone] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('ESPECES');
  const [isMultiPayment, setIsMultiPayment] = useState(false);
  const [paymentSplits, setPaymentSplits] = useState<PaymentSplit[]>([
    { method: 'ESPECES', amount: 0 },
    { method: 'WAVE', amount: 0 },
  ]);
  const [amountReceived, setAmountReceived] = useState<number | ''>('');
  const [discount, setDiscount] = useState<number>(0);

  // Verrou synchrone + clé d'idempotence anti-double-clic / double décrémentation
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingLockRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());

  // Feedback inline (pas de window.alert)
  const [feedback, setFeedback] = useState<{
    type: 'error' | 'success' | 'warning';
    message: string;
  } | null>(null);

  // Ticket facture après validation serveur
  const [completedSale, setCompletedSale] = useState<SaleModel | null>(null);

  // Régénérer la clé d'idempotence uniquement lorsque le contenu de commande change
  useEffect(() => {
    idempotencyKeyRef.current = generateIdempotencyKey();
  }, [cart, activeLocationId, discount, paymentMethod, isMultiPayment, paymentSplits]);

  const locationStocks = useMemo(() => {
    return stocks.filter((s) => s.locationId === activeLocationId);
  }, [stocks, activeLocationId]);

  const categories = useMemo(() => {
    const set = new Set(products.filter((p) => p.isActive).map((p) => p.category));
    return Array.from(set).sort();
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products
      .filter((p) => {
        if (!p.isActive) return false;
        const stock = locationStocks.find((s) => s.productId === p.id);
        const available = stock ? Math.max(0, stock.currentStock - stock.reservedStock) : 0;
        if (!showOutOfStock && available <= 0) return false;
        const matchSearch =
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.reference.toLowerCase().includes(q) ||
          (p.characteristics || '').toLowerCase().includes(q);
        const matchCat = selectedCategory === 'ALL' || p.category === selectedCategory;
        return matchSearch && matchCat;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [products, locationStocks, searchTerm, selectedCategory, showOutOfStock]);

  const cartDetails = useMemo(() => {
    return cart
      .map((item) => {
        const product = products.find((p) => p.id === item.productId);
        if (!product) return null;
        const stock = locationStocks.find((s) => s.productId === item.productId);
        const available = stock ? Math.max(0, stock.currentStock - stock.reservedStock) : 0;
        return {
          ...item,
          product,
          available,
          total: item.quantity * product.sellingPrice,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [cart, products, locationStocks]);

  const subTotal = useMemo(() => {
    return cartDetails.reduce((sum, item) => sum + item.total, 0);
  }, [cartDetails]);

  const totalAmount = useMemo(() => {
    const safeDiscount = Math.max(0, Math.min(subTotal, Number(discount) || 0));
    return Math.max(0, subTotal - safeDiscount);
  }, [subTotal, discount]);

  const changeReturned = useMemo(() => {
    if (typeof amountReceived !== 'number' || amountReceived < totalAmount) return 0;
    return amountReceived - totalAmount;
  }, [amountReceived, totalAmount]);

  const handleSiteChange = (newSiteId: string) => {
    setSelectedSiteId(newSiteId);
    setCart([]);
    setFeedback(null);
  };

  const handleAddToCart = (productId: string) => {
    setFeedback(null);
    const product = products.find((p) => p.id === productId);
    if (!product || !product.isActive) {
      setFeedback({
        type: 'error',
        message: 'Article inactif ou indisponible à la vente.',
      });
      return;
    }

    const stock = locationStocks.find((s) => s.productId === productId);
    const available = stock ? Math.max(0, stock.currentStock - stock.reservedStock) : 0;
    if (available <= 0) {
      setFeedback({
        type: 'warning',
        message: `Rupture de stock pour ${product.name} sur ${activeLocationName}.`,
      });
      return;
    }

    setCart((prev) => {
      const existing = prev.find((i) => i.productId === productId);
      if (existing) {
        if (existing.quantity >= available) {
          setFeedback({
            type: 'warning',
            message: `Quantité maximale atteinte pour ${product.name} (${available} ${product.unit} disponible(s)).`,
          });
          return prev;
        }
        return prev.map((i) =>
          i.productId === productId ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [...prev, { productId, quantity: 1 }];
    });
  };

  const handleSetQty = (productId: string, requestedQty: number) => {
    setFeedback(null);
    const stock = locationStocks.find((s) => s.productId === productId);
    const available = stock ? Math.max(0, stock.currentStock - stock.reservedStock) : 0;
    const product = products.find((p) => p.id === productId);

    if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
      setCart((prev) => prev.filter((i) => i.productId !== productId));
      return;
    }

    const floored = Math.floor(requestedQty);
    if (floored > available) {
      setFeedback({
        type: 'error',
        message: `Stock insuffisant pour ${product?.name || 'cet article'} : demandé ${floored}, disponible ${available}.`,
      });
      setCart((prev) =>
        prev.map((i) =>
          i.productId === productId ? { ...i, quantity: Math.max(1, available) } : i
        )
      );
      return;
    }

    setCart((prev) =>
      prev.map((i) => (i.productId === productId ? { ...i, quantity: floored } : i))
    );
  };

  const handleRemoveFromCart = (productId: string) => {
    setCart((prev) => prev.filter((i) => i.productId !== productId));
  };

  const handleCheckout = async () => {
    if (!currentUser) return;
    if (submittingLockRef.current || isSubmitting) return;

    setFeedback(null);

    if (cartDetails.length === 0) {
      setFeedback({ type: 'error', message: 'Le panier est vide.' });
      return;
    }

    // Validation pré-envoi contre les stocks disponibles
    for (const line of cartDetails) {
      if (line.quantity <= 0) {
        setFeedback({
          type: 'error',
          message: `Quantité invalide pour ${line.product.name}.`,
        });
        return;
      }
      if (line.quantity > line.available) {
        setFeedback({
          type: 'error',
          message: `Stock insuffisant pour ${line.product.name} (${line.product.reference}). Disponible : ${line.available}, demandé : ${line.quantity}.`,
        });
        return;
      }
    }

    let finalBreakdown: PaymentSplit[] = [{ method: paymentMethod, amount: totalAmount }];
    if (isMultiPayment) {
      const cleanedSplits = paymentSplits
        .map((sp) => ({ method: sp.method, amount: Math.max(0, Math.round(Number(sp.amount || 0))) }))
        .filter((sp) => sp.amount > 0);
      if (cleanedSplits.length === 0) {
        setFeedback({
          type: 'error',
          message: 'Veuillez saisir au moins un montant de paiement supérieur à 0 FCFA.',
        });
        return;
      }
      const splitSum = cleanedSplits.reduce((acc, sp) => acc + sp.amount, 0);
      if (splitSum !== totalAmount) {
        setFeedback({
          type: 'error',
          message: `La somme des paiements mixtes (${formatFCFA(splitSum)}) doit être exactement égale au total (${formatFCFA(totalAmount)}).`,
        });
        return;
      }
      finalBreakdown = cleanedSplits;
    } else if (
      paymentMethod === 'ESPECES' &&
      typeof amountReceived === 'number' &&
      amountReceived < totalAmount
    ) {
      setFeedback({
        type: 'error',
        message: 'Le montant reçu en espèces est inférieur au total à payer.',
      });
      return;
    }

    submittingLockRef.current = true;
    setIsSubmitting(true);

    try {
      const sale = await createSale(
        {
          locationId: activeLocationId,
          clientName: clientName.trim() || 'Client Comptant',
          clientPhone: clientPhone.trim(),
          items: cartDetails.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
            unitPrice: i.product.sellingPrice,
          })),
          discount: Math.max(0, Math.min(subTotal, Number(discount) || 0)),
          paymentMethod: finalBreakdown[0]?.method || paymentMethod,
          paymentBreakdown: finalBreakdown,
          amountReceived:
            !isMultiPayment && typeof amountReceived === 'number' ? amountReceived : totalAmount,
          idempotencyKey: idempotencyKeyRef.current,
        },
        currentUser
      );

      setCompletedSale(sale);
      setCart([]);
      setAmountReceived('');
      setDiscount(0);
      setIsMultiPayment(false);
      setPaymentSplits([
        { method: 'ESPECES', amount: 0 },
        { method: 'WAVE', amount: 0 },
      ]);
      setClientName('Client Comptant');
      setClientPhone('');
      idempotencyKeyRef.current = generateIdempotencyKey();
      setFeedback({
        type: 'success',
        message: `Vente ${sale.invoiceNumber} validée et stock déduit atomiquement.`,
      });
      if (onSaleCompleted) onSaleCompleted(sale);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message:
          err?.message ||
          'Erreur lors de la validation de la vente. Aucun stock n’a été modifié.',
      });
    } finally {
      submittingLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto flex flex-col gap-4">
      {/* Top Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
              Caisse & Enregistrement des Ventes
            </h1>
            <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 border border-blue-200">
              <MapPin className="w-3.5 h-3.5 text-blue-600" />
              {activeLocationName}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Déstockage transactionnel atomique avec contrôle de disponibilité et protection anti-double-décrémentation
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isGlobalRole && (
            <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1.5">
              <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap">
                Emplacement de vente :
              </span>
              <select
                value={activeLocationId}
                onChange={(e) => handleSiteChange(e.target.value)}
                className="text-xs font-bold text-slate-800 bg-transparent focus:outline-none cursor-pointer"
              >
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs font-medium bg-amber-50 text-amber-900 border border-amber-200 px-3 py-1.5 rounded-xl">
            <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>
              Rectification autorisée : <strong>30 min</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : feedback.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle
                className={`w-4 h-4 shrink-0 ${
                  feedback.type === 'error' ? 'text-red-600' : 'text-amber-600'
                }`}
              />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Split: Catalogue (Left) & Panier (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Catalogue des articles disponibles */}
        <div className="lg:col-span-7 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 bg-white p-3 rounded-xl border border-slate-200">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Rechercher par nom, réf. ART ou caractéristique..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-semibold text-slate-700"
            >
              <option value="ALL">Toutes catégories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer whitespace-nowrap px-2">
              <input
                type="checkbox"
                checked={showOutOfStock}
                onChange={(e) => setShowOutOfStock(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Inclure ruptures
            </label>
          </div>

          {filteredProducts.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400">
              <Package className="w-10 h-10 mx-auto text-slate-300 mb-2" />
              <p className="text-xs font-bold text-slate-600">
                Aucun article disponible sur {activeLocationName}
              </p>
              <p className="text-[11px] mt-1">
                Vérifiez les filtres ou transférez du stock vers cet emplacement.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 max-h-[640px] overflow-y-auto pr-1">
              {filteredProducts.map((p) => {
                const stock = locationStocks.find((s) => s.productId === p.id);
                const available = stock
                  ? Math.max(0, stock.currentStock - stock.reservedStock)
                  : 0;
                const inCart = cart.find((i) => i.productId === p.id);

                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={available <= 0}
                    onClick={() => handleAddToCart(p.id)}
                    className={`text-left bg-white rounded-xl p-3.5 border transition flex flex-col justify-between ${
                      available <= 0
                        ? 'opacity-45 border-slate-200 cursor-not-allowed bg-slate-50'
                        : inCart
                        ? 'border-blue-600 ring-2 ring-blue-500/20 shadow-sm cursor-pointer'
                        : 'border-slate-200 hover:border-blue-400 hover:shadow-sm cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="flex justify-between items-start gap-2">
                        <span className="font-mono text-[10px] font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">
                          {p.reference}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded font-mono tabular-nums ${
                            available <= 0
                              ? 'bg-red-100 text-red-700'
                              : available <= p.minStockAlert
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          Dispo : {available} {p.unit}
                        </span>
                      </div>

                      <h3 className="font-bold text-xs text-slate-900 line-clamp-2 mt-2">
                        {p.name}
                      </h3>
                      <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                        {p.characteristics || p.category}
                      </p>
                    </div>

                    <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between">
                      <span className="font-black text-xs text-slate-900 font-mono tabular-nums">
                        {formatFCFA(p.sellingPrice)}
                      </span>
                      {inCart ? (
                        <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white font-bold text-[10px] font-mono tabular-nums">
                          × {inCart.quantity}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-blue-600">
                          + Ajouter
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Panier & Encaissement */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs flex flex-col overflow-hidden">
          <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-blue-600" />
              <span className="font-bold text-sm text-slate-900">Panier de vente</span>
              <span className="text-xs bg-blue-600 text-white font-bold px-2 py-0.5 rounded-full font-mono tabular-nums">
                {cart.reduce((a, b) => a + b.quantity, 0)}
              </span>
            </div>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => setCart([])}
                className="text-xs text-red-600 hover:underline font-semibold cursor-pointer"
              >
                Vider le panier
              </button>
            )}
          </div>

          {/* Lignes du panier */}
          <div className="p-4 space-y-3 divide-y divide-slate-100 max-h-[300px] overflow-y-auto">
            {cartDetails.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-slate-400 py-10">
                <ShoppingCart className="w-10 h-10 stroke-1 text-slate-300 mb-2" />
                <p className="text-xs font-semibold text-slate-500">Aucun article sélectionné</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Cliquez sur les articles disponibles à gauche
                </p>
              </div>
            ) : (
              cartDetails.map((item) => (
                <div
                  key={item.productId}
                  className="pt-3 first:pt-0 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] font-bold text-blue-700">
                        {item.product.reference}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        (Dispo : {item.available})
                      </span>
                    </div>
                    <p className="font-bold text-slate-800 truncate">{item.product.name}</p>
                    <p className="text-[10px] text-slate-500 truncate">
                      {item.product.characteristics || item.product.category} •{' '}
                      <span className="font-mono">{formatFCFA(item.product.sellingPrice)}</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex items-center border border-slate-300 rounded-lg overflow-hidden bg-slate-50">
                      <button
                        type="button"
                        onClick={() => handleSetQty(item.productId, item.quantity - 1)}
                        className="p-1.5 hover:bg-slate-200 text-slate-600 cursor-pointer"
                        aria-label="Diminuer"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={item.available}
                        value={item.quantity}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (e.target.value === '') return;
                          handleSetQty(item.productId, val);
                        }}
                        className="w-11 text-center font-bold font-mono tabular-nums text-slate-900 bg-white py-1 text-xs focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleSetQty(item.productId, item.quantity + 1)}
                        className="p-1.5 hover:bg-slate-200 text-slate-600 cursor-pointer"
                        aria-label="Augmenter"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    <span className="font-bold font-mono tabular-nums text-slate-900 w-24 text-right">
                      {formatFCFA(item.total)}
                    </span>

                    <button
                      type="button"
                      onClick={() => handleRemoveFromCart(item.productId)}
                      className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                      aria-label="Retirer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Formulaire encaissement */}
          <div className="p-4 border-t border-slate-200 bg-slate-50/70 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                  Client
                </label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Client Comptant"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                  Téléphone (optionnel)
                </label>
                <input
                  type="text"
                  value={clientPhone}
                  onChange={(e) => setClientPhone(e.target.value)}
                  placeholder="Ex: 07 00 00 00 00"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-bold text-[11px] text-slate-700">
                  Mode de paiement
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next = !isMultiPayment;
                    setIsMultiPayment(next);
                    if (next) {
                      setPaymentSplits([
                        { method: paymentMethod, amount: totalAmount },
                        { method: paymentMethod === 'ESPECES' ? 'WAVE' : 'ESPECES', amount: 0 },
                      ]);
                    }
                  }}
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-md border cursor-pointer transition ${
                    isMultiPayment
                      ? 'bg-blue-50 text-blue-800 border-blue-300'
                      : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {isMultiPayment ? 'Revenir au paiement unique' : '+ Paiement mixte (plusieurs modes)'}
                </button>
              </div>

              {!isMultiPayment ? (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[11px] font-bold">
                  {(
                    [
                      { id: 'ESPECES', label: 'Espèces' },
                      { id: 'WAVE', label: 'Wave' },
                      { id: 'ORANGE_MONEY', label: 'Orange M.' },
                      { id: 'MTN_MOMO', label: 'MTN MoMo' },
                      { id: 'VIREMENT', label: 'Virement' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setPaymentMethod(m.id)}
                      className={`py-1.5 px-2 rounded-lg border text-center transition cursor-pointer whitespace-nowrap ${
                        paymentMethod === m.id
                          ? 'bg-blue-700 text-white border-blue-700 shadow-xs'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-2 p-2.5 bg-white border border-blue-200 rounded-xl">
                  {paymentSplits.map((sp, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <select
                        value={sp.method}
                        onChange={(e) => {
                          const val = e.target.value as PaymentMethod;
                          setPaymentSplits((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, method: val } : row))
                          );
                        }}
                        className="flex-1 px-2 py-1.5 border border-slate-300 rounded-lg text-[11px] font-bold text-slate-800 bg-slate-50"
                      >
                        <option value="ESPECES">Espèces</option>
                        <option value="WAVE">Wave</option>
                        <option value="ORANGE_MONEY">Orange Money</option>
                        <option value="MTN_MOMO">MTN MoMo</option>
                        <option value="VIREMENT">Virement / Chèque</option>
                      </select>
                      <input
                        type="number"
                        min={0}
                        value={sp.amount || ''}
                        placeholder="Montant FCFA"
                        onChange={(e) => {
                          const amt = Math.max(0, Number(e.target.value) || 0);
                          setPaymentSplits((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, amount: amt } : row))
                          );
                        }}
                        className="w-28 px-2 py-1.5 border border-slate-300 rounded-lg font-mono font-bold text-xs text-right tabular-nums"
                      />
                      {paymentSplits.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPaymentSplits((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="flex items-center justify-between pt-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() => {
                        const used = paymentSplits.reduce((a, b) => a + (b.amount || 0), 0);
                        const rem = Math.max(0, totalAmount - used);
                        setPaymentSplits((prev) => [...prev, { method: 'ORANGE_MONEY', amount: rem }]);
                      }}
                      className="text-blue-700 font-bold hover:underline cursor-pointer"
                    >
                      + Ajouter un canal
                    </button>
                    {(() => {
                      const used = paymentSplits.reduce((a, b) => a + (b.amount || 0), 0);
                      const diff = totalAmount - used;
                      return (
                        <span
                          className={`font-mono font-bold ${
                            diff === 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {diff === 0
                            ? 'Répartition exacte (OK)'
                            : diff > 0
                            ? `Reste à répartir : ${formatFCFA(diff)}`
                            : `Excédent : ${formatFCFA(Math.abs(diff))}`}
                        </span>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-bold text-slate-600 block mb-0.5">
                  Remise (FCFA)
                </label>
                <input
                  type="number"
                  min={0}
                  max={subTotal}
                  value={discount || ''}
                  placeholder="0"
                  onChange={(e) => setDiscount(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono font-bold text-xs"
                />
              </div>

              {!isMultiPayment && paymentMethod === 'ESPECES' ? (
                <div>
                  <label className="text-[10px] font-bold text-blue-900 block mb-0.5">
                    Espèces reçues (FCFA)
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder={String(totalAmount)}
                    value={amountReceived}
                    onChange={(e) =>
                      setAmountReceived(e.target.value === '' ? '' : Number(e.target.value))
                    }
                    className="w-full px-2.5 py-1.5 bg-white border border-blue-300 rounded-lg font-mono font-bold text-xs"
                  />
                </div>
              ) : (
                <div className="flex items-end">
                  <div className="w-full px-2.5 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-[11px] text-slate-600 font-medium">
                    {isMultiPayment ? 'Encaissement multi-canaux exact' : 'Paiement électronique / virement exact'}
                  </div>
                </div>
              )}
            </div>

            {!isMultiPayment && paymentMethod === 'ESPECES' && typeof amountReceived === 'number' && (
              <div className="flex justify-between items-center px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-lg text-[11px]">
                <span className="font-bold text-blue-900">Monnaie à rendre :</span>
                <span className="font-mono font-black text-emerald-700 tabular-nums">
                  {formatFCFA(changeReturned)}
                </span>
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 space-y-1">
              <div className="flex justify-between text-xs text-slate-600">
                <span>Sous-total articles :</span>
                <span className="font-mono font-semibold tabular-nums">
                  {formatFCFA(subTotal)}
                </span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-xs text-red-600">
                  <span>Remise appliquée :</span>
                  <span className="font-mono font-semibold tabular-nums">
                    - {formatFCFA(Math.min(subTotal, discount))}
                  </span>
                </div>
              )}
              <div className="flex justify-between font-black text-base text-slate-900 pt-1">
                <span>Total Général :</span>
                <span className="font-mono text-blue-700 tabular-nums">
                  {formatFCFA(totalAmount)}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={isSubmitting || cartDetails.length === 0}
              onClick={handleCheckout}
              className="w-full bg-blue-700 hover:bg-blue-800 text-white py-3 rounded-xl font-black text-sm shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {isSubmitting
                  ? 'Validation serveur en cours...'
                  : `Valider la vente • ${formatFCFA(totalAmount)}`}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Modal Ticket de Caisse / Facture Détaillée */}
      {completedSale && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-blue-700 text-white font-black text-sm flex items-center justify-center">
                  G
                </div>
                <div>
                  <h2 className="font-black text-sm text-slate-900">GESTOCK PRO</h2>
                  <p className="text-[10px] text-slate-500">Reçu de vente officiel</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCompletedSale(null)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-3 border-b border-dashed border-slate-300 space-y-1 text-[11px]">
              <div className="flex justify-between">
                <span className="text-slate-500">Référence vente :</span>
                <span className="font-mono font-bold text-blue-700">
                  {completedSale.invoiceNumber}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Date & heure serveur :</span>
                <span className="font-mono text-slate-800">
                  {formatDateTimeAbidjan(completedSale.createdAtMillis)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Emplacement :</span>
                <span className="font-bold text-slate-800">
                  {completedSale.locationName || activeLocationName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Vendeur :</span>
                <span className="font-bold text-slate-800">{completedSale.sellerName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Client :</span>
                <span className="font-bold text-slate-800">{completedSale.clientName}</span>
              </div>
            </div>

            {/* Détails complets des articles vendus */}
            <div className="py-3 border-b border-dashed border-slate-300 max-h-56 overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-200">
                    <th className="text-left pb-1">Article / Caract.</th>
                    <th className="text-right pb-1">Qté</th>
                    <th className="text-right pb-1">P.U.</th>
                    <th className="text-right pb-1">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {completedSale.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 pr-2">
                        <div className="font-bold text-slate-800">{item.productName}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {item.productReference}
                          {item.characteristics ? ` • ${item.characteristics}` : ''}
                        </div>
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {item.quantity}
                      </td>
                      <td className="py-1.5 text-right font-mono tabular-nums">
                        {formatFCFA(item.unitPrice)}
                      </td>
                      <td className="py-1.5 text-right font-mono font-bold tabular-nums text-slate-900">
                        {formatFCFA(item.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="py-3 border-b border-slate-200 space-y-1 font-mono text-xs">
              <div className="flex justify-between font-black text-sm text-slate-900">
                <span>TOTAL GÉNÉRAL :</span>
                <span className="text-blue-700 tabular-nums">
                  {formatFCFA(completedSale.totalAmount)}
                </span>
              </div>
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>Paiement :</span>
                <span>
                  {completedSale.paymentBreakdown && completedSale.paymentBreakdown.length > 1
                    ? completedSale.paymentBreakdown
                        .map((sp) => `${sp.method}: ${formatFCFA(sp.amount)}`)
                        .join(' + ')
                    : completedSale.paymentMethod}
                </span>
              </div>
              {completedSale.changeReturned ? (
                <div className="flex justify-between text-[11px] text-emerald-700 font-bold">
                  <span>Monnaie rendue :</span>
                  <span>{formatFCFA(completedSale.changeReturned)}</span>
                </div>
              ) : null}
            </div>

            <div className="p-2.5 bg-blue-50 text-blue-900 rounded-lg text-[10px] text-center my-3 border border-blue-200">
              Vente enregistrée côté serveur et stock déduit. Rectifiable pendant{' '}
              <strong>30 minutes</strong> dans l’historique.
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimer reçu</span>
              </button>
              <button
                type="button"
                onClick={() => setCompletedSale(null)}
                className="flex-1 py-2.5 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold cursor-pointer whitespace-nowrap"
              >
                Nouvelle vente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
