import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { openDb, getCache, setCache, ROOT } from './lib/db.mjs';
import { rank, cluster } from './lib/focus.mjs';
import { searchPlan, closest, compareIdea, similarIds } from './lib/ideacheck.mjs';
import { writeBrief, english, mended } from './lib/briefs.mjs';
import { weekOf, defaultWeek, addDays, risingTopics, arrival, writeWeekly, tellPaper } from './lib/weekly.mjs';
import { findIssues } from './lib/issues.mjs';
import { Trends, PAPER_COLS } from './lib/trends.mjs';
import { arxivForKeyword, hfDaily, storeArxiv } from './lib/feeds.mjs';
import { summarize, ideate } from './lib/summarize.mjs';
import { footed, synthesize } from './lib/analyze.mjs';
import { arxivById, arxivByTitle } from './lib/feeds.mjs';
import { defaultEngine, claudeReady, ollamaModels, CLAUDE_MODEL, NEEDS_LOGIN } from './lib/llm.mjs';
import { nearQuery, normalize, phraseQuery } from './lib/text.mjs';

const PORT = Number(process.env.PORT ?? 5177);
const SYNC_EVERY = 6 * 3600e3;
const RECENT_DAYS = 45;
const db = openDb();
const trends = new Trends(db);
const now = () => new Date().toISOString();
const today = () => new Date().toLocaleDateString('sv');
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

// ── 설정과 키워드 ──
const settings = () => ({ engine: defaultEngine(), ollamaModel: null, autoPerSync: 5, ...getCache(db, 'settings', {}) });
const keywords = () => db.prepare('SELECT word FROM keywords ORDER BY added, rowid').all().map((r) => r.word);
async function engineOptions() {
  const s = settings();
  const models = s.engine === 'ollama' ? await ollamaModels() : [];
  return { engine: s.engine, ollamaModel: models.includes(s.ollamaModel) ? s.ollamaModel : models[0], keywords: keywords() };
}

// ── 수집 ──
const sync = { running: false, message: '', errors: [], last: getCache(db, 'lastSync') };

function importConferences() {
  return new Promise((resolve) => {
    const w = new Worker(new URL('./lib/import-worker.mjs', import.meta.url));
    let settled = false;
    const finish = (r) => { if (!settled) { settled = true; resolve(r); } };
    w.on('message', (m) => { if (m.done) finish(m); else sync.message = m.message; });
    w.on('error', (e) => finish({ errors: [e.message], changed: false }));
    w.on('exit', () => finish({ errors: ['학회 수집이 중간에 끝났습니다'], changed: false }));
  });
}

async function syncArxiv(words, errors) {
  for (const word of words) {
    sync.message = `arXiv에서 "${word}" 찾는 중`;
    try { storeArxiv(db, await arxivForKeyword(word)); } catch (e) { errors.push(`${word}: ${e.message}`); }
  }
}

async function runSync() {
  if (sync.running) return;
  sync.running = true;
  const errors = [];
  snapshot();
  try {
    sync.message = '커뮤니티 반응 받는 중';
    try {
      storeArxiv(db, await hfDaily());
      // 지난달과 견주려고 이전 두 달을 한 번만 더 받는다
      if (!getCache(db, 'hfHistory')) { storeArxiv(db, await hfDaily(60, 30)); setCache(db, 'hfHistory', today()); }
    } catch (e) { errors.push(e.message); }
    await syncArxiv(keywords(), errors);
    const before = new Map(trends.editions.map((e) => [e.id, e])), r = await importConferences();
    errors.push(...r.errors);
    if (r.changed) { trends.reload(); if (before.size) recordArrivals(before); }
    sync.last = now();
    setCache(db, 'lastSync', sync.last);
    queueAutomatic();
    weeklyAutomatic();
    issuesAutomatic();
    briefFrontPage();
  } catch (e) { errors.push(e.message); } finally {
    Object.assign(sync, { running: false, message: '', errors });
  }
}

// ── 요약 대기열: 한 번에 하나씩 ──
const queue = [];
let working = false;
const setState = db.prepare(`INSERT INTO summaries(key, state, error, updated) VALUES(?,?,?,?)
  ON CONFLICT(key) DO UPDATE SET state = excluded.state, error = excluded.error, updated = excluded.updated`);
db.prepare("DELETE FROM summaries WHERE state IN ('queued','running') AND json IS NULL").run();
db.prepare("UPDATE summaries SET state = 'done' WHERE state IN ('queued','running')").run();

function enqueue(key, front = false) {
  if (queue.includes(key)) return;
  setState.run(key, 'queued', null, now());
  if (front) queue.unshift(key); else queue.push(key);
  drain();
}
// 주제 해설은 논문 요약이 다 끝난 뒤에 쓴다
const briefQueue = [];
db.prepare("DELETE FROM briefs WHERE state != 'done' AND json IS NULL").run();
db.prepare("UPDATE briefs SET state = 'done' WHERE state != 'done'").run();
const setBrief = db.prepare(`INSERT INTO briefs(topic, edition, state, error, updated) VALUES(?,?,?,?,?)
  ON CONFLICT(topic, edition) DO UPDATE SET state = excluded.state, error = excluded.error, updated = excluded.updated`);
