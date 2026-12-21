import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Auto-recover once when a cached index.html points at an old chunk hash after a GitHub Pages deploy
window.addEventListener('vite:preloadError', () => {
  const key = 'structboq_reload_once';
  if (!sessionStorage.getItem(key)) {
    sessionStorage.setItem(key, '1');
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(<App />);
