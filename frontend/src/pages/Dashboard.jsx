import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, History, MessageSquareText, RefreshCw, Scale, Inbox, Building2, UserCheck, FileCheck2,
  UserX, LifeBuoy, ServerCrash, Database, Copy, CalendarX, CalendarClock, BellRing,
} from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EmptyState, ErrorAlert, HearingCell, Loading, PageHeader, StatusBadge } from '../components/ui';
import { STATUS_LABEL, VIA_LABEL, fmtDate, fmtDateTime, firstRespondent } from '../utils/format';

const STATUS_ORDER = ['RECEIVED', 'WITH_DEPARTMENT', 'WITH_ASO', 'COUNTER_FILED'];
const STATUS_KEY = { RECEIVED: 'received', WITH_DEPARTMENT: 'with_department', WITH_ASO: 'with_aso', COUNTER_FILED: 'counter_filed' };
const n = (v) => Number(v ?? 0).toLocaleString();

function StatCard({ label, value, hint, to, tone, icon: Icon }) {
  const body = (
    <>
      {Icon && <span className={`kpi-icon kpi-${tone || 'blue'}`} aria-hidden="true"><Icon size={17} /></span>}
      <div className="kpi-body">
        <div className="stat-label">{label}</div>
        <div className="stat-value">{n(value)}</div>
        {hint && <div className="stat-hint">{hint}</div>}
      </div>
    </>
  );
  const cls = `stat-card ${tone ? `stat-${tone}` : ''}`;
  return to ? <Link to={to} className={`${cls} stat-link`}>{body}</Link> : <div className={cls}>{body}</div>;
}

// Simple SVG donut (no chart library). Each segment has a native tooltip; the table below holds the numbers.
function Donut({ parts, total }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg viewBox="0 0 140 140" className="donut" role="img" aria-label="Case status distribution">
      <circle cx="70" cy="70" r={r} className="donut-track" />
      {parts.map((p) => {
        const len = total ? (p.value / total) * c : 0;
        const el = (
          <circle key={p.key} cx="70" cy="70" r={r} className={`donut-seg seg-${p.key.toLowerCase()}`}
            strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)">
            <title>{`${p.label}: ${p.value.toLocaleString()} (${total ? ((100 * p.value) / total).toFixed(1) : 0}%)`}</title>
          </circle>
        );
        offset += len;
        return el;
      })}
      <text x="70" y="66" textAnchor="middle" className="donut-total">{total.toLocaleString()}</text>
      <text x="70" y="84" textAnchor="middle" className="donut-caption">cases</text>
    </svg>
  );
}

