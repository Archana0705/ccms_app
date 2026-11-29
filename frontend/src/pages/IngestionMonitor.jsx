// Fetch-job history, checkpoint, and a Run Fetch button (CCMS cell only; the API enforces it too).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw, ScanSearch } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState, ErrorAlert, Loading, PageHeader, Pagination } from '../components/ui';
import { fmtDateTime } from '../utils/format';

const PAGE_SIZE = 20;
const LONG = { timeout: 300000 }; // a run may retry a slow middleware several times

export default function IngestionMonitor() {
  const { user } = useAuth();
  const notify = useToast();
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(null); // 'fetch' | 'reconcile' | 'check'
  const [lastResult, setLastResult] = useState(null);
  const [report, setReport] = useState(null);
  const canRun = user.role === 'CCMS_CELL';
  const inFlight = useRef(false); // blocks double clicks before React re-renders the disabled button

  const load = useCallback(() => {
    setError('');
    api.get('/ingestion/history', { params: { page, page_size: PAGE_SIZE } })
      .then((r) => setData(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, [page]);
  useEffect(load, [load]);

  async function run(kind) {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(kind);
    try {
      const res = kind === 'fetch' ? await api.post('/ingestion/run', null, LONG) : await api.post('/ingestion/reconciliation', null, LONG);
      setLastResult(res.data);
      notify('success', `Run ${res.data.runId} succeeded: ${res.data.fetched} fetched, ${res.data.inserted} new, ${res.data.updated} updated.`);
    } catch (err) {
      const body = err.response?.data;
      if (body?.runId) setLastResult(body);
      notify('error', body?.status === 'SKIPPED' ? 'Another run is already in progress.' : `Fetch failed: ${body?.error || errorMessage(err)}. The checkpoint was not moved; the next run will cover this window.`);
    } finally {
      inFlight.current = false;
      setRunning(null);
      setPage(1);
      load();
    }
  }

  async function check() {
    setRunning('check');
    try {
      const res = await api.get('/ingestion/reconciliation', LONG);
      setReport(res.data);
    } catch (err) {
      notify('error', errorMessage(err));
    } finally {
      setRunning(null);
    }
  }

  if (error) return <ErrorAlert message={error} onRetry={load} />;
  if (!data) return <Loading label="Loading fetch history…" />;
  const t = data.totals;
  const last = data.runs[0];
  const cp = data.checkpoints[0];

  return (
    <>
      <PageHeader title="Ingestion Monitor" subtitle="High Court middleware → CCMS. Runs every 2 hours with retries; nightly reconciliation at 02:30.">
        <button type="button" className="btn btn-sm btn-light border" onClick={load} disabled={!!running}><RefreshCw size={14} className="me-1" aria-hidden="true" />Refresh</button>
        <button type="button" className="btn btn-sm btn-light border" onClick={check} disabled={!!running}>
          {running === 'check' ? <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" /> : <ScanSearch size={14} className="me-1" aria-hidden="true" />}Check reconciliation
        </button>
        {canRun && (
          <>
            <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => run('reconcile')} disabled={!!running}>
              {running === 'reconcile' && <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" />}Run full reconciliation
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => run('fetch')} disabled={!!running} aria-busy={running === 'fetch'}>
              {running === 'fetch' ? <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" /> : <Play size={14} className="me-1" aria-hidden="true" />}
              {running === 'fetch' ? 'Fetching…' : 'Run fetch'}
            </button>
          </>
        )}
      </PageHeader>
      {running && running !== 'check' && <div className="alert alert-info py-2 small" role="status">Run in progress. If the middleware is slow or failing, the job retries up to 3 times – this can take a minute or two.</div>}

      <section className="stat-grid" aria-label="Ingestion totals">
        <div className="stat-card">
          <div className="stat-label">Last run</div>
          <div className="stat-value-sm">{last ? <span className={`run-${last.status.toLowerCase()}`}>{last.status}</span> : '—'}</div>
          <div className="stat-hint">{last ? `#${last.id} · ${fmtDateTime(last.started_at)}` : 'no runs yet'}</div>
        </div>
        <div className="stat-card"><div className="stat-label">Runs</div><div className="stat-value">{t.runs}</div><div className="stat-hint">{t.success} ok · {t.failed} failed · {t.skipped} skipped</div></div>
        <div className="stat-card"><div className="stat-label">New cases inserted</div><div className="stat-value">{Number(t.inserted).toLocaleString()}</div><div className="stat-hint">{t.recovered_by_reconciliation} by reconciliation</div></div>
        <div className="stat-card"><div className="stat-label">Recovered missing cases</div><div className="stat-value">{Number(t.cases_received_by_new_ingestion).toLocaleString()}</div><div className="stat-hint">never received by legacy CCMS</div></div>
        <div className="stat-card"><div className="stat-label">Duplicates skipped</div><div className="stat-value">{(Number(t.duplicates_in_responses) + Number(t.already_stored_skipped)).toLocaleString()}</div><div className="stat-hint">{Number(t.duplicates_in_responses).toLocaleString()} re-sent in responses · {Number(t.already_stored_skipped).toLocaleString()} already stored</div></div>
        <div className="stat-card"><div className="stat-label">Checkpoint</div><div className="stat-value-sm">{cp ? fmtDateTime(cp.last_until) : '—'}</div><div className="stat-hint">moves only after a successful run</div></div>
      </section>

      {lastResult && (
        <div className={`alert ${lastResult.status === 'SUCCESS' ? 'alert-success' : 'alert-danger'} py-2 small`} role="status">
          <strong>Run #{lastResult.runId}: {lastResult.status}</strong>
          {lastResult.window && <> · window ({lastResult.window.since}, {lastResult.window.until}]</>}
          {lastResult.status === 'SUCCESS'
            ? <> · {lastResult.raw_records} records received, {lastResult.fetched} unique, {lastResult.inserted} new, {lastResult.updated} updated, {lastResult.unchanged} already stored, {lastResult.routed} routed{lastResult.new_case_nos?.length ? ` · new: ${lastResult.new_case_nos.slice(0, 10).join(', ')}` : ''}</>
            : <> · {lastResult.error}</>}
        </div>
      )}

      {report && (
        <section className="panel mb-3" aria-labelledby="h-rec">
          <h2 id="h-rec" className="panel-title">Reconciliation (read-only) – as of {report.as_of}</h2>
          <div className="featured-grid">
            <div><div className="kv-label">High Court records</div>{report.hc_total.toLocaleString()}</div>
            <div><div className="kv-label">CCMS cases</div>{report.ccms_total.toLocaleString()}</div>
            <div><div className="kv-label">Missing in CCMS</div><span className={report.missing_in_ccms_count ? 'text-danger fw-semibold' : ''}>{report.missing_in_ccms_count}</span></div>
            <div><div className="kv-label">Case no. mismatches</div>{report.case_no_mismatch_count}</div>
            <div><div className="kv-label">Hearing date mismatches</div>{report.hearing_date_mismatch_count}</div>
            <div><div className="kv-label">Legacy duplicate groups</div>{report.legacy_data_quality.duplicate_groups} ({report.legacy_data_quality.assignment_conflicts} with conflicting ASOs)</div>
          </div>
          {report.missing_in_ccms_count > 0 && <p className="small mt-2 mb-0">Missing: {report.missing_in_ccms.slice(0, 20).map((m) => m.case_no).join(', ')}{canRun ? ' – use “Run full reconciliation” to recover them.' : ''}</p>}
        </section>
      )}

      <section className="panel p-0" aria-labelledby="h-runs">
        <h2 id="h-runs" className="panel-title px-3 pt-2">Fetch execution history</h2>
        {!data.runs.length ? <EmptyState message="No fetch runs yet." /> : (
          <>
            <div className="table-responsive">
              <table className="table table-sm table-compact mb-0">
                <thead>
                  <tr>
                    <th scope="col">#</th><th scope="col">Started</th><th scope="col">Trigger</th><th scope="col">Window (IST)</th><th scope="col">Status</th>
                    <th scope="col" className="text-end">Attempts</th><th scope="col" className="text-end">Received</th><th scope="col" className="text-end">Unique</th>
                    <th scope="col" className="text-end">New</th><th scope="col" className="text-end">Updated</th><th scope="col" className="text-end">Already stored</th>
                    <th scope="col" className="text-end">Routed</th><th scope="col">Error</th>
                  </tr>
                </thead>
                <tbody>
                  {data.runs.map((r) => (
                    <tr key={r.id}>
                      <td>{r.id}</td>
                      <td className="text-nowrap">{fmtDateTime(r.started_at)}</td>
                      <td>{r.trigger}</td>
                      <td className="text-nowrap small">{r.window_since ? `${fmtDateTime(r.window_since)} → ${fmtDateTime(r.window_until)}` : '—'}</td>
                      <td><span className={`run-${r.status.toLowerCase()}`}>{r.status}</span></td>
                      <td className="text-end tabular">{r.attempts}</td>
                      <td className="text-end tabular">{r.raw_records || '—'}</td>
                      <td className="text-end tabular">{r.fetched}</td>
                      <td className="text-end tabular fw-semibold">{r.inserted}</td>
                      <td className="text-end tabular">{r.updated}</td>
                      <td className="text-end tabular">{r.unchanged}</td>
                      <td className="text-end tabular">{r.routed}</td>
                      <td className="small text-danger">{r.error_message || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={Number(t.runs)} onChange={setPage} />
          </>
        )}
      </section>
    </>
  );
}
