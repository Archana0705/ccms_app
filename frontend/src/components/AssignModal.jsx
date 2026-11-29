// Assign / reassign a case to a section ASO of the case's department.
import { useEffect, useState } from 'react';
import api, { errorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import Modal from './Modal';
import { ErrorAlert, Loading } from './ui';

export default function AssignModal({ c, onClose, onDone }) {
  const notify = useToast();
  const [asos, setAsos] = useState(null);
  const [asoId, setAsoId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/users', { params: { role: 'SECTION_ASO', department_id: c.department_id, page_size: 100 } })
      .then((res) => setAsos(res.data.items.filter((u) => u.is_active)))
      .catch((err) => setError(errorMessage(err)));
  }, [c.department_id]);

  async function submit(e) {
    e.preventDefault();
    if (!asoId) return setError('Select an ASO.');
    setBusy(true);
    setError('');
    try {
      await api.patch(`/cases/${c.id}/assign`, { aso_user_id: asoId, note: note || undefined });
      notify('success', `${c.case_no} assigned to ${asoId}.`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const isReassign = !!c.current_aso_id;
  return (
    <Modal title={`${isReassign ? 'Reassign' : 'Assign'} ASO – ${c.case_no}`} onClose={onClose} busy={busy}
      footer={(
        <>
          <button type="button" className="btn btn-sm btn-light border" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="assign-form" className="btn btn-sm btn-primary" disabled={busy || !asos}>
            {busy && <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" />}
            {isReassign ? 'Reassign' : 'Assign'}
          </button>
        </>
      )}>
      <form id="assign-form" onSubmit={submit}>
        <p className="small text-muted mb-2">
          Department: <strong>{c.department}</strong>
          {isReassign && <> · currently with <strong>{c.current_aso_id}</strong></>}
        </p>
        <ErrorAlert message={error} />
        {!asos && !error && <Loading label="Loading ASOs…" />}
        {asos && (
          <>
            <label htmlFor="aso" className="form-label small mb-1">Section ASO</label>
            <select id="aso" className="form-select form-select-sm mb-2" value={asoId} onChange={(e) => setAsoId(e.target.value)} required>
              <option value="">Select an ASO…</option>
              {asos.map((u) => (
                <option key={u.user_id} value={u.user_id} disabled={u.user_id === c.current_aso_id}>
                  {u.user_id} – {u.designation} ({u.open_assigned_cases} open)
                  {u.user_id === c.current_aso_id ? ' – current' : ''}
                </option>
              ))}
            </select>
            <label htmlFor="assign-note" className="form-label small mb-1">Note (optional)</label>
            <input id="assign-note" className="form-control form-control-sm" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </>
        )}
      </form>
    </Modal>
  );
}
