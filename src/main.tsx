import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initAppearance } from './components/ThemeManager';
import { I18nProvider, initLanguage } from './i18n';
import './styles/tokens.css';
import './styles/navmotion.css';
import './styles/app.css';
import { App } from './App';

initAppearance();
initLanguage();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
