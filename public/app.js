import { bars, h, hint, mini, s, scatter, spark, trendLine, venueYears, percent, times } from './charts.js';

const $ = (id) => document.getElementById(id);
const main = $('main'), drawer = $('drawer'), modal = $('modal');
let state = null;
const ui = { kw: null, edition: null, list: 'rising', all: false, picked: new Set(), at: {} };

async function api(path, body) {
  const res = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null)).toString();
let toastTimer;
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  (document.querySelector('dialog[open]') ?? document.body).append($('toast'));
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };
const isJournal = (id) => /^(neuro|bci)\d/.test(id);
const name = (id) => { const e = state.editions.find((x) => x.id === id); return e ? `${e.venue} ${e.year}` : 'arXiv'; };
const n = (x) => Number(x).toLocaleString();
const STATUS = { Active: '심사 중', Withdraw: '철회', Reject: '탈락', Poster: 'Poster', Spotlight: 'Spotlight', Oral: 'Oral' };

// ── 화면 조각 ──
const wide = matchMedia('(min-width: 1180px)');
/** 주소의 n번째 칸: #trends/2027/venues → at(1) = '2027' */
const at = (i) => decodeURIComponent(location.hash.slice(1).split('/')[i] ?? '');
const ICONS = { save: 'M6 4h12v16l-6-4.5L6 20V4Z', hide: 'M6 6l12 12M18 6 6 18', prev: 'm14 6-6 6 6 6', next: 'm10 6 6 6-6 6', out: 'M9 5H5v14h14v-4M13 4h7v7M20 4l-9 9' };
const ico = (k) => s('svg', { class: 'ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: ICONS[k] }));
const iconButton = (k, label, onclick, props = {}) => h('button', { type: 'button', class: `icon ${k}`, 'aria-label': label, title: label, onclick, ...props }, ico(k));
const page = (title, sub, ...side) => h('header', { class: 'page' }, h('div', {}, h('h1', {}, title), sub && h('p', { class: 'muted' }, sub)), side.length > 0 && h('div', { class: 'row' }, side));
/** 한 화면을 나누는 소제목 탭. items: [주소, 이름, 개수] */
const subs = (items, on) => h('nav', { class: 'subs', 'aria-label': '보기' }, items.map(([path, text, count]) => h('a', { href: `#${path}`, 'aria-current': on === path ? 'page' : null }, text, count != null && h('span', { class: 'num' }, n(count)))));
const heading = (title, note, ...side) => h('div', { class: 'head' }, h('div', {}, h('h2', {}, title), note && h('p', { class: 'muted small' }, note)), side);
const empty = (title, text, ...actions) => h('div', { class: 'empty' }, h('h2', {}, title), h('p', { class: 'muted' }, text), actions.length > 0 && h('div', { class: 'row' }, actions));

/** 목록 + 읽기 창. 넓은 화면에서는 고른 것을 옆에 띄우고, 좁으면 서랍으로 연다 */
const loads = new WeakMap();
const split = (...list) => h('div', { class: 'split' }, h('div', { class: 'list' }, list), h('aside', { class: 'reader', 'aria-label': '읽기 창', tabindex: '-1' }));
function entry(el, id, load) {
  el.dataset.id = id; loads.set(el, load); el.classList.add('entry');
  el.addEventListener('click', (e) => { if (!e.target.closest('button, a, input, summary, label')) choose(el); });
  return el;
}
const opener = (text, lang) => h('button', { class: 'open-it', type: 'button', lang, onclick: (e) => choose(e.target.closest('.entry')) }, text);
function choose(el) {
  const pane = el.closest('.split')?.querySelector('.reader');
  if (!pane || !wide.matches || pane.contains(el)) return openDrawer(loads.get(el));
  mark(el); ui.at[spot()] = el.dataset.id;
  return fill(pane, loads.get(el));
}
function mark(el) { el.closest('.split').querySelectorAll('.entry[aria-current]').forEach((x) => x.removeAttribute('aria-current')); el.setAttribute('aria-current', 'true'); }
const fill = guard(async (pane, load, keep = false) => {
  pane.load = load;
  const body = await load(() => fill(pane, load, true));
  if (pane.load !== load) return;
  const y = pane.scrollTop;
  pane.replaceChildren(h('div', { class: 'dbody' }, body.filter(Boolean)));
  pane.scrollTop = keep ? y : 0;
});
const spot = () => location.hash || '#home';
/** 화면을 다시 그린 뒤 읽던 자리를 되살린다 */
function settle(old) {
  const pane = main.querySelector('.split .reader'); if (!pane || !wide.matches) return;
  const all = [...main.querySelectorAll('.split .entry')], el = all.find((x) => x.dataset.id === ui.at[spot()]) ?? all[0];
  if (!el) return pane.remove();
  mark(el);
  const same = old?.for === spot() + el.dataset.id;
  if (same) { pane.append(...old.kids); pane.scrollTop = old.top; }
  fill(pane, loads.get(el), same);
}
wide.addEventListener('change', () => render());

// ── 논문 한 줄 ──
function meta(p, { words = true } = {}) {
  const items = [];
  if (p.edition === 'arxiv') {
    items.push(p.published);
    if (p.upvotes != null) items.push(h('span', {}, '커뮤니티 추천 ', h('b', {}, n(p.upvotes))));
    if (p.stars) items.push(`GitHub ★ ${n(p.stars)}`);
  } else {
    items.push(h('b', {}, `${isJournal(p.edition) ? `${p.area} ${p.edition.slice(-4)}` : name(p.edition)}${p.status ? ' · ' + (STATUS[p.status] ?? p.status) : ''}`));
    if (p.pct != null) items.push(h('span', { title: isJournal(p.edition) ? '같은 저널에서 같은 해에 나온 논문들 사이의 위치입니다.' : '같은 학회 논문들 사이의 위치. 동점이 많으면 가운데 순위로 계산합니다.' }, `${metricOf(p.edition)?.unit ?? '리뷰'} 상위 ${Math.max(1, Math.round(100 - p.pct))}%`));
    if (p.scores) items.push(`점수 ${p.scores}`);
    if (p.citations > 0) items.push(`인용 ${n(p.citations)}`);
  }
  if (words && p.matches?.length) items.push(p.matches.join(', '));
  return h('div', { class: 'meta num' }, items.map((x) => (typeof x === 'string' ? h('span', {}, x) : x)));
}
const BUSY = { queued: '요약 대기 중', running: '요약하는 중…' };
const saving = new Set();
/** 담기 단추는 목록과 읽기 창 양쪽에 있으므로 함께 바꾼다 */
const toggleSave = guard(async (p, done) => {
  if (saving.has(p.key)) return;
  saving.add(p.key);
  try {
    const q = await api('save', { key: p.key, saved: !p.saved });
    p.saved = q.saved;
    document.querySelectorAll('.icon.save').forEach((b) => { if (b.dataset.key === p.key) press(b, q.saved); });
    await refreshState(); done?.();
    toast(q.saved ? '서재에 담았습니다.' : '서재에서 뺐습니다.');
  } finally { saving.delete(p.key); }
});
const press = (b, on) => { b.setAttribute('aria-pressed', String(!!on)); b.title = on ? '서재에서 빼기' : '서재에 담기'; b.setAttribute('aria-label', b.title); };
function saveIcon(p) { const b = iconButton('save', '', () => toggleSave(p), { 'data-key': p.key }); press(b, p.saved); return b; }
/** 추천과 ★은 바로 옆 정보에 있으므로 이유에서는 뺀다 */
const reasons = (p) => p.why?.filter((w) => !/^(커뮤니티 추천|GitHub)/.test(w)).join(' · ');
/** 읽기 창이 없는 화면에서 목록에 바로 보여주는 것: 기여 세 줄이나 요약하기 */
function deeper(p) {
  if (p.summary) return h('ul', { class: 'deep' }, p.summary.contributions.slice(0, 3).map((c) => h('li', {}, c)));
  return h('div', { class: 'deep row' }, h('button', { type: 'button', disabled: !!BUSY[p.summaryState], onclick: guard(async (e) => { e.target.disabled = true; e.target.textContent = BUSY.queued; await api('summarize', { key: p.key }); await refreshState(); poll(); }) }, BUSY[p.summaryState] ?? '요약하기'), p.summaryState === 'failed' && h('span', { class: 'small down' }, `요약 실패: ${p.summaryError}`));
}
/** 목록의 논문 한 편. rank: 순위, line: 대신 보여줄 한 줄, tag: 앞에 붙는 말, extra: 읽기 창 맨 위에 더할 것 */
function paperRow(p, { rank, line, tag, extra, hide = !!p.why, note, act = true } = {}) {
  const text = line ?? p.summary?.one_line, el = h('article', { class: 'prow' });
  el.append(...[rank && h('span', { class: 'rank num' }, String(rank)),
    h('div', { class: 'pmain' }, tag && h('span', { class: 'tag' }, tag), h('h3', {}, opener(p.title, 'en')),
      text ? h('p', { class: 'pline' }, text) : p.abstract && rank && h('p', { class: 'pline muted clamp', lang: 'en' }, p.abstract),
      h('div', { class: 'psub' }, reasons(p) && h('span', { class: 'reason' }, reasons(p)), note ? h('span', { class: 'num' }, note) : meta(p, { words: !p.why })), act && deeper(p)),
    act && h('div', { class: 'pact' }, saveIcon(p), hide && iconButton('hide', '관심 없음', guard(async () => {
      await api('hide', { key: p.key });
      const next = el.nextElementSibling ?? el.previousElementSibling, was = el.hasAttribute('aria-current'); el.remove();
      if (was && next?.classList.contains('entry')) choose(next);
      toast('목록에서 뺐습니다. 주제별 탭 아래에서 되돌릴 수 있습니다.');
    })))].filter(Boolean));
  return entry(el, p.key, paperLoad(p.key, extra ?? (p.parts && rank ? scored(p.parts) : null)));
}
/** 앞의 몇 편만 보이고 나머지는 접는다 */
const some = (rows, k) => (rows.length <= k + 1 ? rows : [rows.slice(0, k), h('details', { class: 'more' }, h('summary', {}, `${rows.length - k}편 더 보기`), rows.slice(k))]);

/** 순위를 어떻게 매겼는지: 접어 두고 필요할 때 편다 */
const rules = (text, rows) => h('details', { class: 'rules' }, h('summary', {}, '선정 기준'), h('p', {}, text), h('table', {}, h('tbody', {}, rows.map(([k, v, why]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', { class: 'num' }, v), h('td', { class: 'muted' }, why))))));
const scored = (parts) => h('details', { class: 'rules' }, h('summary', {}, `순위 근거 ${Math.round(parts.reduce((a, x) => a + x.got, 0))}점`), h('table', {}, h('tbody', {}, parts.map((x) => h('tr', {}, h('th', { scope: 'row' }, x.name), h('td', {}, h('div', { class: 'meter' }, h('i', { style: `width:${(100 * x.got) / x.max}%` }))), h('td', { class: 'num r' }, `${Math.round(x.got)} / ${x.max}`))))));

// ── 홈: 모든 기능을 한 화면에 모아 보여준다 ──
const kept = {}; // 지난번에 받은 자료를 먼저 그리고 새 자료로 바꾼다
function part(path, build) {
  const box = h('div', { class: 'part' }), draw = (d) => box.replaceChildren(...[build(d)].flat(3).filter(Boolean));
  if (kept[path]) draw(kept[path]); else box.append(h('div', { class: 'loading' }, h('i'), h('i')));
  api(path).then((d) => { const same = JSON.stringify(d) === JSON.stringify(kept[path]); kept[path] = d; if (!same) draw(d); }, (e) => { if (!kept[path]) box.replaceChildren(h('p', { class: 'none' }, `불러오지 못했습니다. ${e.message}`)); });
  return box;
}
/** links: [주소, 이름] 그 페이지 안의 기능으로 바로 가는 길 */
const zone = (look, path, title, note, links, ...body) => h('section', { class: `zone ${look}` }, h('div', { class: 'zhead' }, h('h2', {}, h('a', { href: `#${path}` }, title)), h('nav', { 'aria-label': `${title} 바로가기` }, links.map(([to, text]) => h('a', { href: `#${to}` }, text)))), note && h('p', { class: 'muted small' }, note), body);
/** 홈 맨 위: 순위 막대(길이는 추천 합)를 고르면 그 줄이 펼쳐져 주별 비중이 나오고, 큰 제목과 설명이 그 이슈로 바뀐다 */
function pulse(d, fresh) {
  if (!d.issues?.length) return h('div', { class: 'pulse on-sky' }, h('div', { class: 'now' }, h('h2', { class: 'long' }, '지금 이슈'), h('p', { class: 'say' }, '학회 자료와 Hugging Face 논문을 받으면 채워집니다.')));
  const now = h('div', { class: 'now', 'aria-live': 'polite' }), most = Math.max(...d.issues.map((x) => x.score));
  const weeks = (x) => { const w = weekly12(x), top = Math.max(...w.map((p) => p.share)) || 1; return h('div', { class: 'weeks' }, h('div', { class: 'cols12' }, w.map((p) => hint(h('i', { style: `height:${Math.max(3, (100 * p.share) / top)}%` }), `${p.label}\n비중 ${percent(p.share)}`))), h('p', { class: 'num' }, h('span', {}, day(x.weeks[0].week)), h('span', {}, '주별 비중'), h('span', {}, day(x.weeks.at(-1).week)))); };
  const rows = d.issues.map((x, i) => h('button', { type: 'button', class: 'bar', 'aria-expanded': 'false', onclick: () => pick(i) }, h('span', { class: 'fill', style: `width:${(100 * x.score) / most}%` }), h('span', { class: 'num' }, String(i + 1)), h('span', { class: 'what', lang: 'en' }, x.label), x.move === 'up' && x.before >= 5 && h('span', { class: 'grow num' }, `▲ ${times(x.share / x.was)}`), h('span', { class: 'num sum' }, n(Math.round(x.score)))));
  // 긴 낱말이 칸을 넘으면 제목을 그만큼 줄인다
  const fit = () => { const t = now.querySelector('h2'); if (!t) return; t.style.fontSize = ''; if (t.scrollWidth > t.clientWidth) t.style.fontSize = `${Math.floor(parseFloat(getComputedStyle(t).fontSize) * t.clientWidth / t.scrollWidth) - 1}px`; };
  new ResizeObserver(fit).observe(now);
  const pick = (i) => {
    const x = d.issues[i]; ui.issue = x.topic;
    rows.forEach((el, k) => { el.setAttribute('aria-expanded', String(k === i)); el.parentNode.classList.toggle('on', k === i); el.nextElementSibling?.remove(); if (k === i && x.weeks.length > 3) el.after(weeks(x)); });
    now.replaceChildren(...[h('p', { class: 'kick num' }, `지금 이슈 ${i + 1}위, 추천 많은 논문 ${x.liked}편`), h('h2', { lang: 'en', class: x.label.length > 17 ? 'long' : null }, x.label),
      (x.note?.gist || x.note?.why) && h('p', { class: 'say' }, x.note.gist || x.note.why), h('ul', {}, x.move === 'up' && h('li', { class: 'num' }, moved(x)), ways(x).map((w) => h('li', { lang: 'en' }, w))),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => openDrawer(issueLoad(x)) }, '해설과 논문 읽기'), h('a', { href: '#issues' }, '이슈 전체'), h('a', { href: '#issues/papers' }, '추천 많은 논문'))].filter(Boolean));
    fit();
  };
  const list = h('ol', {}, rows.map((el) => h('li', {}, el)));
  pick(Math.max(0, d.issues.findIndex((x) => x.topic === ui.issue)));
  return h('div', { class: `pulse on-sky${fresh ? ' rise' : ''}` }, now, h('div', { class: 'ranks' }, h('p', { class: 'cap' }, h('span', {}, '최근 30일 이슈 순위'), h('span', {}, '추천 합')), list));
}
/** 커진 주제 한 칸: 얼마나 커졌는지를 가장 크게 */
function tile(x) {
  const text = x.brief?.gist || x.brief?.why, few = x.before == null || x.before < 5;
  return entry(h('article', { class: 'tile' }, h('h3', {}, opener(x.label, 'en')), text && h('p', { class: 'pline clamp' }, text),
    h('div', { class: 'jump' }, h('div', { class: 'num' }, h('b', {}, few ? `${n(x.n)}편` : times(x.share / x.was)), h('span', {}, few ? `${x.edition.venue}, ${x.before == null ? '올해' : `${x.previous}년에는 ${x.before}편`}` : `${x.edition.venue}, ${x.previous}년 대비 비중`)), hint(mini(x.series), `${x.edition.venue} 논문 중 비중\n${x.series.map((p) => `${p.year}  ${percent(p.share)}`).join('\n')}`))), `${x.topic}@${x.edition.id}`, topicLoad(x));
}
async function viewHome() {
  const idea = h('textarea', { placeholder: '떠오른 연구 생각을 적으면 이미 나온 비슷한 논문을 찾아 겹치는 점과 다른 점을 알려줍니다', 'aria-label': '점검할 아이디어', required: true });
  const tool = (path, title, text) => h('a', { class: 'tool', href: `#${path}` }, h('b', {}, title), h('span', {}, text)), fresh = !kept.issues, tiles = (d) => h('div', { class: 'tiles' }, (d.stories ?? []).slice(0, 3).map(tile));
  const hero = part('issues', (d) => pulse(d, fresh)); hero.classList.add('top');
  return [
    h('h1', { class: 'seen' }, '홈'),
    h('div', { class: 'home' }, hero,
      zone('mine on-navy', 'radar', '내 키워드', state.keywords.join(', ') || '키워드를 추가하면 새 논문을 모아 옵니다', [['radar', '먼저 읽기'], ['radar/topics', '주제별'], ['radar/venue', '학회 논문']],
        part('radar', (d) => (d.first?.length ? d.first.slice(0, 3).map((p, i) => paperRow(p, { rank: i + 1 })) : h('p', { class: 'none' }, h('a', { class: 'button', href: '#radar' }, '키워드 추가하기'))))),
      zone('week card-like', 'weekly', '주간 브리핑', null, [['weekly', '이번 브리핑'], ['weekly/now/ideas', '이어서 해 볼 연구'], ['weekly/now/around', '키워드 밖 소식']],
        part('weekly', (d) => [h('div', { class: 'figure' }, h('b', { class: 'num' }, n(d.total)), h('span', {}, '새 논문'), h('p', { class: 'small muted num' }, `${day(d.week)} – ${day(d.end)}${d.average ? `, 한 주 평균 ${one(d.average)}편` : ''}`)), d.words.length > 0 && weekBars(d.words), d.first[0] && paperRow(d.first[0], { tag: '하나만 읽는다면', line: d.note?.sources?.find((x) => x.key === d.first[0].key)?.found })])),
      zone('open-air', 'trends', '학회·저널 트렌드', '직전 대회보다 비중이 뚜렷하게 커진 주제', [['trends', 'AI 학회'], ['trends/neuro', '뇌과학'], ['trends/ai/shared', '함께 커진 주제'], ['trends/ai/venues', '학회·연도별'], ['trends/ai/talk', '커뮤니티']],
        h('h3', { class: 'zsub' }, 'AI 학회'), part('landscape', tiles), h('h3', { class: 'zsub' }, '뇌과학'), part('landscape?group=neuro', tiles)),
      zone('half on-blush', 'analysis', '논문 분석', '논문 한 편의 기여와 새로움을 앞선 연구와 견줍니다', [['analysis', '분석한 논문'], ['analysis/all', '모아 보기']], analysisForm(),
        part('analyses', (d) => h('ul', { class: 'brieflist recent' }, d.list.slice(0, 3).map((a) => h('li', {}, h('button', { class: 'link', type: 'button', lang: 'en', onclick: () => goAnalysis(a.key) }, a.title), h('span', {}, a.state === 'done' ? a.contributions[0]?.text ?? `기여 ${a.contributions.length}개` : a.state === 'failed' ? '분석하지 못했습니다' : a.step ?? '순서를 기다리는 중')))))),
      zone('half card-like', 'library', '서재와 아이디어', null, [['library', `담아둔 논문 ${state.counts.saved}`], ['library/notes', '아이디어 노트'], ['library/check', '아이디어 점검'], ['library/gaps', '키워드 빈틈']],
        h('form', { class: 'quick', onsubmit: (e) => { e.preventDefault(); ui.idea = idea.value; ui.checked = null; location.hash = 'library/check'; } }, idea, h('div', {}, h('button', { class: 'primary' }, '아이디어 점검'))),
        h('div', { class: 'tools' }, tool('library', '비교표', '담아둔 논문 2~6편을 나란히 비교'), tool('library', '아이디어 엮기', '고른 논문을 묶어 새 연구 제안'), tool('library/gaps', '키워드 빈틈', '내 키워드와 뜨는 주제가 덜 만난 곳'), tool('library/notes', '아이디어 노트', '저장한 생각과 메모')))),
  ];
}

// ── 지금 이슈 ──
const moved = (x) => (x.was == null ? null : x.before < 5 ? `직전 30일 ${x.before}편에서 ${n(x.n)}편으로` : x.move ? `직전 30일보다 비중 ${times(x.share / x.was)}` : '직전 30일과 비슷한 비중');
const weekly12 = (x) => x.weeks.map((w) => ({ label: `${day(w.week)}까지 한 주`, share: w.n / w.total }));
/** 논문 두 편 이상이 함께 보여주는 갈래만 방향이라고 부른다 */
const ways = (x) => (x.note?.threads ?? []).filter((t) => t.papers.length > 1).map((t) => t.name);
function issueRow(x, rank) {
  const text = x.note?.gist || x.note?.why;
  return entry(h('article', { class: 'prow trow' }, h('span', { class: 'rank num' }, String(rank)), h('div', { class: 'pmain' }, h('h3', {}, opener(x.label, 'en')), text && h('p', { class: 'pline clamp' }, text), ways(x).length > 0 && h('p', { class: 'ways' }, h('span', { class: 'muted' }, '방향 '), ways(x).join(' · ')),
    h('div', { class: 'psub num' }, h('span', { class: x.move === 'up' ? 'reason' : null }, moved(x)), h('span', {}, `추천 많은 논문 ${x.liked}편`))), x.weeks.length > 3 && hint(mini(weekly12(x)), `Daily Papers 중 비중\n${weekly12(x).map((p) => `${p.label}  ${percent(p.share)}`).join('\n')}`)), x.topic, issueLoad(x));
}
/** 추천 많은 논문의 한국어 한 줄과, 읽기 창에 넣을 '한 일·결과' */
const lineOf = ({ told: y, summary }) => ({ line: y?.did ?? summary?.one_line, extra: y?.did && y.found ? h('div', { class: 'told' }, h('dl', {}, h('dt', {}, '한 일'), h('dd', {}, y.did), h('dt', {}, '결과'), h('dd', {}, y.found)), h('p', { class: 'orig', lang: 'en' }, y.quote)) : null });
const issueLoad = (x) => async () => {
  const row = (p) => paperRow(p, { act: false, ...lineOf(p) });
  return [
    h('div', {}, h('h1', { lang: 'en' }, x.label), h('p', { class: 'muted num' }, `최근 30일 ${n(x.n)}편 · 추천 20 이상 ${x.liked}편${moved(x) ? ` · ${moved(x)}` : ''}`)),
    briefBody(x.note, x.topic, 'hf', true),
    block('추천을 많이 받은 논문', some(x.papers.map(row), 5)),
    x.venue && block(`${x.venue.edition.venue} ${x.venue.edition.year}에서`, h('p', {}, `제출 논문 ${n(x.venue.n)}편. 비중은 직전 대회 ${percent(x.venue.was)}에서 ${percent(x.venue.share)}${x.venue.share > x.venue.was * 1.15 ? '로 커졌습니다.' : x.venue.share < x.venue.was * 0.87 ? '로 줄었습니다.' : '로 비슷합니다.'} `, h('button', { class: 'link', type: 'button', onclick: () => openTopic(x.topic, false, x.venue.edition.id) }, '학회별로 보기'))),
  ];
};
async function viewIssues() {
  const papers = at(1) === 'papers', [d, c] = await Promise.all([api('issues'), papers ? api('community') : null]);
  if (d.empty || !d.issues.length) return [page('지금 이슈'), empty(state.sync.running ? '논문을 받는 중입니다' : '아직 받은 논문이 없습니다', '학회 자료와 Hugging Face 논문을 받으면 채워집니다. 처음에는 몇 분 걸립니다.')];
  const names = (l) => l.map((x, i) => [i ? ', ' : '', h('b', { lang: 'en' }, x.label), ` ${times(x.share / x.was)}`]), up = d.issues.filter((x) => x.move === 'up' && x.before >= 5).sort((a, b) => b.share / b.was - a.share / a.was), down = d.issues.filter((x) => x.move === 'down');
  return [
    page('지금 이슈', `최근 30일 Hugging Face Daily Papers ${n(d.total)}편에서 추천이 몰린 이슈 ${d.issues.length}개`, (up.length > 0 || down.length > 0) && h('dl', { class: 'moves' }, up.length > 0 && [h('dt', {}, '커지는 쪽'), h('dd', { class: 'num' }, names(up))], down.length > 0 && [h('dt', {}, '줄어드는 쪽'), h('dd', { class: 'num' }, names(down))])),
    subs([['issues', '이슈', d.issues.length], ['issues/papers', '추천 많은 논문', c?.papers.length ?? Math.min(30, d.total)]], papers ? 'issues/papers' : 'issues'),
    rules(`추천 20 이상을 받은 논문은 ${n(d.liked)}편이고, 그중 ${n(d.covered)}편이 이 이슈들에 들어갑니다. 어느 이슈에도 들지 않은 논문도 추천이 많으면 추천 많은 논문에 나옵니다.`, [
      ['묶는 기준', '정면으로 다룬 논문', '제목에 있거나 초록에 두 번 이상 나올 때만 넣습니다'], ['이슈가 되는 조건', `${d.rules.papers}편 이상`, `그중 추천 ${d.rules.liked} 이상이 ${d.rules.hits}편 이상`], ['순위', '추천 합', `한 논문은 ${d.rules.cap}까지만 세어, 화제작 한 편이 순위를 정하지 못하게 합니다`], ['증감', '직전 30일과 비교', '우연으로 보기 어려운 차이만 커졌다, 줄었다고 적습니다']]),
    papers ? split(c.papers.map((p, i) => paperRow(p, { rank: i + 1, hide: false, tag: p.issue, ...lineOf(p) }))) : split(d.issues.map((x, i) => issueRow(x, i + 1)), h('p', { class: 'foot' }, 'Hugging Face 추천은 AI 분야 이용자의 관심을 보여줄 뿐 연구의 질을 뜻하지는 않습니다. 뇌과학 흐름은 트렌드에서 볼 수 있습니다.')),
  ];
}

// ── 내 키워드 ──
const pickEdition = (id) => h('select', { 'aria-label': '학회와 연도 선택', onchange: (e) => { ui.edition = e.target.value; render(); } },
  [...new Set(state.editions.map((e) => e.venue))].map((v) => h('optgroup', { label: v }, state.editions.filter((e) => e.venue === v).map((e) => h('option', { value: e.id, selected: e.id === id }, name(e.id))))));
async function viewRadar() {
  if (ui.kw && !state.keywords.includes(ui.kw)) ui.kw = null;
  const d = await api('radar?' + qs({ kw: ui.kw, edition: ui.edition })), on = ['topics', 'venue'].includes(at(1)) ? at(1) : '';
  const input = h('input', { name: 'w', placeholder: '키워드 추가', 'aria-label': '키워드 추가, 예: sleep staging', maxlength: '80', required: true });
  const add = h('form', { class: 'addkw', onsubmit: guard(async (e) => { e.preventDefault(); const w = input.value.trim(); await api('keywords', { add: w }); ui.kw = w; await refreshState(); await render(); poll(); }) }, input, h('button', {}, '추가'));
  const chip = (w, text, count) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(ui.kw === w), onclick: () => { ui.kw = w; render(); } }, text, count != null && h('span', { class: 'num' }, n(count)));
  const remove = h('button', { class: 'link small', type: 'button' }, '이 키워드 삭제');
  remove.onclick = guard(async () => {
    if (remove.textContent !== '한 번 더 누르면 삭제') { remove.textContent = '한 번 더 누르면 삭제'; setTimeout(() => { remove.textContent = '이 키워드 삭제'; }, 4000); return; }
    await api('keywords', { remove: ui.kw }); ui.kw = null; await refreshState(); render();
  });
  const topics = d.groups.reduce((a, g) => a + g.papers.length, 0) + d.rest.length;
  const top = [
    page('내 키워드', d.total ? `최근 ${d.days}일 동안 올라온 ${n(d.total)}편` : '제목과 초록에서 키워드를 다루는 새 논문을 모읍니다.', add),
    state.keywords.length > 0 && h('div', { class: 'chips' }, state.keywords.length > 1 && chip(null, '전체'), state.keywords.map((w) => chip(w, w, d.counts[w] ?? 0)), ui.kw && h('button', { class: 'link small', type: 'button', onclick: () => openTopic(ui.kw, true, d.edition?.id) }, '이 키워드의 흐름'), ui.kw && remove),
    state.keywords.length > 0 && subs([['radar', '먼저 읽기', d.first.length], ['radar/topics', '주제별', topics], ...(d.edition ? [['radar/venue', '학회 논문', d.conference.length]] : [])], on ? `radar/${on}` : 'radar'),
  ];
  if (!state.keywords.length) return [...top, empty('첫 키워드를 추가하세요', '관심 있는 연구 주제를 영어로 넣으면 새 논문을 모아 중요한 순서로 보여줍니다. 예: EEG foundation model, sleep staging')];
  top.push(rules('먼저 읽기에는 점수가 높은 논문 5편을 놓되, 한 키워드에서는 2편까지만 고릅니다. 논문을 고르면 읽기 창에 그 논문의 점수가 나옵니다.', [['키워드를 정면으로 다룸', '60점', '제목에 그대로 있으면 높고, 초록에 한 번 스치면 낮습니다'], ['추천·★ 반응', '25점', 'Hugging Face 추천과 GitHub ★'], ['내 키워드 여러 개와 겹침', '12점', '두 개 이상을 제대로 다룰 때'], ['지금 커지는 주제와 닿음', '6점', '최근 학회에서 비중이 커진 주제'], ['최근에 나옴', '5점', '45일에 걸쳐 0점까지 줄어듭니다']]));
  if (on === 'venue') return [...top, split(heading(`${d.edition.venue} ${d.edition.year}`, `키워드를 정면으로 다룬 정도${{ review: '와 리뷰 점수', citation: '와 인용 수' }[d.edition.metric] ?? ''}를 합친 순서`, pickEdition(d.edition.id)),
    d.conference.length ? d.conference.map((p, i) => paperRow(p, { rank: i + 1 })) : h('p', { class: 'none' }, '이 학회에는 키워드에 맞는 논문이 없습니다. 다른 학회나 연도를 골라 보세요.'))];
  if (on === 'topics') {
    const group = (label, papers, more) => h('section', { class: 'group' }, h('div', { class: 'ghead' }, h('h2', {}, label), h('span', { class: 'num muted' }, `${papers.length}편`), more), some(papers.map((p) => paperRow(p)), 4));
    return [...top, split(d.groups.map((g) => group(g.label, g.papers, h('button', { class: 'link small', type: 'button', onclick: () => openTopic(g.topic) }, '이 주제의 흐름'))),
      ui.kw || state.keywords.length < 2 ? d.rest.length > 0 && group('그 밖의 논문', d.rest) : state.keywords.map((w) => [w, d.rest.filter((p) => p.matches[0] === w)]).filter(([, l]) => l.length).map(([w, l]) => group(`${w}, 그 밖`, l)),
      d.weak.length > 0 && h('details', { class: 'more' }, h('summary', {}, `키워드를 스치듯 언급한 논문 ${d.weak.length}편`), d.weak.map((p) => paperRow(p))),
      d.hidden > 0 && h('p', {}, h('button', { type: 'button', onclick: guard(async () => { await api('hide', { restore: true }); render(); }) }, `관심 없음으로 뺀 ${d.hidden}편 되돌리기`)))];
  }
  return [...top, d.first.length ? split(d.first.map((p, i) => paperRow(p, { rank: i + 1 })), null)
    : empty(state.sync.running ? '논문을 찾는 중입니다' : '최근에 올라온 논문이 없습니다', state.sync.running ? '키워드 하나에 몇 초씩 걸립니다. 찾는 대로 채워집니다.' : '키워드를 조금 넓혀 보세요.')];
}

// ── 주간 브리핑 ──
const day = (d) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일`;
const one = (x) => (Math.round(x * 10) / 10).toLocaleString();
const cluster = (title, sub, ...body) => h('div', { class: 'cluster' }, h('div', {}, h('h3', {}, title), sub && h('p', { class: 'muted small num' }, sub)), h('div', {}, body));
const WRITING = { queued: '논문마다 한 줄 정리를 쓸 순서를 기다리는 중입니다.', running: '논문 초록을 한 편씩 읽고 한 줄로 정리하는 중입니다.' };
/** 키워드별 편수: 막대는 이번 주, 세로선은 직전 3주 평균 */
function weekBars(words) {
  const max = Math.max(1, ...words.map((w) => Math.max(w.n, w.average)));
  return h('figure', { class: 'wbars' }, h('figcaption', { class: 'small muted' }, h('span', { class: 'kbar' }, '이번 주'), h('span', { class: 'ktick' }, '직전 3주 평균')),
    words.map((w) => hint(h('div', { class: 'wrow' }, h('span', {}, w.word), h('div', { class: 'wbar' }, h('i', { style: `width:${(100 * w.n) / max}%` }), h('b', { style: `left:${(100 * w.average) / max}%` })), h('span', { class: 'num' }, `${w.n}편`)), `${w.word}\n이번 주 ${w.n}편 · 직전 3주 평균 ${one(w.average)}편`)));
}
async function viewWeekly() {
  const picked1 = at(1) && at(1) !== 'now' ? at(1) : null, d = await api('weekly?' + qs({ week: picked1 })), b = d.note, busy = WRITING[b?.state];
  const path = (tab) => ['weekly', tab ? picked1 ?? 'now' : picked1, tab].filter(Boolean).join('/'), on = ['around', 'ideas'].includes(at(2)) ? at(2) : '';
  const told = new Map((b?.sources ?? []).map((x) => [x.key, x])), top = d.first[0], first = new Set(d.first.map((p) => p.key));
  const ask = (text) => h('button', { class: 'link small', type: 'button', onclick: guard(async (e) => { e.target.disabled = true; await api('weekly', { week: d.week }); await refreshState(); await render(); poll(); }) }, text);
  const extra = (x) => x && (x.did || x.found) && h('div', { class: 'told' }, h('dl', {}, x.did && [h('dt', {}, '한 일'), h('dd', {}, x.did)], x.found && [h('dt', {}, '결과'), h('dd', {}, x.found)]), x.quote && h('p', { class: 'orig', lang: 'en' }, x.quote));
  const news = (p) => { const x = told.get(p.key); return paperRow(p, { line: x?.found ?? x?.did, tag: p.key === top?.key ? '하나만 읽는다면' : first.has(p.key) ? '먼저 읽기' : null, extra: extra(x), note: [day(p.published), p.upvotes >= 10 ? `추천 ${n(p.upvotes)}` : null].filter(Boolean).join(' · ') }); };
  const i = d.weeks.indexOf(d.week), move = (k, icon, label) => iconButton(icon, label, () => { location.hash = k === 0 ? 'weekly' : `weekly/${d.weeks[k]}`; }, { disabled: !d.weeks[k] });
  const around = d.talk.length + d.climbing.length + d.topics.length + d.arrivals.length, home = [...d.words].filter((w) => w.n).sort((x, y) => y.papers.some((p) => p.key === top?.key) - x.papers.some((p) => p.key === top?.key));
  const head = [
    page('주간 브리핑', null, h('div', { class: 'stepper' }, move(i + 1, 'prev', '이전 주'), h('b', { class: 'num' }, `${day(d.week)} – ${day(d.end)}`), move(i - 1, 'next', '다음 주'))),
    state.keywords.length > 0 && h('div', { class: 'overview' }, h('div', { class: 'figure' }, h('b', { class: 'num' }, n(d.total)), h('span', {}, '새 논문'), h('p', { class: 'muted small' }, d.average ? `한 주 평균 ${one(d.average)}편` : '', d.open ? [h('br'), '이번 주가 아직 끝나지 않았습니다'] : '')), weekBars(d.words)),
    state.keywords.length > 0 && subs([[path(), '내 키워드', d.total], [path('ideas'), '이어서 해 볼 연구', d.ideas.length], [path('around'), '키워드 밖 소식', around]], path(on)),
  ];
  if (!state.keywords.length) return [...head, empty('키워드가 아직 없습니다', '키워드를 추가하면 매주 새로 나온 논문을 정리해 드립니다.', h('a', { class: 'button primary', href: '#radar' }, '키워드 추가하기'))];
  if (on === 'ideas') return [...head, h('p', { class: 'foot' }, '먼저 읽을 논문을 요약하면서 AI가 떠올린 제안입니다. 이미 나온 연구인지 점검해 보세요.'), d.ideas.length ? h('div', { class: 'ideas' }, d.ideas.map((x) => h('article', { class: 'idea' }, h('h3', {}, x.title), h('p', {}, x.why), h('dl', {}, h('dt', {}, '첫 실험'), h('dd', {}, x.first_step), h('dt', {}, '출발 논문'), h('dd', {}, h('button', { class: 'link', type: 'button', lang: 'en', onclick: () => openPaper(x.key) }, x.paper))),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { ui.idea = `${x.title}\n${x.first_step}`; ui.checked = null; location.hash = 'library/check'; } }, '비슷한 연구 점검'), keepIdea(x.title, `이유: ${x.why}\n첫 실험: ${x.first_step}`, [x.key]))))) : h('p', { class: 'none' }, '이 주에는 요약한 논문이 없어 제안도 없습니다.')];
  if (on === 'around') return [...head, split(
    d.talk.length > 0 && h('section', { class: 'group' }, heading('추천이 많은 논문', `Hugging Face Daily Papers ${n(d.talked)}편 중 커뮤니티 추천 순`), d.talk.map((p) => paperRow(p, { hide: false }))),
    d.climbing.length > 0 && h('section', { class: 'group' }, heading('뒤늦게 반응이 붙은 내 키워드 논문'), d.climbing.map((p) => paperRow(p, { hide: false, note: `이 주에 추천 +${n(p.gain)} (모두 ${n(p.upvotes)})` }))),
    d.topics.length > 0 && h('section', { class: 'group' }, heading('부쩍 자주 나온 주제', '편수가 적어 참고용입니다'), h('ul', { class: 'brieflist' }, d.topics.map((t) => h('li', {}, h('button', { class: 'link', type: 'button', onclick: () => openTopic(t.topic) }, t.label), h('span', { class: 'num' }, `${t.n}편, 직전 3주에는 한 주 평균 ${one(t.before / 3)}편`))))),
    d.arrivals.length > 0 && h('section', { class: 'group' }, heading('새로 들어온 학회·저널 자료'), h('ul', { class: 'brieflist' }, d.arrivals.map((a) => h('li', {}, h('a', { href: `#trends/${a.edition}` }, name(a.edition)), h('span', {}, `${a.what}.`))))),
    !around && h('p', { class: 'none' }, '이 주에는 소식이 없습니다.'))];
  return [...head, d.total ? split(home.map((w) => h('section', { class: 'group' }, h('div', { class: 'ghead' }, h('h2', {}, w.word), h('span', { class: 'num muted' }, `${w.n}편`)), [...w.papers].sort((x, y) => (y.key === top?.key) - (x.key === top?.key)).map(news))),
    d.words.some((w) => !w.n) && h('p', { class: 'foot' }, `새 논문이 없는 키워드: ${d.words.filter((w) => !w.n).map((w) => w.word).join(', ')}`),
    h('p', { class: 'foot' }, busy ?? (b?.state === 'failed' ? `한 줄 정리를 쓰지 못했습니다. ${b.error} ` : b?.sources ? `한 줄 정리는 ${b.model}이 초록에서 결론 문장을 골라 옮긴 것이라 틀릴 수 있습니다. ` : ''), !busy && d.total > 1 && ask(b ? '다시 쓰기' : '한 줄 정리 쓰기')))
    : empty('새 논문이 없는 주입니다', '이전 주를 보거나 키워드를 넓혀 보세요.')];
}

