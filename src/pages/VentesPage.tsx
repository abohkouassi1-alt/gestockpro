import React, { useState } from 'react';
import { ShoppingCart, ReceiptText } from 'lucide-react';
import { POSView } from '../components/POSView';
import { SalesHistoryView } from '../components/SalesHistoryView';
import { ProductModel, StockModel, SaleModel, LocationModel } from '../types';

interface VentesPageProps {
  products: ProductModel[];
  stocks: StockModel[];
  sales: SaleModel[];
  locations: LocationModel[];
  selectedLocationFilter: string;
  onSaleCompleted?: (sale: SaleModel) => void;
}

export const VentesPage: React.FC<VentesPageProps> = ({
  products,
  stocks,
  sales,
  locations,
  selectedLocationFilter,
  onSaleCompleted,
}) => {
  const [activeTab, setActiveTab] = useState<'pos' | 'history'>('pos');

  return (
    <div className="h-full flex flex-col">
      {/* Sous-navigation Caisse / Historique des ventes */}
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 pt-3">
        <div className="max-w-7xl mx-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('pos')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'pos'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
            <span>Caisse / Nouvelle Vente</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer whitespace-nowrap ${
              activeTab === 'history'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <ReceiptText className="w-4 h-4" />
            <span>Historique des Ventes</span>
            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono text-[10px]">
              {sales.length}
            </span>
          </button>
        </div>
      </div>

      <div className="flex-1">
        {activeTab === 'pos' ? (
          <POSView
            products={products}
            stocks={stocks}
            locations={locations}
            selectedLocationFilter={selectedLocationFilter}
            onSaleCompleted={onSaleCompleted}
          />
        ) : (
          <SalesHistoryView
            sales={sales}
            locations={locations}
            selectedLocationFilter={selectedLocationFilter}
          />
        )}
      </div>
    </div>
  );
};