function getBrief(topic, edition) {
  const r = db.prepare('SELECT state, json, model, error FROM briefs WHERE topic = ? AND edition = ?').get(topic, edition);
  return r ? { state: r.state, model: r.model, error: r.error, ...(r.json ? JSON.parse(r.json) : {}) } : null;
}
const withBrief = (s) => s && { ...s, brief: getBrief(s.topic, s.edition.id) };
function enqueueBrief(topic, edition, front = false) {
  if (!trends.topics.has(topic) || !trends.edition(edition) || briefQueue.some((b) => b.topic === topic && b.edition === edition)) return;
  if (getBrief(topic, edition)?.state === 'running') return;
  setBrief.run(topic, edition, 'queued', null, now());
  briefQueue[front ? 'unshift' : 'push']({ topic, edition });
  drain();
}
async function briefNext({ topic, edition }) {
  setBrief.run(topic, edition, 'running', null, now());
  try {
    const { data, model } = await writeBrief(trends.topics.get(topic), trends.evidence(topic, edition, 10), trends.told(topic), await engineOptions(), trends.naming());
    if (!data.gist && !data.quote) data.company = trends.company(topic, edition);
    db.prepare("UPDATE briefs SET state = 'done', json = ?, model = ?, error = NULL, updated = ? WHERE topic = ? AND edition = ?").run(JSON.stringify(data), model, now(), topic, edition);
  } catch (e) { setBrief.run(topic, edition, 'failed', e.message, now()); }
}
/** 트렌드 첫 화면의 주제는 미리 해설해 둔다. 요금이 드는 Claude로는 자동으로 돌리지 않는다. */
async function briefFrontPage() {
  if (settings().engine !== 'ollama' || !trends.editions.length || !(await ollamaModels()).length) return;
  for (const group of ['ai', 'neuro']) for (const s of trends.landscape(undefined, group).stories) if (!getBrief(s.topic, s.edition.id)) enqueueBrief(s.topic, s.edition.id);
}

// ── 지금 이슈 ──
const ISSUE = 'hf'; // briefs 표에서 학회 대신 쓰는 이름
let issueCache = {};
function issues() {
  const stamp = `${today()} ${sync.last} ${db.prepare('SELECT count(*) n, sum(upvotes) u FROM papers WHERE hf_date IS NOT NULL').all().map((r) => `${r.n} ${r.u}`)} ${trends.topics.size}`;
  if (issueCache.stamp !== stamp) issueCache = { stamp, data: findIssues(db.prepare("SELECT key, title, abstract, upvotes, hf_date FROM papers WHERE hf_date > ? AND abstract != ''").all(daysAgo(91)), trends.naming(), today()) };
  return issueCache.data;
}
/** 추천 많은 논문의 '한 일'과 '결과'. 한 번 쓴 것은 다시 쓰지 않는다 */
const told = () => getCache(db, 'told', {});
async function tell(key) {
  const p = getPaper(key);
  if (!p || told()[key]) return;
  let line = {}; // 쓰지 못한 논문도 적어 두어 되풀이하지 않는다. 화면은 초록을 보여준다
  try { const { did, found, quote } = await tellPaper(p, await engineOptions()); const fix = (t) => t && mended(t, `${p.title} ${p.abstract}`); line = { did: fix(did), found: fix(found), quote }; } catch (e) { console.error(key, e.message); }
  setCache(db, 'told', { ...told(), [key]: line });
}
const mostLiked = () => db.prepare('SELECT key FROM papers WHERE hf_date > ? ORDER BY upvotes DESC LIMIT 30').all(daysAgo(30)).map((r) => r.key);
const issueNote = (topic) => getBrief(topic, ISSUE);
function enqueueIssue(topic, front = false) {
  if (briefQueue.some((b) => b.issue === topic) || issueNote(topic)?.state === 'running') return;
  setBrief.run(topic, ISSUE, 'queued', null, now());
  briefQueue[front ? 'unshift' : 'push']({ issue: topic, asked: front });
  drain();
}
async function issueNext(topic) {
  const x = issues().issues.find((i) => i.topic === topic);
  setBrief.run(topic, ISSUE, 'running', null, now());
  try {
    if (!x) throw new Error('지금은 이슈에서 빠진 주제입니다.');
    const papers = x.papers.slice(0, 10).map(getPaper), engine = await engineOptions();
    const { data, model } = await writeBrief({ topic, label: x.label }, papers, [...papers, ...trends.told(topic)], engine, trends.naming(), { shared: true });
    for (const p of papers.slice(0, 5)) await tell(p.key);
    db.prepare("UPDATE briefs SET state = 'done', json = ?, model = ?, error = NULL, updated = ? WHERE topic = ? AND edition = ?").run(JSON.stringify(data), model, now(), topic, ISSUE);
  } catch (e) { setBrief.run(topic, ISSUE, 'failed', e.message, now()); }
}
/** 해설이 없거나 앞의 세 논문이 바뀌었으면 하루에 한 번까지 다시 쓴다. 요금이 드는 Claude로는 자동으로 쓰지 않는다. */
async function issuesAutomatic() {
  if (settings().engine !== 'ollama' || !trends.editions.length || !(await ollamaModels()).length) return;
  for (const x of issues().issues) {
    const r = db.prepare('SELECT json, updated FROM briefs WHERE topic = ? AND edition = ?').get(x.topic, ISSUE), had = r?.json ? JSON.parse(r.json).sources.map((s) => s.key) : [];
    if (!r || (Date.now() - Date.parse(r.updated) > 20 * 3600e3 && x.papers.slice(0, 3).some((k) => !had.includes(k)))) enqueueIssue(x.topic);
  }
  for (const key of mostLiked()) if (!told()[key] && !briefQueue.some((b) => b.tell === key)) briefQueue.push({ tell: key });
  drain();
}

