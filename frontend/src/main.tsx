import { createRoot } from 'react-dom/client';
import App from './App';
import ManagerApp from './ManagerApp';
import './styles.css';
import './map-polish.css';

createRoot(document.getElementById('root')!).render(window.location.pathname.replace(/\/$/, '') === '/manager' ? <ManagerApp /> : <App />);
