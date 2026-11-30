import React, { useState, useMemo, useRef } from 'react';
import {
  Package,
  Plus,
  Search,
  Filter,
  Edit3,
  Eye,
  SlidersHorizontal,
  Upload,
  Download,
  FileSpreadsheet,
  FileText,
  History,
  Settings2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Building2,
  Store,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  Info,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  LocationModel,
  ProductModel,
  StockAlertConfigModel,
  StockAlertFormulaMode,
  StockAlertLevel,
  StockModel,
  StockMovementModel,
} from '../types';
import {
  formatFCFA,
  formatDateAbidjan,
  formatDateTimeAbidjan,
  createProduct,
  updateProduct,
  importProductsBatch,
  adjustStock,
  saveStockAlertConfig,
  getNextProductReference,
} from '../services/firebaseService';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  calculateMinQuantity,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from '../utils/stockAlerts';
import {
  downloadArticleImportTemplate,
  parseArticlesExcelFile,
  exportArticlesToExcel,
  exportArticlesToPdf,
  exportStocksToExcel,
  exportStocksToPdf,
  exportMovementsToExcel,
  exportMovementsToPdf,
  ExcelImportParseResult,
} from '../utils/exportImport';
import { Modal } from '../components/common/Modal';
import { Card } from '../components/common/Card';
import { StatCard } from '../components/common/StatCard';

interface ArticlesPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
  movements: StockMovementModel[];
  alertConfig: StockAlertConfigModel;
}

type ActiveTab = 'CATALOGUE' | 'STOCKS' | 'MOUVEMENTS' | 'FORMULE';

const ITEMS_PER_PAGE = 10;

