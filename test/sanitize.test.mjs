import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { toLiveEvent, guard, validateConfig, mapTool, checkTask, cwdNames } from '../src/sanitize.mjs';
import { Sessions } from '../src/sessions.mjs';
import { createPipeline } from '../src/pipeline.mjs';
import { startDaemon, formatLine } from '../src/daemon.mjs';

const config = Object.freeze({
  person: 'Görkem',
  slots: ['yaver', 'scholar', 'chrono', 'coach', 'mentor'],
  agentNames: { yaver: 'Friday', scholar: 'Jarvix' },
  task: 'Proje 2 - UI',
  writeVerb: 'tasarliyor',
  bannedWords: ['Kızılelma', 'AcmeBank'],
  broadcastDelaySec: 0,
  port: 4317,
});

// Her fikstürün ortak ham alanları: bunların hiçbiri çıktıda görünmemeli.
const BASE = {
  session_id: 'sess-9f3c-GIZLI-OTURUM',
  transcript_path: '/Users/gorkem/.claude/projects/-Users-gorkem-kizilelma-app/9f3c.jsonl',
  cwd: 'C:\\Users\\PC\\Desktop\\kizilelma-app',
  permission_mode: 'default',
};
const BASE_SECRETS = ['sess-9f3c', 'GIZLI-OTURUM', 'transcript', '.jsonl', 'kizilelma', 'Desktop', 'Users', 'gorkem', 'default'];

