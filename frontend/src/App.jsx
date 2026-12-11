import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Briefcase,
  Building2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  LogOut,
  Mail,
  Megaphone,
  MessageCircleMore,
  Phone,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import PitchTrainingPage from './PitchTrainingPage.jsx';
import ClientIntelPage from './ClientIntelPage.jsx';
import ExecutivesDashboardPage from './ExecutivesDashboardPage.jsx';
import TasksPage from './TasksPage.jsx';
import LoginPage from './LoginPage.jsx';
import { AuthProvider, useAuth } from './AuthContext.jsx';
import { PaginationBar, usePagination } from './PaginationBar.jsx';
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';

const navGroups = [
  {
    title: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/tasks', label: 'Tasks', icon: CheckSquare },
      { to: '/executives', label: 'Executives', icon: UserCheck, managerOnly: true },
    ],
  },
  {
    title: 'Channels',
    items: [
      { to: '/calls', label: 'Calls', icon: Phone },
      { to: '/platforms/whatsapp', label: 'WhatsApp', icon: MessageCircleMore },
      { to: '/platforms/email', label: 'Email', icon: Mail },
      { to: '/platforms/campaign', label: 'Campaigns', icon: Megaphone, managerOnly: true },
    ],
  },
  {
    title: 'Intelligence',
    items: [
      { to: '/client-intel', label: 'Client Details', icon: Building2 },
      { to: '/pitch-training', label: 'Pitch Training', icon: Sparkles },
      { to: '/lead-360', label: 'Lead 360', icon: Users },
    ],
  },
  {
    title: 'CRM & System',
    items: [
      { to: '/zoho-crm', label: 'Zoho CRM', icon: Briefcase },
      { to: '/zoho-accounts', label: 'Zoho Accounts', icon: ShieldCheck, managerOnly: true },
      { to: '/settings', label: 'Settings', icon: Settings, managerOnly: true },
    ],
  },
];

const platformCopy = {
  whatsapp: {
    title: 'WhatsApp',
    description: 'Track non-scoring follow-ups as soon as calls are completed.',
  },
  email: {
    title: 'Email',
    description: 'Surfaces drafts, promised documents, and follow-up email readiness.',
  },
  campaign: {
    title: 'Campaigns',
    description: 'Align lead engagement and campaign touchpoints with calls.',
  },
};

async function api(path, options = {}) {
  const requestOptions = { ...options };
  if (requestOptions.body && typeof requestOptions.body !== 'string') {
    requestOptions.body = JSON.stringify(requestOptions.body);
  }

  requestOptions.headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  const response = await fetch(`${API_BASE}${path}`, requestOptions);
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  const json = await response.json();
  return json.data;
}

