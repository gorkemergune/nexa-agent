import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseSink, readEnv, isServiceKey, WRITE_GAP_MS, DONE_IDLE_MS, HEARTBEAT_MS } from '../src/sink-supabase.mjs';

const TASK = 'Proje 2 - UI';
const ev = (slot, state, action = null, tool = null) => ({ slot, state, action, tool, task: TASK, at: 0, lane: 1 });
const flush = () => new Promise((r) => setImmediate(r));

async function advance(ms, step = 250) {
  for (let t = 0; t < ms; t += step) {
    mock.timers.tick(step);
    await flush();
  }
}

describe('supabase birleştirici', () => {
  let rows, sink, fail;
  const write = async (row) => {
    if (fail) throw Object.assign(new Error('fetch failed'), { code: 'ağ' });
    rows.push(row);
  };

  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
    rows = [];
    fail = false;
  });
  afterEach(async () => {
    mock.timers.reset();
  });

  const make = (slots = ['yaver', 'scholar'], doneCounts = {}) =>
    (sink = createSupabaseSink({ slots, task: TASK, write, doneCounts }));

  test('açılışta her slot bir kez idle yazılır; satırda yalnız izinli kolonlar var', async () => {
    make();
    await advance(500);
    assert.deepEqual(rows.map((r) => [r.slot, r.state]), [['yaver', 'idle'], ['scholar', 'idle']]);
    for (const r of rows) assert.deepEqual(Object.keys(r).sort(), ['action', 'done_count', 'slot', 'state', 'task', 'tool', 'updated_at']);
    await advance(5000);
    assert.equal(rows.length, 2, 'değişiklik yokken tekrar yazmaz');
  });

  test('slot başına 2 sn\'de en fazla 1 yazma, son durum kazanır', async () => {
    make(['yaver']);
    await advance(250);
    rows.length = 0;
    sink.send(ev('yaver', 'working', 'inceliyor', 'Read'));
    sink.send(ev('yaver', 'working', 'calistiriyor', 'Bash'));
    sink.send(ev('yaver', 'working', 'kodluyor', 'Edit'));
    await advance(WRITE_GAP_MS - 250);
    assert.equal(rows.length, 0);
    await advance(500);
    assert.deepEqual(rows.map((r) => r.action), ['kodluyor']);
  });

  test('farklı slotlar birbirini bekletmez', async () => {
    make();
    await advance(WRITE_GAP_MS + 250);
    rows.length = 0;
    sink.send(ev('yaver', 'thinking', 'dusunuyor'));
    sink.send(ev('scholar', 'working', 'inceliyor', 'Grep'));
    await flush();
    assert.deepEqual(rows.map((r) => r.slot).sort(), ['scholar', 'yaver']);
  });

  test('Stop: done + done_count, 6 sn sonra idle', async () => {
    make(['yaver'], { yaver: 41 });
    await advance(WRITE_GAP_MS + 250);
    rows.length = 0;
    sink.send(ev('yaver', 'done', 'bitirdi'));
    await flush();
    assert.deepEqual([rows[0].state, rows[0].done_count], ['done', 42]);
    await advance(DONE_IDLE_MS + 250);
    assert.deepEqual(rows.map((r) => r.state), ['done', 'idle']);
    assert.equal(rows[1].done_count, 42);
  });

  test('bekleyen done sonraki olaya ezilmez', async () => {
    make(['yaver']);
    await advance(250);
    rows.length = 0;
    sink.send(ev('yaver', 'working', 'kodluyor', 'Edit')); // aralık dolmadı, bekler
    sink.send(ev('yaver', 'done', 'bitirdi'));
    sink.send(ev('yaver', 'thinking', 'dusunuyor')); // yeni istem hemen geldi
    await advance(WRITE_GAP_MS * 2 + 250);
    assert.deepEqual(rows.map((r) => r.state), ['done', 'thinking']);
    await advance(DONE_IDLE_MS);
    assert.deepEqual(rows.map((r) => r.state), ['done', 'thinking'], 'yeni olay gelince 6 sn idle iptal');
  });

  test('ağ yokken kuyruk tutmaz, gelince yalnız son durumu yazar; sayaç korunur', async () => {
    make(['yaver']);
    await advance(250);
    rows.length = 0;
    fail = true;
    sink.send(ev('yaver', 'done', 'bitirdi'));
    for (const a of ['inceliyor', 'kodluyor', 'calistiriyor']) {
      await advance(1000);
      sink.send(ev('yaver', 'working', a, 'Bash'));
    }
    sink.send(ev('yaver', 'done', 'bitirdi'));
    sink.send(ev('yaver', 'thinking', 'dusunuyor'));
    await advance(5000);
    assert.equal(rows.length, 0);
    fail = false;
    await advance(35000);
    assert.equal(rows[0].state, 'thinking', 'eski olaylar oynatılmaz');
    assert.equal(rows[0].done_count, 2);
    assert.ok(rows.length <= 3, `ağ gelince patlama yok (${rows.length})`);
  });

  test('30 sn heartbeat updated_at\'i tazeler', async () => {
    make(['yaver']);
    await advance(250);
    const first = rows[0].updated_at;
    await advance(HEARTBEAT_MS + WRITE_GAP_MS);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].state, 'idle');
    assert.ok(rows[1].updated_at > first);
  });

  test('kapanışta tüm slotlar offline', async () => {
    make();
    await advance(250);
    rows.length = 0;
    sink.send(ev('yaver', 'working', 'kodluyor', 'Edit'));
    await sink.close();
    assert.deepEqual(rows.filter((r) => r.state === 'offline').map((r) => r.slot).sort(), ['scholar', 'yaver']);
    rows.length = 0;
    sink.send(ev('yaver', 'working', 'kodluyor', 'Edit'));
    await advance(5000);
    assert.equal(rows.length, 0, 'kapandıktan sonra yazmaz');
  });

  test('oturum kapanışı (offline olayı) tabloda idle; done yine önce yazılır', async () => {
    make(['yaver']);
    await advance(250);
    rows.length = 0;
    sink.send(ev('yaver', 'working', 'kodluyor', 'Edit'));
    sink.send(ev('yaver', 'done', 'bitirdi'));
    sink.send(ev('yaver', 'offline'));
    await advance(WRITE_GAP_MS * 3);
    assert.deepEqual(rows.map((r) => r.state), ['done', 'idle']);
  });

  test('bilinmeyen slot yok sayılır', async () => {
    make(['yaver']);
    await advance(250);
    rows.length = 0;
    sink.send(ev('chrono', 'working', 'kodluyor', 'Edit'));
    await advance(3000);
    assert.equal(rows.length, 0);
  });
});

