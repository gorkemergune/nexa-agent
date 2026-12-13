// Maskeleme sözleşmesi (PLAN.md §2). Saf fonksiyonlar: ağ, dosya, saat yok.
//
// Ham hook gövdesinden okunan alanlar ve neden:
//   hook_event_name   -> state/action seçimi
//   tool_name         -> tool/action seçimi (MCP adı atılır)
//   tool_input.command (yalnız Bash/PowerShell) -> yalnızca "test mi?" boole'u
//   cwd               -> yalnızca son bekçide karşılaştırma (dışarı çıkmaz)
// Bunların hiçbiri çıktı nesnesine kopyalanmaz. Çıktıdaki her string ya sabit bir
// listeden ya da config.task'tan gelir.

export const STATES = Object.freeze(['working', 'thinking', 'idle', 'done', 'error', 'offline']);
export const ACTIONS = Object.freeze([
  'arastiriyor', 'inceliyor', 'tasarliyor', 'kodluyor', 'test-ediyor',
  'calistiriyor', 'planliyor', 'ekip-yonetiyor', 'dusunuyor', 'bitirdi',
]);
export const TOOLS = Object.freeze([
  'Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch',
  'Task', 'TodoWrite', 'Entegrasyon', 'Diğer',
]);
export const WRITE_VERBS = Object.freeze(['kodluyor', 'tasarliyor']);
export const MAX_LANES = 5;

export const TASK_RE = /^[\p{L}\p{N} ._·-]{1,32}$/u;
export const SLOT_RE = /^[a-z0-9-]{2,24}$/;
// Bash komutu yalnızca bu regex'e karşı yerelde test edilir; komut metni tutulmaz.
export const TEST_CMD_RE = /\b(test|tests|jest|vitest|pytest|mocha|playwright|cypress|phpunit|rspec)\b/i;

const EVENT_KEYS = Object.freeze(['slot', 'state', 'action', 'tool', 'task', 'at', 'lane']);

// Claude Code tool adı -> [tool, action]. 'WRITE' config.writeVerb ile değiştirilir.
const TOOL_MAP = Object.freeze({
  Read: ['Read', 'inceliyor'],
  Grep: ['Grep', 'inceliyor'],
  Glob: ['Glob', 'inceliyor'],
  LS: ['Glob', 'inceliyor'], // LS tool listesinde yok; en yakını Glob
  WebSearch: ['WebSearch', 'arastiriyor'],
  WebFetch: ['WebFetch', 'arastiriyor'],
  Edit: ['Edit', 'WRITE'],
  MultiEdit: ['Edit', 'WRITE'],
  NotebookEdit: ['Edit', 'WRITE'],
  Write: ['Write', 'WRITE'],
  Bash: ['Bash', 'BASH'],
  PowerShell: ['Bash', 'BASH'], // Windows'taki kabuk aracı
  Task: ['Task', 'ekip-yonetiyor'],
  Agent: ['Task', 'ekip-yonetiyor'],
  TodoWrite: ['TodoWrite', 'planliyor'],
});

const lower = (s) => String(s).toLocaleLowerCase('tr');

/** Hook'taki tool adını [tool, action] çiftine indirger. Ham ad asla geri dönmez. */
export function mapTool(toolName, toolInput, writeVerb) {
  const name = typeof toolName === 'string' ? toolName : '';
  if (name.startsWith('mcp__')) return ['Entegrasyon', 'calistiriyor'];
  const hit = Object.hasOwn(TOOL_MAP, name) ? TOOL_MAP[name] : null;
  if (!hit) return ['Diğer', 'calistiriyor'];
  let [tool, action] = hit;
  if (action === 'WRITE') action = writeVerb;
  if (action === 'BASH') {
    const cmd = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
    action = TEST_CMD_RE.test(cmd) ? 'test-ediyor' : 'calistiriyor';
  }
  return [tool, action];
}

/** Config'i doğrular; hata listesi döner (boş = geçerli). */
export function validateConfig(config) {
  const errors = [];
  if (!config || typeof config !== 'object') return ['config bir nesne olmalı'];
  const { slots, task, writeVerb, bannedWords, agentNames } = config;
  if (!Array.isArray(slots) || slots.length === 0) errors.push('slots boş olmamalı');
  else {
    if (slots.length > MAX_LANES) errors.push(`slots en fazla ${MAX_LANES} olabilir`);
    for (const s of slots) if (typeof s !== 'string' || !SLOT_RE.test(s)) errors.push(`geçersiz slot: ${s}`);
    if (new Set(slots).size !== slots.length) errors.push('slots tekrar içermemeli');
  }
  if (!WRITE_VERBS.includes(writeVerb)) errors.push(`writeVerb şunlardan biri olmalı: ${WRITE_VERBS.join(', ')}`);
  if (!Array.isArray(bannedWords)) errors.push('bannedWords bir liste olmalı');
  else if (bannedWords.some((w) => typeof w !== 'string' || w.trim() === '')) errors.push('bannedWords boş öğe içermemeli');
  const taskErr = checkTask(task, Array.isArray(bannedWords) ? bannedWords : []);
  if (taskErr) errors.push(`task: ${taskErr}`);
  if (agentNames !== undefined) {
    if (!agentNames || typeof agentNames !== 'object') errors.push('agentNames bir nesne olmalı');
    else for (const [k, v] of Object.entries(agentNames)) {
      if (!Array.isArray(slots) || !slots.includes(k)) errors.push(`agentNames: bilinmeyen slot ${k}`);
      if (typeof v !== 'string' || !/^[\p{L}\p{N} ._-]{1,24}$/u.test(v)) errors.push(`agentNames.${k} geçersiz`);
    }
  }
  return errors;
}

