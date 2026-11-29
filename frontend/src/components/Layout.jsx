import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, matchPath } from 'react-router-dom';
import {
  LayoutDashboard, FolderOpen, Briefcase, GitBranch, DownloadCloud, Bot, MessageSquareText, BellRing,
  PanelLeftClose, PanelLeftOpen, LogOut, Menu, Scale, ChevronRight,
} from 'lucide-react';
import { useAuth, ROLE_LABEL } from '../context/AuthContext';
import ErrorBoundary from './ErrorBoundary';

// Sidebar entries (grouped) and the roles that see them. The backend enforces the same rules on every API call.
export const NAV = [
  { group: 'Overview', to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { group: 'Overview', to: '/hearing-alerts', label: 'Hearing Alerts', icon: BellRing },
  { group: 'Cases', to: '/cases', label: 'All Cases', icon: FolderOpen, roles: ['CCMS_CELL', 'DEPUTY_SECRETARY'] },
  { group: 'Cases', to: '/my-cases', label: 'My Cases', icon: Briefcase, roles: ['DEPT_ADMIN', 'SECTION_ASO'] },
  { group: 'Cases', to: '/routing-review', label: 'Routing Review', icon: GitBranch, roles: ['CCMS_CELL'] },
  { group: 'Operations', to: '/ingestion', label: 'Ingestion Monitor', icon: DownloadCloud, roles: ['CCMS_CELL', 'DEPUTY_SECRETARY'] },
  { group: 'AI', to: '/ai-routing', label: 'AI Routing', icon: Bot },
  { group: 'AI', to: '/assistant', label: 'Case Assistant', icon: MessageSquareText },
];

function readCollapsed() {
  try {
    return window.localStorage.getItem('ccms_sidebar') === 'collapsed';
  } catch {
    return false;
  }
}

function pageTitle(pathname) {
  if (matchPath('/cases/:id', pathname)) return { group: 'Cases', label: 'Case details' };
  const item = NAV.find((n) => (n.end ? pathname === n.to : pathname.startsWith(n.to)));
  return item ? { group: item.group, label: item.label } : { group: 'Overview', label: 'Dashboard' };
}

export default function Layout() {
  const { user, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    try {
      window.localStorage.setItem('ccms_sidebar', collapsed ? 'collapsed' : 'open');
    } catch { /* ignore */ }
  }, [collapsed]);

  const items = NAV.filter((n) => !n.roles || n.roles.includes(user.role));
  const groups = [...new Set(items.map((n) => n.group))];
  const title = pageTitle(location.pathname);
  const initials = (user.designation || user.user_id).split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

  return (
    <div className={`app-shell ${collapsed ? 'is-collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
      <a href="#main" className="skip-link">Skip to main content</a>

      <aside className="sidebar" aria-label="Main navigation">
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true"><Scale size={16} /></span>
          <span className="brand-text">CCMS<small>Court Case Monitoring</small></span>
        </div>
        <nav className="sidebar-nav">
          {groups.map((g) => (
            <div key={g} className="nav-group">
              <div className="nav-group-label">{g}</div>
              <ul className="nav-list">
                {items.filter((n) => n.group === g).map((n) => (
                  <li key={n.to}>
                    <NavLink to={n.to} end={n.end} className="nav-item-link" title={collapsed ? n.label : undefined}>
                      <n.icon size={17} aria-hidden="true" />
                      <span className="nav-label">{n.label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <button type="button" className="sidebar-toggle d-none d-lg-flex" onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed}>
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          <span className="nav-label">Collapse</span>
        </button>
      </aside>
      {mobileOpen && <div className="sidebar-scrim d-lg-none" onClick={() => setMobileOpen(false)} aria-hidden="true" />}

      <div className="main-col">
        <header className="topbar">
          <button type="button" className="btn-icon d-lg-none me-2" onClick={() => setMobileOpen((o) => !o)} aria-label="Open navigation" aria-expanded={mobileOpen}>
            <Menu size={18} />
          </button>
          <nav aria-label="Breadcrumb" className="crumbs">
            <span className="crumb-muted d-none d-sm-inline">CCMS</span>
            <ChevronRight size={13} className="crumb-sep d-none d-sm-inline" aria-hidden="true" />
            <span className="crumb-muted d-none d-md-inline">{title.group}</span>
            <ChevronRight size={13} className="crumb-sep d-none d-md-inline" aria-hidden="true" />
            <strong className="crumb-current" aria-current="page">{title.label}</strong>
          </nav>
          <div className="topbar-user">
            <span className="role-chip d-none d-md-inline">{ROLE_LABEL[user.role]}{user.is_demo ? ' · demo' : ''}</span>
            <div className="text-end lh-sm d-none d-sm-block">
              <div className="small fw-semibold">{user.designation || user.user_id}</div>
              <div className="tiny text-muted">{user.user_id}{user.department ? ` · ${user.department}` : ''}</div>
            </div>
            <span className="avatar" aria-hidden="true">{initials}</span>
            <button type="button" className="btn btn-sm btn-light border" onClick={logout}>
              <LogOut size={14} className="me-1" aria-hidden="true" />Logout
            </button>
          </div>
        </header>
        <main id="main" className="content" tabIndex={-1}>
          <ErrorBoundary key={location.pathname}><Outlet /></ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
