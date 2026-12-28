import { runGmTui } from '../tui/tui.js';
import { pageSettings } from './settings.js';

export const runPageTui = (term, options = {}, host) => runGmTui(term, { settings: pageSettings(), ...options }, host);