// ── 주간 브리핑 ──
const WEEKLY = 14; // 한 주에 한 줄씩 정리할 논문 수
/** 주마다 처음 본 추천 수를 적어 두어, 나중에 반응이 붙은 논문을 찾는다 */
const snapshot = () => db.prepare("INSERT OR IGNORE INTO reactions(key, week, upvotes) SELECT key, ?, upvotes FROM papers WHERE edition = 'arxiv' AND upvotes IS NOT NULL").run(weekOf(today()));
function recordArrivals(before) {
  const add = db.prepare('INSERT INTO arrivals(at, edition, what) VALUES(?, ?, ?)');
  for (const e of trends.editions) {
    const what = arrival(before.get(e.id), e);
    if (what) add.run(today(), e.id, what);
  }
}
const weekPapers = (start, end = addDays(start, 7)) => rank(matching(keywords(), `p.edition = 'arxiv' AND p.published >= ? AND p.published < ? AND ${NOT_HIDDEN}`, [start, end], 'p.published DESC', 200), hotTopics()).filter((p) => !p.weak);
const getWeekly = (week) => { const r = db.prepare('SELECT state, json, model, error, updated FROM weekly WHERE week = ?').get(week); return r ? { state: r.state, model: r.model, error: r.error, updated: r.updated, ...(r.json ? JSON.parse(r.json) : {}) } : null; };
const setWeekly = db.prepare('INSERT INTO weekly(week, state, error, updated) VALUES(?,?,?,?) ON CONFLICT(week) DO UPDATE SET state = excluded.state, error = excluded.error');
db.prepare("DELETE FROM weekly WHERE state != 'done' AND json IS NULL").run();
db.prepare("UPDATE weekly SET state = 'done' WHERE state != 'done'").run();
function enqueueWeekly(week, front = false) {
  if (briefQueue.some((b) => b.week === week) || getWeekly(week)?.state === 'running') return;
  setWeekly.run(week, 'queued', null, now());
  briefQueue[front ? 'unshift' : 'push']({ week });
  drain();
}
async function weeklyNext(week) {
  setWeekly.run(week, 'running', null, now());
  try {
    const { data, model } = await writeWeekly(weekPapers(week).slice(0, WEEKLY), await engineOptions());
    db.prepare("UPDATE weekly SET state = 'done', json = ?, model = ?, error = NULL, updated = ? WHERE week = ?").run(JSON.stringify(data), model, now(), week);
  } catch (e) { setWeekly.run(week, 'failed', e.message, now()); }
}
/** 이번 주와 지난주 브리핑을 써 두고, 논문이 바뀌면 하루에 한 번까지 다시 쓴다. 요금이 드는 Claude로는 자동으로 쓰지 않는다. */
async function weeklyAutomatic() {
  if (settings().engine !== 'ollama' || !(await ollamaModels()).length) return;
  const week = defaultWeek(today());
  for (const w of [week, addDays(week, -7)]) {
    const papers = weekPapers(w).slice(0, WEEKLY), old = getWeekly(w), keys = (l) => l.map((p) => p.key).sort().join();
    if (papers.length < 2 || (old?.sources?.[0].quote && (keys(old.sources) === keys(papers) || Date.now() - Date.parse(old.updated) < 20 * 3600e3))) continue;
    enqueueWeekly(w, true);
  }
  for (const p of firstPicks(weekPapers(week)).slice(0, 3)) if (!p.summary && !p.summaryState) enqueue(p.key);
}
const talkTopics = new Map(); // 초록 수백 편을 세는 일이라 편수가 그대로면 다시 세지 않는다
function weekly(start) {
  const end = addDays(start, 7), papers = weekPapers(start), past = weekPapers(addDays(start, -21), start), first = firstPicks(papers).slice(0, 3);
  const community = (from, to) => db.prepare(`${JOINED} WHERE p.hf_date >= ? AND p.hf_date < ? ORDER BY p.upvotes DESC`).all(from, to).map(shape);
  const talk = community(start, end), mine = new Set(papers.map((p) => p.key));
  // 그 주에 처음 본 추천 수와 그다음 주에 처음 본 추천 수(아직 없으면 지금)를 견준다
  const later = new Map(db.prepare('SELECT key, upvotes FROM reactions WHERE week = ?').all(end).map((r) => [r.key, r.upvotes]));
  const at = new Map(db.prepare('SELECT key, upvotes FROM reactions WHERE week = ?').all(start).map((r) => [r.key, r.upvotes]));
  const climbing = at.size ? weekPapers(addDays(start, -35), start).filter((p) => at.has(p.key)).map((p) => ({ ...p, gain: (later.get(p.key) ?? p.upvotes) - at.get(p.key) })).filter((p) => p.gain >= 5).sort((a, b) => b.gain - a.gain).slice(0, 5) : [];
  return {
    week: start, end: addDays(start, 6), open: today() < addDays(end, 2), total: papers.length, average: past.length / 3, first,
    words: keywords().map((word) => { const l = papers.filter((p) => p.matches[0] === word); return { word, n: l.length, average: past.filter((p) => p.matches[0] === word).length / 3, papers: l }; }),
    ideas: first.filter((p) => p.summary?.ideas?.length).map((p) => ({ ...p.summary.ideas[0], key: p.key, paper: p.title })),
    note: getWeekly(start), climbing, talked: talk.length, talk: talk.filter((p) => !mine.has(p.key)).slice(0, 5),
    topics: talk.length >= 40 ? talkTopics.get(`${start} ${talk.length}`) ?? talkTopics.set(`${start} ${talk.length}`, risingTopics(talk, community(addDays(start, -21), start), trends.naming())).get(`${start} ${talk.length}`) : [],
    arrivals: db.prepare('SELECT edition, what FROM arrivals WHERE at >= ? AND at < ? ORDER BY rowid DESC LIMIT 12').all(start, end).filter((a) => trends.edition(a.edition)),
  };
}

