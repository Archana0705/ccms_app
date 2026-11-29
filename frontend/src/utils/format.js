// Formatting helpers. The API returns IST strings like "2026-11-20 11:25:06+05:30" and dates "2026-11-25";
// we format the text directly so the browser's time zone can never shift them.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtDate(value) {
  if (!value) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
}

export function fmtDateTime(value) {
  if (!value) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(value);
  if (!m) return fmtDate(value); // date-only values
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}, ${m[4]}:${m[5]}`;
}

// "R-1 The Secretary to Government, Public Department, ..." -> "The Secretary to Government, Public Department, ..."
export function firstRespondent(respondents) {
  if (!respondents) return '—';
  return respondents.split(';')[0].replace(/^\s*R-1\s*/, '').trim();
}

export function respondentList(respondents) {
  return (respondents || '').split(';').map((r) => r.trim()).filter(Boolean);
}

export function hearingHint(days) {
  if (days === null || days === undefined) return null;
  if (days < 0) return { text: `${-days}d ago`, cls: 'hint-muted' };
  if (days === 0) return { text: 'today', cls: 'hint-danger' };
  if (days <= 7) return { text: `in ${days}d`, cls: 'hint-danger' };
  return { text: `in ${days}d`, cls: 'hint-muted' };
}

export const STATUS_LABEL = {
  RECEIVED: 'Received',
  WITH_DEPARTMENT: 'With Department',
  WITH_ASO: 'With ASO',
  COUNTER_FILED: 'Counter Filed',
};

export const VIA_LABEL = {
  LEGACY_AUTO_FETCH: 'Legacy auto-fetch',
  LEGACY_MANUAL_SYNC: 'Legacy manual sync',
  AUTO_FETCH: 'New ingestion job',
  RECONCILIATION: 'Reconciliation',
};

export const EVENT_LABEL = {
  RECEIVED: 'Received in CCMS',
  ROUTED: 'Routed to department',
  REROUTED: 'Re-routed',
  ROUTING_UNMATCHED: 'Sent to manual routing',
  ASSIGNED: 'Assigned to ASO',
  REASSIGNED: 'Reassigned',
  REJECTED_BY_SECTION: 'Rejected by section',
  RETURNED_TO_CELL: 'Returned to CCMS cell',
  COUNTER_FILED: 'Counter affidavit filed',
  ASO_FIRST_LOGIN: 'ASO first login (legacy)',
  OPENED_BY_ASO: 'Opened by ASO',
  SENT_FOR_VETTING: 'Sent for vetting',
  LO_RETURNED: 'Returned by law officer',
  VETTED: 'Vetted',
  SECRETARY_APPROVED: 'Secretary approved',
  CASE_NO_CHANGED: 'Case number changed',
  HC_UPDATED: 'High Court data updated',
  LEGACY_DUPLICATE_RECORD: 'Duplicate legacy record',
};
