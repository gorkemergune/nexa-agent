// session_id -> lane (1..N) -> slot eşlemesi. session_id yalnız bu bellekteki Map'te durur;
// hiçbir çıktıya, log'a ya da diske yazılmaz.

export const IDLE_MS = 10 * 60 * 1000;

export class Sessions {
  /** @param {{ slots: string[], idleMs?: number }} opts */
  constructor({ slots, idleMs = IDLE_MS }) {
    this.slots = slots;
    this.idleMs = idleMs;
    /** @type {Map<string, { lane: number, last: number, idle: boolean }>} */
    this.bySession = new Map();
  }

  get laneCount() {
    return this.slots.length;
  }

  slotOf(lane) {
    return this.slots[lane - 1];
  }

  /**
   * Oturumun şeridini döner, yoksa atar. Boş şerit kalmadıysa en uzun süredir sessiz
   * oturumun şeridi devralınır (yayında en fazla N şerit var).
   */
  touch(sessionId, now) {
    const key = typeof sessionId === 'string' && sessionId ? sessionId : '(adsız)';
    const known = this.bySession.get(key);
    if (known) {
      known.last = now;
      known.idle = false;
      return known.lane;
    }
    const used = new Set([...this.bySession.values()].map((s) => s.lane));
    let lane = 0;
    for (let i = 1; i <= this.laneCount; i++) if (!used.has(i)) { lane = i; break; }
    if (!lane) {
      let oldestKey = null, oldest = Infinity;
      for (const [k, s] of this.bySession) if (s.last < oldest) { oldest = s.last; oldestKey = k; }
      lane = this.bySession.get(oldestKey).lane;
      this.bySession.delete(oldestKey);
    }
    this.bySession.set(key, { lane, last: now, idle: false });
    return lane;
  }

  /** Oturum bitti: şeridi boşalt. Şerit numarasını (ya da null) döner. */
  end(sessionId) {
    const s = this.bySession.get(sessionId);
    if (!s) return null;
    this.bySession.delete(sessionId);
    return s.lane;
  }

  /** idleMs boyunca sessiz kalan ve henüz idle bildirilmemiş şeritler. */
  sweep(now) {
    const lanes = [];
    for (const s of this.bySession.values()) {
      if (!s.idle && now - s.last >= this.idleMs) {
        s.idle = true;
        lanes.push(s.lane);
      }
    }
    return lanes;
  }

  activeLanes() {
    return [...this.bySession.values()].map((s) => s.lane).sort((a, b) => a - b);
  }
}
