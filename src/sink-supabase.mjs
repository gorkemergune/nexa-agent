// Supabase çıkışı (PLAN.md Adım 3).
//  - Slot başına en fazla 1 yazma / 2 sn; son durum kazanır. Kuyruk yok: ağ yoksa
//    yalnız son durum bekletilir, bağlantı gelince o yazılır.
//  - Stop -> 'done' (+done_count), 6 sn sonra 'idle'. Bekleyen 'done' sonraki olaya ezilmez.
//  - 30 sn'de bir heartbeat (updated_at), kapanışta tüm slotlar 'offline'.
// Tabloya giden satır yalnız maskelenmiş LiveEvent alanlarından kurulur.

import { createClient } from '@supabase/supabase-js';

export const WRITE_GAP_MS = 2000;
export const DONE_IDLE_MS = 6000;
export const HEARTBEAT_MS = 30000;
export const MAX_BACKOFF_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;

/** .env değerlerini okur ve doğrular. Değerleri asla hata mesajına koymaz. */
export function readEnv(env = process.env) {
  const url = env.SUPABASE_URL?.trim();
  const key = (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY)?.trim();
  const email = env.NEXA_AGENT_EMAIL?.trim();
  const password = env.NEXA_AGENT_PASSWORD;
  const missing = [];
  if (!url) missing.push('SUPABASE_URL');
  if (!key) missing.push('SUPABASE_PUBLISHABLE_KEY (ya da SUPABASE_ANON_KEY)');
  if (!email) missing.push('NEXA_AGENT_EMAIL');
  if (!password) missing.push('NEXA_AGENT_PASSWORD');
  if (missing.length) throw new Error(`.env eksik: ${missing.join(', ')}`);
  if (!/^https:\/\//.test(url)) throw new Error('SUPABASE_URL https:// ile başlamalı');
  if (isServiceKey(key)) throw new Error('Bu bir service_role/secret anahtar. Daemon yalnız publishable (anon) anahtarla çalışır; .env\'den sil ve anahtarı panelden döndür.');
  return { url, key, email, password };
}

/** service_role JWT'si ya da yeni tip sb_secret_ anahtarı mı? */
export function isServiceKey(key) {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'service_role';
  } catch {
    return false;
  }
}

/** Giriş yapar; yazma yetkisi RLS'den (slot sahipliği) gelir. */
export async function connect({ url, key, email, password }) {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
  });
  const login = async () => {
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw new Error(`Supabase girişi başarısız: ${error.message}`);
    return data.user.id;
  };
  const uid = await login();
  return { client, uid, login };
}

/** Kullanıcının sahip olduğu slotlar: { slot: display_name } */
export async function ownedSlots(client, uid) {
  const { data, error } = await client.from('live_slots').select('slot, display_name').eq('owner_id', uid);
  if (error) throw new Error(`live_slots okunamadı: ${error.message}`);
  return Object.fromEntries(data.map((r) => [r.slot, r.display_name]));
}

/** Mevcut done_count değerleri (yeniden başlatınca sayaç sıfırlanmasın). */
export async function readDoneCounts(client, slots) {
  if (!slots.length) return {};
  const { data, error } = await client.from('live_status').select('slot, done_count').in('slot', slots);
  if (error) throw new Error(`live_status okunamadı: ${error.message}`);
  return Object.fromEntries(data.map((r) => [r.slot, r.done_count]));
}

const isAuthError = (e) => e && (e.status === 401 || e.code === 'PGRST301' || /jwt/i.test(e.message ?? ''));

/** live_status upsert fonksiyonu; oturum düşerse bir sonraki denemede yeniden giriş yapar. */
export function createStatusWriter({ client, login }) {
  let needLogin = false;
  return async (row) => {
    if (needLogin) {
      await login();
      needLogin = false;
    }
    const { error, status } = await client
      .from('live_status')
      .upsert(row, { onConflict: 'slot' })
      .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
    if (error) {
      if (isAuthError({ ...error, status })) needLogin = true;
      const err = new Error(error.message || `HTTP ${status}`);
      err.code = error.code;
      throw err;
    }
  };
}

const IDLE = (task) => ({ state: 'idle', action: null, tool: null, task });
const RETRY_CONNECT_MS = 30000;

/**
 * Daemon'un kullandığı çıkış: arka planda bağlanır (ağ yoksa 30 sn'de bir dener),
 * yalnız kullanıcının sahip olduğu config slotlarına yazar. Bağlanana kadar olaylar düşer.
 */