/** Görev etiketi kuralı; sorun yoksa null. */
export function checkTask(task, bannedWords = []) {
  if (typeof task !== 'string' || !TASK_RE.test(task)) return 'harf, rakam, boşluk ve . _ · - ile 1-32 karakter olmalı';
  const t = lower(task);
  if (bannedWords.some((w) => t.includes(lower(w)))) return 'yasaklı kelime içeriyor';
  return null;
}

/** cwd'yi yalnız karşılaştırma için klasör adlarına böler (bellekte kalır). */
export function cwdNames(cwd) {
  if (typeof cwd !== 'string') return [];
  return cwd.split(/[\\/:]+/).map((p) => p.trim()).filter((p) => p.length >= 3);
}

const LEAK_PATTERNS = [
  ['yol-ayırıcı', /[\\/~]/],
  ['dosya-uzantısı', /\.(ts|tsx|js|jsx|mjs|cjs|py|md|mdx|json|ya?ml|toml|env|txt|html?|css|sh|ps1|sql|go|rs|java|kt|swift|rb|php|cs|cpp|c|h)\b/i],
  ['url', /\b(https?|ftp|file|wss?):|www\.|\b[a-z0-9-]+\.(com|net|org|io|dev|app|tech|ai|co)\b/i],
  ['e-posta', /@/],
];

/**
 * Son bekçi (fail-closed). Nesne gönderilebilir ise null, değilse engelleme nedeni.
 * Neden metni ham değeri içermez; yerel log'a güvenle yazılabilir.
 */
export function guard(event, { config, cwd } = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return 'şekil';
  const keys = Object.keys(event);
  if (keys.length !== EVENT_KEYS.length || !EVENT_KEYS.every((k) => keys.includes(k))) return 'şekil';
  const slots = config?.slots ?? [];
  if (!slots.includes(event.slot)) return 'slot';
  if (!STATES.includes(event.state)) return 'state';
  if (event.action !== null && !ACTIONS.includes(event.action)) return 'action';
  if (event.tool !== null && !TOOLS.includes(event.tool)) return 'tool';
  if (!Number.isInteger(event.lane) || event.lane < 1 || event.lane > MAX_LANES) return 'lane';
  if (!Number.isFinite(event.at)) return 'at';
  const banned = config?.bannedWords ?? [];
  if (checkTask(event.task, banned)) return 'task';

  const json = JSON.stringify(event);
  for (const [name, re] of LEAK_PATTERNS) if (re.test(json)) return name;
  const j = lower(json);
  if (banned.some((w) => j.includes(lower(w)))) return 'yasaklı-kelime';
  // cwd adları yalnız serbest metin alanında aranır: diğer alanlar sabit listelerden gelir
  // ve yukarıda tek tek doğrulandı. (Ör. "src" adlı klasör 'slot' anahtarına takılmasın.)
  const t = lower(event.task);
  if (cwdNames(cwd).some((n) => t.includes(lower(n)))) return 'klasör-adı';
  return null;
}

/**
 * Ham hook gövdesi -> LiveEvent | null.
 * null: bu olay dışarıya hiçbir şey üretmez (bilinmeyen olay türü).
 * Lane/slot eşlemesi çağıranın işidir (sessions.mjs); burada yalnız verilir.
 */
export function toLiveEvent(raw, { config, lane, slot, now }) {
  if (!raw || typeof raw !== 'object') return null;
  const ev = raw.hook_event_name;
  let state, action, tool;
  switch (ev) {
    case 'PreToolUse':
    case 'PostToolUse':
      [tool, action] = mapTool(raw.tool_name, raw.tool_input, config.writeVerb);
      state = 'working';
      break;
    case 'PostToolUseFailure':
      [tool, action] = mapTool(raw.tool_name, raw.tool_input, config.writeVerb);
      state = 'error';
      break;
    case 'UserPromptSubmit':
      state = 'thinking'; action = 'dusunuyor'; tool = null;
      break;
    case 'Stop':
      state = 'done'; action = 'bitirdi'; tool = null;
      break;
    case 'SessionStart':
      state = 'idle'; action = null; tool = null;
      break;
    case 'SessionEnd':
      state = 'offline'; action = null; tool = null;
      break;
    default:
      return null;
  }
  return { slot, state, action, tool, task: config.task, at: now, lane };
}
