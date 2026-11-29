import { Link } from 'react-router-dom';
import { Construction } from 'lucide-react';
import { PageHeader } from '../components/ui';
import { useAuth } from '../context/AuthContext';

// Navigation placeholders for features planned in later phases.
const PAGES = {
  'ai-routing': {
    title: 'AI Routing',
    text: 'A Python service will propose a department for a raw e-filing before the Registry marks it as a government case, prioritising never missing a State respondent.',
  },
  assistant: {
    title: 'Case Assistant',
    text: 'An open-source LLM over a small vector store of each case’s history (status events, tickets, messages) will answer plain questions about one case.',
  },
  'hearing-alerts': {
    title: 'Hearing Alerts',
    text: 'Alerts to nodal officers and ASOs (WhatsApp) when a case is assigned or its hearing is close and nobody is working on it.',
    link: { to: 'hearing_within_days=7&sort=hearing', label: 'Meanwhile: open cases with a hearing in the next 7 days' },
  },
};

export default function Placeholder({ page }) {
  const p = PAGES[page];
  const { user } = useAuth();
  const listPath = ['CCMS_CELL', 'DEPUTY_SECRETARY'].includes(user.role) ? '/cases' : '/my-cases';
  return (
    <>
      <PageHeader title={p.title} subtitle="Planned for a later phase" />
      <section className="panel p-4">
        <div className="d-flex gap-3 align-items-start">
          <Construction size={22} className="text-muted flex-shrink-0" aria-hidden="true" />
          <div>
            <p className="mb-2">{p.text}</p>
            <p className="small text-muted mb-0">Not implemented yet – no data on this screen is simulated.</p>
            {p.link && <Link to={`${listPath}?${p.link.to}`} className="small d-inline-block mt-2">{p.link.label}</Link>}
          </div>
        </div>
      </section>
    </>
  );
}
