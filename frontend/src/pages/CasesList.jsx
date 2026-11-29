// All Cases (CCMS cell / Deputy Secretary) and My Cases (nodal officer: department; ASO: assigned to me).
// Scoping is done by the API from the logged-in user; filters live in the URL so Back / refresh keep them.
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, RotateCcw, UserPlus } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import AssignModal from '../components/AssignModal';
import { EmptyState, ErrorAlert, HearingCell, Loading, PageHeader, Pagination, StatusBadge } from '../components/ui';
import { STATUS_LABEL, fmtDate, firstRespondent } from '../utils/format';

const PAGE_SIZE = 25;

export default function CasesList({ mode }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [departments, setDepartments] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState(params.get('search') || '');
  const [assigning, setAssigning] = useState(null);

  const page = Number(params.get('page') || 1);
  const filters = {
    search: params.get('search') || '',
    department_id: params.get('department_id') || '',
    status: params.get('status') || '',
    queue: params.get('queue') || '',
    hearing_within_days: params.get('hearing_within_days') || '',
    sort: params.get('sort') || '',
  };
  const showDeptFilter = ['CCMS_CELL', 'DEPUTY_SECRETARY'].includes(user.role);
  const isAdmin = user.role === 'DEPT_ADMIN';

  useEffect(() => {
    if (showDeptFilter) api.get('/departments').then((r) => setDepartments(r.data)).catch(() => {});
  }, [showDeptFilter]);

  const key = params.toString();
  const load = useCallback(() => {
    setLoading(true);
    setError('');
    const q = { page, page_size: PAGE_SIZE };
    for (const [k, v] of Object.entries(filters)) if (v) q[k] = v;
    api.get('/cases', { params: q })
      .then((r) => setData(r.data))
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(load, [load]);

  function setFilter(name, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    next.delete('page');
    setParams(next);
  }
  function submitSearch(e) {
    e.preventDefault();
    setFilter('search', searchText.trim());
  }
  function reset() {
    setSearchText('');
    setParams(new URLSearchParams());
  }
  function goPage(p) {
    const next = new URLSearchParams(params);
    next.set('page', String(p));
    setParams(next);
  }

  const title = mode === 'all' ? 'All Cases' : 'My Cases';
  const subtitle = mode === 'all'
    ? 'Every High Court case in CCMS, all departments'
    : isAdmin ? `Cases with ${user.department}` : 'Cases currently assigned to you';
  const queues = [
    ...(isAdmin || showDeptFilter ? [['unassigned', 'Awaiting ASO assignment'], ['rejected', 'Rejected by section']] : []),
    ...(showDeptFilter ? [['manual_review', 'Manual routing queue'], ['conflicts', 'Legacy duplicate conflicts']] : []),
  ];

  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <form className="filter-bar" onSubmit={submitSearch} role="search" aria-label="Filter cases">
        <div className="input-group input-group-sm filter-search">
          <label htmlFor="case-search" className="visually-hidden">Search cases</label>
          <input id="case-search" className="form-control" placeholder="Case no., SR no., CNR, petitioner or respondent"
            value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          <button type="submit" className="btn btn-primary" aria-label="Search"><Search size={14} /></button>
        </div>
        {showDeptFilter && (
          <select className="form-select form-select-sm filter-select" aria-label="Department" value={filters.department_id} onChange={(e) => setFilter('department_id', e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
        <select className="form-select form-select-sm filter-select-sm" aria-label="Status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {queues.length > 0 && (
          <select className="form-select form-select-sm filter-select-sm" aria-label="Queue" value={filters.queue} onChange={(e) => setFilter('queue', e.target.value)}>
            <option value="">All queues</option>
            {queues.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}
        <select className="form-select form-select-sm filter-select-sm" aria-label="Hearing" value={filters.hearing_within_days} onChange={(e) => setFilter('hearing_within_days', e.target.value)}>
          <option value="">Any hearing date</option>
          <option value="7">Open, hearing ≤ 7 days</option>
          <option value="30">Open, hearing ≤ 30 days</option>
        </select>
        <select className="form-select form-select-sm filter-select-sm" aria-label="Sort" value={filters.sort} onChange={(e) => setFilter('sort', e.target.value)}>
          <option value="">Newest received</option>
          <option value="hearing">Earliest hearing</option>
        </select>
        <button type="button" className="btn btn-sm btn-light border" onClick={reset}><RotateCcw size={13} className="me-1" aria-hidden="true" />Reset</button>
      </form>

      <section className="panel p-0">
        <ErrorAlert message={error} onRetry={load} />
        {!data && loading && <Loading label="Loading cases…" />}
        {data && (
          <>
            <div className={`table-responsive ${loading ? 'is-loading' : ''}`} aria-busy={loading}>
              <table className="table table-sm table-compact table-hover mb-0">
                <thead>
                  <tr>
                    <th scope="col">Case No.</th>
                    <th scope="col">CNR</th>
                    <th scope="col">E-filed</th>
                    <th scope="col">Respondent (R-1)</th>
                    <th scope="col">Department</th>
                    <th scope="col">Officer</th>
                    <th scope="col">Hearing</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((c) => {
                    const canAssign = isAdmin && ['WITH_DEPARTMENT', 'WITH_ASO'].includes(c.status);
                    return (
                      <tr key={c.id}>
                        <td className="text-nowrap">
                          <Link to={`/cases/${c.id}`}>{c.case_no}</Link>
                          {c.has_assignment_conflict && <span className="badge-flag ms-1" title="Legacy duplicate records with different ASOs">dup</span>}
                        </td>
                        <td className="text-nowrap tiny">{c.cnr}</td>
                        <td className="text-nowrap">{fmtDate(c.efiled_at)}</td>
                        <td className="text-truncate cell-respondent" title={firstRespondent(c.respondents)}>{firstRespondent(c.respondents)}</td>
                        <td className="cell-dept" title={c.department || undefined}>{c.department || <span className="text-muted">Not routed</span>}</td>
                        <td className="text-nowrap">{c.current_aso_id || <span className="text-muted">—</span>}</td>
                        <td><HearingCell date={c.first_hearing_date} days={c.days_to_hearing} open={c.status !== 'COUNTER_FILED'} /></td>
                        <td><StatusBadge status={c.status} /></td>
                        <td className="text-end text-nowrap">
                          <Link to={`/cases/${c.id}`} className="btn btn-sm btn-light border py-0">View</Link>
                          {canAssign && (
                            <button type="button" className="btn btn-sm btn-primary py-0 ms-1" onClick={() => setAssigning(c)} aria-label={`Assign ${c.case_no}`}>
                              <UserPlus size={13} aria-hidden="true" /> {c.current_aso_id ? 'Reassign' : 'Assign'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!data.items.length && <EmptyState message="No cases match these filters." />}
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onChange={goPage} />
          </>
        )}
      </section>

      {assigning && <AssignModal c={assigning} onClose={() => setAssigning(null)} onDone={() => { setAssigning(null); load(); }} />}
    </>
  );
}
