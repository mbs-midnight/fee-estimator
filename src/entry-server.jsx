// Build-time render of the page's first frame (scripts/build/postbuild.mjs). The
// first client render is identical (no heartbeat yet, example NIGHT price), so
// main.jsx hydrates it instead of replacing it.
import { renderToString } from 'react-dom/server';
import App from './App.jsx';

// initial: the same object main.jsx passes for a link with inputs (pageInitial);
// omitted for the default page.
export const render = (initial = null) => renderToString(<App initial={initial} />);