// ── 트렌드 ──
function verdict(t, m) {
  if (t.pct == null) return h('span', { class: 'muted' }, '–');
  const diff = t.pct - 50;
  const [c, w] = Math.abs(diff) < 2 * t.se || Math.abs(diff) < 1.5 ? ['muted', '보통'] : diff > 0 ? ['up', '높음'] : ['down', '낮음'];
  return hint(h('span', { class: c }, `${w} ${Math.round(t.pct)}`), `${m.avg} ${t.pct.toFixed(1)} (50이 보통, 오차 ±${(2 * t.se).toFixed(1)})\n상위 10%에 든 비율 ${percent(t.top)}`);
}
function topicTable(d) {
  const list = d[ui.list], shown = ui.all ? list : list.slice(0, 12);
  if (!list.length) return h('p', { class: 'empty' }, '기준을 넘는 주제가 없습니다.');
  const max = Math.max(...list.map((t) => Math.max(t.share, t.was))) * 1.04;
  const at = (v) => `${(100 * v) / max}%`;
  return [h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, '주제'), h('th', {}, `전체 논문 중 비중 (0–${percent(max)})`), h('th', { class: 'r' }, `${d.previous.year} → ${d.edition.year}`), h('th', { class: 'r' }, '변화'), h('th', { class: 'r' }, '논문 수'), d.edition.rated ? h('th', { class: 'r' }, METRIC[d.edition.metric].col) : null)),
    h('tbody', {}, shown.map((t) => h('tr', {},
      h('td', {}, h('button', { class: 'link', type: 'button', onclick: () => openTopic(t.topic) }, t.label), t.related.length ? h('div', { class: 'rel' }, `함께 묶임: ${t.related.join(', ')}`) : null),
      h('td', {}, hint(h('div', { class: 'bell' }, h('i', { style: `left:${at(Math.min(t.was, t.share))};width:${at(Math.abs(t.share - t.was))}` }), h('b', { class: 'was', style: `left:${at(t.was)}` }), h('b', { class: 'now', style: `left:${at(t.share)}` })),
        `${t.label}\n${d.previous.year}: ${n(t.before)}편 (${percent(t.was)})\n${d.edition.year}: ${n(t.n)}편 (${percent(t.share)})`)),
      h('td', { class: 'r' }, `${percent(t.was)} → ${percent(t.share)}`), h('td', { class: 'r' }, t.before < 5 && ui.list === 'fresh' ? '신규' : times(t.ratio)), h('td', { class: 'r' }, n(t.n)),
      d.edition.rated ? h('td', { class: 'r' }, verdict(t, METRIC[d.edition.metric])) : null))))),
  list.length > 12 && h('div', { style: 'padding:10px 20px;border-top:1px solid var(--grid)' }, h('button', { type: 'button', onclick: () => { ui.all = !ui.all; render(); } }, ui.all ? '접기' : `${list.length}개 모두 보기`))];
}
const EMPTY = () => [h('h1', {}, '트렌드'), h('div', { class: 'panel' }, h('p', { class: 'empty' }, state.sync.running ? '학회 논문을 처음 받는 중입니다. 몇 분 걸립니다.' : '아직 학회 데이터가 없습니다. 설정에서 다시 수집해 보세요.'))];
const METRIC = { review: { col: '리뷰 평가', unit: '리뷰', avg: '평균 리뷰 백분위' }, citation: { col: '인용 반응', unit: '인용', avg: '평균 인용 백분위' } };
const metricOf = (id) => METRIC[state.editions.find((e) => e.id === id)?.metric];
const go = (path) => { location.hash = `trends${path ? '/' + path : ''}`; };
const yearPick = (items, on) => h('select', { 'aria-label': '연도 선택', onchange: (e) => go(e.target.value) }, items.map(([path, text]) => h('option', { value: path, selected: path === on }, text)));

