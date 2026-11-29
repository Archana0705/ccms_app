// Case Assistant: ask a plain question about ONE case. Answers come from the open-source LLM via
// Node -> Python RAG, grounded only on that case's history and general CCMS context, with sources.
// Chat history lives only in this component's state.
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { MessageSquareText, Search, Send, Trash2, Star } from 'lucide-react';
import api, { errorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { ErrorAlert, HearingCell, PageHeader, StatusBadge } from '../components/ui';
import { firstRespondent } from '../utils/format';

const SUGGESTED = [
  'Why was this case delayed?',
  'What is the available case history?',
  'Were any notification failures reported?',
  'What issues were reported in the helpdesk?',
];
const DEMO_CASE = 'WP/47321/2026';

function CasePicker({ onPick }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function search(text) {
    setBusy(true);
    setError('');
    try {
      const r = await api.get('/cases', { params: { search: text, page_size: 8 } });
      setResults(r.data.items);
      if (!r.data.items.length) setError('No case found that you can access.');
      return r.data.items;
    } catch (err) {
      setError(errorMessage(err));
      return [];
    } finally {
      setBusy(false);
    }
  }

  async function pickDemo() {
    const items = await search(DEMO_CASE);
    const c = items.find((x) => x.case_no === DEMO_CASE);
    if (c) onPick(c);
  }

  return (
    <div>
      <form className="d-flex gap-2 flex-wrap" onSubmit={(e) => { e.preventDefault(); if (q.trim()) search(q.trim()); }} role="search">
        <label htmlFor="as-search" className="visually-hidden">Search a case</label>
        <input id="as-search" className="form-control form-control-sm flex-grow-1" style={{ maxWidth: 340 }} placeholder="Search case no., CNR, petitioner…"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !q.trim()}><Search size={14} className="me-1" aria-hidden="true" />Search</button>
        <button type="button" className="btn btn-sm btn-outline-primary" onClick={pickDemo} disabled={busy}>
          <Star size={13} className="me-1" aria-hidden="true" />{DEMO_CASE} (demo)
        </button>
      </form>
      {error && <div className="small text-danger mt-1" role="status">{error}</div>}
      {results.length > 0 && (
        <ul className="pick-list mt-2" aria-label="Matching cases">
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className="pick-item" onClick={() => { onPick(c); setResults([]); }}>
                <strong>{c.case_no}</strong> <StatusBadge status={c.status} />
                <span className="tiny text-muted d-block text-truncate">{c.department || 'Not routed'} · {firstRespondent(c.respondents)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Sources({ sources }) {
  if (!sources?.length) return null;
  return (
    <details className="sources mt-1">
      <summary className="tiny">Sources ({sources.filter((s) => s.cited).length} cited of {sources.length} retrieved)</summary>
      <ul className="mb-0 ps-3">
        {sources.map((s) => (
          <li key={s.id} className={`tiny ${s.cited ? '' : 'text-muted'}`}>
            <strong>[{s.id}]</strong> {s.source}{s.ticket_id ? ` · ${s.ticket_id}` : ''}{s.section ? ` · ${s.section}` : ''}{s.date ? ` · ${s.date}` : ''}
            {s.score !== undefined && ` · relevance ${s.score}`}{s.cited ? ' · cited' : ''}
            {s.snippet && <div className="source-snippet">{s.snippet}{s.snippet.length >= 240 ? '…' : ''}</div>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function CaseAssistant() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState(null);
  const endRef = useRef(null);

  useEffect(() => {
    api.get('/assistant/health').then((r) => setHealth(r.data)).catch((err) => setHealth({ status: 'error', message: errorMessage(err) }));
    const id = params.get('case');
    if (id) api.get(`/cases/${id}`).then((r) => setSelected(r.data)).catch(() => {});
  }, [params]);

  // Block body on purpose: newer browsers return a Promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages, busy]);

  function pick(c) {
    setSelected(c);
    setMessages([]);
  }

  async function ask(text) {
    const q = (text ?? question).trim();
    if (!selected || q.length < 3 || busy) return;
    setQuestion('');
    setMessages((m) => [...m, { role: 'user', text: q }]);
    setBusy(true);
    try {
      const r = await api.post('/assistant/ask', { case_id: selected.id, question: q }, { timeout: 240000 });
      setMessages((m) => [...m, { role: 'assistant', ...r.data }]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'error', text: errorMessage(err) }]);
    } finally {
      setBusy(false);
    }
  }

  const listPath = ['CCMS_CELL', 'DEPUTY_SECRETARY'].includes(user.role) ? '/cases' : '/my-cases';
  const healthy = health?.status === 'ok';

  return (
    <>
      <PageHeader title="Case Assistant" subtitle="Ask a plain question about one case. Answers use only that case's history (tickets, conversations, CCMS record) and cite their sources." />
      {health && !healthy && (
        <div className="alert alert-warning py-2 small" role="status">
          The assistant is not fully available: {health.message
            || [health.vector_index !== 'ready' && 'document index missing', health.llm && !health.llm.reachable && 'language model not reachable',
              health.llm?.reachable && !health.llm.model_available && `model ${health.llm.model} not installed`].filter(Boolean).join(', ')}.
        </div>
      )}

      <div className="row g-3">
        <div className="col-lg-4">
          <section className="panel mb-3" aria-labelledby="h-case">
            <h2 id="h-case" className="panel-title">Case</h2>
            <CasePicker onPick={pick} />
            {selected && (
              <dl className="kv-list mt-2">
                <div className="kv"><dt>Case</dt><dd><Link to={`/cases/${selected.id}`}>{selected.case_no}</Link> <StatusBadge status={selected.status} /></dd></div>
                <div className="kv"><dt>Department</dt><dd>{selected.department || 'Not routed'}</dd></div>
                <div className="kv"><dt>ASO</dt><dd>{selected.current_aso_id || 'None'}</dd></div>
                <div className="kv"><dt>Hearing</dt><dd><HearingCell date={selected.first_hearing_date} days={selected.days_to_hearing} open={selected.status !== 'COUNTER_FILED'} /></dd></div>
                <div className="kv"><dt>Respondent</dt><dd className="small">{firstRespondent(selected.respondents)}</dd></div>
              </dl>
            )}
            {!selected && <p className="small text-muted mt-2 mb-0">Search for a case, or pick the demo case. You can only select cases you can open in <Link to={listPath}>your case list</Link>.</p>}
          </section>
          <section className="panel" aria-labelledby="h-sugg">
            <h2 id="h-sugg" className="panel-title">Suggested questions</h2>
            <div className="d-flex flex-wrap gap-1">
              {SUGGESTED.map((s) => (
                <button key={s} type="button" className="btn btn-sm btn-light border text-start" disabled={!selected || busy} onClick={() => ask(s)}>{s}</button>
              ))}
            </div>
          </section>
        </div>

        <div className="col-lg-8">
          <section className="panel chat-panel" aria-labelledby="h-chat">
            <div className="panel-head">
              <h2 id="h-chat" className="panel-title"><span className="ai-badge" aria-hidden="true"><MessageSquareText size={14} /></span>{selected ? `Conversation – ${selected.case_no}` : 'Conversation'}</h2>
              <button type="button" className="btn btn-sm btn-light border" onClick={() => setMessages([])} disabled={!messages.length || busy}>
                <Trash2 size={13} className="me-1" aria-hidden="true" />Clear chat
              </button>
            </div>
            <div className="chat-log" aria-live="polite" aria-busy={busy}>
              {!messages.length && <div className="state-box">{selected ? 'Ask a question below, or use a suggested question.' : 'Select a case to start.'}</div>}
              {messages.map((m, i) => (
                <div key={i} className={`msg msg-${m.role}`}>
                  {m.role === 'user' && <div className="msg-body">{m.text}</div>}
                  {m.role === 'error' && <ErrorAlert message={m.text} />}
                  {m.role === 'assistant' && (
                    <div className={`msg-body ${m.status === 'insufficient_context' ? 'msg-insufficient' : ''}`}>
                      <div className="msg-text">{m.answer}</div>
                      {m.warnings?.length > 0 && <div className="small text-danger mt-1" role="note">⚠ {m.warnings.join(' ')}</div>}
                      <div className="tiny text-muted mt-1">
                        {m.status === 'insufficient_context' ? 'Insufficient information' : 'Answered'} · {m.generated_by === 'llm' ? `generated by ${m.model}` : 'system message (no LLM call)'}
                      </div>
                      <Sources sources={m.sources} />
                    </div>
                  )}
                </div>
              ))}
              {busy && <div className="msg msg-assistant"><div className="msg-body" role="status"><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Searching the case history and generating an answer… (CPU model, may take up to a minute)</div></div>}
              <div ref={endRef} />
            </div>
            <form className="chat-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
              <label htmlFor="as-q" className="visually-hidden">Your question</label>
              <input id="as-q" className="form-control form-control-sm" maxLength={500} placeholder={selected ? `Ask about ${selected.case_no}…` : 'Select a case first'}
                value={question} onChange={(e) => setQuestion(e.target.value)} disabled={!selected || busy} />
              <button type="submit" className="btn btn-sm btn-primary" disabled={!selected || busy || question.trim().length < 3}>
                <Send size={14} className="me-1" aria-hidden="true" />Send
              </button>
            </form>
            <div className="tiny text-muted mt-1">Answers are generated by an open-source model from retrieved documents and can be incomplete – check the cited sources.</div>
          </section>
        </div>
      </div>
    </>
  );
}
