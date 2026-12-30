export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}
const NS = 'http://www.w3.org/2000/svg';
export function s(tag, props = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(props)) if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
  el.append(...kids.flat(9).filter((x) => x != null));
  return el;
}

const tip = document.getElementById('tip');
function showTip(text, x, y) {
  tip.textContent = text; tip.hidden = false;
  (document.querySelector('dialog[open]') ?? document.body).append(tip);
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(6, Math.min(x + 14, innerWidth - r.width - 6)) + 'px';
  tip.style.top = (y + 16 + r.height > innerHeight ? y - r.height - 10 : y + 16) + 'px';
}
export function hint(el, text) {
  el.addEventListener('pointermove', (e) => showTip(text, e.clientX, e.clientY));
  el.addEventListener('pointerleave', () => { tip.hidden = true; });
  el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); showTip(text, r.right, r.top); });
  el.addEventListener('blur', () => { tip.hidden = true; });
  return el;
}

export const percent = (x) => (!x ? '0%' : x * 100 < 0.05 && x > 0 ? '<0.1%' : `${(x * 100).toFixed(x < 0.0995 ? 1 : 0)}%`);
export const times = (r) => (r >= 10 ? `${Math.round(r)}배` : `${r.toFixed(1)}배`);

/** 가로: 작년 대비 비중 변화(로그), 세로: 평균 리뷰 백분위 */
export function scatter(items, { open, avg = '평균 백분위', base = '직전' }) {
  const W = 1040, H = 460, L = 54, R = 20, T = 26, B = 46;
  const xs = items.map((d) => Math.log2(Math.max(d.ratio, 0.1)));
  const x0 = Math.min(-1, ...xs) - 0.15, x1 = Math.max(1, ...xs) + 0.25;
  const y0 = Math.floor((Math.min(44, ...items.map((d) => d.pct)) - 1) / 5) * 5, y1 = Math.ceil((Math.max(56, ...items.map((d) => d.pct)) + 1) / 5) * 5;
  const X = (v) => L + ((v - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + ((y1 - v) / (y1 - y0)) * (H - T - B);
  const most = Math.max(...items.map((d) => d.n));
  const pts = items.map((d, i) => ({ d, x: X(xs[i]), y: Y(d.pct), r: 5 + 13 * Math.sqrt(d.n / most) })).sort((a, b) => b.r - a.r);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '주제별 증가율과 반응' });
  for (let v = y0; v <= y1; v += 5) svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: Y(v), y2: Y(v) }), s('text', { x: L - 10, y: Y(v) + 4, 'text-anchor': 'end' }, String(v)));
  for (let k = Math.ceil(x0); k <= x1; k++) svg.append(s('text', { x: X(k), y: H - B + 20, 'text-anchor': 'middle' }, k < 0 ? `1/${2 ** -k}` : `${2 ** k}배`));
  svg.append(
    s('line', { class: 'ref', x1: X(0), x2: X(0), y1: T, y2: H - B }), s('line', { class: 'ref', x1: L, x2: W - R, y1: Y(50), y2: Y(50) }),
    s('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }, `${base}년 대비 비중 →`), s('text', { x: 0, y: 12 }, `↑ ${avg}`),
    s('text', { x: W - R, y: T + 2, 'text-anchor': 'end' }, '늘었고 반응도 좋음'), s('text', { x: W - R, y: H - B - 8, 'text-anchor': 'end' }, '늘었지만 반응은 낮음'),
    s('text', { x: L + 6, y: T + 2 }, '줄었지만 반응은 좋음'), s('text', { x: L + 6, y: H - B - 8 }, '줄었고 반응도 낮음'));
  const dots = s('g'), labels = s('g', { 'pointer-events': 'none' });
  const boxes = [[W - R - 130, T - 12, W - R, T + 8], [W - R - 130, H - B - 22, W - R, H - B], [L, T - 12, L + 140, T + 8], [L, H - B - 22, L + 130, H - B]];
  for (const p of pts) {
    const go = () => open(p.d.topic);
    dots.append(hint(s('circle', { class: 'dot', cx: p.x, cy: p.y, r: p.r, tabindex: 0, role: 'button', 'aria-label': p.d.label, onclick: go, onkeydown: (e) => e.key === 'Enter' && go() }),
      `${p.d.label}\n${p.d.n.toLocaleString()}편 · ${base}년 대비 ${times(p.d.ratio)}\n평균 백분위 ${p.d.pct.toFixed(0)} (±${(2 * p.d.se).toFixed(0)})`));
  }
  // 이름표는 겹치지 않을 때만, 중심에서 먼(눈에 띄는) 주제부터
  const far = (p) => Math.abs(p.y - Y(50)) / 90 + Math.abs(p.x - X(0)) / 260;
  for (const p of [...pts].sort((a, b) => far(b) - far(a))) {
    const w = p.d.label.length * 6.7;
    for (const [bx, anchor] of [[p.x + p.r + 5, 'start'], [p.x - p.r - 5, 'end']]) {
      const box = anchor === 'start' ? [bx, p.y - 8, bx + w, p.y + 8] : [bx - w, p.y - 8, bx, p.y + 8];
      if (box[0] < L || box[2] > W || boxes.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) continue;
      if (pts.some((q) => q !== p && q.x + q.r > box[0] && q.x - q.r < box[2] && q.y + q.r > box[1] && q.y - q.r < box[3])) continue;
      boxes.push(box);
      labels.append(s('text', { class: 'lab', x: bx, y: p.y + 4, 'text-anchor': anchor }, p.d.label));
      break;
    }
  }
  svg.append(dots, labels);
  return svg;
}

