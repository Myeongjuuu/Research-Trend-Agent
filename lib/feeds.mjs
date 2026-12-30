// 새 논문: arXiv(키워드별)와 Hugging Face Daily Papers(커뮤니티 추천 수)
import { normalize, decodeEntities } from './text.mjs';
import { transaction } from './db.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AGENT = { 'User-Agent': 'paper-pulse/0.1 (personal research tool)' };

export function parseAtom(xml) {
  const pick = (s, tag) => decodeEntities(s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '').replace(/\s+/g, ' ').trim();
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    arxiv: pick(e, 'id').match(/abs\/(.+?)(v\d+)?$/)?.[1],
    title: pick(e, 'title'), abstract: pick(e, 'summary'), published: pick(e, 'published').slice(0, 10),
    authors: [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => decodeEntities(m[1]).trim()).join(', '),
  })).filter((p) => p.arxiv && p.title);
}

// arXiv는 요청 사이에 3초 간격을 요구한다. 모든 호출이 이 줄을 통과한다.
let gate = Promise.resolve();
function arxivQuery(params) {
  const run = gate.then(async () => {
    const url = `https://export.arxiv.org/api/query?${new URLSearchParams(params)}`;
    for (let i = 0; ; i++) {
      const res = await fetch(url, { headers: AGENT, signal: AbortSignal.timeout(40_000) });
      if (res.ok) return parseAtom(await res.text());
      if (i >= 2 || (res.status !== 429 && res.status < 500)) throw new Error(`arXiv 응답 오류 (HTTP ${res.status})`);
      await sleep(10_000 * (i + 1));
    }
  });
  gate = run.catch(() => {}).then(() => sleep(3000));
  return run;
}

export function arxivForKeyword(word) {
  const words = word.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (!words.length) return Promise.resolve([]);
  return arxivQuery({ search_query: words.map((w) => `abs:${w}`).join(' AND '), sortBy: 'submittedDate', sortOrder: 'descending', max_results: '100' });
}

/** 학회 논문의 전문을 찾기 위해 제목이 같은 arXiv 논문을 찾는다. */
export async function arxivByTitle(title) {
  const words = (title.match(/[A-Za-z0-9]+/g) ?? []).filter((w) => w.length > 2).slice(0, 12);
  if (words.length < 2) return null;
  const hits = await arxivQuery({ search_query: words.map((w) => `ti:${w}`).join(' AND '), max_results: '5' });
  const want = normalize(title);
  return hits.find((h) => normalize(h.title) === want)?.arxiv ?? null;
}

/** skip: 며칠 전부터 거슬러 받을지 */
export async function hfDaily(days = 30, skip = 0) {
  const dates = Array.from({ length: days }, (_, i) => new Date(Date.now() - (i + skip) * 864e5).toISOString().slice(0, 10));
  const out = [];
  let failed = 0;
  const take = async () => {
    for (let d; (d = dates.shift());) {
      try {
        const res = await fetch(`https://huggingface.co/api/daily_papers?date=${d}&limit=100`, { headers: AGENT, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) { if (res.status !== 400 && res.status !== 404) failed++; continue; } // 아직 열리지 않은 날짜는 400
        for (const x of await res.json()) {
          const p = x.paper;
          if (/^\d{4}\.\d{4,5}$/.test(p?.id ?? '')) out.push({
            arxiv: p.id, title: (p.title ?? '').replace(/\s+/g, ' ').trim(), abstract: (p.summary ?? '').replace(/\s+/g, ' ').trim(),
            published: (p.publishedAt ?? '').slice(0, 10), authors: (p.authors ?? []).map((a) => a.name).join(', '),
            upvotes: p.upvotes ?? 0, stars: p.githubStars ?? null, hf_date: d,
          });
        }
      } catch { failed++; }
    }
  };
  await Promise.all([take(), take(), take(), take()]);
  if (failed > days / 2) throw new Error('Hugging Face Daily Papers를 받지 못했습니다');
  return out;
}

export function storeArxiv(db, papers) {
  const find = db.prepare('SELECT id FROM papers WHERE key = ?');
  const up = db.prepare(`
    INSERT INTO papers(key, edition, title, abstract, authors, url, arxiv, published, upvotes, stars, hf_date) VALUES(?, 'arxiv', ?,?,?,?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET upvotes = coalesce(excluded.upvotes, upvotes), stars = coalesce(excluded.stars, stars), hf_date = coalesce(excluded.hf_date, hf_date)
    RETURNING id`);
  const fts = db.prepare('INSERT INTO papers_fts(rowid, body) VALUES(?, ?)');
  let added = 0;
  transaction(db, () => {
    for (const p of papers) {
      const key = `arxiv:${p.arxiv}`;
      const isNew = !find.get(key);
      const { id } = up.get(key, p.title, p.abstract, p.authors, `https://arxiv.org/abs/${p.arxiv}`, p.arxiv, p.published, p.upvotes ?? null, p.stars ?? null, p.hf_date ?? null);
      if (isNew) { fts.run(id, normalize(`${p.title} . ${p.abstract}`)); added++; }
    }
  });
  return added;
}

/** 참고문헌 목록: [{ id, text }] */
export const parseReferences = (html) => [...html.matchAll(/<li[^>]*id="(bib\.[\w.]+)"[^>]*class="[^"]*ltx_bibitem[^>]*>([\s\S]*?)<\/li>/g)].map(([, id, body]) => ({ id, text: decodeEntities(body.replace(/<span class="ltx_bibblock ltx_bib_cited">[\s\S]*$/, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() }));
/** arXiv 번호로 논문 한 편 */
export const arxivById = async (id) => (await arxivQuery({ id_list: id, max_results: '1' }))[0] ?? null;

/** arXiv HTML 전문을 절 단위로 나눈다. HTML판이 없으면 null. */
export async function arxivFullText(arxiv) { const html = await arxivHtml(arxiv); return html && parseSections(html); }
export async function arxivHtml(arxiv) {
  const res = await fetch(`https://arxiv.org/html/${arxiv}`, { headers: AGENT, signal: AbortSignal.timeout(40_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`arXiv 전문 응답 오류 (HTTP ${res.status})`);
  return res.text();
}

/** cites: true면 인용 표시를 지우지 않고 ⟦bib3 bib7⟧로 남긴다 */
export function parseSections(html, { cites = false } = {}) {
  const start = html.search(/<article[^>]*class="[^"]*ltx_document/);
  if (start < 0) return null;
  let body = html.slice(start, html.indexOf('</article>', start) >>> 0);
  body = body
    .replace(/<(script|style|nav|svg|button)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<math\b[^>]*?alttext="([^"]*)"[\s\S]*?<\/math>/gi, ' $1 ')
    .replace(/<cite\b[\s\S]*?<\/cite>/gi, (c) => (cites ? ` ⟦${[...c.matchAll(/#(bib\.[\w.]+)/g)].map((m) => m[1]).join(' ')}⟧ ` : ' '));
  const parts = body.split(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
  const clean = (s) => decodeEntities(s.replace(/\s+/g, ' ').replace(/<\/(p|div|tr|li|h\d|figcaption)>/gi, '\n').replace(/<\/?(?:span|em|b|i|strong|a|sup|sub)\b[^>]*>/gi, '').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  const sections = [];
  for (let i = 1; i < parts.length; i += 2) {
    const name = clean(parts[i]).replace(/\s+/g, ' ');
    if (/^(references|bibliography|acknowledg)/i.test(name)) continue;
    const text = clean(parts[i + 1] ?? '');
    if (text.length > 80) sections.push({ name, text });
  }
  return sections.length >= 2 ? sections : null;
}