// ── 논문 분석 ──
const setAnalysis = db.prepare('INSERT INTO analyses(key, state, error, updated) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET state = excluded.state, error = excluded.error, updated = excluded.updated');
db.prepare("DELETE FROM analyses WHERE state != 'done' AND json IS NULL").run();
db.prepare("UPDATE analyses SET state = 'failed', error = '분석하던 중에 서버가 꺼졌습니다.' WHERE state != 'done'").run();
let analyzing = null;
function enqueueAnalysis(key, front = false) {
  if (analyzing?.key === key || briefQueue.some((b) => b.analyze === key && (b.asked || !front))) return;
  const waiting = briefQueue.findIndex((b) => b.analyze === key);
  if (waiting >= 0) briefQueue.splice(waiting, 1);
  setAnalysis.run(key, 'queued', null, now());
  const at = front ? briefQueue.findLastIndex((b) => b.asked) + 1 : briefQueue.length;
  briefQueue.splice(at, 0, { analyze: key, asked: front });
  drain();
}
async function analysisNext(key) {
  analyzing = { key, step: '시작하는 중' };
  setAnalysis.run(key, 'running', null, now());
  const engine = await engineOptions();
  const error = await new Promise((resolve) => {
    const w = new Worker(new URL('./lib/analyze-worker.mjs', import.meta.url), { workerData: { key, engine } });
    w.on('message', (m) => { if (m.step) analyzing.step = m.step; if (m.done) { resolve(m.error ?? null); w.terminate(); } });
    w.on('error', (e) => resolve(e.message)); w.on('exit', () => resolve('분석이 중간에 끝났습니다.'));
  });
  setAnalysis.run(key, error ? 'failed' : 'done', error, now());
  analyzing = null;
}
function readAnalysis(r) {
  const a = r.json ? JSON.parse(r.json) : null;
  if (a) a.contributions = a.contributions.map((c) => ({ ...c, novelty: footed(c) }));
  return { key: r.key, title: r.title, edition: r.edition, state: r.state, error: r.error, model: r.model, updated: r.updated, step: analyzing?.key === r.key ? analyzing.step : null, analysis: a };
}
const ANALYSES = 'SELECT a.key, a.state, a.json, a.model, a.error, a.updated, p.title, p.edition, p.id FROM analyses a JOIN papers p ON p.key = a.key';
/** arXiv 주소·번호나 영어 제목으로 논문을 찾는다. 저장된 적 없으면 arXiv에서 받아 저장한다 */
async function findPaper(text) {
  const id = text.match(/(?:^|[/:\s])(\d{4}\.\d{4,5})(?:v\d+)?/)?.[1];
  if (!id) {
    const q = phraseQuery(text), hit = q && db.prepare('SELECT p.key, p.title FROM papers p WHERE p.id IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ? LIMIT 40)').all(q).find((p) => normalize(p.title).startsWith(normalize(text)));
    if (hit) return hit.key;
  }
  const arxiv = id ?? await arxivByTitle(text);
  if (!arxiv) throw bad('논문을 찾지 못했습니다. arXiv 주소나 영어 제목 전체를 넣어 보세요.', 404);
  const have = db.prepare('SELECT key FROM papers WHERE arxiv = ? ORDER BY edition = ? DESC').get(arxiv, 'arxiv');
  if (have) return have.key;
  const p = await arxivById(arxiv);
  if (!p) throw bad('arXiv에 그 번호의 논문이 없습니다.', 404);
  storeArxiv(db, [p]);
  return `arxiv:${p.arxiv}`;
}

