import React from 'react';
import { TransfersView } from '../components/TransfersView';
import { TransferModel, ProductModel, StockModel, LocationModel } from '../types';

interface TransfertsPageProps {
  transfers: TransferModel[];
  products: ProductModel[];
  stocks: StockModel[];
  locations: LocationModel[];
}

export const TransfertsPage: React.FC<TransfertsPageProps> = ({
  transfers,
  products,
  stocks,
  locations
}) => {
  return (
    <TransfersView
      transfers={transfers}
      products={products}
      stocks={stocks}
      locations={locations}
    />
  );
};
