# nexa-agent

Your Claude Code session, shown live as an agent in the NEXA office.

![Claude Code events changing the agent's state](assets/demo.svg)

Only the state, tool name and your own task label leave the machine. No code, paths, commands or prompts.

## Setup

```bash
npm install
cp config.example.json config.json
cp .env.example .env
npm run doctor
npm start          # or: npm run dry-run
```

Try it on one session: `claude --settings hooks.example.json`

New Supabase project? Run `supabase/grants.sql`. Never use a `service_role` key.
