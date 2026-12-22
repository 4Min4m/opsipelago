/** Alertmanager (step 183): configuration, routing, inhibition, silences, notifications, its API and amtool. */
import './api';
import type { SimState } from '../../state';
import { registerTick } from '../../registry';
import { advanceAm, amAlertViews } from './engine';

// Alertmanager keeps routing and notifying while commands run and `sleep` passes.
registerTick((state) => {
  if (state.obs?.am) advanceAm(state);
});

export { amtool } from './amtool';
export { advanceAm, amAlertViews, runningConfig, silences } from './engine';

/** Firing alerts Alertmanager holds, by name, with the first silence that mutes each (older callers' shape). */
export function amAlerts(state: SimState) {
  return amAlertViews(state).map((a) => ({ ...a, name: a.labels.alertname ?? '', silenced: a.silencedBy[0] }));
}
