// 논문 분석은 검색이 많아 화면을 멈추게 할 수 있으므로 별도 스레드에서 돌린다
import { parentPort, workerData } from 'node:worker_threads';
import { analyze } from './analyze.mjs';
import { openDb } from './db.mjs';

const db = openDb(), put = db.prepare('UPDATE analyses SET json = ?, model = ? WHERE key = ?');
try {
  const paper = db.prepare('SELECT * FROM papers WHERE key = ?').get(workerData.key);
  const { data, model } = await analyze(db, paper, workerData.engine, { step: (step) => parentPort.postMessage({ step }), save: (d, m) => { put.run(JSON.stringify(d), m, workerData.key); parentPort.postMessage({ saved: true }); } });
  put.run(JSON.stringify(data), model, workerData.key);
  parentPort.postMessage({ done: true });
} catch (e) { parentPort.postMessage({ done: true, error: e.message }); }
