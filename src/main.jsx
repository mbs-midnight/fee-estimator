import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import PARAMS from './params.json';
import PRESETS from './presets.json';
import { parseQuery } from './estimate.js';
import './styles.css';

const root = document.getElementById('root');
// Inputs in the URL (a shared link): same parser as /api/estimate. Values it
// can't read fall back to the defaults.
const search = new URLSearchParams(location.search);
const initial = [...search.keys()].length ? parseQuery(search, { params: PARAMS, presets: PRESETS }).inputs : null;
const app = (
  <React.StrictMode>
    <App initial={initial} />
  </React.StrictMode>
);
// The production build ships the default first frame pre-rendered (for readers
// that don't run JavaScript); hydrate it. A link with inputs, or dev, renders
// from scratch.
if (root.hasChildNodes() && !initial) ReactDOM.hydrateRoot(root, app);
else ReactDOM.createRoot(root).render(app);
