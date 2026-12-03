import React, { useCallback, useEffect, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4200';

function SourcePill({ source, derivedBy, confidence }) {
  if (!source) return null;
  let label = source;
  let bg = '#f1f5f9';
  let color = '#475569';
  let border = '#cbd5e1';

  if (source === 'mca') {
    label = 'MCA';
    bg = '#dcfce7';
    color = '#15803d';
    border = '#bbf7d0';
  } else if (source === 'financial_filing') {
    label = 'Filing';
    bg = '#dbeafe';
    color = '#1d4ed8';
    border = '#bfdbfe';
  } else if (source === 'company_website') {
    label = 'Website';
    bg = '#fef3c7';
    color = '#92400e';
    border = '#fde68a';
  } else if (source === 'ai_summary' || derivedBy === 'ai') {
    label = 'AI-derived';
    bg = '#f3e8ff';
    color = '#7e22ce';
    border = '#e9d5ff';
  } else if (source === 'call_ai' || source === 'call_transcript' || source === 'gemini_ai') {
    label = 'Call Evidence';
    bg = '#ecfdf5';
    color = '#047857';
    border = '#a7f3d0';
  } else if (source === 'human_verified') {
    label = 'Verified by BD';
    bg = '#e0e7ff';
    color = '#3730a3';
    border = '#c7d2fe';
  }

  return (
    <span
      title={`Source: ${source}${confidence ? ` (${Math.round(confidence * 100)}% confidence)` : ''}`}
      style={{
        fontSize: '0.65rem',
        fontWeight: 700,
        padding: '0.1rem 0.35rem',
        borderRadius: '4px',
        background: bg,
        color: color,
        border: `1px solid ${border}`,
        marginLeft: '0.35rem',
        display: 'inline-flex',
        alignItems: 'center',
        verticalAlign: 'middle',
      }}
    >
      [{label}]
    </span>
  );
}

function FieldDisplay({ label, field, fallback = 'Not available', isLink = false, onShowEvidence = null }) {
  const val = field && typeof field === 'object' && 'value' in field ? field.value : field;
  const source = field?.source;
  const derivedBy = field?.derived_by;
  const confidence = field?.confidence;
  const evidence = field?.evidence;
  const timestamp = field?.timestamp;
  const needsReview = Boolean(field?.needs_review);

  const hasValue = val !== null && val !== undefined && val !== '';

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.15rem' }}>
        <span style={{ color: '#64748b', fontSize: '0.73rem' }}>{label}</span>
        {needsReview ? (
          <span
            style={{
              fontSize: '0.62rem',
              fontWeight: 700,
              padding: '0.05rem 0.35rem',
              borderRadius: '4px',
              background: '#ffedd5',
              color: '#c2410c',
              border: '1px solid #fdba74',
            }}
          >
            ⚠️ Needs review
          </span>
        ) : null}
      </div>

      {hasValue ? (
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.25rem' }}>
          {isLink ? (
            <a
              href={String(val).startsWith('http') ? val : `https://${val}`}
              target="_blank"
              rel="noreferrer"
              style={{ color: '#2563eb', textDecoration: 'none', wordBreak: 'break-all', fontSize: '0.84rem' }}
            >
              {val}
            </a>
          ) : (
            <strong style={{ color: '#0f172a', fontSize: '0.84rem' }}>{val}</strong>
          )}

          <SourcePill source={source} derivedBy={derivedBy} confidence={confidence} />

          {evidence && onShowEvidence ? (
            <button
              type="button"
              onClick={() => onShowEvidence({ label, value: val, evidence, timestamp, confidence, needsReview, source })}
              title="Click to view verbatim transcript evidence quote"
              style={{
                background: '#f1f5f9',
                border: '1px solid #cbd5e1',
                borderRadius: '4px',
                padding: '0.1rem 0.35rem',
                fontSize: '0.66rem',
                color: '#334155',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.2rem',
              }}
            >
              💬 {timestamp ? timestamp : 'Quote'}
            </button>
          ) : null}
        </div>
      ) : (
        <span style={{ color: '#94a3b8', fontStyle: 'italic', fontSize: '0.8rem' }}>{fallback}</span>
      )}
    </div>
  );
}

function tempBadge(temp = '') {
  if (!temp) return null;
  const t = String(temp).toLowerCase();
  if (t === 'hot') {
    return { bg: '#fee2e2', text: '#991b1b', border: '#fca5a5', icon: '🔥', label: 'HOT' };
  }
  if (t === 'warm') {
    return { bg: '#fef3c7', text: '#92400e', border: '#fcd34d', icon: '☀️', label: 'WARM' };
  }
  if (t === 'cold') {
    return { bg: '#e0f2fe', text: '#075985', border: '#bae6fd', icon: '❄️', label: 'COLD' };
  }
  return null;
}

