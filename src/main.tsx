import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import './index.css';

document.documentElement.classList.add('dark');
try {
  localStorage.removeItem('dankiv_theme_dark');
} catch {
  // Ignore storage errors
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary
    variant="root"
    message="Виникла несподівана помилка під час роботи сайту."
    onReset={() => window.location.reload()}
  >
    <App />
  </ErrorBoundary>
);
