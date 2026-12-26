import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';

document.documentElement.lang = 'uk';

const root = createRoot(document.getElementById('root'));
root.render(
  <StrictMode>
    <App />
  </StrictMode>
);
