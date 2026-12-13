// Ham hook gövdesi -> (oturum eşleme) -> maske -> son bekçi -> emit.
// Ham gövde bu fonksiyondan sonra hiçbir yerde tutulmaz.

import { toLiveEvent, guard } from './sanitize.mjs';

/**
 * @param {{
 *   config: object,
 *   sessions: import('./sessions.mjs').Sessions,
 *   emit: (ev: object) => void,
 *   onBlocked?: (reason: string, lane: number) => void,
 *   clock?: () => number,
 * }} opts
 */
export function createPipeline({ config, sessions, emit, onBlocked = () => {}, clock = Date.now }) {
  const send = (ev, cwd) => {
    const reason = guard(ev, { config, cwd });
    if (reason) onBlocked(reason, ev?.lane);
    else emit(ev);
  };

  return {
    handle(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const now = clock();
      const sid = raw.session_id;
      const lane = sessions.touch(sid, now);
      const ev = toLiveEvent(raw, { config, lane, slot: sessions.slotOf(lane), now });
      if (raw.hook_event_name === 'SessionEnd') sessions.end(typeof sid === 'string' && sid ? sid : '(adsız)');
      if (ev) send(ev, raw.cwd);
    },

    /** 10 dk sessiz kalan şeritleri idle yapar. Daemon periyodik çağırır. */
    sweep() {
      const now = clock();
      for (const lane of sessions.sweep(now)) {
        send({ slot: sessions.slotOf(lane), state: 'idle', action: null, tool: null, task: config.task, at: now, lane });
      }
    },
  };
}