function useAsync(loader, deps) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const hasDataRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!hasDataRef.current) {
      setLoading(true);
    }
    setError('');

    loader()
      .then((result) => {
        if (!cancelled) {
          hasDataRef.current = true;
          setData(result);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Something went wrong');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, deps);

  return { data, loading, error };
}

function formatDuration(seconds) {
  const mins = Math.floor(Number(seconds || 0) / 60);
  const secs = Number(seconds || 0) % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function formatDateTime(value) {
  if (!value) return '-';
  return new Date(value).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeTranscript(value) {
  return String(value || '').replace(/\\n/g, '\n');
}

function parseJsonString(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function formatPromiseText(value) {
  const text = String(value || '').trim();
  if (!text) return 'Not sure';
  if (text.toLowerCase() === 'pending follow-up') return 'No firm promise';
  return text;
}

function formatImportantPoint(value) {
  const parsed = parseJsonString(value);

  if (Array.isArray(parsed)) {
    const items = parsed
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return item.task || item.text || item.what || '';
        return '';
      })
      .filter(Boolean);

    if (items.length) return items.slice(0, 2).join(' | ');
  }

  const text = String(value || '').trim();
  if (!text) return 'Follow-up needed';
  if (text.startsWith('[') && text.endsWith(']')) return 'Follow-up actions captured';
  return text;
}

function formatResponseText(sentiment) {
  const value = String(sentiment || '').toLowerCase();
  if (value.includes('positive')) return 'Positive';
  if (value.includes('negative')) return 'Negative';
  return 'Not sure';
}

function scoreTone(value) {
  if (value >= 4) return 'good';
  if (value >= 3) return 'mid';
  return 'low';
}

function buildZohoUrl(record, settings) {
  if (record?.zoho_url) return record.zoho_url;
  if (settings?.template) {
    return settings.template
      .replaceAll('{leadId}', record?.lead_id || record?.id || '')
      .replaceAll('{phone}', record?.client_phone || '')
      .replaceAll('{clientPhone}', record?.client_phone || '');
  }
  return settings?.baseUrl || '';
}

function pageTitle(pathname) {
  if (pathname.startsWith('/executives')) return 'Executives';
  if (pathname.startsWith('/calls/')) return 'Call Detail';
  if (pathname.startsWith('/calls')) return 'Calls';
  if (pathname.startsWith('/client-intel')) return 'Client Details';
  if (pathname.startsWith('/pitch-training')) return 'Pitch Training';
  if (pathname.startsWith('/platforms/whatsapp')) return 'WhatsApp';
  if (pathname.startsWith('/platforms/email')) return 'Executive Emails';
  if (pathname.startsWith('/platforms/campaign')) return 'Campaigns';
  if (pathname.startsWith('/platforms/')) return 'Platform Feed';
  if (pathname.startsWith('/zoho-crm')) return 'Zoho CRM';
  if (pathname.startsWith('/zoho-accounts')) return 'Zoho Accounts';
  if (pathname.startsWith('/lead-360')) return 'Lead 360';
  if (pathname.startsWith('/tasks')) return 'Tasks';
  if (pathname.startsWith('/leads/')) return 'Lead Detail';
  if (pathname.startsWith('/settings')) return 'Settings';
  return 'Dashboard';
}

function AppShell({ children, liveNotice }) {
  const location = useLocation();
  const { user, isManager, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('climeto_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  function toggleSidebar() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('climeto_sidebar_collapsed', String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  const visibleNavGroups = useMemo(
    () =>
      navGroups
        .map((g) => ({
          ...g,
          items: g.items.filter((item) => !item.managerOnly || isManager),
        }))
        .filter((g) => g.items.length > 0),
    [isManager],
  );

  return (
    <div className={`app-shell${collapsed ? ' is-collapsed' : ''}`}>
      <aside className={`sidebar${collapsed ? ' is-collapsed' : ''}`}>
        <div className="brand-header">
          <Link to="/" className="brand-mark-wrap" title="Climeto Sales Intelligence">
            <span className="brand-logo">C</span>
            {!collapsed ? (
              <div className="brand-text">
                <strong>Climeto</strong>
                <span>Sales Intelligence</span>
              </div>
            ) : null}
          </Link>
          <button
            type="button"
            className="sidebar-toggle"
            onClick={toggleSidebar}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        <nav className="nav-groups">
          {visibleNavGroups.map((group) => (
            <div key={group.title} className="nav-group">
              {!collapsed ? <div className="nav-group-label">{group.title}</div> : null}
              <div className="nav-list">
                {group.items.map(({ to, label, icon: Icon, end }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={end}
                    title={collapsed ? label : undefined}
                    className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                  >
                    <Icon size={17} />
                    {!collapsed ? <span>{label}</span> : null}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="sidebar-footer" style={{ justifyContent: 'space-between' }} title={user ? `${user.name} (${user.role})` : 'Live Sync Active'}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
            <span className="status-dot-live" />
            {!collapsed ? (
              <div style={{ minWidth: 0, lineHeight: 1.2 }}>
                <div style={{ fontSize: '0.76rem', color: '#ffffff', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user?.name || 'Climeto User'}
                </div>
                <div style={{ fontSize: '0.67rem', color: '#94a3b8', textTransform: 'capitalize' }}>
                  {user?.role || 'executive'}
                </div>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={logout}
            title="Sign out"
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid rgba(255,255,255,0.12)',
              color: '#cbd5e1',
              borderRadius: '8px',
              padding: '0.3rem',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <LogOut size={14} />
          </button>
        </div>
      </aside>

      <main className="content">
        <header className="topbar">
          <div>
            <div className="page-kicker">Workspace</div>
            <h2>{pageTitle(location.pathname)}</h2>
          </div>
          <a className="ghost-button" href="http://localhost:4200/api/health" target="_blank" rel="noreferrer">
            API Health
            <ArrowUpRight size={16} />
          </a>
        </header>
        {liveNotice ? <div className="live-banner">{liveNotice}</div> : null}
        {children}
      </main>
    </div>
  );
}

function DashboardPage({ refreshKey }) {
  const { isManager } = useAuth();
  const dashboard = useAsync(() => api('/api/dashboard'), [refreshKey]);

  const stats = dashboard.data?.stats || {};
  const recent = dashboard.data?.recent || [];
  const recentWhatsApp = dashboard.data?.recentWhatsApp || [];
  const recentCampaigns = dashboard.data?.recentCampaigns || [];
  const teamSnapshot = dashboard.data?.teamSnapshot || [];

  const kpiCards = [
    {
      to: '/calls',
      icon: '📞',
      label: 'Completed Calls',
      value: stats.total_calls ?? 0,
      sub: 'Live Supabase Calling DB',
      accent: '#eff6ff',
      border: '#bfdbfe',
      color: '#1d4ed8',
    },
    {
      to: '/platforms/whatsapp',
      icon: '💬',
      label: 'WhatsApp Chats',
      value: stats.whatsapp_messages ?? 0,
      sub: 'Multi-Device Work SIMs',
      accent: '#ecfdf5',
      border: '#a7f3d0',
      color: '#047857',
    },
    {
      to: '/pitch-training',
      icon: '✨',
      label: 'Pitch Training',
      value: stats.avg_pitch_score != null ? `${stats.avg_pitch_score} / 10` : `${stats.pitch_evaluated ?? 0}`,
      sub: `${stats.pitch_evaluated ?? 0} AI-scored interactions`,
      accent: '#f5f3ff',
      border: '#ddd6fe',
      color: '#6d28d9',
    },
    {
      to: '/platforms/campaign',
      icon: '📣',
      label: 'Campaign Events',
      value: stats.campaign_events ?? 0,
      sub: 'Manyreach Live Outreach',
      accent: '#fffbeb',
      border: '#fde68a',
      color: '#b45309',
      managerOnly: true,
    },
    {
      to: '/platforms/email',
      icon: '📧',
      label: 'Executive Emails',
      value: stats.zoho_emails ?? 0,
      sub: 'Tracked Zoho Mailboxes',
      accent: '#f0f9ff',
      border: '#bae6fd',
      color: '#0369a1',
    },
    {
      to: '/zoho-crm',
      icon: '💼',
      label: 'CRM & Total Leads',
      value: stats.total_leads ?? 0,
      sub: `${stats.zoho_leads ?? 0} Zoho CRM · ${stats.hot_leads ?? 0} Hot`,
      accent: '#f8fafc',
      border: '#cbd5e1',
      color: '#334155',
    },
  ].filter((card) => !card.managerOnly || isManager);

  return (
    <section className="page-stack" style={{ gap: '1.15rem' }}>
      {/* CLEAN EXECUTIVE HEADER */}
      <div
        className="hero-panel"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <div className="eyebrow">Climeto Command Center</div>
          <h3 style={{ margin: '0.2rem 0 0.3rem 0' }}>Sales Intelligence Overview</h3>
          <p style={{ margin: 0, color: '#475569', fontSize: '0.9rem' }}>
            Click any channel card below to inspect live Calls, WhatsApp chats, Campaigns, Zoho CRM, or AI Pitch Coaching.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
          <Link className="primary-button" to="/pitch-training" style={{ padding: '0.48rem 0.95rem', fontSize: '0.84rem' }}>
            ✨ Open Pitch Training
          </Link>
          <Link className="ghost-button" to="/calls" style={{ padding: '0.48rem 0.85rem', fontSize: '0.84rem' }}>
            📞 All Calls
          </Link>
          <Link className="ghost-button" to="/platforms/whatsapp" style={{ padding: '0.48rem 0.85rem', fontSize: '0.84rem' }}>
            💬 WhatsApp
          </Link>
        </div>
      </div>

      {dashboard.error ? <ErrorCard message={dashboard.error} /> : null}

      {/* CLICKABLE CHANNEL KPI CARDS — balanced 1-row (5 cards for Exec) or 3x2 (6 cards for Admin) */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isManager
            ? 'repeat(auto-fit, minmax(280px, 1fr))'
            : 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: '0.85rem',
        }}
      >
        {kpiCards.map((card) => (
          <Link
            key={card.to}
            to={card.to}
            style={{
              textDecoration: 'none',
              background: '#ffffff',
              border: `1px solid ${card.border}`,
              borderRadius: '16px',
              padding: '1rem 1.1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.45rem',
              boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
              transition: 'transform 0.12s ease, box-shadow 0.12s ease',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 600, color: '#475569' }}>{card.label}</span>
              <span
                style={{
                  width: '30px',
                  height: '30px',
                  borderRadius: '9px',
                  background: card.accent,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.95rem',
                }}
              >
                {card.icon}
              </span>
            </div>
            <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#0f172a', lineHeight: 1.1 }}>
              {dashboard.loading ? '—' : card.value}
            </div>
            <div style={{ fontSize: '0.76rem', color: card.color, fontWeight: 600 }}>
              {card.sub} →
            </div>
          </Link>
        ))}
      </div>

      {/* ROW 1: LATEST CALLS + LATEST WHATSAPP CHATS */}
      <div className="two-column">
        <section className="card">
          <div className="section-head">
            <div>
              <h3>📞 Latest Calls</h3>
              <p>Most recent completed sales calls from Supabase.</p>
            </div>
            <Link className="text-link" to="/calls">
              View all ({stats.total_calls ?? 0})
            </Link>
          </div>

          {dashboard.loading ? <LoadingBlock label="Loading recent calls..." /> : null}
          {!dashboard.loading && recent.length === 0 ? <EmptyBlock label="No calls synced yet." /> : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {recent.map((call) => (
              <Link
                key={call.id}
                to={`/calls/${call.id}`}
                style={{
                  textDecoration: 'none',
                  padding: '0.8rem 0.95rem',
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  background: '#f8fafc',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.3rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <strong style={{ color: '#0f172a', fontSize: '0.92rem' }}>{call.client_name || call.client_phone || 'Client'}</strong>
                  <span style={{ fontSize: '0.75rem', color: '#64748b' }}>{formatDateTime(call.created_at)}</span>
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.76rem' }}>
                  <span className="pill neutral" style={{ padding: '0.18rem 0.55rem', fontSize: '0.74rem' }}>
                    👤 {call.executive_name}
                  </span>
                  <span style={{ color: '#64748b' }}>⏱ {formatDuration(call.duration_seconds)}</span>
                </div>
                <p style={{ margin: '0.15rem 0 0', fontSize: '0.82rem', color: '#334155', lineHeight: 1.4 }}>
                  {(call.summary || call.next_action || 'Click to view call transcript & summary').slice(0, 120)}
                </p>
              </Link>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="section-head">
            <div>
              <h3>💬 Latest WhatsApp Chats</h3>
              <p>Live client messages across linked executive numbers.</p>
            </div>
            <Link className="text-link" to="/platforms/whatsapp">
              View all ({stats.whatsapp_messages ?? 0})
            </Link>
          </div>

          {dashboard.loading ? <LoadingBlock label="Loading WhatsApp chats..." /> : null}
          {!dashboard.loading && recentWhatsApp.length === 0 ? <EmptyBlock label="No WhatsApp messages yet." /> : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {recentWhatsApp.map((msg) => {
              const isIncoming = msg.direction === 'incoming';
              return (
                <Link
                  key={msg.id}
                  to={msg.lead_id ? `/leads/${msg.lead_id}` : '/platforms/whatsapp'}
                  style={{
                    textDecoration: 'none',
                    padding: '0.8rem 0.95rem',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    borderLeft: `4px solid ${isIncoming ? '#10b981' : '#3b82f6'}`,
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.3rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <strong style={{ color: '#0f172a', fontSize: '0.92rem' }}>{msg.client_name || msg.client_phone}</strong>
                    <span style={{ fontSize: '0.75rem', color: '#64748b' }}>{formatDateTime(msg.timestamp)}</span>
                  </div>
                  <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.74rem' }}>
                    <span className={`pill ${isIncoming ? 'good' : 'neutral'}`} style={{ padding: '0.15rem 0.55rem', fontSize: '0.72rem' }}>
                      {isIncoming ? 'Received' : 'Sent'}
                    </span>
                    <span style={{ color: '#64748b' }}>Exec: {msg.executive_name}</span>
                  </div>
                  <p style={{ margin: '0.1rem 0 0', fontSize: '0.82rem', color: '#334155', lineHeight: 1.4 }}>
                    {String(msg.message || '').slice(0, 120)}
                  </p>
                </Link>
              );
            })}
          </div>
        </section>
      </div>

      {/* ROW 2: TEAM PERFORMANCE SNAPSHOT + LATEST CAMPAIGNS */}
      <div className="two-column">
        <section className="card">
          <div className="section-head">
            <div>
              <h3>🏆 Team Performance Snapshot</h3>
              <p>Calls completed and AI Pitch Training scores per executive.</p>
            </div>
            <Link className="text-link" to="/pitch-training">
              Full Scorecards
            </Link>
          </div>

          {!dashboard.loading && teamSnapshot.length === 0 ? (
            <EmptyBlock label="No executive activity yet." />
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {teamSnapshot.map((ex) => {
              const hasScore = ex.avg_score != null;
              const scoreToneClass = !hasScore ? 'neutral' : ex.avg_score >= 7.5 ? 'good' : ex.avg_score >= 5 ? 'mid' : 'low';
              return (
                <Link
                  key={ex.executive_name}
                  to="/pitch-training"
                  style={{
                    textDecoration: 'none',
                    padding: '0.75rem 0.95rem',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                  }}
                >
                  <div>
                    <strong style={{ color: '#0f172a', fontSize: '0.92rem' }}>{ex.executive_name}</strong>
                    <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '0.15rem' }}>
                      📞 {ex.call_count} Calls · ✨ {ex.evaluated_count} Pitch Evals
                    </div>
                  </div>
                  <span className={`pill ${scoreToneClass}`} style={{ padding: '0.25rem 0.65rem', fontSize: '0.78rem' }}>
                    {hasScore ? `${ex.avg_score} / 10` : 'Pending Eval'}
                  </span>
                </Link>
              );
            })}
          </div>
        </section>

        <section className="card">
          <div className="section-head">
            <div>
              <h3>📣 Latest Campaign Activity</h3>
              <p>Recent Manyreach email replies, opens, and outreach.</p>
            </div>
            <Link className="text-link" to="/platforms/campaign">
              View all ({stats.campaign_events ?? 0})
            </Link>
          </div>

          {!dashboard.loading && recentCampaigns.length === 0 ? (
            <EmptyBlock label="No campaign events synced yet." />
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {recentCampaigns.map((ev) => {
              const badge = eventTypeBadge(ev.event_type);
              return (
                <Link
                  key={ev.id}
                  to="/platforms/campaign"
                  style={{
                    textDecoration: 'none',
                    padding: '0.75rem 0.95rem',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.25rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                      <span className={`pill ${badge.tone}`} style={{ padding: '0.15rem 0.55rem', fontSize: '0.72rem' }}>
                        {badge.label}
                      </span>
                      <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>{ev.lead_name || ev.lead_email || 'Prospect'}</strong>
                    </span>
                    <span style={{ fontSize: '0.74rem', color: '#64748b' }}>{formatDateTime(ev.occurred_at)}</span>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.81rem', color: '#334155' }}>
                    {cleanPreviewText(ev.title).slice(0, 110)}
                  </p>
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </section>
  );
}

function formatPrettyPhone(raw = '') {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return raw || 'Phone not mapped';
}

function getInitials(name = '') {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'EX';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function CallsPage({ refreshKey }) {
  const { isManager } = useAuth();
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState('');
  const [showNumbers, setShowNumbers] = useState(true);
  const callsState = useAsync(
    () => api(`/api/calls?search=${encodeURIComponent(search)}&stage=${encodeURIComponent(stage)}`),
    [search, stage, refreshKey],
  );
  const connectedState = useAsync(
    () => (isManager ? api('/api/calls/connected-numbers') : Promise.resolve(null)),
    [isManager, refreshKey],
  );

  const calls = callsState.data || [];
  const connectedData = connectedState.data;
  const connectedNumbers = connectedData?.numbers || [];
  const totalConnectedCalls = connectedNumbers.reduce((sum, n) => sum + Number(n.call_count || 0), 0);
  const stages = Array.from(new Set(calls.map((item) => item.stage).filter(Boolean)));
  const callsPager = usePagination(calls, 10);

  return (
    <section className="page-stack">
      <div className="section-head">
        <div>
          <h3>Completed Calls</h3>
          <p>As soon as a call ends, this list automatically refreshes to display the new entry.</p>
        </div>
      </div>

      {isManager && connectedData ? (
        <section className="card" style={{ padding: '1rem 1.2rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: showNumbers ? '0.85rem' : 0 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.98rem', color: '#0f172a' }}>
                  📱 Connected Calling Numbers
                </strong>
                <span className="pill neutral" style={{ fontSize: '0.74rem', padding: '0.15rem 0.55rem' }}>
                  {connectedData.total_connected || connectedNumbers.length} Devices
                </span>
                <span className="pill good" style={{ fontSize: '0.74rem', padding: '0.15rem 0.55rem' }}>
                  🟢 {connectedData.active_today_count || 0} Active Today
                </span>
              </div>
              <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: '#64748b' }}>
                Click any executive card to filter their calls below.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}>
              {search ? (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => setSearch('')}
                  style={{ padding: '0.3rem 0.7rem', fontSize: '0.76rem' }}
                >
                  All Calls ({totalConnectedCalls})
                </button>
              ) : null}
              <button
                type="button"
                className="ghost-button"
                onClick={() => setShowNumbers((v) => !v)}
                style={{ padding: '0.28rem 0.65rem', fontSize: '0.76rem' }}
              >
                {showNumbers ? 'Hide List' : 'Show List'}
              </button>
            </div>
          </div>

          {showNumbers ? (
            connectedNumbers.length === 0 ? (
              <div style={{ fontSize: '0.84rem', color: '#64748b' }}>No connected calling numbers synced yet.</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(235px, 1fr))', gap: '0.7rem' }}>
                {connectedNumbers.map((num) => {
                  const isSelected = search && search.toLowerCase() === String(num.name || '').toLowerCase();
                  const statusLabel = num.active_today
                    ? 'Active Today'
                    : num.call_count > 0
                      ? 'Connected'
                      : 'Ready';
                  return (
                    <button
                      key={num.id}
                      type="button"
                      onClick={() => setSearch(isSelected ? '' : num.name)}
                      style={{
                        textAlign: 'left',
                        padding: '0.75rem 0.9rem',
                        borderRadius: '12px',
                        cursor: 'pointer',
                        border: isSelected ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                        background: isSelected ? '#eff6ff' : '#ffffff',
                        boxShadow: isSelected
                          ? '0 4px 12px rgba(37, 99, 235, 0.12)'
                          : '0 1px 3px rgba(15, 23, 42, 0.04)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.45rem',
                        transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', minWidth: 0 }}>
                          <span
                            style={{
                              width: '32px',
                              height: '32px',
                              borderRadius: '999px',
                              background: num.active_today ? '#dcfce7' : '#f1f5f9',
                              color: num.active_today ? '#166534' : '#334155',
                              border: `1.5px solid ${num.active_today ? '#22c55e' : '#cbd5e1'}`,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              flexShrink: 0,
                            }}
                          >
                            {getInitials(num.name)}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {num.name}
                            </div>
                            <div style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 500 }}>
                              {formatPrettyPhone(num.phone)}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`pill ${isSelected ? 'good' : num.call_count > 0 ? 'neutral' : 'mid'}`}
                          style={{ padding: '0.14rem 0.5rem', fontSize: '0.72rem', flexShrink: 0 }}
                        >
                          {isSelected ? `✓ ${num.call_count}` : `${num.call_count} calls`}
                        </span>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.35rem', borderTop: '1px solid #f1f5f9', fontSize: '0.72rem', color: '#64748b' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontWeight: 600, color: num.active_today ? '#15803d' : '#64748b' }}>
                          <span style={{ width: '6px', height: '6px', borderRadius: '999px', background: num.active_today ? '#16a34a' : '#94a3b8' }} />
                          {statusLabel}
                        </span>
                        <span>
                          {num.last_call_at ? formatDateTime(num.last_call_at) : 'Waiting for calls'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )
          ) : null}
        </section>
      ) : null}

      <div className="card filter-bar">
        <div className="search-box">
          <Search size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by executive, client, or phone"
          />
        </div>
        <select value={stage} onChange={(event) => setStage(event.target.value)}>
          <option value="">All stages</option>
          {stages.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>

      {callsState.error ? <ErrorCard message={callsState.error} /> : null}
      {callsState.loading ? <LoadingBlock label="Loading calls..." /> : null}
      {!callsState.loading && calls.length === 0 ? <EmptyBlock label="No matching calls found." /> : null}

      <div className="calls-grid">
        {callsPager.pageItems.map((call) => (
          <article key={call.id} className="call-card">
            <div className="call-top">
              <div>
                <div className="eyebrow">{formatDateTime(call.created_at)}</div>
                <h3>
                  {call.executive_name} {'->'} {call.client_name}
                </h3>
              </div>
              <span className={`pill ${scoreTone(call.score?.overall)}`}>{call.sentiment}</span>
            </div>

            <div className="call-meta">
              <span>{call.client_phone}</span>
              <span>{call.direction}</span>
              <span>{formatDuration(call.duration_seconds)}</span>
              <span>{call.stage || 'No stage'}</span>
            </div>

            <div className="info-block">
              <label>Response</label>
              <p>{formatResponseText(call.sentiment)}</p>
            </div>
            <div className="info-block">
              <label>Promise</label>
              <p>{formatPromiseText(call.promise)}</p>
            </div>
            <div className="info-block">
              <label>Important</label>
              <p className="clamp-3">{formatImportantPoint(call.next_action)}</p>
            </div>

            <div className="call-footer">
              <div className="score-chip">Score {call.score?.overall ?? '-'}/5</div>
              <div className="row-actions">
                <Link className="ghost-button" to={`/leads/${call.lead_id}`}>
                  Lead 360
                </Link>
                <Link className="primary-button" to={`/calls/${call.id}`}>
                  Open detail
                </Link>
              </div>
            </div>
          </article>
        ))}
      </div>

      <PaginationBar
        page={callsPager.page}
        pageSize={callsPager.pageSize}
        totalItems={callsPager.totalItems}
        totalPages={callsPager.totalPages}
        onPageChange={callsPager.setPage}
        onPageSizeChange={callsPager.setPageSize}
      />
    </section>
  );
}

function CallDetailPage({ refreshKey }) {
  const { callId } = useParams();
  const navigate = useNavigate();
  const callState = useAsync(() => api(`/api/calls/${callId}`), [callId, refreshKey]);
  const settingsState = useAsync(() => api('/api/settings/zoho'), []);
  const leadId = callState.data?.lead_id;
  const leadState = useAsync(
    () => (leadId ? api(`/api/leads/${leadId}`) : Promise.resolve(null)),
    [leadId, refreshKey],
  );

  const call = callState.data;
  const lead = leadState.data?.lead;
  const zohoUrl = buildZohoUrl(call, settingsState.data);

  return (
    <section className="page-stack">
      <div className="row-actions">
        <button className="ghost-button" type="button" onClick={() => navigate('/calls')}>
          <ArrowLeft size={16} />
          Back to calls
        </button>
        {zohoUrl ? (
          <a className="primary-button" href={zohoUrl} target="_blank" rel="noreferrer">
            Open in Zoho CRM
            <ArrowUpRight size={16} />
          </a>
        ) : (
          <span className="pill neutral">Zoho navigation pending config</span>
        )}
      </div>

      {callState.error ? <ErrorCard message={callState.error} /> : null}
      {callState.loading ? <LoadingBlock label="Loading call detail..." /> : null}

      {call ? (
        <>
          <section className="card">
            <div className="section-head">
              <div>
                <div className="eyebrow">Call snapshot</div>
                <h3>
                  {call.executive_name} {'->'} {call.client_name}
                </h3>
              </div>
              <div className="hero-badges">
                <span className="pill neutral">{call.direction}</span>
                <span className="pill neutral">{formatDuration(call.duration_seconds)}</span>
                <span className={`pill ${scoreTone(call.score?.overall)}`}>{call.sentiment}</span>
              </div>
            </div>

            <div className="detail-grid">
              <InfoCard title="Client phone" value={call.client_phone} />
              <InfoCard title="Stage" value={call.stage || 'Not mapped yet'} />
              <InfoCard title="Promise" value={formatPromiseText(call.promise)} />
              <InfoCard title="Important" value={formatImportantPoint(call.next_action)} />
            </div>
          </section>

          <div className="two-column">
            <section className="card">
              <div className="section-head">
                <div>
                  <h3>Business Outcome</h3>
                  <p>Call summary and captured commitments.</p>
                </div>
              </div>
              <div className="info-block">
                <label>Summary</label>
                <p>{call.summary}</p>
              </div>
              <div className="info-block">
                <label>Transcript</label>
                <pre className="transcript">{normalizeTranscript(call.transcript)}</pre>
              </div>
            </section>

            <section className="card">
              <div className="section-head">
                <div>
                  <h3>Score Card</h3>
                  <p>Coaching remains asynchronous, with score visibility provided here.</p>
                </div>
              </div>
              <ScoreCard score={call.score} />
            </section>
          </div>

          <div className="two-column">
            <section className="card">
              <div className="section-head">
                <div>
                  <h3>Lead Context</h3>
                  <p>Direct bridge to the Lead 360 view.</p>
                </div>
                {lead ? (
                  <Link className="text-link" to={`/leads/${lead.id}`}>
                    Open Lead 360
                  </Link>
                ) : null}
              </div>

              {leadState.loading ? <LoadingBlock label="Loading lead context..." /> : null}
              {lead ? (
                <div className="stack-list compact">
                  <div className="list-row">
                    <div>
                      <strong>{lead.client_name}</strong>
                      <p>{lead.company}</p>
                    </div>
                    <div>
                      <strong>{lead.stage}</strong>
                      <p>{lead.hotness} priority</p>
                    </div>
                  </div>
                  <div className="info-block">
                    <label>Last summary</label>
                    <p>{lead.latest_summary}</p>
                  </div>
                  <div className="info-block">
                    <label>Planned next action</label>
                    <p>{formatImportantPoint(lead.next_action)}</p>
                  </div>
                </div>
              ) : null}
            </section>

            <section className="card">
              <div className="section-head">
                <div>
                  <h3>Related Platform Activities</h3>
                  <p>Follow-up activity trail across email, WhatsApp, and campaigns.</p>
                </div>
              </div>

              {leadState.data?.activities?.length ? (
                <div className="stack-list compact">
                  {leadState.data.activities.map((item) => (
                    <div key={item.id} className="list-row">
                      <div>
                        <strong className="capitalize">{item.platform}</strong>
                        <p>{item.title}</p>
                      </div>
                      <div>
                        <strong>{formatDateTime(item.created_at)}</strong>
                        <p>{item.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyBlock label="No linked platform activities yet." />
              )}
            </section>
          </div>
        </>
      ) : null}
    </section>
  );
}

function isPhoneDisplay(val = '') {
  const s = String(val || '').trim();
  if (!s) return true;
  return /^\d{7,16}$/.test(s.replace(/[\s\-()+]/g, ''));
}

function Lead360Page({ refreshKey }) {
  const [localRefresh, setLocalRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveMsg, setResolveMsg] = useState('');

  const leadsState = useAsync(() => api('/api/leads'), [refreshKey, localRefresh]);
  const leads = leadsState.data || [];

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return leads;
    return leads.filter((l) =>
      `${l.client_name || ''} ${l.company || ''} ${l.client_phone || ''} ${l.email || ''} ${l.stage || ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [leads, search]);

  const leadsPager = usePagination(filteredLeads, 12);

  async function handleAutoMatchZoho() {
    try {
      setResolving(true);
      setResolveMsg('');
      const res = await fetch(`${API_BASE}/api/leads/resolve-names`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 35 }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Auto-match failed');
      const d = json.data || {};
      setResolveMsg(
        `Matched ${d.linked || 0} lead(s) with Zoho CRM and merged ${d.merged || 0} duplicate(s) (checked ${d.checked || 0} numbers).`,
      );
      setLocalRefresh((v) => v + 1);
    } catch (err) {
      setResolveMsg(`Auto-match error: ${err.message}`);
    } finally {
      setResolving(false);
    }
  }

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <h3>Merged Lead Story</h3>
            <p>Unified client profiles with Name, Mobile Number, Zoho CRM link, and cross-channel history.</p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="primary-button"
              disabled={resolving}
              onClick={handleAutoMatchZoho}
              style={{ padding: '0.42rem 0.9rem', fontSize: '0.82rem' }}
            >
              {resolving ? '⏳ Matching with Zoho...' : '🔗 Auto-Match Names with Zoho'}
            </button>
          </div>
        </div>

        {resolveMsg ? (
          <div className="status-card" style={{ marginBottom: '0.85rem', fontSize: '0.84rem' }}>
            {resolveMsg}
          </div>
        ) : null}

        <div className="filter-bar" style={{ padding: '0.65rem 0', borderTop: '1px solid #eef2f8', marginBottom: '0.5rem' }}>
          <div className="search-box">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by client name, company, mobile number, or stage..."
            />
          </div>
        </div>

        {leadsState.loading ? <LoadingBlock label="Loading leads..." /> : null}
        {leadsState.error ? <ErrorCard message={leadsState.error} /> : null}
        {!leadsState.loading && filteredLeads.length === 0 ? (
          <EmptyBlock label="No matching leads found." />
        ) : null}

        <div className="stack-list">
          {leadsPager.pageItems.map((lead) => {
            const resolvedName = !isPhoneDisplay(lead.client_name)
              ? lead.client_name
              : !isPhoneDisplay(lead.company)
                ? lead.company
                : '';
            const unnamed = !resolvedName;
            const hasCompany = lead.company && !isPhoneDisplay(lead.company) && lead.company !== resolvedName;
            return (
              <Link key={lead.id} className="list-row" to={`/leads/${lead.id}`}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <strong>{unnamed ? 'Unnamed Contact' : resolvedName}</strong>
                    {unnamed ? (
                      <span className="pill mid" style={{ padding: '0.12rem 0.48rem', fontSize: '0.7rem' }}>
                        Add Name
                      </span>
                    ) : null}
                  </div>
                  <p style={{ marginTop: '0.2rem', fontWeight: 500, color: '#334155' }}>
                    📞 {lead.client_phone || 'No phone'}
                  </p>
                  {hasCompany ? (
                    <p className="muted-line" style={{ fontSize: '0.78rem' }}>
                      🏢 {lead.company}
                    </p>
                  ) : null}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
                    <span className="pill neutral" style={{ padding: '0.15rem 0.55rem', fontSize: '0.74rem' }}>
                      {lead.stage || 'Contacted'}
                    </span>
                    {lead.zoho_url ? (
                      <span className="pill good" style={{ padding: '0.15rem 0.55rem', fontSize: '0.72rem' }}>
                        Zoho Linked
                      </span>
                    ) : null}
                  </div>
                  <p>{lead.latest_summary}</p>
                </div>
                <div className="meta-align">
                  <div>{lead.call_count || 0} call{lead.call_count === 1 ? '' : 's'}</div>
                  <div style={{ fontSize: '0.76rem', color: '#047857', marginTop: '0.15rem' }}>
                    {lead.whatsapp_count || 0} WhatsApp
                  </div>
                </div>
              </Link>
            );
          })}
        </div>

        <PaginationBar
          page={leadsPager.page}
          pageSize={leadsPager.pageSize}
          totalItems={leadsPager.totalItems}
          totalPages={leadsPager.totalPages}
          onPageChange={leadsPager.setPage}
          onPageSizeChange={leadsPager.setPageSize}
        />
      </section>
    </section>
  );
}

function ZohoCrmPage({ refreshKey }) {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('zoho');
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  const leadsState = useAsync(() => api('/api/leads'), [refreshKey, syncing]);
  const settingsState = useAsync(() => api('/api/settings/zoho'), []);

  const leads = leadsState.data || [];
  const settings = settingsState.data || {};
  const crmUrl = settings.baseUrl || 'https://crm.zoho.in/crm/tab/Leads';

  async function handleSync() {
    try {
      setSyncing(true);
      setSyncMsg('');
      const res = await fetch(`${API_BASE}/api/settings/zoho/sync`, { method: 'POST' });
      const json = await res.json();
      if (json.data?.ok) {
        setSyncMsg(`Sync success! Processed: ${json.data.processed}, Inserted: ${json.data.inserted}, Updated: ${json.data.updated}`);
      } else {
        setSyncMsg(json.data?.message || json.message || 'Sync not ready. Check .env credentials.');
      }
    } catch (err) {
      setSyncMsg(`Sync error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  const stages = Array.from(new Set(leads.map((l) => l.stage).filter(Boolean)));
  const isZohoLead = (l) => String(l.id || '').startsWith('zoho-');
  const isWaLead = (l) => String(l.id || '').startsWith('wa-');
  const zohoCount = leads.filter(isZohoLead).length;
  const waCount = leads.filter(isWaLead).length;
  const callingCount = leads.length - zohoCount - waCount;

  const filtered = leads.filter((l) => {
    const text = `${l.client_name} ${l.company} ${l.client_phone} ${l.email}`.toLowerCase();
    const matchesSearch = !search || text.includes(search.toLowerCase());
    const matchesStage = !stageFilter || l.stage === stageFilter;
    const matchesSource =
      sourceFilter === 'all'
        ? true
        : sourceFilter === 'zoho'
          ? isZohoLead(l)
          : sourceFilter === 'whatsapp'
            ? isWaLead(l)
            : !isZohoLead(l) && !isWaLead(l);
    return matchesSearch && matchesStage && matchesSource;
  });
  const crmPager = usePagination(filtered, 12);

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Zoho CRM Integration</div>
            <h3>Zoho CRM Workspace</h3>
            <p>Unified Zoho CRM records with live search, stage management, and direct CRM links.</p>
          </div>
          <div className="row-actions">
            <span className={`pill ${settings.connected ? 'good' : 'neutral'}`}>
              {settings.connected ? 'Zoho Connected' : 'Zoho Pending'}
            </span>
            <button
              type="button"
              className="ghost-button"
              disabled={syncing}
              onClick={handleSync}
              style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Zoho Now'}
            </button>
            <a
              className="primary-button"
              href={crmUrl}
              target="_blank"
              rel="noreferrer"
              style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem' }}
            >
              Open Zoho CRM Portal
              <ArrowUpRight size={15} />
            </a>
          </div>
        </div>

        {syncMsg ? (
          <div className="status-card" style={{ marginBottom: '1rem' }}>
            {syncMsg}
          </div>
        ) : null}

        <div className="detail-grid" style={{ marginBottom: '1.25rem' }}>
          <InfoCard title="Zoho CRM Leads" value={`${zohoCount} (of ${leads.length} total)`} />
          <InfoCard title="CRM Mode" value={settings.mode || 'template'} />
          <InfoCard title="CRM Base URL" value={settings.baseUrl || 'https://crm.zoho.in/crm/tab/Leads'} />
          <InfoCard
            title="Auto-Sync Status"
            value={
              settings.hasCredentials
                ? 'Active (Every 5 mins)'
                : 'Navigation Linked (Add keys to .env for automatic sync)'
            }
          />
        </div>

        <div className="filter-bar" style={{ padding: '0.75rem 0', borderTop: '1px solid #eef2f8' }}>
          <div className="search-box">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by client name, company, phone, or email..."
            />
          </div>
          <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
            <option value="zoho">Zoho CRM Only ({zohoCount})</option>
            <option value="all">All Workspace Leads ({leads.length})</option>
            <option value="calling">Calling Leads ({callingCount})</option>
            <option value="whatsapp">WhatsApp Leads ({waCount})</option>
          </select>
          <select value={stageFilter} onChange={(e) => setStageFilter(e.target.value)}>
            <option value="">All Stages</option>
            {stages.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>

        {leadsState.loading ? <LoadingBlock label="Loading Zoho CRM leads..." /> : null}
        {leadsState.error ? <ErrorCard message={leadsState.error} /> : null}
        {!leadsState.loading && filtered.length === 0 ? (
          <EmptyBlock label="No leads matching criteria." />
        ) : null}

        <div className="stack-list">
          {crmPager.pageItems.map((lead) => {
            const zohoUrl = buildZohoUrl(lead, settings);
            return (
              <div key={lead.id} className="list-row">
                <div>
                  <strong>{lead.client_name}</strong>
                  <p>{lead.company || 'No Company'}</p>
                  <p className="muted-line">{lead.client_phone || lead.email || '-'}</p>
                </div>
                <div>
                  <div className="row-actions" style={{ marginBottom: '0.35rem' }}>
                    <span className={`pill ${lead.hotness === 'hot' ? 'good' : 'neutral'}`}>
                      {lead.stage || 'Contacted'}
                    </span>
                    {lead.hotness ? <span className="pill neutral">{lead.hotness} priority</span> : null}
                  </div>
                  <strong>{lead.latest_summary}</strong>
                  <p>{lead.next_action || 'Follow up with lead'}</p>
                </div>
                <div className="meta-align">
                  <div className="row-actions">
                    <Link
                      className="ghost-button"
                      to={`/leads/${lead.id}`}
                      style={{ padding: '0.3rem 0.65rem', fontSize: '0.8rem' }}
                    >
                      Lead 360
                    </Link>
                    {zohoUrl ? (
                      <a
                        className="primary-button"
                        href={zohoUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.8rem' }}
                      >
                        Open in Zoho
                        <ArrowUpRight size={13} />
                      </a>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <PaginationBar
          page={crmPager.page}
          pageSize={crmPager.pageSize}
          totalItems={crmPager.totalItems}
          totalPages={crmPager.totalPages}
          onPageChange={crmPager.setPage}
          onPageSizeChange={crmPager.setPageSize}
        />
      </section>
    </section>
  );
}

function ZohoAccountsPage({ refreshKey }) {
  const [search, setSearch] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  const accountsState = useAsync(() => api('/api/zoho/accounts'), [refreshKey, syncing]);
  const data = accountsState.data || {};
  const meta = data.meta || {};
  const accounts = data.accounts || [];
  const authStatus = data.authStatus || {};

  const filteredAccounts = useMemo(() => {
    if (!search) return accounts;
    const q = search.toLowerCase();
    return accounts.filter(
      (a) =>
        (a.account_name || '').toLowerCase().includes(q) ||
        (a.industry || '').toLowerCase().includes(q) ||
        (a.billing_city || '').toLowerCase().includes(q) ||
        (a.owner_name || '').toLowerCase().includes(q),
    );
  }, [accounts, search]);
  const accountsPager = usePagination(filteredAccounts, 12);

  async function handleSync() {
    try {
      setSyncing(true);
      setSyncMsg('');
      const res = await fetch(`${API_BASE}/api/zoho/accounts/sync`, { method: 'POST' });
      const json = await res.json();
      if (json.data?.ok) {
        setSyncMsg(
          `Sync completed! Accounts & CRM refreshed (${json.data.processed || 0} records processed).`,
        );
      } else {
        setSyncMsg(json.data?.message || json.message || 'Sync not ready. Check .env credentials.');
      }
    } catch (err) {
      setSyncMsg(`Sync error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="page-stack">
      {/* CARD 1: Zoho Accounts Identity & Organization Portal */}
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Identity & Security Portal</div>
            <h3>Zoho Accounts (accounts.zoho.in)</h3>
            <p>
              Single Sign-On (SSO), OAuth 2.0 authorization, active user sessions, and organization identity.
            </p>
          </div>
          <div className="row-actions">
            <span className={`pill ${authStatus.connected ? 'good' : 'neutral'}`}>
              {authStatus.connected ? 'OAuth 2.0: Connected' : 'Ready / Active'}
            </span>
            <button
              type="button"
              className="ghost-button"
              disabled={syncing}
              onClick={handleSync}
              style={{ padding: '0.35rem 0.8rem', fontSize: '0.82rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Accounts'}
            </button>
            <a
              className="primary-button"
              href="https://accounts.zoho.in"
              target="_blank"
              rel="noreferrer"
              style={{ padding: '0.35rem 0.8rem', fontSize: '0.82rem' }}
            >
              Manage Zoho Account
              <ArrowUpRight size={14} />
            </a>
          </div>
        </div>

        {syncMsg ? (
          <div
            style={{
              padding: '0.6rem 0.9rem',
              marginBottom: '1rem',
              borderRadius: '8px',
              fontSize: '0.85rem',
              backgroundColor: syncMsg.includes('error') ? '#ffefef' : '#eaf7ee',
              color: syncMsg.includes('error') ? '#c53030' : '#22543d',
              border: `1px solid ${syncMsg.includes('error') ? '#fed7d7' : '#c6f6d5'}`,
            }}
          >
            {syncMsg}
          </div>
        ) : null}

        <div className="stats-grid" style={{ marginBottom: '1.25rem' }}>
          <div className="stat-card">
            <span>Account User</span>
            <strong>{meta.user_name || 'Zoho User'}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              {meta.user_email || 'admin@climeto.com'}
            </p>
          </div>
          <div className="stat-card">
            <span>Organization</span>
            <strong>{meta.org_name || 'Climeto Global Ltd'}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              Org ID: {meta.org_id || '700192841'}
            </p>
          </div>
          <div className="stat-card">
            <span>Account Role</span>
            <strong>{meta.role || 'Super Administrator'}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              ZUID: {meta.zuid || '60029188471'}
            </p>
          </div>
          <div className="stat-card">
            <span>Auth Server & Status</span>
            <strong>accounts.zoho.in</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              {meta.status || 'Active Session'}
            </p>
          </div>
        </div>

        <div
          style={{
            padding: '0.85rem 1.1rem',
            borderRadius: '10px',
            backgroundColor: 'rgba(238, 242, 248, 0.6)',
            border: '1px solid #e2e8f0',
            fontSize: '0.84rem',
            lineHeight: '1.45',
            color: '#475569',
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <ShieldCheck size={20} style={{ color: '#0284c7', flexShrink: 0 }} />
          <div>
            <strong>Zoho Accounts Security Note:</strong> Passwords, Two-Factor Authentication (2FA), and Multi-User Session controls are managed centrally inside the Zoho Accounts IAM service. This intelligence workspace connects securely via OAuth 2.0 tokens without ever storing your Zoho password.
          </div>
        </div>
      </section>

      {/* CARD 2: Zoho Accounts / Companies List */}
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Client Directory</div>
            <h3>Company Accounts ({filteredAccounts.length})</h3>
            <p>Corporate accounts and client organizations synced directly from Zoho.</p>
          </div>
        </div>

        <div className="filter-bar" style={{ padding: '0.75rem 0', borderTop: '1px solid #eef2f8' }}>
          <div className="search-box">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search accounts by company name, industry, city, or owner..."
            />
          </div>
        </div>

        {accountsState.loading ? <LoadingBlock label="Loading Zoho accounts..." /> : null}
        {accountsState.error ? <ErrorCard message={accountsState.error} /> : null}
        {!accountsState.loading && filteredAccounts.length === 0 ? (
          <EmptyBlock label="No corporate accounts found matching criteria." />
        ) : null}

        <div className="stack-list">
          {accountsPager.pageItems.map((account) => (
            <div key={account.id} className="list-row">
              <div>
                <strong>{account.account_name}</strong>
                <p style={{ marginTop: '0.2rem' }}>{account.phone || '-'}</p>
                {account.website ? (
                  <p className="muted-line" style={{ fontSize: '0.78rem' }}>
                    {account.website}
                  </p>
                ) : null}
              </div>
              <div>
                <div className="row-actions" style={{ marginBottom: '0.35rem' }}>
                  <span className="pill neutral">{account.industry || 'Enterprise'}</span>
                  {account.annual_revenue ? (
                    <span className="pill good">{account.annual_revenue}</span>
                  ) : null}
                </div>
                <p style={{ fontSize: '0.85rem' }}>
                  <strong>Location:</strong> {account.billing_city || 'India'}
                  {account.billing_country ? `, ${account.billing_country}` : ''}
                </p>
                <p className="muted-line" style={{ fontSize: '0.78rem' }}>
                  Owner: {account.owner_name || 'Zoho User'}
                </p>
              </div>
              <div className="meta-align">
                <a
                  className="primary-button"
                  href={account.zoho_url || 'https://crm.zoho.in/crm/tab/Accounts'}
                  target="_blank"
                  rel="noreferrer"
                  style={{ padding: '0.3rem 0.65rem', fontSize: '0.8rem' }}
                >
                  Open in Zoho
                  <ArrowUpRight size={13} />
                </a>
              </div>
            </div>
          ))}
        </div>

        <PaginationBar
          page={accountsPager.page}
          pageSize={accountsPager.pageSize}
          totalItems={accountsPager.totalItems}
          totalPages={accountsPager.totalPages}
          onPageChange={accountsPager.setPage}
          onPageSizeChange={accountsPager.setPageSize}
        />
      </section>
    </section>
  );
}

function LeadDetailPage({ refreshKey }) {
  const { leadId } = useParams();
  const [localRefresh, setLocalRefresh] = useState(0);
  const leadState = useAsync(() => api(`/api/leads/${leadId}`), [leadId, refreshKey, localRefresh]);
  const settingsState = useAsync(() => api('/api/settings/zoho'), []);
  const [activeTab, setActiveTab] = useState('all'); // all | whatsapp | calls | other
  const [suggesting, setSuggesting] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState(null);
  const [copiedReply, setCopiedReply] = useState(false);
  const [editingLead, setEditingLead] = useState(false);
  const [editName, setEditName] = useState('');
  const [editCompany, setEditCompany] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editStage, setEditStage] = useState('Contacted');
  const [editHotness, setEditHotness] = useState('warm');
  const [savingLead, setSavingLead] = useState(false);

  const data = leadState.data;
  const lead = data?.lead;
  const zohoUrl = buildZohoUrl(lead, settingsState.data);
  const leadCalls = data?.calls || [];
  const leadTimeline = data?.timeline || [];

  const waEvents = useMemo(
    () => leadTimeline.filter((i) => String(i.platform || '').toLowerCase() === 'whatsapp'),
    [leadTimeline],
  );
  const otherEvents = useMemo(
    () =>
      leadTimeline.filter((i) => {
        const p = String(i.platform || '').toLowerCase();
        return p !== 'whatsapp' && p !== 'call';
      }),
    [leadTimeline],
  );

  const visibleTimeline = useMemo(() => {
    if (activeTab === 'whatsapp') return waEvents;
    if (activeTab === 'other') return otherEvents;
    return leadTimeline;
  }, [activeTab, leadTimeline, waEvents, otherEvents]);

  const callsPager = usePagination(leadCalls, 6);
  const timelinePager = usePagination(visibleTimeline, 10);

  async function handleSuggestReply() {
    if (!lead?.id) return;
    try {
      setSuggesting(true);
      const res = await fetch(`${API_BASE}/api/training/suggest-reply/${lead.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'whatsapp' }),
      });
      const json = await res.json();
      if (json.success && json.data) {
        setAiSuggestion(json.data);
      }
    } catch {
      // Ignore transient error
    } finally {
      setSuggesting(false);
    }
  }

  function handleCopySuggestion(text) {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedReply(true);
    setTimeout(() => setCopiedReply(false), 1800);
  }

  function openEditLead() {
    if (!lead) return;
    setEditName(isPhoneDisplay(lead.client_name) ? '' : lead.client_name || '');
    setEditCompany(isPhoneDisplay(lead.company) ? '' : lead.company || '');
    setEditEmail(lead.email || '');
    setEditStage(lead.stage || 'Contacted');
    setEditHotness(lead.hotness || 'warm');
    setEditingLead(true);
  }

  async function handleSaveLeadProfile(e) {
    e.preventDefault();
    if (!lead?.id) return;
    try {
      setSavingLead(true);
      const res = await fetch(`${API_BASE}/api/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: editName.trim() || editCompany.trim() || lead.client_name,
          company: editCompany.trim(),
          email: editEmail.trim(),
          stage: editStage,
          hotness: editHotness,
        }),
      });
      if (res.ok) {
        setEditingLead(false);
        setLocalRefresh((v) => v + 1);
      }
    } finally {
      setSavingLead(false);
    }
  }

  return (
    <section className="page-stack" style={{ gap: '1rem' }}>
      <div>
        <Link className="text-link" to="/lead-360" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.86rem' }}>
          <ArrowLeft size={15} /> Back to Lead 360
        </Link>
      </div>

      {leadState.loading ? <LoadingBlock label="Loading lead detail..." /> : null}
      {leadState.error ? <ErrorCard message={leadState.error} /> : null}

      {lead ? (
        <>
          {/* TOP LEAD PROFILE HEADER CARD */}
          <section className="card">
            <div className="section-head" style={{ marginBottom: '1rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                <div
                  style={{
                    width: '46px',
                    height: '46px',
                    borderRadius: '14px',
                    background: '#0f172a',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 700,
                    fontSize: '1rem',
                    flexShrink: 0,
                  }}
                >
                  {String(lead.client_name || 'L').replace(/^\+/, '').slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <div className="eyebrow">Lead 360 Profile</div>
                  <h3 style={{ margin: '0.1rem 0 0.2rem 0' }}>
                    {!isPhoneDisplay(lead.client_name)
                      ? lead.client_name
                      : !isPhoneDisplay(lead.company)
                        ? lead.company
                        : lead.client_name}
                  </h3>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', fontSize: '0.82rem', color: '#475569' }}>
                    {lead.company && !isPhoneDisplay(lead.company) && lead.company !== lead.client_name ? <span>🏢 {lead.company}</span> : null}
                    {lead.client_phone ? <span>📞 {lead.client_phone}</span> : null}
                    {lead.email ? <span>📧 {lead.email}</span> : null}
                  </div>
                </div>
              </div>

              <div className="hero-badges">
                <span className="pill neutral">{lead.stage || 'Contacted'}</span>
                <span className={`pill ${lead.hotness === 'hot' ? 'good' : 'neutral'}`} style={{ textTransform: 'capitalize' }}>
                  {lead.hotness || 'warm'}
                </span>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={openEditLead}
                  style={{ padding: '0.4rem 0.85rem', fontSize: '0.82rem', fontWeight: 600 }}
                >
                  ✏️ Edit Name &amp; Details
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  disabled={suggesting}
                  onClick={handleSuggestReply}
                  style={{ padding: '0.4rem 0.85rem', fontSize: '0.82rem', fontWeight: 600 }}
                >
                  {suggesting ? '⏳ Generating...' : '✨ Suggest Next Reply'}
                </button>
                {zohoUrl ? (
                  <a className="primary-button" href={zohoUrl} target="_blank" rel="noreferrer" style={{ padding: '0.4rem 0.85rem', fontSize: '0.82rem' }}>
                    Open in Zoho CRM
                    <ArrowUpRight size={15} />
                  </a>
                ) : null}
              </div>
            </div>

            {editingLead ? (
              <form
                onSubmit={handleSaveLeadProfile}
                style={{
                  marginBottom: '1rem',
                  padding: '0.9rem 1rem',
                  borderRadius: '12px',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '0.65rem',
                  alignItems: 'end',
                }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '0.25rem' }}>
                    Client Name
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Saurabh Jindal"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '0.25rem' }}>
                    Company
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Jindal Plastics Pvt Ltd"
                    value={editCompany}
                    onChange={(e) => setEditCompany(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '0.25rem' }}>
                    Email
                  </label>
                  <input
                    type="email"
                    placeholder="client@company.com"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '0.25rem' }}>
                    Stage
                  </label>
                  <select
                    value={editStage}
                    onChange={(e) => setEditStage(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff' }}
                  >
                    <option value="Contacted">Contacted</option>
                    <option value="Discovery">Discovery</option>
                    <option value="Qualified">Qualified</option>
                    <option value="Proposal">Proposal</option>
                    <option value="Negotiation">Negotiation</option>
                    <option value="Customer / Contact">Customer / Contact</option>
                    <option value="Lost">Lost</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.73rem', fontWeight: 700, color: '#475569', marginBottom: '0.25rem' }}>
                    Priority
                  </label>
                  <select
                    value={editHotness}
                    onChange={(e) => setEditHotness(e.target.value)}
                    style={{ width: '100%', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff' }}
                  >
                    <option value="hot">Hot</option>
                    <option value="warm">Warm</option>
                    <option value="cold">Cold</option>
                  </select>
                </div>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <button type="submit" className="primary-button" disabled={savingLead} style={{ padding: '0.45rem 0.85rem', fontSize: '0.8rem' }}>
                    {savingLead ? 'Saving...' : 'Save'}
                  </button>
                  <button type="button" className="ghost-button" onClick={() => setEditingLead(false)} style={{ padding: '0.45rem 0.75rem', fontSize: '0.8rem' }}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}

            {/* SUMMARY & NEXT ACTION STRIP */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.75rem' }}>
              <div style={{ padding: '0.8rem 1rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.25rem' }}>
                  Latest Summary
                </div>
                <div style={{ fontSize: '0.86rem', color: '#0f172a', lineHeight: 1.45 }}>
                  {lead.latest_summary || 'No summary captured yet.'}
                </div>
              </div>
              <div style={{ padding: '0.8rem 1rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.25rem' }}>
                  Next Recommended Action
                </div>
                <div style={{ fontSize: '0.86rem', color: '#0f172a', lineHeight: 1.45 }}>
                  {formatImportantPoint(lead.next_action)}
                </div>
              </div>
            </div>

            {aiSuggestion ? (
              <div
                style={{
                  marginTop: '0.85rem',
                  padding: '0.9rem 1rem',
                  borderRadius: '12px',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.4rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <strong style={{ color: '#1e40af', fontSize: '0.84rem' }}>✨ AI Suggested Next WhatsApp Reply</strong>
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => handleCopySuggestion(aiSuggestion.suggested_message)}
                    style={{ padding: '0.25rem 0.65rem', fontSize: '0.76rem' }}
                  >
                    {copiedReply ? '✅ Copied' : '📋 Copy'}
                  </button>
                </div>
                <p style={{ margin: 0, fontSize: '0.88rem', color: '#0f172a', lineHeight: 1.5 }}>
                  {aiSuggestion.suggested_message}
                </p>
                {aiSuggestion.pitch_angle ? (
                  <div style={{ fontSize: '0.78rem', color: '#1e3a8a' }}>
                    <strong>Strategy:</strong> {aiSuggestion.pitch_angle}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* FULL-WIDTH TABBED ACTIVITY TIMELINE (NO EMPTY SPLIT COLUMNS) */}
          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <h3 style={{ margin: '0 0 0.2rem 0' }}>Unified Lead History</h3>
                <p style={{ margin: 0, fontSize: '0.84rem', color: '#64748b' }}>
                  Switch tabs to inspect Calls, WhatsApp chats, or all cross-channel activity cleanly.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                {[
                  { id: 'all', label: `All Activity (${leadTimeline.length})` },
                  { id: 'whatsapp', label: `💬 WhatsApp (${waEvents.length})` },
                  { id: 'calls', label: `📞 Calls (${leadCalls.length})` },
                  { id: 'other', label: `📧 Email & Campaigns (${otherEvents.length})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    style={{
                      padding: '0.38rem 0.8rem',
                      borderRadius: '999px',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: activeTab === tab.id ? '1px solid #2563eb' : '1px solid #cbd5e1',
                      background: activeTab === tab.id ? '#2563eb' : '#ffffff',
                      color: activeTab === tab.id ? '#ffffff' : '#334155',
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {activeTab === 'calls' ? (
              <>
                {leadCalls.length === 0 ? <EmptyBlock label="No calls recorded for this lead yet." /> : null}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                  {callsPager.pageItems.map((call) => (
                    <Link
                      key={call.id}
                      to={`/calls/${call.id}`}
                      style={{
                        textDecoration: 'none',
                        padding: '0.85rem 1rem',
                        borderRadius: '12px',
                        border: '1px solid #e2e8f0',
                        borderLeft: '4px solid #6366f1',
                        background: '#f8fafc',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.3rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span className="pill neutral" style={{ padding: '0.15rem 0.55rem', fontSize: '0.74rem' }}>📞 Call</span>
                          <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>{call.executive_name}</strong>
                          {call.duration_seconds ? (
                            <span style={{ fontSize: '0.76rem', color: '#64748b' }}>⏱ {formatDuration(call.duration_seconds)}</span>
                          ) : null}
                        </span>
                        <span style={{ fontSize: '0.76rem', color: '#64748b' }}>{formatDateTime(call.created_at)}</span>
                      </div>
                      <p style={{ margin: 0, fontSize: '0.85rem', color: '#334155', lineHeight: 1.45 }}>
                        {call.summary || call.promise || 'Open call detail to view full transcript.'}
                      </p>
                    </Link>
                  ))}
                </div>
                <PaginationBar
                  page={callsPager.page}
                  pageSize={callsPager.pageSize}
                  totalItems={callsPager.totalItems}
                  totalPages={callsPager.totalPages}
                  onPageChange={callsPager.setPage}
                  onPageSizeChange={callsPager.setPageSize}
                  pageSizeOptions={[6, 12, 25]}
                />
              </>
            ) : (
              <>
                {visibleTimeline.length === 0 ? <EmptyBlock label="No activity in this category yet." /> : null}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {timelinePager.pageItems.map((item) => {
                    const p = String(item.platform || '').toLowerCase();
                    const titleStr = String(item.title || '');
                    const isIncomingWa = p === 'whatsapp' && titleStr.toLowerCase().includes('received');
                    const isOutgoingWa = p === 'whatsapp' && !isIncomingWa;
                    const borderColor = isIncomingWa
                      ? '#10b981'
                      : isOutgoingWa
                        ? '#3b82f6'
                        : p === 'call'
                          ? '#6366f1'
                          : '#f59e0b';
                    const badgeLabel = isIncomingWa
                      ? '💬 Received'
                      : isOutgoingWa
                        ? '📤 Sent'
                        : p === 'call'
                          ? '📞 Call'
                          : `📌 ${item.platform}`;
                    const badgeTone = isIncomingWa ? 'good' : 'neutral';

                    return (
                      <div
                        key={item.id}
                        style={{
                          padding: '0.8rem 1rem',
                          borderRadius: '12px',
                          border: '1px solid #e2e8f0',
                          borderLeft: `4px solid ${borderColor}`,
                          background: isIncomingWa ? '#f0fdf4' : '#f8fafc',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.3rem',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <span className={`pill ${badgeTone}`} style={{ padding: '0.15rem 0.55rem', fontSize: '0.73rem' }}>
                              {badgeLabel}
                            </span>
                            <strong style={{ color: '#0f172a', fontSize: '0.86rem' }}>{titleStr}</strong>
                          </span>
                          <span style={{ fontSize: '0.75rem', color: '#64748b', whiteSpace: 'nowrap' }}>
                            {formatDateTime(item.created_at)}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.88rem', color: '#1e293b', lineHeight: 1.5, overflowWrap: 'anywhere' }}>
                          {cleanPreviewText(item.detail)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <PaginationBar
                  page={timelinePager.page}
                  pageSize={timelinePager.pageSize}
                  totalItems={timelinePager.totalItems}
                  totalPages={timelinePager.totalPages}
                  onPageChange={timelinePager.setPage}
                  onPageSizeChange={timelinePager.setPageSize}
                  pageSizeOptions={[10, 20, 50]}
                />
              </>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}

function eventTypeBadge(eventType) {
  const map = {
    replied: { label: 'Reply', tone: 'good' },
    clicked: { label: 'Click', tone: 'mid' },
    opened: { label: 'Open', tone: 'neutral' },
    bounced: { label: 'Bounce', tone: 'low' },
    sent: { label: 'Sent', tone: 'neutral' },
  };
  return map[eventType] || { label: eventType || 'Event', tone: 'neutral' };
}

function cleanPreviewText(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(nbsp|zwnj|zwj|shy|#160|#8203|#8204|#8205|#x200[bcd]|#xa0);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, ' ')
    .replace(/&[a-z#0-9]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function CampaignsFeedPage() {
  const [items, setItems] = useState([]);
  const [meta, setMeta] = useState({ live: false });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [newIds, setNewIds] = useState(() => new Set());
  const seenIdsRef = useRef(new Set());
  const bootstrappedRef = useRef(false);
  const campaignsPager = usePagination(items, 12);

  const loadFeed = useCallback(async ({ silent } = {}) => {
    try {
      if (!silent) setLoading(true);
      const response = await fetch(`${API_BASE}/api/campaigns/feed?limit=50`);
      if (!response.ok) throw new Error(`Request failed: ${response.status}`);
      const json = await response.json();
      const nextItems = Array.isArray(json.data) ? json.data : [];

      setMeta(json.meta || { live: false });
      setError('');

      if (!bootstrappedRef.current) {
        bootstrappedRef.current = true;
        seenIdsRef.current = new Set(nextItems.map((item) => item.id));
        setNewIds(new Set());
      } else {
        const fresh = nextItems
          .filter((item) => !seenIdsRef.current.has(item.id))
          .map((item) => item.id);
        if (fresh.length) {
          fresh.forEach((id) => seenIdsRef.current.add(id));
          setNewIds((prev) => {
            const merged = new Set(prev);
            fresh.forEach((id) => merged.add(id));
            return merged;
          });
        }
      }

      setItems(nextItems);
    } catch (err) {
      setError(err.message || 'Failed to load campaign feed');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  async function handleSync() {
    try {
      setSyncing(true);
      await fetch(`${API_BASE}/api/campaigns/sync`);
      await loadFeed({ silent: false });
    } catch (err) {
      setError(err.message || 'Sync failed');
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    loadFeed({ silent: false });
    const timer = setInterval(() => {
      if (!cancelled) loadFeed({ silent: true });
    }, 15000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [loadFeed]);

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Platform Feed</div>
            <h3>Campaigns</h3>
            <p>Real-time Manyreach email events (reply, open, click, sent, bounce) appear here.</p>
          </div>
          <div className="row-actions">
            <span className={`pill ${meta.live ? 'good' : 'neutral'}`}>
              {meta.live ? 'Live: Manyreach' : 'Waiting for live events'}
            </span>
            <button
              type="button"
              className="ghost-button"
              disabled={syncing}
              onClick={handleSync}
              style={{ padding: '0.35rem 0.75rem', fontSize: '0.82rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Now'}
            </button>
          </div>
        </div>

        {loading && items.length === 0 ? <LoadingBlock label="Loading campaign activity..." /> : null}
        {error ? <ErrorCard message={error} /> : null}

        <div className="stack-list">
          {campaignsPager.pageItems.map((item) => {
            const badge = eventTypeBadge(item.event_type);
            const isNew = newIds.has(item.id);
            return (
              <div key={item.id} className={`list-row campaign-row${isNew ? ' is-new' : ''}`}>
                <div>
                  <strong>{item.lead_name || 'Unknown lead'}</strong>
                  <p>{item.phone || '-'}</p>
                  <p className="muted-line">{item.email || 'No email'}</p>
                </div>
                <div>
                  <div className="row-actions" style={{ marginBottom: '0.45rem' }}>
                    <span className={`pill ${badge.tone}`}>{badge.label}</span>
                    {isNew ? <span className="pill good">New</span> : null}
                    {item.campaign_name ? <span className="pill neutral">{item.campaign_name}</span> : null}
                  </div>
                  <strong>{cleanPreviewText(item.title)}</strong>
                  <p>{cleanPreviewText(item.description)}</p>
                </div>
                <div className="meta-align">{formatDateTime(item.occurred_at)}</div>
              </div>
            );
          })}
        </div>

        {!loading && !error && items.length === 0 ? (
          <EmptyBlock label="No campaign activity yet" />
        ) : null}

        <PaginationBar
          page={campaignsPager.page}
          pageSize={campaignsPager.pageSize}
          totalItems={campaignsPager.totalItems}
          totalPages={campaignsPager.totalPages}
          onPageChange={campaignsPager.setPage}
          onPageSizeChange={campaignsPager.setPageSize}
        />
      </section>
    </section>
  );
}

function ZohoEmailsPage() {
  const { isManager } = useAuth();
  const [emails, setEmails] = useState([]);
  const [stats, setStats] = useState({ total: 0, outbound: 0, inbound: 0, activeExecutives: 0, executives: [] });
  const [authStatus, setAuthStatus] = useState({});
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedExec, setSelectedExec] = useState('');
  const [selectedDirection, setSelectedDirection] = useState('');
  const [trackedEmails, setTrackedEmails] = useState([]);
  const [hideAutomated, setHideAutomated] = useState(true);
  const [newTrackedEmail, setNewTrackedEmail] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const emailsPager = usePagination(emails, 12);

  const loadEmails = useCallback(
    async ({ silent } = {}) => {
      try {
        if (!silent) setLoading(true);
        const params = new URLSearchParams();
        if (search) params.set('search', search);
        if (selectedExec) params.set('executive', selectedExec);
        if (selectedDirection) params.set('direction', selectedDirection);

        const res = await fetch(`${API_BASE}/api/zoho/emails?${params.toString()}`);
        if (!res.ok) throw new Error(`Request failed: ${res.status}`);
        const json = await res.json();
        const payload = json.data || {};
        setEmails(payload.emails || []);
        if (payload.stats) setStats(payload.stats);
        if (payload.authStatus) setAuthStatus(payload.authStatus);
        if (payload.settings) {
          setTrackedEmails(payload.settings.trackedEmails || []);
          setHideAutomated(payload.settings.hideAutomated ?? true);
        }
        setError('');
      } catch (err) {
        setError(err.message || 'Failed to load Zoho emails');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [search, selectedExec, selectedDirection],
  );

  async function updateEmailTracking(nextEmails, nextHideAutomated) {
    try {
      setSavingSettings(true);
      const res = await fetch(`${API_BASE}/api/zoho/emails/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackedEmails: nextEmails,
          hideAutomated: nextHideAutomated,
        }),
      });
      const json = await res.json();
      if (json.success && json.data) {
        setTrackedEmails(json.data.trackedEmails || []);
        setHideAutomated(json.data.hideAutomated ?? true);
      }
      await loadEmails({ silent: true });
    } catch (err) {
      setSyncMsg(`Settings error: ${err.message}`);
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAddTrackedEmail(e) {
    e.preventDefault();
    const cleaned = newTrackedEmail.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) return;
    if (trackedEmails.includes(cleaned)) {
      setNewTrackedEmail('');
      return;
    }
    setNewTrackedEmail('');
    await updateEmailTracking([...trackedEmails, cleaned], hideAutomated);
  }

  async function handleRemoveTrackedEmail(emailToRemove) {
    await updateEmailTracking(
      trackedEmails.filter((em) => em !== emailToRemove),
      hideAutomated,
    );
  }

  useEffect(() => {
    loadEmails({ silent: false });
  }, [loadEmails]);

  // Periodic polling every 15s to automatically catch upcoming/incoming emails
  useEffect(() => {
    const timer = setInterval(() => {
      loadEmails({ silent: true });
    }, 15000);
    return () => clearInterval(timer);
  }, [loadEmails]);

  async function handleSync() {
    try {
      setSyncing(true);
      setSyncMsg('');
      const res = await fetch(`${API_BASE}/api/zoho/emails/sync`, { method: 'POST' });
      const json = await res.json();
      if (json.data?.ok) {
        setSyncMsg(
          `Sync complete! Processed: ${json.data.processed || 0}, Inserted: ${json.data.inserted || 0}`,
        );
      } else {
        setSyncMsg(json.data?.message || json.message || 'Sync ready. Check Zoho API credentials in .env.');
      }
      await loadEmails({ silent: false });
    } catch (err) {
      setSyncMsg(`Sync error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Platform Feed</div>
            <h3>Zoho Executive Emails</h3>
            <p>
              Inbound and outbound email communications across all executives (Ambuj, Sahil, Riya, etc.) synced from Zoho CRM & Mail.
            </p>
          </div>
          <div className="row-actions">
            <span className={`pill ${authStatus.connected ? 'good' : 'neutral'}`}>
              {authStatus.connected ? 'Live: Zoho Connected' : 'Active Email Feed'}
            </span>
            <button
              type="button"
              className="ghost-button"
              disabled={syncing}
              onClick={handleSync}
              style={{ padding: '0.35rem 0.8rem', fontSize: '0.82rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Zoho Emails'}
            </button>
            <a
              className="primary-button"
              href="https://crm.zoho.in/crm/tab/Emails"
              target="_blank"
              rel="noreferrer"
              style={{ padding: '0.35rem 0.8rem', fontSize: '0.82rem' }}
            >
              Open Zoho Mail
              <ArrowUpRight size={14} />
            </a>
          </div>
        </div>

        {syncMsg ? (
          <div
            style={{
              padding: '0.6rem 0.9rem',
              marginBottom: '1rem',
              borderRadius: '8px',
              fontSize: '0.85rem',
              backgroundColor: syncMsg.includes('error') ? '#ffefef' : '#eaf7ee',
              color: syncMsg.includes('error') ? '#c53030' : '#22543d',
              border: `1px solid ${syncMsg.includes('error') ? '#fed7d7' : '#c6f6d5'}`,
            }}
          >
            {syncMsg}
          </div>
        ) : null}

        {/* 4 STAT CARDS */}
        <div className="stats-grid" style={{ marginBottom: '1.25rem' }}>
          <div className="stat-card">
            <span>Total Emails Exchanged</span>
            <strong>{stats.total || emails.length}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              All executive communications
            </p>
          </div>
          <div className="stat-card">
            <span>Sent by Executives</span>
            <strong>{stats.outbound || 0}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              Outbound client outreach
            </p>
          </div>
          <div className="stat-card">
            <span>Received from Clients</span>
            <strong>{stats.inbound || 0}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              Inbound replies & queries
            </p>
          </div>
          <div className="stat-card">
            <span>Active Executives</span>
            <strong>{stats.activeExecutives || stats.executives?.length || 1}</strong>
            <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
              Ambuj, Sahil, Riya & team
            </p>
          </div>
        </div>

        {/* TRACKED EXECUTIVES CUSTOMIZER (Managers/Admins only) */}
        {isManager ? (
        <div
          style={{
            padding: '0.85rem 1rem',
            marginBottom: '1rem',
            borderRadius: '12px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#0f172a' }}>
              🎯 Tracked Executive Mailboxes ({trackedEmails.length || 'All'})
            </span>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => updateEmailTracking(trackedEmails, !hideAutomated)}
              style={{
                padding: '0.28rem 0.7rem',
                fontSize: '0.76rem',
                fontWeight: 600,
                borderRadius: '999px',
                cursor: 'pointer',
                border: hideAutomated ? '1px solid #86efac' : '1px solid #cbd5e1',
                background: hideAutomated ? '#dcfce7' : '#ffffff',
                color: hideAutomated ? '#166534' : '#475569',
              }}
            >
              {hideAutomated ? '🟢 Hide No-Reply / Automated: ON' : '⚪ Hide No-Reply / Automated: OFF'}
            </button>
          </div>

          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {trackedEmails.map((em) => (
              <span
                key={em}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.25rem 0.65rem',
                  borderRadius: '999px',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1e40af',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                }}
              >
                {em}
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => handleRemoveTrackedEmail(em)}
                  title="Remove from tracked mailboxes"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#1e40af',
                    cursor: 'pointer',
                    padding: 0,
                    fontWeight: 700,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </span>
            ))}

            <form onSubmit={handleAddTrackedEmail} style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center' }}>
              <input
                type="email"
                value={newTrackedEmail}
                onChange={(e) => setNewTrackedEmail(e.target.value)}
                placeholder="+ Add executive email..."
                style={{
                  padding: '0.28rem 0.65rem',
                  borderRadius: '999px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.78rem',
                  background: '#ffffff',
                  minWidth: '185px',
                }}
              />
              <button
                type="submit"
                disabled={savingSettings}
                className="ghost-button"
                style={{ padding: '0.26rem 0.65rem', fontSize: '0.76rem', borderRadius: '999px' }}
              >
                Add
              </button>
            </form>
          </div>
        </div>
        ) : null}

        {/* FILTER BAR */}
        <div className="filter-bar" style={{ padding: '0.75rem 0', borderTop: '1px solid #eef2f8' }}>
          <div className="search-box">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by subject, client name, email, or content snippet..."
            />
          </div>

          {isManager ? (
            <select value={selectedExec} onChange={(e) => setSelectedExec(e.target.value)}>
              <option value="">All Executives</option>
              {(stats.executives || []).map((ex) => (
                <option key={ex.executive_email} value={ex.executive_email}>
                  {ex.executive_name} ({ex.email_count})
                </option>
              ))}
            </select>
          ) : null}

          <select value={selectedDirection} onChange={(e) => setSelectedDirection(e.target.value)}>
            <option value="">All Directions</option>
            <option value="outbound">Outbound (Sent by Executive)</option>
            <option value="inbound">Inbound (Received from Client)</option>
          </select>
        </div>

        {loading && emails.length === 0 ? <LoadingBlock label="Loading Zoho executive emails..." /> : null}
        {error ? <ErrorCard message={error} /> : null}

        <div className="stack-list">
          {emailsPager.pageItems.map((item) => {
            const isOutbound = item.direction === 'outbound';
            return (
              <div key={item.id} className="list-row">
                <div>
                  <strong>{item.client_name || 'Client'}</strong>
                  <p>{item.client_email}</p>
                  <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.25rem' }}>
                    {isOutbound ? `To: ${item.client_email}` : `From: ${item.client_email}`}
                  </p>
                </div>
                <div>
                  <div className="row-actions" style={{ marginBottom: '0.45rem' }}>
                    <span className={`pill ${isOutbound ? 'good' : 'neutral'}`}>
                      {isOutbound ? `Sent by ${item.executive_name}` : `Received by ${item.executive_name}`}
                    </span>
                    <span className="pill neutral" style={{ fontSize: '0.74rem' }}>
                      {item.executive_email}
                    </span>
                    {item.status ? (
                      <span className="pill good" style={{ textTransform: 'capitalize' }}>
                        {item.status}
                      </span>
                    ) : null}
                  </div>
                  <strong>{item.subject}</strong>
                  <p style={{ marginTop: '0.25rem', color: '#334155' }}>
                    {item.summary || item.body_snippet}
                  </p>
                </div>
                <div className="meta-align">
                  <div style={{ marginBottom: '0.4rem', fontSize: '0.82rem', color: '#64748b' }}>
                    {formatDateTime(item.sent_at)}
                  </div>
                  <div className="row-actions">
                    {item.lead_id ? (
                      <Link
                        className="ghost-button"
                        to={`/leads/${item.lead_id}`}
                        style={{ padding: '0.3rem 0.65rem', fontSize: '0.8rem' }}
                      >
                        Lead 360
                      </Link>
                    ) : null}
                    <a
                      className="primary-button"
                      href={item.zoho_url || 'https://crm.zoho.in/crm/tab/Emails'}
                      target="_blank"
                      rel="noreferrer"
                      style={{ padding: '0.3rem 0.65rem', fontSize: '0.8rem' }}
                    >
                      Open in Zoho
                      <ArrowUpRight size={13} />
                    </a>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {!loading && !error && emails.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2.5rem 1.5rem', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', margin: '1rem 0' }}>
            <div style={{ fontSize: '1.8rem', marginBottom: '0.4rem' }}>📬</div>
            <strong style={{ fontSize: '1rem', color: '#0f172a' }}>No 1-on-1 CRM Emails in Zoho CRM Yet</strong>
            <p style={{ margin: '0.4rem auto 0 auto', maxWidth: '480px', fontSize: '0.85rem', color: '#64748b', lineHeight: 1.5 }}>
              Outreach campaigns are tracked under the <strong>Campaigns</strong> tab. When BD executives send or receive direct emails inside Zoho CRM Leads or Contacts, they will automatically appear here.
            </p>
          </div>
        ) : null}

        <PaginationBar
          page={emailsPager.page}
          pageSize={emailsPager.pageSize}
          totalItems={emailsPager.totalItems}
          totalPages={emailsPager.totalPages}
          onPageChange={emailsPager.setPage}
          onPageSizeChange={emailsPager.setPageSize}
        />
      </section>
    </section>
  );
}

function WhatsAppFeedPage({ refreshKey }) {
  const { isManager } = useAuth();
  const [messages, setMessages] = useState([]);
  const waPager = usePagination(messages, 12);
  const [stats, setStats] = useState({
    total_messages: 0,
    incoming_count: 0,
    outgoing_count: 0,
    active_contacts: 0,
    active_executives: 0,
    by_executive: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedExec, setSelectedExec] = useState('');
  const [selectedDirection, setSelectedDirection] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [linkingExecId, setLinkingExecId] = useState(null);
  const [linkingQr, setLinkingQr] = useState(null);
  const [linkingStatus, setLinkingStatus] = useState('');
  const [sessionActionMsg, setSessionActionMsg] = useState('');
  const [newExecName, setNewExecName] = useState('');
  const [newExecPhone, setNewExecPhone] = useState('');
  const [newExecEmail, setNewExecEmail] = useState('');
  const [addingExec, setAddingExec] = useState(false);

  const loadSessions = useCallback(async () => {
    try {
      setLoadingSessions(true);
      const res = await fetch(`${API_BASE}/api/whatsapp/sessions`);
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      const json = await res.json();
      const list = json.data || [];
      setSessions(list);
      return list;
    } catch (err) {
      console.warn('Failed to load WhatsApp sessions:', err.message);
      return [];
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    if (showModal) {
      loadSessions();
    }
  }, [showModal, loadSessions, refreshKey]);

  // Poll session status every 2s while waiting for QR generation or scan
  useEffect(() => {
    if (!showModal || !linkingExecId) return undefined;
    const timer = setInterval(async () => {
      const list = await loadSessions();
      const current = list.find((item) => item.executiveId === linkingExecId);
      if (current?.qr) {
        setLinkingQr(current.qr);
        setLinkingStatus('Scan this QR code with WhatsApp on the executive phone');
      } else if (current?.status === 'connected') {
        setLinkingQr(null);
        setLinkingStatus(`Connected! Phone: ${current.phone || 'Ready'}`);
        setLinkingExecId(null);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [showModal, linkingExecId, loadSessions]);

  async function handleAddExecutive(e) {
    e.preventDefault();
    if (!newExecName.trim()) {
      setSessionActionMsg('Please enter executive name.');
      return;
    }
    try {
      setAddingExec(true);
      setSessionActionMsg('');
      const res = await fetch(`${API_BASE}/api/executives`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newExecName.trim(),
          phone: newExecPhone.trim(),
          email: newExecEmail.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'Failed to add executive');
      }
      setNewExecName('');
      setNewExecPhone('');
      setNewExecEmail('');
      setSessionActionMsg(`Executive "${json.data.name}" added! Now click "Link Phone" to scan QR.`);
      await loadSessions();
    } catch (err) {
      setSessionActionMsg(`Error: ${err.message}`);
    } finally {
      setAddingExec(false);
    }
  }

  async function handleRemoveExecutive(executiveId, executiveName) {
    try {
      setSessionActionMsg(`Removing ${executiveName}...`);
      const res = await fetch(`${API_BASE}/api/executives/${executiveId}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Failed to remove executive');
      if (linkingExecId === executiveId) {
        setLinkingExecId(null);
        setLinkingQr(null);
      }
      setSessionActionMsg(`Removed ${executiveName}.`);
      await loadSessions();
    } catch (err) {
      setSessionActionMsg(`Error: ${err.message}`);
    }
  }

  async function handleStartLinking(executiveId) {
    try {
      setLinkingExecId(executiveId);
      setLinkingStatus('Connecting to WhatsApp server & generating QR code...');
      setLinkingQr(null);
      setSessionActionMsg('');

      const res = await fetch(`${API_BASE}/api/whatsapp/sessions/${executiveId}/start`, {
        method: 'POST',
      });
      const json = await res.json();
      if (json.data?.qr) {
        setLinkingQr(json.data.qr);
        setLinkingStatus('Scan this QR code with WhatsApp on the executive phone');
      } else if (json.data?.status === 'connected') {
        setLinkingStatus(`Connected! Phone: ${json.data.phone || 'Ready'}`);
      }
      await loadSessions();
    } catch (err) {
      setLinkingStatus(`Error: ${err.message}`);
    }
  }

  async function handleDisconnectSession(executiveId) {
    try {
      setSessionActionMsg('Disconnecting...');
      await fetch(`${API_BASE}/api/whatsapp/sessions/${executiveId}/disconnect`, {
        method: 'POST',
      });
      setSessionActionMsg('Disconnected successfully.');
      if (linkingExecId === executiveId) {
        setLinkingExecId(null);
        setLinkingQr(null);
      }
      await loadSessions();
    } catch (err) {
      setSessionActionMsg(`Error: ${err.message}`);
    }
  }

  const loadMessages = useCallback(
    async ({ silent } = {}) => {
      try {
        if (!silent) setLoading(true);
        const params = new URLSearchParams();
        if (search) params.set('search', search);
        if (selectedExec) params.set('executive', selectedExec);
        if (selectedDirection) params.set('direction', selectedDirection);

        const res = await fetch(`${API_BASE}/api/whatsapp/messages?${params.toString()}`);
        if (!res.ok) throw new Error(`Request failed: ${res.status}`);
        const json = await res.json();
        const payload = json.data || {};
        setMessages(payload.messages || []);
        if (payload.stats) setStats(payload.stats);
        setError('');
      } catch (err) {
        setError(err.message || 'Failed to load WhatsApp messages');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [search, selectedExec, selectedDirection],
  );

  const waInitializedRef = useRef(false);
  useEffect(() => {
    const isSilent = waInitializedRef.current;
    waInitializedRef.current = true;
    loadMessages({ silent: isSilent });
  }, [loadMessages, refreshKey]);

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Platform Feed</div>
            <h3>WhatsApp Communications</h3>
            <p>
              Live incoming and outgoing WhatsApp messages synced from sales executives' work SIMs.
            </p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => setShowModal(true)}
              style={{ padding: '0.35rem 0.8rem', fontSize: '0.82rem' }}
            >
              {isManager ? '🔗 Link Executive Device (Server QR)' : '🔗 Link My WhatsApp'}
            </button>
          </div>
        </div>

        <div className="stats-grid" style={{ marginTop: '1rem', marginBottom: '1.25rem' }}>
          <StatCard label="Total Messages" value={stats.total_messages} />
          <StatCard label="Incoming (Clients)" value={stats.incoming_count} />
          <StatCard label="Outgoing (Executives)" value={stats.outgoing_count} />
          <StatCard label="Active Contacts" value={stats.active_contacts} />
        </div>

        <div className="filter-bar" style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
          <div className="search-box" style={{ flex: '1 1 240px' }}>
            <Search size={16} />
            <input
              type="text"
              placeholder="Search by client, phone, executive, or message text..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <button
              type="button"
              className={`ghost-button ${selectedDirection === '' ? 'active' : ''}`}
              style={{
                padding: '0.4rem 0.8rem',
                fontWeight: selectedDirection === '' ? 600 : 400,
                backgroundColor: selectedDirection === '' ? 'var(--color-surface-hover)' : 'transparent',
              }}
              onClick={() => setSelectedDirection('')}
            >
              All
            </button>
            <button
              type="button"
              className={`ghost-button ${selectedDirection === 'incoming' ? 'active' : ''}`}
              style={{
                padding: '0.4rem 0.8rem',
                fontWeight: selectedDirection === 'incoming' ? 600 : 400,
                backgroundColor: selectedDirection === 'incoming' ? 'var(--color-surface-hover)' : 'transparent',
              }}
              onClick={() => setSelectedDirection('incoming')}
            >
              Incoming (Clients)
            </button>
            <button
              type="button"
              className={`ghost-button ${selectedDirection === 'outgoing' ? 'active' : ''}`}
              style={{
                padding: '0.4rem 0.8rem',
                fontWeight: selectedDirection === 'outgoing' ? 600 : 400,
                backgroundColor: selectedDirection === 'outgoing' ? 'var(--color-surface-hover)' : 'transparent',
              }}
              onClick={() => setSelectedDirection('outgoing')}
            >
              Outgoing (Executives)
            </button>
          </div>

          {isManager && stats.by_executive?.length > 1 ? (
            <select
              value={selectedExec}
              onChange={(e) => setSelectedExec(e.target.value)}
              style={{
                padding: '0.4rem 0.8rem',
                borderRadius: '6px',
                border: '1px solid var(--color-border)',
                background: 'var(--color-surface)',
                color: 'var(--color-text)',
              }}
            >
              <option value="">All Executives</option>
              {stats.by_executive.map((ex) => (
                <option key={ex.executive_name} value={ex.executive_name}>
                  {ex.executive_name} ({ex.message_count})
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {loading ? <LoadingBlock label="Loading WhatsApp conversations..." /> : null}
        {error ? <ErrorCard message={error} /> : null}

        <div className="stack-list">
          {waPager.pageItems.map((item) => (
            <div
              key={item.id}
              className="list-row"
              style={{
                borderLeft: item.direction === 'incoming' ? '4px solid #10b981' : '4px solid #3b82f6',
                paddingLeft: '0.85rem',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.2rem' }}>
                  <span className={`pill ${item.direction === 'incoming' ? 'good' : 'neutral'}`}>
                    {item.direction === 'incoming' ? '💬 Received from Client' : '📤 Sent by Exec'}
                  </span>
                  {item.lead_id ? (
                    <Link
                      to={`/leads/${item.lead_id}`}
                      style={{
                        fontWeight: 600,
                        color: 'inherit',
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.25rem',
                      }}
                    >
                      {item.client_name || item.client_phone}
                      <ArrowUpRight size={13} />
                    </Link>
                  ) : (
                    <strong>{item.client_name || item.client_phone}</strong>
                  )}
                  {item.stage ? (
                    <span className="pill neutral" style={{ fontSize: '0.72rem', padding: '0.15rem 0.45rem' }}>
                      {item.stage}
                    </span>
                  ) : null}
                </div>
                <p style={{ margin: '0.15rem 0', color: 'var(--color-text-secondary)', fontSize: '0.84rem' }}>
                  📱 Phone: <strong>{item.client_phone}</strong> | Executive: <strong>{item.executive_name}</strong>
                </p>
                <div
                  style={{
                    background: item.direction === 'incoming' ? 'rgba(16, 185, 129, 0.08)' : 'rgba(59, 130, 246, 0.08)',
                    borderRadius: '8px',
                    padding: '0.65rem 0.85rem',
                    marginTop: '0.4rem',
                    fontSize: '0.9rem',
                    lineHeight: '1.45',
                  }}
                >
                  {item.message}
                </div>
              </div>
              <div className="meta-align" style={{ minWidth: '130px', textAlign: 'right' }}>
                <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  {formatDateTime(item.timestamp)}
                </span>
              </div>
            </div>
          ))}
        </div>

        {!loading && !error && messages.length === 0 ? (
          <EmptyBlock label="No WhatsApp messages matching the selected criteria." />
        ) : null}

        <PaginationBar
          page={waPager.page}
          pageSize={waPager.pageSize}
          totalItems={waPager.totalItems}
          totalPages={waPager.totalPages}
          onPageChange={waPager.setPage}
          onPageSizeChange={waPager.setPageSize}
        />

        {showModal ? (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: 'rgba(0, 0, 0, 0.65)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 1000,
              padding: '1rem',
            }}
          >
            <div
              className="card"
              style={{
                maxWidth: '560px',
                width: '100%',
                maxHeight: '90vh',
                overflowY: 'auto',
                boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)',
              }}
            >
              <div className="section-head" style={{ marginBottom: '1rem' }}>
                <div>
                  <div className="eyebrow">Multi-Device Server Bridge</div>
                  <h3>{isManager ? 'Link Sales Executive WhatsApp' : 'Link Your WhatsApp Device'}</h3>
                  <p>
                    {isManager
                      ? <>Connects directly to the cloud backend. Captures both <strong>incoming</strong> and <strong>outgoing</strong> lead chats reliably.</>
                      : <>Connect your work WhatsApp via QR scan. Only your own WhatsApp device status is visible here.</>}
                  </p>
                </div>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => {
                    setShowModal(false);
                    setLinkingExecId(null);
                    setLinkingQr(null);
                  }}
                  style={{ fontSize: '1.2rem', padding: '0.2rem 0.6rem' }}
                >
                  ✕
                </button>
              </div>

              {sessionActionMsg ? (
                <div style={{ marginBottom: '0.75rem' }}>
                  <span className="pill neutral">{sessionActionMsg}</span>
                </div>
              ) : null}

              {isManager ? (
              <form
                onSubmit={handleAddExecutive}
                style={{
                  background: 'var(--color-surface-hover, #f8fafc)',
                  border: '1px solid var(--color-border, #e2e8f0)',
                  borderRadius: '10px',
                  padding: '0.75rem',
                  marginBottom: '1rem',
                }}
              >
                <div style={{ fontSize: '0.78rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--color-text-secondary)' }}>
                  + Add New Sales Executive
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    placeholder="Executive Name (e.g. Sahil)"
                    value={newExecName}
                    onChange={(e) => setNewExecName(e.target.value)}
                    required
                    style={{
                      flex: '1 1 140px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border, #cbd5e1)',
                      fontSize: '0.84rem',
                    }}
                  />
                  <input
                    type="text"
                    placeholder="Work Phone (+91...)"
                    value={newExecPhone}
                    onChange={(e) => setNewExecPhone(e.target.value)}
                    style={{
                      flex: '1 1 130px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border, #cbd5e1)',
                      fontSize: '0.84rem',
                    }}
                  />
                  <input
                    type="email"
                    placeholder="Email (optional)"
                    value={newExecEmail}
                    onChange={(e) => setNewExecEmail(e.target.value)}
                    style={{
                      flex: '1 1 150px',
                      padding: '0.45rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid var(--color-border, #cbd5e1)',
                      fontSize: '0.84rem',
                    }}
                  />
                  <button
                    type="submit"
                    className="primary-button"
                    disabled={addingExec}
                    style={{ padding: '0.45rem 0.85rem', fontSize: '0.82rem' }}
                  >
                    {addingExec ? 'Adding...' : 'Add'}
                  </button>
                </div>
              </form>
              ) : null}

              {linkingExecId && !linkingQr ? (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '0.85rem',
                    background: 'var(--color-surface-hover, #f8fafc)',
                    borderRadius: '8px',
                    marginBottom: '1rem',
                    border: '1px solid var(--color-border)',
                    fontSize: '0.85rem',
                  }}
                >
                  ⏳ {linkingStatus || 'Generating QR code...'}
                </div>
              ) : null}

              {linkingQr ? (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '1rem',
                    background: 'var(--color-surface-hover, #f8fafc)',
                    borderRadius: '8px',
                    marginBottom: '1rem',
                    border: '1px solid var(--color-border)',
                  }}
                >
                  <h4 style={{ margin: '0 0 0.5rem 0' }}>Scan with Executive's Phone</h4>
                  <img
                    src={linkingQr}
                    alt="WhatsApp QR Code"
                    style={{
                      width: '240px',
                      height: '240px',
                      display: 'block',
                      margin: '0 auto',
                      borderRadius: '8px',
                      border: '4px solid white',
                    }}
                  />
                  <p style={{ marginTop: '0.75rem', fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>
                    📱 <strong>Steps on Phone:</strong> WhatsApp ➔ <strong>3 dots (Menu)</strong> ➔ <strong>Linked Devices</strong> ➔ <strong>Link a Device</strong> ➔ Scan this QR.
                  </p>
                  <p style={{ fontSize: '0.8rem', color: '#10b981', fontWeight: 600 }}>
                    {linkingStatus}
                  </p>
                </div>
              ) : null}

              <div className="stack-list">
                {sessions.map((sess) => (
                  <div
                    key={sess.executiveId}
                    className="list-row"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '0.75rem',
                    }}
                  >
                    <div>
                      <strong>{sess.executiveName}</strong>
                      <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '0.1rem 0' }}>
                        {sess.executiveEmail} {sess.phone ? `| 📱 ${sess.phone}` : ''}
                      </p>
                      <div style={{ marginTop: '0.25rem' }}>
                        <span className={`pill ${sess.status === 'connected' ? 'good' : 'neutral'}`} style={{ fontSize: '0.75rem' }}>
                          {sess.status === 'connected'
                            ? '🟢 Connected (Multi-Device)'
                            : sess.status === 'qr_ready'
                              ? '🟡 QR Ready'
                              : sess.status === 'connecting'
                                ? '🔵 Connecting...'
                                : '⚪ Not Linked'}
                        </span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                      {sess.status === 'connected' ? (
                        <button
                          type="button"
                          className="ghost-button"
                          onClick={() => handleDisconnectSession(sess.executiveId)}
                          style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem', color: '#ef4444' }}
                        >
                          Disconnect
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="primary-button"
                            onClick={() => handleStartLinking(sess.executiveId)}
                            style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem' }}
                          >
                            {linkingExecId === sess.executiveId ? 'Regenerate QR' : 'Link Phone'}
                          </button>
                          {isManager ? (
                            <button
                              type="button"
                              className="ghost-button"
                              onClick={() => handleRemoveExecutive(sess.executiveId, sess.executiveName)}
                              title="Remove executive"
                              style={{ padding: '0.3rem 0.5rem', fontSize: '0.78rem', color: '#ef4444' }}
                            >
                              ✕
                            </button>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ marginTop: '1.25rem', textAlign: 'right' }}>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => {
                    setShowModal(false);
                    setLinkingExecId(null);
                    setLinkingQr(null);
                  }}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </section>
  );
}

function PlatformPage({ refreshKey }) {
  const { platform } = useParams();
  const current = platformCopy[platform] || {
    title: 'Platform',
    description: 'Future connector placeholder',
  };
  const isCustomPlatform = platform === 'campaign' || platform === 'email' || platform === 'whatsapp';
  const state = useAsync(
    () => (isCustomPlatform ? Promise.resolve([]) : api(`/api/activities?platform=${platform}`)),
    [platform, isCustomPlatform],
  );

  if (platform === 'campaign') {
    return <CampaignsFeedPage />;
  }

  if (platform === 'email') {
    return <ZohoEmailsPage />;
  }

  if (platform === 'whatsapp') {
    return <WhatsAppFeedPage refreshKey={refreshKey} />;
  }

  return (
    <section className="page-stack">
      <section className="platform-shell">
        <div className="section-head">
          <div>
            <div className="eyebrow">Platform skeleton</div>
            <h3>{current.title}</h3>
            <p>{current.description}</p>
          </div>
          <span className="pill neutral">Seeded feed</span>
        </div>

        {state.loading ? <LoadingBlock label={`Loading ${platform} activities...`} /> : null}
        {state.error ? <ErrorCard message={state.error} /> : null}

        <div className="stack-list">
          {(state.data || []).map((item) => (
            <div key={item.id} className="list-row">
              <div>
                <strong>{item.client_name}</strong>
                <p>{item.client_phone}</p>
              </div>
              <div>
                <strong>{item.title}</strong>
                <p>{item.detail}</p>
              </div>
              <div className="meta-align">{formatDateTime(item.created_at)}</div>
            </div>
          ))}
        </div>

        {!state.loading && (state.data || []).length === 0 ? (
          <EmptyBlock label={`No ${platform} activity in local seed data.`} />
        ) : null}
      </section>
    </section>
  );
}

function SettingsPage() {
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const settingsState = useAsync(() => api('/api/settings/zoho'), []);

  async function handleZohoSync() {
    try {
      setSyncing(true);
      setSyncMsg('');
      const res = await fetch(`${API_BASE}/api/settings/zoho/sync`, { method: 'POST' });
      const json = await res.json();
      if (json.data?.ok) {
        setSyncMsg(`Sync complete! Processed: ${json.data.processed}, Inserted: ${json.data.inserted}, Updated: ${json.data.updated}`);
      } else {
        setSyncMsg(json.data?.message || json.message || 'Sync skipped or failed');
      }
    } catch (err) {
      setSyncMsg(`Error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="page-stack">
      <section className="card">
        <div className="section-head">
          <div>
            <div className="eyebrow">Zoho CRM Integration</div>
            <h3>CRM Connection & Auto-Sync</h3>
            <p>Direct navigation links and automatic lead data synchronization.</p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="primary-button"
              disabled={syncing}
              onClick={handleZohoSync}
              style={{ padding: '0.4rem 0.85rem', fontSize: '0.85rem' }}
            >
              {syncing ? 'Syncing...' : 'Sync Zoho Leads Now'}
            </button>
          </div>
        </div>

        {syncMsg ? <div className="status-card" style={{ marginBottom: '1rem' }}>{syncMsg}</div> : null}

        {settingsState.loading ? <LoadingBlock label="Loading settings..." /> : null}
        {settingsState.error ? <ErrorCard message={settingsState.error} /> : null}

        {settingsState.data ? (
          <div className="detail-grid">
            <InfoCard title="Connected" value={settingsState.data.connected ? 'Yes' : 'No'} />
            <InfoCard title="Mode" value={settingsState.data.mode} />
            <InfoCard title="Base URL" value={settingsState.data.baseUrl || 'Not configured'} />
            <InfoCard title="Status note" value={settingsState.data.message} />
          </div>
        ) : null}
      </section>

      <section className="card">
        <div className="section-head">
          <div>
            <h3>What this repo does now</h3>
            <p>Current milestone boundaries are clearly delineated.</p>
          </div>
        </div>

        <div className="stack-list compact">
          <div className="list-row">
            <div>
              <strong>Now</strong>
              <p>Calls UI, local SQLite model, platform tabs, Lead 360, Manyreach sync, Zoho link & API auto-sync connector.</p>
            </div>
          </div>
          <div className="list-row">
            <div>
              <strong>Next</strong>
              <p>Two-way notes and stage write-back to Zoho CRM upon call completion.</p>
            </div>
          </div>
        </div>
      </section>
    </section>
  );
}

function StatCard({ label, value }) {
  return (
    <article className="stat-card">
      <span>{label}</span>
      <strong>{value ?? '-'}</strong>
    </article>
  );
}

function SummaryCard({ label, value, subtext }) {
  return (
    <article className="stat-card">
      <span>{label}</span>
      <strong>{value ?? '-'}</strong>
      {subtext ? (
        <p className="muted-line" style={{ fontSize: '0.78rem', marginTop: '0.2rem' }}>
          {subtext}
        </p>
      ) : null}
    </article>
  );
}

function InfoCard({ title, value }) {
  return (
    <div className="info-card">
      <label>{title}</label>
      <p>{value || '-'}</p>
    </div>
  );
}

function ScoreCard({ score }) {
  const entries = Object.entries(score?.skillScores || {});

  return (
    <div className="scorecard">
      <div className="score-head">
        <div>
          <label>Overall score</label>
          <strong>{score?.overall ?? '-'}/5</strong>
        </div>
      </div>

      <div className="score-bars">
        {entries.map(([key, value]) => (
          <div key={key} className="score-row">
            <div className="score-row-top">
              <span>{key.replaceAll('_', ' ')}</span>
              <strong>{value}</strong>
            </div>
            <div className="bar-track">
              <div className={`bar-fill ${scoreTone(value)}`} style={{ width: `${(value / 5) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>

      {score?.commitments?.length ? (
        <div className="info-block">
          <label>Commitments</label>
          <ul className="plain-list">
            {score.commitments.map((item, index) => (
              <li key={index}>
                {item.by}: {item.what} {item.due ? `(${item.due})` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {score?.coachingNote ? (
        <div className="info-block">
          <label>Coaching note</label>
          <p>
            <strong>Strength:</strong> {score.coachingNote.strength}
          </p>
          <p>
            <strong>Gap:</strong> {score.coachingNote.gap}
          </p>
          <p>
            <strong>Try next:</strong> {score.coachingNote.tryLine}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function LoadingBlock({ label }) {
  return <div className="status-card">{label}</div>;
}

function EmptyBlock({ label }) {
  return <div className="status-card muted">{label}</div>;
}

function ErrorCard({ message }) {
  return <div className="status-card error">{message}</div>;
}

function useRealtimeUpdates() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [liveNotice, setLiveNotice] = useState('');

  useEffect(() => {
    const source = new EventSource(`${API_BASE}/api/events`);
    let noticeTimer;
    let refreshTimer;

    function scheduleRefresh() {
      clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        setRefreshKey((value) => value + 1);
      }, 2500);
    }

    source.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'call.completed') {
          const clientName = message.payload?.client_name || 'New prospect';
          scheduleRefresh();
          setLiveNotice(`New completed call received: ${clientName}`);

          clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(() => {
            setLiveNotice('');
          }, 5000);
        } else if (message.type === 'whatsapp.received') {
          const clientName = message.payload?.client_name || message.payload?.client_phone || 'WhatsApp contact';
          const snippet = message.payload?.message ? `: "${message.payload.message.slice(0, 45)}..."` : '';
          scheduleRefresh();
          setLiveNotice(`💬 New WhatsApp from ${clientName}${snippet}`);

          clearTimeout(noticeTimer);
          noticeTimer = window.setTimeout(() => {
            setLiveNotice('');
          }, 5000);
        } else if (message.type === 'whatsapp.session_updated') {
          if (message.payload?.status === 'connected') {
            scheduleRefresh();
            setLiveNotice(`🟢 WhatsApp linked for ${message.payload.executiveName || 'Executive'} (${message.payload.phone || 'Ready'})`);
            clearTimeout(noticeTimer);
            noticeTimer = window.setTimeout(() => {
              setLiveNotice('');
            }, 6000);
          }
        }
      } catch {
        // Ignore malformed events and keep the stream alive.
      }
    };

    return () => {
      clearTimeout(noticeTimer);
      clearTimeout(refreshTimer);
      source.close();
    };
  }, []);

  return { refreshKey, liveNotice };
}

function WorkspaceRoutes() {
  const { user, loading, isManager } = useAuth();
  const { refreshKey, liveNotice } = useRealtimeUpdates();

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0c1423', color: '#eef4ff', fontSize: '0.95rem' }}>
        Loading Climeto Workspace...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <AppShell liveNotice={liveNotice}>
      <Routes>
        <Route path="/" element={<DashboardPage refreshKey={refreshKey} />} />
        <Route path="/tasks" element={<TasksPage refreshKey={refreshKey} />} />
        <Route
          path="/executives"
          element={isManager ? <ExecutivesDashboardPage refreshKey={refreshKey} /> : <Navigate to="/" replace />}
        />
        <Route path="/calls" element={<CallsPage refreshKey={refreshKey} />} />
        <Route path="/calls/:callId" element={<CallDetailPage refreshKey={refreshKey} />} />
        <Route path="/platforms/:platform" element={<PlatformPage refreshKey={refreshKey} />} />
        <Route path="/zoho-crm" element={<ZohoCrmPage refreshKey={refreshKey} />} />
        <Route
          path="/zoho-accounts"
          element={isManager ? <ZohoAccountsPage refreshKey={refreshKey} /> : <Navigate to="/" replace />}
        />
        <Route path="/lead-360" element={<Lead360Page refreshKey={refreshKey} />} />
        <Route path="/leads/:leadId" element={<LeadDetailPage refreshKey={refreshKey} />} />
        <Route path="/pitch-training" element={<PitchTrainingPage />} />
        <Route path="/client-intel" element={<ClientIntelPage />} />
        <Route
          path="/settings"
          element={isManager ? <SettingsPage /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <WorkspaceRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}
