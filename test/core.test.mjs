import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, nearQuery } from '../lib/text.mjs';
import { openDb } from '../lib/db.mjs';
import { toPapers, storeEdition } from '../lib/conferences.mjs';
import { rebuildTopics, rebuildSignals } from '../lib/topics.mjs';
import { Trends } from '../lib/trends.mjs';
import { parseAtom, parseSections, storeArxiv } from '../lib/feeds.mjs';
import { claims, contrasts, didLine, footed, linkReferences, sentences, support, synthesize, usableTerm, when } from '../lib/analyze.mjs';
import { parseReferences } from '../lib/feeds.mjs';
import { buildSource, unverifiedNumbers, summaryFaults } from '../lib/summarize.mjs';

test('정규화: 복수형·하이픈·대소문자를 합치고 harness를 har로 줄이지 않는다', () => {
  assert.equal(normalize('World-Models'), 'world model');
  assert.equal(normalize('agent harnesses'), normalize('Agent Harness'));
  assert.equal(normalize('analysis bias'), 'analysis bias');
  assert.equal(normalize('constructor'), 'constructor');
  assert.equal(nearQuery('뇌전도'), null);
});

const ed = (year) => ({ id: `iclr${year}`, code: 'iclr', venue: 'ICLR', year });
const row = (id, title, extra = {}) => ({ id, title, abstract: `${title} study`, track: 'main', status: 'Poster', keywords: '', rating: '4;6', site: 'https://openreview.net/forum?id=' + id, ...extra });

test('백분위: 동점은 같은 값, 점수 없는 논문은 비워둔다. desk reject와 워크숍은 뺀다', () => {
  const p = toPapers(ed(2026), [row('a', 'A', { rating: '2;2' }), row('b', 'B'), row('c', 'C'), row('d', 'D', { rating: '8;8' }), row('e', 'E', { rating: '' }),
    row('f', 'F', { status: 'Desk Reject' }), row('g', 'G', { track: 'workshop_x' })]);
  assert.deepEqual(p.map((x) => x.pct), [12.5, 50, 50, 87.5, null]);
  assert.equal(p[1].spread, 1);
});

test('트렌드: 뜬 주제와 사라진 주제를 찾고, 재수집해도 중복되지 않는다', () => {
  const db = openDb(':memory:');
  const make = (year, share) => Array.from({ length: 600 }, (_, i) => {
    const hot = i < 600 * share;
    return row(`p${i}`, hot ? `World models for task ${i}` : `Graph matching for task ${i}`, { keywords: hot ? 'World Models' : 'graph matching', rating: hot ? '8;8' : '4;4' });
  });
  storeEdition(db, ed(2025), toPapers(ed(2025), make(2025, 0.1)), 'x');
  storeEdition(db, ed(2026), toPapers(ed(2026), make(2026, 0.6)), 'x');
  storeEdition(db, ed(2026), toPapers(ed(2026), make(2026, 0.6)), 'y');
  rebuildTopics(db); rebuildSignals(db);
  const t = new Trends(db);
  const o = t.overview('iclr2026');
  assert.equal(o.edition.total, 600);
  assert.equal(o.rising[0].topic, 'world model');
  assert.equal(o.rising[0].n, 360);
  assert.ok(o.rising[0].pct > 60);
  assert.equal(o.falling[0].topic, 'graph matching');
  assert.equal(t.topic('world models', 'iclr2026').n, 360, '목록과 상세의 편수가 같아야 한다');
  assert.equal(t.matrix(['task model'], 'iclr2026').rows[0].cells[0].n, 360);
  // 재수집에서 빠진 논문은 색인에서도 사라진다
  storeEdition(db, ed(2026), toPapers(ed(2026), make(2026, 0.6).slice(0, 100)), 'z');
  assert.equal(new Trends(db).topic('world models', 'iclr2026').n, 100);
});

test('arXiv: 버전 번호를 떼고, 다시 저장해도 추천 수를 지우지 않는다', () => {
  const [p] = parseAtom('<feed><entry><id>http://arxiv.org/abs/2612.38557v2</id><title>A &amp; B\n model</title><summary> x </summary><published>2026-12-20T00:00:00Z</published><author><name>Kim</name></author></entry></feed>');
  assert.equal(p.arxiv, '2612.38557'); assert.equal(p.title, 'A & B model'); assert.equal(p.published, '2026-12-20');
  const db = openDb(':memory:');
  assert.equal(storeArxiv(db, [{ ...p, upvotes: 7 }]), 1);
  assert.equal(storeArxiv(db, [p]), 0);
  assert.equal(db.prepare('SELECT upvotes FROM papers').get().upvotes, 7);
});

