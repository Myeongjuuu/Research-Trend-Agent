// 지금 이슈: Hugging Face Daily Papers를 이슈별로 묶고 추천으로 순위를 매긴다. 모델을 쓰지 않는 계산이라 기준을 그대로 설명할 수 있다.
import { tokens } from './text.mjs';
import { addDays } from './weekly.mjs';

export const RULES = { days: 30, liked: 20, cap: 100, papers: 5, hits: 3 };
// 같은 것을 달리 부르는 말. 앞의 이름으로 합친다
const SAME = [['ai agent', 'llm agent', 'language model agent', 'language agent', 'autonomous agent'], ['world model', 'world modeling', 'video world model'], ['self improvement', 'recursive self improvement', 'self evolution', 'self improving agent'],
  ['3d reconstruction', '3dg', 'gaussian splatting', '3d gaussian splatting'], ['coding agent', 'code agent', 'software engineering agent'], ['computer use', 'computer use agent', 'gui agent'],
  ['vision language action model', 'vision language action', 'vla'], ['video generation', 'video diffusion model', 'text to video generation'], ['agent memory', 'long term memory', 'memory system']];
const MAIN = new Map(SAME.flatMap(([main, ...rest]) => rest.map((x) => [x, main])));
const BROAD = 5.3; // 이보다 흔한 말(benchmarking, foundation models)은 어느 논문에나 있어 이슈가 되지 못한다

/** 정면으로 다룬 논문: 제목에 있거나 초록에 두 번 이상 나온다 */
const about = (x, topics) => topics.some((t) => x.title.has(t)) || topics.reduce((a, t) => a + (x.text.get(t) ?? 0), 0) >= 2;
/** 글에 나온 주제 이름과 횟수. 주제마다 글을 훑지 않고 글에서 한 번에 찾는다 */
function found(text, names) {
  const w = tokens(text), out = new Map();
  for (let i = 0; i < w.length; i++) for (let k = 1, s = w[i]; k <= 5 && i + k <= w.length; s += ` ${w[i + k]}`, k++) if (names.has(s)) out.set(s, (out.get(s) ?? 0) + 1);
  return out;
}
const worth = (p) => Math.min(RULES.cap, p.upvotes ?? 0);

/** papers: 최근 90일의 Daily Papers, topics: [{topic, label, idf}] */
export function findIssues(papers, topics, today, limit = 10) {
  const from = addDays(today, -RULES.days), old = addDays(from, -RULES.days), names = new Set(topics.map((t) => t.topic));
  const all = papers.map((p) => ({ p, title: found(p.title, names), text: found(p.abstract, names) }));
  const now = all.filter((x) => x.p.hf_date > from), before = all.filter((x) => x.p.hf_date > old && x.p.hf_date <= from);
  const groups = new Map();
  for (const t of topics) {
    const main = MAIN.get(t.topic) ?? t.topic, g = groups.get(main) ?? groups.set(main, { topic: main, label: null, idf: 0, names: [] }).get(main);
    g.names.push(t.topic); g.idf = Math.max(g.idf, t.idf);
    if (t.topic === main || !g.label) g.label = t.label;
  }
  const cand = [...groups.values()].filter((g) => g.idf >= BROAD).map((g) => ({ ...g, ids: now.flatMap((x, i) => (about(x, g.names) ? [i] : [])) })).filter((g) => g.ids.length >= RULES.papers);
  const taken = new Set(), out = [];
  while (out.length < limit) {
    let best = null;
    for (const g of cand) {
      const free = g.ids.filter((i) => !taken.has(i));
      // 절반 넘게 앞의 이슈와 겹치면 같은 이야기다
      if (free.length < RULES.papers || free.length < g.ids.length / 2 || free.filter((i) => now[i].p.upvotes >= RULES.liked).length < RULES.hits) continue;
      const score = free.reduce((a, i) => a + worth(now[i].p), 0);
      if (score > (best?.score ?? 0)) best = { g, free, score };
    }
    if (!best) break;
    best.free.forEach((i) => taken.add(i));
    const { g } = best, was = before.filter((x) => about(x, g.names)).length;
    const weeks = Array.from({ length: 12 }, (_, k) => { const end = addDays(today, -7 * (11 - k)), start = addDays(end, -7), l = all.filter((x) => x.p.hf_date > start && x.p.hf_date <= end); return { week: end, total: l.length, n: l.filter((x) => about(x, g.names)).length }; });
    // 지난달과의 차이가 우연으로 보기 어려울 때만 늘었다, 줄었다고 말한다
    const both = (g.ids.length + was) / (now.length + before.length), z = before.length >= 100 ? (g.ids.length / now.length - was / before.length) / Math.sqrt(both * (1 - both) * (1 / now.length + 1 / before.length)) : 0;
    out.push({
      move: z > 1.64 ? 'up' : z < -1.64 ? 'down' : null,
      topic: g.topic, label: g.label, score: best.score, n: g.ids.length, before: was, share: g.ids.length / now.length, was: before.length ? was / before.length : null,
      liked: best.free.filter((i) => now[i].p.upvotes >= RULES.liked).length, weeks: weeks.filter((w) => w.total >= 20),
      papers: best.free.map((i) => now[i].p).sort((a, b) => b.upvotes - a.upvotes).map((p) => p.key),
    });
  }
  const liked = now.filter((x) => x.p.upvotes >= RULES.liked).length;
  return { rules: RULES, total: now.length, before: before.length, liked, covered: now.filter((x, i) => taken.has(i) && x.p.upvotes >= RULES.liked).length, issues: out };
}
