import { gmSettings } from '../core/provider.js';

export const pageSettings = (value = globalThis.THEBIRD_GM) => gmSettings(value);
