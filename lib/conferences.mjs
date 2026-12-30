// 학회 논문 목록: Paper Copilot이 정리한 공개 데이터(OpenReview, 공식 프로시딩)를 받아 저장한다.
import { normalize } from './text.mjs';
import { transaction } from './db.mjs';

const BASE = 'https://huggingface.co/datasets/papercopilot/paperlists/resolve/main';
// KDD, WWW, SIGGRAPH는 이 자료에 초록이 없어서 주제를 셀 수 없다.
export const FIELDS = {
  '머신러닝': { iclr: 'ICLR', nips: 'NeurIPS', icml: 'ICML', aistats: 'AISTATS' },
  '언어': { acl: 'ACL', emnlp: 'EMNLP', naacl: 'NAACL', colm: 'COLM' },
  '비전': { cvpr: 'CVPR', iccv: 'ICCV', eccv: 'ECCV' },
  'AI 전반': { aaai: 'AAAI', ijcai: 'IJCAI' },
  '로보틱스': { corl: 'CoRL', rss: 'RSS', icra: 'ICRA', iros: 'IROS' },
};
const VENUES = Object.assign({}, ...Object.values(FIELDS));
const FIRST_YEAR = 2021;
const TRACKS = new Set(['main', 'Datasets & Benchmarks', 'Evaluations & Datasets']);

/** 받아야 할 학회 목록. 새 연도가 데이터셋에 추가되면 자동으로 포함된다. */
export async function listEditions() {
  const res = await fetch(`${BASE}/editions.csv`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`학회 목록을 받지 못했습니다 (HTTP ${res.status})`);
  const out = [];
  for (const line of (await res.text()).split('\n')) {
    const [code, year] = line.split(',');
    if (VENUES[code] && Number(year) >= FIRST_YEAR) out.push({ id: `${code}${year}`, code, venue: VENUES[code], year: Number(year) });
  }
  return out;
}

