import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LandingPage } from './pages/LandingPage';
import { ConnectPage } from './pages/ConnectPage';
import { ReposPage } from './pages/ReposPage';
import { IndexingPage } from './pages/IndexingPage';
import { WorkspaceLayout } from './components/workspace/WorkspaceLayout';
import { CodeViewPage } from './pages/workspace/CodeViewPage';
import { ConnectionsViewPage } from './pages/workspace/ConnectionsViewPage';
import { AssistantViewPage } from './pages/workspace/AssistantViewPage';
import { RequireAuth, RequireRepo } from './routes/guards';
import { GettingStartedPage } from './pages/docs/GettingStartedPage';
import { ArchitecturePage } from './pages/docs/ArchitecturePage';
import { SpecificationsPage } from './pages/docs/SpecificationsPage';

const GraphViewPage = lazy(() => import('./pages/workspace/GraphViewPage'));
const ImpactViewPage = lazy(() => import('./pages/workspace/ImpactViewPage').then(module => ({ default: module.ImpactViewPage })));

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
        {/* Public Routes */}
        <Route path="/" element={<LandingPage />} />
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/docs/getting-started" element={<GettingStartedPage />} />
        <Route path="/docs/architecture" element={<ArchitecturePage />} />
        <Route path="/docs/specifications" element={<SpecificationsPage />} />

        {/* Protected Repository Routes */}
        <Route
          path="/repos"
          element={
            <RequireAuth>
              <ReposPage />
            </RequireAuth>
          }
        />
        <Route
          path="/repos/:repoId/indexing"
          element={
            <RequireAuth>
              <IndexingPage />
            </RequireAuth>
          }
        />

        {/* Workspace Routes (Layout with center outlet) */}
        <Route
          path="/w/:repoId"
          element={
            <RequireRepo>
              <WorkspaceLayout />
            </RequireRepo>
          }
        >
          <Route index element={<CodeViewPage />} />
          <Route path="graph" element={<Suspense fallback={<WorkspaceLoading />}><GraphViewPage /></Suspense>} />
          <Route path="impact" element={<Suspense fallback={<WorkspaceLoading />}><ImpactViewPage /></Suspense>} />
          <Route path="pulls" element={null} />
          <Route path="connections" element={<ConnectionsViewPage />} />
          <Route path="assistant" element={<AssistantViewPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </ErrorBoundary>
  );
};

export default App;

function WorkspaceLoading() {
  return <p role="status" className="p-4 text-sm text-muted">Loading workspace view…</p>;
}
