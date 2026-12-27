import { createRoot } from 'react-dom/client';
import App from './App';
import ManagerApp from './ManagerApp';
import './styles.css';
import './map-polish.css';

const path = window.location.pathname.replace(/\/$/, '');
createRoot(document.getElementById('root')!).render(path === '/manager' || path === '/crm' ? <ManagerApp standalone={path === '/crm'}/> : <App />);
