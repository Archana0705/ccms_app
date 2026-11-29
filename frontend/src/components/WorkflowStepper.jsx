// Received -> With Department -> With ASO -> Counter Filed, with completed / current stages highlighted.
import { Check } from 'lucide-react';
import { fmtDateTime } from '../utils/format';

const STEPS = [
  { key: 'RECEIVED', label: 'Received', at: (c) => c.received_at },
  { key: 'WITH_DEPARTMENT', label: 'With Department', at: (c) => c.routed_at },
  { key: 'WITH_ASO', label: 'With ASO', at: (c) => c.admin_actioned_at },
  { key: 'COUNTER_FILED', label: 'Counter Filed', at: (c) => c.ca_filed_at },
];

export default function WorkflowStepper({ c }) {
  const current = STEPS.findIndex((s) => s.key === c.status);
  return (
    <ol className="stepper" aria-label="Case workflow">
      {STEPS.map((s, i) => {
        const state = i < current || c.status === 'COUNTER_FILED' ? 'done' : i === current ? 'current' : 'todo';
        const when = i <= current ? s.at(c) : null;
        return (
          <li key={s.key} className={`step step-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="step-dot" aria-hidden="true">{state === 'done' ? <Check size={12} /> : i + 1}</span>
            <span className="step-text">
              <span className="step-label">{s.label}</span>
              <span className="step-when">{when ? fmtDateTime(when) : state === 'todo' ? 'Pending' : 'time not recorded'}</span>
            </span>
            <span className="visually-hidden">{state === 'done' ? '(completed)' : state === 'current' ? '(current stage)' : '(not yet)'}</span>
          </li>
        );
      })}
    </ol>
  );
}
