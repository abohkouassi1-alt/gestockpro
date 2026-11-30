import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { collection, doc, onSnapshot, query, orderBy, limit, where } from 'firebase/firestore';
import { db } from './firebase/config';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { ProtectedRoute } from './components/layout/ProtectedRoute';
import { AtmosphericBackground } from './components/layout/AtmosphericBackground';
import { FirebasePermissionAlert } from './components/FirebasePermissionAlert';
import { canUserAccessPage } from './utils/rbac';
import {
  DEFAULT_STOCK_ALERT_CONFIG,
  evaluateLocationStockStatus,
  getEffectiveThresholds,
} from './utils/stockAlerts';

// 14 Pages
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { ArticlesPage } from './pages/ArticlesPage';
import { DepotPage } from './pages/DepotPage';
import { BoutiquesPage } from './pages/BoutiquesPage';
import { VentesPage } from './pages/VentesPage';
import { RapportsJournaliersPage } from './pages/RapportsJournaliersPage';
import { TransfertsPage } from './pages/TransfertsPage';
import { DepensesPage } from './pages/DepensesPage';
import { FinancesPage } from './pages/FinancesPage';
import { PersonnelPage } from './pages/PersonnelPage';
import { InventairesPage } from './pages/InventairesPage';
import { AlertesPage } from './pages/AlertesPage';
import { HistoriquePage } from './pages/HistoriquePage';
import { ParametresPage } from './pages/ParametresPage';

import {
  PageId,
  ProductModel,
  StockModel,
  TransferModel,
  SaleModel,
  SalesReportModel,
  ExpenseModel,
  AuditLogModel,
  StockMovementModel,
  StockAlertConfigModel,
  AppNotificationModel,
  BoutiqueTargetModel,
  InventorySessionModel,
} from './types';
import { Loader2 } from 'lucide-react';