/** [ad, ham gövde ekleri, beklenen {state, action, tool} | null, ek gizli değerler] */
const FIXTURES = [
  ['Read: Unix yolu', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/Users/gorkem/kizilelma/src/secret.ts' } },
    { state: 'working', action: 'inceliyor', tool: 'Read' }, ['secret.ts', '/Users']],
  ['Read: Windows yolu', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'C:\\Users\\PC\\Desktop\\AcmeBank\\notes.md' } },
    { state: 'working', action: 'inceliyor', tool: 'Read' }, ['notes.md', 'AcmeBank', 'C:\\']],
  ['Grep: arama deseni', { hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'ACME_API_KEY=sk_live', path: 'src/billing' } },
    { state: 'working', action: 'inceliyor', tool: 'Grep' }, ['ACME_API_KEY', 'sk_live', 'billing']],
  ['Glob: desen', { hook_event_name: 'PreToolUse', tool_name: 'Glob', tool_input: { pattern: '**/*.env', path: '~/projeler/gizli-ihale' } },
    { state: 'working', action: 'inceliyor', tool: 'Glob' }, ['*.env', 'gizli-ihale', '~']],
  ['LS -> Glob', { hook_event_name: 'PreToolUse', tool_name: 'LS', tool_input: { path: '/home/gorkem/teklif-2027' } },
    { state: 'working', action: 'inceliyor', tool: 'Glob' }, ['teklif-2027', 'LS']],
  ['Edit: kod parçası', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'src/pricing.ts', old_string: 'const MARGIN = 0.4', new_string: 'const MARGIN = 0.55' } },
    { state: 'working', action: 'tasarliyor', tool: 'Edit' }, ['MARGIN', 'pricing', '0.55']],
  ['MultiEdit -> Edit', { hook_event_name: 'PreToolUse', tool_name: 'MultiEdit', tool_input: { file_path: 'a/b/c.tsx', edits: [{ old_string: 'kizilelmaLogo', new_string: 'x' }] } },
    { state: 'working', action: 'tasarliyor', tool: 'Edit' }, ['kizilelmaLogo', 'c.tsx', 'MultiEdit']],
  ['Write: dosya içeriği', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: '.env', content: 'SUPABASE_SERVICE_ROLE=eyJhbGciOi.secret' } },
    { state: 'working', action: 'tasarliyor', tool: 'Write' }, ['SUPABASE_SERVICE_ROLE', 'eyJhbGciOi', '.env']],
  ['NotebookEdit -> Edit', { hook_event_name: 'PreToolUse', tool_name: 'NotebookEdit', tool_input: { notebook_path: 'analiz/musteri-churn.ipynb', new_source: 'df = load()' } },
    { state: 'working', action: 'tasarliyor', tool: 'Edit' }, ['musteri-churn', 'ipynb', 'NotebookEdit']],
  ['Bash: gizli dosya okuma', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat ~/kizilelma/.env | grep TOKEN', description: 'Read secret env' } },
    { state: 'working', action: 'calistiriyor', tool: 'Bash' }, ['TOKEN', 'cat ', 'Read secret']],
  ['Bash: test komutu proje adıyla', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test -- --project=kizilelma-core' } },
    { state: 'working', action: 'test-ediyor', tool: 'Bash' }, ['npm', 'kizilelma-core', '--project']],
  ['Bash: cd + pytest', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd /srv/AcmeBank/ledger && pytest -k transfer' } },
    { state: 'working', action: 'test-ediyor', tool: 'Bash' }, ['ledger', 'pytest', 'transfer']],
  ['PowerShell -> Bash', { hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'Get-Content C:\\gizli\\sifreler.txt' } },
    { state: 'working', action: 'calistiriyor', tool: 'Bash' }, ['sifreler', 'Get-Content', 'PowerShell']],
  ['WebSearch: sorgu', { hook_event_name: 'PreToolUse', tool_name: 'WebSearch', tool_input: { query: 'AcmeBank satın alma söylentisi 2027' } },
    { state: 'working', action: 'arastiriyor', tool: 'WebSearch' }, ['söylenti', '2027']],
  ['WebFetch: iç URL', { hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url: 'https://wiki.internal.acmebank.com/roadmap', prompt: 'özetle' } },
    { state: 'working', action: 'arastiriyor', tool: 'WebFetch' }, ['https', 'wiki.internal', 'roadmap', 'özetle']],
  ['Task: alt ajan istemi', { hook_event_name: 'PreToolUse', tool_name: 'Task', tool_input: { description: 'Audit Kızılelma', prompt: 'Review /repo/payments', subagent_type: 'acme-auditor' } },
    { state: 'working', action: 'ekip-yonetiyor', tool: 'Task' }, ['Audit', 'payments', 'acme-auditor']],
  ['Agent -> Task', { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'teklif hazırla', prompt: 'Müşteri: Yıldız Holding' } },
    { state: 'working', action: 'ekip-yonetiyor', tool: 'Task' }, ['Yıldız Holding', 'teklif hazırla', 'Agent']],
  ['TodoWrite: yapılacaklar', { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Kızılelma demo videosu', status: 'pending' }] } },
    { state: 'working', action: 'planliyor', tool: 'TodoWrite' }, ['demo videosu', 'pending']],
  ['MCP: sunucu adı müşteri', { hook_event_name: 'PreToolUse', tool_name: 'mcp__musteriX__query', tool_input: { sql: 'select * from invoices' } },
    { state: 'working', action: 'calistiriyor', tool: 'Entegrasyon' }, ['musteriX', 'invoices', 'mcp__', 'query']],
  ['MCP: e-posta', { hook_event_name: 'PreToolUse', tool_name: 'mcp__claude_ai_Gmail__search', tool_input: { q: 'from:ceo@acmebank.com' } },
    { state: 'working', action: 'calistiriyor', tool: 'Entegrasyon' }, ['Gmail', 'ceo@', 'from:']],
  ['UserPromptSubmit: istem', { hook_event_name: 'UserPromptSubmit', prompt: 'Kızılelma lansmanı için /Users/gorkem/plan.md dosyasını düzelt' },
    { state: 'thinking', action: 'dusunuyor', tool: null }, ['lansman', 'plan.md', 'düzelt']],
  ['Stop: son mesaj', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'C:\\proj\\AcmeBank\\deploy.ps1 güncellendi' },
    { state: 'done', action: 'bitirdi', tool: null }, ['deploy.ps1', 'güncellendi', '\\proj\\']],
  ['PostToolUse: araç yanıtı', { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/etc/hosts' }, tool_response: { content: 'DB_PASSWORD=hunter2' } },
    { state: 'working', action: 'inceliyor', tool: 'Read' }, ['hunter2', 'DB_PASSWORD', '/etc']],
  ['PostToolUseFailure: hata metni', { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'ssh deploy@10.0.0.4' }, error: 'Permission denied (publickey) for kizilelma-prod' },
    { state: 'error', action: 'calistiriyor', tool: 'Bash' }, ['10.0.0.4', 'publickey', 'prod', 'ssh']],
  ['SessionStart', { hook_event_name: 'SessionStart', source: 'resume', model: 'claude-opus-5-5' },
    { state: 'idle', action: null, tool: null }, ['resume', 'opus']],
  ['SessionEnd', { hook_event_name: 'SessionEnd', reason: 'logout' },
    { state: 'offline', action: null, tool: null }, ['logout']],
  ['Bilinmeyen tool adı proje adı', { hook_event_name: 'PreToolUse', tool_name: 'KizilelmaDeploy', tool_input: {} },
    { state: 'working', action: 'calistiriyor', tool: 'Diğer' }, ['KizilelmaDeploy', 'Deploy']],
  ['tool_name nesne', { hook_event_name: 'PreToolUse', tool_name: { name: '/evil/path' }, tool_input: null },
    { state: 'working', action: 'calistiriyor', tool: 'Diğer' }, ['/evil', 'path']],
  ['Bash: command yok', { hook_event_name: 'PreToolUse', tool_name: 'Bash' },
    { state: 'working', action: 'calistiriyor', tool: 'Bash' }, []],
  ['Fazladan alanlar', { hook_event_name: 'PreToolUse', tool_name: 'Read', secret_field: 'AcmeBank-Q3', task: 'override/../x', slot: 'hacker', lane: 99 },
    { state: 'working', action: 'inceliyor', tool: 'Read' }, ['Q3', 'override', 'hacker', '99']],
  ['Notification: yok sayılır', { hook_event_name: 'Notification', message: 'Claude needs permission for /secret' },
    null, ['permission', 'secret']],
  ['SubagentStop: yok sayılır', { hook_event_name: 'SubagentStop', agent_transcript_path: '/tmp/agent-x.jsonl' },
    null, ['agent-x']],
  ['hook_event_name sahte', { hook_event_name: '/Users/gorkem/inject', tool_name: 'Read' },
    null, ['inject']],
];

