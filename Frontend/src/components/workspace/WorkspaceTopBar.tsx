import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useLocation, useParams } from 'react-router-dom';
import {
  Search,
  CircleUserRound,
  Sparkles,
  GitBranch,
  LogOut,
  ChevronDown,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { StatusDot } from '../ui/StatusDot';
import { Tooltip } from '../ui/Tooltip';
import { KbdHint } from '../ui/KbdHint';
import { SearchCommandDialog } from './SearchCommandDialog';

export const WorkspaceTopBar: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    selectedRepo,
    panelStates,
    toggleRightPanel,
    disconnectGithub,
  } = useAppStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const avatarMenuRef = useRef<HTMLDivElement>(null);

  // Close avatar menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (avatarMenuRef.current && !avatarMenuRef.current.contains(e.target as Node)) {
        setAvatarMenuOpen(false);
      }
    }
    if (avatarMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [avatarMenuOpen]);

  const { repoId: routeRepoId } = useParams<{ repoId: string }>();
  const decodedRepoId = routeRepoId ? decodeURIComponent(routeRepoId) : '';
  const repoSlug = decodedRepoId
    ? encodeURIComponent(decodedRepoId)
    : selectedRepo?.full_name
    ? encodeURIComponent(selectedRepo.full_name)
    : (selectedRepo?.repo_name || 'my-store');
  const orgName = decodedRepoId.includes('/')
    ? decodedRepoId.split('/')[0]
    : selectedRepo?.full_name?.split('/')[0] || 'acme';
  const repoName = decodedRepoId.includes('/')
    ? decodedRepoId.split('/')[1]
    : (selectedRepo?.repo_name || selectedRepo?.full_name?.split('/')[1] || 'my-store');

  // Determine current active view tab
  const currentPath = location.pathname;
  let activeTab: 'code' | 'graph' | 'impact' | 'pulls' = 'code';
  if (currentPath.replace(/\/+$/, '').endsWith('/pulls')) {
    activeTab = 'pulls';
  } else if (currentPath.includes('/graph')) {
    activeTab = 'graph';
  } else if (currentPath.includes('/impact')) {
    activeTab = 'impact';
  }

  const handleTabClick = (tab: 'code' | 'graph' | 'impact' | 'pulls') => {
    if (tab === 'code') navigate(`/w/${repoSlug}`);
    else if (tab === 'graph') navigate(`/w/${repoSlug}/graph`);
    else if (tab === 'impact') navigate(`/w/${repoSlug}/impact`);
    else if (tab === 'pulls') navigate(`/w/${repoSlug}/pulls`);
  };

  useEffect(() => {
    function toggleSearch(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(open => !open);
      }
    }
    window.addEventListener('keydown', toggleSearch);
    return () => window.removeEventListener('keydown', toggleSearch);
  }, []);

  const handleDisconnect = async () => {
    if (!user) {
      navigate('/connect');
      return;
    }
    setSigningOut(true);
    setSignOutError('');
    try {
      await disconnectGithub();
      navigate('/connect');
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out. Please retry.');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      <header
        role="banner"
        className="z-50 flex h-20 w-full shrink-0 flex-wrap items-center justify-between border-b border-line bg-surface px-3 font-sans text-xs select-none md:h-12 md:flex-nowrap"
      >
        {/* Left Section: Logo Mark, Slash Breadcrumb, Branch Pill, Status Dot */}
        <div className="flex min-w-0 flex-1 items-center gap-2 md:gap-3">
          {/* Logo Mark */}
          <Tooltip content="DevGraph Repositories" side="bottom">
            <button
              type="button"
              onClick={() => navigate('/repos')}
              className="flex items-center justify-center w-7 h-7 rounded border border-line hover:border-line-strong bg-raised text-text transition-colors cursor-pointer shrink-0 focus-visible:ring-1 focus-visible:ring-green-bright"
              aria-label="Navigate to Repositories"
            >
              <img
                src="/devgraph-icon.png"
                alt="DevGraph"
                width="16"
                height="16"
                className="rounded-sm"
                aria-hidden="true"
              />
            </button>
          </Tooltip>

          {/* Slash Breadcrumb 'acme / my-store' */}
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center truncate font-mono text-xs">
            <button
              type="button"
              onClick={() => navigate('/repos')}
              className="text-muted hover:text-text transition-colors cursor-pointer"
            >
              {orgName}
            </button>
            <span className="text-subtle mx-1.5" aria-hidden="true">
              /
            </span>
            <span className="text-text font-semibold truncate">
              {repoName}
            </span>
          </nav>

          <div className="hidden shrink-0 items-center gap-2 lg:flex">
            {/* Branch Pill 'main' (disabled, tooltip) */}
            <Tooltip content="Only the default branch is indexed" side="bottom">
              <div
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-line bg-raised/60 text-subtle font-mono text-[11px] cursor-not-allowed select-none"
                aria-disabled="true"
                aria-label={`Default branch ${selectedRepo?.branch || 'main'}`}
              >
                <GitBranch className="w-3 h-3 text-subtle" />
                <span>{selectedRepo?.branch || 'main'}</span>
              </div>
            </Tooltip>

            {/* Status Dot + 'Ready' */}
            <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted pl-1">
              <StatusDot status={selectedRepo?.status.state === 'ready' ? 'ready' : 'idle'} />
              <span className="hidden sm:inline">{selectedRepo?.status.state === 'ready' ? 'Indexed' : 'Workspace'}</span>
            </div>
          </div>
        </div>

        {/* Center Section: View Tabs (Code | Graph | Impact | PR Review) */}
        <div className="order-last flex h-8 w-full items-center md:order-none md:h-full md:w-auto">
          <div role="tablist" className="flex h-full w-full items-center justify-between gap-1 md:w-auto">
            {/* Code View Tab */}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'code'}
              onClick={() => handleTabClick('code')}
              className={`relative h-full flex items-center px-2 text-xs font-medium md:px-3.5 transition-colors cursor-pointer ${activeTab === 'code' ? 'text-text' : 'text-muted hover:text-text'
                }`}
            >
              <span>Code</span>
              {activeTab === 'code' && (
                <span
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-white rounded-t-sm"
                  aria-hidden="true"
                />
              )}
            </button>

            {/* Graph View Tab */}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'graph'}
              onClick={() => handleTabClick('graph')}
              className={`relative h-full flex items-center px-2 text-xs font-medium md:px-3.5 transition-colors cursor-pointer ${activeTab === 'graph' ? 'text-text' : 'text-muted hover:text-text'
                }`}
            >
              <span>Graph</span>
              {activeTab === 'graph' && (
                <span
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-white rounded-t-sm"
                  aria-hidden="true"
                />
              )}
            </button>

            {/* Impact View Tab */}
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'impact'}
              onClick={() => handleTabClick('impact')}
              className={`relative h-full flex items-center px-2 text-xs font-medium md:px-3.5 transition-colors cursor-pointer ${activeTab === 'impact' ? 'text-text' : 'text-muted hover:text-text'
                }`}
            >
              <span>Impact</span>
              {activeTab === 'impact' && (
                <span
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-white rounded-t-sm"
                  aria-hidden="true"
                />
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pulls'}
              onClick={() => handleTabClick('pulls')}
              className={`relative h-full whitespace-nowrap px-2 text-xs font-medium md:px-3.5 transition-colors ${activeTab === 'pulls' ? 'text-text' : 'text-muted hover:text-text'}`}
            >
              PR Review
              {activeTab === 'pulls' && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] rounded-t-sm bg-white" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Right Section: Search Button (Cmd+K), AI Toggle, Avatar Menu */}
        <div className="flex shrink-0 items-center gap-2 md:ml-2">
          {/* Search Button showing Cmd+K hint */}
          <div className="contents">
            <Tooltip content="Search symbols and files (⌘K)" side="bottom">
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="flex items-center gap-2 px-2.5 py-1 rounded bg-raised hover:bg-raised/80 border border-line hover:border-line-strong text-muted hover:text-text transition-colors cursor-pointer"
                aria-label="Search symbols and files (⌘K)"
              >
                <Search className="w-3.5 h-3.5" />
                <span className="hidden md:inline text-xs">Search...</span>
                <span className="hidden sm:inline"><KbdHint>⌘K</KbdHint></span>
              </button>
            </Tooltip>
          </div>

          {/* AI Toggle Button */}
          {activeTab !== 'pulls' && <Tooltip content="Toggle AI Assistant Panel" side="bottom">
            <button
              type="button"
              onClick={() => window.matchMedia('(max-width: 767px)').matches ? navigate(`/w/${repoSlug}/assistant`) : toggleRightPanel()}
              className={`flex items-center justify-center w-7 h-7 rounded border transition-colors cursor-pointer ${panelStates.rightOpen
                ? 'bg-raised border-line-strong text-green-bright'
                : 'bg-transparent border-line hover:border-line-strong text-muted hover:text-text'
                }`}
              aria-label="Toggle AI Assistant Panel"
              aria-pressed={panelStates.rightOpen}
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          </Tooltip>}

          {/* Avatar Menu with 'Disconnect GitHub' */}
          <div ref={avatarMenuRef} className="relative">
            <Tooltip content={user ? `${user.name} (@${user.username})` : 'User profile'} side="bottom">
              <button
                type="button"
                onClick={() => setAvatarMenuOpen(!avatarMenuOpen)}
                className="flex items-center gap-1 p-0.5 rounded border border-line hover:border-line-strong transition-colors cursor-pointer"
                aria-label="User account menu"
                aria-expanded={avatarMenuOpen}
              >
                {user?.avatar_url ? (
                  <img src={user.avatar_url} alt={user.name} className="w-5 h-5 rounded-full object-cover" />
                ) : <CircleUserRound className="w-5 h-5 text-muted" aria-hidden="true" />}
                <ChevronDown className="w-2.5 h-2.5 text-subtle mr-0.5" />
              </button>
            </Tooltip>

            {/* Avatar Dropdown Menu */}
            {avatarMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-48 bg-surface border border-line-strong rounded-md shadow-2xl p-1 z-50 animate-in fade-in zoom-in-95 duration-100">
                <div className="px-2.5 py-2 border-b border-line mb-1">
                  <div className="font-medium text-text text-xs truncate">
                    {user?.name || 'GitHub guest'}
                  </div>
                  <div className="text-subtle text-[10px] font-mono truncate">
                    {user ? `@${user.username}` : 'Public repository access'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={signingOut}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-raised text-danger transition-colors cursor-pointer text-xs"
                >
                  <LogOut className="w-3.5 h-3.5 text-danger" />
                  <span>{signingOut ? 'Signing out…' : user ? 'Disconnect GitHub' : 'Connect GitHub'}</span>
                </button>
                {signOutError && <p role="alert" className="px-2.5 py-1.5 text-danger">{signOutError}</p>}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Global Cmd+K Search Dialog */}
      {searchOpen && <SearchCommandDialog isOpen onClose={() => setSearchOpen(false)} />}
    </>
  );
};
