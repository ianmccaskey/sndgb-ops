'use client';

import '@/index.css';
import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AppProvider } from '@/app/AppContext';
import { ImportRunnerProvider, ImportProgressWidget } from '@/app/ImportRunner';
import { AutoReconProvider } from '@/app/AutoRecon';
import { AutoAdoptProvider } from '@/app/AutoAdopt';
import { AutoImportProvider } from '@/app/AutoImport';
import { AppLayout } from '@/app/layout/AppLayout';
import { HomePage } from '@/app/pages/HomePage';
import { OrdersPage } from '@/app/pages/orders/OrdersPage';
import { ImportPage } from '@/app/pages/orders/ImportPage';
import { ReconPage } from '@/app/pages/recon/ReconPage';
import { VendorsPage } from '@/app/pages/vendors/VendorsPage';
import { ProductsPage } from '@/app/pages/products/ProductsPage';
import { FulfillmentPage } from '@/app/pages/fulfillment/FulfillmentPage';
import { FinancialsPage } from '@/app/pages/financials/FinancialsPage';
import { PlannerPage } from '@/app/pages/planner/PlannerPage';
import { ReceivingPage } from '@/app/pages/receiving/ReceivingPage';
import { SettingsPage } from '@/app/pages/settings/SettingsPage';
import { StorefrontPage } from '@/app/pages/storefront/StorefrontPage';
import { CoaReportsPage } from '@/app/pages/storefront/CoaReportsPage';
import { PollsPage } from '@/app/pages/storefront/PollsPage';

function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AutoReconProvider>
        <AutoAdoptProvider>
        <ImportRunnerProvider>
        <AutoImportProvider>
        <AppLayout>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/import" element={<ImportPage />} />
            <Route path="/recon" element={<ReconPage />} />
            <Route path="/vendors" element={<VendorsPage />} />
            <Route path="/products" element={<ProductsPage />} />
            <Route path="/fulfillment" element={<FulfillmentPage />} />
            <Route path="/financials" element={<FinancialsPage />} />
            <Route path="/planner" element={<PlannerPage />} />
            <Route path="/receiving" element={<ReceivingPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/storefront" element={<StorefrontPage />} />
            <Route path="/coa-reports" element={<CoaReportsPage />} />
            <Route path="/polls" element={<PollsPage />} />
          </Routes>
          <ImportProgressWidget />
        </AppLayout>
        </AutoImportProvider>
        </ImportRunnerProvider>
        </AutoAdoptProvider>
        </AutoReconProvider>
      </AppProvider>
    </BrowserRouter>
  );
}

export default App;
