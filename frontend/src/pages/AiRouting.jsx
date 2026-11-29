// AI Routing: advisory department suggestion for a raw e-filing (Python service via the Node API).
// Nothing here changes a case - suggestions only.
import { useCallback, useEffect, useState } from 'react';
import { Bot, Sparkles, RotateCcw } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { EmptyState, ErrorAlert, Loading, PageHeader, Pagination } from '../components/ui';
import { firstRespondent } from '../utils/format';

const EMPTY = { filing_id: '', court: '', case_type: '', petitioner: '', respondents: '', prayer: '' };
const PAGE_SIZE = 20;
const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);

function ConfidenceBar({ value, low }) {
  return (
    <span className="d-inline-flex align-items-center gap-1 text-nowrap">
      <span className="conf-track" aria-hidden="true"><span className={`conf-fill ${low ? 'conf-low' : ''}`} style={{ width: `${Math.round(value * 100)}%` }} /></span>
      <span className="tabular small">{Math.round(value * 100)}%</span>
    </span>
  );
}

function Result({ r }) {
  return (
    <div className={`ai-result ${r.manual_review ? 'ai-review' : ''}`} role="status" aria-live="polite">
      <div className="featured-grid">
        <div><div className="kv-label">State respondent</div><strong className={r.is_state_respondent ? '' : 'text-muted'}>{r.is_state_respondent ? 'Yes' : 'No'}</strong> <span className="small text-muted">({pct(r.state_probability)} model)</span></div>
        <div><div className="kv-label">Suggested department</div><strong>{r.suggested_department || '—'}</strong>{r.department_id && <span className="tiny text-muted"> · id {r.department_id}</span>}</div>
        <div><div className="kv-label">Confidence</div><ConfidenceBar value={r.confidence} low={r.manual_review} /></div>
        <div><div className="kv-label">Manual review</div>{r.manual_review ? <span className="badge-flag">required</span> : <span className="small">not needed</span>}</div>
      </div>
      <div className="small mt-2"><strong>Reason:</strong> {r.reason || '—'}</div>
      {r.review_reasons?.length > 0 && <div className="small text-danger mt-1"><strong>Why review:</strong> {r.review_reasons.join('; ')}</div>}
      {r.alternatives?.length > 0 && (
        <div className="tiny text-muted mt-1">Model ranking: {r.alternatives.map((a) => `${a.department} ${pct(a.probability)}`).join(' · ')}</div>
      )}
      <div className="tiny text-muted mt-1">Advisory only – it does not change any case. Method: {r.method}.</div>
    </div>
  );
}

function MetricRow({ label, m }) {
  return (
    <tr>
      <th scope="row" className="fw-normal">{label}</th>
      <td className="text-end tabular">{pct(m.accuracy)}</td>
      <td className="text-end tabular">{pct(m.precision)}</td>
      <td className="text-end tabular fw-semibold">{pct(m.recall)}</td>
      <td className="text-end tabular">{pct(m.f1)}</td>
      <td className="text-end tabular fw-semibold">{m.false_negatives}</td>
      <td className="text-end tabular">{m.false_positives}</td>
    </tr>
  );
}

function Evaluation({ ev }) {
  const main = ev;
  const stress = ev.stress_test_unseen_respondents;
  return (
    <section className="panel mb-3" aria-labelledby="h-eval">
      <h2 id="h-eval" className="panel-title">Model evaluation (labelled e-filings, held-out data)</h2>
      <p className="small text-muted mb-2">
        {ev.model?.algorithm}. Trained on {main.split.train_rows} rows, tested on {main.split.test_rows} unseen rows
        ({main.split.shared_texts_between_train_and_test} identical texts shared – duplicates kept on one side to prevent leakage).
        The stress test holds out whole respondent offices the model never saw.
      </p>
      <div className="table-responsive">
        <table className="table table-sm table-compact mb-2">
          <thead><tr><th scope="col">State respondent detection</th><th scope="col" className="text-end">Accuracy</th><th scope="col" className="text-end">Precision</th><th scope="col" className="text-end">Recall</th><th scope="col" className="text-end">F1</th><th scope="col" className="text-end">Missed State (FN)</th><th scope="col" className="text-end">False alarms (FP)</th></tr></thead>
          <tbody>
            <MetricRow label={`Held-out test (${main.split.test_rows} rows) – hybrid`} m={main.state_respondent_hybrid} />
            <MetricRow label="Held-out test – model only" m={main.state_respondent_model_only} />
            {stress && <MetricRow label={`Unseen offices (${stress.split.test_rows} rows) – hybrid`} m={stress.state_respondent_hybrid} />}
          </tbody>
        </table>
      </div>
      <div className="featured-grid">
        <div><div className="kv-label">Department accuracy (held-out)</div>{pct(main.department.accuracy)} <span className="tiny text-muted">macro F1 {pct(main.department.macro_f1)}, {main.department.evaluated_rows} State rows</span></div>
        {stress && <div><div className="kv-label">Department accuracy (unseen offices)</div>{pct(stress.department.accuracy)} <span className="tiny text-muted">{stress.department.evaluated_rows} State rows</span></div>}
        <div><div className="kv-label">Flagged for review (held-out)</div>{main.manual_review.flagged} ({main.manual_review.flagged_pct}%)</div>
        {stress && <div><div className="kv-label">Flagged (unseen offices)</div>{stress.manual_review.flagged} ({stress.manual_review.flagged_pct}%) – {stress.manual_review.flagged_that_were_wrong_or_missed} of them were wrong</div>}
      </div>
      <p className="tiny text-muted mb-0 mt-2">
        Recall is prioritised: on unseen respondents the system prefers a false alarm (flagged for review) to a missed State case.
        The labelled data is synthetic and repetitive, so real-world accuracy will be lower than the held-out figures.
      </p>
    </section>
  );
}

