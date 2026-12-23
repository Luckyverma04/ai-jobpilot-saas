import { Navigate } from 'react-router-dom';
import { useInterviewFeatures } from '@/components/interview/useInterview';
import { Loader } from '@/components/ui/Loader';
import AutomationPage from './AutomationPage';

// The control center exists only while the server has auto-apply enabled.
export default function AutomationRoute() {
  const { data, isLoading } = useInterviewFeatures();
  if (isLoading) return <Loader label="Opening workspace…" />;
  return data?.autoApplyEnabled ? <AutomationPage /> : <Navigate to="/applications" replace />;
}