export function startSupabase({ env, config, log = console.log }) {
  let sink = null;
  let closed = false;
  let retry = null;

  const attempt = async () => {
    retry = null;
    try {
      const conn = await connect(env);
      const owned = await ownedSlots(conn.client, conn.uid);
      const slots = config.slots.filter((s) => owned[s]);
      const skipped = config.slots.filter((s) => !owned[s]);
      if (skipped.length) log(`supabase · sana ait olmadığı için yazılmayacak: ${skipped.join(', ')}`);
      if (!slots.length) {
        log('supabase · config.slots içinde sana ait slot yok; yalnız yerel yayın çalışacak');
        await conn.client.auth.signOut();
        return;
      }
      const doneCounts = await readDoneCounts(conn.client, slots);
      if (closed) return void (await conn.client.auth.signOut());
      sink = createSupabaseSink({ slots, task: config.task, write: createStatusWriter(conn), doneCounts, log });
      sink.client = conn.client;
      log(`supabase · bağlandı · ${slots.join(', ')}`);
    } catch (e) {
      if (closed) return;
      log(`supabase · bağlanılamadı: ${e.message} · ${RETRY_CONNECT_MS / 1000} sn sonra tekrar`);
      retry = setTimeout(attempt, RETRY_CONNECT_MS);
      retry.unref?.();
    }
  };
  const first = attempt();

  return {
    ready: first,
    send(ev) {
      sink?.send(ev);
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      await first;
      if (!sink) return;
      await sink.close();
      await sink.client.auth.signOut().catch(() => {});
    },
  };
}

/**
 * Birleştirici. Ağdan bağımsız: `write(row)` dışarıdan verilir (testte sahte).
 * @param {{ slots: string[], task: string, write: (row: object) => Promise<void>,
 *           doneCounts?: Record<string, number>, log?: (s: string) => void, clock?: () => number }} opts
 */
export function createSupabaseSink({ slots, task, write, doneCounts = {}, log = () => {}, clock = Date.now }) {
  const st = new Map();
  for (const slot of slots) {
    st.set(slot, {
      cur: IDLE(task), // istenen son durum
      done: Number.isInteger(doneCounts[slot]) ? doneCounts[slot] : 0,
      doneRow: null, // yazılmamış 'done' (sonraki olay onu ezmesin)
      dirty: true, // açılışta tüm slotlar 'idle' yazılır
      lastAttempt: -Infinity,
      backoff: 0,
      inFlight: null,
      idleTimer: null,
      failing: false,
    });
  }
  let closed = false;

  const rowOf = (slot, s, state) => ({ slot, ...state, done_count: s.done, updated_at: new Date(clock()).toISOString() });

  async function writeSlot(slot, s) {
    let state;
    if (s.doneRow) {
      state = s.doneRow;
      s.doneRow = null;
      s.dirty = s.cur !== state; // done'dan sonra yeni durum geldiyse onu da sırada tut
    } else {
      state = s.cur;
      s.dirty = false;
    }
    s.lastAttempt = clock();
    try {
      await write(rowOf(slot, s, state));
      s.backoff = 0;
      if (s.failing) log(`supabase · ${slot} · bağlantı geri geldi`);
      s.failing = false;
    } catch (e) {
      // Kuyruk yok: başarısız 'done' yeniden oynatılmaz, yalnız son durum yeniden denenir
      // (done_count zaten artmış olduğu için sayaç kaybolmaz).
      s.dirty = true;
      s.backoff = Math.min(Math.max(WRITE_GAP_MS, s.backoff * 2), MAX_BACKOFF_MS);
      if (!s.failing) log(`supabase · ${slot} · yazılamadı (${e.code ?? 'ağ'}): ${e.message}`);
      s.failing = true;
    }
  }

  function flushDue() {
    if (closed) return;
    const now = clock();
    for (const [slot, s] of st) {
      if ((s.dirty || s.doneRow) && !s.inFlight && now - s.lastAttempt >= WRITE_GAP_MS + s.backoff) {
        s.inFlight = writeSlot(slot, s).finally(() => (s.inFlight = null));
      }
    }
  }

  const tick = setInterval(flushDue, 250);
  const heartbeat = setInterval(() => {
    for (const s of st.values()) s.dirty = true;
  }, HEARTBEAT_MS);
  tick.unref?.();
  heartbeat.unref?.();

  return {
    slots: [...st.keys()],

    send(ev) {
      const s = st.get(ev.slot);
      if (!s || closed) return;
      clearTimeout(s.idleTimer);
      s.idleTimer = null;
      // Tabloda 'offline' = daemon kapalı (kapanışta close() yazar). Tek bir oturumun
      // bitmesi (SessionEnd) ajanı çevrimdışı değil boşta gösterir.
      const state = ev.state === 'offline' ? IDLE(ev.task) : { state: ev.state, action: ev.action, tool: ev.tool, task: ev.task };
      s.cur = state;
      s.dirty = true;
      if (ev.state === 'done') {
        s.done += 1;
        s.doneRow = state;
        s.idleTimer = setTimeout(() => {
          if (s.cur === state) {
            s.cur = IDLE(ev.task);
            s.dirty = true;
            flushDue();
          }
        }, DONE_IDLE_MS);
        s.idleTimer.unref?.();
      }
      flushDue();
    },

    /** Tüm slotları 'offline' yapar (en fazla timeoutMs bekler). */
    async close(timeoutMs = 4000) {
      closed = true;
      clearInterval(tick);
      clearInterval(heartbeat);
      for (const s of st.values()) clearTimeout(s.idleTimer);
      await Promise.allSettled([...st.values()].map((s) => s.inFlight));
      const writes = [...st].map(([slot, s]) => write(rowOf(slot, s, { state: 'offline', action: null, tool: null, task })));
      const timeout = new Promise((r) => setTimeout(r, timeoutMs).unref?.());
      await Promise.race([Promise.allSettled(writes), timeout]);
    },
  };
}
