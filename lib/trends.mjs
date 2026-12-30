import { normalize, nearQuery, phraseQuery } from './text.mjs';
import { getCache } from './db.mjs';
import { FIELDS } from './conferences.mjs';
import { JOURNAL_VENUES } from './journals.mjs';

const GROUPS = { ai: FIELDS, neuro: { '뇌과학': JOURNAL_VENUES } };
/** 저자가 직접 키워드로 고르는 비율이 이보다 낮으면 주제가 아니라 수식어(training-free, long-horizon)로 본다 */
const MIN_TOPICAL = 0.12;

const MIN_TAGGED = 0.1;

/** 주제 역색인을 메모리에 올려두고 학회별 비교를 바로 계산한다. */
export class Trends {
  constructor(db) { this.db = db; this.reload(); }

  reload() {
    const db = this.db;
    this.editions = db.prepare('SELECT id, venue, year, scope, total, rated, metric, imported FROM editions ORDER BY year DESC, venue').all();
    // 제목만 올라온 대회는 초록까지 센 다른 해와 비교할 수 없다
    const full = new Set(db.prepare("SELECT edition FROM papers WHERE edition != 'arxiv' GROUP BY edition HAVING sum(abstract != '') * 2 > count(*)").all().map((r) => r.edition));
    for (const e of this.editions) e.titlesOnly = !full.has(e.id);
    this.order = new Map(this.editions.map((e, i) => [e.id, i + 1]));
    const max = db.prepare('SELECT max(id) m FROM papers').get().m ?? 0;
    this.editionOf = new Uint8Array(max + 1);
    this.pct = new Float32Array(max + 1).fill(NaN);
    for (const r of db.prepare("SELECT id, edition, pct FROM papers WHERE edition != 'arxiv'").iterate()) {
      this.editionOf[r.id] = this.order.get(r.edition) ?? 0;
      if (r.pct != null) this.pct[r.id] = r.pct;
    }
    this.topics = new Map();
    for (const r of db.prepare('SELECT topic, label, tagged, docs FROM topics').iterate()) {
      const bytes = Uint8Array.from(r.docs); // 4바이트 정렬을 위해 복사
      this.topics.set(r.topic, { topic: r.topic, label: r.label, tagged: r.tagged, docs: new Uint32Array(bytes.buffer) });
    }
    // 주제 × 학회 편수를 한 번에 세어 둔다
    const k = this.editions.length + 1;
    for (const t of this.topics.values()) {
      t.count = new Uint32Array(k);
      for (const d of t.docs) t.count[this.editionOf[d]]++;
    }
    const tagged = new Set(db.prepare("SELECT edition FROM papers WHERE edition != 'arxiv' GROUP BY edition HAVING count(keywords) * 2 > count(*)").all().map((r) => r.edition));
    this.tagged = this.editions.filter((e) => tagged.has(e.id)).map((e) => this.order.get(e.id));
    this.names = null;
    this.strong = new Map();
    this.signals = getCache(db, 'signals', {});
    this.memo = new Map();
  }

  edition(id) { return this.editions.find((e) => e.id === id); }
  /** 비교할 회차: 학회는 직전 대회, 변화가 느린 저널은 3년 전(자료가 모자라면 가장 이른 해) */
  previous(ed) {
    if (ed.scope === 'published') return this.editions.filter((e) => e.venue === ed.venue && e.year < ed.year && e.year >= ed.year - 3).sort((a, b) => a.year - b.year)[0];
    return ed.titlesOnly ? undefined : this.editions.filter((e) => !e.titlesOnly && e.venue === ed.venue && e.year < ed.year).sort((a, b) => b.year - a.year)[0];
  }

  docsIn(docs, edId) {
    const k = this.order.get(edId);
    return docs.filter((d) => this.editionOf[d] === k);
  }

  rate(ids) {
    let n = 0, sum = 0, top = 0;
    for (const d of ids) { const p = this.pct[d]; if (!Number.isNaN(p)) { n++; sum += p; if (p >= 90) top++; } }
    return n >= 15 ? { pct: sum / n, se: 28.9 / Math.sqrt(n), top: top / n, rated: n } : null;
  }

