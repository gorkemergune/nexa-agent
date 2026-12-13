# nexa-ajan

Claude Code oturumlarını **maskeleyip** NEXA canlı ofisine (nexacampus.tech/#/lab) ve yayın sayfasına aktaran yerel daemon. Tasarım: `nexa-campus/PLAN.md`.

```
Claude Code ── HTTP hook ──► 127.0.0.1:4317/hook ── maske + son bekçi ──► SSE /stream (yayın)
                                                                      └─► Supabase (Adım 3)
```

Dışarı çıkan tek şekil (`LiveEvent`):

```json
{ "slot": "yaver", "state": "working", "action": "inceliyor", "tool": "Read", "task": "Proje 2 - UI", "at": 1765640412000, "lane": 1 }
```

Dosya yolu, komut, istem, araç yanıtı, MCP sunucu adı, `cwd` ya da `session_id` hiçbir zaman çıkmaz. Serbest metin olarak yalnız `config.json → task` çıkar; o da regex ve `bannedWords` ile doğrulanır. Son bekçi geçmeyen olayı göndermez, yerel log'a yalnız nedenini yazar (`engellendi · şerit 1 · klasör-adı`).

## Kurulum (şimdilik elle)

```bash
npm install
cp config.example.json config.json   # slot, görev etiketi, bannedWords
cp .env.example .env                 # Supabase URL + publishable anahtar + üye girişi
npm test
npm run doctor                       # giriş, slot sahipliği, RLS gerçekten yazmayı kapatıyor mu
npm start                            # Supabase'e yazar (olay satırlarını gizlemek için: --quiet)
npm run dry-run                      # Supabase'siz: terminale yalnız maskelenmiş satırlar
```

Supabase şeması PLAN.md §3'te; yeni projelerde ayrıca `supabase/grants.sql` gerekir (yoksa "permission denied for table").

Gerçek bir oturumu kullanıcı ayarlarına dokunmadan denemek için hook'ları tek oturuma ver:

```bash
claude --settings hooks.json
```

`hooks.json`:

```json
{
  "hooks": {
    "PreToolUse":       [{ "matcher": "*", "hooks": [{ "type": "http", "url": "http://127.0.0.1:4317/hook", "timeout": 2 }] }],
    "PostToolUse":      [{ "matcher": "*", "hooks": [{ "type": "http", "url": "http://127.0.0.1:4317/hook", "timeout": 2 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "http", "url": "http://127.0.0.1:4317/hook", "timeout": 2 }] }],
    "Stop":             [{ "hooks": [{ "type": "http", "url": "http://127.0.0.1:4317/hook", "timeout": 2 }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "http", "url": "http://127.0.0.1:4317/hook", "timeout": 2 }] }]
  }
}
```

`~/.claude/settings.json`'a kalıcı birleştirme Adım 6'daki `install.mjs`'in işi.

## Dosyalar

| dosya | iş |
| --- | --- |
| `src/sanitize.mjs` | tool eşleme, config doğrulama, son bekçi (saf) |
| `src/sessions.mjs` | `session_id` → şerit 1..5 → slot; 10 dk sessizlik → `idle` |
| `src/pipeline.mjs` | ham gövde → oturum → maske → bekçi → emit |
| `src/sink-sse.mjs` | `/stream` (yayın sayfası) |
| `src/sink-supabase.mjs` | giriş, `live_status` upsert; slot başına 2 sn birleştirme, `done` → 6 sn → `idle`, 30 sn heartbeat, kapanışta `offline`; kuyruk yok |
| `src/doctor.mjs` | kurulum ve RLS kontrolü |
| `src/daemon.mjs` | `127.0.0.1` HTTP sunucusu; `/hook` her zaman hemen `200 {}` döner |

Güvenlik notları: daemon yalnız `127.0.0.1`'i dinler; `Origin` başlıklı `/hook` istekleri (tarayıcıdan sahte olay) ve yabancı `Host` başlıkları (DNS rebinding) reddedilir; `/stream` CORS açmaz.

## Durum

- [x] Adım 2: iskelet + maskeleme + dry-run
- [x] Adım 3: `sink-supabase.mjs`
- [ ] Adım 5: `public/yayin.html` (`/yayin` şimdilik 404)
- [ ] Adım 6: `install.mjs`, `npx nexa-ajan task|pause`
