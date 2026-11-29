import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import CasesList from './pages/CasesList';
import CaseDetail from './pages/CaseDetail';
import RoutingReview from './pages/RoutingReview';
import IngestionMonitor from './pages/IngestionMonitor';
import Placeholder from './pages/Placeholder';
import AiRouting from './pages/AiRouting';
import CaseAssistant from './pages/CaseAssistant';
import HearingAlerts from './pages/HearingAlerts';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="cases/:id" element={<CaseDetail />} />
          <Route element={<ProtectedRoute roles={['CCMS_CELL', 'DEPUTY_SECRETARY']} />}>
            <Route path="cases" element={<CasesList mode="all" />} />
            <Route path="ingestion" element={<IngestionMonitor />} />
          </Route>
          <Route element={<ProtectedRoute roles={['DEPT_ADMIN', 'SECTION_ASO']} />}>
            <Route path="my-cases" element={<CasesList mode="my" />} />
          </Route>
          <Route element={<ProtectedRoute roles={['CCMS_CELL']} />}>
            <Route path="routing-review" element={<RoutingReview />} />
          </Route>
          <Route path="ai-routing" element={<AiRouting />} />
          <Route path="assistant" element={<CaseAssistant />} />
          <Route path="hearing-alerts" element={<HearingAlerts />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Route>
    </Routes>
  );
}