  overview(edId) {
    if (this.memo.has(edId)) return this.memo.get(edId);
    const ed = this.edition(edId);
    if (!ed) return null;
    const prev = this.previous(ed);
    // 작은 학회는 기준을 낮추되 화면에서 참고용이라고 알린다
    const small = Math.min(ed.total, prev?.total ?? ed.total) < (ed.scope === 'published' ? 800 : 1500);
    const min = small ? Math.max(6, Math.round(ed.total * 0.01)) : Math.max(20, Math.round(ed.total * 0.002));
    const cut = small ? 2.6 : ed.scope === 'published' ? 3 : 4;
    const all = [];
    if (prev) for (const t of this.topics.values()) {
      const n = t.count[this.order.get(ed.id)], before = t.count[this.order.get(prev.id)];
      if (Math.max(n, before * (ed.total / prev.total)) < min) continue;
      if (this.topical(t.topic) < 0.05) continue; // large-scale, long-horizon 같은 수식어
      const share = n / ed.total, was = before / prev.total;
      const words = t.topic.split(' ').length;
      // 한 단어짜리에는 ranking, statistics처럼 문장에 흔히 쓰는 말이 섞인다.
      // 드물고, 나온 논문 중 일정 비율 이상에서 저자가 직접 키워드로 고른 것만 주제로 본다.
      if (words === 1 && (Math.max(was, share / 3) > 0.02 || t.tagged < this.tagged.reduce((a, k) => a + t.count[k], 0) * MIN_TAGGED)) continue;
      const p = (n + before) / (ed.total + prev.total);
      const z = (share - was) / Math.sqrt(p * (1 - p) * (1 / ed.total + 1 / prev.total));
      if (Math.abs(z) <= cut && !(ed.rated && n >= min * 1.5 && before >= 5)) continue;
      const ids = this.docsIn(t.docs, ed.id);
      all.push({ topic: t.topic, label: t.label, n, before, share, was, z, ratio: share / Math.max(was, 0.5 / prev.total), ids, ...this.rate(ids) });
    }
    this.strong.set(edId, new Map(all.filter((t) => t.z > cut && t.ratio >= 1.3 && t.n >= min).map((t) => [t.topic, t])));
    const strip = (list) => list.map(({ ids, ...rest }) => rest);
    const rising = this.group(all.filter((t) => t.z > cut && t.ratio >= 1.3 && t.was >= 0.001 && t.n >= min).sort((a, b) => b.z - a.z), 30);
    const fresh = this.group(all.filter((t) => t.z > cut && t.was < 0.001 && t.n >= min).sort((a, b) => b.n - a.n), 30);
    const falling = this.group(all.filter((t) => t.z < -cut && t.ratio <= 0.77).sort((a, b) => a.z - b.z), 30);
    // 관심(증가율)과 평가(백분위)를 함께 볼 주제: 충분히 크고 서로 많이 겹치지 않는 것
    const map = ed.rated ? this.group(all.filter((t) => t.n >= min * 1.5 && t.pct != null && t.before >= 5).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)), 60) : [];
    const areas = this.db.prepare(`
      SELECT lower(area) area, count(*) n, avg(pct) pct,
        sum(status IN ('Poster','Spotlight','Oral')) * 1.0 / count(*) accept
      FROM papers WHERE edition = ? AND area IS NOT NULL AND lower(area) != 'unknown' GROUP BY lower(area) HAVING n >= 20 ORDER BY n DESC`).all(ed.id);
    const prevAreas = prev ? new Map(this.db.prepare('SELECT lower(area) area, count(*) n FROM papers WHERE edition = ? AND area IS NOT NULL GROUP BY lower(area)').all(prev.id).map((r) => [r.area, r.n / prev.total])) : new Map();
    const decided = this.db.prepare("SELECT count(*) n FROM papers WHERE edition = ? AND status IN ('Poster','Spotlight','Oral')").get(ed.id).n > 0;
    const out = {
      edition: ed, previous: prev ?? null, decided, small,
      rising: strip(rising), fresh: strip(fresh), falling: strip(falling), map: strip(map),
      areas: areas.map((a) => ({ ...a, share: a.n / ed.total, was: prevAreas.get(a.area) ?? null })),
      signals: this.signals[ed.id]?.signals.map((s, i) => ({ ...s, was: prev ? this.signals[prev.id]?.signals[i]?.share ?? null : null })) ?? [],
      criteria: this.editions.filter((e) => e.venue === ed.venue && this.signals[e.id]?.criteria.soundness != null)
        .map((e) => ({ venue: e.venue, year: e.year, ...this.signals[e.id].criteria })).sort((a, b) => a.year - b.year),
    };
    this.memo.set(edId, out);
    return out;
  }

  topical(topic) {
    const t = this.topics.get(topic);
    return t.tagged / Math.max(1, this.tagged.reduce((a, k) => a + t.count[k], 0));
  }

  /** 주제를 설명할 근거 논문: 제목에 그 말이 있는 것부터, 반응이 좋은 순 */
  evidence(topic, edId, limit = 10) {
    const ids = this.docsIn(this.topics.get(topic)?.docs ?? new Uint32Array(), edId);
    const rows = this.papers(ids, 'pct DESC, citations DESC, id', 4000, "abstract != ''");
    const named = rows.filter((p) => ` ${normalize(p.title)} `.includes(` ${topic} `));
    return [...new Set([...named, ...rows])].slice(0, limit);
  }
  /** 정의 문장을 찾을 논문: 모든 학회와 해. LLM처럼 어디에나 나오는 말은 정의보다 그 분야에서의 쓰임이 궁금하므로 찾지 않는다 */
  told(topic) {
    const docs = this.topics.get(topic)?.docs ?? [];
    return docs.length > 10_000 ? [] : this.papers(docs, 'id DESC', 6000, "abstract != ''");
  }
  /** 그 학회에서 이 주제와 함께 가장 자주 다뤄진 주제들. 뜻이 하나로 모이지 않는 넓은 말을 지어내지 않고 보여주는 데 쓴다 */
  company(topic, edId, limit = 4) {
    const ed = this.edition(edId), mine = new Set(this.docsIn(this.topics.get(topic)?.docs ?? new Uint32Array(), edId)), at = this.order.get(edId), out = [];
    for (const t of this.topics.values()) {
      if (t.count[at] < 4 || !t.topic.includes(' ') || t.topic.includes(topic) || topic.includes(t.topic) || this.topical(t.topic) < MIN_TOPICAL) continue;
      const ids = this.docsIn(t.docs, edId).filter((d) => mine.has(d)), n = ids.length, lift = (n / mine.size) / (t.count[at] / ed.total);
      if (n >= (mine.size < 40 ? 2 : 3) && lift > 1.3) out.push({ topic: t.topic, label: t.label, n, ids, score: n * Math.log(lift) });
    }
    return { n: mine.size, topics: this.group(out.sort((a, b) => b.score - a.score), limit).map(({ topic, label, n }) => ({ topic, label, n })) };
  }
  /** 최근 대회에서 커지는 주제들 */
  hot() { return [...new Map(['ai', 'neuro'].flatMap((g) => { const l = this.landscape(undefined, g); return [...l.stories, ...l.shared, ...l.fields.flatMap((f) => f.venues).filter((v) => v.edition.year >= l.editions[0]?.year - 1).flatMap((v) => v.top)]; }).filter((t) => t.topic.includes(' ')).map((t) => [t.topic, { topic: t.topic, label: t.label }])).values()]; }
  /** 논문 묶음의 이름으로 쓸 만한 주제: 저자들이 실제로 키워드로 고르고 너무 흔하지 않은 것 */
  naming() {
    const total = this.editions.reduce((a, e) => a + e.total, 0);
    return this.names ??= [...this.topics.values()].filter((t) => this.topical(t.topic) >= MIN_TOPICAL && t.docs.length < total * 0.03).map((t) => ({ topic: t.topic, label: t.label, idf: Math.log(total / t.docs.length) * (t.topic.includes(' ') ? 1.3 : 1) }));
  }
  /** 화면에 풀어 쓸 주제 하나 */
  story(topic, edId) {
    const t = this.topics.get(topic), ed = this.edition(edId);
    if (!t || !ed) return null;
    const prev = this.previous(ed), at = (e) => t.count[this.order.get(e.id)];
    return {
      topic, label: t.label, edition: ed, n: at(ed), before: prev ? at(prev) : null, share: at(ed) / ed.total, was: prev ? at(prev) / prev.total : null, previous: prev?.year ?? null,
      series: this.editions.filter((e) => e.venue === ed.venue && !e.titlesOnly).map((e) => ({ year: e.year, share: at(e) / e.total })).sort((a, b) => a.year - b.year),
      papers: this.evidence(topic, edId, 3),
    };
  }

  /** 학회 한 곳의 연도별 대표 주제 */
  timeline(venue) {
    return this.editions.filter((e) => e.venue === venue && this.previous(e)).map((e) => ({ id: e.id, year: e.year, total: e.total, top: this.headline(e.id, 6) }));
  }
  headline(edId, k) {
    const o = this.overview(edId), real = (l) => l.filter((t) => this.topical(t.topic) >= MIN_TOPICAL), pick = ({ topic, label, ratio, n, before }) => ({ topic, label, ratio, n, fresh: before < 5 });
    const fresh = real(o.fresh).slice(0, k >> 1);
    return [...fresh, ...real(o.rising).slice(0, k - fresh.length)].map(pick);
  }

  /** 여러 학회 한눈에: 학회마다 커진 주제와, 두 곳 이상에서 함께 커진 주제. year가 없으면 학회별 최신. */
  landscape(year, group = 'ai') {
    const name = `${group}${year ?? ''}`;
    if (this.memo.has(name)) return this.memo.get(name);
    const fields = Object.entries(GROUPS[group]).map(([field, v]) => ({ field, venues: Object.values(v).map((venue) => {
      const years = this.editions.filter((e) => e.venue === venue).sort((a, b) => a.year - b.year);
      const ed = year ? years.find((e) => e.year === year) : years.findLast((e) => !e.titlesOnly) ?? years.at(-1);
      return ed && { venue, edition: ed, previous: this.previous(ed) ?? null, years: years.map(({ id, year, total }) => ({ id, year, total })), top: this.headline(ed.id, 4) };
    }).filter(Boolean) })).filter((f) => f.venues.length);
    const eds = fields.flatMap((f) => f.venues).filter((v) => v.previous).map((v) => v.edition).sort((a, b) => b.year - a.year); // 최근 대회일수록 무겁게 센다
    const names = new Set(Object.values(GROUPS[group]).flatMap((v) => Object.values(v)));
    const hits = new Map();
    for (const e of eds) for (const [topic, t] of this.strong.get(e.id)) {
      if (this.topical(topic) < MIN_TOPICAL) continue;
      if (!hits.has(topic)) hits.set(topic, { topic, label: t.label, cells: {}, ids: [], score: 0, heat: 0, home: null, weight: 0, venues: 0 });
      const x = hits.get(topic);
      x.cells[e.id] = { ratio: t.ratio, n: t.n, before: t.before, share: t.share, was: t.was };
      x.venues++; x.weight += 2 ** (e.year - eds[0].year); x.score += Math.min(3, Math.log2(t.ratio)); x.ids.push(...t.ids);
      const heat = 2 ** (e.year - eds[0].year) * Math.min(4, Math.log2(t.ratio)) * Math.sqrt(t.share);
      x.heat += heat;
      if (!x.home || heat > x.home.heat) x.home = { id: e.id, heat };
    }
    const shared = this.group([...hits.values()].filter((x) => x.venues > 1).sort((a, b) => b.weight - a.weight || b.score - a.score), 14).map(({ ids, score, weight, heat, home, ...r }) => r);
    // 풀어 쓸 주제: 연도를 고르지 않았으면 가장 최근 두 해의 대회에서만 고른다
    const recent = (x) => year || this.edition(x.home.id).year >= eds[0].year - 1;
    const seen = new Set(), short = (l) => { const w = l.replace(/s$/, '').split(/[\s-]+/); return (w.length > 1 ? w.map((x) => x[0]).join('') : w[0]).toLowerCase(); };
    const stories = this.group([...hits.values()].filter(recent).sort((a, b) => b.heat - a.heat).filter((x) => !seen.has(short(x.label)) && seen.add(short(x.label))), 8).map((x) => this.story(x.topic, x.home.id));
    const out = { year: year ?? null, group, years: [...new Set(this.editions.filter((e) => names.has(e.venue) && this.previous(e)).map((e) => e.year))], fields, editions: eds, shared, stories };
    this.memo.set(name, out);
    return out;
  }

  /** 60% 이상 겹치는 주제는 앞선(더 강한) 주제 아래로 묶는다. */
  group(list, limit) {
    const picked = [];
    const mark = new Uint8Array(this.editionOf.length);
    for (const t of list) {
      for (const d of t.ids) mark[d] = 1;
      let host = null;
      for (const p of picked) {
        let hit = 0;
        for (const d of p.ids) hit += mark[d];
        if (hit / Math.max(1, Math.min(p.ids.length, t.ids.length)) > 0.6) { host = p; break; }
      }
      for (const d of t.ids) mark[d] = 0;
      if (host && t.ids.length > host.ids.length * 0.85 && t.topic.split(' ').length > host.topic.split(' ').length) {
        // 거의 같은 논문들이면 더 구체적인 이름을 대표로 쓴다 (policy distillation → on-policy distillation)
        picked[picked.indexOf(host)] = { ...t, related: [host.label, ...host.related].slice(0, 6) };
      } else if (host) { if (host.related.length < 6) host.related.push(t.label); }
      else if (picked.length < limit) picked.push({ ...t, related: [] });
    }
    return picked;
  }

  search(text, near = false) {
    const q = near ? nearQuery(text) : phraseQuery(text);
    if (!q) return new Uint32Array();
    return Uint32Array.from(this.db.prepare('SELECT rowid AS id FROM papers_fts WHERE papers_fts MATCH ?').all(q), (r) => r.id);
  }

  topic(text, edId, near = false) {
    const ed = this.edition(edId);
    if (!ed || !normalize(text)) return null;
    const docs = this.search(text, near).filter((d) => d < this.editionOf.length);
    const series = this.editions.filter((e) => !e.titlesOnly || e.id === edId).map((e) => {
      const ids = this.docsIn(docs, e.id);
      return { id: e.id, venue: e.venue, year: e.year, scope: e.scope, total: e.total, metric: e.metric, n: ids.length, share: ids.length / e.total, pct: this.rate(ids)?.pct ?? null };
    });
    const now = this.docsIn(docs, ed.id);
    const prev = this.previous(ed);
    return {
      label: this.topics.get(normalize(text))?.label ?? text, edition: ed, previous: prev ?? null, near,
      n: now.length, series, rate: this.rate(now),
      shift: prev ? this.shift(normalize(text), now, this.docsIn(docs, prev.id)) : null,
      best: this.papers(now, 'pct DESC, rating DESC', 8, 'pct IS NOT NULL'),
      contested: this.papers(now, 'spread DESC, rating DESC', 5, 'spread > 0'),
      cited: ed.metric === 'review' ? this.papers(now, 'citations DESC', 5, 'citations > 0') : [],
      any: ed.rated ? [] : this.papers(now, "status = 'Oral' DESC, status = 'Spotlight' DESC, id", 8, '1'),
    };
  }

  /** 이 주제 안에서 함께 등장하는 말이 작년과 올해 어떻게 바뀌었나 */
  shift(self, now, before) {
    if (now.length < 30 || before.length < 15) return null;
    const mark = new Uint8Array(this.editionOf.length);
    for (const d of now) mark[d] = 1;
    for (const d of before) mark[d] = 2;
    const words = new Set(self.split(' '));
    const rows = [];
    for (const t of this.topics.values()) {
      const w = t.topic.split(' ');
      if (w.every((x) => words.has(x)) || self.split(' ').every((x) => w.includes(x))) continue;
      const c = [0, 0, 0];
      for (const d of t.docs) c[mark[d] ?? 0]++;
      const a = c[1] / now.length, b = c[2] / before.length;
      const p = (c[1] + c[2]) / (now.length + before.length);
      if (!p || p === 1 || (w.length === 1 && p > 0.15)) continue;
      rows.push({ topic: t.topic, label: t.label, share: a, was: b, z: (a - b) / Math.sqrt(p * (1 - p) * (1 / now.length + 1 / before.length)) });
    }
    rows.sort((a, b) => b.z - a.z);
    return { up: rows.filter((r) => r.z > 2.6).slice(0, 10), down: rows.reverse().filter((r) => r.z < -2.6).slice(0, 10) };
  }

  papers(ids, order, limit, where) {
    if (!ids.length) return [];
    return this.db.prepare(`SELECT ${PAPER_COLS} FROM papers WHERE id IN (SELECT value FROM json_each(?)) AND ${where} ORDER BY ${order} LIMIT ${limit}`)
      .all(JSON.stringify([...ids]));
  }

  /** 내 키워드 × 뜨는 주제: 둘이 만나는 논문이 몇 편인지 */
  matrix(words, edId) {
    const o = this.overview(edId);
    if (!o) return null;
    const cols = [...o.fresh.slice(0, 4), ...o.rising.slice(0, 7)].map(({ topic, label, n, ratio }) => ({ topic, label, n, ratio }));
    const rows = words.map((word) => {
      const ids = this.docsIn(this.search(word, true).filter((d) => d < this.editionOf.length), edId);
      const mark = new Uint8Array(this.editionOf.length);
      for (const d of ids) mark[d] = 1;
      return {
        word, n: ids.length,
        cells: cols.map((c) => {
          let hit = 0;
          for (const d of this.topics.get(c.topic).docs) hit += mark[d];
          return { n: hit, expected: (ids.length * c.n) / o.edition.total };
        }),
      };
    });
    return { edition: o.edition, cols, rows };
  }

  crossing(word, topic, edId) {
    const hot = new Set(this.topics.get(normalize(topic))?.docs ?? []);
    const ids = this.docsIn(this.search(word, true).filter((d) => d < this.editionOf.length), edId).filter((d) => hot.has(d));
    return this.papers(ids, 'pct DESC, id', 40, '1');
  }
}

export const PAPER_COLS = 'id, key, edition, title, abstract, keywords, area, status, authors, url, arxiv, published, rating, pct, spread, scores, citations, upvotes, stars, hf_date';