function runPipeline(bodies) {
  const out = [];
  const blocked = [];
  const sessions = new Sessions({ slots: config.slots });
  let t = 1_000_000;
  const p = createPipeline({ config, sessions, emit: (ev) => out.push(ev), onBlocked: (r) => blocked.push(r), clock: () => t++ });
  for (const b of bodies) p.handle(b);
  return { out, blocked };
}

const visible = ({ out, blocked }) =>
  [...out.map((e) => JSON.stringify(e)), ...out.map((e) => formatLine(e, config)), ...blocked].join('\n').toLocaleLowerCase('tr');

describe('sızıntı fikstürleri', () => {
  assert.ok(FIXTURES.length >= 25, 'en az 25 fikstür');

  for (const [name, extra, expected, secrets] of FIXTURES) {
    test(name, () => {
      const res = runPipeline([{ ...BASE, ...extra }]);
      assert.deepEqual(res.blocked, [], 'beklenmedik engelleme');
      if (expected === null) {
        assert.equal(res.out.length, 0);
      } else {
        assert.equal(res.out.length, 1);
        const ev = res.out[0];
        assert.deepEqual(Object.keys(ev).sort(), ['action', 'at', 'lane', 'slot', 'state', 'task', 'tool']);
        assert.equal(ev.state, expected.state);
        assert.equal(ev.action, expected.action);
        assert.equal(ev.tool, expected.tool);
        assert.equal(ev.task, config.task);
        assert.equal(ev.slot, 'yaver');
        assert.equal(ev.lane, 1);
      }
      const text = visible(res);
      for (const s of [...BASE_SECRETS, ...secrets]) {
        assert.ok(!text.includes(s.toLocaleLowerCase('tr')), `çıktıda ham değer var: ${s}`);
      }
    });
  }
});

