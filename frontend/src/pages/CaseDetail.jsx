import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, FileCheck2, Undo2, UserPlus, GitBranch, History, AlertOctagon } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import AssignModal from '../components/AssignModal';
import Modal from '../components/Modal';
import WorkflowStepper from '../components/WorkflowStepper';
import { EmptyState, ErrorAlert, Field, HearingCell, Loading, StatusBadge } from '../components/ui';
import { EVENT_LABEL, STATUS_LABEL, VIA_LABEL, fmtDate, fmtDateTime, respondentList } from '../utils/format';

// Which actions to offer. The API re-checks every rule; this only hides buttons that would be refused.
function actionsFor(user, c) {
  const a = [];
  const own = user.role === 'DEPT_ADMIN' && c.department_id === user.dept_id;
  const cell = user.role === 'CCMS_CELL';
  const assignedAso = user.role === 'SECTION_ASO' && c.current_aso_id === user.user_id;
  if (cell && ['RECEIVED', 'WITH_DEPARTMENT'].includes(c.status)) a.push('route');
  if ((own || cell) && ['WITH_DEPARTMENT', 'WITH_ASO'].includes(c.status)) a.push('assign');
  if ((own || cell || assignedAso) && c.status === 'WITH_ASO') a.push('file');
  if ((own || assignedAso) && c.status === 'WITH_ASO') a.push('reject');
  if ((own || cell) && c.status === 'WITH_DEPARTMENT') a.push('return');
  return a;
}