test('전문: 참고문헌을 빼고 수식을 살린다. 길면 일부만 읽었다고 표시한다', () => {
  const long = 'word '.repeat(60);
  const s = parseSections(`<article class="ltx_document"><h2>1 Introduction</h2><p>${long}<math alttext="x^2"><mi>x</mi></math></p><h2>2 Method</h2><p>${long}</p><h2>References</h2><p>${long}</p></article>`);
  assert.deepEqual(s.map((x) => x.name), ['1 Introduction', '2 Method']);
  assert.match(s[0].text, /x\^2/);
  const paper = { title: 'T', abstract: 'A' };
  assert.equal(buildSource(paper, s, 1e5).basis, '전문');
  const cut = buildSource(paper, s, 300);
  assert.equal(cut.basis, '본문 일부'); assert.match(cut.text, /생략/);
  assert.equal(buildSource(paper, null, 1e5).basis, '초록');
});

test('한 칸에 몰아 쓴 요약은 다시 쓰게 한다', () => {
  const ok = { one_line: '짧다', contributions: ['a'], method: ['a'], results: ['a'], ideas: [{}] };
  assert.deepEqual(summaryFaults(ok), []);
  assert.equal(summaryFaults({ ...ok, one_line: '가'.repeat(400), method: [] }).length, 2);
});

test('원문에 없는 수치를 표시한다', () => {
  assert.deepEqual(unverifiedNumbers(['정확도 91.20%, 12,000시간, 3개', 'Qwen2.5에서 47% 향상'], 'accuracy 91.2 on 12000 hours'), [[], ['47']]);
});

test('Claude 호출: 스키마·거절 대체 옵션을 보내고, 잘린 응답은 저장하지 않는다', async () => {
  const http = await import('node:http');
  let seen, stop = 'end_turn';
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    seen = { body: JSON.parse(raw), beta: req.headers['anthropic-beta'], path: req.url };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '{"a":"b"}' } });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 5 } });
    ev('message_stop', {}); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
  process.env.ANTHROPIC_API_KEY = 'test-only';
  const { generate, strayWords } = await import('../lib/llm.mjs');
  const ask = () => generate({ engine: 'claude', system: 's', prompt: 'p', schema: { type: 'object' } });
  assert.deepEqual((await ask()).data, { a: 'b' });
  assert.equal(seen.body.fallbacks, 'default');
  assert.match(seen.beta, /server-side-fallback/);
  assert.equal(seen.body.output_config.format.type, 'json_schema');
  stop = 'max_tokens';
  await assert.rejects(ask(), /끝내지 못했습니다/);
  srv.close();
  assert.deepEqual(strayWords({ a: '스위스 에пил시 센터', b: '뇌전증 EEG 1.4 cm³' }), ['에пил시']);
});

test('Claude 인증: 빈 키는 없는 것으로 보고, 켜둔 채 .env를 채우면 인식한다', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { claudeReady } = await import('../lib/llm.mjs');
  const dir = mkdtempSync(join((await import('node:os')).tmpdir(), 'pp-'));
  const keep = { ...process.env };
  try {
    delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.ANTHROPIC_CONFIG_DIR = join(dir, 'login');
    writeFileSync(join(dir, '.env'), 'ANTHROPIC_API_KEY=\n');
    assert.equal(claudeReady(dir), false);
    mkdirSync(join(dir, 'login', 'credentials'), { recursive: true });
    writeFileSync(join(dir, 'login', 'credentials', 'default.json'), '{}');
    assert.equal(claudeReady(dir), true);
    process.env.ANTHROPIC_CONFIG_DIR = join(dir, 'none');
    writeFileSync(join(dir, '.env'), 'ANTHROPIC_API_KEY=test-only\n');
    assert.equal(claudeReady(dir), true);
  } finally {
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CONFIG_DIR']) if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k];
  }
});

