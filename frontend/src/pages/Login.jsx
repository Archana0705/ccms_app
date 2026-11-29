import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Scale, LogIn } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { errorMessage } from '../api/client';
import { ErrorAlert } from '../components/ui';

// Real users from ccms_users.csv, plus one clearly marked demo account (no Deputy Secretary exists in the data).
const DEMO_ACCOUNTS = [
  { id: 'DEMO_DS', role: 'Deputy Secretary', note: 'Demo account (not in historical data) – read-only, all departments' },
  { id: 'U0001', role: 'Administrator (CCMS Cell)', note: 'Historical user – routing, ingestion, all departments' },
  { id: 'U1133', role: 'Nodal Officer', note: 'Historical user – Public Department' },
  { id: 'U1134', role: 'Section ASO', note: 'Historical user – Public Department' },
];

export default function Login() {
  const { user, login, sessionExpired } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [userId, setUserId] = useState('');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(userId.trim(), otp.trim());
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <aside className="login-brand" aria-hidden="true">
        <div className="login-brand-inner">
          <span className="brand-mark brand-mark-lg"><Scale size={22} /></span>
          <h2>Court Case Monitoring – prototype</h2>
          <p>Every High Court case against the State, routed to the right department and officer before the hearing.</p>
          <ul>
            <li>Reliable ingestion with reconciliation</li>
            <li>Respondent-based and AI-assisted routing</li>
            <li>Hearing alerts and a case assistant</li>
          </ul>
          <small>Assessment prototype · synthetic case-study data only</small>
        </div>
      </aside>
      <div className="login-box">
        <div className="login-head">
          <Scale size={22} aria-hidden="true" />
          <div>
            <h1 className="h5 mb-0">CCMS Prototype – Court Case Monitoring</h1>
            <div className="small opacity-75">Assessment prototype · synthetic case-study data</div>
          </div>
        </div>
        <form className="p-3" onSubmit={submit} noValidate>
          <div className="alert alert-warning py-2 small mb-3" role="note">
            <strong>Technical assessment prototype.</strong> This is not an official government website. All cases, officers and
            data are synthetic. Use only the demo accounts listed below and <strong>never enter real credentials</strong>.
          </div>
          {sessionExpired && <div className="alert alert-warning py-2 small" role="status">Your session ended. Please sign in again.</div>}
          <ErrorAlert message={error} />
          <label htmlFor="user_id" className="form-label small mb-1">User ID</label>
          <input id="user_id" className="form-control form-control-sm mb-2" value={userId} onChange={(e) => setUserId(e.target.value)}
            autoComplete="username" required placeholder="e.g. U1133" />
          <label htmlFor="otp" className="form-label small mb-1">Demo OTP</label>
          <input id="otp" className="form-control form-control-sm mb-1" value={otp} onChange={(e) => setOtp(e.target.value)}
            inputMode="numeric" autoComplete="off" required placeholder="123456" />
          <div className="form-text mb-3">No OTP is sent anywhere. Every demo account uses the same published demo code <code>123456</code>.</div>
          <button type="submit" className="btn btn-primary btn-sm w-100" disabled={busy || !userId || !otp}>
            {busy ? <span className="spinner-border spinner-border-sm me-1" aria-hidden="true" /> : <LogIn size={14} className="me-1" aria-hidden="true" />}
            Sign in
          </button>
        </form>
        <div className="px-3 pb-3">
          <h2 className="small fw-semibold mb-1">Demo accounts</h2>
          <table className="table table-sm table-compact mb-0">
            <tbody>
              {DEMO_ACCOUNTS.map((a) => (
                <tr key={a.id}>
                  <td className="text-nowrap"><code>{a.id}</code></td>
                  <td><div className="small fw-semibold">{a.role}</div><div className="tiny text-muted">{a.note}</div></td>
                  <td className="text-end">
                    <button type="button" className="btn btn-sm btn-link p-0" onClick={() => setUserId(a.id)} aria-label={`Use ${a.id}`}>Use</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="tiny text-muted mt-1">Any other user ID from ccms_users.csv also works with the demo OTP.</div>
        </div>
      </div>
    </div>
  );
}