export default function CaseDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const notify = useToast();
  const navigate = useNavigate();
  const [c, setC] = useState(null);
  const [history, setHistory] = useState(null);
  const [departments, setDepartments] = useState([]);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // 'assign' | 'file' | 'reject' | 'return' | 'route'
  const openedSent = useRef(false);

  const me = { ...user, dept_id: user.department_id };

  const load = useCallback(() => {
    setError('');
    Promise.all([api.get(`/cases/${id}`), api.get(`/cases/${id}/history`)])
      .then(([a, b]) => { setC(a.data); setHistory(b.data.history); })
      .catch((err) => setError(errorMessage(err)));
  }, [id]);
  useEffect(load, [load]);

  // Record a real "opened by the assigned ASO" event (once per page visit; the API de-duplicates per assignment).
  useEffect(() => {
    if (c && user.role === 'SECTION_ASO' && c.current_aso_id === user.user_id && !openedSent.current) {
      openedSent.current = true;
      api.post(`/cases/${id}/opened`).then((r) => r.data.recorded && api.get(`/cases/${id}/history`).then((h) => setHistory(h.data.history))).catch(() => {});
    }
  }, [c, id, user]);

  useEffect(() => {
    if (user.role === 'CCMS_CELL') api.get('/departments').then((r) => setDepartments(r.data)).catch(() => {});
  }, [user.role]);

  if (error) return (<><BackLink /><ErrorAlert message={error} onRetry={load} /></>);
  if (!c) return <Loading label="Loading case…" />;

  const actions = actionsFor(me, c);
  const done = () => { setDialog(null); load(); };
  // After 'return to cell' (nodal officer) or 'not our subject' (ASO) the user no longer has access to the case.
  const doneAndLeave = () => { setDialog(null); if (['DEPT_ADMIN', 'SECTION_ASO'].includes(user.role)) navigate('/my-cases'); else load(); };
  const activeAsg = c.assignments.find((a) => a.is_active);

  return (
    <>
      <BackLink />
      <div className="case-head">
        <div>
          <h1 className="page-title mb-0">{c.case_no} <StatusBadge status={c.status} /></h1>
          <div className="small text-muted">
            {c.case_type} · {c.court} · SR {c.sr_no} · CNR {c.cnr}
            {c.previous_case_nos?.length > 0 && <> · earlier no. {c.previous_case_nos.join(', ')}</>}
          </div>
        </div>
        <div className="d-flex gap-2 flex-wrap" role="group" aria-label="Case actions">
          {actions.includes('route') && <button type="button" className="btn btn-sm btn-primary" onClick={() => setDialog('route')}><GitBranch size={14} className="me-1" aria-hidden="true" />{c.department_id ? 'Re-route' : 'Route'}</button>}
          {actions.includes('assign') && <button type="button" className="btn btn-sm btn-primary" onClick={() => setDialog('assign')}><UserPlus size={14} className="me-1" aria-hidden="true" />{c.current_aso_id ? 'Reassign ASO' : 'Assign ASO'}</button>}
          {actions.includes('file') && <button type="button" className="btn btn-sm btn-success" onClick={() => setDialog('file')}><FileCheck2 size={14} className="me-1" aria-hidden="true" />Mark counter filed</button>}
          {actions.includes('reject') && <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => setDialog('reject')}><Undo2 size={14} className="me-1" aria-hidden="true" />Not our subject</button>}
          {actions.includes('return') && <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setDialog('return')}><Undo2 size={14} className="me-1" aria-hidden="true" />Return to CCMS cell</button>}
          <a href={`/assistant?case=${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`/assistant?case=${c.id}`); }} className="btn btn-sm btn-light border">Ask the assistant</a>
          {user.role === 'DEPUTY_SECRETARY' && <span className="small text-muted align-self-center">Read-only view</span>}
        </div>
      </div>

      <section className="panel" aria-label="Workflow"><WorkflowStepper c={c} /></section>

      <div className="row g-3 mt-0">
        <div className="col-lg-4">
          <section className="panel h-100" aria-labelledby="h-filing">
            <h2 id="h-filing" className="panel-title">Filing (High Court)</h2>
            <dl className="kv-list">
              <Field label="Petitioner">{c.petitioner_name}</Field>
              <Field label="E-filed">{fmtDateTime(c.efiled_at)}</Field>
              <Field label="SR number issued">{fmtDateTime(c.registered_sr_at)}</Field>
              <Field label="CNR issued">{fmtDateTime(c.cnr_issued_at)}</Field>
              <Field label="Marked govt. case">{fmtDateTime(c.marked_govt_at)}</Field>
              <Field label="In HC middleware">{fmtDateTime(c.hc_created_at)}</Field>
              <Field label="Received in CCMS">{fmtDateTime(c.received_at)} <span className="tiny text-muted">({VIA_LABEL[c.received_via]})</span></Field>
            </dl>
          </section>
        </div>
        <div className="col-lg-4">
          <section className="panel h-100" aria-labelledby="h-resp">
            <h2 id="h-resp" className="panel-title">Respondents</h2>
            <ol className="resp-list">{respondentList(c.respondents).map((r, i) => <li key={i}>{r.replace(/^R-\d+\s*/, '')}</li>)}</ol>
            <h3 className="panel-subtitle">Routing</h3>
            <dl className="kv-list">
              <Field label="Department">{c.department || <span className="text-danger">Not routed</span>}</Field>
              <Field label="Method">{c.routing_method || '—'}{c.routing_confidence ? ` · ${c.routing_confidence}` : ''}</Field>
              <Field label="Detail">{c.routing_note}</Field>
              <Field label="Routed">{fmtDateTime(c.routed_at)}{c.routed_by ? ` by ${c.routed_by}` : ''}</Field>
            </dl>
          </section>
        </div>
        <div className="col-lg-4">
          <section className="panel h-100" aria-labelledby="h-officer">
            <h2 id="h-officer" className="panel-title">Officer and hearing</h2>
            <dl className="kv-list">
              <Field label="Assigned ASO">{c.current_aso_id ? <>{c.current_aso_id}{activeAsg?.designation ? ` – ${activeAsg.designation}` : ''}</> : <span className="text-danger">None</span>}</Field>
              <Field label="Assigned on">{fmtDateTime(activeAsg?.assigned_at)}</Field>
              <Field label="First hearing"><HearingCell date={c.first_hearing_date} days={c.days_to_hearing ?? daysFrom(c.first_hearing_date)} open={c.status !== 'COUNTER_FILED'} /></Field>
              <Field label="Counter due">{fmtDate(c.ca_due_date)}{!c.ca_due_date && c.case_type === 'WMP' ? ' (none for WMP)' : ''}</Field>
              <Field label="Counter filed">{fmtDateTime(c.ca_filed_at)}</Field>
              {c.has_assignment_conflict && <Field label="Data warning"><span className="text-danger small">Legacy CCMS held duplicate records of this case with different ASOs (see below).</span></Field>}
            </dl>
          </section>
        </div>
      </div>

      {c.historical_analysis && <Phase1Panel a={c.historical_analysis} />}

      <section className="panel mt-3" aria-labelledby="h-asg">
        <h2 id="h-asg" className="panel-title">Assignment history</h2>
        {!c.assignments.length ? <EmptyState message="No ASO has been assigned yet." /> : (
          <div className="table-responsive">
            <table className="table table-sm table-compact mb-0">
              <thead><tr><th scope="col">ASO</th><th scope="col">Assigned</th><th scope="col">By</th><th scope="col">Ended</th><th scope="col">Reason</th><th scope="col">Source</th><th scope="col">Note</th></tr></thead>
              <tbody>
                {c.assignments.map((a) => (
                  <tr key={a.id} className={a.is_active ? 'row-active' : ''}>
                    <td className="text-nowrap">{a.aso_user_id}{a.is_active && <span className="badge-active ms-1">active</span>}</td>
                    <td className="text-nowrap">{fmtDateTime(a.assigned_at)}</td>
                    <td>{a.assigned_by || '—'}</td>
                    <td className="text-nowrap">{fmtDateTime(a.ended_at)}</td>
                    <td>{a.end_reason || '—'}</td>
                    <td>{a.source === 'LEGACY' ? `Legacy #${a.legacy_case_id}` : 'CCMS'}</td>
                    <td className="small">{a.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel mt-3" aria-labelledby="h-hist">
        <h2 id="h-hist" className="panel-title"><History size={15} className="me-1" aria-hidden="true" />Status history</h2>
        {!history?.length ? <EmptyState message="No events recorded." /> : (
          <div className="table-responsive">
            <table className="table table-sm table-compact mb-0">
              <thead><tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Department / ASO</th><th scope="col">By</th><th scope="col">Source</th><th scope="col">Note</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="text-nowrap">{fmtDateTime(h.occurred_at)}</td>
                    <td className="text-nowrap">{EVENT_LABEL[h.event] || h.event}</td>
                    <td className="text-nowrap small">{h.from_status !== h.to_status && h.to_status ? `${STATUS_LABEL[h.from_status] || '—'} → ${STATUS_LABEL[h.to_status]}` : '—'}</td>
                    <td className="small">{[h.department, h.aso_user_id].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="small">{h.actor || '—'}</td>
                    <td><span className={`src-tag src-${(h.source || '').toLowerCase()}`}>{h.source === 'LEGACY_IMPORT' ? 'Legacy' : h.source}</span></td>
                    <td className="small">{h.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {c.legacy_records.length > 0 && (
        <section className="panel mt-3" aria-labelledby="h-legacy">
          <h2 id="h-legacy" className="panel-title">Legacy CCMS records ({c.legacy_records.length})</h2>
          <p className="small text-muted mb-2">Rows of the old CCMS for this case, kept unchanged. Flags show data the old fetch job corrupted; the values above come from the High Court.</p>
          <div className="table-responsive">
            <table className="table table-sm table-compact mb-0">
              <thead><tr><th scope="col">Legacy ID</th><th scope="col">Received</th><th scope="col">Via</th><th scope="col">Case no. stored</th><th scope="col">Dept</th><th scope="col">ASO</th><th scope="col">Hearing stored</th><th scope="col">Flags</th></tr></thead>
              <tbody>
                {c.legacy_records.map((l) => (
                  <tr key={l.legacy_case_id}>
                    <td>{l.legacy_case_id}{l.is_primary ? '' : <span className="badge-flag ms-1">duplicate</span>}</td>
                    <td className="text-nowrap">{fmtDateTime(l.received_at)}</td>
                    <td>{l.received_via}</td>
                    <td>{l.case_no}</td>
                    <td className="small">{l.routed_department || 'Not decided'}</td>
                    <td>{l.aso_user_id || '—'}</td>
                    <td className="text-nowrap">{fmtDate(l.first_hearing_date)}</td>
                    <td className="small">
                      {[l.hearing_date_wrong && 'wrong hearing date', l.petitioner_truncated && `name cut: “${l.petitioner_name}”`, l.case_no_stale && 'stale SR number', l.duplicate_cause].filter(Boolean).join('; ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {dialog === 'assign' && <AssignModal c={c} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'route' && <RouteDialog c={c} departments={departments} onClose={() => setDialog(null)} onDone={done} notify={notify} />}
      {['file', 'reject', 'return'].includes(dialog) && <StatusDialog kind={dialog} c={c} onClose={() => setDialog(null)} onDone={dialog === 'file' ? done : doneAndLeave} notify={notify} />}
    </>
  );
}

function daysFrom(date) {
  if (!date) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((new Date(`${date}T00:00:00`) - today) / 86400000);
}

function BackLink() {
  const navigate = useNavigate();
  return (
    <button type="button" className="back-link" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>
      <ArrowLeft size={14} aria-hidden="true" /> Back
    </button>
  );
}

function Phase1Panel({ a }) {
  return (
    <section className="panel legacy-panel mt-3" aria-labelledby="h-p1">
      <h2 id="h-p1" className="panel-title"><AlertOctagon size={15} className="me-1" aria-hidden="true" />Historical investigation – what happened in the legacy system</h2>
      <p className="small mb-2">
        Evidence from the Phase 1 analysis ({a.source}). This describes the <strong>old CCMS</strong> before the rebuild.
        The current status above is from the rebuilt system. Events with no timestamp in the data are shown as not recorded, never guessed.
      </p>
      <div className="row g-3">
        <div className="col-lg-7">
          <table className="table table-sm table-compact mb-0">
            <thead><tr><th scope="col">When (IST)</th><th scope="col">Event</th><th scope="col">Evidence</th></tr></thead>
            <tbody>
              {a.timeline.map((e, i) => (
                <tr key={i} className={e.status === 'NOT DONE' ? 'row-failed' : ''}>
                  <td className="text-nowrap small">{e.timestamp_ist ? fmtDateTime(e.timestamp_ist) : <em>not recorded</em>}</td>
                  <td className="small">
                    <span className={`p1-tag p1-${e.status.replace(/\W+/g, '').toLowerCase()}`}>{e.status}</span> {e.event}
                    <div className="tiny text-muted">{e.detail}</div>
                  </td>
                  <td className="tiny text-muted">{e.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="col-lg-5">
          <h3 className="panel-subtitle">Confirmed failures, in order</h3>
          <ol className="failure-list">
            {a.failures.map((f) => (
              <li key={f.n}><strong>{f.where}</strong> <span className="tiny text-muted">({f.type})</span><div className="small">{f.what}</div></li>
            ))}
          </ol>
          <h3 className="panel-subtitle">Unknown from the data</h3>
          <ul className="small mb-0">{a.unknowns.map((u, i) => <li key={i}>{u}</li>)}</ul>
        </div>
      </div>
    </section>
  );
}

function RouteDialog({ c, departments, onClose, onDone, notify }) {
  const [dept, setDept] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.patch(`/cases/${c.id}/route`, { department_id: Number(dept), note: note || undefined });
      notify('success', `${c.case_no} routed.`);
      onDone();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Route ${c.case_no}`} onClose={onClose} busy={busy} footer={(
      <><button type="button" className="btn btn-sm btn-light border" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="route-form" className="btn btn-sm btn-primary" disabled={busy || !dept}>Confirm routing</button></>
    )}>
      <form id="route-form" onSubmit={submit}>
        <ErrorAlert message={error} />
        <p className="small text-muted mb-2">R-1: {respondentList(c.respondents)[0]}</p>
        <label htmlFor="route-dept" className="form-label small mb-1">Department</label>
        <select id="route-dept" className="form-select form-select-sm mb-2" value={dept} onChange={(e) => setDept(e.target.value)} required>
          <option value="">Select a department…</option>
          {departments.map((d) => <option key={d.id} value={d.id} disabled={d.id === c.department_id}>{d.name}</option>)}
        </select>
        <label htmlFor="route-note" className="form-label small mb-1">Note (optional)</label>
        <input id="route-note" className="form-control form-control-sm" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </form>
    </Modal>
  );
}

const STATUS_DIALOG = {
  file: { to: 'COUNTER_FILED', title: 'Mark counter affidavit filed', button: 'Mark filed', note: false, text: 'Confirm that the counter affidavit has been filed in court. This is final.' },
  reject: { to: 'WITH_DEPARTMENT', title: 'Not our subject – return to nodal officer', button: 'Return to nodal officer', note: true, text: 'The case goes back to the nodal officer, who must reassign it. Give the reason.' },
  return: { to: 'RECEIVED', title: 'Return to CCMS cell (wrong department)', button: 'Return to CCMS cell', note: true, text: 'The case leaves your department and goes to the CCMS manual routing queue. Give the reason.' },
};

function StatusDialog({ kind, c, onClose, onDone, notify }) {
  const cfg = STATUS_DIALOG[kind];
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      await api.patch(`/cases/${c.id}/status`, { status: cfg.to, note: note || undefined });
      notify('success', `${c.case_no}: ${STATUS_LABEL[cfg.to]}.`);
      onDone();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`${cfg.title} – ${c.case_no}`} onClose={onClose} busy={busy} footer={(
      <><button type="button" className="btn btn-sm btn-light border" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="status-form" className={`btn btn-sm ${kind === 'file' ? 'btn-success' : 'btn-danger'}`} disabled={busy || (cfg.note && !note.trim())}>
          {busy && <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" />}{cfg.button}
        </button></>
    )}>
      <form id="status-form" onSubmit={submit}>
        <ErrorAlert message={error} />
        <p className="small mb-2">{cfg.text}</p>
        <label htmlFor="status-note" className="form-label small mb-1">{cfg.note ? 'Reason (required)' : 'Note (optional)'}</label>
        <textarea id="status-note" className="form-control form-control-sm" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} required={cfg.note} />
      </form>
    </Modal>
  );
}
