import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ClientIntelCard from './ClientIntelCard.jsx';
import { PaginationBar, usePagination } from './PaginationBar.jsx';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';

const panelStyle = {
  background: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: '16px',
  padding: '1.35rem 1.5rem',
  boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
};

export default function ClientIntelPage() {
  const [intelList, setIntelList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Filters for client profiles
  const [search, setSearch] = useState('');
  const [execFilter, setExecFilter] = useState('all');
  const [pageLimit, setPageLimit] = useState(20);

  // Follow-ups & Timeline State
  const [followupsData, setFollowupsData] = useState({ grouped: {}, counts: {}, all: [] });
  const [loadingFollowups, setLoadingFollowups] = useState(false);
  const [followupFilterExec, setFollowupFilterExec] = useState('');
  const [topView, setTopView] = useState('followups'); // 'followups' | 'calendar'
  const [calendarSummary, setCalendarSummary] = useState({});
  const [updatingFollowupId, setUpdatingFollowupId] = useState(null);
  const [reschedulingId, setReschedulingId] = useState(null);
  const [rescheduleDate, setRescheduleDate] = useState('');

  // Real-data Pre-pitch company lookup
  const [lookupQuery, setLookupQuery] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [showCandidatePicker, setShowCandidatePicker] = useState(false);
  const [searchingCandidates, setSearchingCandidates] = useState(false);
  const [loadingDossier, setLoadingDossier] = useState(false);
  const [selectedCandidate, setSelectedCandidate] = useState(null);
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [recentSearches, setRecentSearches] = useState([]);
  const [syncingZohoId, setSyncingZohoId] = useState(null);
  const [syncingCalls, setSyncingCalls] = useState(false);
  const [enrichingWebId, setEnrichingWebId] = useState(null);
  const [searchingWeb, setSearchingWeb] = useState(false);
  const [bulkStatus, setBulkStatus] = useState(null);
  const [bulkBatchSize, setBulkBatchSize] = useState(50);
  const [startingBulk, setStartingBulk] = useState(false);

  const loadFollowups = useCallback(async () => {
    setLoadingFollowups(true);
    try {
      const url = followupFilterExec
        ? `${API_BASE}/api/training/intel/upcoming-followups?assignedTo=${encodeURIComponent(followupFilterExec)}`
        : `${API_BASE}/api/training/intel/upcoming-followups`;
      const res = await fetch(url);
      const json = await res.json();
      if (json.success && json.data) {
        setFollowupsData(json.data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingFollowups(false);
    }
  }, [followupFilterExec]);

  const loadCalendarSummary = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/calendar-summary`);
      const json = await res.json();
      if (json.success && json.data) {
        setCalendarSummary(json.data);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadBulkStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/enrich-web/bulk/status`);
      const json = await res.json();
      if (json.success && json.data) {
        setBulkStatus(json.data);
        return json.data;
      }
    } catch {
      // ignore
    }
    return null;
  }, []);

  async function handleStartBulkEnrich() {
    try {
      setStartingBulk(true);
      setBanner('');
      const res = await fetch(`${API_BASE}/api/training/intel/enrich-web/bulk/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: bulkBatchSize }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'Failed to start bulk enrichment');
      }
      setBulkStatus(json.data);
      if (json.data?.targetCount === 0) {
        setBanner('All named companies are already enriched with Web & EPR data!');
      }
    } catch (err) {
      setBanner(`Bulk enrichment error: ${err.message}`);
    } finally {
      setStartingBulk(false);
    }
  }

  async function handleStopBulkEnrich() {
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/enrich-web/bulk/stop`, { method: 'POST' });
      const json = await res.json();
      if (json.success && json.data) {
        setBulkStatus(json.data);
        setBanner('Stopping bulk enrichment after current company...');
      }
    } catch {
      // ignore
    }
  }

  async function handleEnrichWeb(intelId) {
    try {
      setEnrichingWebId(intelId);
      setBanner('');
      const res = await fetch(`${API_BASE}/api/training/intel/${encodeURIComponent(intelId)}/enrich-web`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'Web enrichment failed');
      }
      if (json.data) {
        setIntelList((prev) => prev.map((item) => (item.id === intelId ? { ...item, ...json.data } : item)));
        const cat = json.data.epr_profile?.plastic_category || json.data.epr_profile?.waste_stream || 'Updated';
        setBanner(
          json.cached
            ? `Loaded cached Web & EPR profile for ${json.data.company_name || 'company'} (${cat}).`
            : `Enriched ${json.data.company_name || 'company'} from Web + Website (${cat}).`,
        );
      }
    } catch (err) {
      setBanner(`Web enrichment error: ${err.message}`);
    } finally {
      setEnrichingWebId(null);
    }
  }

  async function handleQuickWebLookup() {
    const q = lookupQuery.trim();
    if (!q) return;
    try {
      setSearchingWeb(true);
      setLookupError('');
      setLookupResult(null);
      setShowCandidatePicker(false);
      const res = await fetch(`${API_BASE}/api/training/intel/lookup-web`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.message || 'Web lookup failed');
      }
      setLookupResult(json.data);
    } catch (err) {
      setLookupError(err.message || 'Web lookup failed');
    } finally {
      setSearchingWeb(false);
    }
  }

  const handleSyncCalls = async () => {
    setSyncingCalls(true);
    setLookupError('');
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/sync-calls`, { method: 'POST' });
      const json = await res.json();
      if (json.success) {
        setBanner(`Successfully processed ${json.count || 0} calls with verified transcript facts.`);
        loadIntel({ silent: false });
        loadFollowups();
        loadCalendarSummary();
      } else {
        setError(json.message || 'Failed to sync calls');
      }
    } catch (err) {
      setError(err.message || 'Network error syncing calls');
    } finally {
      setSyncingCalls(false);
    }
  };

  const loadIntel = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true);
      const res = await fetch(`${API_BASE}/api/training/intel?limit=3500`);
      const json = await res.json();
      if (json.success) {
        setIntelList(json.data || []);
        setError('');
      } else {
        setError(json.message || 'Failed to load Client Intel');
      }
    } catch (err) {
      setError(err.message || 'Network error fetching Client Intel');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBulkStatus();
  }, [loadBulkStatus]);

  useEffect(() => {
    if (!bulkStatus?.running) return undefined;
    const timer = setInterval(async () => {
      const latest = await loadBulkStatus();
      if (latest && !latest.running) {
        setBanner(
          `Bulk Web & EPR enrichment complete! Enriched ${latest.succeeded || 0} unique companies (${latest.rowsUpdated || 0} client cards updated).`,
        );
        loadIntel({ silent: true });
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [bulkStatus?.running, loadBulkStatus, loadIntel]);

  const loadRecentSearches = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/recent-searches`);
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setRecentSearches(json.data);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadIntel();
    loadFollowups();
    loadCalendarSummary();
    loadRecentSearches();

    let es = null;
    let sseTimer = null;
    try {
      es = new EventSource(`${API_BASE}/api/events`);
      es.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (
            payload.type === 'client.intel_extracted' ||
            payload.type === 'client.intel_updated' ||
            payload.type === 'call.completed'
          ) {
            clearTimeout(sseTimer);
            sseTimer = setTimeout(() => {
              loadIntel({ silent: true });
            }, 3000);
          }
        } catch {}
      };
    } catch {}

    return () => {
      clearTimeout(sseTimer);
      if (es) es.close();
    };
  }, [loadIntel, loadFollowups, loadCalendarSummary, loadRecentSearches]);

  async function handleMarkFollowupDone(followupId) {
    try {
      setUpdatingFollowupId(followupId);
      await fetch(`${API_BASE}/api/training/intel/followups/${encodeURIComponent(followupId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done' }),
      });
      loadFollowups();
    } catch {
      // ignore
    } finally {
      setUpdatingFollowupId(null);
    }
  }

  async function handleRescheduleFollowup(followupId) {
    if (!rescheduleDate) return;
    try {
      setUpdatingFollowupId(followupId);
      await fetch(`${API_BASE}/api/training/intel/followups/${encodeURIComponent(followupId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          due_at: new Date(rescheduleDate).toISOString(),
          status: 'rescheduled',
          date_confidence: 'explicit',
        }),
      });
      setReschedulingId(null);
      setRescheduleDate('');
      loadFollowups();
    } catch {
      // ignore
    } finally {
      setUpdatingFollowupId(null);
    }
  }

  // Search candidate entities via MCA Provider
  async function handleSearchCandidates(e) {
    if (e) e.preventDefault();
    const q = lookupQuery.trim();
    if (!q) return;

    setSearchingCandidates(true);
    setLookupError('');
    setCandidates([]);
    setShowCandidatePicker(false);
    setLookupResult(null);

    try {
      const res = await fetch(`${API_BASE}/api/training/intel/search-companies?q=${encodeURIComponent(q)}`);
      const json = await res.json();

      if (!json.success) {
        setLookupError(json.message || 'Data provider unavailable, try again');
        return;
      }

      const list = Array.isArray(json.data) ? json.data : [];
      if (list.length === 0) {
        setLookupError(`No registered corporate entity found for "${q}"`);
        return;
      }

      const exactMatch = list.length === 1 && list[0].name.toLowerCase() === q.toLowerCase();
      if (exactMatch && list[0].cin) {
        fetchCompanyDossier(list[0]);
      } else {
        setCandidates(list);
        setShowCandidatePicker(true);
      }
    } catch (err) {
      setLookupError(err.message || 'Data provider unavailable, try again');
    } finally {
      setSearchingCandidates(false);
    }
  }

  // Fetch Unified Dossier for selected candidate CIN
  async function fetchCompanyDossier(candidate) {
    if (!candidate?.cin) return;
    setSelectedCandidate(candidate);
    setLoadingDossier(true);
    setLookupError('');
    setShowCandidatePicker(false);

    try {
      const res = await fetch(`${API_BASE}/api/training/intel/company/${encodeURIComponent(candidate.cin)}/dossier?q=${encodeURIComponent(candidate.name || lookupQuery)}`);
      const json = await res.json();

      if (json.success && json.data) {
        setLookupResult(json.data);
        loadRecentSearches();
      } else {
        setLookupError(json.message || 'Failed to fetch verified dossier');
      }
    } catch (err) {
      setLookupError(err.message || 'Data provider unavailable, try again');
    } finally {
      setLoadingDossier(false);
    }
  }

  async function handleSyncZoho(id) {
    try {
      setSyncingZohoId(id);
      const res = await fetch(`${API_BASE}/api/training/intel/${id}/sync-zoho`, {
        method: 'POST',
      });
      const json = await res.json();
      if (json.success) {
        setBanner(`✅ Successfully synced ${json.data.company_name} to Zoho CRM Accounts & Lead 360!`);
        setIntelList((prev) => prev.map((item) => (item.id === id ? json.data : item)));
        loadIntel({ silent: true });
      } else {
        setError(json.message || 'Zoho sync failed');
      }
    } catch (err) {
      setError(err.message || 'Zoho sync request failed');
    } finally {
      setSyncingZohoId(null);
    }
  }

  // Unique list of executives for filters
  const executiveOptions = useMemo(() => {
    const set = new Set();
    for (const item of intelList) {
      if (item.executive_name) set.add(item.executive_name);
    }
    for (const f of followupsData.all || []) {
      if (f.assigned_to) set.add(f.assigned_to);
      if (f.call_executive_name) set.add(f.call_executive_name);
    }
    return Array.from(set).filter(Boolean);
  }, [intelList, followupsData.all]);

  const filteredIntel = useMemo(() => {
    return intelList.filter((item) => {
      if (search) {
        const q = search.toLowerCase();
        const matchesCompany = item.company_name?.toLowerCase().includes(q);
        const matchesContact = item.contact_name?.toLowerCase().includes(q);
        const matchesLocation = item.location?.toLowerCase().includes(q);
        const matchesPhone =
          String(item.contact_phone || '').toLowerCase().includes(q) ||
          String(item.company_phone || '').toLowerCase().includes(q);
        if (!matchesCompany && !matchesContact && !matchesLocation && !matchesPhone) return false;
      }
      if (execFilter !== 'all') {
        if (item.executive_name !== execFilter) return false;
      }
      return true;
    });
  }, [intelList, search, execFilter]);

  const stats = useMemo(() => {
    let synced = 0;
    for (const item of intelList) {
      if (item.synced_to_zoho) synced += 1;
    }
    return { total: intelList.length, synced };
  }, [intelList]);

  const intelPager = usePagination(filteredIntel, 10);
  const unconfirmedPager = usePagination(followupsData.grouped?.unconfirmed || [], 6);

  const counts = followupsData.counts || {};

  // Calendar days grid computation (current month)
  const calendarDays = useMemo(() => {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstDayIndex = new Date(year, month, 1).getDay(); // 0 is Sun

    const days = [];
    for (let i = 0; i < firstDayIndex; i++) {
      days.push(null);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const entry = calendarSummary[dateKey] || { calls: 0, followups: 0 };
      days.push({ dayNumber: d, dateKey, calls: entry.calls, followups: entry.followups });
    }
    return days;
  }, [calendarSummary]);

  return (
    <section className="page-stack" style={{ gap: '1.25rem' }}>
      {/* Header Banner */}
      <section style={panelStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <div className="eyebrow" style={{ color: '#2563eb', marginBottom: '0.25rem' }}>Client 360° Intelligence</div>
            <h3 style={{ margin: '0 0 0.35rem 0', fontSize: '1.4rem', color: '#0f172a' }}>
              🏢 Client Details Hub & Timeline
            </h3>
            <p style={{ margin: 0, color: '#475569', fontSize: '0.9rem', maxWidth: '780px' }}>
              Real audited corporate data from MCA paired with verbatim call speech timeline and upcoming follow-ups dialed by BD executives. Zero mock data.
            </p>
          </div>

          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="secondary-button"
              onClick={handleSyncCalls}
              disabled={syncingCalls}
              style={{ fontSize: '0.82rem', padding: '0.4rem 0.85rem', background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', cursor: 'pointer' }}
            >
              {syncingCalls ? '⚡ Processing Calls...' : '⚡ Sync Real Calls'}
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={() => {
                loadIntel({ silent: false });
                loadFollowups();
                loadCalendarSummary();
              }}
              style={{ fontSize: '0.82rem', padding: '0.4rem 0.85rem' }}
            >
              ↻ Refresh
            </button>
          </div>
        </div>

        {/* Stats Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', marginTop: '1.2rem' }}>
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.75rem 0.95rem' }}>
            <span style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: 600 }}>Total Clients Dialed</span>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#0f172a', marginTop: '0.1rem' }}>{stats.total}</div>
          </div>
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '12px', padding: '0.75rem 0.95rem' }}>
            <span style={{ fontSize: '0.74rem', color: '#1d4ed8', fontWeight: 600 }}>⏰ Upcoming (Today + Week)</span>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#1d4ed8', marginTop: '0.1rem' }}>
              {(counts.today || 0) + (counts.tomorrow || 0) + (counts.this_week || 0)}
            </div>
          </div>
          <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '0.75rem 0.95rem' }}>
            <span style={{ fontSize: '0.74rem', color: '#166534', fontWeight: 600 }}>✅ Synced to Zoho CRM</span>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#15803d', marginTop: '0.1rem' }}>{stats.synced}</div>
          </div>
        </div>

        {/* Bulk Web & EPR Enrichment Control Bar */}
        <div
          style={{
            marginTop: '1rem',
            padding: '0.85rem 1rem',
            borderRadius: '12px',
            background: '#f0f9ff',
            border: '1px solid #bae6fd',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div>
              <strong style={{ fontSize: '0.88rem', color: '#0c4a6e' }}>
                🌐 Bulk Web &amp; EPR Enrichment (Smart Deduplicated)
              </strong>
              <div style={{ fontSize: '0.78rem', color: '#0369a1', marginTop: '0.12rem' }}>
                {bulkStatus?.stats
                  ? `${bulkStatus.stats.enriched_unique_named} of ${bulkStatus.stats.total_unique_named} unique named companies enriched · ${bulkStatus.stats.remaining_unique_named} remaining`
                  : 'Enriches unique named companies once and applies to all matching client cards.'}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
              <select
                value={bulkBatchSize}
                disabled={Boolean(bulkStatus?.running)}
                onChange={(e) => setBulkBatchSize(Number(e.target.value))}
                style={{ padding: '0.35rem 0.6rem', borderRadius: '8px', border: '1px solid #7dd3fc', fontSize: '0.8rem', background: '#ffffff', color: '#0c4a6e', fontWeight: 600 }}
              >
                <option value={25}>Batch: 25 companies</option>
                <option value={50}>Batch: 50 companies</option>
                <option value={100}>Batch: 100 companies</option>
                <option value={500}>All Remaining ({bulkStatus?.stats?.remaining_unique_named ?? 500})</option>
              </select>

              {bulkStatus?.running ? (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={handleStopBulkEnrich}
                  style={{ padding: '0.38rem 0.85rem', fontSize: '0.8rem', color: '#b91c1c', borderColor: '#fecaca', background: '#fef2f2', fontWeight: 700 }}
                >
                  ⏹ Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="primary-button"
                  disabled={startingBulk || bulkStatus?.stats?.remaining_unique_named === 0}
                  onClick={handleStartBulkEnrich}
                  style={{ padding: '0.38rem 0.9rem', fontSize: '0.8rem' }}
                >
                  {startingBulk ? 'Starting...' : '⚡ Bulk Enrich Web & EPR'}
                </button>
              )}
            </div>
          </div>

          {bulkStatus?.running ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.76rem', color: '#0c4a6e', fontWeight: 600 }}>
                <span>
                  ⏳ Enriching: <strong>{bulkStatus.currentCompany || 'Starting...'}</strong>
                </span>
                <span>
                  {bulkStatus.processed} / {bulkStatus.targetCount} ({bulkStatus.targetCount ? Math.round((bulkStatus.processed / bulkStatus.targetCount) * 100) : 0}%) · {bulkStatus.rowsUpdated} cards updated
                </span>
              </div>
              <div style={{ height: '7px', background: '#e0f2fe', borderRadius: '999px', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${bulkStatus.targetCount ? Math.min(Math.round((bulkStatus.processed / bulkStatus.targetCount) * 100), 100) : 0}%`,
                    height: '100%',
                    background: '#0284c7',
                    transition: 'width 0.3s ease',
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>

        {banner ? (
          <div style={{ marginTop: '1rem', padding: '0.7rem 1rem', borderRadius: '10px', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0', fontSize: '0.88rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{banner}</span>
            <button type="button" onClick={() => setBanner('')} style={{ background: 'none', border: 'none', color: '#065f46', cursor: 'pointer', fontWeight: 700 }}>✕</button>
          </div>
        ) : null}
        {error ? <div className="status-card error" style={{ marginTop: '0.85rem' }}>{error}</div> : null}
      </section>

      {/* PRE-PITCH REAL COMPANY SEARCH */}
      <section style={{ ...panelStyle, display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: '1.2rem' }}>🔍</span>
          <div>
            <strong style={{ fontSize: '0.98rem', color: '#0f172a' }}>Pre-Pitch Company Intelligence (Section A Search)</strong>
            <p style={{ margin: '0.15rem 0 0 0', fontSize: '0.82rem', color: '#64748b' }}>
              Search target company by registered legal name. Select candidate entity to load official MCA filings and financial statements. Zero mock data.
            </p>
          </div>
          <span style={{ marginLeft: 'auto', fontSize: '0.74rem', background: '#dcfce7', color: '#166534', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: '6px' }}>
            Official MCA Pipeline
          </span>
        </div>

        <form onSubmit={handleSearchCandidates} style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <input
            type="text"
            placeholder="Enter company legal name to search MCA registry..."
            value={lookupQuery}
            onChange={(e) => setLookupQuery(e.target.value)}
            style={{ flex: 1, minWidth: '280px', padding: '0.6rem 0.9rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.9rem' }}
          />
          <button
            type="submit"
            className="primary-button"
            disabled={searchingCandidates || searchingWeb || !lookupQuery.trim()}
            style={{ padding: '0.6rem 1.25rem', fontSize: '0.88rem' }}
          >
            {searchingCandidates ? 'Searching MCA...' : '🔍 Search MCA Candidates'}
          </button>
          <button
            type="button"
            className="ghost-button"
            disabled={searchingWeb || searchingCandidates || !lookupQuery.trim()}
            onClick={handleQuickWebLookup}
            style={{
              padding: '0.6rem 1.15rem',
              fontSize: '0.88rem',
              background: '#f0f9ff',
              borderColor: '#7dd3fc',
              color: '#0369a1',
              fontWeight: 700,
            }}
          >
            {searchingWeb ? '⏳ Enriching Web & EPR...' : '🌐 Quick Web & EPR Lookup'}
          </button>
        </form>

        {recentSearches && recentSearches.length > 0 ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap', fontSize: '0.78rem', color: '#64748b' }}>
            <span>Recent Searches:</span>
            {recentSearches.map((item) => (
              <button
                key={item.cin || item.name}
                type="button"
                onClick={() => {
                  setLookupQuery(item.name);
                  if (item.cin) {
                    fetchCompanyDossier({ cin: item.cin, name: item.name });
                  } else {
                    handleSearchCandidates();
                  }
                }}
                style={{
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  borderRadius: '999px',
                  padding: '0.2rem 0.65rem',
                  cursor: 'pointer',
                  fontSize: '0.76rem',
                  color: '#334155',
                }}
              >
                {item.name}
              </button>
            ))}
          </div>
        ) : null}

        {showCandidatePicker && candidates.length > 0 ? (
          <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '1rem', marginTop: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <div>
                <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>
                  Select MCA Registered Entity ({candidates.length} match{candidates.length > 1 ? 'es' : ''})
                </strong>
                <span style={{ display: 'block', fontSize: '0.74rem', color: '#64748b' }}>
                  Please select the exact legal entity to load its audited financial dossier.
                </span>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={() => setShowCandidatePicker(false)}
                style={{ fontSize: '0.74rem', padding: '0.15rem 0.45rem' }}
              >
                ✕ Cancel
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {candidates.map((cand) => (
                <div
                  key={cand.cin}
                  style={{
                    background: '#ffffff',
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '0.75rem 1rem',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                  }}
                >
                  <div>
                    <strong style={{ fontSize: '0.9rem', color: '#1e293b' }}>{cand.name}</strong>
                    <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '0.15rem', display: 'flex', gap: '0.8rem', flexWrap: 'wrap' }}>
                      <span>CIN: <strong>{cand.cin}</strong></span>
                      {cand.state ? <span>State: {cand.state}</span> : null}
                      {cand.status ? (
                        <span style={{ color: cand.status.toLowerCase().includes('active') ? '#15803d' : '#b91c1c', fontWeight: 600 }}>
                          Status: {cand.status}
                        </span>
                      ) : null}
                      {cand.incorporation_date ? <span>Inc: {cand.incorporation_date}</span> : null}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="primary-button"
                    disabled={loadingDossier}
                    onClick={() => fetchCompanyDossier(cand)}
                    style={{ fontSize: '0.78rem', padding: '0.35rem 0.8rem' }}
                  >
                    Select Entity & Load Dossier →
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {loadingDossier ? (
          <div style={{ padding: '1.5rem', textAlign: 'center', color: '#2563eb', fontSize: '0.88rem', background: '#eff6ff', borderRadius: '10px' }}>
            ⏳ Fetching official MCA master data, balance sheet filings & website contact info for <strong>{selectedCandidate?.name || lookupQuery}</strong>...
          </div>
        ) : null}

        {lookupError ? (
          <div style={{ padding: '0.75rem 1rem', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', color: '#991b1b', fontSize: '0.84rem' }}>
            ⚠️ {lookupError}
          </div>
        ) : null}

        {lookupResult ? (
          <div style={{ marginTop: '0.6rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
              <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#15803d' }}>
                🎯 Unified Pre-Pitch Dossier (Zero Mock Data)
              </span>
              <button
                type="button"
                className="ghost-button"
                onClick={() => setLookupResult(null)}
                style={{ fontSize: '0.74rem', padding: '0.15rem 0.45rem' }}
              >
                ✕ Close
              </button>
            </div>
            <ClientIntelCard intel={lookupResult} />
          </div>
        ) : null}
      </section>

      {/* EXTRACTED CLIENT INTEL LIST */}
      <section style={{ ...panelStyle, display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h4 style={{ margin: 0, fontSize: '1.15rem', color: '#0f172a' }}>
              📞 Clients Dialed by BD Executives
            </h4>
            <span style={{ fontSize: '0.82rem', color: '#64748b' }}>
              Page <strong>{intelPager.page}</strong> of <strong>{intelPager.totalPages}</strong> · {filteredIntel.length} verified prospect profiles
            </span>
          </div>

          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {/* Search */}
            <input
              type="text"
              placeholder="Search company, contact, city, phone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ padding: '0.45rem 0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem', width: '220px' }}
            />

            {/* BD Executive Filter */}
            {executiveOptions.length > 0 ? (
              <select
                value={execFilter}
                onChange={(e) => setExecFilter(e.target.value)}
                style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.82rem', color: '#334155' }}
              >
                <option value="all">All Executives</option>
                {executiveOptions.map((ex) => (
                  <option key={ex} value={ex}>{ex}</option>
                ))}
              </select>
            ) : null}

            {/* Export History CSV */}
            <a
              href={`${API_BASE}/api/training/intel/export-csv?type=calls`}
              download="client_intel_calls.csv"
              style={{
                textDecoration: 'none',
                fontSize: '0.8rem',
                padding: '0.45rem 0.75rem',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                background: '#f8fafc',
                color: '#334155',
                fontWeight: 600,
              }}
            >
              📥 Export History CSV
            </a>
          </div>
        </div>

        {loading ? <div className="status-card">Loading client intel data...</div> : null}

        {!loading && filteredIntel.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            {intelPager.pageItems.map((intel) => (
              <ClientIntelCard
                key={intel.id}
                intel={intel}
                onSyncZoho={handleSyncZoho}
                syncing={syncingZohoId === intel.id}
                onEnrichWeb={handleEnrichWeb}
                enrichingWeb={enrichingWebId === intel.id}
              />
            ))}

            <PaginationBar
              page={intelPager.page}
              pageSize={intelPager.pageSize}
              totalItems={intelPager.totalItems}
              totalPages={intelPager.totalPages}
              onPageChange={intelPager.setPage}
              onPageSizeChange={intelPager.setPageSize}
              pageSizeOptions={[10, 20, 50]}
            />
          </div>
        ) : !loading ? (
          <div className="status-card muted" style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
            <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>🏢</div>
            <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '1rem' }}>No Client Intel Found</div>
            <p style={{ margin: '0.4rem auto 0 auto', maxWidth: '500px', fontSize: '0.85rem', color: '#64748b' }}>
              When BD executives complete calls with prospect clients, the system automatically analyzes speech transcripts and pairs them with official MCA balance sheets.
            </p>
          </div>
        ) : null}
      </section>
    </section>
  );

  function renderFollowupCard(f, isOverdue) {
    const formattedDue = f.due_at
      ? new Date(f.due_at).toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : 'Date not confirmed';

    return (
      <div
        key={f.id}
        style={{
          background: isOverdue ? '#ffffff' : '#f8fafc',
          border: `1px solid ${isOverdue ? '#fca5a5' : '#e2e8f0'}`,
          borderRadius: '10px',
          padding: '0.8rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.45rem',
          boxShadow: isOverdue ? '0 2px 4px rgba(239, 68, 68, 0.08)' : 'none',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.4rem' }}>
          <div>
            <strong style={{ fontSize: '0.88rem', color: '#0f172a', display: 'block' }}>
              {f.company_name || 'Prospect Client'}
            </strong>
            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
              {f.contact_name ? `${f.contact_name} · ` : ''}{f.contact_phone || f.company_phone || 'No phone'}
            </span>
          </div>

          <span
            style={{
              fontSize: '0.65rem',
              fontWeight: 700,
              padding: '0.1rem 0.4rem',
              borderRadius: '4px',
              background: isOverdue ? '#fee2e2' : f.status === 'done' ? '#dcfce7' : '#eff6ff',
              color: isOverdue ? '#991b1b' : f.status === 'done' ? '#15803d' : '#1d4ed8',
            }}
          >
            {f.status === 'done' ? 'DONE' : isOverdue ? 'OVERDUE' : 'PENDING'}
          </span>
        </div>

        <div style={{ fontSize: '0.82rem', color: '#1e293b', fontWeight: 600 }}>
          {f.action}
        </div>

        {f.original_quote ? (
          <div style={{ fontSize: '0.72rem', fontStyle: 'italic', color: '#64748b', background: '#f1f5f9', padding: '0.25rem 0.45rem', borderRadius: '4px' }}>
            "{f.original_quote}"
          </div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem', fontSize: '0.74rem', color: '#64748b', marginTop: '0.2rem' }}>
          <span>Due: <strong style={{ color: isOverdue ? '#dc2626' : '#0f172a' }}>{formattedDue}</strong></span>
          {f.call_time ? (
            <span>Call: <strong>{new Date(f.call_time).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</strong></span>
          ) : null}
          <span>By: <strong>{f.assigned_to || f.call_executive_name || 'BD'}</strong></span>
        </div>

        {/* Action buttons */}
        {f.status !== 'done' ? (
          <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.3rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={updatingFollowupId === f.id}
              onClick={() => handleMarkFollowupDone(f.id)}
              style={{
                fontSize: '0.72rem',
                padding: '0.2rem 0.55rem',
                background: '#16a34a',
                color: '#fff',
                border: 'none',
                borderRadius: '4px',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              ✓ Mark Done
            </button>

            {reschedulingId === f.id ? (
              <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                <input
                  type="datetime-local"
                  value={rescheduleDate}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  style={{ padding: '0.15rem 0.35rem', fontSize: '0.7rem', borderRadius: '4px', border: '1px solid #cbd5e1' }}
                />
                <button
                  type="button"
                  onClick={() => handleRescheduleFollowup(f.id)}
                  style={{ padding: '0.15rem 0.45rem', fontSize: '0.7rem', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setReschedulingId(null)}
                  style={{ padding: '0.15rem 0.35rem', fontSize: '0.7rem', background: '#e2e8f0', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                  ✕
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setReschedulingId(f.id);
                  setRescheduleDate(f.due_at ? f.due_at.slice(0, 16) : '');
                }}
                className="ghost-button"
                style={{ fontSize: '0.72rem', padding: '0.15rem 0.45rem' }}
              >
                🗓️ Reschedule
              </button>
            )}
          </div>
        ) : null}
      </div>
    );
  }
}
