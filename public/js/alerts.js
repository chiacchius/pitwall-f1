// Avvisi dell'ingegnere per il pannello della dashboard.
// Le regole sono in shared/engineer-rules.js e girano anche sul server, che le legge a voce dal Mac.

import { S } from './store.js';
import { computeAlerts as rules } from './shared/engineer-rules.js';

export const computeAlerts = (i) => rules(S, i);