// ── 주제 해설 ──
const cite = (papers, sources) => papers.map((k) => sources[k - 1] && hint(h('button', { class: 'cite', type: 'button', 'aria-label': `근거 논문: ${sources[k - 1].title}`, onclick: () => openPaper(sources[k - 1].key) }, String(k)), sources[k - 1].title));
const askBrief = (topic, edition, text) => h('button', { type: 'button', onclick: guard(async (e) => { e.target.disabled = true; await api('brief', { topic, edition }); await refreshState(); drawer.open ? await showDrawer(stack.at(-1), false) : await render(); poll(); }) }, text);
/** 정의가 하나로 모이지 않는 말은 뜻을 지어내지 않고, 함께 다뤄진 주제를 센 그대로 보여준다 */
const broad = (c, edition) => [`한 가지 뜻으로 정의되지 않는 넓은 말입니다. 논문 ${n(c.n)}편에서 함께 자주 나온 주제: `, c.topics.map((t, i) => [i ? ', ' : '', h('button', { class: 'link', type: 'button', onclick: () => openTopic(t.topic, false, edition) }, t.label), ` ${n(t.n)}편`])];
function briefBody(b, topic, edition, full = false) {
  if (!b) return h('div', { class: 'nobrief' }, h('p', { class: 'muted' }, '대표 논문의 초록을 읽고 이 주제가 무엇을 풀려는 연구인지 정리합니다.'), askBrief(topic, edition, '해설 쓰기'));
  if (!b.threads) return h('div', { class: 'nobrief' }, h('p', { class: 'muted' }, { queued: '해설 순서를 기다리는 중입니다.', running: '대표 논문의 초록을 읽고 해설을 쓰는 중입니다.' }[b.state] ?? `해설을 쓰지 못했습니다. ${b.error ?? ''}`), b.state === 'failed' && askBrief(topic, edition, '다시 쓰기'));
  return h('div', { class: 'brief' }, h('p', { class: !b.gist && b.company?.topics.length ? 'gist broad' : 'gist' }, b.gist || (b.company?.topics.length ? broad(b.company, edition) : b.why)), (b.gist || b.company?.topics.length) && b.why && h('p', { class: 'why' }, b.why),
    h('ul', { class: 'threads' }, b.threads.map((t) => h('li', {}, h('b', { lang: 'en' }, t.name), h('span', {}, t.detail, ' ', cite(t.papers, b.sources), t.papers.length < 2 && h('span', { class: 'muted small' }, ' 논문 1편의 사례'))))),
    b.open && h('p', { class: 'open' }, h('b', {}, '남은 문제'), b.open),
    full && b.quote && h('blockquote', {}, h('button', { class: 'link', type: 'button', onclick: () => openPaper(b.quote.key) }, b.quote.line)),
    full && h('p', { class: 'muted small' }, `${b.model}이 대표 논문 ${b.sources.length}편의 초록만 읽고 썼습니다. 번호를 누르면 근거 논문이 열립니다. `, ['queued', 'running'].includes(b.state) ? '다시 쓰는 중입니다.' : askBrief(topic, edition, '다시 쓰기')));
}
const grew = (x) => (x.before == null ? `${n(x.n)}편` : x.before < 5 ? `${x.previous}년 ${x.before}편에서 ${n(x.n)}편으로` : `${x.previous}년보다 비중 ${times(x.share / x.was)}`);
/** 커진 주제 한 줄 */
function topicRow(x, rank, venue) {
  const text = x.brief?.gist || x.brief?.why;
  return entry(h('article', { class: 'prow trow' }, h('span', { class: 'rank num' }, String(rank)), h('div', { class: 'pmain' }, h('h3', {}, opener(x.label, 'en')), text && h('p', { class: 'pline clamp' }, text),
    h('div', { class: 'psub num' }, h('span', { class: 'reason' }, grew(x)), venue && h('span', {}, `${x.edition.venue} ${x.edition.year}`))), hint(mini(x.series), `${x.edition.venue} 논문 중 비중\n${x.series.map((p) => `${p.year}  ${percent(p.share)}`).join('\n')}`)), `${x.topic}@${x.edition.id}`, topicLoad(x));
}
const topicLoad = (x) => async () => [
  h('div', {}, h('h1', { lang: 'en' }, x.label), h('p', { class: 'muted num' }, `${x.edition.venue} ${x.edition.year} · ${n(x.n)}편 · ${grew(x)}`), h('div', { class: 'row acts' }, h('button', { type: 'button', onclick: () => openTopic(x.topic, false, x.edition.id) }, '학회별 비중과 논문 더 보기'))),
  briefBody(x.brief, x.topic, x.edition.id, true),
  block(`${x.edition.venue}에서의 비중`, spark(x.series)),
  block('대표 논문', x.papers.map((p) => paperRow(p, { act: false, note: [isJournal(p.edition) ? p.area : null, p.pct != null ? `${metricOf(p.edition)?.unit} 상위 ${Math.max(1, Math.round(100 - p.pct))}%` : null].filter(Boolean).join(' · ') }))),
];
const stories = (list, foot) => (list.length ? split(list.map((x, i) => topicRow(x, i + 1, !state.editions.some((e) => e.id === at(1)))), foot) : h('p', { class: 'none' }, '뚜렷하게 커진 주제가 없습니다.'));
const fieldTabs = (on) => h('nav', { class: 'seg', 'aria-label': '분야' }, [['', 'AI 학회'], ['neuro', '뇌과학']].map(([path, text]) => h('a', { href: `#trends${path && '/' + path}`, 'aria-current': on === path ? 'page' : null }, text)));

