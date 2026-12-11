import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PaginationBar, usePagination } from './PaginationBar.jsx';
import { useAuth } from './AuthContext.jsx';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';

const RANGES = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'all', label: 'All Time' },
];

const PILLAR_KEYS = [
  { key: 'opener', label: 'Opener' },
  { key: 'discovery', label: 'Discovery' },
  { key: 'value_pitch', label: 'Value Pitch' },
  { key: 'objection_handling', label: 'Objections' },
  { key: 'closing', label: 'Closing' },
  { key: 'followup', label: 'Follow-up' },
];

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function pitchTone(score) {
  if (score == null) return { bg: '#f1f5f9', text: '#475569', label: 'Pending' };
  if (score >= 7.5) return { bg: '#dcfce7', text: '#166534', label: `${score} / 10` };
  if (score >= 5) return { bg: '#fef3c7', text: '#92400e', label: `${score} / 10` };
  return { bg: '#fee2e2', text: '#991b1b', label: `${score} / 10` };
}

export default function ExecutivesDashboardPage({ refreshKey }) {
  const { token } = useAuth();
  const [range, setRange] = useState('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('activity');
  const [dashboard, setDashboard] = useState(null);
  const [authUsers, setAuthUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Drill-down detail state
  const [selectedKey, setSelectedKey] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState('overview'); // overview | calls | whatsapp | emails | hot

  // Manage Login Modal state
  const [showUserModal, setShowUserModal] = useState(false);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formRole, setFormRole] = useState('executive');
  const [formPassword, setFormPassword] = useState('');
  const [savingUser, setSavingUser] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      const [dashRes, usersRes] = await Promise.all([
        fetch(`${API_BASE}/api/executives/dashboard?range=${encodeURIComponent(range)}&search=${encodeURIComponent(search)}`),
        fetch(`${API_BASE}/api/admin/users`),
      ]);
      const [dashJson, usersJson] = await Promise.all([dashRes.json(), usersRes.json()]);
      if (!dashRes.ok || !dashJson.success) throw new Error(dashJson.message || 'Failed to load executive dashboard');
      setDashboard(dashJson.data);
      if (usersJson.success) setAuthUsers(usersJson.data || []);
      setError('');
    } catch (err) {
      setError(err.message || 'Failed to load executive tracking dashboard');
    } finally {
      setLoading(false);
    }
  }, [range, search]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, refreshKey]);

  const loadExecutiveDetail = useCallback(
    async (execKey) => {
      if (!execKey) return;
      try {
        setDetailLoading(true);
        const res = await fetch(
          `${API_BASE}/api/executives/${encodeURIComponent(execKey)}/detail?range=${encodeURIComponent(range)}`,
        );
        const json = await res.json();
        if (json.success) setDetail(json.data);
      } catch {
        // ignore transient error
      } finally {
        setDetailLoading(false);
      }
    },
    [range],
  );

  useEffect(() => {
    if (selectedKey) {
      loadExecutiveDetail(selectedKey);
    } else {
      setDetail(null);
    }
  }, [selectedKey, loadExecutiveDetail]);

  const sortedExecs = useMemo(() => {
    const list = [...(dashboard?.executives || [])];
    if (sortBy === 'calls') list.sort((a, b) => b.calls - a.calls);
    else if (sortBy === 'whatsapp') list.sort((a, b) => b.whatsapp_total - a.whatsapp_total);
    else if (sortBy === 'pitch') list.sort((a, b) => (b.avg_pitch_score ?? -1) - (a.avg_pitch_score ?? -1));
    else if (sortBy === 'hot') list.sort((a, b) => b.hot_leads - a.hot_leads);
    else list.sort((a, b) => (b.calls + b.whatsapp_total + b.emails_total) - (a.calls + a.whatsapp_total + a.emails_total));
    return list;
  }, [dashboard, sortBy]);

  const execPager = usePagination(sortedExecs, 10);

  const [editingUserId, setEditingUserId] = useState(null);
  const [modalMsg, setModalMsg] = useState('');

  function startEditingUser(u) {
    setEditingUserId(u.id);
    setFormName(u.name || '');
    setFormEmail(u.email || '');
    setFormPhone(u.phone || '');
    setFormRole(u.role || 'executive');
    setFormPassword('');
    setModalMsg(`Editing ${u.name} — enter a new password below and click Save.`);
  }

  async function handleSaveUser(e) {
    e.preventDefault();
    if (!formName.trim() || !formEmail.trim()) return;
    if (!editingUserId && formPassword.trim().length < 4) {
      setModalMsg('Error: Please enter a password (at least 4 characters).');
      return;
    }
    try {
      setSavingUser(true);
      setModalMsg('');
      const url = editingUserId
        ? `${API_BASE}/api/admin/users/${editingUserId}`
        : `${API_BASE}/api/admin/users`;
      const method = editingUserId ? 'PATCH' : 'POST';
      const payload = editingUserId
        ? {
            name: formName.trim(),
            email: formEmail.trim().toLowerCase(),
            phone: formPhone.trim(),
            role: formRole,
            isActive: true,
            ...(formPassword.trim() ? { newPassword: formPassword.trim() } : {}),
          }
        : {
            name: formName.trim(),
            email: formEmail.trim().toLowerCase(),
            phone: formPhone.trim(),
            role: formRole,
            password: formPassword.trim(),
            isActive: true,
          };

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Failed to save user');
      const okMsg = `Saved login for ${json.data.name} (${json.data.email}) — ready to Sign In!`;
      setBanner(okMsg);
      setModalMsg(okMsg);
      setEditingUserId(null);
      setFormName('');
      setFormEmail('');
      setFormPhone('');
      setFormPassword('');
      setFormRole('executive');
      await loadDashboard();
    } catch (err) {
      setBanner(`Error: ${err.message}`);
      setModalMsg(`Error: ${err.message}`);
    } finally {
      setSavingUser(false);
    }
  }

  async function handleToggleActive(u) {
    try {
      const res = await fetch(`${API_BASE}/api/admin/users/${u.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !u.is_active }),
      });
      if (res.ok) {
        setBanner(`${u.name} account ${u.is_active ? 'disabled' : 're-enabled'}.`);
        await loadDashboard();
      }
    } catch {
      // ignore
    }
  }

  const summary = dashboard?.team_summary || {};
  const csvHref = `${API_BASE}/api/executives/dashboard/export.csv?range=${encodeURIComponent(range)}${token ? `&auth_token=${encodeURIComponent(token)}` : ''}`;

  return (
    <section className="page-stack" style={{ gap: '1.1rem' }}>
      {/* HEADER & DATE CONTROLS */}
      <section className="card">
        <div className="section-head" style={{ marginBottom: '0.9rem' }}>
          <div>
            <div className="eyebrow">Manager Control Center</div>
            <h3 style={{ margin: '0.15rem 0 0.25rem 0' }}>Executive Performance &amp; Tracking</h3>
            <p style={{ margin: 0, color: '#475569', fontSize: '0.88rem' }}>
              Track every sales executive across Calls, WhatsApp, Zoho Emails, Hot Leads, and AI Pitch Scores.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="primary-button"
              onClick={() => setShowUserModal(true)}
              style={{ padding: '0.45rem 0.9rem', fontSize: '0.82rem' }}
            >
              + Manage Team Logins ({authUsers.filter((u) => u.has_password).length})
            </button>
            <a
              className="ghost-button"
              href={csvHref}
              download={`climeto-executives-${range}.csv`}
              style={{ padding: '0.45rem 0.85rem', fontSize: '0.82rem', textDecoration: 'none' }}
            >
              ⬇️ Export CSV
            </a>
          </div>
        </div>

        {/* DATE PILLS + SEARCH + SORT */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.7rem', paddingTop: '0.75rem', borderTop: '1px solid #eef2f8' }}>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                style={{
                  padding: '0.35rem 0.8rem',
                  borderRadius: '999px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: range === r.id ? '1px solid #2563eb' : '1px solid #cbd5e1',
                  background: range === r.id ? '#2563eb' : '#ffffff',
                  color: range === r.id ? '#ffffff' : '#334155',
                }}
              >
                {r.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              placeholder="Search executive name, phone, email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ padding: '0.4rem 0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', minWidth: '220px' }}
            />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{ padding: '0.4rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', background: '#f8fafc' }}
            >
              <option value="activity">Sort: Most Active</option>
              <option value="calls">Sort: Most Calls</option>
              <option value="whatsapp">Sort: Most WhatsApp</option>
              <option value="hot">Sort: Most Hot Leads</option>
              <option value="pitch">Sort: Highest Pitch Score</option>
            </select>
          </div>
        </div>

        {banner ? (
          <div style={{ marginTop: '0.85rem', padding: '0.6rem 0.9rem', borderRadius: '10px', background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: '0.84rem', display: 'flex', justifyContent: 'space-between' }}>
            <span>{banner}</span>
            <button type="button" onClick={() => setBanner('')} style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, color: '#065f46' }}>✕</button>
          </div>
        ) : null}
        {error ? <div className="status-card error" style={{ marginTop: '0.75rem' }}>{error}</div> : null}
      </section>

      {/* TEAM SUMMARY KPI STRIP */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.75rem' }}>
        {[
          { label: 'Tracked Executives', value: summary.total_executives ?? 0, sub: 'Active sales reps' },
          { label: 'Calls & Talk Time', value: `${summary.total_calls ?? 0}`, sub: `${summary.total_talk_minutes ?? 0} mins total` },
          { label: 'WhatsApp Messages', value: summary.total_whatsapp ?? 0, sub: 'Sent & received' },
          { label: 'Tracked Emails', value: summary.total_emails ?? 0, sub: 'Zoho Mailboxes' },
          { label: 'Hot Leads', value: summary.total_hot_leads ?? 0, sub: 'Priority follow-up' },
          { label: 'Team Avg Pitch', value: summary.team_avg_pitch != null ? `${summary.team_avg_pitch} / 10` : '—', sub: 'Gemini AI score' },
        ].map((k) => (
          <div key={k.label} className="stat-card" style={{ padding: '0.9rem 1rem' }}>
            <span style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: 600 }}>{k.label}</span>
            <strong style={{ fontSize: '1.45rem', color: '#0f172a', display: 'block', margin: '0.15rem 0' }}>{k.value}</strong>
            <span style={{ fontSize: '0.74rem', color: '#475569' }}>{k.sub}</span>
          </div>
        ))}
      </div>

      {/* EXECUTIVE LEADERBOARD TABLE */}
      <section className="card">
        <div className="section-head" style={{ marginBottom: '0.75rem' }}>
          <div>
            <h3>Executive Leaderboard ({sortedExecs.length})</h3>
            <p>Click any executive to inspect their individual Calls, WhatsApp chats, Emails, Hot Leads, and Pitch Coaching.</p>
          </div>
        </div>

        {loading ? <div className="status-card">Loading executive metrics...</div> : null}

        {!loading && sortedExecs.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '2px solid #e2e8f0', color: '#475569', fontSize: '0.76rem', textTransform: 'uppercase' }}>
                  <th style={{ padding: '0.6rem 0.65rem' }}>Executive</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>Calls &amp; Talk Time</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>WhatsApp (Sent/Rec)</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>Emails</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>Hot / Total Leads</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>AI Pitch</th>
                  <th style={{ padding: '0.6rem 0.65rem' }}>Last Active</th>
                  <th style={{ padding: '0.6rem 0.65rem', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {execPager.pageItems.map((ex) => {
                  const pt = pitchTone(ex.avg_pitch_score);
                  const isSelected = selectedKey === ex.key;
                  return (
                    <tr
                      key={ex.key}
                      style={{
                        borderBottom: '1px solid #eef2f8',
                        background: isSelected ? '#eff6ff' : 'transparent',
                      }}
                    >
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                          <span
                            title={ex.whatsapp_connected ? 'WhatsApp Connected' : 'WhatsApp Not Connected'}
                            style={{
                              width: '9px',
                              height: '9px',
                              borderRadius: '999px',
                              background: ex.whatsapp_connected ? '#22c55e' : '#cbd5e1',
                              flexShrink: 0,
                            }}
                          />
                          <div>
                            <strong style={{ color: '#0f172a' }}>{ex.name}</strong>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                              {ex.phone || ex.email || 'No contact info'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <strong>{ex.calls}</strong>
                        <span style={{ color: '#64748b', fontSize: '0.76rem' }}> ({ex.talk_minutes}m)</span>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <strong>{ex.whatsapp_total}</strong>
                        <span style={{ color: '#64748b', fontSize: '0.76rem' }}> ({ex.whatsapp_sent}↑ / {ex.whatsapp_received}↓)</span>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <strong>{ex.emails_total}</strong>
                        <span style={{ color: '#64748b', fontSize: '0.76rem' }}> ({ex.emails_sent}↑ / {ex.emails_received}↓)</span>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <span style={{ color: '#047857', fontWeight: 700 }}>{ex.hot_leads} Hot</span>
                        <span style={{ color: '#64748b', fontSize: '0.76rem' }}> / {ex.leads_total}</span>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem' }}>
                        <span style={{ background: pt.bg, color: pt.text, padding: '0.2rem 0.55rem', borderRadius: '999px', fontWeight: 700, fontSize: '0.76rem' }}>
                          {pt.label}
                        </span>
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem', fontSize: '0.78rem', color: '#64748b', whiteSpace: 'nowrap' }}>
                        {fmtDate(ex.last_active_at)}
                      </td>
                      <td style={{ padding: '0.7rem 0.65rem', textAlign: 'right' }}>
                        <button
                          type="button"
                          className={isSelected ? 'primary-button' : 'ghost-button'}
                          onClick={() => {
                            setSelectedKey(isSelected ? '' : ex.key);
                            setDetailTab('overview');
                          }}
                          style={{ padding: '0.3rem 0.7rem', fontSize: '0.78rem' }}
                        >
                          {isSelected ? 'Close' : 'Inspect →'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        <PaginationBar
          page={execPager.page}
          pageSize={execPager.pageSize}
          totalItems={execPager.totalItems}
          totalPages={execPager.totalPages}
          onPageChange={execPager.setPage}
          onPageSizeChange={execPager.setPageSize}
        />
      </section>

      {/* INDIVIDUAL EXECUTIVE DRILL-DOWN */}
      {selectedKey ? (
        <section className="card" style={{ border: '2px solid #93c5fd' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
            <div>
              <div className="eyebrow">Individual Executive View</div>
              <h3 style={{ margin: '0.1rem 0 0.2rem 0' }}>{detail?.profile?.name || selectedKey}</h3>
              <p style={{ margin: 0, fontSize: '0.82rem', color: '#64748b' }}>
                {detail?.profile?.phone || ''} {detail?.profile?.email ? `· ${detail.profile.email}` : ''}
              </p>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {[
                { id: 'overview', label: '📊 Overview & Skills' },
                { id: 'calls', label: `📞 Calls (${detail?.calls?.length ?? 0})` },
                { id: 'whatsapp', label: `💬 WhatsApp (${detail?.whatsapp?.length ?? 0})` },
                { id: 'emails', label: `📧 Emails (${detail?.emails?.length ?? 0})` },
                { id: 'hot', label: `🔥 Hot Leads (${detail?.hot_leads?.length ?? 0})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setDetailTab(t.id)}
                  style={{
                    padding: '0.35rem 0.75rem',
                    borderRadius: '999px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: detailTab === t.id ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: detailTab === t.id ? '#2563eb' : '#ffffff',
                    color: detailTab === t.id ? '#ffffff' : '#334155',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {detailLoading ? <div className="status-card">Loading executive activity...</div> : null}

          {!detailLoading && detail ? (
            <>
              {detailTab === 'overview' ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                  <div style={{ padding: '0.9rem 1rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                    <strong style={{ fontSize: '0.88rem', color: '#0f172a' }}>6-Pillar Pitch Breakdown</strong>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.6rem', marginTop: '0.7rem' }}>
                      {PILLAR_KEYS.map((p) => {
                        const val = Number(detail.profile?.pillars?.[p.key] ?? 0);
                        return (
                          <div key={p.key}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                              <span>{p.label}</span>
                              <strong>{val}</strong>
                            </div>
                            <div style={{ height: '6px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden', marginTop: '0.2rem' }}>
                              <div style={{ width: `${Math.min(val * 10, 100)}%`, height: '100%', background: val >= 7.5 ? '#16a34a' : val >= 5 ? '#d97706' : '#dc2626' }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div style={{ padding: '0.9rem 1rem', borderRadius: '12px', background: '#fffbeb', border: '1px solid #fde68a' }}>
                    <strong style={{ fontSize: '0.88rem', color: '#92400e' }}>🎯 Top Coaching Focus</strong>
                    <p style={{ margin: '0.45rem 0 0', fontSize: '0.85rem', color: '#78350f', lineHeight: 1.5 }}>
                      {detail.profile?.top_focus || 'No repeated coaching gaps flagged yet.'}
                    </p>
                    <div style={{ marginTop: '0.75rem', fontSize: '0.78rem', color: '#78350f' }}>
                      Roleplay Drills Completed: <strong>{detail.roleplays?.length ?? 0}</strong> · Pitch Evals: <strong>{detail.profile?.pitch_evaluated ?? 0}</strong>
                    </div>
                  </div>
                </div>
              ) : null}

              {detailTab === 'calls' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {(detail.calls || []).slice(0, 15).map((c) => (
                    <Link key={c.id} to={`/calls/${c.id}`} className="list-row" style={{ textDecoration: 'none' }}>
                      <div>
                        <strong>{c.client_name}</strong>
                        <p>{c.client_phone}</p>
                      </div>
                      <div>
                        <strong>{c.duration_seconds || 0}s</strong>
                        <p>{c.summary}</p>
                      </div>
                      <div className="meta-align">{fmtDate(c.created_at)}</div>
                    </Link>
                  ))}
                  {!detail.calls?.length ? <div className="status-card muted">No calls in this period.</div> : null}
                </div>
              ) : null}

              {detailTab === 'whatsapp' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {(detail.whatsapp || []).slice(0, 15).map((w) => (
                    <div key={w.id} className="list-row">
                      <div>
                        <strong>{w.client_name || w.client_phone}</strong>
                        <p>{w.direction === 'incoming' ? 'Received' : 'Sent'}</p>
                      </div>
                      <div>
                        <p>{w.message}</p>
                      </div>
                      <div className="meta-align">{fmtDate(w.timestamp)}</div>
                    </div>
                  ))}
                  {!detail.whatsapp?.length ? <div className="status-card muted">No WhatsApp chats in this period.</div> : null}
                </div>
              ) : null}

              {detailTab === 'emails' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {(detail.emails || []).slice(0, 15).map((e) => (
                    <div key={e.id} className="list-row">
                      <div>
                        <strong>{e.client_name || e.client_email}</strong>
                        <p>{e.direction}</p>
                      </div>
                      <div>
                        <strong>{e.subject}</strong>
                        <p>{e.summary}</p>
                      </div>
                      <div className="meta-align">{fmtDate(e.sent_at)}</div>
                    </div>
                  ))}
                  {!detail.emails?.length ? <div className="status-card muted">No Zoho emails in this period.</div> : null}
                </div>
              ) : null}

              {detailTab === 'hot' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {(detail.hot_leads || []).slice(0, 15).map((l) => (
                    <Link key={l.id} to={`/leads/${l.id}`} className="list-row" style={{ textDecoration: 'none' }}>
                      <div>
                        <strong>{l.client_name}</strong>
                        <p>{l.client_phone}</p>
                      </div>
                      <div>
                        <strong>{l.stage}</strong>
                        <p>{l.latest_summary}</p>
                      </div>
                      <div className="meta-align">Lead 360 →</div>
                    </Link>
                  ))}
                  {!detail.hot_leads?.length ? <div className="status-card muted">No hot leads assigned.</div> : null}
                </div>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {/* MANAGE TEAM LOGINS MODAL */}
      {showUserModal ? (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '1rem',
          }}
        >
          <div className="card" style={{ maxWidth: '640px', width: '100%', maxHeight: '88vh', overflowY: 'auto' }}>
            <div className="section-head" style={{ marginBottom: '0.9rem' }}>
              <div>
                <div className="eyebrow">Role-Based Access Control</div>
                <h3>Manage Team Login Accounts</h3>
                <p>Create individual logins for executives or managers. Executives only see their own data.</p>
              </div>
              <button type="button" className="ghost-button" onClick={() => setShowUserModal(false)} style={{ padding: '0.25rem 0.6rem' }}>
                ✕
              </button>
            </div>

            {modalMsg ? (
              <div
                style={{
                  padding: '0.6rem 0.85rem',
                  borderRadius: '10px',
                  marginBottom: '0.85rem',
                  fontSize: '0.83rem',
                  fontWeight: 500,
                  background: modalMsg.startsWith('Error') ? '#fef2f2' : '#f0fdf4',
                  border: `1px solid ${modalMsg.startsWith('Error') ? '#fecaca' : '#bbf7d0'}`,
                  color: modalMsg.startsWith('Error') ? '#b91c1c' : '#166534',
                }}
              >
                {modalMsg}
              </div>
            ) : null}

            <form
              onSubmit={handleSaveUser}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '0.6rem',
                padding: '0.9rem',
                borderRadius: '12px',
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                marginBottom: '1rem',
              }}
            >
              <input type="text" required placeholder="Full Name (e.g. Ambuj Pathak)" value={formName} onChange={(e) => setFormName(e.target.value)} style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <input type="email" required placeholder="Company Email (ambuj@climeto.com)" value={formEmail} onChange={(e) => setFormEmail(e.target.value)} style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <input type="text" placeholder="Work Phone (+91...)" value={formPhone} onChange={(e) => setFormPhone(e.target.value)} style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <select value={formRole} onChange={(e) => setFormRole(e.target.value)} style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff' }}>
                <option value="executive">Executive (Own Data Only)</option>
                <option value="manager">Manager (Full Team Access)</option>
                <option value="admin">Admin (Full Access)</option>
              </select>
              <input type="password" required={!editingUserId} placeholder={editingUserId ? 'New Password (min 4 chars)' : 'Password (min 4 chars) *'} value={formPassword} onChange={(e) => setFormPassword(e.target.value)} style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }} />
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <button type="submit" disabled={savingUser} className="primary-button" style={{ flex: 1, justifyContent: 'center', padding: '0.45rem 0.85rem', fontSize: '0.84rem' }}>
                  {savingUser ? 'Saving...' : editingUserId ? 'Update Login' : '+ Create Login'}
                </button>
                {editingUserId ? (
                  <button
                    type="button"
                    className="ghost-button"
                    onClick={() => {
                      setEditingUserId(null);
                      setFormName('');
                      setFormEmail('');
                      setFormPhone('');
                      setFormPassword('');
                      setModalMsg('');
                    }}
                    style={{ padding: '0.45rem 0.65rem', fontSize: '0.8rem' }}
                  >
                    Cancel
                  </button>
                ) : null}
              </div>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {authUsers.map((u) => (
                <div
                  key={u.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.6rem',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0',
                    background: '#ffffff',
                  }}
                >
                  <div>
                    <strong style={{ color: '#0f172a', fontSize: '0.88rem' }}>{u.name}</strong>
                    <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
                      {u.email || 'No email'} {u.phone ? `· ${u.phone}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span className={`pill ${u.role === 'admin' || u.role === 'manager' ? 'good' : 'neutral'}`} style={{ padding: '0.15rem 0.55rem', fontSize: '0.72rem', textTransform: 'capitalize' }}>
                      {u.role}
                    </span>
                    <span className={`pill ${u.has_password ? 'good' : 'mid'}`} style={{ padding: '0.15rem 0.55rem', fontSize: '0.72rem' }}>
                      {u.has_password ? 'Login Ready' : 'No Password'}
                    </span>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => startEditingUser(u)}
                      style={{ padding: '0.22rem 0.6rem', fontSize: '0.74rem', color: '#1d4ed8' }}
                    >
                      {u.has_password ? 'Edit' : 'Set Password'}
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => handleToggleActive(u)}
                      style={{ padding: '0.22rem 0.6rem', fontSize: '0.74rem', color: u.is_active ? '#b91c1c' : '#15803d' }}
                    >
                      {u.is_active ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