export default function ClientIntelCard({
  intel,
  onSyncZoho,
  syncing = false,
  onEnrichWeb = null,
  enrichingWeb = false,
  callId = null,
  onFieldUpdated = null,
}) {
  const [copied, setCopied] = useState(false);
  const [activeEvidence, setActiveEvidence] = useState(null);
  const [editValue, setEditValue] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [patching, setPatching] = useState(false);

  // Tabs: 'overview' | 'history' | 'upcoming' | 'notes'
  const [activeTab, setActiveTab] = useState('overview');
  const [timelineData, setTimelineData] = useState(null);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [sortOrder, setSortOrder] = useState('DESC');
  const [historyFilter, setHistoryFilter] = useState('all');
  const [newNote, setNewNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [reschedulingId, setReschedulingId] = useState(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [updatingFollowup, setUpdatingFollowup] = useState(false);

  const loadTimeline = useCallback(async () => {
    if (!intel?.id) return;
    setLoadingTimeline(true);
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/${encodeURIComponent(intel.id)}/timeline?sort=${sortOrder.toLowerCase()}`);
      const json = await res.json();
      if (json.success && json.data) {
        setTimelineData(json.data);
      }
    } catch {
      // ignore
    } finally {
      setLoadingTimeline(false);
    }
  }, [intel?.id, sortOrder]);

  useEffect(() => {
    if (activeTab !== 'overview' && !timelineData) {
      loadTimeline();
    }
  }, [activeTab, timelineData, loadTimeline]);

  if (!intel) {
    return (
      <div style={{ padding: '1rem', background: '#f8fafc', borderRadius: '12px', border: '1px dashed #cbd5e1', fontSize: '0.85rem', color: '#64748b', textAlign: 'center' }}>
        No Client Intel available. Search a company above or dial a client to generate verified intelligence.
      </div>
    );
  }

  const isUnified = Boolean(intel.section_a);
  const secA = isUnified ? intel.section_a : intel;
  const secB = isUnified ? intel.section_b : intel;
  const secC = isUnified ? intel.section_c : intel;

  const getVal = (f) => (f && typeof f === 'object' && 'value' in f ? f.value : f) || null;
  const getSrc = (f) => (f && typeof f === 'object' && 'source' in f ? f.source : null) || '';

  const rawCompanyName = getVal(secA?.company_name);
  const isGenericOrPhone = (name) => !name || /^(enterprise|client enterprise|target enterprise|unnamed company)/i.test(String(name).trim()) || /^\+?\d[\d\s-]{6,16}$/.test(String(name).trim()) || String(name).includes('Enterprise (');
  const companyName = isGenericOrPhone(rawCompanyName) ? null : rawCompanyName;
  const clientPhone = getVal(secB?.phone || secB?.contact_phone || secA?.company_phone);
  const cardTitle = companyName || (clientPhone ? `Call with ${clientPhone}` : 'Client Prospect');

  const cin = getVal(secA?.cin);
  const turnover = getVal(secA?.annual_turnover);
  const turnoverSrc = getSrc(secA?.annual_turnover);
  const companyType = getVal(secA?.company_type);
  const employees = getVal(secA?.employee_count);
  const website = getVal(secA?.website);
  const location = getVal(secA?.registered_address) || getVal(secA?.location) || getVal(secA?.state);
  const tb = secC ? tempBadge(getVal(secC.lead_temperature)) : null;

  function copySummary() {
    const parts = [
      `COMPANY: ${companyName || 'Not available'}${companyType ? ` (${companyType})` : ''} ${cin ? `| CIN: ${cin} [MCA]` : ''}`,
      `Turnover: ${turnover || 'Not available'} ${turnoverSrc ? `[${turnoverSrc}]` : ''}`,
      `Employees: ${employees || 'Not available'} | Location: ${location || 'Not available'}`,
      `Website: ${website || 'Not available'}`,
    ];

    if (secB) {
      const dept = getVal(secB.department || secB.contact_department);
      const headcount = getVal(secB.company_headcount || secA?.employee_count);
      parts.push(`CONTACT: ${getVal(secB.contact_name) || 'Not mentioned in call'} (${getVal(secB.designation) || getVal(secB.contact_designation) || 'Role not stated'}${dept ? ` - ${dept}` : ''}) | Phone: ${getVal(secB.phone) || getVal(secB.contact_phone) || 'Not stated'}${headcount ? ` | Headcount: ${headcount}` : ''}`);
    } else {
      parts.push('CONTACT: No call analysed yet');
    }

    if (secC) {
      parts.push(`REQUIREMENT: ${getVal(secC.client_requirement) || 'Not mentioned in call'} | Problem: ${getVal(secC.main_problem) || 'Not stated'}`);
    } else {
      parts.push('SALES INTEL: No call analysed yet');
    }

    navigator.clipboard.writeText(parts.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleSaveManualEdit() {
    if (!callId || !activeEvidence) return;
    setPatching(true);
    try {
      const fieldKey = activeEvidence.fieldKey || activeEvidence.label.toLowerCase().replace(/\s+/g, '_');
      const res = await fetch(`${API_BASE}/api/calls/${encodeURIComponent(callId)}/fields/${encodeURIComponent(fieldKey)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: editValue }),
      });
      const json = await res.json();
      if (json.success) {
        setIsEditing(false);
        setActiveEvidence(null);
        if (onFieldUpdated) onFieldUpdated();
      }
    } catch {
      // ignore
    } finally {
      setPatching(false);
    }
  }

  async function handleAddNote(e) {
    e.preventDefault();
    if (!newNote.trim() || !intel?.id) return;
    setSavingNote(true);
    try {
      const res = await fetch(`${API_BASE}/api/training/intel/${encodeURIComponent(intel.id)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: newNote, author: 'BD Executive' }),
      });
      const json = await res.json();
      if (json.success) {
        setNewNote('');
        loadTimeline();
      }
    } catch {
      // ignore
    } finally {
      setSavingNote(false);
    }
  }

  async function handleMarkFollowupDone(followupId) {
    try {
      setUpdatingFollowup(true);
      await fetch(`${API_BASE}/api/training/intel/followups/${encodeURIComponent(followupId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done' }),
      });
      loadTimeline();
    } catch {
      // ignore
    } finally {
      setUpdatingFollowup(false);
    }
  }

  async function handleRescheduleFollowup(followupId) {
    if (!rescheduleDate) return;
    try {
      setUpdatingFollowup(true);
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
      loadTimeline();
    } catch {
      // ignore
    } finally {
      setUpdatingFollowup(false);
    }
  }

  // Filter history calls
  const filteredCalls = (timelineData?.calls || []).filter((c) => {
    if (historyFilter === 'all') return true;
    if (!c.created_at) return false;
    const callTime = new Date(c.created_at).getTime();
    const now = Date.now();
    if (historyFilter === 'today') {
      return now - callTime <= 24 * 60 * 60 * 1000;
    }
    if (historyFilter === '7days') {
      return now - callTime <= 7 * 24 * 60 * 60 * 1000;
    }
    if (historyFilter === '30days') {
      return now - callTime <= 30 * 24 * 60 * 60 * 1000;
    }
    return true;
  });

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderRadius: '16px',
        padding: '1.25rem',
        boxShadow: '0 4px 12px rgba(15, 23, 42, 0.05)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.9rem',
        position: 'relative',
      }}
    >
      {/* Header bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', borderBottom: '1px solid #f1f5f9', paddingBottom: '0.8rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '0.2rem 0.6rem', borderRadius: '6px', background: '#e0e7ff', color: '#3730a3', textTransform: 'uppercase' }}>
            Unified Dossier
          </span>
          <strong style={{ fontSize: '1.05rem', color: '#0f172a' }}>{cardTitle}</strong>
          {cin ? (
            <span style={{ fontSize: '0.74rem', color: '#16a34a', background: '#dcfce7', padding: '0.15rem 0.5rem', borderRadius: '6px', fontWeight: 700 }}>
              🛡️ MCA CIN: {cin}
            </span>
          ) : null}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          {onEnrichWeb && intel.id ? (
            <button
              type="button"
              className="ghost-button"
              onClick={() => onEnrichWeb(intel.id)}
              disabled={enrichingWeb}
              style={{
                fontSize: '0.78rem',
                padding: '0.32rem 0.7rem',
                color: '#0369a1',
                borderColor: '#bae6fd',
                background: '#f0f9ff',
              }}
            >
              {enrichingWeb
                ? '⏳ Enriching Web & EPR...'
                : intel.epr_profile
                  ? '🔄 Refresh Web & EPR'
                  : '🌐 Enrich Web & EPR'}
            </button>
          ) : null}

          <button
            type="button"
            className="ghost-button"
            onClick={copySummary}
            style={{ fontSize: '0.78rem', padding: '0.3rem 0.65rem' }}
          >
            {copied ? '✅ Copied' : '📋 Copy Intel'}
          </button>

          {onSyncZoho && intel.id ? (
            <button
              type="button"
              className="primary-button"
              onClick={() => onSyncZoho(intel.id)}
              disabled={syncing || intel.synced_to_zoho}
              style={{
                fontSize: '0.78rem',
                padding: '0.35rem 0.8rem',
                background: intel.synced_to_zoho ? '#16a34a' : '#2563eb',
                borderColor: intel.synced_to_zoho ? '#16a34a' : '#2563eb',
              }}
            >
              {syncing ? 'Syncing...' : intel.synced_to_zoho ? '✅ Synced to Zoho' : '⚡ Push to Zoho CRM'}
            </button>
          ) : null}
        </div>
      </div>

      {/* Tabs Navigation */}
      <div style={{ display: 'flex', gap: '0.4rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.5rem' }}>
        <button
          type="button"
          onClick={() => setActiveTab('overview')}
          style={{
            padding: '0.4rem 0.85rem',
            borderRadius: '8px',
            fontSize: '0.82rem',
            fontWeight: 700,
            border: activeTab === 'overview' ? '1px solid #2563eb' : '1px solid transparent',
            background: activeTab === 'overview' ? '#eff6ff' : 'transparent',
            color: activeTab === 'overview' ? '#1d4ed8' : '#64748b',
            cursor: 'pointer',
          }}
        >
          🏢 360° Overview
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('history');
            loadTimeline();
          }}
          style={{
            padding: '0.4rem 0.85rem',
            borderRadius: '8px',
            fontSize: '0.82rem',
            fontWeight: 700,
            border: activeTab === 'history' ? '1px solid #2563eb' : '1px solid transparent',
            background: activeTab === 'history' ? '#eff6ff' : 'transparent',
            color: activeTab === 'history' ? '#1d4ed8' : '#64748b',
            cursor: 'pointer',
          }}
        >
          📜 Call History ({timelineData?.calls?.length ?? (intel.last_interaction ? '1' : '0')})
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('upcoming');
            loadTimeline();
          }}
          style={{
            padding: '0.4rem 0.85rem',
            borderRadius: '8px',
            fontSize: '0.82rem',
            fontWeight: 700,
            border: activeTab === 'upcoming' ? '1px solid #2563eb' : '1px solid transparent',
            background: activeTab === 'upcoming' ? '#eff6ff' : 'transparent',
            color: activeTab === 'upcoming' ? '#1d4ed8' : '#64748b',
            cursor: 'pointer',
          }}
        >
          ⏰ Follow-ups ({timelineData?.followups?.length ?? (intel.next_followup ? '1' : '0')})
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('notes');
            loadTimeline();
          }}
          style={{
            padding: '0.4rem 0.85rem',
            borderRadius: '8px',
            fontSize: '0.82rem',
            fontWeight: 700,
            border: activeTab === 'notes' ? '1px solid #2563eb' : '1px solid transparent',
            background: activeTab === 'notes' ? '#eff6ff' : 'transparent',
            color: activeTab === 'notes' ? '#1d4ed8' : '#64748b',
            cursor: 'pointer',
          }}
        >
          📝 Notes ({timelineData?.notes?.length ?? 0})
        </button>
      </div>

      {/* TAB 1: OVERVIEW (Existing 3-panel profile) */}
      {activeTab === 'overview' ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: '1rem',
          }}
        >
          {/* PANEL A: Company Profile */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.45rem' }}>
              <span style={{ fontSize: '1.05rem' }}>🏢</span>
              <strong style={{ fontSize: '0.9rem', color: '#1e293b' }}>A. Company Profile</strong>
              <span style={{ fontSize: '0.68rem', color: '#15803d', fontWeight: 700, marginLeft: 'auto', background: '#dcfce7', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>
                Official Data
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.82rem' }}>
              <FieldDisplay label="Company Name" field={companyName ? (secA?.company_name || companyName) : null} fallback="Not available" />
              <FieldDisplay label="CIN" field={secA?.cin} />
              <FieldDisplay label="Annual Turnover" field={secA?.annual_turnover} />
              <FieldDisplay label="Company Type" field={secA?.company_type} />
              <FieldDisplay label="Employee Count" field={secA?.employee_count} />
              <FieldDisplay label="Website" field={secA?.website} isLink />
              <FieldDisplay label="Company Email" field={secA?.company_email} />
              <FieldDisplay label="Company Phone" field={secA?.company_phone} />

              <div style={{ gridColumn: 'span 2' }}>
                <FieldDisplay label="Location / Registered Address" field={secA?.registered_address || secA?.location || secA?.state} />
              </div>

              <div style={{ gridColumn: 'span 2' }}>
                <FieldDisplay label="Industry" field={secA?.industry} />
              </div>

              {secA?.business_category ? (
                <div style={{ gridColumn: 'span 2' }}>
                  <FieldDisplay label="Business Category" field={secA?.business_category} />
                </div>
              ) : null}

              {intel?.epr_profile ? (
                <div
                  style={{
                    gridColumn: 'span 2',
                    marginTop: '0.35rem',
                    padding: '0.65rem 0.75rem',
                    borderRadius: '10px',
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.38rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.78rem', color: '#1e3a8a' }}>
                      ♻️ Climeto EPR Profile
                    </strong>
                    <span style={{ fontSize: '0.66rem', fontWeight: 700, padding: '0.1rem 0.45rem', borderRadius: '999px', background: '#dbeafe', color: '#1d4ed8' }}>
                      AI-Estimated · {intel.epr_profile.confidence || 'medium'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {intel.epr_profile.waste_stream ? (
                      <span className="pill good" style={{ fontSize: '0.7rem', padding: '0.12rem 0.48rem' }}>
                        {intel.epr_profile.waste_stream}
                      </span>
                    ) : null}
                    {intel.epr_profile.epr_entity_type && intel.epr_profile.epr_entity_type !== 'Unknown' ? (
                      <span className="pill neutral" style={{ fontSize: '0.7rem', padding: '0.12rem 0.48rem' }}>
                        {intel.epr_profile.epr_entity_type}
                      </span>
                    ) : null}
                    {intel.epr_profile.plastic_category && intel.epr_profile.plastic_category !== 'Not Applicable' && intel.epr_profile.plastic_category !== 'Unknown' ? (
                      <span className="pill mid" style={{ fontSize: '0.7rem', padding: '0.12rem 0.48rem' }}>
                        {intel.epr_profile.plastic_category}
                      </span>
                    ) : null}
                  </div>
                  {intel.epr_profile.products_detected?.length ? (
                    <div style={{ fontSize: '0.74rem', color: '#334155' }}>
                      <strong>Products:</strong> {intel.epr_profile.products_detected.join(', ')}
                    </div>
                  ) : null}
                  {intel.epr_profile.reasoning ? (
                    <div style={{ fontSize: '0.72rem', color: '#475569', lineHeight: 1.4 }}>
                      {intel.epr_profile.reasoning}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* PANEL B: Contact Person Profile */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.45rem' }}>
              <span style={{ fontSize: '1.05rem' }}>👤</span>
              <strong style={{ fontSize: '0.9rem', color: '#1e293b' }}>B. Contact Person Profile</strong>
              <span style={{ fontSize: '0.68rem', color: '#64748b', marginLeft: 'auto' }}>
                {secB ? 'Evidence-Backed Call Speech' : 'Pre-Pitch'}
              </span>
            </div>

            {secB ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.82rem' }}>
                <FieldDisplay label="Contact Name" field={secB.contact_name} fallback="Not mentioned in call" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Designation" field={secB.contact_name ? (secB.designation || secB.contact_designation) : null} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Department" field={secB.contact_name ? (secB.department || secB.contact_department) : null} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Company Headcount" field={secB.company_headcount || secA?.employee_count} fallback="Not available" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Phone" field={secB.phone || secB.contact_phone} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Email" field={secB.email || secB.contact_email} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Seniority" field={secB.contact_name ? secB.seniority : null} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Decision Authority" field={secB.contact_name ? (secB.decision_authority || secB.decision_maker) : null} fallback="Not stated" onShowEvidence={setActiveEvidence} />
              </div>
            ) : (
              <div style={{ padding: '2rem 1rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.84rem' }}>
                <div style={{ fontSize: '1.4rem', marginBottom: '0.3rem' }}>📞</div>
                <strong style={{ color: '#64748b' }}>No call analysed yet</strong>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.74rem' }}>
                  Contact details will populate automatically after BD executive dials this client.
                </p>
              </div>
            )}
          </div>

          {/* PANEL C: Sales Intelligence */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.6rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.45rem' }}>
              <span style={{ fontSize: '1.05rem' }}>🎯</span>
              <strong style={{ fontSize: '0.9rem', color: '#1e293b' }}>C. Sales Intelligence</strong>
              {tb ? (
                <span
                  style={{
                    marginLeft: 'auto',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    padding: '0.15rem 0.5rem',
                    borderRadius: '6px',
                    background: tb.bg,
                    color: tb.text,
                    border: `1px solid ${tb.border}`,
                  }}
                >
                  {tb.icon} {tb.label}
                </span>
              ) : (
                <span style={{ fontSize: '0.68rem', color: '#64748b', marginLeft: 'auto' }}>
                  {secC ? 'Call Intelligence' : 'Pre-Pitch'}
                </span>
              )}
            </div>

            {secC ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.82rem' }}>
                <FieldDisplay label="Lead Source" field={secC.lead_source} fallback="Calling" />
                <FieldDisplay label="Current Vendor" field={secC.current_vendor} fallback="Not disclosed" onShowEvidence={setActiveEvidence} />
                <div style={{ gridColumn: 'span 2' }}>
                  <FieldDisplay label="Client Requirement" field={secC.client_requirement} fallback="Not mentioned in call" onShowEvidence={setActiveEvidence} />
                </div>
                <div style={{ gridColumn: 'span 2' }}>
                  <FieldDisplay label="Main Problem" field={secC.main_problem} fallback="Not stated" onShowEvidence={setActiveEvidence} />
                </div>
                <FieldDisplay label="Budget" field={secC.budget} fallback="Not disclosed" onShowEvidence={setActiveEvidence} />
                <FieldDisplay label="Last Interaction" field={secC.last_interaction} fallback="None" />
                <div style={{ gridColumn: 'span 2' }}>
                  <FieldDisplay label="Next Follow-up" field={secC.next_followup} fallback="Not scheduled" onShowEvidence={setActiveEvidence} />
                </div>
              </div>
            ) : (
              <div style={{ padding: '2rem 1rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.84rem' }}>
                <div style={{ fontSize: '1.4rem', marginBottom: '0.3rem' }}>🎯</div>
                <strong style={{ color: '#64748b' }}>No call analysed yet</strong>
                <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.74rem' }}>
                  Pain points, requirement & budget will emerge from call analysis.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* TAB 2: CALL HISTORY & TIMELINE */}
      {activeTab === 'history' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          {/* Controls bar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
            <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
              <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 600 }}>Filter:</span>
              {['all', 'today', '7days', '30days'].map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setHistoryFilter(f)}
                  style={{
                    fontSize: '0.72rem',
                    padding: '0.15rem 0.5rem',
                    borderRadius: '4px',
                    border: historyFilter === f ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: historyFilter === f ? '#eff6ff' : '#f8fafc',
                    color: historyFilter === f ? '#1d4ed8' : '#475569',
                    cursor: 'pointer',
                  }}
                >
                  {f === 'all' ? 'All Time' : f === 'today' ? 'Today' : f === '7days' ? 'Last 7 Days' : 'Last 30 Days'}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="ghost-button"
              onClick={() => setSortOrder((prev) => (prev === 'DESC' ? 'ASC' : 'DESC'))}
              style={{ fontSize: '0.76rem', padding: '0.25rem 0.6rem' }}
            >
              ⇅ Sort: {sortOrder === 'DESC' ? 'Newest First' : 'Oldest First'}
            </button>
          </div>

          {loadingTimeline ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
              Loading call timeline...
            </div>
          ) : filteredCalls.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {filteredCalls.map((call, idx) => {
                const callDate = call.created_at
                  ? new Date(call.created_at).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Date unknown';

                const durationMin = call.duration_seconds
                  ? `${Math.floor(call.duration_seconds / 60)}m ${call.duration_seconds % 60}s`
                  : 'N/A';

                return (
                  <div
                    key={call.id || idx}
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '10px',
                      padding: '0.9rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.55rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{ fontSize: '0.95rem' }}>📞</span>
                        <strong style={{ fontSize: '0.88rem', color: '#0f172a' }}>{callDate}</strong>
                        <span style={{ fontSize: '0.72rem', background: '#e2e8f0', padding: '0.1rem 0.45rem', borderRadius: '4px', color: '#334155' }}>
                          ⏱️ {durationMin}
                        </span>
                        <span style={{ fontSize: '0.72rem', background: '#f1f5f9', padding: '0.1rem 0.45rem', borderRadius: '4px', color: '#475569' }}>
                          👤 {call.executive_name || 'BD Executive'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                        {call.transcript_status === 'available' ? (
                          <span style={{ fontSize: '0.68rem', background: '#dcfce7', color: '#15803d', fontWeight: 700, padding: '0.1rem 0.45rem', borderRadius: '4px' }}>
                            ✓ Call Evidence
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.68rem', background: '#fee2e2', color: '#991b1b', fontWeight: 600, padding: '0.1rem 0.45rem', borderRadius: '4px' }}>
                            🔇 Transcript Missing
                          </span>
                        )}
                        {call.sentiment ? (
                          <span style={{ fontSize: '0.68rem', background: '#f1f5f9', color: '#334155', padding: '0.1rem 0.45rem', borderRadius: '4px' }}>
                            {call.sentiment}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* 2-3 Line Summary */}
                    {call.summary ? (
                      <div style={{ fontSize: '0.82rem', color: '#334155', lineHeight: 1.45, background: '#ffffff', padding: '0.6rem 0.75rem', borderRadius: '6px', border: '1px solid #f1f5f9' }}>
                        {call.summary}
                      </div>
                    ) : null}

                    {/* Key Facts Extracted */}
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.76rem' }}>
                      {call.extractions?.['sales_intelligence.client_requirement'] ? (
                        <span style={{ background: '#ecfdf5', color: '#065f46', padding: '0.15rem 0.45rem', borderRadius: '4px' }}>
                          🎯 Need: {call.extractions['sales_intelligence.client_requirement']}
                        </span>
                      ) : null}
                      {call.extractions?.['sales_intelligence.main_problem'] ? (
                        <span style={{ background: '#fef3c7', color: '#92400e', padding: '0.15rem 0.45rem', borderRadius: '4px' }}>
                          ⚠️ Pain: {call.extractions['sales_intelligence.main_problem']}
                        </span>
                      ) : null}
                      {call.extractions?.['sales_intelligence.budget'] ? (
                        <span style={{ background: '#eff6ff', color: '#1e40af', padding: '0.15rem 0.45rem', borderRadius: '4px' }}>
                          💰 Budget: {call.extractions['sales_intelligence.budget']}
                        </span>
                      ) : null}
                      {call.promise && call.promise !== 'No firm promise' ? (
                        <span style={{ background: '#fdf2f8', color: '#9d174d', padding: '0.15rem 0.45rem', borderRadius: '4px' }}>
                          🤝 Promise: {call.promise}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '1.6rem', marginBottom: '0.3rem' }}>📜</div>
              <strong>No call history recorded yet</strong>
              <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.76rem' }}>
                Completed calls dialed to this client will be recorded automatically here.
              </p>
            </div>
          )}

          {/* Field Changes Audit Log */}
          {timelineData?.fieldChanges && timelineData.fieldChanges.length > 0 ? (
            <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '0.8rem', marginTop: '0.4rem' }}>
              <strong style={{ fontSize: '0.84rem', color: '#0f172a', display: 'block', marginBottom: '0.4rem' }}>
                🔄 Field Change Audit Log ({timelineData.fieldChanges.length})
              </strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {timelineData.fieldChanges.map((fc) => (
                  <div
                    key={fc.id}
                    style={{
                      fontSize: '0.76rem',
                      background: '#f8fafc',
                      padding: '0.4rem 0.65rem',
                      borderRadius: '6px',
                      border: '1px solid #e2e8f0',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span>
                      <strong style={{ color: '#0f172a' }}>{fc.field_name}</strong> updated: <span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>{fc.old_value || 'None'}</span> → <strong style={{ color: '#16a34a' }}>{fc.new_value}</strong>
                    </span>
                    <span style={{ fontSize: '0.68rem', color: '#64748b' }}>
                      {new Date(fc.changed_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })} ({fc.changed_by})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* TAB 3: UPCOMING FOLLOW-UPS */}
      {activeTab === 'upcoming' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
          {loadingTimeline ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
              Loading follow-ups...
            </div>
          ) : timelineData?.followups && timelineData.followups.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {timelineData.followups.map((fol) => {
                const isOverdue = fol.due_at && new Date(fol.due_at).getTime() < Date.now() && fol.status === 'pending';
                const formattedDue = fol.due_at
                  ? new Date(fol.due_at).toLocaleString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Date not confirmed';

                return (
                  <div
                    key={fol.id}
                    style={{
                      background: isOverdue ? '#fef2f2' : fol.status === 'done' ? '#f0fdf4' : '#f8fafc',
                      border: `1px solid ${isOverdue ? '#fecaca' : fol.status === 'done' ? '#bbf7d0' : '#e2e8f0'}`,
                      borderRadius: '10px',
                      padding: '0.85rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.45rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                        <span style={{ fontSize: '0.95rem' }}>{isOverdue ? '🚨' : fol.status === 'done' ? '✅' : '⏰'}</span>
                        <strong style={{ fontSize: '0.88rem', color: isOverdue ? '#991b1b' : '#0f172a' }}>
                          {fol.action}
                        </strong>
                      </div>

                      <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                        <span
                          style={{
                            fontSize: '0.68rem',
                            padding: '0.1rem 0.45rem',
                            borderRadius: '4px',
                            fontWeight: 700,
                            background: fol.status === 'done' ? '#dcfce7' : isOverdue ? '#fee2e2' : '#eff6ff',
                            color: fol.status === 'done' ? '#15803d' : isOverdue ? '#991b1b' : '#1d4ed8',
                          }}
                        >
                          {fol.status === 'done' ? 'COMPLETED' : isOverdue ? 'OVERDUE' : 'PENDING'}
                        </span>
                        <span style={{ fontSize: '0.68rem', background: '#e2e8f0', color: '#334155', padding: '0.1rem 0.4rem', borderRadius: '4px' }}>
                          {fol.date_confidence === 'explicit' ? 'Explicit Date' : fol.date_confidence === 'relative_converted' ? 'Relative Converted' : 'Date Not Confirmed'}
                        </span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem', fontSize: '0.78rem', color: '#64748b' }}>
                      <span>
                        Due: <strong style={{ color: isOverdue ? '#b91c1c' : '#1e293b' }}>{formattedDue}</strong>
                      </span>
                      {fol.assigned_to ? <span>Assigned to: <strong>{fol.assigned_to}</strong></span> : null}
                    </div>

                    {fol.original_quote ? (
                      <div style={{ fontSize: '0.75rem', fontStyle: 'italic', color: '#475569', background: 'rgba(255,255,255,0.7)', padding: '0.3rem 0.55rem', borderRadius: '4px' }}>
                        "{fol.original_quote}"
                      </div>
                    ) : null}

                    {/* Actions */}
                    {fol.status !== 'done' ? (
                      <div style={{ display: 'flex', gap: '0.45rem', marginTop: '0.2rem', alignItems: 'center' }}>
                        <button
                          type="button"
                          disabled={updatingFollowup}
                          onClick={() => handleMarkFollowupDone(fol.id)}
                          style={{
                            fontSize: '0.74rem',
                            padding: '0.25rem 0.6rem',
                            background: '#16a34a',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontWeight: 600,
                          }}
                        >
                          ✓ Mark Done
                        </button>

                        {reschedulingId === fol.id ? (
                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                            <input
                              type="datetime-local"
                              value={rescheduleDate}
                              onChange={(e) => setRescheduleDate(e.target.value)}
                              style={{ padding: '0.2rem 0.45rem', fontSize: '0.74rem', borderRadius: '4px', border: '1px solid #cbd5e1' }}
                            />
                            <button
                              type="button"
                              onClick={() => handleRescheduleFollowup(fol.id)}
                              style={{ padding: '0.2rem 0.5rem', fontSize: '0.74rem', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setReschedulingId(null)}
                              style={{ padding: '0.2rem 0.4rem', fontSize: '0.74rem', background: '#f1f5f9', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setReschedulingId(fol.id);
                              setRescheduleDate(fol.due_at ? fol.due_at.slice(0, 16) : '');
                            }}
                            className="ghost-button"
                            style={{ fontSize: '0.74rem', padding: '0.2rem 0.55rem' }}
                          >
                            🗓️ Reschedule
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '1.6rem', marginBottom: '0.3rem' }}>⏰</div>
              <strong>No upcoming follow-ups</strong>
              <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.76rem' }}>
                Follow-ups will be scheduled automatically when BD executives agree on next steps in calls.
              </p>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 4: NOTES */}
      {activeTab === 'notes' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <form onSubmit={handleAddNote} style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              type="text"
              placeholder="Add internal BD note for this client..."
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              style={{ flex: 1, padding: '0.45rem 0.75rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.84rem' }}
            />
            <button
              type="submit"
              disabled={savingNote || !newNote.trim()}
              className="primary-button"
              style={{ fontSize: '0.8rem', padding: '0.45rem 0.95rem' }}
            >
              {savingNote ? 'Adding...' : '➕ Add Note'}
            </button>
          </form>

          {loadingTimeline ? (
            <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.85rem' }}>
              Loading notes...
            </div>
          ) : timelineData?.notes && timelineData.notes.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {timelineData.notes.map((n) => (
                <div
                  key={n.id}
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '0.7rem 0.9rem',
                    fontSize: '0.82rem',
                  }}
                >
                  <div style={{ color: '#1e293b', marginBottom: '0.25rem' }}>{n.note}</div>
                  <div style={{ fontSize: '0.7rem', color: '#64748b', display: 'flex', justifyContent: 'space-between' }}>
                    <span>By: <strong>{n.author}</strong></span>
                    <span>{new Date(n.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ padding: '1.5rem 1rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.82rem' }}>
              No notes added yet. Use the input above to record manual remarks.
            </div>
          )}
        </div>
      ) : null}

      {/* VERBATIM EVIDENCE INSPECTOR MODAL */}
      {activeEvidence ? (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
          }}
          onClick={() => setActiveEvidence(null)}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '1.5rem',
              maxWidth: '520px',
              width: '100%',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <strong style={{ fontSize: '1.05rem', color: '#0f172a' }}>Verbatim Evidence Inspector</strong>
                <span style={{ display: 'block', fontSize: '0.76rem', color: '#64748b' }}>
                  Audited transcript proof for <strong>{activeEvidence.label}</strong>
                </span>
              </div>
              <button
                type="button"
                className="ghost-button"
                onClick={() => setActiveEvidence(null)}
                style={{ fontSize: '0.8rem', padding: '0.2rem 0.5rem' }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <span style={{ fontSize: '0.74rem', color: '#64748b', display: 'block' }}>Extracted Value</span>
                <strong style={{ fontSize: '0.96rem', color: '#0f172a' }}>{activeEvidence.value || 'None'}</strong>
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '0.85rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#047857', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                    🎙️ Spoken Transcript Quote
                  </span>
                  {activeEvidence.timestamp ? (
                    <span style={{ fontSize: '0.72rem', background: '#e2e8f0', padding: '0.1rem 0.4rem', borderRadius: '4px', color: '#334155', fontWeight: 600 }}>
                      Timestamp: {activeEvidence.timestamp}
                    </span>
                  ) : null}
                </div>
                <blockquote style={{ margin: 0, fontStyle: 'italic', fontSize: '0.88rem', color: '#1e293b', lineHeight: 1.45 }}>
                  "{activeEvidence.evidence || 'No exact quote available'}"
                </blockquote>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem', color: '#64748b' }}>
                <span>
                  Confidence Score:{' '}
                  <strong style={{ color: activeEvidence.confidence >= 0.8 ? '#15803d' : activeEvidence.confidence >= 0.6 ? '#d97706' : '#b91c1c' }}>
                    {Math.round((activeEvidence.confidence || 0) * 100)}%
                  </strong>
                </span>
                {activeEvidence.needsReview ? (
                  <span style={{ color: '#c2410c', fontWeight: 700 }}>⚠️ Low Confidence - Needs Review</span>
                ) : (
                  <span style={{ color: '#15803d', fontWeight: 700 }}>✅ Verified by Validation Layer</span>
                )}
              </div>

              {callId ? (
                <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '0.75rem', marginTop: '0.4rem' }}>
                  {!isEditing ? (
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => {
                        setIsEditing(true);
                        setEditValue(activeEvidence.value || '');
                      }}
                      style={{ fontSize: '0.78rem', width: '100%' }}
                    >
                      ✏️ Edit / Correct Value (Save as Human Verified)
                    </button>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      <input
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        placeholder="Enter verified correct value..."
                        style={{ padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.84rem' }}
                      />
                      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                        <button type="button" className="ghost-button" onClick={() => setIsEditing(false)} style={{ fontSize: '0.75rem' }}>Cancel</button>
                        <button
                          type="button"
                          className="primary-button"
                          disabled={patching}
                          onClick={handleSaveManualEdit}
                          style={{ fontSize: '0.75rem' }}
                        >
                          {patching ? 'Saving...' : 'Save Correction'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