async function viewTrends() {
  const here = at(1) === 'ai' ? '' : at(1);
  if (state.editions.some((e) => e.id === here)) return viewEdition(here);
  const neuro = here.startsWith('neuro'), base = neuro ? 'neuro' : '', year = here.match(/\d{4}$/)?.[0], d = await api('landscape?' + qs({ year, group: base || null }));
  if (d.empty) return EMPTY();
  const venues = d.fields.flatMap((f) => f.venues), cols = d.editions.filter((e) => d.shared.some((r) => r.cells[e.id])), together = d.shared.length > 0 && cols.length > 2;
  const path = (tab) => ['trends', tab ? here || 'ai' : here, tab].filter(Boolean).join('/'), tabs = ['venues', together && 'shared', !neuro && 'talk'].filter(Boolean), on = tabs.includes(at(2)) ? at(2) : '';
  const head = [
    page('트렌드', `${neuro ? '저널 10종' : `${venues.length}개 학회`} 논문 ${n(venues.reduce((a, v) => a + v.edition.total, 0))}편을 ${neuro ? '이전 해' : '직전 대회'}와 비교`, fieldTabs(base), yearPick([[base, neuro ? '최신' : '학회별 최신'], ...d.years.map((y) => [neuro ? `neuro-${y}` : String(y), `${y}년`])], d.year ? here : base)),
    subs([[path(), '커지는 주제', d.stories.length], ...(together ? [[path('shared'), '여러 학회에서 함께 커진 주제']] : []), [path('venues'), neuro ? '저널 묶음별' : '학회별'], ...(neuro ? [] : [[path('talk'), '커뮤니티 반응']])], path(on)),
  ];
  if (on === 'shared') return [...head, h('p', { class: 'foot' }, '직전 대회보다 비중이 몇 배가 됐는지입니다. 빈칸은 뚜렷하게 늘지 않은 곳이고, 칸을 누르면 그 학회의 논문이 나옵니다.'),
    h('div', { class: 'panel scroll' }, h('table', { class: 'heat' }, h('thead', {}, h('tr', {}, h('th', {}, '주제'), cols.map((e) => h('th', { class: 'c' }, e.venue, h('span', {}, String(e.year)))))),
        h('tbody', {}, d.shared.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.label), cols.map((e) => { const x = r.cells[e.id]; return h('td', {}, x && hint(h('button', { type: 'button', style: `--v:${Math.round(12 + 13 * Math.min(3, Math.log2(x.ratio)))}%`, 'aria-label': `${r.label}, ${e.venue} ${e.year}`, onclick: () => openTopic(r.topic, false, e.id) }, x.before < 5 ? '신규' : times(x.ratio)),
          `${r.label} · ${e.venue} ${e.year}\n비중 ${percent(x.was)} → ${percent(x.share)}\n논문 ${n(x.before)}편 → ${n(x.n)}편`)); })))))),
  ];
  if (on === 'venues') return [...head, h('p', { class: 'foot' }, neuro ? '막대는 연도별 논문 수입니다. 초록이 있는 논문만 셉니다.' : '막대는 연도별 논문 수입니다. ICLR은 제출 논문 전체, 나머지는 채택된 본회의 논문입니다.'),
    d.fields.map((f) => h('div', { class: 'field' }, h('h3', {}, f.field), h('div', { class: 'cards' }, f.venues.map((v) => h('article', { class: 'card' },
        h('div', { class: 'cardtop' }, h('a', { class: 'cardname', href: `#trends/${v.edition.id}` }, v.venue, h('span', {}, String(v.edition.year))), bars(v.years, v.edition.id, (id) => go(id))),
        h('p', { class: 'muted small num' }, `${n(v.edition.total)}편`, v.previous ? ` · ${v.previous.year}년의 ${(v.edition.total / v.previous.total).toFixed(1)}배` : ''),
        v.top.length ? h('ul', { class: 'tops' }, v.top.map((t) => h('li', {}, h('button', { class: 'link', type: 'button', onclick: () => openTopic(t.topic, false, v.edition.id) }, t.label), h('span', { class: 'num' }, t.fresh ? '신규' : times(t.ratio)))))
          : h('p', { class: 'muted small' }, v.previous ? '뚜렷하게 커진 주제가 없습니다.' : v.edition.titlesOnly ? '아직 제목만 공개되어 비교하지 않았습니다.' : '비교할 이전 대회가 없습니다.')))))),
  ];
  if (on === 'talk') { const c = await api('community'); return [...head, c.papers.length ? split(h('p', { class: 'foot' }, `최근 30일 Hugging Face Daily Papers ${n(c.total)}편 중 추천이 많은 순서입니다.`), c.papers.map((p, i) => paperRow(p, { rank: i + 1, hide: false, tag: p.issue, ...lineOf(p) }))) : empty('아직 받은 논문이 없습니다', '다음 수집 때 채워집니다.')]; }
  return [...head, stories(d.stories, h('p', { class: 'foot' }, '제목과 초록에서 비중이 뚜렷하게 커진 주제입니다. 해설은 AI가 대표 논문 초록을 읽고 쓴 것이라 틀릴 수 있으니 번호로 달린 근거 논문을 함께 보세요.'))];
}

