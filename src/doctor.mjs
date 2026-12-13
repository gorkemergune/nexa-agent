#!/usr/bin/env node
// Kurulum kontrolü: .env, giriş, slot sahipliği ve RLS'nin yazmayı gerçekten kapattığı.
//   npm run doctor
// Anahtar, parola ya da e-posta hiçbir zaman yazdırılmaz.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { readEnv, connect, ownedSlots } from './sink-supabase.mjs';
import { loadConfig } from './daemon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (m) => console.log(`  ✔ ${m}`);
const bad = (m) => (failed++, console.log(`  ✖ ${m}`));
const warn = (m) => console.log(`  ! ${m}`);

/** Yazma denemesi reddedildi mi? (hata ya da 0 satır = reddedildi) */
const rejected = ({ error, data }) => Boolean(error) || !data || data.length === 0;

async function main() {
  const envFile = path.join(ROOT, '.env');
  if (!existsSync(envFile)) return bad('.env yok');
  process.loadEnvFile(envFile);
  const env = readEnv();
  ok('.env tam, anahtar publishable/anon türünde');
  const config = await loadConfig(path.join(ROOT, 'config.json'));
  ok('config.json geçerli');

  // 1) anon: okuyabilir, yazamaz
  const anon = createClient(env.url, env.key, { auth: { persistSession: false } });
  const slotsRes = await anon.from('live_slots').select('slot, display_name, owner_id');
  if (slotsRes.error) return bad(`anon live_slots okuyamadı: ${slotsRes.error.message}`);
  ok(`anon okuyabiliyor: ${slotsRes.data.length} slot`);
  const statusRes = await anon.from('live_status').select('slot, state');
  if (statusRes.error) bad(`anon live_status okuyamadı: ${statusRes.error.message}`);
  const anyRow = statusRes.data?.[0];
  const anonTarget = anyRow?.slot ?? slotsRes.data[0]?.slot;
  if (anonTarget) {
    // Mevcut değeri aynen geri yazmaya çalış: başarılı olsa bile veri değişmez.
    const r = await anon.from('live_status').update({ state: anyRow?.state ?? 'offline' }).eq('slot', anonTarget).select();
    rejected(r) ? ok('anon live_status\'a yazamıyor') : bad('anon live_status\'a YAZABİLDİ: RLS/revoke eksik');
    const r2 = await anon.from('live_slots').update({ display_name: slotsRes.data[0].display_name }).eq('slot', slotsRes.data[0].slot).select();
    rejected(r2) ? ok('anon live_slots\'a yazamıyor') : bad('anon live_slots\'a YAZABİLDİ');
  }

  // 2) giriş + sahiplik
  const { client, uid } = await connect(env);
  ok('giriş başarılı');
  const owned = await ownedSlots(client, uid);
  const mine = config.slots.filter((s) => owned[s]);
  const notMine = config.slots.filter((s) => !owned[s]);
  if (mine.length) ok(`yazılabilir slotlar: ${mine.map((s) => `${s}${owned[s] !== s ? ` (${owned[s]})` : ''}`).join(', ')}`);
  else bad('config.slots içindeki hiçbir slot bu kullanıcıya ait değil');
  if (notMine.length) warn(`config'de var ama sana ait değil (yazılmayacak): ${notMine.join(', ')}`);

  // 3) giriş yapmış kullanıcı başkasının slotuna yazamamalı
  const foreign = slotsRes.data.find((s) => s.owner_id !== uid);
  if (foreign) {
    const cur = statusRes.data?.find((r) => r.slot === foreign.slot);
    const r = cur
      ? await client.from('live_status').update({ state: cur.state }).eq('slot', foreign.slot).select()
      : await client.from('live_status').insert({ slot: foreign.slot, state: 'offline' }).select();
    rejected(r) ? ok(`başkasının slotuna (${foreign.slot}) yazamıyor`) : bad(`başkasının slotuna (${foreign.slot}) YAZABİLDİ`);
  } else {
    warn('tüm slotlar sana ait: "başkasının slotu" kontrolü yapılamadı');
  }
  const r3 = await client.from('live_slots').update({ display_name: slotsRes.data[0].display_name }).eq('slot', slotsRes.data[0].slot).select();
  rejected(r3) ? ok('üye live_slots\'a yazamıyor') : bad('üye live_slots\'a YAZABİLDİ');

  // 4) DB maskeyi zorluyor mu? (kendi slotuna yol içeren task)
  if (mine[0]) {
    const r = await client.from('live_status').upsert({ slot: mine[0], state: 'idle', task: 'src/gizli.ts' }, { onConflict: 'slot' }).select();
    if (rejected(r)) ok('veritabanı yol içeren task\'ı reddediyor (CHECK)');
    else {
      bad('veritabanı yol içeren task\'ı KABUL ETTİ: CHECK kısıtı eksik');
      await client.from('live_status').update({ task: null }).eq('slot', mine[0]);
    }
  }
  await client.auth.signOut();
}

main()
  .catch((e) => bad(e.message))
  .finally(() => {
    console.log(failed ? `\n${failed} sorun var.` : '\nHer şey yolunda.');
    process.exitCode = failed ? 1 : 0;
  });