test('학회 확장: 점수가 없으면 인용으로, 인용도 없으면 비워둔다. Findings는 빼고 여러 학회의 공통 주제를 찾는다', () => {
  const cv = (year) => ({ id: `cvpr${year}`, code: 'cvpr', venue: 'CVPR', year });
  const cited = toPapers(cv(2024), [row('a', 'A', { rating: '', gs_citation: 5 }), row('b', 'B', { rating: '', gs_citation: 90 }), row('c', 'C', { rating: '', gs_citation: 9, status: 'Long Findings' })]);
  assert.deepEqual(cited.map((x) => x.pct), [25, 75]);
  assert.deepEqual(toPapers(cv(2025), [row('a', 'A', { rating: '', gs_citation: 0 }), row('b', 'B', { rating: '', gs_citation: 0 })]).map((x) => x.pct), [null, null]);

  const db = openDb(':memory:');
  const make = (share, kw, rest) => Array.from({ length: 600 }, (_, i) => row(`p${i}`, i < 600 * share ? `World models for task ${i}` : `Graph matching for task ${i}`, { keywords: kw ? (i < 600 * share ? 'world models' : 'graph matching') : null, ...rest }));
  for (const [e, share] of [[ed(2025), 0.1], [ed(2026), 0.6]]) storeEdition(db, e, toPapers(e, make(share, true)), 'x');
  // ICCV처럼 해를 건너뛰어도 직전 대회와 비교한다
  for (const [e, share] of [[cv(2023), 0.1], [cv(2025), 0.4]]) storeEdition(db, e, toPapers(e, make(share, false, { rating: '', gs_citation: 3 })), 'x');
  rebuildTopics(db); rebuildSignals(db);
  const t = new Trends(db), latest = t.landscape();
  assert.deepEqual(latest.editions.map((e) => e.id), ['iclr2026', 'cvpr2025']);
  assert.equal(latest.shared[0].topic, 'world model');
  assert.equal(latest.shared[0].cells.cvpr2025.n, 240);
  assert.equal(t.overview('cvpr2025').previous.year, 2023);
  assert.equal(t.overview('cvpr2025').edition.metric, 'citation');
  assert.deepEqual(t.landscape(2025).fields.flatMap((f) => f.venues.map((v) => v.edition.id)), ['iclr2025', 'cvpr2025']);
  assert.deepEqual(t.timeline('ICLR').map((x) => x.year), [2026]);
});

test('PubMed: 초록을 읽고 정정·사설은 뺀다. 저널은 3년 전과 비교하고 해설은 근거 번호를 요구한다', async () => {
  const { parsePubmed, journalDue } = await import('../lib/journals.mjs');
  const { briefFaults } = await import('../lib/briefs.mjs');
  const art = (id, type, ta = 'J Neural Eng') => `<PubmedArticle><MedlineCitation><PMID Version="1">${id}</PMID><Article><ArticleTitle>Speech <i>imagery</i> EEG.</ArticleTitle><ELocationID EIdType="doi" ValidYN="Y">10.1/x</ELocationID><Abstract><AbstractText Label="A">One &amp; two.</AbstractText><AbstractText>Three.</AbstractText></Abstract><AuthorList><Author><LastName>Kim</LastName><ForeName>A</ForeName></Author></AuthorList><PublicationType UI="x">${type}</PublicationType></Article><MedlineTA>${ta}</MedlineTA><KeywordList><Keyword MajorTopicYN="N">EEG</Keyword></KeywordList></MedlineCitation></PubmedArticle>`;
  const [p, ...rest] = parsePubmed(art(1, 'Journal Article') + art(2, 'Published Erratum') + art(3, 'Editorial'), 'bci');
  assert.equal(rest.length, 0);
  assert.deepEqual([p.title, p.abstract, p.area, p.keywords, p.url, p.authors], ['Speech imagery EEG', 'One & two. Three.', 'Journal of Neural Engineering', 'EEG', 'https://doi.org/10.1/x', 'A Kim']);
  const now = new Date('2026-12-26');
  assert.equal(journalDue({ year: 2023 }, { imported: '2026-01-01' }, now), false);
  assert.equal(journalDue({ year: 2026 }, { imported: '2026-12-01' }, now), true);

  const db = openDb(':memory:');
  for (let y = 2021; y <= 2026; y++) storeEdition(db, { id: `bci${y}`, venue: '뇌영상·BCI 저널', year: y, scope: 'published' }, toPapers({ id: `bci${y}`, code: 'iclr' }, [row('a', 'A')]), null);
  const t = new Trends(db);
  assert.deepEqual(['bci2026', 'bci2022', 'bci2021'].map((id) => t.previous(t.edition(id))?.year), [2023, 2021, undefined]);
  const brief = { gist: '정의다.', why: '이유다.', threads: [{ name: 'motor imagery', papers: [1] }, { name: 'speech decoding', papers: [9] }], open: '' };
  const papers = [{ title: 'Motor imagery', abstract: 'Speech decoding.' }, { title: 'B', abstract: '' }], good = { ...brief, threads: brief.threads.map((x) => ({ ...x, papers: [2] })) };
  assert.equal(briefFaults(brief, papers).length, 1);
  assert.equal(briefFaults(good, papers).length, 0);
  assert.equal(briefFaults({ ...good, gist: '오프폴리시 학습이다.' }, papers).length, 1);
  assert.equal(briefFaults({ ...good, threads: [good.threads[0], { name: '반례 가치', papers: [1] }] }, papers).length, 1);
});

