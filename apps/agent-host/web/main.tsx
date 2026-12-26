import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import './markdown-content.css';
import './file-preview.css';
import { ConversationWorkbench } from './app/ConversationWorkbench.js';
import { WorkbenchProvider } from './app/WorkbenchProvider.js';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root not found.');
}

createRoot(root).render(
  <StrictMode>
    <WorkbenchProvider>
      <ConversationWorkbench />
    </WorkbenchProvider>
  </StrictMode>,
);