async function viewEdition(id) {
  const d = await api('trends?' + qs({ edition: id }));
  if (d.empty) return EMPTY();
  if (ui.edition !== id) { ui.edition = id; ui.all = false; }
  const { edition: ed, previous: prev } = d, m = METRIC[ed.metric];
  const label = `${ed.venue} ${ed.year}`;
  const journal = isJournal(id), venues = [...new Set(state.editions.filter((e) => isJournal(e.id) === journal).map((e) => e.venue))], mine = state.editions.filter((e) => e.venue === ed.venue).sort((a, b) => b.year - a.year);
  const select = h('select', { 'aria-label': '학회 선택', onchange: (e) => { const l = state.editions.filter((x) => x.venue === e.target.value); go((l.find((x) => x.year === ed.year) ?? l[0]).id); } }, venues.map((v) => h('option', { value: v, selected: v === ed.venue }, v)));
  const span = prev ? `${prev.year} → ${ed.year}` : '';
  const parts = {}, put = (k, el) => (parts[k] ??= []).push(el);
  const path = (tab) => `trends/${id}${tab ? `/${tab}` : ''}`;
  const tabs = [['rising', '커지는 주제'], ['fresh', '새로 등장'], ['falling', '줄어드는 주제']];
  put('change', h('section', {}, h('div', { class: 'head' }, h('div', {}, h('h2', {}, '늘어난 주제와 줄어든 주제'), h('p', { class: 'muted small' }, '제목이나 초록에 그 말이 나온 논문의 비중입니다. 글쓰기 유행도 조금 섞입니다. 주제를 누르면 해설과 대표 논문이 나옵니다.')),
    h('div', { class: 'seg' }, tabs.map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(ui.list === k), onclick: () => { ui.list = k; ui.all = false; render(); } }, t)))),
    prev ? h('div', {}, h('div', { style: 'margin-bottom:8px' }, h('span', { class: 'key', style: '--c:var(--muted-mark)' }, `${prev.year}년`), h('span', { class: 'key', style: '--c:var(--hot)' }, `${ed.year}년`)), h('div', { class: 'panel' }, topicTable(d)))
      : h('div', { class: 'panel' }, h('p', { class: 'empty' }, ed.titlesOnly ? '아직 제목만 공개되어 있어 다른 해와 비교하지 않았습니다. 초록이 올라오면 자동으로 채워집니다.' : '비교할 이전 연도 데이터가 없습니다.'))));
  if (d.timeline.length > 1) put('history', h('section', {}, h('div', { class: 'head' }, h('div', {}, h('h2', {}, `${ed.venue}에서 해마다 커진 주제`), h('p', { class: 'muted small' }, '해마다 직전 대회보다 가장 뚜렷하게 커진 주제입니다.'))),
    h('div', { class: 'panel scroll' }, h('ol', { class: 'timeline' }, [...d.timeline].reverse().map((y) => h('li', { class: y.id === ed.id ? 'on' : '' }, h('a', { href: `#trends/${y.id}` }, String(y.year)),
      y.top.length ? y.top.map((t) => h('button', { class: 'link', type: 'button', onclick: () => openTopic(t.topic, false, y.id) }, t.label)) : h('span', { class: 'muted small' }, '뚜렷한 변화 없음')))))));
  if (d.map.length) put('values', h('section', {}, h('div', { class: 'head' }, h('div', {}, h('h2', {}, ed.metric === 'review' ? '증가율과 리뷰 평가' : '증가율과 인용'), h('p', { class: 'muted small' }, `오른쪽일수록 ${prev.year}년보다 비중이 늘어난 주제, 위쪽일수록 ${ed.metric === 'review' ? '리뷰 점수가 높은' : '인용이 많은'} 주제입니다. 원이 클수록 논문이 많습니다.`))),
    h('div', { class: 'panel chart scroll' }, h('div', { style: 'min-width:720px' }, scatter(d.map, { open: (t) => openTopic(t), avg: m.avg, base: prev.year })))));

  const signed = (v) => (v == null ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`);
  const values = [];
  if (d.criteria.length) {
    const last = d.criteria.at(-1), crit = [['soundness', '타당성 (Soundness)'], ['contribution', ed.venue === 'ICLR' && last.year >= 2027 ? '기여·정보성 (2027부터 Informativeness)' : '기여 (Contribution)'], ['presentation', '표현 (Presentation)']];
    values.push(h('div', {}, h('div', { class: 'panel scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '세부 점수'), d.criteria.map((c) => h('th', { class: 'r' }, c.year)))),
      h('tbody', {}, crit.map(([k, t]) => h('tr', {}, h('td', {}, t), d.criteria.map((c) => h('td', { class: 'r' }, c[k] == null ? '–' : c[k].toFixed(2)))))))),
      h('p', { class: 'muted small', style: 'margin-top:8px' }, '총점과의 상관계수입니다. 1에 가까울수록 그 항목이 총점과 함께 움직입니다. 점수 척도가 해마다 바뀌기도 하니 연도끼리보다 같은 해 안에서 비교하세요.')));
  }
  const gaps = d.signals.some((x) => x.gap != null);
  if (d.signals.length && !ed.titlesOnly && !journal) values.unshift(h('div', {}, h('div', { class: 'panel scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, '초록에서 강조하는 것'), h('th', { class: 'r' }, span || '비중'), gaps ? h('th', { class: 'r' }, ed.metric === 'review' ? '평가 차이' : '인용 차이') : null)),
    h('tbody', {}, [...d.signals].sort((a, b) => (gaps ? (b.gap ?? 0) - (a.gap ?? 0) : b.share - a.share)).map((x) => h('tr', {}, h('td', {}, x.label), h('td', { class: 'r' }, `${x.was == null ? '' : percent(x.was) + ' → '}${percent(x.share)}`),
      gaps ? h('td', { class: 'r ' + (x.gap > 1.5 ? 'up' : x.gap < -1.5 ? 'down' : '') }, signed(x.gap)) : null))))),
    gaps && h('p', { class: 'muted small', style: 'margin-top:8px' }, `이 내용이 초록에 있는 논문과 없는 논문의 ${m.avg} 차이입니다. 함께 나타나는 경향일 뿐, 이렇게 쓰면 ${m.unit === '리뷰' ? '점수가' : '인용이'} 오른다는 뜻은 아닙니다.`)));
  if (values.length) put('values', h('section', {}, h('div', { class: 'head' }, h('h2', {}, ed.metric === 'review' ? '높게 평가된 요소' : '초록에서 내세우는 것')), h('div', { class: values.length > 1 ? 'cols' : '' }, values)));

  if (d.areas.length) put('history', h('section', {}, h('div', { class: 'head' }, h('h2', {}, journal ? '저널별 논문 수' : '분야별 규모와 평가')), h('div', { class: 'panel scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, journal ? '저널' : '분야 (저자가 고른 대표 분야)'), h('th', { class: 'r' }, '논문 수'), h('th', { class: 'r' }, `${span} 비중`), ed.rated && !journal ? h('th', { class: 'r' }, '평균 백분위') : null, d.decided && ed.scope === 'submitted' ? h('th', { class: 'r' }, '채택률') : null)),
    h('tbody', {}, d.areas.slice(0, 22).map((a) => h('tr', {}, h('td', {}, a.area), h('td', { class: 'r' }, n(a.n)), h('td', { class: 'r' }, `${a.was == null ? '' : percent(a.was) + ' → '}${percent(a.share)}`),
      ed.rated && !journal ? h('td', { class: 'r' }, a.pct == null ? '–' : a.pct.toFixed(0)) : null, d.decided && ed.scope === 'submitted' ? h('td', { class: 'r' }, percent(a.accept)) : null)))))));
  const on = parts[at(2)] ? at(2) : '';
  return [
    h('a', { class: 'back', href: journal ? '#trends/neuro' : '#trends' }, '← 전체 트렌드'),
    page(label, [`${{ submitted: '제출', accepted: '채택' }[ed.scope] ?? '발표된'} 논문 ${n(ed.total)}편`, prev ? `${prev.year}년(${n(prev.total)}편)의 ${(ed.total / prev.total).toFixed(1)}배` : null, journal && ed.year === new Date().getFullYear() ? '올해는 지금까지 나온 논문' : null, ed.scope === 'submitted' && ed.year >= new Date().getFullYear() && !d.decided ? '아직 심사 중이라 점수는 바뀔 수 있음' : null, d.small && prev ? '논문이 적은 학회라 증감은 참고용' : null].filter(Boolean).join(' · '),
      select, yearPick(mine.map((e) => [e.id, `${e.year}년`]), id)),
    subs([[path(), '커지는 주제', d.stories.length], [path('change'), '늘고 준 주제'], ...(parts.values ? [[path('values'), ed.metric === 'review' ? '평가' : '반응']] : []), ...(parts.history ? [[path('history'), '연도·분야별']] : [])], path(on)),
    ...(on ? parts[on] : [stories(d.stories, d.stories.filter((x) => !x.brief).length > 1 && h('p', { class: 'foot' }, askBrief(d.stories.filter((x) => !x.brief).map((x) => x.topic), ed.id, '이 화면의 주제 모두 해설 쓰기')))]),
  ];
}

// ── 논문 분석 ──
const goAnalysis = (key) => { if (drawer.open) drawer.close(); location.hash = `analysis/${encodeURIComponent(key)}`; };
const KIND = { method: '새 방법', resource: '새 데이터·도구', finding: '새로 알아낸 것', theory: '이론·분석' };
const NOVEL = { open: '앞선 논문 없음', partial: '1~10편', known: '11편 이상', unknown: '세지 못함' };
const crowd = (c) => (c.together == null ? '세지 못함' : c.together ? `함께 다룬 앞선 논문 ${n(c.together)}편` : '함께 다룬 앞선 논문 없음');
const level = (level, text) => h('span', { class: `dot lv-${level}` }, text);
/** 옮긴 문장과 원문을 함께. 옮기지 못했으면 원문만 */
const said = (x, where) => h('div', { class: 'said' }, x.text && h('p', {}, x.text), h('p', { class: x.text ? 'orig' : '', lang: 'en' }, x.quote), where && h('p', { class: 'where' }, where));
const startAnalysis = (key, text, cls) => h('button', { type: 'button', class: cls ?? '', onclick: guard(async (e) => { e.target.disabled = true; await api('analyze', { key }); await refreshState(); if (location.hash === `#analysis/${encodeURIComponent(key)}`) await render(); else goAnalysis(key); poll(); }) }, text);
const age = (p) => (p.months <= 3 ? '비슷한 시기' : p.months < 12 ? `${p.months}개월 먼저` : `약 ${Math.round(p.months / 12)}년 먼저`);
const venueOf = (id) => (id === 'arxiv' ? 'arXiv' : name(id));
async function viewAnalysis() {
  const key = at(1);
  return key && key !== 'all' ? analysisPage(key) : analysisHome(key === 'all');
}
/** 주소나 제목으로 논문을 찾아 분석하는 칸. 홈과 논문 분석에서 함께 쓴다 */
function analysisForm() {
  const find = h('input', { placeholder: 'arXiv 주소나 영어 제목', 'aria-label': '분석할 논문의 arXiv 주소나 영어 제목', required: true }), go = h('button', { class: 'primary' }, '분석하기');
  return h('form', { class: 'find', onsubmit: guard(async (e) => { e.preventDefault(); go.disabled = true; go.textContent = '찾는 중…'; try { const r = await api('analyze', { find: find.value }); await refreshState(); goAnalysis(r.key); poll(); } finally { go.disabled = false; go.textContent = '분석하기'; } }) }, find, go);
}
async function analysisHome(all) {
  if (ui.akw && !state.keywords.includes(ui.akw)) ui.akw = null;
  const d = await api('analyses?' + qs({ kw: all ? ui.akw : null })), x = d.synthesis;
  const chip = (w, text) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String((ui.akw ?? null) === w), onclick: () => { ui.akw = w; render(); } }, text);
  const status = (a) => (a.state === 'failed' ? `분석하지 못했습니다. ${a.error}` : a.step ?? '순서를 기다리는 중');
  const head = [
    page('논문 분석', '기여마다 실험 근거와 가장 가까운 앞선 연구를 찾아 원문과 함께 보여줍니다.'),
    analysisForm(),
    d.list.length > 0 && subs([['analysis', '분석한 논문', d.list.length], ['analysis/all', '모아 보기']], all ? 'analysis/all' : 'analysis'),
  ];
  if (all) return [...head, state.keywords.length > 0 && h('div', { class: 'chips' }, chip(null, '전체'), state.keywords.map((w) => chip(w, w))),
    !x.papers ? h('p', { class: 'none' }, '이 키워드로 분석한 논문이 아직 없습니다.') : [
      x.kinds.map((k) => cluster(k.label, `${k.items.length}개`, h('ul', { class: 'brieflist' }, k.items.map((i) => h('li', {}, i.text ?? i.quote, h('span', {}, h('button', { class: 'link', type: 'button', lang: 'en', onclick: () => goAnalysis(i.paper) }, i.title))))))),
      x.roots.length > 0 && cluster('함께 인용한 연구', '저장된 논문에서 찾은 것만', h('ul', { class: 'brieflist' }, x.roots.map((r) => h('li', {}, h('button', { class: 'link', type: 'button', lang: 'en', onclick: () => openPaper(r.key) }, r.title), h('span', { class: 'num' }, `${venueOf(r.edition)} · ${r.by.length}편이 인용`))))),
      h('p', { class: 'foot' }, `분석한 논문 ${x.papers}편의 기여를 종류별로 묶고, 함께 인용한 연구를 셌습니다.`)]].flat();
  return [...head,
    d.list.length > 0 && h('div', { class: 'acards' }, d.list.map((a) => h('article', { class: 'acard' }, h('h2', {}, h('button', { class: 'open-it', type: 'button', lang: 'en', onclick: () => goAnalysis(a.key) }, a.title)),
      a.state === 'done' ? h('ul', { class: 'mini-claims' }, a.contributions.map((c) => h('li', {}, h('span', { class: 'kind' }, KIND[c.kind]), h('p', {}, c.text), level(c.novelty, crowd(c))))) : h('p', { class: 'muted small' }, status(a)),
      a.uncited > 0 && a.state === 'done' && h('p', { class: 'small muted' }, `저자가 인용하지 않은 가까운 연구 ${a.uncited}편`)))),
    d.list.length > 0 && h('p', { class: 'foot' }, '동그라미는 기여의 핵심 용어를 모두 함께 다룬 앞선 논문이 얼마나 있는지입니다. 빈 원은 없음, 반쪽은 조금, 채운 원은 많음입니다.'),
    d.suggest.length > 0 && h('section', {}, heading('분석해 볼 논문', '내 키워드에서 먼저 읽을 논문입니다. 한 편에 1분쯤 걸립니다.'), h('ul', { class: 'rows' }, d.suggest.map((p) => h('li', {}, h('div', {}, h('button', { class: 'open-it', type: 'button', lang: 'en', onclick: () => openPaper(p.key) }, p.title), h('p', { class: 'muted small num' }, [p.published, p.why[0]].filter(Boolean).join(' · '))), startAnalysis(p.key, '분석하기'))))),
  ];
}
async function analysisPage(key) {
  const d = await api('analysis?' + qs({ key })), a = d.analysis, busy = d.state === 'queued' || d.state === 'running', link = d.paper.arxiv ? `https://arxiv.org/abs/${d.paper.arxiv}` : d.paper.url;
  const paperLink = (p) => h('button', { class: 'link', type: 'button', onclick: () => openPaper(p.key) }, p.title);
  const cites = (p) => (p.cited === null ? null : p.cited ? '저자가 인용함' : h('b', { class: 'uncited' }, '저자가 인용하지 않음'));
  const prior = (p) => h('article', { class: 'prior' }, h('h3', {}, paperLink(p)), h('p', { class: 'muted small num' }, `${venueOf(p.edition)} · ${age(p)}`, p.cited !== null && [' · ', cites(p)]), said(p), p.said && h('p', { class: 'small' }, h('b', {}, '저자의 언급 '), h('span', { class: 'orig', lang: 'en' }, p.said)));
  const near = (c) => (c.nearest ?? []).map((k) => a.prior.find((p) => p.key === k)).filter(Boolean), rest = a?.others ?? [], missed = a?.prior.filter((p) => p.cited === false) ?? [];
  const count = (c) => h('dl', { class: 'counts num' }, c.terms.map((t) => [h('dt', { lang: 'en' }, t.term), h('dd', {}, `${n(t.n)}편`)]), c.together != null && [h('dt', {}, h('b', {}, '모두 함께')), h('dd', {}, h('b', {}, `${n(c.together)}편`))]);
  const jump = (id, text) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); $(id).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } }, text);
  const proof = (c) => (a.basis === '초록' ? '본문 없음' : c.evidence ? '실험 근거 있음' : c.evidence === null ? '실험 근거 못 찾음' : '근거 찾는 중');
  return [
    h('a', { class: 'back', href: '#analysis' }, '← 논문 분석'),
    h('header', { class: 'paperhead' }, h('h1', { lang: 'en' }, d.title), meta(d.paper), h('div', { class: 'row acts' }, h('button', { type: 'button', onclick: () => openPaper(key) }, '요약 보기'), link && h('a', { class: 'button', href: link, target: '_blank', rel: 'noopener noreferrer' }, '원문', ico('out')), a && !busy && startAnalysis(key, '다시 분석'), !a && !busy && startAnalysis(key, d.state === 'failed' ? '다시 분석' : '분석하기', 'primary'))),
    d.state === 'failed' && h('p', { class: 'note' }, `${a ? '분석이 끝까지 가지 못했습니다' : '분석하지 못했습니다'}. ${d.error}`),
    busy && h('p', { class: 'working', role: 'status' }, d.step ? `${d.step}…` : '앞선 작업이 끝나면 시작합니다.', ' 찾은 것부터 아래에 채워집니다.'),
    a?.contributions.length > 0 && h('div', { class: 'report' },
      h('nav', { class: 'outline', 'aria-label': '이 분석의 차례' }, h('h2', {}, '한눈에'),
        h('ol', {}, a.contributions.map((c, i) => h('li', {}, jump(`c${i}`, c.text ?? c.quote), h('span', { class: 'small muted' }, proof(c)), c.terms ? level(c.novelty, crowd(c)) : h('span', { class: 'small muted' }, '앞선 논문 세는 중')))),
        missed.length > 0 && !busy && h('p', { class: 'small callout' }, h('b', {}, `인용하지 않은 가까운 연구 ${missed.length}편`), '비슷한 시기에 나와 서로 몰랐을 수도 있습니다. 새로움을 판단할 때 먼저 견줘 보세요.'),
        h('ul', {}, a.contrast.length > 0 && h('li', {}, jump('diff', '저자가 말하는 차이')), a.limits.length > 0 && h('li', {}, jump('limits', '저자가 밝힌 한계')), rest.length > 0 && !busy && h('li', {}, jump('rest', '함께 볼 앞선 연구')))),
      h('div', { class: 'claims' },
        a.contributions.map((c, i) => h('section', { class: 'contribution', id: `c${i}` }, h('p', { class: 'kind' }, `기여 ${i + 1} · ${KIND[c.kind]}`), h('div', { class: 'claim' }, said(c, c.section)),
          cluster('실험 근거', null, c.evidence ? said(c.evidence, c.evidence.section) : h('p', { class: 'muted' }, a.basis === '초록' ? '본문을 구하지 못해 초록만 읽었습니다.' : c.evidence === null ? '본문에서 이 기여를 바로 뒷받침하는 결과 문장을 찾지 못했습니다. 표나 그림에만 있을 수도 있습니다.' : '찾는 중입니다.')),
          c.terms?.length > 0 && cluster('핵심 용어', '제목·초록에서 다룬 앞선 논문 수', count(c)),
          cluster('가장 가까운 앞선 연구', null, near(c).length ? near(c).map(prior) : h('p', { class: 'muted' }, busy ? '찾는 중입니다.' : '저장된 논문에서 찾지 못했습니다.')))),
        a.contrast.length > 0 && h('section', { id: 'diff', class: 'contribution' }, h('h2', {}, '저자가 말하는 차이'), a.contrast.map((x) => said(x, x.section))),
        a.limits.length > 0 && h('section', { id: 'limits', class: 'contribution' }, h('h2', {}, '저자가 밝힌 한계'), a.limits.map((x) => said(x, x.section))),
        rest.length > 0 && !busy && h('section', { id: 'rest', class: 'contribution' }, h('h2', {}, '함께 볼 앞선 연구'), h('ul', { class: 'brieflist' }, rest.map((p) => h('li', {}, paperLink(p), h('span', { class: 'num' }, `${venueOf(p.edition)} · ${age(p)}${p.cited ? ' · 저자가 인용함' : ''}`))))),
        a && !busy && h('p', { class: 'foot' }, `${d.model}이 ${a.basis}에서 문장을 고르고 한국어로 옮겼습니다. 논문 수는 저장된 논문의 제목과 초록에서 센 것입니다. 같은 뜻을 다른 말로 쓴 논문은 세지 못하므로 "없음"이 새롭다는 확인은 아닙니다. 가까운 연구의 원문을 읽고 판단하세요.`),
      )),
  ];
}

