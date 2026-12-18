import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { SimClockProvider } from './context/SimClockContext.js';
import { Navbar } from './components/Navbar.js';
import { Sidebar } from './components/Sidebar.js';
import { PersistentBanner } from './components/PersistentBanner.js';

// Eager critical entry routes for fast initial render & instant login
import { LandingPage } from './pages/LandingPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { Dashboard } from './pages/Dashboard.js';

// Code-split secondary routes so initial bundle stays lean and loads faster
const EngineControlCenter = lazy(() => import('./pages/EngineControlCenter.js').then(m => ({ default: m.EngineControlCenter })));
const InventoryPage = lazy(() => import('./pages/InventoryPage.js').then(m => ({ default: m.InventoryPage })));
const InventoryDetail = lazy(() => import('./pages/InventoryDetail.js').then(m => ({ default: m.InventoryDetail })));
const RequestsPage = lazy(() => import('./pages/RequestsPage.js').then(m => ({ default: m.RequestsPage })));
const RequestDetail = lazy(() => import('./pages/RequestDetail.js').then(m => ({ default: m.RequestDetail })));
const TransfersPage = lazy(() => import('./pages/TransfersPage.js').then(m => ({ default: m.TransfersPage })));
const ExpiryPage = lazy(() => import('./pages/ExpiryPage.js').then(m => ({ default: m.ExpiryPage })));
const AlertsPage = lazy(() => import('./pages/AlertsPage.js').then(m => ({ default: m.AlertsPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage.js').then(m => ({ default: m.ReportsPage })));
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage.js').then(m => ({ default: m.AuditLogsPage })));
const HospitalsPage = lazy(() => import('./pages/HospitalsPage.js').then(m => ({ default: m.HospitalsPage })));
const UsersPage = lazy(() => import('./pages/UsersPage.js').then(m => ({ default: m.UsersPage })));
const DatabaseViewer = lazy(() => import('./pages/DatabaseViewer.js').then(m => ({ default: m.DatabaseViewer })));
const SettingsPage = lazy(() => import('./pages/SettingsPage.js').then(m => ({ default: m.SettingsPage })));

const RouteFallback: React.FC = () => (
  <div className="p-8 text-center text-emerald-400 font-mono text-xs flex flex-col items-center justify-center gap-2">
    <div className="w-6 h-6 border-2 border-emerald-500/20 border-t-emerald-400 rounded-full animate-spin" />
    <span>Loading module...</span>
  </div>
);

const RoleGuard: React.FC<{ roles: string[]; children: React.ReactElement }> = ({ roles, children }) => {
  const { hasRole } = useAuth();
  if (!hasRole(...roles)) {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
};

const ProtectedLayout: React.FC = () => {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#030712] text-emerald-400 flex flex-col items-center justify-center font-mono gap-3">
        <div className="w-8 h-8 border-2 border-emerald-500/20 border-t-emerald-400 rounded-full animate-spin" />
        <span className="text-xs tracking-wider uppercase">Initializing Obsidian Grid...</span>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <SimClockProvider>
      <div className="min-h-screen bg-[#030712] text-slate-100 flex flex-col selection:bg-emerald-500 selection:text-black">
        <PersistentBanner />
        <Navbar />
        <div className="flex-1 flex overflow-hidden">
          <Sidebar />
          <main className="flex-1 p-6 overflow-y-auto max-w-7xl mx-auto w-full bg-[#030712]">
            <Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/engine-control" element={<RoleGuard roles={['SYSTEM_ADMIN']}><EngineControlCenter /></RoleGuard>} />
                <Route path="/inventory" element={<InventoryPage />} />
                <Route path="/inventory/:id" element={<InventoryDetail />} />
                <Route path="/requests" element={<RequestsPage />} />
                <Route path="/requests/:id" element={<RequestDetail />} />
                <Route path="/transfers" element={<TransfersPage />} />
                <Route path="/expiry" element={<RoleGuard roles={['SYSTEM_ADMIN', 'HOSPITAL_ADMIN', 'INVENTORY_MANAGER']}><ExpiryPage /></RoleGuard>} />
                <Route path="/alerts" element={<AlertsPage />} />
                <Route path="/reports" element={<RoleGuard roles={['SYSTEM_ADMIN', 'HOSPITAL_ADMIN']}><ReportsPage /></RoleGuard>} />
                <Route path="/audit-logs" element={<RoleGuard roles={['SYSTEM_ADMIN', 'HOSPITAL_ADMIN']}><AuditLogsPage /></RoleGuard>} />
                <Route path="/hospitals" element={<RoleGuard roles={['SYSTEM_ADMIN', 'HOSPITAL_ADMIN', 'INVENTORY_MANAGER']}><HospitalsPage /></RoleGuard>} />
                <Route path="/users" element={<RoleGuard roles={['SYSTEM_ADMIN', 'HOSPITAL_ADMIN']}><UsersPage /></RoleGuard>} />
                <Route path="/database-viewer" element={<RoleGuard roles={['SYSTEM_ADMIN']}><DatabaseViewer /></RoleGuard>} />
                <Route path="/settings" element={<RoleGuard roles={['SYSTEM_ADMIN']}><SettingsPage /></RoleGuard>} />
                <Route path="*" element={<Navigate to="/dashboard" replace />} />
              </Routes>
            </Suspense>
          </main>
        </div>
      </div>
    </SimClockProvider>
  );
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<LoginPage />} />
          <Route path="/*" element={<ProtectedLayout />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
};

export default App;