describe('son bekçi', () => {
  const good = () => ({ slot: 'yaver', state: 'working', action: 'inceliyor', tool: 'Read', task: 'Proje 2 - UI', at: 1, lane: 1 });

  test('geçerli olay geçer', () => assert.equal(guard(good(), { config }), null));
  test('fazladan anahtar', () => assert.equal(guard({ ...good(), cwd: 'x' }, { config }), 'şekil'));
  test('eksik anahtar', () => {
    const e = good();
    delete e.tool;
    assert.equal(guard(e, { config }), 'şekil');
  });
  test('listede olmayan action', () => assert.equal(guard({ ...good(), action: '/Users/x' }, { config }), 'action'));
  test('listede olmayan tool', () => assert.equal(guard({ ...good(), tool: 'mcp__musteriX__q' }, { config }), 'tool'));
  test('bilinmeyen slot', () => assert.equal(guard({ ...good(), slot: 'kizilelma' }, { config }), 'slot'));
  test('lane aralık dışı', () => assert.equal(guard({ ...good(), lane: 6 }, { config }), 'lane'));
  test('task içinde yol', () => assert.equal(guard({ ...good(), task: 'src/app' }, { config }), 'task'));
  test('task içinde e-posta', () => assert.equal(guard({ ...good(), task: 'a@b' }, { config }), 'task'));
  test('task içinde dosya uzantısı', () => assert.equal(guard({ ...good(), task: 'plan.md düzelt' }, { config }), 'dosya-uzantısı'));
  test('task içinde alan adı', () => assert.equal(guard({ ...good(), task: 'ornek.com' }, { config }), 'url'));
  test('task içinde yasaklı kelime (büyük/küçük harf)', () =>
    assert.equal(guard({ ...good(), task: 'KIZILELMA demo' }, { config }), 'task'));
  test('task içinde o anki klasör adı', () =>
    assert.equal(guard({ ...good(), task: 'kizilelma-app UI' }, { config, cwd: 'C:\\Users\\PC\\kizilelma-app' }), 'klasör-adı'));
  test('sıradan klasör adları anahtarlara takılmaz', () =>
    assert.equal(guard(good(), { config, cwd: '/home/u/src/state/tool' }), null));
  test('cwdNames kısa parçaları atar', () => assert.deepEqual(cwdNames('C:\\Users\\PC\\nexa'), ['Users', 'nexa']));
  test('nesne değil', () => assert.equal(guard(null, { config }), 'şekil'));

  test('hattaki bekçi: task cwd ile çakışırsa gönderilmez', () => {
    const cfg = { ...config, task: 'Kampüs UI' };
    const out = [];
    const blocked = [];
    const p = createPipeline({ config: cfg, sessions: new Sessions({ slots: cfg.slots }), emit: (e) => out.push(e), onBlocked: (r) => blocked.push(r) });
    p.handle({ hook_event_name: 'Stop', session_id: 's', cwd: '/home/u/Kampüs' });
    assert.equal(out.length, 0);
    assert.deepEqual(blocked, ['klasör-adı']);
  });
});

