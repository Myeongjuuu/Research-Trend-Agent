import { parentPort } from 'node:worker_threads';
import { openDb } from './db.mjs';
import { listEditions, fetchEtag, downloadEdition, toPapers, storeEdition } from './conferences.mjs';
import { journalEditions, journalDue, downloadJournals } from './journals.mjs';
import { rebuildTopics, rebuildSignals } from './topics.mjs';

const db = openDb();
const say = (message) => parentPort.postMessage({ message });
const errors = [];
try {
  say('학회 목록 확인 중');
  const have = new Map(db.prepare('SELECT id, etag FROM editions').all().map((r) => [r.id, r.etag]));
  const checks = await Promise.all((await listEditions()).map(async (ed) => {
    try { return { ed, etag: await fetchEtag(ed) }; } catch (e) { errors.push(e.message); return null; }
  }));
  const todo = checks.filter((c) => c && (!have.has(c.ed.id) || have.get(c.ed.id) !== c.etag)).sort((a, b) => b.ed.year - a.ed.year);
  let done = 0;
  // 앞으로 받을 세 개를 미리 받아둔다. 저장은 순서대로 한다.
  const jobs = [];
  const ahead = (i) => { if (todo[i] && !jobs[i]) { jobs[i] = downloadEdition(todo[i].ed); jobs[i].catch(() => {}); } };
  for (const [i, { ed, etag }] of todo.entries()) {
    for (let k = i; k < i + 4; k++) ahead(k);
    say(`${ed.venue} ${ed.year} 받는 중 (${++done}/${todo.length})`);
    try {
      const papers = toPapers(ed, await jobs[i]);
      jobs[i] = true;
      if (!papers.length) throw new Error(`${ed.id}: 논문이 비어 있습니다`);
      storeEdition(db, ed, papers, etag);
    } catch (e) { errors.push(e.message); }
  }
  const stored = new Map(db.prepare('SELECT id, imported FROM editions').all().map((r) => [r.id, r]));
  const journals = journalEditions().filter((ed) => journalDue(ed, stored.get(ed.id)));
  let fresh = 0;
  for (const [i, ed] of journals.entries()) {
    say(`${ed.venue} ${ed.year} 받는 중 (${i + 1}/${journals.length})`);
    try {
      const papers = await downloadJournals(ed);
      // 연초에는 올해 논문이 거의 없어 비교가 되지 않는다
      if (papers.length < 200) continue;
      storeEdition(db, ed, papers, null);
      fresh++;
    } catch (e) { errors.push(e.message); }
  }
  const topics = db.prepare('SELECT count(*) n FROM topics').get().n;
  if (todo.length || fresh || !topics) {
    say('주제 분석 중');
    rebuildTopics(db);
    rebuildSignals(db);
  }
  parentPort.postMessage({ done: true, changed: todo.length + fresh > 0 || !topics, errors });
} catch (e) {
  parentPort.postMessage({ done: true, changed: false, errors: [...errors, e.message] });
} finally {
  db.close();
}
