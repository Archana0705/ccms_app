// In-app hearing alerts (no SMS/email/WhatsApp). Rules are applied by the API in IST; scope follows the user's role.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Siren, AlarmClock, UserX, CalendarX } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EmptyState, ErrorAlert, Loading, PageHeader, Pagination, StatusBadge } from '../components/ui';
import { fmtDate } from '../utils/format';

const PAGE_SIZE = 25;
const PRIORITIES = [
  { key: 'CRITICAL', label: 'Critical', icon: Siren, rule: 'Hearing today or tomorrow, counter not filed' },
  { key: 'HIGH', label: 'High priority', icon: AlarmClock, rule: 'Hearing in 2–3 days, counter not filed' },
  { key: 'UNASSIGNED', label: 'Unassigned', icon: UserX, rule: 'Hearing within 30 days, no ASO assigned' },
  { key: 'OVERDUE', label: 'Overdue', icon: CalendarX, rule: 'Hearing date passed, counter not filed – officer review' },
];
const SNAPSHOT = '2026-11-24'; // the case-study data snapshot date

function PriorityBadge({ p }) {
  const meta = PRIORITIES.find((x) => x.key === p);
  return <span className={`prio prio-${p.toLowerCase()}`}><span aria-hidden="true">{p === 'CRITICAL' ? '!!' : p === 'HIGH' ? '!' : p === 'OVERDUE' ? '⌛' : '?'}</span> {meta?.label || p}</span>;
}

function daysText(d) {
  if (d < 0) return `${-d} day${d === -1 ? '' : 's'} ago`;
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  return `in ${d} days`;
}

export default function HearingAlerts() {
  const { user } = useAuth();
  const [departments, setDepartments] = useState([]);
  const [priority, setPriority] = useState('');
  const [dept, setDept] = useState('');
  const [asOf, setAsOf] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const showDept = ['CCMS_CELL', 'DEPUTY_SECRETARY'].includes(user.role);

  useEffect(() => {
    if (showDept) api.get('/departments').then((r) => setDepartments(r.data)).catch(() => {});
  }, [showDept]);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    api.get('/alerts/hearings', { params: { priority: priority || undefined, department_id: dept || undefined, as_of: asOf || undefined, page, page_size: PAGE_SIZE } })
      .then((r) => setData(r.data))
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [priority, dept, asOf, page]);
  useEffect(() => { load(); }, [load]);

  const setFilter = (fn) => (e) => { fn(e.target.value); setPage(1); };

  return (
    <>
      <PageHeader title="Hearing Alerts" subtitle="Open cases whose first hearing is close or past, so officers act before the court date. In-app only.">
        <button type="button" className="btn btn-sm btn-light border" onClick={load} disabled={loading}><RefreshCw size={14} className="me-1" aria-hidden="true" />Refresh</button>
      </PageHeader>

      {data && (
        <section className="stat-grid" aria-label="Alert summary">
          {PRIORITIES.map((p) => (
            <button key={p.key} type="button" className={`stat-card text-start alert-card alert-${p.key.toLowerCase()} ${priority === p.key ? 'is-active' : ''}`}
              onClick={() => { setPriority(priority === p.key ? '' : p.key); setPage(1); }} aria-pressed={priority === p.key}>
              <span className={`kpi-icon kpi-${p.key.toLowerCase()}`} aria-hidden="true"><p.icon size={17} /></span>
              <div className="kpi-body">
                <div className="stat-label">{p.label}</div>
                <div className="stat-value">{(data.summary[p.key] || 0).toLocaleString()}</div>
                <div className="stat-hint">{p.rule}</div>
              </div>
            </button>
          ))}
        </section>
      )}

      <div className="filter-bar">
        <select className="form-select form-select-sm filter-select-sm" aria-label="Priority" value={priority} onChange={setFilter(setPriority)}>
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        {showDept && (
          <select className="form-select form-select-sm filter-select" aria-label="Department" value={dept} onChange={setFilter(setDept)}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
        <select className="form-select form-select-sm filter-select-sm" aria-label="Evaluate as of" value={asOf} onChange={setFilter(setAsOf)}>
          <option value="">As of today (IST)</option>
          <option value={SNAPSHOT}>As of data snapshot (24 Nov 2026)</option>
        </select>
        {data && <span className="small text-muted">Evaluated for {fmtDate(data.as_of)} IST · {data.summary.unassigned_flagged} urgent/overdue cases also have no ASO · {data.summary.missing_hearing_date} without a hearing date · {data.summary.conflicting_hearing_date} with hearing-date data notes</span>}
      </div>

      <section className="panel p-0">
        <ErrorAlert message={error} onRetry={load} />
        {!data && !error && <Loading label="Loading alerts…" />}
        {data && (
          <>
            <div className={`table-responsive ${loading ? 'is-loading' : ''}`} aria-busy={loading}>
              <table className="table table-sm table-compact mb-0">
                <thead>
                  <tr>
                    <th scope="col">Priority</th><th scope="col">Case No.</th><th scope="col">Department</th><th scope="col">Assigned officer</th>
                    <th scope="col">Hearing date</th><th scope="col">Days remaining</th><th scope="col">Status</th><th scope="col">Notes</th><th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((a) => (
                    <tr key={a.id} className={`alert-row-${a.priority.toLowerCase()}`}>
                      <td className="text-nowrap"><PriorityBadge p={a.priority} />{a.unassigned && a.priority !== 'UNASSIGNED' && <span className="prio prio-unassigned ms-1">? No ASO</span>}</td>
                      <td className="text-nowrap"><Link to={`/cases/${a.id}`}>{a.case_no}</Link></td>
                      <td className="cell-dept" title={a.department || ''}>{a.department || <span className="text-muted">Not routed</span>}</td>
                      <td>{a.current_aso_id || <span className="text-danger">None</span>}</td>
                      <td className="text-nowrap">{fmtDate(a.first_hearing_date)}</td>
                      <td className="text-nowrap tabular">{a.days_remaining} <span className="tiny text-muted">({daysText(a.days_remaining)})</span></td>
                      <td><StatusBadge status={a.status} /></td>
                      <td className="tiny text-muted cell-respondent" title={a.data_notes.join('; ')}>{a.data_notes.join('; ') || '—'}</td>
                      <td><Link to={`/cases/${a.id}`} className="btn btn-sm btn-light border py-0">View case</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!data.items.length && <EmptyState message="No hearing alerts for these filters." />}
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onChange={setPage} />
          </>
        )}
      </section>
    </>
  );
}