test('우선순위: 제목에서 다룬 논문이 스치듯 언급한 논문보다 위에 오고, 약어도 센다. 함께 다루는 주제로 묶는다', async () => {
  const { rank, mentions, cluster } = await import('../lib/focus.mjs');
  assert.equal(mentions('Brain-computer interfaces (BCIs) help. BCI users like BCI.', 'brain computer interface'), 3);
  assert.equal(mentions('Foundation models for EEG and an EEG foundation model', 'EEG foundation model'), 2);
  const p = (key, title, abstract, x = {}) => ({ key, title, abstract, edition: 'arxiv', published: '2026-12-20', matches: ['brain computer interface'], ...x });
  const out = rank([p('weak', 'Copyright impulses', 'Even a brain-computer interface matters.', { upvotes: 5 }), p('main', 'A brain-computer interface for speech', 'We build a brain-computer interface with world models.')], [{ topic: 'world model', label: 'world models' }], new Date('2026-12-26'));
  assert.deepEqual(out.map((x) => [x.key, x.weak]), [['main', false], ['weak', true]]);
  assert.equal(out[0].why.length, 2);
  const many = Array.from({ length: 12 }, (_, i) => p(`k${i}`, i < 4 ? `Motor imagery ${i}` : `Other ${i}`, 'x'));
  const c = cluster(many, [{ topic: 'motor imagery', label: 'motor imagery', idf: 5 }, { topic: 'brain', label: 'brain', idf: 9 }], ['brain computer interface']);
  assert.deepEqual([c.groups.map((g) => [g.label, g.papers.length]), c.rest.length], [[['motor imagery', 4]], 8]);
});

test('해설의 갈래 이름은 논문 제목을 옮겨 적으면 안 된다', async () => {
  const { copied, badName } = await import('../lib/briefs.mjs');
  assert.equal(badName('FlowWAM', [{ title: 'FlowWAM: Optical flow', abstract: '' }]), true);
  assert.equal(badName('Optical flow', [{ title: 'FlowWAM: Optical flow', abstract: '' }]), false);
  const papers = [{ title: 'Hidden in Memory: Sleeper Memory Poisoning in LLM Agents' }];
  assert.equal(copied('Hidden in Memory: Sleeper Memory Poisoning', papers), true);
  assert.equal(copied('memory poisoning', papers), false);
});

