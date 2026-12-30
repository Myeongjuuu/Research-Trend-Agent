// 주제 사전(저자 키워드에서 추출)과 역색인을 만든다. 무거운 작업이라 워커에서 실행한다.
import { normalize, phraseQuery } from './text.mjs';
import { transaction, setCache } from './db.mjs';

const MIN_PAPERS = 20;

export function buildVocabulary(rows) {
  const count = new Map();
  const labels = new Map();
  for (const { keywords } of rows) {
    const seen = new Set();
    for (const raw of (keywords ?? '').split(/[;,]/)) {
      const topic = normalize(raw);
      if (topic.length < 3 || seen.has(topic) || topic.split(' ').length > 5) continue;
      seen.add(topic);
      count.set(topic, (count.get(topic) ?? 0) + 1);
      const l = labels.get(topic) ?? labels.set(topic, new Map()).get(topic);
      const text = raw.trim();
      l.set(text, (l.get(text) ?? 0) + 1);
    }
  }
  const out = new Map();
  for (const [topic, n] of count) {
    if (n < MIN_PAPERS || isAcronymEcho(topic)) continue;
    out.set(topic, { label: pickLabel(labels.get(topic)), tagged: n });
  }
  return out;
}

/** "large language model llm"처럼 약어를 덧붙인 표기는 본래 주제와 중복이라 뺀다. */
function isAcronymEcho(topic) {
  const w = topic.split(' ');
  if (w.length < 3) return false;
  const initials = w.slice(0, -1).map((x) => x[0]).join('');
  return w.at(-1) === initials || w.at(-1) + 's' === initials;
}

function pickLabel(forms) {
  const best = [...forms].sort((a, b) => b[1] - a[1])[0][0];
  // 약어·고유명사(LLM, JEPA)는 그대로, 일반 단어는 소문자로 통일
  return best.split(/(\s+|-)/).map((w) => (/^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w)).join('');
}

export function rebuildTopics(db) {
  const vocab = buildVocabulary(db.prepare('SELECT keywords FROM papers WHERE keywords IS NOT NULL').iterate());
  const find = db.prepare('SELECT rowid AS id FROM papers_fts WHERE papers_fts MATCH ?');
  const built = [];
  for (const [topic, { label, tagged }] of vocab) {
    const ids = Uint32Array.from(find.all(phraseQuery(topic)), (r) => r.id);
    if (ids.length >= MIN_PAPERS) built.push([topic, label, tagged, new Uint8Array(ids.buffer)]);
  }
  transaction(db, () => {
    db.exec('DELETE FROM topics');
    const ins = db.prepare('INSERT INTO topics(topic, label, tagged, docs) VALUES(?,?,?,?)');
    for (const row of built) ins.run(...row);
  });
  return built.length;
}

// 초록에서 어떤 식으로 기여를 주장하는지. 정규식이 단순해서 "경향"으로만 읽어야 한다.
const SIGNALS = [
  ['theory', '이론적 보장·증명', /\b(we prove|provabl[ey]|theoretical (guarantee|analysis|result)|theoretically|upper bound|lower bound|convergence guarantee)/i],
  ['mechanism', '원인·작동 원리 규명', /\b(mechanis(m|tic)|why (do|does|is|are|this|these)|root cause|causal(ly)?|we (find|show) that .{0,80}(because|due to|driven by))/i],
  ['failure', '기존 방법의 실패 지점 분석', /\b(fail(s|ure)?( mode)?|break(s)? down|brittle|shortcoming|pitfall)/i],
  ['benchmark', '새 벤치마크·데이터셋', /\b(we (introduce|present|propose|release|construct|build|curate) [^.]{0,60}(benchmark|dataset|test suite|corpus))/i],
  ['open', '코드·모델 공개', /\b(code (is|are|will be)|open[- ]sourc|publicly (available|released)|github\.com|we release)/i],
  ['efficiency', '속도·비용 절감 수치', /(\d+(\.\d+)?\s?(×|x|\\times|\$\\times\$)\s?(faster|speed|fewer|less|reduction|lower|smaller|cheaper)|(speed-?up|reduc\w+) [^.]{0,60}\d+(\.\d+)?\s?\\?%)/i],
  ['sota', '최고 성능(SOTA) 주장', /\b(state[- ]of[- ]the[- ]art|sota|outperform)/i],
  ['novel', '"새롭다(novel)"는 표현', /\bnovel\b/i],
  ['simple', '단순함·학습 불필요 강조', /\b(simple (yet|but|and)|surprisingly simple|training-free|plug-and-play|without (any )?(additional |extra )?(re)?-?training)/i],
  ['real', '실제 환경 검증', /\b(real[- ]world|real robot|in the wild|deployed|clinical)/i],
];

const pearson = (xs, ys) => {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < n; i++) { const a = xs[i] - mx, b = ys[i] - my; xy += a * b; xx += a * a; yy += b * b; }
  return xx && yy ? xy / Math.sqrt(xx * yy) : null;
};

/** 학회별로 초록의 주장 방식과 리뷰 세부 점수가 총점과 어떻게 함께 움직이는지 계산한다. */
export function rebuildSignals(db) {
  const out = {};
  for (const ed of db.prepare('SELECT * FROM editions').all()) {
    const stat = SIGNALS.map(([id, label]) => ({ id, label, n: 0, rated: 0, sum: 0 }));
    let total = 0, rated = 0, sum = 0;
    const crit = { soundness: [[], []], contribution: [[], []], presentation: [[], []] };
    const rows = db.prepare('SELECT abstract, rating, pct, soundness, contribution, presentation FROM papers WHERE edition = ?');
    for (const r of rows.iterate(ed.id)) {
      if (r.abstract) {
        total++;
        if (r.pct != null) { rated++; sum += r.pct; }
        SIGNALS.forEach(([, , re], i) => {
          if (!re.test(r.abstract)) return;
          stat[i].n++;
          if (r.pct != null) { stat[i].rated++; stat[i].sum += r.pct; }
        });
      }
      if (r.rating != null) for (const k in crit) if (r[k] != null) { crit[k][0].push(r[k]); crit[k][1].push(r.rating); }
    }
    out[ed.id] = {
      signals: stat.map((s) => ({
        id: s.id, label: s.label, n: s.n, share: total ? s.n / total : 0,
        // 이 표현이 있는 논문과 없는 논문의 평균 백분위 차이
        gap: s.rated >= 50 && rated - s.rated >= 50 ? s.sum / s.rated - (sum - s.sum) / (rated - s.rated) : null,
      })),
      criteria: Object.fromEntries(Object.entries(crit).map(([k, [x, y]]) => [k, x.length > 500 ? pearson(x, y) : null])),
    };
  }
  setCache(db, 'signals', out);
}