// ── 서재 ──
async function viewLibrary() {
  const on = ['notes', 'check', 'gaps'].includes(at(1)) ? at(1) : '', [lib, m] = await Promise.all([api('library'), on === 'gaps' ? api('matrix?' + qs({ edition: ui.edition })) : {}]);
  for (const k of ui.picked) if (!lib.papers.some((p) => p.key === k)) ui.picked.delete(k);
  const head = [page('서재', '담아둔 논문을 엮어 연구 아이디어로 키우는 곳'), subs([['library', '담아둔 논문', lib.papers.length], ['library/notes', '아이디어 노트', lib.ideas.length], ['library/check', '아이디어 점검'], ['library/gaps', '키워드 빈틈']], on ? `library/${on}` : 'library')];
  if (on === 'check') return [...head, checkPanel()];
  if (on === 'notes') return [...head, ...libraryNotes(lib)];
  if (on === 'gaps') return [...head, ...libraryGaps(m)];
  if (!lib.papers.length) return [...head, empty('담아둔 논문이 없습니다', '논문 옆의 책갈피를 누르면 여기에 모입니다. 두 편부터 나란히 비교하거나 서로 엮은 아이디어를 받을 수 있습니다.', h('a', { class: 'button primary', href: '#radar' }, '먼저 읽을 논문 보기'))];
  const notes = h('input', { placeholder: '원하는 방향 (선택, 예: 소량 데이터에서도 되는 방법)', 'aria-label': '원하는 방향', style: 'flex:1;min-width:220px' });
  const result = h('div');
  const table = h('button', { type: 'button', disabled: ui.picked.size < 2, onclick: () => openCompare(lib.papers.filter((p) => ui.picked.has(p.key))) }, '비교표');
  const go = h('button', { class: 'primary', type: 'button', disabled: ui.picked.size < 2 }, '아이디어 엮기');
  go.onclick = guard(async () => {
    go.disabled = true; go.textContent = '아이디어를 엮는 중…';
    const keys = [...ui.picked];
    try {
      const { data, model } = await api('ideate', { keys, notes: notes.value });
      result.replaceChildren(h('div', { style: 'margin-top:14px' }, h('p', {}, h('b', {}, '공통으로 남은 빈틈 '), data.common_gap), h('p', { class: 'muted small', style: 'margin:6px 0 10px' }, `${model}의 제안입니다. 선행 연구가 있는지 직접 확인하세요. [번호]는 고른 순서입니다.`),
        data.ideas.map((i) => {
          const text = `잇는 지점: ${i.combines}\n가설: ${i.hypothesis}\n실험: ${i.experiment}\n위험: ${i.risk}`;
          return h('div', { class: 'idea' }, h('h3', {}, i.title), h('dl', {}, [['잇는 지점', i.combines], ['가설', i.hypothesis], ['실험', i.experiment], ['위험', i.risk]].map(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])), keepIdea(i.title, text, keys));
        })));
    } finally { go.disabled = ui.picked.size < 2; go.textContent = '아이디어 엮기'; }
  });
  const count = h('b', { class: 'num' }), bar = h('div', { class: 'pickbar' }, h('div', { class: 'row' }, count, table, go), notes);
  const sync = () => { count.textContent = ui.picked.size ? `${ui.picked.size}편 고름` : '비교할 논문을 2~6편 고르세요'; table.disabled = go.disabled = ui.picked.size < 2; notes.hidden = ui.picked.size < 2; };
  sync();
  return [...head, split(lib.papers.length > 1 && bar, result, lib.papers.map((p) => { const el = paperRow(p); el.prepend(h('input', { type: 'checkbox', 'aria-label': `${p.title} 고르기`, checked: ui.picked.has(p.key), onchange: (e) => {
    if (e.target.checked && ui.picked.size >= 6) { e.target.checked = false; return toast('6편까지 고를 수 있습니다.'); }
    if (e.target.checked) ui.picked.add(p.key); else ui.picked.delete(p.key); sync(); } })); return el; }))];
}
function libraryNotes(lib) {
  const title = h('input', { placeholder: '새 아이디어', 'aria-label': '새 아이디어 제목', required: true }), body = h('textarea', { placeholder: '메모', 'aria-label': '새 아이디어 메모' });
  return [h('form', { class: 'newnote', onsubmit: guard(async (e) => { e.preventDefault(); await api('ideas', { title: title.value, body: body.value }); await refreshState(); render(); }) }, title, body, h('div', {}, h('button', { class: 'primary' }, '노트에 추가'))),
    lib.ideas.length ? h('div', { class: 'ideas' }, lib.ideas.map((i) => ideaNote(i))) : h('p', { class: 'none' }, '브리핑이나 논문 요약에서 "아이디어 노트에 저장"을 눌러도 여기에 모입니다.')];
}
function libraryGaps(m) {
  if (!m.rows?.length) return [empty('볼 키워드가 없습니다', '내 키워드를 추가하면 지금 뜨는 주제와 얼마나 함께 다뤄졌는지 보여줍니다.', h('a', { class: 'button primary', href: '#radar' }, '키워드 추가하기'))];
  const gap = (c) => c.expected >= 2 && c.n <= c.expected / 2;
  return [heading('내 키워드와 뜨는 주제가 만나는 곳', `${m.edition.venue} ${m.edition.year}에서 둘을 함께 다룬 논문 수`, pickEdition(m.edition.id)),
    !m.cols.length ? h('p', { class: 'none' }, '이 대회에는 뚜렷하게 커진 주제가 없습니다. 다른 학회나 연도를 골라 보세요.') : [h('div', { class: 'panel scroll' }, h('table', { class: 'matrix' }, h('thead', {}, h('tr', {}, h('th', {}, '뜨는 주제'), m.rows.map((r) => h('th', { class: 'r' }, r.word, h('span', {}, `${n(r.n)}편`))))),
      h('tbody', {}, m.cols.map((col, i) => h('tr', {}, h('th', { scope: 'row', lang: 'en' }, col.label), m.rows.map((r) => { const c = r.cells[i]; return h('td', { class: 'r' }, h('button', { class: 'cell' + (gap(c) ? ' gap' : c.n ? '' : ' zero'), type: 'button', disabled: !c.n, 'aria-label': `${r.word}와 ${col.label}: ${c.n}편`, onclick: () => openCrossing(r.word, col, m.edition) }, String(c.n))); })))))),
      h('p', { class: 'foot' }, h('span', { class: 'cell gap' }, '0'), ' 주제 규모로 기대되는 편수의 절반도 안 되는 조합입니다. 빈틈일 수도 있고, 원래 잘 맞지 않는 조합일 수도 있습니다.')]].flat();
}
function ideaNote(i) {
  const t = h('input', { value: i.title, 'aria-label': '제목', style: 'width:100%;font-weight:600' }), b = h('textarea', { 'aria-label': '메모', rows: String(Math.min(14, i.body.split('\n').length + 2)) });
  b.value = i.body;
  const save = guard(() => api('ideas', { id: i.id, title: t.value, body: b.value }));
  t.onchange = b.onchange = save;
  const del = h('button', { type: 'button' }, '삭제');
  del.onclick = guard(async () => {
    if (del.textContent === '삭제') { del.textContent = '정말 삭제'; setTimeout(() => { del.textContent = '삭제'; }, 4000); return; }
    await api('ideas', { id: i.id, remove: i.id }); await refreshState(); render();
  });
  return h('div', { class: 'idea' }, t, b, h('div', { class: 'row small muted' }, i.created.slice(0, 10), i.papers.map((k, x) => h('button', { class: 'link', type: 'button', onclick: () => openPaper(k) }, `참고 논문 ${x + 1}`)), h('span', { style: 'margin-left:auto' }), h('button', { type: 'button', onclick: () => { ui.idea = `${t.value}\n${b.value}`.trim(); render().then(() => { scrollTo(0, 0); $('check').focus(); }); } }, '점검하기'), del));
}
/** 떠올린 생각을 기존 논문과 견준다 */
function checkPanel() {
  const box = h('textarea', { id: 'check', 'aria-label': '점검할 아이디어', placeholder: '예: EEG foundation model을 imagined speech에 적은 데이터로 맞추면서, 피험자마다 다른 채널 배치를 latent reasoning으로 보정한다' });
  box.value = ui.idea ?? ''; box.oninput = () => { ui.idea = box.value; };
  const out = h('div'), run = h('button', { class: 'primary', type: 'button' }, '비슷한 연구 찾기');
  const show = (r) => out.replaceChildren(h('div', { class: 'checked' },
    r.closest.length ? r.closest.map((c) => { const p = r.papers.find((x) => x.key === c.key); return h('article', {}, h('h3', {}, h('button', { class: 'link', type: 'button', onclick: () => openPaper(p.key) }, p.title)), meta(p), h('dl', {}, h('dt', {}, '겹치는 점'), h('dd', {}, c.same), h('dt', {}, '다른 점'), h('dd', {}, c.different))); }) : h('p', {}, '가까운 논문을 찾지 못했습니다. 조금 더 구체적으로 적어 보세요.'),
    r.gap && h('p', {}, h('b', {}, '파고들 지점 '), r.gap), r.next?.length > 0 && h('div', {}, h('b', {}, '먼저 확인할 것'), h('ul', {}, r.next.map((x) => h('li', {}, x)))),
    h('p', { class: 'muted small' }, `저장된 논문 ${n(r.searched)}편에서 찾은 검색어: ${r.queries.join(', ')}. 초록만 견준 결과이고 저장되지 않은 논문도 있으니, 새로운 연구라는 확인은 아닙니다.`),
    r.gap && keepIdea((ui.idea ?? '').split('\n')[0].slice(0, 80) || '점검한 아이디어', `${ui.idea}\n\n파고들 지점: ${r.gap}\n먼저 확인할 것:\n${r.next.map((x) => `- ${x}`).join('\n')}`, r.closest.map((c) => c.key))));
  if (ui.checked) show(ui.checked);
  run.onclick = guard(async () => {
    if (!box.value.trim()) return toast('아이디어를 적어 주세요.');
    run.disabled = true; run.textContent = '가까운 논문을 찾아 견주는 중…';
    try { ui.checked = await api('check', { idea: box.value }); show(ui.checked); } finally { run.disabled = false; run.textContent = '비슷한 연구 찾기'; }
  });
  return h('div', { class: 'check' }, h('label', { for: 'check' }, '떠오른 생각을 적으면 가장 가까운 논문을 찾아 겹치는 점과 다른 점을 알려줍니다. 한국어로 적어도 됩니다.'), box, h('div', { class: 'row', style: 'margin-top:10px' }, run), out);
}
const openCompare = (papers) => openDrawer(async function load() {
  const now = await Promise.all(papers.map((p) => api('paper?' + qs({ key: p.key })))), todo = now.filter((p) => !p.summary && !BUSY[p.summaryState]);
  const list = (x) => (x?.length ? h('ul', {}, x.map((t) => h('li', {}, t))) : '–');
  const rows = [['푸는 문제', (s) => s.problem], ['핵심 아이디어', (s) => s.key_idea], ['방법', (s) => list(s.method)], ['결과', (s) => list(s.results)], ['밝힌 한계', (s) => list(s.limitations)]];
  return [h('div', {}, h('h1', {}, `논문 ${now.length}편 비교`), todo.length > 0 && h('div', { class: 'row', style: 'margin-top:10px' }, h('span', { class: 'muted' }, `${todo.length}편은 아직 요약이 없습니다.`), h('button', { type: 'button', onclick: guard(async () => { for (const p of todo) await api('summarize', { key: p.key }); await showDrawer(load, false); poll(); }) }, '모두 요약하기'))),
    h('div', { class: 'panel scroll' }, h('table', { class: 'compare' }, h('thead', {}, h('tr', {}, h('th', {}, ''), now.map((p) => h('th', {}, h('button', { class: 'link', type: 'button', onclick: () => openPaper(p.key) }, p.title))))),
      h('tbody', {}, rows.map(([t, f]) => h('tr', {}, h('th', { scope: 'row' }, t), now.map((p) => h('td', {}, p.summary ? f(p.summary) : BUSY[p.summaryState] ?? '–')))))))];
});
function keepIdea(title, body, papers) {
  const b = h('button', { type: 'button' }, '아이디어 노트에 저장');
  b.onclick = guard(async () => { await api('ideas', { title, body, papers }); b.textContent = '저장했습니다'; b.disabled = true; refreshState(); });
  return h('div', { class: 'row', style: 'margin-top:4px' }, b);
}


