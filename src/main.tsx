import { createRoot } from 'react-dom/client';
import App from './App';
import { UpdateDialog } from './components/UpdateDialog';
import './styles.css';
import './fonts.css';
window.addEventListener('error', e => window.hancraft?.reportError?.('error', e.error?.stack));
window.addEventListener('unhandledrejection', e => window.hancraft?.reportError?.('unhandledrejection', e.reason?.stack));
createRoot(document.getElementById('root')!).render(<><App /><UpdateDialog /></>);
