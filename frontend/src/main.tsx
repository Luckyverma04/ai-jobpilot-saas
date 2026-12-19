import { ErrorBoundary } from './components/ErrorBoundary';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';
import './workspace.css';

// The legacy Render API is suspended. Move before mounting React or refreshing a session.
if (window.location.origin === 'https://ai-jobpilot-web.onrender.com') {
  const { pathname, search, hash } = window.location;
  window.location.replace('https://ai-jobpilot-saas.vercel.app' + pathname + search + hash);
} else {
  const rootElement = document.getElementById('root');
  if (!rootElement) {
    throw new Error('Root element #root not found');
  }

  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
