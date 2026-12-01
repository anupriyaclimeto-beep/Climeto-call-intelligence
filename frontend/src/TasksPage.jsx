import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CheckCircle2, Circle, MessageSquarePlus, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useAuth } from './AuthContext.jsx';
import { PaginationBar, usePagination } from './PaginationBar.jsx';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';

const SOURCE_TABS = [
  { id: 'all', label: 'All Sources' },
  { id: 'call', label: '📞 Calls' },
  { id: 'whatsapp', label: '💬 WhatsApp' },
  { id: 'email', label: '📧 Emails' },
  { id: 'manual', label: '✍️ Manual' },
];

const STATUS_TABS = [
  { id: 'open', label: 'Open' },
  { id: 'pending', label: 'Pending' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'done', label: 'Completed' },
  { id: 'all', label: 'All' },
];

const DATE_RANGES = [
  { id: 'all', label: 'All Time' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
];

function fmtDate(val) {
  if (!val) return '-';
  try {
    return new Date(val).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

function sourceBadge(type) {
  if (type === 'call') return { label: '📞 Call', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
  if (type === 'whatsapp') return { label: '💬 WhatsApp', bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' };
  if (type === 'email') return { label: '📧 Email', bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' };
  return { label: '✍️ Manual', bg: '#f8fafc', color: '#334155', border: '#cbd5e1' };
}

function priorityTone(priority) {
  if (priority === 'high') return 'low';
  if (priority === 'medium') return 'mid';
  return 'neutral';
}

export default function TasksPage({ refreshKey }) {
  const { isManager, user } = useAuth();
  const [tasks, setTasks] = useState([]);
  const [stats, setStats] = useState({
    total: 0,
    pending: 0,
    in_progress: 0,
    done: 0,
    high_priority: 0,
    from_calls: 0,
    from_whatsapp: 0,
    from_emails: 0,
    manual: 0,
    executives: [],
  });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [statusFilter, setStatusFilter] = useState('open');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [dateRange, setDateRange] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [execFilter, setExecFilter] = useState('');
  const [search, setSearch] = useState('');

  // Quick Add Manual Task form
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newClient, setNewClient] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPriority, setNewPriority] = useState('high');
  const [creating, setCreating] = useState(false);

  // Inline Feedback editor state
  const [feedbackTaskId, setFeedbackTaskId] = useState(null);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackStatus, setFeedbackStatus] = useState('in_progress');
  const [savingFeedback, setSavingFeedback] = useState(false);

  const tasksPager = usePagination(tasks, 12);

  const loadTasks = useCallback(
    async ({ silent = false } = {}) => {
      try {
        if (!silent) setLoading(true);
        const params = new URLSearchParams();
        params.set('status', statusFilter);
        params.set('sourceType', sourceFilter);
        if (dateFrom || dateTo) {
          if (dateFrom) params.set('dateFrom', dateFrom);
          if (dateTo) params.set('dateTo', dateTo);
        } else if (dateRange && dateRange !== 'all') {
          params.set('range', dateRange);
        }
        if (isManager && execFilter) params.set('executive', execFilter);
        if (search.trim()) params.set('search', search.trim());

        const res = await fetch(`${API_BASE}/api/tasks?${params.toString()}`);
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json.message || 'Failed to load tasks');
        setTasks(json.data?.tasks || []);
        if (json.data?.stats) setStats(json.data.stats);
        setError('');
      } catch (err) {
        setError(err.message || 'Failed to load tasks');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [statusFilter, sourceFilter, dateRange, dateFrom, dateTo, execFilter, search, isManager],
  );

  useEffect(() => {
    loadTasks({ silent: tasks.length > 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadTasks, refreshKey]);

  async function handleSyncNow() {
    try {
      setSyncing(true);
      setBanner('');
      const res = await fetch(`${API_BASE}/api/tasks/sync`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Sync failed');
      const added = json.data?.inserted ?? 0;
      setBanner(
        added > 0
          ? `Synced ${added} new task(s) from Calls, WhatsApp, and Emails.`
          : 'All tasks are already up to date with Calls, WhatsApp, and Emails.',
      );
      await loadTasks({ silent: true });
    } catch (err) {
      setBanner(`Sync error: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreateTask(e) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    try {
      setCreating(true);
      const res = await fetch(`${API_BASE}/api/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          description: newDesc.trim(),
          clientName: newClient.trim(),
          clientPhone: newPhone.trim(),
          priority: newPriority,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message || 'Failed to create task');
      setNewTitle('');
      setNewDesc('');
      setNewClient('');
      setNewPhone('');
      setNewPriority('high');
      setShowAdd(false);
      setBanner(`Created task "${json.data.title}".`);
      await loadTasks({ silent: true });
    } catch (err) {
      setBanner(`Error: ${err.message}`);
    } finally {
      setCreating(false);
    }
  }

  function openFeedbackEditor(task) {
    setFeedbackTaskId(task.id);
    setFeedbackText(task.feedback || '');
    setFeedbackStatus(task.status === 'done' ? 'done' : 'in_progress');
  }

  async function handleSaveFeedback(e, task) {
    e.preventDefault();
    try {
      setSavingFeedback(true);
      const res = await fetch(`${API_BASE}/api/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feedback: feedbackText.trim(),
          status: feedbackStatus,
        }),
      });
      if (!res.ok) throw new Error('Failed to save feedback');
      setFeedbackTaskId(null);
      setFeedbackText('');
      setBanner(`Feedback saved for "${task.title}".`);
      await loadTasks({ silent: true });
    } catch (err) {
      setBanner(`Feedback error: ${err.message}`);
    } finally {
      setSavingFeedback(false);
    }
  }

  async function handleStatusChange(task, nextStatus) {
    try {
      const res = await fetch(`${API_BASE}/api/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) throw new Error('Failed to update task');
      await loadTasks({ silent: true });
    } catch (err) {
      setBanner(`Update error: ${err.message}`);
    }
  }

  async function handleDeleteTask(task) {
    try {
      const res = await fetch(`${API_BASE}/api/tasks/${task.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete task');
      await loadTasks({ silent: true });
    } catch (err) {
      setBanner(`Delete error: ${err.message}`);
    }
  }

  return (
    <section className="page-stack" style={{ gap: '1.1rem' }}>
      <section className="card">
        <div className="section-head" style={{ marginBottom: '0.85rem' }}>
          <div>
            <div className="eyebrow">Auto-Synced Action Center</div>
            <h3 style={{ margin: '0.15rem 0 0.25rem 0' }}>
              {isManager ? 'Team Tasks & Follow-Ups' : `${user?.name || 'My'} Tasks & Follow-Ups`}
            </h3>
            <p style={{ margin: 0, color: '#475569', fontSize: '0.88rem' }}>
              Automatically synced from Call promises &amp; next actions, unanswered WhatsApp client messages, and inbound Zoho emails.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ghost-button"
              disabled={syncing}
              onClick={handleSyncNow}
              style={{ padding: '0.42rem 0.85rem', fontSize: '0.82rem' }}
            >
              <RefreshCw size={14} />
              {syncing ? 'Syncing...' : 'Sync Tasks Now'}
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => setShowAdd((v) => !v)}
              style={{ padding: '0.42rem 0.85rem', fontSize: '0.82rem' }}
            >
              <Plus size={14} />
              New Task
            </button>
          </div>
        </div>

        {banner ? (
          <div
            style={{
              padding: '0.6rem 0.9rem',
              borderRadius: '10px',
              marginBottom: '0.9rem',
              fontSize: '0.84rem',
              background: banner.startsWith('Error') || banner.includes('error') ? '#fef2f2' : '#f0fdf4',
              border: `1px solid ${banner.startsWith('Error') || banner.includes('error') ? '#fecaca' : '#bbf7d0'}`,
              color: banner.startsWith('Error') || banner.includes('error') ? '#b91c1c' : '#166534',
            }}
          >
            {banner}
          </div>
        ) : null}

        {/* 4 STAT CARDS */}
        <div className="stats-grid" style={{ marginBottom: '1rem' }}>
          <div className="stat-card">
            <span>Open Tasks</span>
            <strong>{stats.pending + stats.in_progress}</strong>
            <p className="muted-line" style={{ fontSize: '0.76rem', marginTop: '0.15rem' }}>
              {stats.pending} pending · {stats.in_progress} in progress
            </p>
          </div>
          <div className="stat-card">
            <span>High Priority</span>
            <strong style={{ color: stats.high_priority > 0 ? '#dc2626' : '#0f172a' }}>{stats.high_priority}</strong>
            <p className="muted-line" style={{ fontSize: '0.76rem', marginTop: '0.15rem' }}>
              Call promises &amp; unreplied WhatsApp
            </p>
          </div>
          <div className="stat-card">
            <span>Completed</span>
            <strong style={{ color: '#047857' }}>{stats.done}</strong>
            <p className="muted-line" style={{ fontSize: '0.76rem', marginTop: '0.15rem' }}>
              Of {stats.total} total tasks
            </p>
          </div>
          <div className="stat-card">
            <span>Auto-Synced Sources</span>
            <strong>{stats.from_calls + stats.from_whatsapp + stats.from_emails}</strong>
            <p className="muted-line" style={{ fontSize: '0.76rem', marginTop: '0.15rem' }}>
              📞 {stats.from_calls} · 💬 {stats.from_whatsapp} · 📧 {stats.from_emails}
            </p>
          </div>
        </div>

        {/* ADD MANUAL TASK FORM */}
        {showAdd ? (
          <form
            onSubmit={handleCreateTask}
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
            <input
              type="text"
              required
              placeholder="Task title (e.g. Send revised EPR quotation)"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              style={{ gridColumn: '1 / -1', padding: '0.5rem 0.7rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
            />
            <input
              type="text"
              placeholder="Client name (optional)"
              value={newClient}
              onChange={(e) => setNewClient(e.target.value)}
              style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
            />
            <input
              type="text"
              placeholder="Client phone (optional)"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
            />
            <select
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value)}
              style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff' }}
            >
              <option value="high">High Priority</option>
              <option value="medium">Medium Priority</option>
              <option value="low">Low Priority</option>
            </select>
            <input
              type="text"
              placeholder="Notes / details (optional)"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              style={{ gridColumn: '1 / -1', padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}
            />
            <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="button" className="ghost-button" onClick={() => setShowAdd(false)} style={{ padding: '0.4rem 0.8rem', fontSize: '0.82rem' }}>
                Cancel
              </button>
              <button type="submit" disabled={creating} className="primary-button" style={{ padding: '0.4rem 0.9rem', fontSize: '0.82rem' }}>
                {creating ? 'Saving...' : 'Save Task'}
              </button>
            </div>
          </form>
        ) : null}

        {/* FILTERS */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem', paddingTop: '0.75rem', borderTop: '1px solid #eef2f8', marginBottom: '0.9rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              {STATUS_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setStatusFilter(t.id)}
                  style={{
                    padding: '0.32rem 0.75rem',
                    borderRadius: '999px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: statusFilter === t.id ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: statusFilter === t.id ? '#2563eb' : '#ffffff',
                    color: statusFilter === t.id ? '#ffffff' : '#334155',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
              {SOURCE_TABS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSourceFilter(s.id)}
                  style={{
                    padding: '0.3rem 0.7rem',
                    borderRadius: '999px',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: sourceFilter === s.id ? '1px solid #0f172a' : '1px solid #e2e8f0',
                    background: sourceFilter === s.id ? '#0f172a' : '#f8fafc',
                    color: sourceFilter === s.id ? '#ffffff' : '#475569',
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: '0.76rem', fontWeight: 600, color: '#64748b', marginRight: '0.15rem' }}>Date:</span>
              {DATE_RANGES.map((d) => {
                const active = !dateFrom && !dateTo && dateRange === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setDateFrom('');
                      setDateTo('');
                      setDateRange(d.id);
                    }}
                    style={{
                      padding: '0.28rem 0.7rem',
                      borderRadius: '999px',
                      fontSize: '0.76rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      border: active ? '1px solid #0284c7' : '1px solid #cbd5e1',
                      background: active ? '#e0f2fe' : '#ffffff',
                      color: active ? '#0369a1' : '#475569',
                    }}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
              <input
                type="date"
                aria-label="From date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setDateRange('all');
                }}
                style={{ padding: '0.3rem 0.55rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.78rem', background: '#fff' }}
              />
              <span style={{ fontSize: '0.76rem', color: '#64748b' }}>to</span>
              <input
                type="date"
                aria-label="To date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setDateRange('all');
                }}
                style={{ padding: '0.3rem 0.55rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.78rem', background: '#fff' }}
              />
              {(dateFrom || dateTo || dateRange !== 'all') ? (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                    setDateRange('all');
                  }}
                  style={{ padding: '0.26rem 0.6rem', fontSize: '0.74rem' }}
                >
                  Reset
                </button>
              ) : null}
            </div>
          </div>

          <div className="filter-bar" style={{ padding: 0 }}>
            <div className="search-box">
              <Search size={16} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search tasks by client, phone, title, or notes..."
              />
            </div>
            {isManager && stats.executives?.length > 0 ? (
              <select value={execFilter} onChange={(e) => setExecFilter(e.target.value)}>
                <option value="">All Executives</option>
                {stats.executives.map((ex) => (
                  <option key={ex.executive_name} value={ex.executive_name}>
                    {ex.executive_name} ({ex.task_count})
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </div>

        {loading && tasks.length === 0 ? <div className="status-card">Syncing &amp; loading tasks...</div> : null}
        {error ? <div className="status-card error">{error}</div> : null}
        {!loading && !error && tasks.length === 0 ? (
          <div className="status-card muted">No tasks matching the selected filters.</div>
        ) : null}

        {/* TASK LIST */}
        <div className="stack-list">
          {tasksPager.pageItems.map((task) => {
            const badge = sourceBadge(task.source_type);
            const isDone = task.status === 'done';
            return (
              <div
                key={task.id}
                className="list-row"
                style={{
                  gridTemplateColumns: 'auto 1fr auto',
                  alignItems: 'flex-start',
                  gap: '0.85rem',
                  opacity: isDone ? 0.68 : 1,
                  borderLeft: `4px solid ${isDone ? '#10b981' : task.priority === 'high' ? '#ef4444' : '#3b82f6'}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => handleStatusChange(task, isDone ? 'pending' : 'done')}
                  title={isDone ? 'Mark as pending' : 'Mark as completed'}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '0.15rem',
                    color: isDone ? '#10b981' : '#94a3b8',
                  }}
                >
                  {isDone ? <CheckCircle2 size={22} /> : <Circle size={22} />}
                </button>

                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
                    <span
                      style={{
                        padding: '0.14rem 0.52rem',
                        borderRadius: '999px',
                        fontSize: '0.72rem',
                        fontWeight: 700,
                        background: badge.bg,
                        color: badge.color,
                        border: `1px solid ${badge.border}`,
                      }}
                    >
                      {badge.label}
                    </span>
                    <span className={`pill ${priorityTone(task.priority)}`} style={{ padding: '0.12rem 0.48rem', fontSize: '0.7rem', textTransform: 'capitalize' }}>
                      {task.priority}
                    </span>
                    {task.status === 'in_progress' ? (
                      <span className="pill mid" style={{ padding: '0.12rem 0.48rem', fontSize: '0.7rem' }}>
                        In Progress
                      </span>
                    ) : null}
                    {isManager ? (
                      <span className="pill neutral" style={{ padding: '0.12rem 0.48rem', fontSize: '0.7rem' }}>
                        {task.executive_name}
                      </span>
                    ) : null}
                  </div>

                  <strong
                    style={{
                      display: 'block',
                      fontSize: '0.92rem',
                      color: '#0f172a',
                      textDecoration: isDone ? 'line-through' : 'none',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {task.title}
                  </strong>

                  {task.description ? (
                    <p style={{ margin: '0.28rem 0 0', fontSize: '0.84rem', color: '#475569', lineHeight: 1.45, overflowWrap: 'anywhere' }}>
                      {task.description}
                    </p>
                  ) : null}

                  {task.feedback ? (
                    <div
                      style={{
                        marginTop: '0.45rem',
                        padding: '0.48rem 0.7rem',
                        borderRadius: '8px',
                        background: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        fontSize: '0.82rem',
                        color: '#1e3a8a',
                        lineHeight: 1.45,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      <strong>💬 Feedback:</strong> {task.feedback}
                    </div>
                  ) : null}

                  {feedbackTaskId === task.id ? (
                    <form
                      onSubmit={(e) => handleSaveFeedback(e, task)}
                      style={{
                        marginTop: '0.55rem',
                        padding: '0.65rem',
                        borderRadius: '10px',
                        background: '#f8fafc',
                        border: '1px solid #cbd5e1',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.5rem',
                      }}
                    >
                      <textarea
                        rows={2}
                        required
                        placeholder="Add follow-up feedback, client response, or remarks..."
                        value={feedbackText}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '0.45rem 0.6rem',
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          fontSize: '0.83rem',
                          fontFamily: 'inherit',
                          resize: 'vertical',
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <select
                          value={feedbackStatus}
                          onChange={(e) => setFeedbackStatus(e.target.value)}
                          style={{ padding: '0.32rem 0.55rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.78rem', background: '#fff' }}
                        >
                          <option value="in_progress">Status: In Progress</option>
                          <option value="done">Status: Completed</option>
                          <option value="pending">Status: Pending</option>
                        </select>
                        <div style={{ display: 'flex', gap: '0.4rem' }}>
                          <button
                            type="button"
                            className="ghost-button"
                            onClick={() => setFeedbackTaskId(null)}
                            style={{ padding: '0.28rem 0.65rem', fontSize: '0.76rem' }}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={savingFeedback}
                            className="primary-button"
                            style={{ padding: '0.28rem 0.75rem', fontSize: '0.76rem' }}
                          >
                            {savingFeedback ? 'Saving...' : 'Save Feedback'}
                          </button>
                        </div>
                      </div>
                    </form>
                  ) : null}

                  <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginTop: '0.4rem', fontSize: '0.76rem', color: '#64748b' }}>
                    {task.client_name ? <span>Client: <strong>{task.client_name}</strong></span> : null}
                    {task.client_phone ? <span>📞 {task.client_phone}</span> : null}
                    <span>Synced: {fmtDate(task.created_at)}</span>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.4rem' }}>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => (feedbackTaskId === task.id ? setFeedbackTaskId(null) : openFeedbackEditor(task))}
                      style={{ padding: '0.25rem 0.6rem', fontSize: '0.74rem', color: '#1d4ed8' }}
                    >
                      <MessageSquarePlus size={13} />
                      {task.feedback ? 'Edit Feedback' : 'Add Feedback'}
                    </button>
                    {task.source_type === 'call' && task.source_id ? (
                      <Link
                        className="ghost-button"
                        to={`/calls/${task.source_id}`}
                        style={{ padding: '0.25rem 0.55rem', fontSize: '0.74rem', textDecoration: 'none' }}
                      >
                        Call <ArrowUpRight size={12} />
                      </Link>
                    ) : null}
                    {task.lead_id ? (
                      <Link
                        className="primary-button"
                        to={`/leads/${task.lead_id}`}
                        style={{ padding: '0.25rem 0.6rem', fontSize: '0.74rem', textDecoration: 'none' }}
                      >
                        Lead 360 <ArrowUpRight size={12} />
                      </Link>
                    ) : null}
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => handleDeleteTask(task)}
                      title="Delete task"
                      style={{ padding: '0.25rem 0.45rem', fontSize: '0.74rem', color: '#ef4444' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <PaginationBar
          page={tasksPager.page}
          pageSize={tasksPager.pageSize}
          totalItems={tasksPager.totalItems}
          totalPages={tasksPager.totalPages}
          onPageChange={tasksPager.setPage}
          onPageSizeChange={tasksPager.setPageSize}
        />
      </section>
    </section>
  );
}

