import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Local matches live only for this page's lifetime.
sessionStorage.removeItem('starship_solo_room');
createRoot(document.getElementById('root')!).render(<App />);
