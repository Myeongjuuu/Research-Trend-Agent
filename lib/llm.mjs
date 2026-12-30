import Anthropic from '@anthropic-ai/sdk';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './db.mjs';

export const CLAUDE_MODEL = 'claude-opus-5-6';
const OLLAMA = process.env.OLLAMA_HOST_URL ?? 'http://127.0.0.1:11434';

/** Claude 인증이 있는지 본다. 켜둔 채로 .env를 채우거나 로그인해도 인식하도록 부를 때마다 확인한다.
 *  로그인 정보는 파일이 있는지만 보고 내용은 읽지 않는다(읽는 것은 SDK의 몫). */
export function claudeReady(root = ROOT) {
  const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
  const dropEmpty = () => KEYS.forEach((k) => { if (!process.env[k]?.trim()) delete process.env[k]; });
  dropEmpty();
  if (KEYS.some((k) => process.env[k])) return true;
  const file = join(root, '.env');
  if (existsSync(file)) { process.loadEnvFile(file); dropEmpty(); }
  if (KEYS.some((k) => process.env[k])) return true;
  const base = process.env.ANTHROPIC_CONFIG_DIR
    ?? (process.platform === 'win32' && process.env.APPDATA ? join(process.env.APPDATA, 'Anthropic') : join(homedir(), '.config', 'anthropic'));
  try { return readdirSync(join(base, 'credentials')).some((f) => f.endsWith('.json')); } catch { return false; }
}
export const NEEDS_LOGIN = 'Claude 인증이 필요합니다. 설정에서 방법을 확인하세요.';

export const defaultEngine = () => (claudeReady() ? 'claude' : 'ollama');

export async function ollamaModels() {
  try {
    const res = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(12_000) });
    return (await res.json()).models.map((m) => m.name);
  } catch { return []; }
}

/** 스키마에 맞는 JSON을 받는다. engine: 'claude' | 'ollama'
 *  check(data)는 고칠 점을 문장 목록으로 돌려준다. 작은 로컬 모델은 형식을 자주 어겨서 한 번 다시 쓰게 한다. */
export async function generate({ engine, ollamaModel, system, prompt, schema, check = () => [], temperature = 0.2 }) {
  if (engine === 'claude') return viaClaude({ system, prompt, schema });
  const ask = (text) => viaOllama({ model: ollamaModel, system, prompt: text, schema, temperature });
  const faults = (data) => {
    const words = strayWords(data);
    return [...check(data), ...(words.length ? [`다른 문자가 섞인 잘못된 단어가 있었다: ${words.join(', ')}. 이 단어들은 영어 원어(예: epilepsy, decoding)로 쓴다. 한글과 영어 알파벳만 쓴다.`] : [])];
  };
  const first = await ask(prompt).catch((e) => { if (e.retry) return ask(prompt); throw e; });
  const before = faults(first.data);
  if (!before.length) return first;
  const again = await ask(`${prompt}\n\n앞선 답의 잘못된 점을 고쳐서 처음부터 다시 쓴다:\n- ${before.join('\n- ')}`).catch(() => first);
  return faults(again.data).length < before.length ? again : first;
}

export const strayWords = (data) => [...new Set(JSON.stringify(data).match(/[\p{L}]*[\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff][\p{L}]*/gu) ?? [])];

let client;
async function viaClaude({ system, prompt, schema }) {
  if (!claudeReady()) throw new Error(NEEDS_LOGIN);
  let msg;
  try {
    client ??= new Anthropic();
    msg = await client.beta.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: 32000,
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }).finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) client = null; // 다시 인증하면 새로 읽는다
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude 인증에 실패했습니다. API 키나 로그인을 확인하세요.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude 요청 한도에 걸렸습니다. 잠시 뒤 다시 시도하세요.');
    if (/credit balance is too low/i.test(e.message)) throw new Error('Claude 크레딧이 부족합니다. Claude Console의 Billing에서 확인하세요.');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude 오류: ${e.message}`);
    throw new Error(`Claude를 쓸 수 없습니다: ${e.message}`);
  }
  if (msg.stop_reason !== 'end_turn') throw new Error(`Claude가 요약을 끝내지 못했습니다 (${msg.stop_reason})`);
  return { data: parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('')), model: msg.model };
}

/** 작은 모델이 한 칸에 끝없이 쓰는 것을 문법 수준에서 막는다. */
export function capped(schema, name = '') {
  if (schema.type === 'string') return { ...schema, maxLength: name === 'one_line' ? 240 : 500 };
  if (schema.type === 'array') return { ...schema, items: capped(schema.items), maxItems: 5 };
  if (schema.properties) return { ...schema, properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, capped(v, k)])) };
  return schema;
}

async function viaOllama({ model, system, prompt, schema, temperature }) {
  if (!model) throw new Error('Ollama 모델이 없습니다. Ollama를 켜거나 설정에서 엔진을 바꾸세요.');
  let res;
  try {
    res = await fetch(`${OLLAMA}/api/chat`, {
      method: 'POST',
      signal: AbortSignal.timeout(290_000),
      body: JSON.stringify({
        model, stream: false, think: false, format: capped(schema), keep_alive: '10m',
        options: { num_ctx: 22528, num_predict: 4500, temperature },
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      }),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'Ollama 응답이 너무 오래 걸립니다.' : 'Ollama에 연결할 수 없습니다. Ollama가 켜져 있는지 확인하세요.');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Ollama 오류: ${body.error ?? res.status}`);
  if (body.done_reason === 'length') throw Object.assign(new Error('요약이 길이 제한에서 잘렸습니다. 다시 시도하세요.'), { retry: true });
  return { data: parse(body.message.content), model };
}

function parse(text) {
  try { return JSON.parse(text); } catch { throw new Error('모델이 올바른 형식으로 답하지 않았습니다. 다시 시도하세요.'); }
}
