// 검색 색인, 트렌드 집계, 키워드 매칭이 모두 같은 정규화 규칙을 쓴다.
// (그래서 화면의 어떤 숫자를 눌러도 같은 편수의 목록이 나온다)
const IRREGULAR = { analyses: 'analysis', biases: 'bias', matrices: 'matrix', vertices: 'vertex', indices: 'index', hypotheses: 'hypothesis' };

function singular(w) {
  if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w];
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !/(ss|us|is|as|os)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function tokens(text) {
  const plain = String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return (plain.match(/[a-z0-9]+/g) ?? []).map(singular);
}

export const normalize = (text) => tokens(text).join(' ');

/** 연속된 구로만 일치. 트렌드 주제에 사용. */
export function phraseQuery(text) {
  const t = tokens(text);
  return t.length ? `"${t.join(' ')}"` : null;
}

/** 단어들이 서로 가까이 있으면 일치. 사용자 키워드에 사용.
 *  예: "EEG foundation model"은 "foundation model for EEG"도 찾는다. */
export function nearQuery(text) {
  const t = [...new Set(tokens(text))];
  if (!t.length) return null;
  if (t.length === 1) return `"${t[0]}"`;
  return `NEAR(${t.map((w) => `"${w}"`).join(' ')}, ${t.length + 1})`;
}

export function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] !== '#') return named[e.toLowerCase()] ?? m;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}
