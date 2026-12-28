import { createRoot } from 'react-dom/client';
import App from './App';
import { initBridge } from './bridge/host';
import { installHostEventListeners } from './state/useAppStore';
import './styles/theme.css';
import './styles/markdown.css';
import './styles/app.css';
import './styles/aqua.css';
import './styles/settings.css';
import './styles/workbench.css';

initBridge();
installHostEventListeners();

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App />);
}