export async function fetchEtag(ed) {
  const res = await fetch(`${BASE}/${ed.code}/${ed.id}.json`, { method: 'HEAD', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${ed.id}: HTTP ${res.status}`);
  return res.headers.get('etag') ?? '';
}

export async function downloadEdition(ed) {
  const res = await fetch(`${BASE}/${ed.code}/${ed.id}.json`, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${ed.id}: HTTP ${res.status}`);
  return res.json();
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const numbers = (s) => String(s ?? '').split(';').filter((x) => x.trim() !== '').map(Number).filter(Number.isFinite);

export function toPapers(ed, rows) {
  const seen = new Set();
  const papers = [];
  for (const r of rows) {
    if (!r.title || !TRACKS.has(r.track) || r.status === 'Desk Reject') continue;
    // ICLR만 탈락·철회 논문까지 전부 공개한다. 다른 학회의 탈락 논문은 일부(동의한 것)뿐이라 비율을 왜곡하므로 뺀다.
    if (ed.code !== 'iclr' && /reject|withdraw/i.test(r.status ?? '')) continue;
    // Findings·데모·산업 트랙은 해마다 자료에 있다 없다 해서, 본회의 논문만 남겨야 연도끼리 비교된다
    if (/finding|demonstration|industry/i.test(r.status ?? '')) continue;
    const pid = r.id || normalize(r.title);
    if (seen.has(pid)) continue;
    seen.add(pid);
    const ratings = numbers(r.rating);
    const avg = (k) => { const v = numbers(r[k]); return v.length ? mean(v) : null; };
    const m = ratings.length ? mean(ratings) : null;
    papers.push({
      key: `${ed.id}:${pid}`,
      title: r.title.replace(/\s+/g, ' ').trim(),
      abstract: (r.abstract ?? '').replace(/\s+/g, ' ').trim(),
      keywords: r.keywords || null, area: r.primary_area || null, status: { 'Top-5%': 'Oral', 'Top-25%': 'Spotlight' }[r.status] ?? (r.status || null),
      authors: (r.author ?? '').split(';').filter(Boolean).join(', ') || null,
      url: /^https?:\/\//.test(r.site ?? '') ? r.site : null,
      rating: m,
      spread: ratings.length > 1 ? Math.sqrt(mean(ratings.map((x) => (x - m) ** 2))) : null,
      scores: ratings.length ? ratings.join(' · ') : null,
      soundness: avg('soundness'), contribution: avg('contribution') ?? avg('informativeness'), presentation: avg('presentation'),
      citations: r.gs_citation >= 0 && r.gs_citation !== '' ? Number(r.gs_citation) : null,
      pct: null,
    });
  }
  const metric = metricOf(papers);
  if (metric) assignPercentiles(papers, metric === 'review' ? 'rating' : 'citations');
  return papers;
}

/** 반응을 무엇으로 볼지: 공개된 리뷰 점수, 없으면 인용 수. 인용이 아직 안 쌓인 학회는 비워둔다. */
export function metricOf(papers) {
  const part = (f) => papers.filter(f).length / Math.max(1, papers.length);
  return part((p) => p.rating != null) > 0.15 ? 'review' : part((p) => p.citations > 0) >= 0.5 ? 'citation' : null;
}

/** 학회마다 점수 척도가 달라서(ICLR 2026은 0~10, 2027은 1~4) 같은 학회 안에서의 백분위로 바꾼다. 동점은 가운데 순위. */
export function assignPercentiles(papers, by) {
  const rated = papers.filter((p) => p[by] != null).sort((a, b) => a[by] - b[by]);
  for (let i = 0; i < rated.length;) {
    let j = i;
    while (j < rated.length && rated[j][by] === rated[i][by]) j++;
    const pct = (100 * (i + j)) / 2 / rated.length;
    for (; i < j; i++) rated[i].pct = pct;
  }
}

export function storeEdition(db, ed, papers, etag) {
  transaction(db, () => {
    const known = new Map(db.prepare('SELECT key, id FROM papers WHERE edition = ?').all(ed.id).map((r) => [r.key, r.id]));
    const delFts = db.prepare('DELETE FROM papers_fts WHERE rowid = ?');
    const addFts = db.prepare('INSERT INTO papers_fts(rowid, body) VALUES(?, ?)');
    const upsert = db.prepare(`
      INSERT INTO papers(key, edition, title, abstract, keywords, area, status, authors, url, rating, pct, spread, scores, soundness, contribution, presentation, citations)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET title=excluded.title, abstract=excluded.abstract, keywords=excluded.keywords, area=excluded.area,
        status=excluded.status, authors=excluded.authors, url=excluded.url, rating=excluded.rating, pct=excluded.pct, spread=excluded.spread,
        scores=excluded.scores, soundness=excluded.soundness, contribution=excluded.contribution, presentation=excluded.presentation, citations=excluded.citations
      RETURNING id`);
    for (const p of papers) {
      const { id } = upsert.get(p.key, ed.id, p.title, p.abstract, p.keywords, p.area, p.status, p.authors, p.url, p.rating, p.pct,
        p.spread, p.scores, p.soundness, p.contribution, p.presentation, p.citations);
      if (known.has(p.key)) { delFts.run(id); known.delete(p.key); }
      addFts.run(id, normalize(`${p.title} . ${p.abstract}`));
    }
    const delPaper = db.prepare('DELETE FROM papers WHERE id = ?');
    for (const id of known.values()) { delFts.run(id); delPaper.run(id); }
    db.prepare(`INSERT OR REPLACE INTO editions(id, venue, year, scope, total, rated, metric, etag, imported) VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(ed.id, ed.venue, ed.year, ed.scope ?? (ed.code === 'iclr' ? 'submitted' : 'accepted'), papers.length,
        papers.filter((p) => p.pct != null).length, metricOf(papers), etag, new Date().toISOString());
  });
}