function StageDelays({ stages, unavailable }) {
  const max = Math.max(1, ...stages.map((s) => s.avg_days || 0));
  const worst = stages.reduce((a, b) => ((b.avg_days || 0) > (a.avg_days || 0) ? b : a), stages[0]);
  return (
    <section className="panel mb-3" aria-labelledby="h-delay">
      <div className="panel-head">
        <h2 id="h-delay" className="panel-title"><History size={15} className="me-1" aria-hidden="true" />Where days were lost – legacy CCMS (historical)</h2>
      </div>
      <p className="small text-muted mb-2">
        One row per case from the old CCMS, joined to High Court timestamps. Only cases with both timestamps are measured;
        cases that never reached a stage are counted as “not reached”, never as zero. New-system workflow events are not included.
      </p>
      <div className="table-responsive">
        <table className="table table-sm table-compact mb-1">
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col" className="w-35">Average days</th>
              <th scope="col" className="text-end">Median</th>
              <th scope="col" className="text-end">Cases measured</th>
              <th scope="col" className="text-end">Not reached</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((s) => (
              <tr key={s.key}>
                <td className="small">{s.stage}{s.note && <div className="tiny text-muted">{s.note}</div>}</td>
                <td>
                  <div className="bar-cell">
                    <span className={`bar ${s.key === worst.key ? 'bar-worst' : ''}`} style={{ width: `${(100 * (s.avg_days || 0)) / max}%` }} aria-hidden="true" />
                    <span className="tabular small">{s.avg_days ?? '—'}{s.key === worst.key && <strong className="ms-1 hint-danger">(most time lost)</strong>}</span>
                  </div>
                </td>
                <td className="text-end tabular">{s.median_days ?? '—'}</td>
                <td className="text-end tabular">{n(s.sample_count)}</td>
                <td className="text-end tabular text-muted">{n(s.not_reached)}{s.inconsistent_excluded ? ` · ${s.inconsistent_excluded} inconsistent excluded` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="small">
        <summary>Not measurable from the data ({unavailable.length})</summary>
        <ul className="mb-0 mt-1">{unavailable.map((u) => <li key={u.stage}><strong>{u.stage}:</strong> {u.reason}</li>)}</ul>
      </details>
    </section>
  );
}

function WatchedCase({ w }) {
  const failures = w.phase1?.failures || [];
  return (
    <section className="panel featured mb-3" aria-labelledby={`w-${w.id}`}>
      <div className="panel-head flex-wrap">
        <h2 id={`w-${w.id}`} className="panel-title">
          <AlertTriangle size={15} className="text-warning me-1" aria-hidden="true" />
          {w.case_no} – Mr. R. Senthil, Joint Secretary, Public Department
        </h2>
        <div className="d-flex gap-2">
          <Link to={`/cases/${w.id}`} className="btn btn-sm btn-primary">View case <ArrowRight size={14} aria-hidden="true" /></Link>
          <Link to={`/assistant?case=${w.id}`} className="btn btn-sm btn-outline-primary"><MessageSquareText size={14} className="me-1" aria-hidden="true" />Ask Case Assistant</Link>
        </div>
      </div>
      <div className="row g-3">
        <div className="col-lg-5">
          <h3 className="panel-subtitle mt-0">Now – rebuilt CCMS</h3>
          <dl className="kv-list">
            <div className="kv"><dt>Status</dt><dd><StatusBadge status={w.status} /></dd></div>
            <div className="kv"><dt>Department</dt><dd>{w.department || 'Not routed'}</dd></div>
            <div className="kv"><dt>Assigned ASO</dt><dd>{w.current_aso_id || <span className="text-danger">None</span>}</dd></div>
            <div className="kv"><dt>E-filed</dt><dd>{fmtDateTime(w.efiled_at)}</dd></div>
            <div className="kv"><dt>First hearing</dt><dd><HearingCell date={w.first_hearing_date} days={w.days_to_hearing} open={w.status !== 'COUNTER_FILED'} /></dd></div>
            <div className="kv"><dt>Counter due</dt><dd>{fmtDate(w.ca_due_date)}</dd></div>
            <div className="kv"><dt>Routing</dt><dd className="small">{w.routing_method}{w.routing_note ? ` – ${w.routing_note}` : ''}</dd></div>
          </dl>
          <div className="tiny text-muted mt-1">Name from help-desk ticket T-101 (he is not a CCMS user in the data).</div>
        </div>
        <div className="col-lg-7">
          <h3 className="panel-subtitle mt-0">Then – legacy CCMS, confirmed failure chain (Phase 1)</h3>
          {failures.length ? (
            <ol className="vtimeline">
              {failures.map((f) => (
                <li key={f.n} className={/not causal/i.test(f.type) ? 'vt-muted' : ''}>
                  <span className="vt-dot" aria-hidden="true">{f.n}</span>
                  <div><strong>{f.where}</strong> <span className="vt-tag">{f.type}</span><div className="small">{f.what}</div></div>
                </li>
              ))}
            </ol>
          ) : <EmptyState message="Phase 1 analysis file not available." />}
        </div>
      </div>
    </section>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [recent, setRecent] = useState(null);
  const [error, setError] = useState('');
  const [showAllDepts, setShowAllDepts] = useState(false);

  const load = useCallback(() => {
    setError('');
    Promise.all([api.get('/dashboard/summary'), api.get('/cases', { params: { page_size: 8, sort: 'received' } })])
      .then(([s, r]) => { setData(s.data); setRecent(r.data); })
      .catch((err) => setError(errorMessage(err)));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (error) return <ErrorAlert message={error} onRetry={load} />;
  if (!data) return <Loading label="Loading dashboard…" />;

  const t = data.totals;
  const h = data.historical;
  const ing = data.ingestion;
  const casesLink = ['CCMS_CELL', 'DEPUTY_SECRETARY'].includes(user.role) ? '/cases' : '/my-cases';
  const depts = data.by_department.filter((d) => d.total > 0);
  const maxDept = Math.max(1, ...depts.map((d) => d.total));
  const shownDepts = showAllDepts ? depts : depts.slice(0, 12);

  return (
    <>
      <PageHeader title="Dashboard" subtitle={`All departments · computed live from the CCMS database · ${new Date(data.generated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`}>
        <Link to="/hearing-alerts" className="btn btn-sm btn-outline-danger">Hearing alerts</Link>
        <button type="button" className="btn btn-sm btn-light border" onClick={load}><RefreshCw size={14} className="me-1" aria-hidden="true" />Refresh</button>
      </PageHeader>

      <h2 className="section-label">Current – rebuilt CCMS</h2>
      <section className="stat-grid" aria-label="Current case totals">
        <StatCard icon={Scale} label="High Court cases" value={t.total_cases} hint="unique SR numbers, all now in CCMS" />
        <StatCard icon={Inbox} label="Received" value={t.received} hint="awaiting routing" to={user.role === 'CCMS_CELL' ? '/routing-review' : undefined} />
        <StatCard icon={Building2} label="With department" value={t.with_department} hint="awaiting ASO" />
        <StatCard icon={UserCheck} label="With ASO" value={t.with_aso} hint="drafting counter" />
        <StatCard icon={FileCheck2} label="Counter filed" value={t.counter_filed} hint={`${n(t.counter_filed_late)} filed after due date`} tone="green" />
        <StatCard icon={UserX} label="Unassigned" value={t.not_with_an_aso} hint={`${t.rejected_awaiting_admin} rejected by section`} tone="amber" />
        <StatCard icon={LifeBuoy} label="Recovered cases" value={h.missing_in_legacy_recovered} hint="missed by legacy CCMS, now ingested" tone="green" />
        <StatCard icon={ServerCrash} label="Failed fetch runs (new)" value={ing.failed_runs} hint={`${n(ing.successful_runs)} successful runs · retried, checkpoint kept`} />
      </section>

      {data.watch_cases.map((w) => <WatchedCase key={w.id} w={w} />)}

      <h2 className="section-label">Historical – legacy CCMS (before the rebuild)</h2>
      <section className="stat-grid" aria-label="Historical totals">
        <StatCard icon={Database} label="Legacy CCMS records" value={h.legacy_records} hint={`${n(h.legacy_unique_cases)} unique cases`} tone="hist" />
        <StatCard icon={AlertTriangle} label="Missing in legacy" value={h.missing_in_legacy_recovered} hint="High Court cases legacy never received" tone="hist" />
        <StatCard icon={Copy} label="Duplicate records" value={h.legacy_duplicate_records} hint={`${n(h.legacy_duplicate_cases)} cases, ${n(h.legacy_assignment_conflicts)} with two ASOs`} tone="hist" />
        <StatCard icon={ServerCrash} label="Failed fetch runs (old job)" value={h.legacy_fetch_log.failed} hint={`of ${n(h.legacy_fetch_log.runs)} runs, never retried`} tone="hist" />
        <StatCard icon={CalendarX} label="Received after 1st hearing" value={h.legacy_received_after_first_hearing} hint="reached legacy CCMS too late" tone="hist" />
        <StatCard icon={CalendarClock} label="Wrong hearing dates" value={h.legacy_wrong_hearing_dates} hint={`${n(h.legacy_truncated_names)} names truncated (now corrected)`} tone="hist" />
      </section>

      <StageDelays stages={data.historical_stage_delays} unavailable={data.unavailable_metrics} />

      <div className="row g-3">
        <div className="col-lg-5">
          <section className="panel h-100" aria-labelledby="status-dist">
            <div className="panel-head"><h2 id="status-dist" className="panel-title">Current workflow status</h2></div>
            <div className="donut-wrap">
              <Donut total={t.total_cases} parts={STATUS_ORDER.map((s) => ({ key: s, label: STATUS_LABEL[s], value: t[STATUS_KEY[s]] }))} />
            <table className="table table-sm table-compact mb-0">
              <thead><tr><th scope="col">Status</th><th scope="col" className="text-end">Cases</th><th scope="col" className="text-end">Share</th></tr></thead>
              <tbody>
                {STATUS_ORDER.map((s) => (
                  <tr key={s}>
                    <td><span className={`legend-dot seg-${s.toLowerCase()}`} aria-hidden="true" />{STATUS_LABEL[s]}</td>
                    <td className="text-end tabular">{n(t[STATUS_KEY[s]])}</td>
                    <td className="text-end tabular text-muted">{((100 * t[STATUS_KEY[s]]) / Math.max(1, t.total_cases)).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <div className="small text-muted mt-2">
              <BellRing size={13} className="me-1" aria-hidden="true" />{t.hearing_within_7_days} open cases have a hearing in the next 7 days; {t.hearing_within_7_days_no_aso} of them have no ASO.
            </div>
          </section>
        </div>

        <div className="col-lg-7">
          <section className="panel h-100" aria-labelledby="dept-dist">
            <div className="panel-head">
              <h2 id="dept-dist" className="panel-title">Cases by department</h2>
              {depts.length > 12 && (
                <button type="button" className="btn btn-sm btn-link p-0" onClick={() => setShowAllDepts((v) => !v)}>
                  {showAllDepts ? 'Show top 12' : `Show all ${depts.length}`}
                </button>
              )}
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-compact mb-0">
                <thead>
                  <tr>
                    <th scope="col">Department</th>
                    <th scope="col" className="w-35">Total</th>
                    <th scope="col" className="text-end">With dept</th>
                    <th scope="col" className="text-end">With ASO</th>
                    <th scope="col" className="text-end">Filed</th>
                  </tr>
                </thead>
                <tbody>
                  {shownDepts.map((d) => (
                    <tr key={d.id}>
                      <td className="text-truncate" style={{ maxWidth: 220 }} title={d.name}>{d.name}</td>
                      <td>
                        <div className="bar-cell">
                          <span className="bar" style={{ width: `${(100 * d.total) / maxDept}%` }} aria-hidden="true" />
                          <span className="tabular small">{d.total}</span>
                        </div>
                      </td>
                      <td className="text-end tabular">{d.with_department}</td>
                      <td className="text-end tabular">{d.with_aso}</td>
                      <td className="text-end tabular">{d.counter_filed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>

      <section className="panel mt-3" aria-labelledby="recent">
        <div className="panel-head">
          <h2 id="recent" className="panel-title">Recently received{user.role === 'SECTION_ASO' ? ' (assigned to you)' : user.role === 'DEPT_ADMIN' ? ' (your department)' : ''}</h2>
          <Link to={casesLink} className="small">View all cases</Link>
        </div>
        {!recent?.items.length ? <EmptyState message="No cases." /> : (
          <div className="table-responsive">
            <table className="table table-sm table-compact table-hover mb-0">
              <thead><tr><th scope="col">Case No.</th><th scope="col">Respondent (R-1)</th><th scope="col">Department</th><th scope="col">Received</th><th scope="col">Hearing</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {recent.items.map((c) => (
                  <tr key={c.id}>
                    <td className="text-nowrap"><Link to={`/cases/${c.id}`}>{c.case_no}</Link></td>
                    <td className="text-truncate" style={{ maxWidth: 320 }} title={firstRespondent(c.respondents)}>{firstRespondent(c.respondents)}</td>
                    <td>{c.department || <span className="text-muted">Not routed</span>}</td>
                    <td className="text-nowrap">{fmtDateTime(c.received_at)}<div className="tiny text-muted">{VIA_LABEL[c.received_via]}</div></td>
                    <td><HearingCell date={c.first_hearing_date} days={c.days_to_hearing} open={c.status !== 'COUNTER_FILED'} /></td>
                    <td><StatusBadge status={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