export default function AiRouting() {
  const [form, setForm] = useState(EMPTY);
  const [result, setResult] = useState(null);
  const [predicting, setPredicting] = useState(false);
  const [predictError, setPredictError] = useState('');
  const [ev, setEv] = useState(null);
  const [evError, setEvError] = useState('');
  const [list, setList] = useState(null);
  const [listError, setListError] = useState('');
  const [page, setPage] = useState(1);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [samples, setSamples] = useState([]);

  useEffect(() => {
    api.get('/ai/evaluation').then((r) => setEv(r.data)).catch((err) => setEvError(errorMessage(err)));
    api.get('/ai/predictions', { params: { page_size: 100 } }).then((r) => setSamples(r.data.items)).catch(() => {});
  }, []);

  const loadList = useCallback(() => {
    setListError('');
    api.get('/ai/predictions', { params: { page, page_size: PAGE_SIZE, review_only: reviewOnly || undefined } })
      .then((r) => setList(r.data))
      .catch((err) => setListError(errorMessage(err)));
  }, [page, reviewOnly]);
  useEffect(loadList, [loadList]);

  function loadSample(p) {
    setForm({ filing_id: p.filing_id, court: p.court, case_type: p.case_type, petitioner: p.petitioner, respondents: p.respondents, prayer: p.prayer });
    setResult(null);
    setPredictError('');
    document.getElementById('ai-respondents')?.focus();
  }

  async function submit(e) {
    e.preventDefault();
    setPredicting(true);
    setPredictError('');
    setResult(null);
    try {
      const r = await api.post('/ai/predict', form);
      setResult(r.data);
    } catch (err) {
      setPredictError(errorMessage(err));
    } finally {
      setPredicting(false);
    }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const threshold = list?.summary?.low_confidence_threshold ?? 0.8;

  return (
    <>
      <PageHeader title="AI Routing" subtitle="Advisory department suggestion for a raw e-filing, before the Registry marks it a government case" />

      <div className="row g-3 mb-3">
        <div className="col-lg-6">
          <section className="panel h-100" aria-labelledby="h-form">
            <h2 id="h-form" className="panel-title"><Bot size={15} className="me-1" aria-hidden="true" />E-filing</h2>
            <form onSubmit={submit}>
              <label htmlFor="ai-sample" className="form-label small mb-1">Load a sample from the unlabelled e-filings (least confident first)</label>
              <select id="ai-sample" className="form-select form-select-sm mb-2" value=""
                onChange={(e) => { const p = samples.find((s) => s.filing_id === e.target.value); if (p) loadSample(p); }}>
                <option value="">Select a sample…</option>
                {samples.map((s) => <option key={s.filing_id} value={s.filing_id}>{s.filing_id} – {firstRespondent(s.respondents).slice(0, 70)}</option>)}
              </select>
              <div className="row g-2">
                <div className="col-sm-4">
                  <label htmlFor="ai-id" className="form-label small mb-1">Filing ID</label>
                  <input id="ai-id" className="form-control form-control-sm" maxLength={40} value={form.filing_id} onChange={set('filing_id')} />
                </div>
                <div className="col-sm-4">
                  <label htmlFor="ai-court" className="form-label small mb-1">Court</label>
                  <select id="ai-court" className="form-select form-select-sm" value={form.court} onChange={set('court')}>
                    <option value="">—</option><option>Madras</option><option>Madurai Bench</option>
                  </select>
                </div>
                <div className="col-sm-4">
                  <label htmlFor="ai-type" className="form-label small mb-1">Case type</label>
                  <select id="ai-type" className="form-select form-select-sm" value={form.case_type} onChange={set('case_type')}>
                    <option value="">—</option>{['WP', 'WA', 'CRP', 'CONT P', 'WMP'].map((t) => <option key={t}>{t}</option>)}
                  </select>
                </div>
              </div>
              <label htmlFor="ai-pet" className="form-label small mb-1 mt-2">Petitioner</label>
              <input id="ai-pet" className="form-control form-control-sm" maxLength={200} value={form.petitioner} onChange={set('petitioner')} />
              <label htmlFor="ai-respondents" className="form-label small mb-1 mt-2">Respondents (required) – “R-1 …; R-2 …”</label>
              <textarea id="ai-respondents" className="form-control form-control-sm" rows={3} maxLength={4000} required value={form.respondents} onChange={set('respondents')} />
              <label htmlFor="ai-prayer" className="form-label small mb-1 mt-2">Prayer</label>
              <textarea id="ai-prayer" className="form-control form-control-sm" rows={2} maxLength={4000} value={form.prayer} onChange={set('prayer')} />
              <div className="d-flex gap-2 mt-2">
                <button type="submit" className="btn btn-sm btn-primary" disabled={predicting || form.respondents.trim().length < 3}>
                  {predicting ? <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" /> : <Sparkles size={14} className="me-1" aria-hidden="true" />}Predict department
                </button>
                <button type="button" className="btn btn-sm btn-light border" onClick={() => { setForm(EMPTY); setResult(null); setPredictError(''); }}>
                  <RotateCcw size={13} className="me-1" aria-hidden="true" />Clear
                </button>
              </div>
            </form>
          </section>
        </div>
        <div className="col-lg-6">
          <section className="panel h-100" aria-labelledby="h-result">
            <h2 id="h-result" className="panel-title"><Sparkles size={15} className="me-1" aria-hidden="true" />Prediction</h2>
            <ErrorAlert message={predictError} />
            {predicting && <Loading label="Asking the AI routing service…" />}
            {!predicting && !result && !predictError && <EmptyState message="Enter respondents (or load a sample) and press Predict department." />}
            {result && <Result r={result} />}
          </section>
        </div>
      </div>

      <ErrorAlert message={evError} />
      {!ev && !evError && <Loading label="Loading evaluation…" />}
      {ev && <Evaluation ev={ev} />}

      <section className="panel p-0" aria-labelledby="h-unl">
        <div className="panel-head px-3 pt-2 flex-wrap">
          <div>
            <h2 id="h-unl" className="panel-title mb-0">Predictions for the 500 unlabelled e-filings</h2>
            {list && (
              <div className="small text-muted">
                {list.summary.predicted_state} predicted State · {list.summary.predicted_non_state} non-State · {list.summary.manual_review} need review ·
                {' '}{list.summary.same_text_in_training} have text identical to a labelled filing. No accuracy shown: true labels are not provided.
              </div>
            )}
          </div>
          <div className="form-check form-switch mb-0">
            <input id="ai-review-only" className="form-check-input" type="checkbox" checked={reviewOnly} onChange={(e) => { setReviewOnly(e.target.checked); setPage(1); }} />
            <label htmlFor="ai-review-only" className="form-check-label small">Only uncertain (review or confidence &lt; {Math.round(threshold * 100)}%)</label>
          </div>
        </div>
        <ErrorAlert message={listError} onRetry={loadList} />
        {!list && !listError && <Loading />}
        {list && (
          <>
            <div className="table-responsive">
              <table className="table table-sm table-compact mb-0">
                <thead><tr><th scope="col">Filing</th><th scope="col">Respondent (R-1)</th><th scope="col">State?</th><th scope="col">Suggested department</th><th scope="col">Confidence</th><th scope="col">Review</th><th scope="col">Reason</th><th scope="col" /></tr></thead>
                <tbody>
                  {list.items.map((p) => {
                    const uncertain = p.manual_review || p.confidence < threshold;
                    return (
                      <tr key={p.filing_id} className={uncertain ? 'row-uncertain' : ''}>
                        <td className="text-nowrap">{p.filing_id}<div className="tiny text-muted">{p.case_type} · {p.court}</div></td>
                        <td className="small cell-respondent" title={p.respondents}>{firstRespondent(p.respondents)}</td>
                        <td>{p.is_state_respondent ? 'Yes' : <span className="text-muted">No</span>}</td>
                        <td className="small cell-dept" title={p.suggested_department || ''}>{p.suggested_department || '—'}</td>
                        <td><ConfidenceBar value={p.confidence} low={uncertain} /></td>
                        <td>{p.manual_review ? <span className="badge-flag">review</span> : uncertain ? <span className="tiny hint-danger">low</span> : ''}</td>
                        <td className="tiny text-muted cell-respondent-wide" title={[p.reason, ...(p.review_reasons || [])].join('; ')}>{(p.review_reasons?.[0] || p.reason || '').slice(0, 110)}</td>
                        <td><button type="button" className="btn btn-sm btn-link p-0" onClick={() => loadSample(p)} aria-label={`Load ${p.filing_id} into the form`}>Use</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!list.items.length && <EmptyState message="No predictions match." />}
            <Pagination page={page} pageSize={PAGE_SIZE} total={list.total} onChange={setPage} />
          </>
        )}
      </section>
    </>
  );
}
