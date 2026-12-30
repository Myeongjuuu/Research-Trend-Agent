// 내 키워드 논문의 우선순위: 얼마나 정면으로 다루는지, 반응이 있는지, 지금 커지는 흐름과 닿는지.
import { tokens, normalize } from './text.mjs';

/** 키워드 단어들이 서로 가까이 나온 횟수. 본문이 "brain-computer interface (BCI)"로 약어를 정의하면 BCI도 센다. */
export function mentions(text, word) {
  const want = [...new Set(tokens(word))], list = tokens(text), span = want.length * 2 + 1;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    if (!want.includes(list[i])) continue;
    const near = list.slice(i, i + span);
    if (want.every((w) => near.includes(w))) { n++; i += Math.max(...want.map((w) => near.indexOf(w))); }
  }
  const short = tokens(word).map((w) => w[0]).join('').toUpperCase();
  if (n && short.length > 2) n += Math.max(0, (text.match(new RegExp(`\\b${short}s?\\b`, 'g')) ?? []).length - 1);
  return n;
}

/** 0~1. 제목에 키워드가 그대로 있으면 정면, 초록에 한 번 스치면 약하다. */
export function focusOf(p, word) {
  const want = [...new Set(tokens(word))], title = new Set(tokens(p.title));
  const inTitle = mentions(p.title, word) > 0 || new RegExp(`\\b${tokens(word).map((w) => w[0]).join('').toUpperCase()}s?\\b`).test(want.length > 2 ? p.title : '');
  const part = inTitle ? 1 : (want.filter((w) => title.has(w)).length / want.length) * 0.6;
  const count = mentions(p.abstract, word);
  return { score: 0.55 * part + 0.45 * Math.min(1, count / 3), inTitle, count, word };
}
export const WEAK = 0.3;

/** hot: [{topic, label}] 지금 커지는 주제 */
export function rank(papers, hot, today = new Date()) {
  const own = new Set(papers.flatMap((p) => p.matches.map(normalize)));
  const rows = papers.map((p) => {
    const each = p.matches.map((w) => focusOf(p, w)).sort((a, b) => b.score - a.score), best = each[0];
    const real = each.filter((f) => f.score >= WEAK), text = ` ${normalize(`${p.title} . ${p.abstract}`)} `;
    const trend = hot.filter((t) => !own.has(t.topic) && text.includes(` ${t.topic} `)).slice(0, 2);
    const react = p.edition === 'arxiv' ? Math.min(1, Math.log10(1 + (p.upvotes ?? 0) * 2 + (p.stars ?? 0) / 4) / 2.5) : (p.pct ?? 50) / 100;
    const days = p.published ? (today - new Date(p.published)) / 864e5 : 0;
    const why = [];
    if (best.inTitle) why.push(`제목에서 바로 다룸: ${best.word}`);
    else if (best.count > 1) why.push(`초록에 ${best.count}번 나옴: ${best.word}`);
    if (real.length > 1) why.push(`내 키워드 ${real.length}개가 겹침`);
    if (p.upvotes >= 10) why.push(`커뮤니티 추천 ${p.upvotes}`);
    if (p.stars >= 50) why.push(`GitHub ★ ${p.stars}`);
    if (trend.length) why.push(`지금 커지는 주제와 닿음: ${trend.map((t) => t.label).join(', ')}`);
    // 화면의 '순위 근거'에 그대로 보여주는 점수. got의 합이 순위다
    const parts = [
      { name: '키워드를 정면으로 다룸', got: 60 * best.score, max: 60 }, { name: '추천·★ 반응', got: 25 * react, max: 25 },
      { name: '내 키워드 여러 개와 겹침', got: real.length > 1 ? 12 : 0, max: 12 }, { name: '지금 커지는 주제와 닿음', got: trend.length ? 6 : 0, max: 6 }, { name: '최근에 나옴', got: 5 * Math.max(0, 1 - days / 45), max: 5 },
    ];
    return { ...p, focus: best.score, weak: best.score < WEAK, why, parts, score: parts.reduce((a, x) => a + x.got, 0) };
  });
  return rows.sort((a, b) => b.score - a.score);
}

/** 여러 논문이 함께 다루는 말을 찾아 묶는다. topics: [{topic, label, idf}]. 어디에도 안 들어가면 rest */
export function cluster(papers, topics, words, limit = 8) {
  const own = new Set(words.flatMap(tokens));
  const usable = topics.filter((t) => { const w = t.topic.split(' '); return !/^electroencephal/.test(t.topic) && !w.every((x) => own.has(x)) && !words.some((k) => normalize(k).includes(t.topic)); });
  const text = papers.map((p) => [` ${normalize(p.title)} `, ` ${normalize(p.abstract)} `]);
  // 한 단어짜리 주제(calibration 등)는 한 번 스친 것만으로 묶지 않는다
  const cand = usable.map((t) => ({ ...t, hits: text.map(([a, b], i) => [i, a.includes(` ${t.topic} `) ? 2.5 : b.split(` ${t.topic} `).length > 2 ? 1.5 : t.topic.includes(' ') && b.includes(` ${t.topic} `) ? 0.8 : 0]).filter((x) => x[1]) }))
    .filter((t) => t.hits.length >= 3 && t.hits.length <= Math.max(6, papers.length * 0.35));
  const taken = new Set(), groups = [];
  while (groups.length < limit) {
    let best = null;
    for (const t of cand) {
      const free = t.hits.filter(([i]) => !taken.has(i));
      const v = free.length < 3 ? 0 : free.reduce((a, x) => a + x[1], 0) * t.idf;
      if (v > (best?.v ?? 0)) best = { t, free, v };
    }
    if (!best) break;
    best.free.forEach(([i]) => taken.add(i));
    groups.push({ topic: best.t.topic, label: best.t.label, papers: best.free.map(([i]) => papers[i]) });
  }
  return { groups: groups.sort((a, b) => b.papers.length - a.papers.length), rest: papers.filter((_, i) => !taken.has(i)) };
}