// ── 상세 서랍 ──
let stack = [];
async function showDrawer(load, push = true) {
  if (push) stack.push(load);
  if (!drawer.open) drawer.showModal();
  if (push) drawer.replaceChildren(h('div', { class: 'dbody' }, h('p', { class: 'muted' }, '불러오는 중…')));
  const body = await load(() => showDrawer(load, false));
  if (stack.at(-1) !== load) return;
  const top = drawer.scrollTop;
  drawer.replaceChildren(h('div', { class: 'dbar' }, stack.length > 1 ? h('button', { type: 'button', onclick: () => { stack.pop(); showDrawer(stack.at(-1), false); } }, '← 뒤로') : h('span'), h('button', { type: 'button', onclick: () => drawer.close() }, '닫기')), h('div', { class: 'dbody' }, body.filter(Boolean)));
  drawer.scrollTop = push ? 0 : top;
}
drawer.addEventListener('close', () => { stack = []; ['tip', 'toast'].forEach((i) => document.body.append($(i))); $('tip').hidden = true; if (!location.hash.startsWith('#library/check')) render(); });
drawer.addEventListener('click', (e) => { if (e.target === drawer) drawer.close(); });
const openDrawer = guard((load) => showDrawer(load));
const block = (title, ...kids) => h('div', {}, h('h2', {}, title), ...kids);
const paperLoad = (key, extra) => async (again) => {
  const p = await api('paper?' + qs({ key })), x = p.summary, busy = BUSY[p.summaryState];
  const run = h('button', { type: 'button', class: x || busy ? '' : 'primary', disabled: !!busy, onclick: guard(async () => { await api('summarize', { key }); await again(); poll(); }) }, busy ?? (x ? '다시 요약' : '요약하기'));
  const note = h('textarea', { placeholder: '내 메모', 'aria-label': '내 메모' });
  note.value = p.note ?? '';
  note.onchange = guard(async () => { await api('save', { key, note: note.value }); refreshState(); toast('메모를 저장했습니다. 논문도 서재에 담았습니다.'); });
  const link = (u, t) => u && h('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, t);
  const flagged = (t, i) => [t, x.unverified?.[i]?.length ? [' ', h('mark', {}, `원문에서 못 찾은 수치: ${x.unverified[i].join(', ')}`)] : null];
  const list = (tag, items) => h(tag, {}, items.map((c) => h('li', {}, c)));
  const keep = saveIcon(p);
  return [
    h('div', {}, h('h1', { lang: 'en' }, p.title), p.authors && h('p', { class: 'muted small clamp' }, p.authors), meta(p),
      h('div', { class: 'row acts' }, h('button', { type: 'button', class: x ? 'primary' : '', onclick: () => goAnalysis(p.key) }, '기여·새로움 분석'), !x && run, keep, link(p.url, p.edition === 'arxiv' ? 'arXiv' : p.url?.includes('openreview') ? 'OpenReview' : '원문'), p.arxiv && p.edition !== 'arxiv' && link(`https://arxiv.org/abs/${p.arxiv}`, 'arXiv'))),
    p.summaryState === 'failed' && h('p', { class: 'note' }, `요약하지 못했습니다. ${p.summaryError}`),
    extra,
    x && h('p', { class: 'lead' }, flagged(x.one_line, 0)),
    ...(x ? [
      block('푸는 문제', h('p', {}, x.problem)), block('핵심 아이디어', h('p', {}, x.key_idea)), block('기여', list('ol', x.contributions)),
      block('결과', h('ul', {}, x.results.map((c, i) => h('li', {}, flagged(c, i + 1))))), block('방법', list('ol', x.method)),
      block('저자가 밝힌 한계', x.limitations.length ? list('ul', x.limitations) : h('p', { class: 'muted' }, '읽은 부분에는 한계가 적혀 있지 않습니다.')),
      block('이어갈 아이디어', h('p', { class: 'muted small' }, 'AI의 제안입니다. 이미 나온 연구인지 확인이 필요합니다.'), x.ideas.map((i) => h('div', { class: 'idea' }, h('h3', {}, i.title), h('p', {}, i.why), h('p', { class: 'muted' }, `첫 실험: ${i.first_step}`), keepIdea(i.title, `이유: ${i.why}\n첫 실험: ${i.first_step}`, [key])))),
    ] : []),
    x ? h('details', { class: 'more' }, h('summary', {}, '영어 초록'), h('p', { lang: 'en' }, p.abstract || '초록이 없습니다.')) : block('초록', h('p', { lang: 'en' }, p.abstract || '초록이 없습니다.')),
    p.keywords && h('p', { class: 'muted small' }, `저자 키워드: ${p.keywords.split(';').join(', ')}`),
    block('내 메모', note),
    p.similar?.length > 0 && h('details', { class: 'more' }, h('summary', {}, `비슷한 논문 ${p.similar.length}편`), h('ul', { class: 'brieflist' }, p.similar.map((q) => h('li', {}, h('button', { class: 'link', type: 'button', lang: 'en', onclick: () => openPaper(q.key) }, q.title), meta(q))))),
    x && h('p', { class: 'foot' }, `${p.model}이 ${p.basis === '전문' ? '논문 전문을' : p.basis === '본문 일부' ? '본문 일부(각 절 앞부분과 한계 문단)를' : '초록만'} 읽고 정리했습니다. 인용 전에는 원문을 확인하세요. `, h('button', { class: 'link', type: 'button', disabled: !!busy, onclick: () => run.click() }, busy ?? '다시 요약')),
  ];
};
const openPaper = (key) => openDrawer(paperLoad(key));

const openTopic = (topic, near = false, edition = ui.edition) => openDrawer(async function load() {
  const d = await api('topic?' + qs({ q: topic, edition, near: near ? 1 : null }));
  if (d.empty) return [h('p', {}, '아직 학회 데이터가 없습니다.')];
  const label = `${d.edition.venue} ${d.edition.year}`;
  const words = (list) => h('div', { class: 'words' }, list.map((w) => hint(h('button', { class: 'link', type: 'button', onclick: () => openTopic(w.topic, false, d.edition.id) }, w.label), `이 주제 논문 중 비중\n${percent(w.was)} → ${percent(w.share)}`)));
  return [
    h('div', {}, h('h1', {}, d.label), h('p', { class: 'muted' }, `${label}에 ${n(d.n)}편`, d.rate ? `, ${METRIC[d.edition.metric].avg} ${d.rate.pct.toFixed(0)} (50이 보통)` : ''),
      !d.tracked && h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { type: 'button', onclick: guard(async (e) => { await api('keywords', { add: d.label }); e.target.disabled = true; e.target.textContent = '추가했습니다'; await refreshState(); poll(); }) }, '내 키워드에 추가'))),
    d.briefable && briefBody(d.brief, d.topic, d.edition.id, true),
    block(`${d.edition.venue} 연도별 비중`, trendLine(d.series.filter((x) => x.venue === d.edition.venue), d.edition.id)),
    block('다른 학회의 비중', venueYears(d.series, (x) => openTopic(topic, near, x)), h('p', { class: 'muted small', style: 'margin-top:8px' }, '그해 그 학회 논문 중 비중입니다. 진할수록 많이 다뤘고, 빈칸은 대회나 자료가 없는 해입니다.')),
    d.shift && (d.shift.up.length || d.shift.down.length) ? block('연구 방향 변화', h('p', { class: 'muted small' }, `${d.previous.year}년과 비교해 이 주제와 함께 나오는 말입니다.`),
      d.shift.up.length ? h('div', { style: 'margin-top:8px' }, h('b', { class: 'small' }, '더 많이 함께 나옴'), words(d.shift.up)) : null, d.shift.down.length ? h('div', { style: 'margin-top:8px' }, h('b', { class: 'small' }, '덜 나옴'), words(d.shift.down)) : null) : null,
    d.best.length ? block(d.edition.metric === 'review' ? `${label}에서 리뷰 점수가 높은 논문` : `${label}에서 인용이 많은 논문`, h('div', {}, d.best.map((p) => paperRow(p, { hide: false })))) : null,
    d.any.length ? block(`${label} 대표 논문`, h('div', {}, d.any.map((p) => paperRow(p, { hide: false })))) : null,
    d.cited.length ? block(`${label}에서 인용이 많은 논문`, h('div', {}, d.cited.map((p) => paperRow(p, { hide: false })))) : null,
    d.contested.length ? block('리뷰어 의견이 갈린 논문', h('div', {}, d.contested.map((p) => paperRow(p, { hide: false })))) : null,
  ];
});
const openCrossing = (word, col, ed) => openDrawer(async () => {
  const list = await api('crossing?' + qs({ word, topic: col.topic, edition: ed.id }));
  return [h('div', {}, h('h1', {}, `${word} × ${col.label}`), h('p', { class: 'muted' }, `${ed.venue} ${ed.year} 논문 ${list.length}편${list.length === 40 ? ' 이상' : ''}`)), h('div', {}, list.map((p) => paperRow(p, { hide: false })))];
});

