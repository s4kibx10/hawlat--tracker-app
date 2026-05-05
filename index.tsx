import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './index.css';

const rootElement = document.getElementById('root');

if (rootElement) {
  try {
    const root = ReactDOM.createRoot(rootElement);
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  } catch (err) {
    console.error("Boot Error:", err);
    const display = document.getElementById('error-display');
    if (display) {
      display.style.display = 'block';
      display.innerHTML = "<b>সিস্টেম এরর:</b> " + (err instanceof Error ? err.message : String(err));
    }
    const loader = document.getElementById('loading-screen');
    if (loader) loader.style.display = 'none';
  }
}

// Global error handler
window.onerror = function(msg, url, lineNo) {
  const display = document.getElementById('error-display');
  if (display) {
    display.style.display = 'block';
    display.innerHTML = '<b>লোড এরর:</b> ' + msg + '<br><small>' + url + ' (Line: ' + lineNo + ')</small>';
  }
  const loader = document.getElementById('loading-screen');
  if (loader) loader.style.display = 'none';
  return false;
};
