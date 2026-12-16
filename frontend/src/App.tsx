import { ActivityBar } from '@/components/ui/Loader';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { AppRouter } from '@/routes/AppRouter';

import { queryClient } from '@/api/client';

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ActivityBar />
        <AppRouter />
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
