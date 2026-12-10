import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { watchTheme } from './lib/theme';
import { SessionProvider } from './state/session';
import { ConfirmProvider, ToastProvider } from './ui/overlay';
import '@fontsource-variable/inter';
import '@fontsource-variable/libre-baskerville';
import './styles/base.css';
import './styles/components.css';
import './styles/screens.css';
import './styles/brand.css';

watchTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <ToastProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ToastProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