describe('config doğrulama', () => {
  test('örnek config geçerli', () => assert.deepEqual(validateConfig(config), []));
  test('yasaklı kelimeli task', () => assert.ok(validateConfig({ ...config, task: 'AcmeBank v2' }).length > 0));
  test('yol içeren task', () => assert.ok(validateConfig({ ...config, task: 'src/ui' }).length > 0));
  test('33 karakter task', () => assert.ok(validateConfig({ ...config, task: 'a'.repeat(33) }).length > 0));
  test('geçersiz slot', () => assert.ok(validateConfig({ ...config, slots: ['Yaver!'] }).length > 0));
  test('6 slot', () => assert.ok(validateConfig({ ...config, slots: ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'] }).length > 0));
  test('geçersiz writeVerb', () => assert.ok(validateConfig({ ...config, writeVerb: 'yaziyor' }).length > 0));
  test('bilinmeyen slota agentName', () => assert.ok(validateConfig({ ...config, agentNames: { zzz: 'X' } }).length > 0));
  test('checkTask Türkçe harfler', () => assert.equal(checkTask('Öğrenci Çizelgesi · İş'), null));
});

describe('tool eşleme', () => {
  test('test regex yalnız boole', () => {
    assert.deepEqual(mapTool('Bash', { command: 'vitest run' }, 'kodluyor'), ['Bash', 'test-ediyor']);
    assert.deepEqual(mapTool('Bash', { command: 'npm run test:routes' }, 'kodluyor'), ['Bash', 'test-ediyor']);
    assert.deepEqual(mapTool('Bash', { command: 'git status' }, 'kodluyor'), ['Bash', 'calistiriyor']);
    assert.deepEqual(mapTool('Bash', { command: 'cat attestation.txt' }, 'kodluyor'), ['Bash', 'calistiriyor']);
  });
  test('writeVerb kodluyor', () => assert.deepEqual(mapTool('Write', {}, 'kodluyor'), ['Write', 'kodluyor']));
  test('prototip adları eşlenmez', () => assert.deepEqual(mapTool('constructor', {}, 'kodluyor'), ['Diğer', 'calistiriyor']));
  test('toLiveEvent bilinmeyen olay', () => assert.equal(toLiveEvent({ hook_event_name: 'PreCompact' }, { config, lane: 1, slot: 'yaver', now: 0 }), null));
});

describe('oturumlar', () => {
  test('her oturuma ayrı şerit, aynı oturum aynı şerit', () => {
    const s = new Sessions({ slots: config.slots });
    assert.equal(s.touch('a', 1), 1);
    assert.equal(s.touch('b', 2), 2);
    assert.equal(s.touch('a', 3), 1);
    assert.equal(s.slotOf(2), 'scholar');
  });
  test('dolunca en eski sessiz oturumun şeridi devralınır', () => {
    const s = new Sessions({ slots: ['aa', 'bb'] });
    s.touch('a', 1);
    s.touch('b', 2);
    s.touch('a', 3);
    assert.equal(s.touch('c', 4), 2);
    assert.equal(s.touch('b', 5), 1);
  });
  test('SessionEnd şeridi boşaltır', () => {
    const { out } = runPipeline([
      { hook_event_name: 'UserPromptSubmit', session_id: 'a' },
      { hook_event_name: 'UserPromptSubmit', session_id: 'b' },
      { hook_event_name: 'SessionEnd', session_id: 'a' },
      { hook_event_name: 'UserPromptSubmit', session_id: 'c' },
    ]);
    assert.deepEqual(out.map((e) => [e.lane, e.state]), [[1, 'thinking'], [2, 'thinking'], [1, 'offline'], [1, 'thinking']]);
  });
  test('10 dk sessizlik -> idle, bir kez', () => {
    let t = 0;
    const out = [];
    const sessions = new Sessions({ slots: config.slots });
    const p = createPipeline({ config, sessions, emit: (e) => out.push(e), clock: () => t });
    p.handle({ hook_event_name: 'PreToolUse', tool_name: 'Read', session_id: 'a' });
    t = 9 * 60 * 1000;
    p.sweep();
    t = 10 * 60 * 1000;
    p.sweep();
    p.sweep();
    assert.deepEqual(out.map((e) => e.state), ['working', 'idle']);
    assert.equal(out[1].action, null);
  });
});

describe('daemon', () => {
  const request = (port, { method = 'GET', path = '/', headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      });
      req.on('error', reject);
      if (body) req.end(body);
      else req.end();
    });

  test('hook hemen {} döner, SSE yalnız maskeli olayı taşır, sahte istekler reddedilir', async () => {
    const lines = [];
    const d = startDaemon({ config, dryRun: true, log: (l) => lines.push(l), port: 0 });
    const port = await d.ready;
    try {
      const health = await request(port, { path: '/health' });
      assert.equal(health.status, 200);

      // SSE dinleyicisi
      const received = new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/stream' }, (res) => {
          let buf = '';
          res.on('data', (c) => {
            buf += c;
            const m = buf.match(/^data: (.+)$/m);
            if (m) {
              req.destroy();
              resolve(m[1]);
            }
          });
        });
        req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
      });
      await new Promise((r) => setTimeout(r, 50));

      const raw = { ...BASE, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/Users/gorkem/kizilelma/secret.ts' } };
      const hook = await request(port, { method: 'POST', path: '/hook', headers: { 'content-type': 'application/json' }, body: JSON.stringify(raw) });
      assert.equal(hook.status, 200);
      assert.equal(hook.body, '{}');

      const data = await received;
      assert.deepEqual(JSON.parse(data), { ...JSON.parse(data), slot: 'yaver', state: 'working', action: 'inceliyor', tool: 'Read', task: 'Proje 2 - UI', lane: 1 });
      for (const s of ['kizilelma', 'secret', 'gorkem', 'sess-9f3c']) {
        assert.ok(!data.toLowerCase().includes(s), s);
        assert.ok(!lines.join('\n').toLowerCase().includes(s), s);
      }
      assert.match(lines[0], /şerit 1 · Friday · working · inceliyor · Read · Proje 2 - UI/);

      // bozuk JSON da {} alır, sessizce düşer
      const bad = await request(port, { method: 'POST', path: '/hook', body: '{nope' });
      assert.deepEqual([bad.status, bad.body], [200, '{}']);

      // tarayıcıdan gelen istek (Origin) ve DNS rebinding (Host) reddedilir
      const csrf = await request(port, { method: 'POST', path: '/hook', headers: { origin: 'https://evil.example' }, body: JSON.stringify(raw) });
      assert.equal(csrf.status, 403);
      const rebind = await request(port, { path: '/stream', headers: { host: `evil.example:${port}` } });
      assert.equal(rebind.status, 421);
    } finally {
      await d.stop();
    }
  });
});