$('search').addEventListener('submit', guard(async (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q').trim();
  if (!q) return;
  if (!/[a-z0-9]/i.test(q)) return toast('영어로 검색하세요. 논문 제목과 초록이 영어입니다.');
  openDrawer(async () => {
    const list = await api('search?' + qs({ q }));
    return [h('div', {}, h('h1', {}, `"${q}" 검색`), h('div', { class: 'row', style: 'margin-top:8px' }, h('span', { class: 'muted' }, list.length === 60 ? '관련도가 높은 60편' : `${list.length}편`), h('button', { type: 'button', onclick: () => openTopic(q, true) }, '이 주제의 흐름 보기'))),
      list.length ? h('div', {}, list.map((p) => paperRow(p, { hide: false }))) : h('p', { class: 'muted' }, '맞는 논문이 없습니다. 단어 수를 줄여 보세요.')];
  });
}));

// ── 설정 ──
$('settings').addEventListener('click', guard(async () => {
  await refreshState();
  const { settings: c, ollamaModels: ms } = state;
  const engine = h('select', { name: 'engine' }, h('option', { value: 'ollama', selected: c.engine === 'ollama' }, '이 컴퓨터의 Ollama (무료)'), h('option', { value: 'claude', selected: c.engine === 'claude' }, `Claude API (${state.claudeModel}, 유료)`));
  const model = h('select', { name: 'model' }, ms.length ? ms.map((m) => h('option', { value: m, selected: m === c.ollamaModel }, m)) : h('option', { value: '' }, 'Ollama가 꺼져 있거나 모델이 없습니다'));
  const auto = h('input', { type: 'number', min: '0', max: '30', value: String(c.autoPerSync) });
  modal.replaceChildren(h('form', { onsubmit: guard(async (e) => { e.preventDefault(); await api('settings', { engine: engine.value, ollamaModel: model.value || undefined, autoPerSync: Number(auto.value) }); modal.close(); await refreshState(); toast('설정을 저장했습니다.'); }) },
    h('h1', {}, '설정'),
    h('label', {}, '요약 엔진', engine, h('span', { class: 'muted small' }, 'Ollama는 본문 일부만 읽습니다. Claude는 전문을 읽어 더 정확하지만 API 요금이 듭니다.')),
    !state.claudeReady && h('p', { class: 'note' }, 'Claude를 쓰려면 인증이 필요합니다. paper-pulse 폴더의 .env 파일에 ANTHROPIC_API_KEY를 적거나 ant auth login으로 로그인하세요. 서버를 다시 켜지 않아도 됩니다.'),
    h('label', {}, 'Ollama 모델', model),
    h('label', {}, '수집할 때마다 자동으로 요약할 논문 수', auto, h('span', { class: 'muted small' }, '켜져 있는 동안 6시간마다 수집합니다. Claude를 쓸 때는 요금을 고려해 하루에 이 수까지만 요약합니다. 0이면 자동 요약을 하지 않습니다.')),
    h('p', { class: 'muted small' }, state.sync.last ? `마지막 수집: ${new Date(state.sync.last).toLocaleString('ko-KR')}` : '아직 수집을 마치지 않았습니다.'),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, '저장'), h('button', { type: 'button', onclick: () => modal.close() }, '취소'), h('button', { type: 'button', style: 'margin-left:auto', disabled: state.sync.running, onclick: guard(async () => { await api('sync', {}); modal.close(); poll(); }) }, '지금 수집'))));
  modal.showModal();
}));

// ── 상태와 화면 갱신 ──
async function refreshState() {
  state = await api('state');
  $('saved').textContent = state.counts.saved || '';
  const el = $('status'), { sync, queue } = state;
  const parts = [];
  if (sync.running) parts.push(`논문 수집 중: ${sync.message}`);
  if (state.analyzing) parts.push(`논문 분석 중: ${state.analyzing.step}`);
  if (queue) parts.push(`논문 요약과 해설 ${queue}개를 쓰는 중`);
  const locked = state.settings.engine === 'claude' && !state.claudeReady;
  if (locked) parts.push('Claude 인증이 없어 요약을 멈춰 두었습니다. 설정에서 방법을 확인하세요.');
  if (!parts.length && sync.errors.length) parts.push(`일부 자료를 받지 못했습니다: ${sync.errors.slice(0, 2).join(' / ')}`);
  el.classList.toggle('warn', locked || (!sync.running && !queue && sync.errors.length > 0));
  el.textContent = parts.join(' · ');
}
let polling = false;
const sign = () => JSON.stringify([state.queue, view() === 'analysis' ? state.analyzing : null, state.sync.running, state.editions.map((e) => e.imported)]);
async function poll() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const before = sign();
      await refreshState();
      const changed = before !== sign();
      // 글을 쓰는 중이면 화면을 바꾸지 않는다
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement.value;
      if (changed && !typing) { if (drawer.open && stack.length) await showDrawer(stack.at(-1), false); else if (view() !== 'library') await render(); }
      if (!state.sync.running && !state.queue) break;
      await new Promise((r) => setTimeout(r, 2500));
    }
  } catch { $('status').className = 'warn'; $('status').textContent = '서버와 연결이 끊겼습니다. 서버를 다시 켠 뒤 새로고침하세요.'; }
  polling = false;
}
const VIEWS = { home: viewHome, issues: viewIssues, analysis: viewAnalysis, radar: viewRadar, weekly: viewWeekly, trends: viewTrends, library: viewLibrary };
const view = () => (Object.hasOwn(VIEWS, at(0)) ? at(0) : 'home');
const waiting = (text) => h('div', { class: 'loading', role: 'status' }, h('p', { class: 'muted' }, text), h('i'), h('i'), h('i'));
let turn = 0, shown = null;
const render = guard(async () => {
  const mine = ++turn, v = view(), here = spot();
  document.querySelectorAll('[data-tab]').forEach((a) => (a.dataset.tab === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  // 금방 뜨면 깜빡이지 않게, 0.2초가 넘을 때만 기다리는 화면을 보여준다
  const slow = setTimeout(() => { if (mine === turn && shown !== here) main.replaceChildren(waiting(state ? '불러오는 중…' : '논문 자료를 여는 중입니다. 처음 켰을 때는 몇 초 걸립니다.')); }, 200);
  try {
    if (!state) await booting;
    const body = await VIEWS[v]();
    if (mine !== turn) return;
    const y = shown === here ? scrollY : 0, pane = main.querySelector('.split .reader'), current = main.querySelector('.split .entry[aria-current]');
    const old = pane && current && { for: shown + current.dataset.id, kids: [...pane.childNodes], top: pane.scrollTop };
    document.body.dataset.view = v; main.replaceChildren(...body.flat().filter(Boolean)); shown = here;
    document.title = `${main.querySelector('h1')?.textContent ?? ''} · Research Issue Agent`;
    settle(old); scrollTo(0, y);
  } catch (e) {
    if (mine !== turn) return;
    main.replaceChildren(empty('화면을 불러오지 못했습니다', e.message, h('button', { type: 'button', onclick: () => location.reload() }, '새로고침'))); shown = null;
  } finally { clearTimeout(slow); }
});
addEventListener('hashchange', () => { if (drawer.open) drawer.close(); render(); });
// j·k: 목록에서 위아래로, /: 검색
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (e.key === '/') { e.preventDefault(); $('search').q.focus(); return; }
  if (e.key !== 'j' && e.key !== 'k' || !wide.matches) return;
  const all = [...main.querySelectorAll('.split .list .entry')].filter((x) => x.offsetParent), i = all.findIndex((x) => x.hasAttribute('aria-current')), next = all[i + (e.key === 'j' ? 1 : -1)];
  if (next) { choose(next); next.scrollIntoView({ block: 'nearest' }); }
});
const booting = refreshState();
booting.then(() => poll(), () => {});
render();
