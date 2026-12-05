import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0c0e12] text-[#e6edf3] flex items-center justify-center p-6 font-sans">
          <div className="max-w-md w-full rounded-xl border border-[#262b36] bg-[#14171f] p-6 space-y-4">
            <h2 className="text-base font-semibold text-red-400">Something went wrong rendering this view</h2>
            <p className="text-xs font-mono text-[#9ca3af] break-words">{this.state.message}</p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  window.location.href = '/repos';
                }}
                className="px-3 py-1.5 rounded bg-[#238636] text-white text-xs font-medium cursor-pointer"
              >
                Back to Repositories
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 rounded border border-[#30363d] text-xs font-medium cursor-pointer"
              >
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
import { LandingPage } from './pages/LandingPage';
import { ConnectPage } from './pages/ConnectPage';
import { ReposPage } from './pages/ReposPage';
import { IndexingPage } from './pages/IndexingPage';
import { WorkspaceLayout } from './components/workspace/WorkspaceLayout';
import { CodeViewPage } from './pages/workspace/CodeViewPage';
import { GraphViewPage } from './pages/workspace/GraphViewPage';
import { ImpactViewPage } from './pages/workspace/ImpactViewPage';
import { ConnectionsViewPage } from './pages/workspace/ConnectionsViewPage';
import { AssistantViewPage } from './pages/workspace/AssistantViewPage';
import { PRReviewPage } from './pages/workspace/PRReviewPage';
import { RequireAuth, RequireRepo } from './routes/guards';
import { GettingStartedPage } from './pages/docs/GettingStartedPage';
import { ArchitecturePage } from './pages/docs/ArchitecturePage';
import { SpecificationsPage } from './pages/docs/SpecificationsPage';


export const App: React.FC = () => {
  return (
    <AppErrorBoundary>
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
          <Route path="graph" element={<GraphViewPage />} />
          <Route path="impact" element={<ImpactViewPage />} />
          <Route path="connections" element={<ConnectionsViewPage />} />
          <Route path="assistant" element={<AssistantViewPage />} />
          <Route path="pr-review" element={<PRReviewPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      </BrowserRouter>
    </AppErrorBoundary>
  );
};

export default App;
