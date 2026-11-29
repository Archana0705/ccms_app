// CCMS cell: route cases the router could not match, and check cases routed with MEDIUM confidence.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { EmptyState, ErrorAlert, HearingCell, Loading, PageHeader, Pagination, StatusBadge } from '../components/ui';
import { firstRespondent } from '../utils/format';

const PAGE_SIZE = 20;

function RoutingTable({ queue, title, description, emptyText, departments }) {
  const notify = useToast();
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState({});
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(() => {
    setError('');
    api.get('/cases', { params: { queue, page, page_size: PAGE_SIZE, sort: 'hearing' } })
      .then((r) => setData(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, [queue, page]);
  useEffect(load, [load]);

  async function confirm(c) {
    const deptId = Number(choice[c.id] || c.department_id);
    if (!deptId) return;
    setBusyId(c.id);
    try {
      if (deptId === c.department_id) {
        notify('info', `${c.case_no} kept with ${c.department}.`);
      } else {
        await api.patch(`/cases/${c.id}/route`, { department_id: deptId, note: 'Routed by CCMS cell from Routing Review' });
        notify('success', `${c.case_no} routed.`);
      }
      load();
    } catch (err) {
      notify('error', `${c.case_no}: ${errorMessage(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel p-0 mb-3" aria-labelledby={`q-${queue}`}>
      <div className="panel-head px-3 pt-2">
        <div>
          <h2 id={`q-${queue}`} className="panel-title mb-0">{title} {data && <span className="text-muted">({data.total})</span>}</h2>
          <div className="small text-muted">{description}</div>
        </div>
      </div>
      <ErrorAlert message={error} onRetry={load} />
      {!data && !error && <Loading />}
      {data && !data.items.length && <EmptyState message={emptyText} />}
      {data && data.items.length > 0 && (
        <>
          <div className="table-responsive">
            <table className="table table-sm table-compact mb-0">
              <thead>
                <tr>
                  <th scope="col">Case No.</th><th scope="col">Respondent (R-1)</th><th scope="col">Current</th>
                  <th scope="col">Routing issue</th><th scope="col">Hearing</th><th scope="col" className="w-25">Department</th><th scope="col" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((c) => (
                  <tr key={c.id}>
                    <td className="text-nowrap"><Link to={`/cases/${c.id}`}>{c.case_no}</Link></td>
                    <td className="small cell-respondent-wide">{firstRespondent(c.respondents)}</td>
                    <td className="small">{c.department ? <>{c.department}<div><StatusBadge status={c.status} /></div></> : <StatusBadge status={c.status} />}</td>
                    <td className="small">{c.routing_note || '—'}{c.routing_method && <div className="tiny text-muted">{c.routing_method} · {c.routing_confidence}</div>}</td>
                    <td><HearingCell date={c.first_hearing_date} days={c.days_to_hearing} /></td>
                    <td>
                      <label className="visually-hidden" htmlFor={`dept-${c.id}`}>Department for {c.case_no}</label>
                      <select id={`dept-${c.id}`} className="form-select form-select-sm" value={choice[c.id] ?? (c.department_id || '')}
                        onChange={(e) => setChoice((s) => ({ ...s, [c.id]: e.target.value }))}>
                        <option value="">Select…</option>
                        {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                    </td>
                    <td className="text-end">
                      <button type="button" className="btn btn-sm btn-primary text-nowrap" disabled={busyId === c.id || !(choice[c.id] || c.department_id)} onClick={() => confirm(c)}>
                        {busyId === c.id ? <span className="spinner-border spinner-border-sm" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />} Confirm
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onChange={setPage} />
        </>
      )}
    </section>
  );
}

export default function RoutingReview() {
  const [departments, setDepartments] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    api.get('/departments').then((r) => setDepartments(r.data)).catch((err) => setError(errorMessage(err)));
  }, []);
  return (
    <>
      <PageHeader title="Routing Review" subtitle="Cases the router could not place, and automatic routes worth a second look" />
      <ErrorAlert message={error} />
      <RoutingTable queue="manual_review" departments={departments} title="Manual routing queue"
        description="Status RECEIVED: respondent not matched to a department, or returned by a department as not theirs."
        emptyText="No cases are waiting for manual routing." />
      <RoutingTable queue="low_confidence" departments={departments} title="Routed with medium confidence, no ASO yet"
        description="Typo matches and cases routed by a later respondent because R-1 is not a State party. Confirm or change the department."
        emptyText="No medium-confidence routes awaiting review." />
    </>
  );
}
