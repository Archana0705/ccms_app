import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Loading } from './ui';

// Requires login; with `roles`, also requires one of those roles. (The API enforces the same rules.)
export default function ProtectedRoute({ roles }) {
  const { user, checking } = useAuth();
  const location = useLocation();
  if (checking) return <Loading label="Restoring session…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (roles && !roles.includes(user.role)) return <Unauthorized />;
  return <Outlet />;
}

export function Unauthorized() {
  return (
    <div className="panel p-4 text-center">
      <ShieldAlert size={28} className="text-danger mb-2" aria-hidden="true" />
      <h1 className="h5">Not authorised</h1>
      <p className="text-muted small mb-0">Your role does not have access to this screen.</p>
    </div>
  );
}