test('해설의 뜻풀이: 정의 문장만 근거로 고르고, 한계 이야기와 잘못 옮긴 용어 이름은 뗀다', async () => {
  const { definitions, tidy, gistFaults, nameChoices } = await import('../lib/briefs.mjs');
  const papers = ['The VLA predicts it from the primary camera alone and needs no additional camera at deployment.',
    'Vision-language-action models (VLAs) map visual observations and language instructions to robot actions, yet they remain slow.',
    'VLAs are increasingly popular and are rapidly becoming a mainstream paradigm in robotics research today.'].map((abstract, i) => ({ key: String(i), abstract }));
  const found = definitions('vla', papers).filter((q) => q.score < 10);
  assert.deepEqual(found.map((q) => q.line), ['Vision-language-action models (VLAs) map visual observations and language instructions to robot actions.']);
  assert.equal(tidy('차분 언어 모델은 마스킹된 글을 되돌려 텍스트를 생성합니다'), '마스킹된 글을 되돌려 텍스트를 생성한다.');
  assert.equal(tidy('토크나이저 없이 학습했습니다. 실내에서도 통합니다.', false), 'tokenizer 없이 학습했다. 실내에서도 통한다.');
  assert.equal(tidy('결과를 보여줍니다. 차이가 아닙니다. 높아 보입니다. 새 방법입니다.', false), '결과를 보여준다. 차이가 아니다. 높아 보인다. 새 방법이다.');
  assert.equal(tidy('코딩 에이전트는 저장소를 작동하게 하는 모델이다.'), '저장소를 작동하게 하는 모델이다.');
  assert.equal(tidy('그룹 상대 정책 최적화 (GRPO) 는 여러 답을 견주는 알고리즘이다.'), '여러 답을 견주는 알고리즘이다.');
  assert.equal(tidy('뇌의 신경 활동을 조절하는 자극 방법이다.'), '뇌의 신경 활동을 조절하는 자극 방법이다.');
  const { spaced } = await import('../lib/briefs.mjs');
  assert.equal(spaced('LR-JEPA 는 20 가지 과제에서 80 만 시간의 EEG 를 쓴다.'), 'LR-JEPA는 20가지 과제에서 80만 시간의 EEG를 쓴다.');
  assert.equal(gistFaults({ gist: '대규모 언어 모델의 후 훈련을 위해 critic 없이 사용한다.' }, '').length, 1);
  assert.equal(gistFaults({ gist: '병렬로 생성하지만 아직 이득이 명확하지 않다.' }, '').length, 1);
  const vocabulary = [{ topic: 'memory poisoning', label: 'memory poisoning', idf: 5 }, { topic: 'llm agent', label: 'LLM agents', idf: 9 }, { topic: 'world model', label: 'world models', idf: 9 }];
  assert.deepEqual(nameChoices({ papers: [1] }, [{ title: 'Sleeper Memory Poisoning in LLM Agents', abstract: 'x' }], vocabulary, 'llm agent'), ['memory poisoning']);
});