async function drain() {
  if (working) return;
  working = true;
  while (queue.length || briefQueue.length) {
    // 직접 요청한 논문 분석은 자동 요약보다 먼저 한다
    if (!queue.length || briefQueue[0]?.asked) { const b = briefQueue.shift(); await (b.tell ? tell(b.tell) : b.issue ? issueNext(b.issue) : b.analyze ? analysisNext(b.analyze) : b.week ? weeklyNext(b.week) : briefNext(b)); continue; }
    const key = queue.shift();
    setState.run(key, 'running', null, now());
    try {
      const paper = db.prepare(`SELECT ${PAPER_COLS} FROM papers WHERE key = ?`).get(key);
      const { data, basis, model } = await summarize(db, paper, await engineOptions());
      db.prepare("UPDATE summaries SET state = 'done', json = ?, basis = ?, model = ?, error = NULL, updated = ? WHERE key = ?")
        .run(JSON.stringify(data), basis, model, now(), key);
    } catch (e) { setState.run(key, 'failed', e.message, now()); }
  }
  working = false;
}
/** 키워드에 걸린 최근 논문 중 아직 요약하지 않은 것을 관련도·최신순으로 자동 요약 */
function queueAutomatic() {
  const { engine, autoPerSync } = settings();
  // Claude는 요금이 들어서 수집할 때마다가 아니라 하루에 이 수까지만 자동으로 요약한다
  const today = new Date().toLocaleDateString('sv');
  const spent = getCache(db, 'claudeAuto');
  const used = spent?.date === today ? spent.count : 0;
  const limit = engine === 'claude' ? (claudeReady() ? autoPerSync - used : 0) : autoPerSync;
  if (limit <= 0) return;
  // 중요한 순서로. 스치듯 언급한 논문은 요약하지 않는다
  const ranked = rank(recentMatches(keywords()), hotTopics()), fresh = (p) => !p.summary && !p.summaryState;
  const rows = ranked.filter((p) => !p.weak && p.published >= daysAgo(14) && fresh(p));
  // 키워드마다 돌아가며 뽑아 한 키워드가 독차지하지 않게 한다
  const byWord = new Map();
  for (const p of rows) (byWord.get(p.matches[0]) ?? byWord.set(p.matches[0], []).get(p.matches[0])).push(p);
  // 화면 맨 위에 보이는 논문부터
  const picked = firstPicks(ranked).filter(fresh).slice(0, limit);
  for (const [w, l] of byWord) byWord.set(w, l.filter((p) => !picked.includes(p)));
  while (picked.length < limit && [...byWord.values()].some((l) => l.length))
    for (const l of byWord.values()) if (l.length && picked.length < limit) picked.push(l.shift());
  if (engine === 'claude' && picked.length) setCache(db, 'claudeAuto', { date: today, count: used + picked.length });
  for (const p of picked) enqueue(p.key);
  if (engine === 'ollama') for (const p of firstPicks(ranked).slice(0, 3)) if (!db.prepare('SELECT 1 FROM analyses WHERE key = ?').get(p.key)) enqueueAnalysis(p.key);
}

// ── 조회 ──
const JOINED = `SELECT ${PAPER_COLS.split(', ').map((c) => 'p.' + c).join(', ')}, s.state AS summaryState, s.json AS summary, s.basis, s.model, s.error AS summaryError,
  l.saved, l.note FROM papers p LEFT JOIN summaries s ON s.key = p.key LEFT JOIN library l ON l.key = p.key`;
const shape = (r) => r && { ...r, summary: r.summary ? JSON.parse(english(r.summary)) : null, saved: !!r.saved };
const getPaper = (key) => shape(db.prepare(`${JOINED} WHERE p.key = ?`).get(key));

