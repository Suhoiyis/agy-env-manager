import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initAppearance } from './components/ThemeManager';
import './styles/tokens.css';
import './styles/navmotion.css';
import './styles/app.css';
import { App } from './App';

initAppearance();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