export const ArticlesPage: React.FC<ArticlesPageProps> = ({
  products,
  stocks,
  locations,
  movements,
  alertConfig,
}) => {
  const { currentUser } = useAuth();
  const canManageCatalog =
    currentUser?.role === 'super_admin' || currentUser?.role === 'depot_manager';
  const canAdjustAnySite = canManageCatalog;
  const isScopedLeadSeller = currentUser?.role === 'boutique_lead_seller';
  const isDepotSeller = currentUser?.role === 'depot_seller';

  const [activeTab, setActiveTab] = useState<ActiveTab>('CATALOGUE');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters & Pagination — Catalogue
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIF' | 'INACTIF'>('ALL');
  const [catalogPage, setCatalogPage] = useState(1);

  // Filters & Pagination — Stocks
  const defaultStockLoc =
    isScopedLeadSeller || isDepotSeller
      ? currentUser?.assignedLocationId || 'boutique_1'
      : 'ALL';
  const [stockLocFilter, setStockLocFilter] = useState<string>(defaultStockLoc);
  const [stockAlertFilter, setStockAlertFilter] = useState<'ALL' | StockAlertLevel>('ALL');
  const [stockPage, setStockPage] = useState(1);

  // Filters & Pagination — Mouvements
  const [movSearch, setMovSearch] = useState('');
  const [movTypeFilter, setMovTypeFilter] = useState('ALL');
  const [movLocFilter, setMovLocFilter] = useState(
    isScopedLeadSeller || isDepotSeller ? currentUser?.assignedLocationId || 'ALL' : 'ALL'
  );
  const [movPage, setMovPage] = useState(1);

  // Modals: Create / Edit
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductModel | null>(null);
  const [previewRef, setPreviewRef] = useState('ART-000001');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('Ordinateurs Portables');
  const [formCharacteristics, setFormCharacteristics] = useState('');
  const [formUnit, setFormUnit] = useState('Pièce');
  const [formPurchasePrice, setFormPurchasePrice] = useState<number>(2000);
  const [formSellingPrice, setFormSellingPrice] = useState<number>(3000);
  const [formMaxStock, setFormMaxStock] = useState<number>(20);
  const [formCustomFormula, setFormCustomFormula] = useState<'GLOBAL' | StockAlertFormulaMode>('GLOBAL');
  const [formManualMin, setFormManualMin] = useState<number>(17);
  const [formIsActive, setFormIsActive] = useState<boolean>(true);
  const [formInitialDepotStock, setFormInitialDepotStock] = useState<number>(0);
  const [isSubmittingProduct, setIsSubmittingProduct] = useState(false);

  // Modal: Consult Details
  const [viewedProduct, setViewedProduct] = useState<ProductModel | null>(null);

  // Modal: Stock Adjustment (Authorized & Justified)
  const [adjustTarget, setAdjustTarget] = useState<{
    product: ProductModel;
    locationId: string;
    currentQty: number;
  } | null>(null);
  const [adjustNewQty, setAdjustNewQty] = useState<number>(0);
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustType, setAdjustType] = useState<'AJUSTEMENT' | 'APPROVISIONNEMENT'>('AJUSTEMENT');
  const [isAdjusting, setIsAdjusting] = useState(false);

  // Modal: Excel Import
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importParseResult, setImportParseResult] = useState<ExcelImportParseResult | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  // Tab 4: Formula Configuration State
  const [cfgMode, setCfgMode] = useState<StockAlertFormulaMode>(alertConfig.formulaMode);
  const [cfgOffset, setCfgOffset] = useState<number>(alertConfig.subtractOffset);
  const [cfgPercent, setCfgPercent] = useState<number>(alertConfig.percentageOfMax);
  const [cfgBuffer, setCfgBuffer] = useState<number>(alertConfig.lowStockBuffer);
  const [simMax, setSimMax] = useState<number>(20);
  const [simStock, setSimStock] = useState<number>(17);
  const [isSavingCfg, setIsSavingCfg] = useState(false);

  const showMessage = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 6000);
  };

  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return Array.from(set).sort();
  }, [products]);

  const computedFormQteMin = useMemo(() => {
    if (formCustomFormula === 'MANUAL' || (formCustomFormula === 'GLOBAL' && alertConfig.formulaMode === 'MANUAL')) {
      return Math.max(0, Math.min(Math.max(0, formMaxStock), Math.floor(formManualMin || 0)));
    }
    const modeToUse = formCustomFormula === 'GLOBAL' ? alertConfig.formulaMode : formCustomFormula;
    return calculateMinQuantity(formMaxStock, { ...alertConfig, formulaMode: modeToUse });
  }, [formMaxStock, formCustomFormula, formManualMin, alertConfig]);

  // Catalogue filtering + pagination
  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products.filter((p) => {
      const matchSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.reference.toLowerCase().includes(q) ||
        (p.characteristics || '').toLowerCase().includes(q);
      const matchCat = selectedCategory === 'ALL' || p.category === selectedCategory;
      const matchStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'ACTIF' ? p.isActive : !p.isActive);
      return matchSearch && matchCat && matchStatus;
    });
  }, [products, searchTerm, selectedCategory, statusFilter]);

  const totalCatalogPages = Math.max(1, Math.ceil(filteredProducts.length / ITEMS_PER_PAGE));
  const pagedProducts = useMemo(() => {
    const safePage = Math.min(catalogPage, totalCatalogPages);
    const start = (safePage - 1) * ITEMS_PER_PAGE;
    return filteredProducts.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredProducts, catalogPage, totalCatalogPages]);

  // Helper to get stock for a product & location
  const getSiteStock = (productId: string, locationId: string): StockModel | undefined => {
    return stocks.find((s) => s.productId === productId && s.locationId === locationId);
  };

  // Stock Tab rows (per location or consolidated)
  const visibleLocations = useMemo(() => {
    if (isScopedLeadSeller || isDepotSeller) {
      return locations.filter((l) => l.id === currentUser?.assignedLocationId);
    }
    if (stockLocFilter !== 'ALL') {
      return locations.filter((l) => l.id === stockLocFilter);
    }
    return locations;
  }, [locations, stockLocFilter, isScopedLeadSeller, isDepotSeller, currentUser]);

  const stockRows = useMemo(() => {
    const rows: Array<{
      product: ProductModel;
      location: LocationModel;
      stock: StockModel | undefined;
      qteMin: number;
      qteMax: number;
      evaluation: ReturnType<typeof evaluateLocationStockStatus>;
    }> = [];

    for (const prod of filteredProducts) {
      const { qteMin, qteMax } = getEffectiveThresholds(prod, alertConfig);
      for (const loc of visibleLocations) {
        const st = getSiteStock(prod.id, loc.id);
        const evalRes = evaluateLocationStockStatus(
          st ? st.currentStock : null,
          qteMin,
          qteMax,
          alertConfig
        );
        if (stockAlertFilter !== 'ALL' && evalRes.level !== stockAlertFilter) {
          continue;
        }
        rows.push({
          product: prod,
          location: loc,
          stock: st,
          qteMin,
          qteMax,
          evaluation: evalRes,
        });
      }
    }
    return rows;
  }, [filteredProducts, visibleLocations, stocks, alertConfig, stockAlertFilter]);

  const totalStockPages = Math.max(1, Math.ceil(stockRows.length / ITEMS_PER_PAGE));
  const pagedStockRows = useMemo(() => {
    const safePage = Math.min(stockPage, totalStockPages);
    const start = (safePage - 1) * ITEMS_PER_PAGE;
    return stockRows.slice(start, start + ITEMS_PER_PAGE);
  }, [stockRows, stockPage, totalStockPages]);

  // Movements filtering + pagination
  const filteredMovements = useMemo(() => {
    const q = movSearch.trim().toLowerCase();
    return movements.filter((m) => {
      if (isScopedLeadSeller || isDepotSeller) {
        if (m.locationId !== currentUser?.assignedLocationId) return false;
      } else if (movLocFilter !== 'ALL' && m.locationId !== movLocFilter) {
        return false;
      }
      if (movTypeFilter !== 'ALL' && m.movementType !== movTypeFilter) return false;
      if (!q) return true;
      return (
        m.productName.toLowerCase().includes(q) ||
        (m.productReference || '').toLowerCase().includes(q) ||
        m.reason.toLowerCase().includes(q) ||
        m.operatorName.toLowerCase().includes(q) ||
        m.referenceDocumentId.toLowerCase().includes(q)
      );
    });
  }, [movements, movSearch, movTypeFilter, movLocFilter, isScopedLeadSeller, isDepotSeller, currentUser]);

  const totalMovPages = Math.max(1, Math.ceil(filteredMovements.length / ITEMS_PER_PAGE));
  const pagedMovements = useMemo(() => {
    const safePage = Math.min(movPage, totalMovPages);
    const start = (safePage - 1) * ITEMS_PER_PAGE;
    return filteredMovements.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredMovements, movPage, totalMovPages]);

  // KPI metrics
  const kpiStats = useMemo(() => {
    const activeCount = products.filter((p) => p.isActive).length;
    const totalUnits = stocks.reduce((acc, s) => acc + s.currentStock, 0);
    const totalValuation = stocks.reduce((acc, s) => {
      const p = products.find((prod) => prod.id === s.productId);
      return acc + s.currentStock * (p?.purchasePrice || 0);
    }, 0);

    let alertsCount = 0;
    for (const st of stocks) {
      const p = products.find((prod) => prod.id === st.productId);
      if (!p || !p.isActive) continue;
      const { qteMin, qteMax } = getEffectiveThresholds(p, alertConfig);
      const ev = evaluateLocationStockStatus(st.currentStock, qteMin, qteMax, alertConfig);
      if (ev.isAlert) alertsCount++;
    }
    return { activeCount, totalUnits, totalValuation, alertsCount };
  }, [products, stocks, alertConfig]);

  // Open Create Modal
  const handleOpenCreate = async () => {
    setEditingProduct(null);
    setFormName('');
    setFormCategory(categories[0] || 'Matériaux de Construction');
    setFormCharacteristics('');
    setFormUnit('Pièce');
    setFormPurchasePrice(2000);
    setFormSellingPrice(3000);
    setFormMaxStock(20);
    setFormCustomFormula('GLOBAL');
    setFormManualMin(calculateMinQuantity(20, alertConfig));
    setFormIsActive(true);
    setFormInitialDepotStock(0);
    setPreviewRef('Chargement...');
    setShowProductModal(true);
    const nextRef = await getNextProductReference();
    setPreviewRef(nextRef);
  };

  // Open Edit Modal
  const handleOpenEdit = (prod: ProductModel) => {
    setEditingProduct(prod);
    setPreviewRef(prod.reference);
    setFormName(prod.name);
    setFormCategory(prod.category);
    setFormCharacteristics(prod.characteristics || '');
    setFormUnit(prod.unit || 'Pièce');
    setFormPurchasePrice(prod.purchasePrice);
    setFormSellingPrice(prod.sellingPrice);
    setFormMaxStock(prod.maxStock ?? Math.max(prod.minStockAlert + 3, 10));
    setFormCustomFormula(prod.customMinFormula || 'GLOBAL');
    setFormManualMin(prod.minStockAlert);
    setFormIsActive(prod.isActive);
    setFormInitialDepotStock(0);
    setShowProductModal(true);
  };

  const handleProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    try {
      setIsSubmittingProduct(true);
      if (editingProduct) {
        const updated = await updateProduct(
          editingProduct.id,
          {
            name: formName,
            category: formCategory,
            characteristics: formCharacteristics,
            unit: formUnit,
            purchasePrice: Number(formPurchasePrice),
            sellingPrice: Number(formSellingPrice),
            maxStock: Number(formMaxStock),
            minStockAlert: computedFormQteMin,
            customMinFormula: formCustomFormula,
            isActive: formIsActive,
          },
          currentUser
        );
        showMessage('success', `Article ${updated.reference} (${updated.name}) mis à jour avec succès.`);
      } else {
        const created = await createProduct(
          {
            name: formName,
            category: formCategory,
            characteristics: formCharacteristics,
            unit: formUnit,
            purchasePrice: Number(formPurchasePrice),
            sellingPrice: Number(formSellingPrice),
            maxStock: Number(formMaxStock),
            minStockAlert: computedFormQteMin,
            customMinFormula: formCustomFormula,
            isActive: formIsActive,
          },
          Number(formInitialDepotStock),
          currentUser
        );
        showMessage(
          'success',
          `Article créé avec la référence serveur ${created.reference} (Dépôt : ${formInitialDepotStock} ${created.unit}).`
        );
      }
      setShowProductModal(false);
    } catch (err: any) {
      showMessage('error', err.message || 'Erreur lors de l’enregistrement.');
    } finally {
      setIsSubmittingProduct(false);
    }
  };

  const canUserAdjustLocation = (locationId: string): boolean => {
    if (!currentUser) return false;
    if (canAdjustAnySite) return true;
    if (currentUser.role === 'boutique_lead_seller' && currentUser.assignedLocationId === locationId) {
      return true;
    }
    return false;
  };

  const handleOpenAdjust = (product: ProductModel, locationId: string, currentQty: number) => {
    setAdjustTarget({ product, locationId, currentQty });
    setAdjustNewQty(currentQty);
    setAdjustReason('');
    setAdjustType('AJUSTEMENT');
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !adjustTarget) return;
    try {
      setIsAdjusting(true);
      await adjustStock(
        adjustTarget.locationId,
        adjustTarget.product.id,
        Number(adjustNewQty),
        adjustReason,
        currentUser,
        adjustType
      );
      showMessage(
        'success',
        `Stock de ${adjustTarget.product.reference} ajusté à ${adjustNewQty} ${adjustTarget.product.unit} avec mouvement historisé.`
      );
      setAdjustTarget(null);
    } catch (err: any) {
      showMessage('error', err.message || 'Erreur lors de l’ajustement du stock.');
    } finally {
      setIsAdjusting(false);
    }
  };

  const handleExcelFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseArticlesExcelFile(file, alertConfig);
      setImportParseResult(parsed);
      setShowImportModal(true);
    } catch (err: any) {
      showMessage('error', `Impossible de lire le fichier Excel : ${err.message}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!currentUser || !importParseResult || importParseResult.validRows.length === 0) return;
    try {
      setIsImporting(true);
      const res = await importProductsBatch(importParseResult.validRows, currentUser);
      setShowImportModal(false);
      setImportParseResult(null);
      showMessage(
        'success',
        `${res.importedCount} article(s) importé(s) avec références serveur ART-xxxxxx et placés au Dépôt Principal.`
      );
    } catch (err: any) {
      showMessage('error', err.message || 'Erreur lors de l’importation Excel.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleSaveAlertFormula = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    try {
      setIsSavingCfg(true);
      await saveStockAlertConfig(
        {
          formulaMode: cfgMode,
          subtractOffset: Math.max(0, Math.floor(Number(cfgOffset))),
          percentageOfMax: Math.max(0, Math.min(100, Number(cfgPercent))),
          lowStockBuffer: Math.max(0, Math.floor(Number(cfgBuffer))),
        },
        currentUser
      );
      showMessage('success', 'Formule de calcul des seuils et alertes mise à jour sur Firestore.');
    } catch (err: any) {
      showMessage('error', err.message || 'Erreur lors de la sauvegarde.');
    } finally {
      setIsSavingCfg(false);
    }
  };

  const simQteMin = useMemo(() => {
    return calculateMinQuantity(simMax, {
      formulaMode: cfgMode,
      subtractOffset: cfgOffset,
      percentageOfMax: cfgPercent,
      lowStockBuffer: cfgBuffer,
    });
  }, [simMax, cfgMode, cfgOffset, cfgPercent, cfgBuffer]);

  const simEval = useMemo(() => {
    return evaluateLocationStockStatus(simStock, simQteMin, simMax, {
      lowStockBuffer: cfgBuffer,
    });
  }, [simStock, simQteMin, simMax, cfgBuffer]);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Articles & Gestion des Stocks
            </h1>
            <span className="text-xs bg-blue-100 text-blue-800 font-bold px-2.5 py-0.5 rounded-full font-mono">
              {products.length} références
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Références serveur <span className="font-mono font-bold">ART-000001</span> • Stocks indépendants Dépôt / Boutique 1 / Boutique 2 • Mouvements tracés
          </p>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          {canManageCatalog && (
            <>
              <button
                type="button"
                onClick={() => downloadArticleImportTemplate(alertConfig)}
                className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
                title="Télécharger le modèle Excel d’importation"
              >
                <Download className="w-3.5 h-3.5 text-blue-600" />
                <span>Modèle Excel</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleExcelFileSelected}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-600" />
                <span>Importer Excel</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => {
              if (activeTab === 'STOCKS') {
                exportStocksToExcel(filteredProducts, stocks, visibleLocations, alertConfig, stockLocFilter);
              } else if (activeTab === 'MOUVEMENTS') {
                exportMovementsToExcel(filteredMovements, locations);
              } else {
                exportArticlesToExcel(filteredProducts, stocks, alertConfig);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold transition cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Excel</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeTab === 'STOCKS') {
                const scopeName = stockLocFilter === 'ALL'
                  ? 'Réseau Multi-Sites'
                  : (locations.find((l) => l.id === stockLocFilter)?.name || stockLocFilter);
                exportStocksToPdf(filteredProducts, stocks, visibleLocations, alertConfig, scopeName);
              } else if (activeTab === 'MOUVEMENTS') {
                exportMovementsToPdf(filteredMovements, locations);
              } else {
                exportArticlesToPdf(filteredProducts, stocks, alertConfig);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-xl text-xs font-bold transition cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>PDF</span>
          </button>

          {canManageCatalog && (
            <button
              type="button"
              onClick={handleOpenCreate}
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-md shadow-blue-600/20 transition cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
              <span>Nouvel Article</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <XCircle className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Articles Actifs"
          value={`${kpiStats.activeCount} / ${products.length}`}
          subValue="Catalogue central multi-sites"
          icon={Package}
          variant="blue"
        />
        <StatCard
          label="Stock Total Réseau"
          value={`${kpiStats.totalUnits.toLocaleString('fr-FR')} unités`}
          subValue="Cumul Dépôt + Boutique 1 + Boutique 2"
          icon={Building2}
          variant="slate"
        />
        <StatCard
          label="Valorisation (prixACHT)"
          value={formatFCFA(kpiStats.totalValuation)}
          subValue="Valeur d’achat immobilisée en stock"
          icon={SlidersHorizontal}
          variant="emerald"
        />
        <StatCard
          label="Alertes Multi-Sites"
          value={kpiStats.alertsCount}
          subValue="Ruptures, sous-min, faibles ou surstocks"
          icon={AlertTriangle}
          variant={kpiStats.alertsCount > 0 ? 'red' : 'emerald'}
          pulse={kpiStats.alertsCount > 0}
        />
      </div>

      {/* Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white p-1.5 rounded-2xl border border-slate-200 shadow-2xs w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('CATALOGUE')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'CATALOGUE'
              ? 'bg-blue-700 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Package className="w-3.5 h-3.5" />
          <span>Catalogue ({filteredProducts.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('STOCKS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'STOCKS'
              ? 'bg-blue-700 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Store className="w-3.5 h-3.5" />
          <span>Stocks par Emplacement</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('MOUVEMENTS')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'MOUVEMENTS'
              ? 'bg-blue-700 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Mouvements ({filteredMovements.length})</span>
        </button>

        {canManageCatalog && (
          <button
            type="button"
            onClick={() => {
              setCfgMode(alertConfig.formulaMode);
              setCfgOffset(alertConfig.subtractOffset);
              setCfgPercent(alertConfig.percentageOfMax);
              setCfgBuffer(alertConfig.lowStockBuffer);
              setActiveTab('FORMULE');
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === 'FORMULE'
                ? 'bg-red-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Formule Alertes (qteMin)</span>
          </button>
        )}
      </div>

      {/* TAB 1 & TAB 2 SHARED SEARCH / CATEGORY FILTER */}
      {(activeTab === 'CATALOGUE' || activeTab === 'STOCKS') && (
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCatalogPage(1);
                setStockPage(1);
              }}
              placeholder="Rechercher par nomART, refART (ART-...)..."
              className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value);
                  setCatalogPage(1);
                  setStockPage(1);
                }}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold text-slate-700"
              >
                <option value="ALL">Toutes catégories (catART)</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'ALL' | 'ACTIF' | 'INACTIF');
                setCatalogPage(1);
              }}
              className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold text-slate-700"
            >
              <option value="ALL">Tous statuts</option>
              <option value="ACTIF">Actifs uniquement</option>
              <option value="INACTIF">Inactifs uniquement</option>
            </select>

            {activeTab === 'STOCKS' && (
              <>
                {!isScopedLeadSeller && !isDepotSeller && (
                  <select
                    value={stockLocFilter}
                    onChange={(e) => {
                      setStockLocFilter(e.target.value);
                      setStockPage(1);
                    }}
                    className="text-xs bg-blue-50 border border-blue-200 rounded-lg px-3 py-1.5 font-bold text-blue-900"
                  >
                    <option value="ALL">Tous les emplacements (3 sites)</option>
                    {locations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.name}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  value={stockAlertFilter}
                  onChange={(e) => {
                    setStockAlertFilter(e.target.value as 'ALL' | StockAlertLevel);
                    setStockPage(1);
                  }}
                  className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-bold text-slate-800"
                >
                  <option value="ALL">Tous niveaux d’alerte</option>
                  <option value="RUPTURE">Rupture</option>
                  <option value="SOUS_MINIMUM">Stock sous le minimum</option>
                  <option value="FAIBLE">Stock faible</option>
                  <option value="NORMAL">Stock normal</option>
                  <option value="SURSTOCK">Stock supérieur au maximum</option>
                  <option value="NON_AFFECTE">Non présent sur le site</option>
                </select>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 1: CATALOGUE */}
      {activeTab === 'CATALOGUE' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">refART</th>
                  <th className="py-3 px-4">nomART & caractART</th>
                  <th className="py-3 px-4">catART</th>
                  <th className="py-3 px-4">prixACHT / prixVENT</th>
                  <th className="py-3 px-4 text-center">qteMin / qteMax</th>
                  <th className="py-3 px-4 text-center">Dépôt / B1 / B2</th>
                  <th className="py-3 px-4 text-center">Stock Total</th>
                  <th className="py-3 px-4 text-center">Statut</th>
                  <th className="py-3 px-4 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedProducts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      Aucun article ne correspond aux critères de recherche.
                    </td>
                  </tr>
                ) : (
                  pagedProducts.map((p) => {
                    const { qteMin, qteMax } = getEffectiveThresholds(p, alertConfig);
                    const depotSt = getSiteStock(p.id, 'depot_principal');
                    const b1St = getSiteStock(p.id, 'boutique_1');
                    const b2St = getSiteStock(p.id, 'boutique_2');
                    const totalQty =
                      (depotSt?.currentStock || 0) +
                      (b1St?.currentStock || 0) +
                      (b2St?.currentStock || 0);

                    return (
                      <tr key={p.id} className={`hover:bg-slate-50/80 transition ${!p.isActive ? 'opacity-60 bg-slate-50/50' : ''}`}>
                        <td className="py-3 px-4 font-mono font-bold text-blue-700 whitespace-nowrap">
                          <div>{p.reference}</div>
                          <div className="text-[10px] text-slate-400 font-normal">
                            {formatDateAbidjan(p.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-bold text-slate-900">{p.name}</div>
                          <div className="text-[11px] text-slate-500 line-clamp-1">
                            {p.characteristics || 'Aucune caractéristique renseignée'} • {p.unit}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px] font-medium">
                            {p.category}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono whitespace-nowrap">
                          <div className="text-slate-500 text-[11px]">A : {formatFCFA(p.purchasePrice)}</div>
                          <div className="font-bold text-slate-900">V : {formatFCFA(p.sellingPrice)}</div>
                        </td>
                        <td className="py-3 px-4 text-center font-mono">
                          <span className="font-bold text-amber-700">{qteMin}</span>
                          <span className="text-slate-400"> / </span>
                          <span className="font-bold text-blue-800">{qteMax}</span>
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-[11px] whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 font-bold" title="Dépôt Principal">
                            D:{depotSt ? depotSt.currentStock : 0}
                          </span>{' '}
                          {(!isDepotSeller && (!isScopedLeadSeller || currentUser?.assignedLocationId === 'boutique_1')) && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold" title="Boutique 1">
                              B1:{b1St ? b1St.currentStock : '—'}
                            </span>
                          )}{' '}
                          {(!isDepotSeller && (!isScopedLeadSeller || currentUser?.assignedLocationId === 'boutique_2')) && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold" title="Boutique 2">
                              B2:{b2St ? b2St.currentStock : '—'}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center font-mono font-black text-slate-900">
                          {totalQty} {p.unit}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              p.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {p.isActive ? 'Actif' : 'Inactif'}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setViewedProduct(p)}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-blue-100 text-slate-700 hover:text-blue-700 transition cursor-pointer"
                              title="Consulter la fiche article"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            {canManageCatalog && (
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(p)}
                                className="p-1.5 rounded-lg bg-slate-100 hover:bg-amber-100 text-slate-700 hover:text-amber-800 transition cursor-pointer"
                                title="Modifier l’article"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>
              Page {Math.min(catalogPage, totalCatalogPages)} sur {totalCatalogPages} ({filteredProducts.length} article(s))
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={catalogPage <= 1}
                onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={catalogPage >= totalCatalogPages}
                onClick={() => setCatalogPage((p) => Math.min(totalCatalogPages, p + 1))}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STOCKS PAR EMPLACEMENT */}
      {activeTab === 'STOCKS' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="p-3 bg-blue-50/70 border-b border-blue-100 text-[11px] text-blue-900 flex items-center gap-2">
            <Info className="w-4 h-4 text-blue-600 shrink-0" />
            <span>
              Un article peut exister au <strong>Dépôt Principal</strong> sans être affecté aux boutiques. Les 5 niveaux d’alerte sont calculés indépendamment par site.
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">Emplacement</th>
                  <th className="py-3 px-4">refART</th>
                  <th className="py-3 px-4">nomART</th>
                  <th className="py-3 px-4 text-center">Stock Physique</th>
                  <th className="py-3 px-4 text-center">Réservé / Dispo</th>
                  <th className="py-3 px-4 text-center">qteMin / qteMax</th>
                  <th className="py-3 px-4 text-center">État d’Alerte</th>
                  <th className="py-3 px-4 text-center">Ajustement Justifié</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedStockRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      Aucune ligne de stock ne correspond aux filtres.
                    </td>
                  </tr>
                ) : (
                  pagedStockRows.map((row) => {
                    const allowedAdjust = canUserAdjustLocation(row.location.id);
                    return (
                      <tr
                        key={`${row.location.id}_${row.product.id}`}
                        className={`hover:bg-slate-50/80 transition ${row.evaluation.rowClass}`}
                      >
                        <td className="py-3 px-4 font-semibold text-slate-800 whitespace-nowrap">
                          {row.location.type === 'DEPOT' ? '🏢 ' : '🏪 '}
                          {row.location.name}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-blue-700">
                          {row.product.reference}
                        </td>
                        <td className="py-3 px-4 font-bold text-slate-900">
                          <div>{row.product.name}</div>
                          <div className="text-[10px] text-slate-400 font-normal">
                            {row.product.category}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-center font-mono font-black text-slate-900">
                          {row.stock ? `${row.stock.currentStock} ${row.product.unit}` : '—'}
                        </td>
                        <td className="py-3 px-4 text-center font-mono text-[11px] text-slate-600">
                          {row.stock
                            ? `${row.stock.reservedStock} rés. / ${row.stock.availableStock} disp.`
                            : 'Non affecté'}
                        </td>
                        <td className="py-3 px-4 text-center font-mono">
                          <span className="font-bold text-amber-700">{row.qteMin}</span>
                          <span className="text-slate-400"> / </span>
                          <span className="font-bold text-blue-800">{row.qteMax}</span>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`inline-flex px-2.5 py-0.5 rounded-full font-bold text-[10px] border ${row.evaluation.badgeClass}`}
                          >
                            {row.evaluation.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center">
                          {allowedAdjust ? (
                            <button
                              type="button"
                              onClick={() =>
                                handleOpenAdjust(
                                  row.product,
                                  row.location.id,
                                  row.stock ? row.stock.currentStock : 0
                                )
                              }
                              className="px-2.5 py-1 bg-slate-900 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold transition cursor-pointer"
                            >
                              Ajuster
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-400 italic">Lecture seule</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>
              Page {Math.min(stockPage, totalStockPages)} sur {totalStockPages} ({stockRows.length} ligne(s))
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={stockPage <= 1}
                onClick={() => setStockPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={stockPage >= totalStockPages}
                onClick={() => setStockPage((p) => Math.min(totalStockPages, p + 1))}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MOUVEMENTS HISTORISÉS */}
      {activeTab === 'MOUVEMENTS' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={movSearch}
                onChange={(e) => {
                  setMovSearch(e.target.value);
                  setMovPage(1);
                }}
                placeholder="Rechercher par article, motif, opérateur..."
                className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={movTypeFilter}
                onChange={(e) => {
                  setMovTypeFilter(e.target.value);
                  setMovPage(1);
                }}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold"
              >
                <option value="ALL">Tous types de mouvement</option>
                <option value="APPROVISIONNEMENT">APPROVISIONNEMENT</option>
                <option value="AJUSTEMENT">AJUSTEMENT</option>
                <option value="TRANSFERT_SORTIE">TRANSFERT_SORTIE</option>
                <option value="TRANSFERT_ENTREE">TRANSFERT_ENTREE</option>
                <option value="VENTE">VENTE</option>
                <option value="RETOUR_CLIENT">RETOUR_CLIENT</option>
              </select>

              {!isScopedLeadSeller && !isDepotSeller && (
                <select
                  value={movLocFilter}
                  onChange={(e) => {
                    setMovLocFilter(e.target.value);
                    setMovPage(1);
                  }}
                  className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 font-semibold"
                >
                  <option value="ALL">Tous sites</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">Date (Abidjan)</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Site</th>
                    <th className="py-3 px-4">Article</th>
                    <th className="py-3 px-4 text-center">Variation</th>
                    <th className="py-3 px-4 text-center">Avant → Après</th>
                    <th className="py-3 px-4">Opérateur</th>
                    <th className="py-3 px-4">Motif / Justification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pagedMovements.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-400">
                        Aucun mouvement de stock enregistré pour ces critères.
                      </td>
                    </tr>
                  ) : (
                    pagedMovements.map((m) => {
                      const locName = locations.find((l) => l.id === m.locationId)?.name || m.locationId;
                      return (
                        <tr key={m.id} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {formatDateTimeAbidjan(m.createdAtMillis || m.createdAt)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                m.movementType === 'AJUSTEMENT'
                                  ? 'bg-amber-100 text-amber-900'
                                  : m.movementType === 'APPROVISIONNEMENT' || m.movementType === 'TRANSFERT_ENTREE'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-blue-100 text-blue-800'
                              }`}
                            >
                              {m.movementType}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-700 font-medium whitespace-nowrap">
                            {locName}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{m.productName}</div>
                            {m.productReference && (
                              <div className="font-mono text-[10px] text-blue-700">
                                {m.productReference}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center font-mono font-black">
                            <span className={m.quantity >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                              {m.quantity >= 0 ? `+${m.quantity}` : m.quantity}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center font-mono text-slate-700">
                            {m.previousStock} → <strong>{m.newStock}</strong>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-800">{m.operatorName}</div>
                            {m.operatorMatricule && (
                              <div className="text-[10px] font-mono text-slate-400">
                                {m.operatorMatricule}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-700 max-w-xs">{m.reason}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <span>
                Page {Math.min(movPage, totalMovPages)} sur {totalMovPages} ({filteredMovements.length} mouvement(s))
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={movPage <= 1}
                  onClick={() => setMovPage((p) => Math.max(1, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={movPage >= totalMovPages}
                  onClick={() => setMovPage((p) => Math.min(totalMovPages, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CONFIGURATION DE LA FORMULE qteMin */}
      {activeTab === 'FORMULE' && canManageCatalog && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card
            title="Configuration de la Formule qteMin"
            subtitle="Par défaut : qteMin = qteMax - 3 (avec contrôle anti-négatif)"
          >
            <form onSubmit={handleSaveAlertFormula} className="space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">
                  Mode de calcul de la quantité minimale (qteMin)
                </label>
                <select
                  value={cfgMode}
                  onChange={(e) => setCfgMode(e.target.value as StockAlertFormulaMode)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold text-slate-800 bg-slate-50"
                >
                  <option value="SUBTRACT">Soustraction : qteMin = max(0, qteMax - écart) [Défaut : -3]</option>
                  <option value="PERCENTAGE">Pourcentage : qteMin = max(0, qteMax × %)</option>
                  <option value="MANUAL">Saisie manuelle par article (bornée 0 ≤ qteMin ≤ qteMax)</option>
                </select>
              </div>

              {cfgMode === 'SUBTRACT' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Écart à soustraire de qteMax (Défaut = 3)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={cfgOffset}
                    onChange={(e) => setCfgOffset(Math.max(0, Number(e.target.value)))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Formule appliquée : <code className="font-mono font-bold">qteMin = Math.max(0, qteMax - {cfgOffset})</code>
                  </p>
                </div>
              )}

              {cfgMode === 'PERCENTAGE' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Pourcentage de qteMax (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={cfgPercent}
                    onChange={(e) => setCfgPercent(Math.max(0, Math.min(100, Number(e.target.value))))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                  />
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Marge « Stock faible » au-dessus de qteMin (unités)
                </label>
                <input
                  type="number"
                  min="0"
                  value={cfgBuffer}
                  onChange={(e) => setCfgBuffer(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Entre <span className="font-mono font-bold">qteMin</span> et{' '}
                  <span className="font-mono font-bold">qteMin + {cfgBuffer}</span> (plafonné sous qteMax), le stock est signalé <strong>Stock faible</strong>.
                </p>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCfgMode(DEFAULT_STOCK_ALERT_CONFIG.formulaMode);
                    setCfgOffset(DEFAULT_STOCK_ALERT_CONFIG.subtractOffset);
                    setCfgPercent(DEFAULT_STOCK_ALERT_CONFIG.percentageOfMax);
                    setCfgBuffer(DEFAULT_STOCK_ALERT_CONFIG.lowStockBuffer);
                  }}
                  className="px-3 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Réinitialiser (qteMax - 3)
                </button>
                <button
                  type="submit"
                  disabled={isSavingCfg}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSavingCfg ? 'Enregistrement...' : 'Enregistrer la Formule'}
                </button>
              </div>
            </form>
          </Card>

          <Card
            title="Simulateur des 5 États d’Alerte"
            subtitle="Testez le calcul automatique par emplacement avant enregistrement"
          >
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">qteMax simulée</label>
                  <input
                    type="number"
                    min="0"
                    value={simMax}
                    onChange={(e) => setSimMax(Math.max(0, Number(e.target.value)))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Stock site simulé</label>
                  <input
                    type="number"
                    min="0"
                    value={simStock}
                    onChange={(e) => setSimStock(Math.max(0, Number(e.target.value)))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                  />
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-600 font-semibold">qteMin calculée :</span>
                  <span className="font-mono font-black text-blue-700">{simQteMin}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-600 font-semibold">Statut résultant :</span>
                  <span className={`px-2.5 py-0.5 rounded-full font-bold text-[11px] border ${simEval.badgeClass}`}>
                    {simEval.label}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 text-[11px]">
                <p className="font-bold text-slate-700">Rappel des 5 seuils évalués par site :</p>
                <div className="flex items-center justify-between p-2 rounded bg-red-50 border border-red-100">
                  <span className="font-bold text-red-800">1. Rupture</span>
                  <span className="font-mono">Stock = 0</span>
                </div>
                <div className="flex items-center justify-between p-2 rounded bg-orange-50 border border-orange-100">
                  <span className="font-bold text-orange-800">2. Stock sous le minimum</span>
                  <span className="font-mono">0 &lt; Stock &lt; qteMin</span>
                </div>
                <div className="flex items-center justify-between p-2 rounded bg-amber-50 border border-amber-100">
                  <span className="font-bold text-amber-800">3. Stock faible</span>
                  <span className="font-mono">qteMin ≤ Stock ≤ qteMin + {cfgBuffer}</span>
                </div>
                <div className="flex items-center justify-between p-2 rounded bg-emerald-50 border border-emerald-100">
                  <span className="font-bold text-emerald-800">4. Stock normal</span>
                  <span className="font-mono">Stock sain ≤ qteMax</span>
                </div>
                <div className="flex items-center justify-between p-2 rounded bg-purple-50 border border-purple-100">
                  <span className="font-bold text-purple-800">5. Stock supérieur au maximum</span>
                  <span className="font-mono">Stock &gt; qteMax</span>
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* MODAL: CREATE / EDIT ARTICLE */}
      <Modal
        isOpen={showProductModal}
        onClose={() => setShowProductModal(false)}
        title={editingProduct ? `Modifier l’Article ${editingProduct.reference}` : 'Créer un Nouvel Article'}
        subtitle={`Référence serveur (refART) : ${previewRef}`}
        maxWidth="xl"
      >
        <form onSubmit={handleProductSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Nom de l’article (nomART) *</label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="Ex: PC Portable Dell Latitude 5440"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Catégorie (catART) *</label>
              <input
                type="text"
                required
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value)}
                placeholder="Ex: Ordinateurs Portables, Imprimantes, Réseaux..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">Caractéristiques (caractART)</label>
            <textarea
              rows={2}
              value={formCharacteristics}
              onChange={(e) => setFormCharacteristics(e.target.value)}
              placeholder="Dimensions, marque, couleur, spécifications techniques..."
              className="w-full px-3 py-2 border border-slate-300 rounded-lg"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Unité *</label>
              <input
                type="text"
                required
                value={formUnit}
                onChange={(e) => setFormUnit(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">prixACHT (FCFA) *</label>
              <input
                type="number"
                min="0"
                required
                value={formPurchasePrice}
                onChange={(e) => setFormPurchasePrice(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">prixVENT (FCFA) *</label>
              <input
                type="number"
                min="0"
                required
                value={formSellingPrice}
                onChange={(e) => setFormSellingPrice(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold text-blue-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div>
              <label className="block font-bold text-slate-700 mb-1">qteMax *</label>
              <input
                type="number"
                min="0"
                required
                value={formMaxStock}
                onChange={(e) => setFormMaxStock(Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono bg-white"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Formule qteMin</label>
              <select
                value={formCustomFormula}
                onChange={(e) => setFormCustomFormula(e.target.value as 'GLOBAL' | StockAlertFormulaMode)}
                className="w-full px-2 py-2 border border-slate-300 rounded-lg bg-white font-semibold"
              >
                <option value="GLOBAL">Globale (Défaut qteMax - 3)</option>
                <option value="SUBTRACT">Soustraction (-{alertConfig.subtractOffset})</option>
                <option value="PERCENTAGE">Pourcentage ({alertConfig.percentageOfMax}%)</option>
                <option value="MANUAL">Manuelle</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">qteMin calculée</label>
              {formCustomFormula === 'MANUAL' || (formCustomFormula === 'GLOBAL' && alertConfig.formulaMode === 'MANUAL') ? (
                <input
                  type="number"
                  min="0"
                  max={formMaxStock}
                  value={formManualMin}
                  onChange={(e) => setFormManualMin(Math.max(0, Math.min(formMaxStock, Number(e.target.value))))}
                  className="w-full px-3 py-2 border border-blue-400 rounded-lg font-mono font-bold bg-white"
                />
              ) : (
                <div className="px-3 py-2 border border-slate-200 rounded-lg font-mono font-black text-amber-700 bg-amber-50">
                  {computedFormQteMin}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {!editingProduct && (
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Stock Initial Dépôt uniquement
                </label>
                <input
                  type="number"
                  min="0"
                  value={formInitialDepotStock}
                  onChange={(e) => setFormInitialDepotStock(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Les boutiques ne reçoivent du stock que par transfert.
                </p>
              </div>
            )}

            <div>
              <label className="block font-bold text-slate-700 mb-1">Statut de l’article</label>
              <select
                value={formIsActive ? 'ACTIF' : 'INACTIF'}
                onChange={(e) => setFormIsActive(e.target.value === 'ACTIF')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
              >
                <option value="ACTIF">Actif (disponible aux opérations)</option>
                <option value="INACTIF">Inactif (archivé)</option>
              </select>
            </div>
          </div>

          <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowProductModal(false)}
              className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={isSubmittingProduct}
              className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
            >
              {isSubmittingProduct
                ? 'Enregistrement...'
                : editingProduct
                ? 'Enregistrer les Modifications'
                : 'Créer l’Article'}
            </button>
          </div>
        </form>
      </Modal>

      {/* MODAL: CONSULT ARTICLE DETAILS */}
      <Modal
        isOpen={Boolean(viewedProduct)}
        onClose={() => setViewedProduct(null)}
        title={viewedProduct ? `${viewedProduct.reference} — ${viewedProduct.name}` : ''}
        subtitle="Fiche technique détaillée & ventilation multi-sites"
        maxWidth="2xl"
      >
        {viewedProduct && (() => {
          const { qteMin, qteMax } = getEffectiveThresholds(viewedProduct, alertConfig);
          const prodMoves = movements.filter((m) => m.productId === viewedProduct.id).slice(0, 5);
          return (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">refART</span>
                  <p className="font-mono font-black text-blue-700">{viewedProduct.reference}</p>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">catART</span>
                  <p className="font-bold text-slate-900">{viewedProduct.category}</p>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">Date création</span>
                  <p className="font-mono font-semibold text-slate-800">{formatDateAbidjan(viewedProduct.createdAt)}</p>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">prixACHT</span>
                  <p className="font-mono font-bold text-slate-700">{formatFCFA(viewedProduct.purchasePrice)}</p>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">prixVENT</span>
                  <p className="font-mono font-black text-blue-800">{formatFCFA(viewedProduct.sellingPrice)}</p>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] uppercase font-bold">qteMin / qteMax</span>
                  <p className="font-mono font-bold text-slate-900">{qteMin} / {qteMax} {viewedProduct.unit}</p>
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-slate-400">caractART (Caractéristiques)</span>
                <p className="text-slate-800 mt-1">
                  {viewedProduct.characteristics || 'Aucune caractéristique technique spécifiée.'}
                </p>
              </div>

              <div>
                <h4 className="font-bold text-slate-800 mb-2">Stock indépendant par emplacement</h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {locations.map((loc) => {
                    const st = getSiteStock(viewedProduct.id, loc.id);
                    const ev = evaluateLocationStockStatus(st ? st.currentStock : null, qteMin, qteMax, alertConfig);
                    return (
                      <div key={loc.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5">
                        <div className="font-bold text-slate-900 truncate">{loc.name}</div>
                        <div className="font-mono text-base font-black text-slate-900">
                          {st ? `${st.currentStock} ${viewedProduct.unit}` : 'Non présent'}
                        </div>
                        <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${ev.badgeClass}`}>
                          {ev.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h4 className="font-bold text-slate-800 mb-2">Derniers mouvements historisés</h4>
                {prodMoves.length === 0 ? (
                  <p className="text-slate-400 italic">Aucun mouvement enregistré pour cet article.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                    {prodMoves.map((m) => (
                      <div key={m.id} className="p-2.5 flex items-center justify-between bg-white">
                        <div>
                          <span className="font-bold text-slate-800">{m.movementType}</span>{' '}
                          <span className="text-slate-500">({m.locationId})</span>
                          <div className="text-[11px] text-slate-500">{m.reason} — par {m.operatorName}</div>
                        </div>
                        <div className="font-mono font-black text-right">
                          <span className={m.quantity >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                            {m.quantity >= 0 ? `+${m.quantity}` : m.quantity}
                          </span>
                          <div className="text-[10px] text-slate-400 font-normal">
                            {m.previousStock} → {m.newStock}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* MODAL: JUSTIFIED & AUTHORIZED STOCK ADJUSTMENT */}
      <Modal
        isOpen={Boolean(adjustTarget)}
        onClose={() => setAdjustTarget(null)}
        title="Ajustement de Stock Historisé & Justifié"
        subtitle={
          adjustTarget
            ? `${adjustTarget.product.reference} — ${adjustTarget.product.name} (${
                locations.find((l) => l.id === adjustTarget.locationId)?.name || adjustTarget.locationId
              })`
            : ''
        }
      >
        {adjustTarget && (
          <form onSubmit={handleAdjustSubmit} className="space-y-4 text-xs">
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Toute modification manuelle du stock crée obligatoirement un mouvement identifié par votre compte ({currentUser?.matricule || currentUser?.displayName}) et justifié dans l’historique immuable.
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Type de mouvement</label>
                <select
                  value={adjustType}
                  onChange={(e) => setAdjustType(e.target.value as 'AJUSTEMENT' | 'APPROVISIONNEMENT')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
                >
                  <option value="AJUSTEMENT">AJUSTEMENT (Inventaire / Correction)</option>
                  {adjustTarget.locationId === 'depot_principal' && (
                    <option value="APPROVISIONNEMENT">APPROVISIONNEMENT (Entrée fournisseur)</option>
                  )}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Nouvelle quantité ({adjustTarget.product.unit}) *
                </label>
                <input
                  type="number"
                  min="0"
                  required
                  value={adjustNewQty}
                  onChange={(e) => setAdjustNewQty(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-black text-blue-700"
                />
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Actuel : {adjustTarget.currentQty} • Écart :{' '}
                  <strong>{adjustNewQty - adjustTarget.currentQty >= 0 ? `+${adjustNewQty - adjustTarget.currentQty}` : adjustNewQty - adjustTarget.currentQty}</strong>
                </p>
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Justification détaillée (obligatoire, min. 5 caractères) *
              </label>
              <textarea
                rows={3}
                required
                minLength={5}
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Ex: Réception BL-2026-041 fournisseur, ou Casse constatée lors du comptage physique..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>

            <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={isAdjusting || adjustReason.trim().length < 5}
                className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
              >
                {isAdjusting ? 'Enregistrement...' : 'Valider le Mouvement'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: EXCEL IMPORT PREVIEW */}
      <Modal
        isOpen={showImportModal}
        onClose={() => setShowImportModal(false)}
        title="Prévisualisation de l’Import Excel"
        subtitle="Vérification des lignes avant génération serveur des références ART-000001"
        maxWidth="2xl"
      >
        {importParseResult && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] uppercase font-bold text-slate-400">Lues</span>
                <p className="font-mono text-lg font-black text-slate-900">{importParseResult.totalRowsRead}</p>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-[10px] uppercase font-bold text-emerald-700">Valides</span>
                <p className="font-mono text-lg font-black text-emerald-800">{importParseResult.validRows.length}</p>
              </div>
              <div className="p-3 rounded-xl bg-red-50 border border-red-200">
                <span className="text-[10px] uppercase font-bold text-red-700">Erreurs</span>
                <p className="font-mono text-lg font-black text-red-800">{importParseResult.errors.length}</p>
              </div>
            </div>

            {importParseResult.errors.length > 0 && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 max-h-32 overflow-y-auto space-y-1">
                {importParseResult.errors.map((err, i) => (
                  <div key={i} className="text-red-800 font-medium">
                    Ligne {err.rowIndex} : {err.message}
                  </div>
                ))}
              </div>
            )}

            {importParseResult.validRows.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden max-h-64 overflow-y-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 font-bold text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">nomART</th>
                      <th className="py-2 px-3">catART</th>
                      <th className="py-2 px-3">prixACHT</th>
                      <th className="py-2 px-3">prixVENT</th>
                      <th className="py-2 px-3">qteMin / qteMax</th>
                      <th className="py-2 px-3">Stock Dépôt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importParseResult.validRows.slice(0, 50).map((r, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 px-3 font-bold text-slate-900">{r.name}</td>
                        <td className="py-1.5 px-3">{r.category}</td>
                        <td className="py-1.5 px-3 font-mono">{formatFCFA(r.purchasePrice)}</td>
                        <td className="py-1.5 px-3 font-mono">{formatFCFA(r.sellingPrice)}</td>
                        <td className="py-1.5 px-3 font-mono">{r.minStockAlert} / {r.maxStock}</td>
                        <td className="py-1.5 px-3 font-mono font-bold">{r.initialDepotStock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="pt-3 flex justify-end gap-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Fermer
              </button>
              <button
                type="button"
                disabled={isImporting || importParseResult.validRows.length === 0}
                onClick={handleConfirmExcelImport}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold shadow-md cursor-pointer disabled:opacity-50"
              >
                {isImporting
                  ? 'Importation en cours...'
                  : `Importer ${importParseResult.validRows.length} Article(s)`}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