function matching(words, where, params, order, limit) {
  const found = new Map();
  for (const word of words) {
    const q = nearQuery(word);
    if (!q) continue;
    const rows = db.prepare(`${JOINED} WHERE p.id IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ?) AND ${where} ORDER BY ${order} LIMIT ${limit}`).all(q, ...params);
    for (const r of rows) (found.get(r.key) ?? found.set(r.key, { ...shape(r), matches: [] }).get(r.key)).matches.push(word);
  }
  return [...found.values()];
}
const hotTopics = () => (trends.editions.length ? trends.hot() : []);
const NOT_HIDDEN = 'p.key NOT IN (SELECT key FROM hidden)';
/** 먼저 읽을 논문 5편. 전체 보기에서는 한 키워드가 앞자리를 독차지하지 않게 키워드마다 두 편까지 */
function firstPicks(ranked, each = 2) {
  const first = [];
  for (const p of ranked) if (!p.weak && first.length < 5 && first.filter((x) => x.matches[0] === p.matches[0]).length < each) first.push(p);
  return first;
}
const byIds = (ids) => { const rows = new Map(db.prepare(`${JOINED} WHERE p.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)).map((r) => [r.id, shape(r)])); return ids.map((i) => rows.get(i)).filter(Boolean); };
const recentMatches = (words) => matching(words, `p.edition = 'arxiv' AND p.published >= ? AND ${NOT_HIDDEN}`, [daysAgo(RECENT_DAYS)], 'p.published DESC', 200)
  .sort((a, b) => b.published.localeCompare(a.published) || (b.upvotes ?? 0) - (a.upvotes ?? 0));

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const need = (v, message) => { if (typeof v !== 'string' || !v.trim()) throw bad(message); return v.trim(); };
const requirePaper = (key) => { if (!getPaper(need(key, '논문이 필요합니다'))) throw bad('논문을 찾을 수 없습니다', 404); return key; };
const editionId = (id) => (trends.edition(id) ? id : trends.editions[0]?.id);

const routes = {
  'GET /api/state': async () => {
    const s = settings();
    const models = await ollamaModels();
    return {
      keywords: keywords(), settings: { ...s, ollamaModel: models.includes(s.ollamaModel) ? s.ollamaModel : models[0] ?? null },
      ollamaModels: models, claudeModel: CLAUDE_MODEL, claudeReady: claudeReady(), editions: trends.editions,
      sync: { ...sync }, queue: queue.length + briefQueue.length + (working ? 1 : 0), analyzing,
      counts: { saved: db.prepare('SELECT count(*) n FROM library').get().n, ideas: db.prepare('SELECT count(*) n FROM ideas').get().n },
    };
  },
  'POST /api/keywords': ({ add, remove }) => {
    if (remove) db.prepare('DELETE FROM keywords WHERE word = ?').run(String(remove));
    if (add) {
      const word = need(add, '키워드를 입력하세요').slice(0, 80);
      if (!normalize(word)) throw bad('영어 키워드를 입력하세요. 논문 제목과 초록이 영어라서 한글로는 찾을 수 없습니다.');
      if (keywords().some((k) => normalize(k) === normalize(word))) throw bad('이미 있는 키워드입니다.');
      db.prepare('INSERT INTO keywords(word, added) VALUES(?, ?)').run(word, now());
      const errors = [];
      // 전체 수집이 돌고 있지 않으면 이 키워드만 바로 찾아온다
      if (!sync.running) {
        sync.running = true;
        syncArxiv([word], errors).then(queueAutomatic).finally(() => Object.assign(sync, { running: false, message: '', errors }));
      }
    }
    return { keywords: keywords() };
  },
  'POST /api/settings': (b) => {
    const s = settings();
    if (['claude', 'ollama'].includes(b.engine)) s.engine = b.engine;
    if (typeof b.ollamaModel === 'string') s.ollamaModel = b.ollamaModel;
    if (Number.isInteger(b.autoPerSync) && b.autoPerSync >= 0 && b.autoPerSync <= 30) s.autoPerSync = b.autoPerSync;
    setCache(db, 'settings', s);
    return s;
  },
  'POST /api/sync': () => { runSync(); return { ok: true }; },
  'GET /api/radar': (q) => {
    const words = q.get('kw') ? [q.get('kw')] : keywords();
    const ed = trends.edition(editionId(q.get('edition')));
    const hot = hotTopics(), slim = ({ abstract, authors, keywords: _, ...p }) => ({ ...p, abstract: abstract.slice(0, 420) });
    const everything = rank(recentMatches(keywords()), hot), mine = q.get('kw') ? rank(recentMatches(words), hot) : everything;
    const counts = Object.fromEntries(keywords().map((w) => [w, everything.filter((p) => !p.weak && p.matches.includes(w)).length]));
    const main = mine.filter((p) => !p.weak), first = firstPicks(mine, q.get('kw') ? 5 : 2);
    const later = main.filter((p) => !first.includes(p)), { groups, rest } = cluster(later, trends.naming(), words);
    return {
      counts, days: RECENT_DAYS, edition: ed ?? null, total: main.length, first: first.map(slim),
      groups: groups.map((g) => ({ ...g, papers: g.papers.map(slim) })), rest: rest.map(slim), weak: mine.filter((p) => p.weak).map(slim),
      hidden: db.prepare('SELECT count(*) n FROM hidden').get().n,
      conference: ed ? rank(matching(words, `p.edition = ? AND ${NOT_HIDDEN}`, [ed.id], 'p.pct DESC, p.id', 200), hot).filter((p) => !p.weak).slice(0, 30).map(slim) : [],
    };
  },
  'GET /api/weekly': (q) => {
    const latest = defaultWeek(today()), weeks = [0, 1, 2, 3].map((i) => addDays(latest, -7 * i)), week = weeks.includes(q.get('week')) ? q.get('week') : latest;
    const slim = ({ abstract, authors, keywords: _, ...p }) => ({ ...p, abstract: abstract.slice(0, 420) }), d = weekly(week);
    return { ...d, weeks, first: d.first.map(slim), climbing: d.climbing.map(slim), talk: d.talk.map(slim), words: d.words.map((w) => ({ ...w, papers: w.papers.map(slim) })) };
  },
  'POST /api/weekly': ({ week }) => {
    if (settings().engine === 'claude' && !claudeReady()) throw bad(NEEDS_LOGIN);
    if (!/^\d{4}-\d\d-\d\d$/.test(week ?? '') || weekOf(week) !== week) throw bad('월요일 날짜가 필요합니다');
    if (weekPapers(week).length < 2) throw bad('그 주에는 정리할 논문이 모자랍니다.');
    enqueueWeekly(week, true);
    return { ok: true };
  },
  'GET /api/landscape': (q) => {
    if (!trends.editions.length) return { empty: true };
    const o = trends.landscape(Number(q.get('year')) || undefined, q.get('group') === 'neuro' ? 'neuro' : 'ai');
    return { ...o, stories: o.stories.map(withBrief) };
  },
  'POST /api/brief': ({ topic, edition }) => {
    if (settings().engine === 'claude' && !claudeReady()) throw bad(NEEDS_LOGIN);
    if (edition === ISSUE) { for (const t of [topic].flat().slice(0, 8)) enqueueIssue(need(t, '주제가 필요합니다'), true); return { ok: true }; }
    for (const t of [topic].flat().slice(0, 8)) enqueueBrief(normalize(need(t, '주제가 필요합니다')), need(edition, '학회가 필요합니다'), true);
    return { ok: true };
  },
  'GET /api/trends': (q) => {
    const o = trends.overview(editionId(q.get('edition')));
    return o ? { ...o, timeline: trends.timeline(o.edition.venue), stories: trends.headline(o.edition.id, 6).map((t) => withBrief(trends.story(t.topic, o.edition.id))) } : { empty: true };
  },
  'GET /api/issues': () => {
    if (!trends.editions.length) return { empty: true };
    const d = issues(), lines = told(), venue = trends.editions.filter((e) => e.venue === 'ICLR').sort((a, b) => b.year - a.year)[0];
    return { ...d, issues: d.issues.map((x) => {
      const s = venue && trends.topics.has(x.topic) ? trends.story(x.topic, venue.id) : null;
      return { ...x, papers: x.papers.slice(0, 12).map((k) => ({ ...getPaper(k), told: lines[k] ?? null })), count: x.papers.length, note: issueNote(x.topic), venue: s?.before >= 10 ? { edition: venue, n: s.n, share: s.share, was: s.was } : null };
    }) };
  },
  'GET /api/community': () => {
    const rows = db.prepare(`${JOINED} WHERE p.hf_date > ? ORDER BY p.upvotes DESC LIMIT 30`).all(daysAgo(30)), lines = told(), of = new Map(trends.editions.length ? issues().issues.flatMap((x) => x.papers.map((k) => [k, x.label])) : []);
    return { papers: rows.map((r) => ({ ...shape(r), told: lines[r.key] ?? null, issue: of.get(r.key) ?? null })), total: db.prepare('SELECT count(*) n FROM papers WHERE hf_date > ?').get(daysAgo(30)).n };
  },
  'GET /api/topic': (q) => {
    const text = need(q.get('q'), '주제가 필요합니다');
    const t = trends.topic(text, editionId(q.get('edition')), q.get('near') === '1');
    const topic = normalize(text);
    return t ? { ...t, topic, brief: getBrief(topic, t.edition.id), briefable: trends.topics.has(topic) && t.n >= 3, tracked: keywords().some((k) => normalize(k) === normalize(text)) } : { empty: true };
  },
  'GET /api/matrix': (q) => trends.matrix(keywords(), editionId(q.get('edition'))) ?? { empty: true },
  'GET /api/crossing': (q) => trends.crossing(need(q.get('word'), '키워드가 필요합니다'), need(q.get('topic'), '주제가 필요합니다'), editionId(q.get('edition'))),
  'GET /api/search': (q) => {
    const match = nearQuery(need(q.get('q'), '검색어를 입력하세요'));
    if (!match) return [];
    return db.prepare(`${JOINED} WHERE p.id IN (SELECT rowid FROM papers_fts WHERE papers_fts MATCH ? ORDER BY rank LIMIT 60)`).all(match).map(shape);
  },
  'GET /api/paper': (q) => {
    const p = getPaper(requirePaper(q.get('key')));
    return { ...p, similar: byIds(similarIds(db, p)).map(({ abstract, summary, ...s }) => s) };
  },
  'GET /api/analyses': (q) => {
    const word = keywords().includes(q.get('kw')) ? q.get('kw') : null, rows = db.prepare(`${ANALYSES} ORDER BY a.updated DESC`).all().map((r) => ({ ...readAnalysis(r), id: r.id }));
    const ids = word && new Set(db.prepare('SELECT rowid AS id FROM papers_fts WHERE papers_fts MATCH ?').all(nearQuery(word)).map((r) => r.id)), mine = rows.filter((r) => r.analysis && r.state === 'done' && (!ids || ids.has(r.id)));
    const title = db.prepare('SELECT title, edition FROM papers WHERE key = ?'), s = synthesize(mine.map((r) => ({ key: r.key, title: r.title, ...r.analysis }))), had = new Set(rows.map((r) => r.key));
    return {
      list: rows.map(({ analysis: a, id, ...r }) => ({ ...r, contributions: a?.contributions.map((c) => ({ kind: c.kind, novelty: c.novelty, together: c.together, proven: !!c.evidence, text: c.text ?? c.quote })) ?? [], uncited: a?.prior.filter((p) => p.cited === false).length ?? 0 })),
      synthesis: { ...s, roots: s.roots.map((r) => ({ ...r, ...title.get(r.key) })) },
      suggest: firstPicks(rank(recentMatches(word ? [word] : keywords()), hotTopics()), word ? 5 : 2).filter((p) => !had.has(p.key)).map(({ key, title, why, published }) => ({ key, title, why, published })),
    };
  },
  'GET /api/analysis': (q) => {
    const key = requirePaper(q.get('key')), r = db.prepare(`${ANALYSES} WHERE a.key = ?`).get(key), { abstract, summary, ...paper } = getPaper(key);
    return { paper, ...(r ? readAnalysis(r) : { key, title: paper.title, state: null, analysis: null }) };
  },
  'POST /api/analyze': async ({ key, find }) => {
    if (settings().engine === 'claude' && !claudeReady()) throw bad(NEEDS_LOGIN);
    let at = key;
    if (!at) try { at = await findPaper(need(find, 'arXiv 주소나 영어 제목을 넣어 주세요').slice(0, 300)); } catch (e) { throw e.status ? e : bad(e.message, 502); }
    if (key || db.prepare("SELECT 1 FROM analyses WHERE key = ? AND state = 'done'").get(at) === undefined) enqueueAnalysis(requirePaper(at), true);
    return { key: at };
  },
  'POST /api/hide': ({ key, restore }) => {
    if (restore) db.prepare('DELETE FROM hidden').run();
    else db.prepare('INSERT OR IGNORE INTO hidden(key, at) VALUES(?, ?)').run(requirePaper(key), now());
    return { ok: true };
  },
  'POST /api/check': async ({ idea }) => {
    const text = need(idea, '아이디어를 적어 주세요').slice(0, 2000), engine = await engineOptions();
    try {
      const plan = await searchPlan(text, engine), papers = byIds(closest(db, plan)).filter((p) => p.abstract);
      if (!papers.length) return { queries: plan.queries, closest: [], papers: [], searched: trends.editions.reduce((a, e) => a + e.total, 0) };
      const r = await compareIdea(text, papers, engine);
      return { ...r, queries: plan.queries, searched: db.prepare('SELECT count(*) n FROM papers').get().n, papers: papers.map(({ abstract, summary, ...p }) => p) };
    } catch (e) { throw bad(e.message, 502); }
  },
  'POST /api/summarize': ({ key }) => {
    if (settings().engine === 'claude' && !claudeReady()) throw bad(NEEDS_LOGIN);
    enqueue(requirePaper(key), true);
    return getPaper(key);
  },
  'POST /api/save': ({ key, saved, note }) => {
    requirePaper(key);
    if (saved === false) db.prepare('DELETE FROM library WHERE key = ?').run(key);
    else db.prepare(`INSERT INTO library(key, note, saved) VALUES(?, coalesce(?, ''), ?) ON CONFLICT(key) DO UPDATE SET note = coalesce(?, note)`)
      .run(key, note ?? null, now(), note ?? null);
    return getPaper(key);
  },
  'GET /api/library': () => ({
    papers: db.prepare(`${JOINED} WHERE l.key IS NOT NULL ORDER BY l.saved DESC`).all().map(shape),
    ideas: db.prepare('SELECT * FROM ideas ORDER BY id DESC').all().map((i) => ({ ...i, papers: JSON.parse(i.papers) })),
  }),
  'POST /api/ideas': ({ id, remove, title, body, papers }) => {
    if (remove) db.prepare('DELETE FROM ideas WHERE id = ?').run(Number(remove));
    else if (id) db.prepare('UPDATE ideas SET title = ?, body = ? WHERE id = ?').run(need(title, '제목을 입력하세요'), String(body ?? ''), Number(id));
    else db.prepare('INSERT INTO ideas(title, body, papers, origin, created) VALUES(?,?,?,?,?)')
      .run(need(title, '제목을 입력하세요'), String(body ?? ''), JSON.stringify(Array.isArray(papers) ? papers.map(String) : []), 'mine', now());
    return { ok: true };
  },
  'POST /api/ideate': async ({ keys, notes }) => {
    if (!Array.isArray(keys) || keys.length < 2 || keys.length > 6) throw bad('논문을 2~6편 고르세요.');
    const papers = keys.map((k) => getPaper(requirePaper(k)));
    try { return await ideate(papers, { ...(await engineOptions()), notes: String(notes ?? '').slice(0, 500) }); } catch (e) { throw bad(e.message, 502); }
  },
};

// ── HTTP: 이 컴퓨터에서만 접속 ──
const TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' };
const FILES = new Set(['index.html', 'app.js', 'charts.js', 'styles.css']);
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

const server = http.createServer(async (req, res) => {
  const send = (status, body, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  try {
    // 다른 웹사이트가 이 서버를 몰래 호출하지 못하게 막는다
    if (!HOSTS.has(req.headers.host) || (req.headers.origin && !HOSTS.has(req.headers.origin.replace('http://', '')))) return send(403, { error: '허용되지 않은 접속입니다' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = Object.hasOwn(routes, `${req.method} ${url.pathname}`) && routes[`${req.method} ${url.pathname}`];
    if (route) {
      let input = url.searchParams;
      if (req.method === 'POST') {
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) throw bad('JSON 요청만 받습니다', 415);
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 200_000) throw bad('요청이 너무 큽니다', 413); }
        try { input = JSON.parse(raw || '{}') ?? {}; } catch { throw bad('잘못된 JSON입니다'); }
      }
      return send(200, await route(input));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method === 'GET' && FILES.has(file)) return send(200, await readFile(join(ROOT, 'public', file)), TYPES[file.split('.').pop()]);
    send(404, { error: '없는 주소입니다' });
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status ?? 500, { error: e.message });
  }
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `이미 실행 중입니다. http://localhost:${PORT} 을 여세요.` : e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Research Trend Agent: http://localhost:${PORT}`);
  setInterval(runSync, SYNC_EVERY);
  // 무거운 계산은 하나씩 끊어 돌려 그 사이에 첫 화면 요청을 받는다
  const jobs = [
    () => { if (!sync.last || Date.now() - Date.parse(sync.last) > SYNC_EVERY) runSync(); },
    () => { if (settings().engine === 'ollama') for (const p of firstPicks(rank(recentMatches(keywords()), hotTopics()))) if (!p.summary && !p.summaryState) enqueue(p.key); },
    snapshot,
    () => { if (!sync.running) weeklyAutomatic(); },
    issuesAutomatic,
    briefFrontPage,
  ];
  const next = () => { const job = jobs.shift(); if (!job) return; const t = Date.now(); try { job(); } catch (e) { console.error(e); } if (process.env.DEBUG_BOOT) console.log(jobs.length, Date.now() - t); setTimeout(next, 150); };
  setTimeout(next, 1500);
});
