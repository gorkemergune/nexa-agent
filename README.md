# nexa-agent

Local daemon that turns Claude Code hook events into masked status updates for the NEXA live office (nexacampus.tech/#/lab) and the stream overlay.

```
Claude Code ── HTTP hooks ──► 127.0.0.1:4317/hook ── mask + leak guard ──► Supabase live_status
                                                                     └──► SSE /stream
```

Only this shape ever leaves the machine:

```json
{ "slot": "yaver", "state": "working", "action": "inceliyor", "tool": "Read", "task": "Proje 2 - UI", "at": 1765640412000, "lane": 1 }
```

No paths, commands, prompts, tool output, MCP server names, `cwd` or session ids. The only free text is `task` from `config.json`, validated by regex and `bannedWords`. Anything that fails the final guard is dropped.

## Setup

```bash
npm install
cp config.example.json config.json   # slots, task label, bannedWords
cp .env.example .env                 # Supabase URL, publishable key, member login
npm run doctor                       # checks login, slot ownership, RLS
npm start                            # or: npm run dry-run (no Supabase)
```

New Supabase projects also need `supabase/grants.sql`. Never put a `service_role` / `sb_secret_` key in `.env`.

Try it on one session without touching your global settings: `claude --settings hooks.example.json`.

## Status

- [x] Masking, sessions → lanes, dry-run
- [x] Supabase writer (2 s coalescing, done → idle, heartbeat, offline on exit)
- [ ] Stream page (`/yayin`)
- [ ] Installer, `task` / `pause` commands