test('주간 브리핑: 월요일에 시작하고, 직전 몇 주보다 자주 나온 주제만 고른다. 근거 없는 글은 다시 쓰게 한다', async () => {
  const { weekOf, defaultWeek, addDays, risingTopics, textFaults, findings, arrival } = await import('../lib/weekly.mjs');
  assert.deepEqual([weekOf('2026-12-27'), weekOf('2026-12-28'), weekOf('2027-01-01')], ['2026-12-21', '2026-12-28', '2026-12-28']);
  assert.deepEqual([defaultWeek('2026-12-30'), defaultWeek('2026-12-31'), addDays('2026-12-28', 7)], ['2026-12-21', '2026-12-28', '2027-01-04']);
  const p = (title) => ({ title, abstract: 'x' }), many = (n, title) => Array.from({ length: n }, () => p(title));
  const topics = [{ topic: 'world model', label: 'world models' }, { topic: 'policy distillation', label: 'policy distillation' }, { topic: 'agent', label: 'agent' }];
  const rising = risingTopics([...many(10, 'World models agent'), ...many(5, 'Policy distillation'), ...many(35, 'Other')], [...many(3, 'World model'), ...many(15, 'Policy distillation'), ...many(132, 'Other')], topics);
  assert.deepEqual(rising.map((t) => [t.label, t.n]), [['world models', 10]]);
  const ed = { total: 1000, metric: null, titlesOnly: true };
  assert.deepEqual([arrival(undefined, ed), arrival(ed, { ...ed, titlesOnly: false }), arrival(ed, { ...ed, metric: 'review' }), arrival(ed, { ...ed, total: 1100 }), arrival(ed, ed)],
    ['논문 1,000편이 새로 올라왔습니다', '초록이 공개되어 비교할 수 있게 됐습니다', '리뷰 점수가 공개됐습니다', '논문이 1,000편에서 1,100편으로 늘었습니다', null]);
  const source = 'Accuracy is 91.2% on 250,000 hours.';
  const { foundFaults } = await import('../lib/weekly.mjs'), scaled = 'Pretraining data from 56k to 800k hours and 108M parameters improve accuracy, whereas nine tasks do not.';
  assert.deepEqual(textFaults('학습 시간을 5만 6천 시간에서 80만 시간으로 늘렸더니 정확도가 오른다.', scaled), []);
  assert.equal(textFaults('학습 시간을 5만 7천 시간에서 80만 시간으로 늘렸더니 정확도가 오른다.', scaled).length, 1);
  assert.equal(foundFaults('학습 자료를 늘릴수록 모든 과제에서 정확도가 오른다.', scaled, scaled).length, 2, '원문에 없는 "모든"과 사라진 대조를 잡는다');
  const { wrongFaults } = await import('../lib/weekly.mjs'), ranked = 'Our largest model has the best average rank of 19 models (4.8, against 5.5 for LaBraM).';
  assert.equal(wrongFaults('가장 큰 모델이 평균 순위 19를 기록했다.', ranked, ranked).length, 1, '개수를 순위로 읽은 것');
  assert.deepEqual(wrongFaults('19개 모델 가운데 평균 순위가 4.8로 가장 좋았다.', ranked, ranked), []);
  assert.equal(wrongFaults('spiking 인코더 NeuroBase를 만들었다.', 'A spiking encoder.', 'A spiking encoder.').length, 1, '원문에 없는 이름');
  assert.equal(wrongFaults('자립학습으로 배운다.', 'A self-supervised model.', 'A self-supervised model.').length, 1, '자주 틀리는 옮김');
  const reach = 'The encoder reaches a word error rate of 10.11% and every input receives the same tokens.';
  assert.equal(wrongFaults('단어 오류율을 10.11% 낮췄다.', reach, reach).length, 1, '도달한 값을 줄어든 폭으로 읽은 것');
  assert.deepEqual(wrongFaults('단어 오류율을 10.11%까지 낮췄다.', reach, reach), []);
  assert.equal(wrongFaults('입력마다 다른 token을 받는다.', reach, reach).length, 1, 'same을 다르다고 한 것');
  assert.deepEqual(foundFaults('사전 학습 자료를 늘리면 정확도가 오르지만 9개 과제는 그렇지 않았다.', scaled, scaled), []);
  const solved = 'The untrained base models solve only 3 to 6% of the harder puzzles.';
  assert.equal(wrongFaults('풀리지 않는 퍼즐이 3~6%뿐이다.', solved, solved).length, 1, '푼 비율을 못 푼 비율로 뒤집은 것');
  assert.deepEqual(wrongFaults('학습하지 않은 모델은 어려운 퍼즐을 3~6%만 풀었다.', solved, solved), []);
  assert.deepEqual(textFaults('EEG 25만 시간으로 학습해 정확도가 91.2%까지 오른다.', source), []);
  assert.deepEqual(findings('We test an idea here now. We use EEG recordings. Across sessions the test was inconclusive. It helps and improves within a session. We release code showing the best result.').options, [2, 3]);
  assert.equal(textFaults('EEG 데이터를 모아 학습했더니 정확도가 95%까지 오른다.', source).length, 1);
});

test('논문 분석: 인용을 살려 문장을 나누고 기여·근거·차이를 본문에서 찾는다', () => {
  const html = `<article class="ltx_document"><h2 class="ltx_title ltx_title_section">Introduction</h2><p>Existing methods ignore coupling between channels in long recordings <cite class="ltx_cite"><a href="#bib.bib1">1</a></cite>. Our contributions are as follows:</p>
<p>We introduce CHORD, a state-space model that couples latent channels through a shared core.</p><p>The rest of this paper is organized as follows and Section 2 has details.</p>
<h2 class="ltx_title ltx_title_section">Experiments</h2><p>To assess the shared core, we ablate the channel coupling of the state-space model. Removing the shared core coupling reduced accuracy by 3.1 points on latent channels.</p>
<h2 class="ltx_title ltx_title_section">References</h2><ul><li id="bib.bib1" class="ltx_bibitem"><span class="ltx_bibblock">A. Kim. Channel Coupling in Long Brain Recordings. In ICLR, 2025.</span></li></ul></article>`;
  const all = sentences(parseSections(html, { cites: true })), said = claims(all);
  assert.deepEqual(said.map((x) => x.text), ['We introduce CHORD, a state-space model that couples latent channels through a shared core.']);
  assert.match(support(said[0].text, all)[0].text, /^Removing the shared core/);
  assert.equal(support(said[0].text, all).length, 1, '실험 설정을 말하는 문장은 근거가 아니다');
  assert.deepEqual(contrasts(all)[0].refs, ['bib.bib1']);
  assert.ok(!/⟦/.test(all.map((x) => x.text).join()));
  assert.ok(!/⟦/.test(parseSections(html).map((x) => x.text).join()), '요약용 본문에는 인용 표시가 없다');
  const db = openDb(':memory:');
  storeEdition(db, ed(2025), toPapers(ed(2025), [row('a', 'Channel Coupling in Long Brain Recordings'), row('b', 'Channel Coupling')]), 'x');
  assert.deepEqual([...linkReferences(db, parseReferences(html)).keys()], ['bib.bib1']);
});