/** 학회 한 곳의 연도 추이. 선이 하나라 범례 대신 제목이 이름을 맡는다. */
export function trendLine(series, on) {
  const pts = [...series].sort((a, b) => a.year - b.year);
  const W = 640, H = 200, L = 46, R = 28, T = 26, B = 28;
  const y0 = pts[0].year, y1 = pts.at(-1).year, max = Math.max(0.002, ...pts.map((p) => p.share)) * 1.1;
  const X = (y) => (y0 === y1 ? W / 2 : L + 16 + ((y - y0) / (y1 - y0)) * (W - L - R - 16)), Y = (v) => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '연도별 비중' });
  for (const f of [0, 0.5, 1]) svg.append(s('line', { class: 'grid', x1: L, x2: W - R + 14, y1: Y((max * f) / 1.1), y2: Y((max * f) / 1.1) }), s('text', { x: L - 8, y: Y((max * f) / 1.1) + 4, 'text-anchor': 'end' }, f ? percent((max * f) / 1.1) : '0'));
  svg.append(s('path', { class: 'line', stroke: 'var(--blue)', d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.year)},${Y(p.share)}`).join('') }));
  for (const p of pts) {
    svg.append(s('text', { x: X(p.year), y: H - 6, 'text-anchor': 'middle' }, String(p.year)),
      hint(s('circle', { cx: X(p.year), cy: Y(p.share), r: p.id === on ? 7 : 5, fill: 'var(--blue)', stroke: 'var(--surface)', 'stroke-width': 2, tabindex: 0 }), `${p.venue} ${p.year}\n${p.n.toLocaleString()}편 · ${percent(p.share)}`));
    if (p.id === on) svg.append(s('text', { class: 'lab', x: X(p.year), y: Y(p.share) - 13, 'text-anchor': 'middle' }, percent(p.share)));
  }
  return svg;
}

/** 학회 × 연도 비중 표 */
export function venueYears(series, open) {
  const years = [...new Set(series.map((p) => p.year))].sort(), max = Math.max(...series.map((p) => p.share), 1e-6);
  const rows = [...new Set(series.map((p) => p.venue))].map((v) => ({ v, of: new Map(series.filter((p) => p.venue === v).map((p) => [p.year, p])) }))
    .filter((r) => [...r.of.values()].some((p) => p.n)).map((r) => ({ ...r, last: [...r.of.values()].sort((a, b) => b.year - a.year)[0].share })).sort((a, b) => b.last - a.last);
  return h('div', { class: 'panel scroll' }, h('table', { class: 'heat' }, h('thead', {}, h('tr', {}, h('th', {}, '학회'), years.map((y) => h('th', { class: 'c' }, String(y))))),
    h('tbody', {}, rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.v), years.map((y) => { const p = r.of.get(y); return h('td', {}, p && hint(h('button', { type: 'button', style: `--v:${p.n ? Math.round(6 + 44 * Math.sqrt(p.share / max)) : 0}%`, 'aria-label': `${p.venue} ${y}`, onclick: () => open(p.id) }, percent(p.share)), `${p.venue} ${y}\n${p.total.toLocaleString()}편 중 ${p.n.toLocaleString()}편`)); }))))));
}

/** 주제 옆 작은 추이: 비중의 연도별 막대. 0에서 시작한다. */
export function spark(series) {
  const W = 220, H = 74, B = 16, T = 16, gap = 5, w = Math.min(30, (W - gap * (series.length - 1)) / series.length), max = Math.max(...series.map((p) => p.share), 1e-6);
  const svg = s('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': series.map((p) => `${p.year}년 ${percent(p.share)}`).join(', ') });
  series.forEach((p, i) => {
    const x = i * (w + gap), y = Math.max(1.5, (p.share / max) * (H - B - T)), last = i === series.length - 1;
    svg.append(s('rect', { x, y: H - B - y, width: w, height: y, rx: Math.min(2, y / 2), class: last ? 'on' : '' }), s('text', { x: x + w / 2, y: H - 3, 'text-anchor': 'middle' }, `'${String(p.year).slice(2)}`));
    if (last) svg.append(s('text', { class: 'val', x: x + w / 2, y: H - B - y - 5, 'text-anchor': 'middle' }, percent(p.share)));
  });
  return svg;
}

/** 카드 속 연도별 논문 수 막대 */
export function bars(years, on, open) {
  const max = Math.max(...years.map((y) => y.total));
  return h('div', { class: 'bars' }, years.map((y) => hint(h('button', { type: 'button', class: y.id === on ? 'on' : '', 'aria-label': `${y.year}년 ${y.total}편`, onclick: () => open(y.id) }, h('i', { style: `height:${Math.max(2, Math.round((30 * y.total) / max))}px` })), `${y.year}년 · ${y.total.toLocaleString()}편`)));
}

/** 목록 옆의 아주 작은 추이. 숫자는 옆 글과 풍선말이 맡는다 */
export function mini(series) {
  const max = Math.max(...series.map((p) => p.share), 1e-6);
  return h('div', { class: 'mbar', role: 'img', 'aria-label': series.map((p) => `${p.label ?? `${p.year}년`} ${percent(p.share)}`).join(', ') }, series.map((p) => h('i', { style: `height:${Math.max(4, Math.round((100 * p.share) / max))}%` })));
}