const MainLayout: React.FC = () => {
  const {
    firebaseUser,
    currentUser,
    allLocations,
    allUsers,
    loading: authLoading,
    permissionError,
    setPermissionError,
    isAuthenticated,
  } = useAuth();

  const [currentPage, setCurrentPage] = useState<PageId>('dashboard');
  const [historiqueInitialTab, setHistoriqueInitialTab] = useState<'audit' | 'notifications'>('audit');
  const [selectedLocationFilter, setSelectedLocationFilter] = useState<string>('ALL');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  // Live Firestore collections (strictly initialized empty — zero fake business data)
  const [products, setProducts] = useState<ProductModel[]>([]);
  const [stocks, setStocks] = useState<StockModel[]>([]);
  const [transfers, setTransfers] = useState<TransferModel[]>([]);
  const [sales, setSales] = useState<SaleModel[]>([]);
  const [dailyReports, setDailyReports] = useState<SalesReportModel[]>([]);
  const [expenses, setExpenses] = useState<ExpenseModel[]>([]);
  const [stockMovements, setStockMovements] = useState<StockMovementModel[]>([]);
  const [stockAlertConfig, setStockAlertConfig] = useState<StockAlertConfigModel>(
    DEFAULT_STOCK_ALERT_CONFIG
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogModel[]>([]);
  const [notifications, setNotifications] = useState<AppNotificationModel[]>([]);
  const [boutiqueTargets, setBoutiqueTargets] = useState<BoutiqueTargetModel[]>([]);
  const [inventories, setInventories] = useState<InventorySessionModel[]>([]);
  const [listenerTrigger, setListenerTrigger] = useState<number>(0);

  // Reset page & location filter safely when currentUser changes
  useEffect(() => {
    if (!currentUser) {
      setCurrentPage('dashboard');
      setSelectedLocationFilter('ALL');
      return;
    }
    if (!canUserAccessPage(currentUser, currentPage)) {
      setCurrentPage('dashboard');
    }
    if (currentUser.role === 'boutique_lead_seller' || currentUser.role === 'depot_seller') {
      setSelectedLocationFilter(currentUser.assignedLocationId);
    } else {
      setSelectedLocationFilter('ALL');
    }
  }, [currentUser, currentPage]);

  // Attach Firestore realtime listeners ONLY AFTER verified authentication
  useEffect(() => {
    if (!isAuthenticated || !firebaseUser || !currentUser) {
      setProducts([]);
      setStocks([]);
      setTransfers([]);
      setSales([]);
      setDailyReports([]);
      setExpenses([]);
      setStockMovements([]);
      setStockAlertConfig(DEFAULT_STOCK_ALERT_CONFIG);
      setAuditLogs([]);
      setNotifications([]);
      setBoutiqueTargets([]);
      setInventories([]);
      return;
    }

    const unsubs: (() => void)[] = [];
    const role = currentUser.role;
    const assignedLoc = currentUser.assignedLocationId;
    const isGlobalRole = role === 'super_admin' || role === 'depot_manager';

    // 1. Products
    try {
      const unsubP = onSnapshot(
        collection(db, 'products'),
        (snapshot) => {
          const list: ProductModel[] = [];
          snapshot.forEach((doc) => list.push(doc.data() as ProductModel));
          list.sort((a, b) => a.reference.localeCompare(b.reference));
          setProducts(list);
          setPermissionError(false);
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubP);
    } catch {
      setPermissionError(true);
    }

    // 2. Stocks (scoped for boutique_lead_seller & depot_seller)
    try {
      const stocksQuery = isGlobalRole
        ? collection(db, 'stocks')
        : query(collection(db, 'stocks'), where('locationId', '==', assignedLoc));
      const unsubSt = onSnapshot(
        stocksQuery,
        (snapshot) => {
          const list: StockModel[] = [];
          snapshot.forEach((doc) => list.push(doc.data() as StockModel));
          setStocks(list);
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubSt);
    } catch {
      setPermissionError(true);
    }

    // 3. Transfers (only for super_admin, depot_manager, boutique_lead_seller)
    if (role !== 'depot_seller') {
      try {
        const transfersQuery = isGlobalRole
          ? query(collection(db, 'transfers'), orderBy('createdAtMillis', 'desc'))
          : query(collection(db, 'transfers'), where('destinationLocationId', '==', assignedLoc));
        const unsubTr = onSnapshot(
          transfersQuery,
          (snapshot) => {
            const list: TransferModel[] = [];
            snapshot.forEach((doc) => list.push(doc.data() as TransferModel));
            list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
            setTransfers(list);
          },
          (err) => {
            if (err.code === 'permission-denied' || err.message.includes('permission')) {
              setPermissionError(true);
            }
          }
        );
        unsubs.push(unsubTr);
      } catch {
        setPermissionError(true);
      }
    }

    // 4. Sales (scoped by location for boutique_lead_seller and depot_seller)
    try {
      const salesQuery = isGlobalRole
        ? query(collection(db, 'sales'), orderBy('createdAtMillis', 'desc'), limit(500))
        : query(collection(db, 'sales'), where('locationId', '==', assignedLoc));
      const unsubS = onSnapshot(
        salesQuery,
        (snapshot) => {
          const list: SaleModel[] = [];
          snapshot.forEach((doc) => list.push(doc.data() as SaleModel));
          list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
          setSales(isGlobalRole ? list : list.slice(0, 500));
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubS);
    } catch {
      setPermissionError(true);
    }

    // 5. Expenses (tous les rôles actifs ; scoped sans index composite pour Vendeur Principal & Vendeur Dépôt)
    try {
      const expensesQuery = isGlobalRole
        ? query(collection(db, 'expenses'), orderBy('createdAtMillis', 'desc'), limit(500))
        : query(collection(db, 'expenses'), where('locationId', '==', assignedLoc));
      const unsubE = onSnapshot(
        expensesQuery,
        (snapshot) => {
          const list: ExpenseModel[] = [];
          snapshot.forEach((docSnap) => list.push(docSnap.data() as ExpenseModel));
          list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
          setExpenses(list);
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubE);
    } catch {
      setPermissionError(true);
    }

    // 6. Audit Logs (strictly super_admin & depot_manager)
    if (isGlobalRole) {
      try {
        const auditQuery = query(collection(db, 'audit_logs'), orderBy('timestampMillis', 'desc'), limit(300));
        const unsubA = onSnapshot(
          auditQuery,
          (snapshot) => {
            const list: AuditLogModel[] = [];
            snapshot.forEach((doc) => list.push(doc.data() as AuditLogModel));
            setAuditLogs(list);
          },
          (err) => {
            if (err.code === 'permission-denied' || err.message.includes('permission')) {
              setPermissionError(true);
            }
          }
        );
        unsubs.push(unsubA);
      } catch {
        setPermissionError(true);
      }
    }

    // 7. Stock Movements (scoped by location for non-global roles)
    try {
      const movQuery = isGlobalRole
        ? query(collection(db, 'stock_movements'), orderBy('createdAtMillis', 'desc'), limit(250))
        : query(collection(db, 'stock_movements'), where('locationId', '==', assignedLoc));
      const unsubM = onSnapshot(
        movQuery,
        (snapshot) => {
          const list: StockMovementModel[] = [];
          snapshot.forEach((docSnap) => list.push(docSnap.data() as StockMovementModel));
          list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
          setStockMovements(isGlobalRole ? list : list.slice(0, 250));
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubM);
    } catch {
      setPermissionError(true);
    }

    // 8. Stock Alert Formula Settings
    try {
      const unsubCfg = onSnapshot(
        doc(db, 'settings', 'stock_alerts'),
        (docSnap) => {
          if (docSnap.exists()) {
            setStockAlertConfig({
              ...DEFAULT_STOCK_ALERT_CONFIG,
              ...(docSnap.data() as Partial<StockAlertConfigModel>),
            });
          } else {
            setStockAlertConfig(DEFAULT_STOCK_ALERT_CONFIG);
          }
        },
        () => {
          // Optional config stream fallback
        }
      );
      unsubs.push(unsubCfg);
    } catch {
      // ignore optional config errors
    }

    // 9. Daily Reports (scoped by location for non-global roles)
    try {
      const reportsQuery = isGlobalRole
        ? query(collection(db, 'daily_reports'), orderBy('createdAtMillis', 'desc'), limit(150))
        : query(collection(db, 'daily_reports'), where('locationId', '==', assignedLoc));
      const unsubR = onSnapshot(
        reportsQuery,
        (snapshot) => {
          const list: SalesReportModel[] = [];
          snapshot.forEach((docSnap) => list.push(docSnap.data() as SalesReportModel));
          list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
          setDailyReports(isGlobalRole ? list : list.slice(0, 150));
        },
        (err) => {
          if (err.code === 'permission-denied' || err.message.includes('permission')) {
            setPermissionError(true);
          }
        }
      );
      unsubs.push(unsubR);
    } catch {
      setPermissionError(true);
    }

    // 10. Notifications temps réel (tous les rôles actifs, périmétrées par emplacement)
    try {
      const notifQuery = isGlobalRole
        ? query(collection(db, 'notifications'), orderBy('createdAtMillis', 'desc'), limit(100))
        : query(collection(db, 'notifications'), where('targetLocationId', '==', assignedLoc));
      const unsubN = onSnapshot(
        notifQuery,
        (snapshot) => {
          const list: AppNotificationModel[] = [];
          snapshot.forEach((docSnap) => list.push(docSnap.data() as AppNotificationModel));
          list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
          setNotifications(list.slice(0, 100));
        },
        () => {
          // Optional notification stream failure does not block main collections
        }
      );
      unsubs.push(unsubN);
    } catch {
      // Ignore notification setup failure
    }

    if (role !== 'depot_seller') {
      // 11. Quantités cibles de réapprovisionnement par boutique
      try {
        const targetsQuery = isGlobalRole
          ? collection(db, 'boutique_targets')
          : query(collection(db, 'boutique_targets'), where('locationId', '==', assignedLoc));
        const unsubT = onSnapshot(
          targetsQuery,
          (snapshot) => {
            const list: BoutiqueTargetModel[] = [];
            snapshot.forEach((docSnap) => list.push(docSnap.data() as BoutiqueTargetModel));
            setBoutiqueTargets(list);
          },
          (err) => {
            if (err.code === 'permission-denied' || err.message.includes('permission')) {
              setPermissionError(true);
            }
          }
        );
        unsubs.push(unsubT);
      } catch {
        setPermissionError(true);
      }

      // 12. Sessions d'inventaires physiques validées (sans index composite requis)
      try {
        const inventoriesQuery = isGlobalRole
          ? collection(db, 'inventories')
          : query(collection(db, 'inventories'), where('locationId', '==', assignedLoc));
        const unsubInv = onSnapshot(
          inventoriesQuery,
          (snapshot) => {
            const list: InventorySessionModel[] = [];
            snapshot.forEach((docSnap) => list.push(docSnap.data() as InventorySessionModel));
            list.sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0));
            setInventories(list);
          },
          (err) => {
            if (err.code === 'permission-denied' || err.message.includes('permission')) {
              setPermissionError(true);
            }
          }
        );
        unsubs.push(unsubInv);
      } catch {
        setPermissionError(true);
      }
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [
    isAuthenticated,
    firebaseUser?.uid,
    currentUser?.id,
    currentUser?.role,
    currentUser?.assignedLocationId,
    currentUser?.isActive,
    listenerTrigger,
    setPermissionError,
  ]);

  const handleRetryListeners = useCallback(() => {
    setListenerTrigger((t) => t + 1);
  }, []);

  const pendingTransfersCount = useMemo(() => {
    return transfers.filter((t) => {
      if (t.status !== 'EN_ATTENTE') return false;
      if (currentUser?.role === 'boutique_lead_seller') {
        return t.destinationLocationId === currentUser.assignedLocationId;
      }
      return true;
    }).length;
  }, [transfers, currentUser]);

  const criticalAlertsCount = useMemo(() => {
    return stocks.filter((st) => {
      const p = products.find((prod) => prod.id === st.productId);
      if (!p || !p.isActive) return false;
      const { qteMin, qteMax } = getEffectiveThresholds(p, stockAlertConfig);
      const ev = evaluateLocationStockStatus(st.currentStock, qteMin, qteMax, stockAlertConfig);
      return ev.isAlert;
    }).length;
  }, [stocks, products, stockAlertConfig]);

  const handleQuickAction = (page: string) => {
    setCurrentPage(page as PageId);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-transparent flex flex-col items-center justify-center text-[#1B4F8A]">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#2F8FE8] via-[#1B4F8A] to-[#E8492B] text-white flex items-center justify-center font-black text-2xl shadow-xl shadow-sky-900/20 mb-4 animate-bounce">
          G
        </div>
        <h2 className="text-xl font-bold tracking-tight text-[#1B4F8A]">GESTOCK PRO</h2>
        <p className="text-xs text-slate-600 mt-1 mb-4">
          Vérification de session Firebase Auth...
        </p>
        <Loader2 className="w-6 h-6 animate-spin text-[#2F8FE8]" />
      </div>
    );
  }

  // Always start on LoginPage when unauthenticated
  if (!isAuthenticated || !currentUser) {
    return (
      <div className="min-h-screen flex flex-col bg-transparent">
        {permissionError && (
          <FirebasePermissionAlert onRetry={() => setPermissionError(false)} />
        )}
        <div className="flex-1">
          <LoginPage />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-transparent font-sans text-slate-900 overflow-hidden">
      {permissionError && <FirebasePermissionAlert onRetry={handleRetryListeners} />}

      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          currentPage={currentPage}
          onNavigate={setCurrentPage}
          pendingTransfersCount={pendingTransfersCount}
          criticalAlertsCount={criticalAlertsCount}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <Header
            onQuickAction={handleQuickAction}
            selectedLocationFilter={selectedLocationFilter}
            setSelectedLocationFilter={setSelectedLocationFilter}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            notifications={notifications}
            onNavigate={(page) => {
              if (page === 'historique') {
                setHistoriqueInitialTab('audit');
              }
              setCurrentPage(page);
            }}
            onOpenNotificationsPage={() => {
              setHistoriqueInitialTab('notifications');
              setCurrentPage('historique');
            }}
          />

          <main className="flex-1 overflow-y-auto">
            {currentPage === 'dashboard' && (
              <DashboardPage
                products={products}
                stocks={stocks}
                sales={sales}
                expenses={expenses}
                transfers={transfers}
                locations={allLocations}
                onNavigate={setCurrentPage}
                selectedLocationFilter={selectedLocationFilter}
                alertConfig={stockAlertConfig}
              />
            )}

            {currentPage === 'articles' && (
              <ArticlesPage
                products={products}
                stocks={stocks}
                locations={allLocations}
                movements={stockMovements}
                alertConfig={stockAlertConfig}
              />
            )}

            {currentPage === 'depot' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager', 'depot_seller']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Dépôt Central"
              >
                <DepotPage
                  products={products}
                  stocks={stocks}
                  transfers={transfers}
                  alertConfig={stockAlertConfig}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'boutiques' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager', 'boutique_lead_seller']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Boutiques"
              >
                <BoutiquesPage
                  products={products}
                  stocks={stocks}
                  sales={sales}
                  locations={allLocations}
                  allUsers={allUsers}
                  alertConfig={stockAlertConfig}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'ventes' && (
              <VentesPage
                products={products}
                stocks={stocks}
                sales={sales}
                locations={allLocations}
                selectedLocationFilter={selectedLocationFilter}
                onSaleCompleted={() => {}}
              />
            )}

            {currentPage === 'rapports' && (
              <RapportsJournaliersPage
                sales={sales}
                dailyReports={dailyReports}
                locations={allLocations}
                selectedLocationFilter={selectedLocationFilter}
              />
            )}

            {currentPage === 'transferts' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager', 'boutique_lead_seller']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Transferts Inter-sites"
              >
                <TransfertsPage
                  transfers={transfers}
                  products={products}
                  stocks={stocks}
                  locations={allLocations}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'depenses' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager', 'boutique_lead_seller', 'depot_seller']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Dépenses"
              >
                <DepensesPage
                  expenses={expenses}
                  locations={allLocations}
                  selectedLocationFilter={selectedLocationFilter}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'finances' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Finances & Trésorerie"
              >
                <FinancesPage
                  sales={sales}
                  expenses={expenses}
                  products={products}
                  locations={allLocations}
                  selectedLocationFilter={selectedLocationFilter}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'personnel' && (
              <ProtectedRoute
                allowedRoles={['super_admin']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Personnel & Accès"
              >
                <PersonnelPage locations={allLocations} />
              </ProtectedRoute>
            )}

            {currentPage === 'inventaires' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager', 'boutique_lead_seller']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Inventaires & Réapprovisionnement"
              >
                <InventairesPage
                  products={products}
                  stocks={stocks}
                  locations={allLocations}
                  sales={sales}
                  dailyReports={dailyReports}
                  transfers={transfers}
                  boutiqueTargets={boutiqueTargets}
                  inventories={inventories}
                  selectedLocationFilter={selectedLocationFilter}
                  onNavigate={setCurrentPage}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'alertes' && (
              <AlertesPage
                products={products}
                stocks={stocks}
                locations={allLocations}
                onNavigate={setCurrentPage}
                alertConfig={stockAlertConfig}
              />
            )}

            {currentPage === 'historique' && (
              <ProtectedRoute
                allowedRoles={['super_admin', 'depot_manager']}
                onNavigateToDashboard={() => setCurrentPage('dashboard')}
                pageTitle="Historique, Audit & Notifications"
              >
                <HistoriquePage
                  logs={auditLogs}
                  notifications={notifications}
                  locations={allLocations}
                  onNavigate={setCurrentPage}
                  initialTab={historiqueInitialTab}
                />
              </ProtectedRoute>
            )}

            {currentPage === 'parametres' && (
              <ParametresPage locations={allLocations} />
            )}
          </main>
        </div>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AtmosphericBackground />
      <MainLayout />
    </AuthProvider>
  );
}