test('논문 분석: 핵심 용어는 글에 있는 일반 용어만 쓰고, 센 수로만 나눈다', () => {
  const p = { title: 'CHORD: A State-Space EEG Model', abstract: 'We use low-rank coupling.' };
  assert.ok(usableTerm('state space', p, '')); assert.ok(usableTerm('low-rank coupling', p, ''));
  assert.ok(!usableTerm('CHORD', p, 'We introduce CHORD.')); assert.ok(!usableTerm('diffusion model', p, ''));
  assert.deepEqual([null, 0, 10, 11].map((together) => footed({ together })), ['unknown', 'open', 'partial', 'known']);
  assert.equal(when({ edition: 'iclr2027' }), '2026-09'); assert.equal(when({ edition: 'arxiv', published: '2026-12-03' }), '2026-12');
  assert.match(didLine('Many EEG models exist in the literature today. We propose a coupled model for long recordings. It improves accuracy by a lot here.', 'x'), /^We propose/);
  const one = (key, refs) => ({ key, title: key, contributions: [{ kind: 'method', text: '가', quote: 'a' }], refs: refs.map((k) => ({ key: k })) });
  const s = synthesize([one('p', ['r', 'r', 'q']), one('o', ['r', null])]);
  assert.deepEqual(s.roots.map((r) => [r.key, r.by.length]), [['r', 2]]); assert.equal(s.kinds[0].items.length, 2);
});

test('지금 이슈는 같은 이름을 합치고, 겹치는 이슈를 빼고, 추천 한 편이 순위를 독차지하지 못한다', async () => {
  const { findIssues } = await import('../lib/issues.mjs');
  const mk = (n, title, upvotes, hf_date = '2026-12-20') => Array.from({ length: n }, (_, i) => ({ key: `${title}${hf_date}${i}`, title: `${title} ${i}`, abstract: '', upvotes, hf_date }));
  const topics = [['world model', 'world models', 6], ['world modeling', 'world modeling', 8], ['coding agent', 'coding agents', 7], ['repository coding agent', 'repository coding agents', 9], ['benchmarking', 'benchmarking', 4], ['rare topic', 'rare topic', 9]].map(([topic, label, idf]) => ({ topic, label, idf }));
  const d = findIssues([...mk(3, 'World models', 30), ...mk(3, 'World modeling', 30), ...mk(5, 'Repository coding agents', 25), ...mk(1, 'Coding agent', 900), ...mk(9, 'Benchmarking', 90), ...mk(4, 'Rare topic', 90), ...mk(2, 'World models', 5, '2026-11-20')], topics, '2026-12-30');
  assert.deepEqual(d.issues.map((x) => x.topic), ['coding agent', 'world model']);
  assert.equal(d.issues[0].score, 225); // 25×5 + 900은 100까지만
  assert.equal(d.issues[1].label, 'world models');
  assert.equal(d.issues[1].n, 6);
  assert.equal(d.issues[1].before, 2);
});

test('한글과 섞여 깨진 영어 단어는 원문에 하나뿐일 때만 되돌린다', async () => {
  const { mended, spaced } = await import('../lib/briefs.mjs');
  assert.equal(mended('코arse mesh를 쓴다', 'Coarse meshes, sparse views'), 'coarse mesh를 쓴다');
  assert.equal(mended('코arse mesh를 쓴다', 'no such word'), '코arse mesh를 쓴다');
  assert.equal(mended('스펙ulative decoding', 'speculative decoding, cumulative'), 'speculative decoding');
  assert.equal(mended('새 world model을', 'world models'), '새 world model을');
  const { gistFaults } = await import('../lib/briefs.mjs');
  assert.ok(gistFaults({ gist: '도구를 불러 복잡한 문제를 푸는 것을 목표로 하는 모델이다.\n\n**핵심**: 모델이다.' }, 'x').some((f) => f.includes('한 문장')));
  assert.equal(spaced('mesh 나 3D proxy'), 'mesh나 3D proxy');
});
