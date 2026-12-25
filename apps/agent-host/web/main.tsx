import { QueryClientProvider } from '@tanstack/react-query';
import { createWorkbenchQueryClient } from './api/index.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import './markdown-content.css';
import './file-preview.css';
import { App, AppProviders } from './app/index.js';
import { ConversationWorkbench } from './app/ConversationWorkbench.js';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root not found.');
}
const legacy = new URLSearchParams(location.search).has('legacy');
createRoot(root).render(
  <StrictMode>
    {legacy ? (
      <AppProviders>
        <App />
      </AppProviders>
    ) : (
      <QueryClientProvider client={createWorkbenchQueryClient()}>
        <ConversationWorkbench />
      </QueryClientProvider>
    )}
  </StrictMode>,
);
