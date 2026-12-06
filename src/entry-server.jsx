// Build-time render of the page's first frame (scripts/build/postbuild.mjs). The
// first client render is identical (no heartbeat yet, example NIGHT price), so
// main.jsx hydrates it instead of replacing it.
import { renderToString } from 'react-dom/server';
import App from './App.jsx';

export const render = () => renderToString(<App />);