describe('.env', () => {
  const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc', NEXA_AGENT_EMAIL: 'a@b.c', NEXA_AGENT_PASSWORD: '#p' };
  test('publishable ya da anon anahtar kabul edilir', () => {
    assert.equal(readEnv(env).key, 'sb_publishable_abc');
    const { SUPABASE_PUBLISHABLE_KEY, ...rest } = env;
    assert.equal(readEnv({ ...rest, SUPABASE_ANON_KEY: 'k' }).key, 'k');
  });
  test('eksik alanlar adlarıyla bildirilir, değerler bildirilmez', () => {
    assert.throws(() => readEnv({ ...env, NEXA_AGENT_PASSWORD: '' }), (e) => /NEXA_AGENT_PASSWORD/.test(e.message) && !e.message.includes('a@b.c'));
  });
  test('service_role / secret anahtar reddedilir', () => {
    const jwt = (role) => ['h', Buffer.from(JSON.stringify({ role })).toString('base64url'), 's'].join('.');
    assert.ok(isServiceKey('sb_secret_xyz'));
    assert.ok(isServiceKey(jwt('service_role')));
    assert.ok(!isServiceKey(jwt('anon')));
    assert.ok(!isServiceKey('sb_publishable_abc'));
    assert.throws(() => readEnv({ ...env, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_xyz' }), /service_role/);
  });
});
