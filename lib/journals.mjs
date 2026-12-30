// 뇌과학 저널 논문: PubMed에서 초록을, NIH iCite에서 인용 수를 받는다. 저널과 연도로 묶어 학회 한 회차처럼 다룬다.
import { decodeEntities } from './text.mjs';
import { assignPercentiles, metricOf } from './conferences.mjs';

const API = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const SETS = {
  neuro: { venue: '뇌과학 저널', journals: { 'Nat Neurosci': 'Nature Neuroscience', Neuron: 'Neuron', 'J Neurosci': 'Journal of Neuroscience', Brain: 'Brain', 'Nat Hum Behav': 'Nature Human Behaviour', 'Trends Cogn Sci': 'Trends in Cognitive Sciences' } },
  bci: { venue: '뇌영상·BCI 저널', journals: { Neuroimage: 'NeuroImage', 'Imaging Neurosci (Camb)': 'Imaging Neuroscience', 'J Neural Eng': 'Journal of Neural Engineering', 'IEEE Trans Neural Syst Rehabil Eng': 'IEEE TNSRE' } },
};
export const JOURNAL_VENUES = Object.fromEntries(Object.entries(SETS).map(([k, v]) => [k, v.venue]));
const FIRST_YEAR = 2021, FRESH_DAYS = 7;

export function journalEditions(year = new Date().getFullYear()) {
  const out = [];
  for (const [code, { venue }] of Object.entries(SETS)) for (let y = year; y >= FIRST_YEAR; y--) out.push({ id: `${code}${y}`, code, venue, year: y, scope: 'published' });
  return out;
}
/** 지난해와 올해 것은 계속 늘어나므로 일주일마다 다시 본다. */
export const journalDue = (ed, have, now = new Date()) => !have || (ed.year >= now.getFullYear() - 1 && now - new Date(have.imported) > FRESH_DAYS * 864e5);

// 키 없이 쓰는 PubMed는 초당 3번까지만 받는다
let slot = 0;
async function ask(path, body) {
  for (let i = 0; ; i++) {
    const at = Math.max(Date.now(), slot);
    slot = at + 380;
    await new Promise((r) => setTimeout(r, at - Date.now()));
    try {
      const res = await fetch(`${API}/${path}`, { method: 'POST', body: new URLSearchParams({ db: 'pubmed', ...body }), signal: AbortSignal.timeout(90_000) });
      const text = await res.text();
      if (res.ok && !/API rate limit exceeded/.test(text.slice(0, 300))) return text;
      throw new Error(`PubMed HTTP ${res.status}`);
    } catch (e) { if (i === 3) throw e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
}

export async function journalIds(ed) {
  const ta = Object.keys(SETS[ed.code].journals).map((j) => `"${j}"[ta]`).join(' OR ');
  const { esearchresult: r } = JSON.parse(await ask('esearch.fcgi', { retmode: 'json', retmax: '9999', term: `(${ta}) AND ${ed.year}[dp] AND hasabstract` }));
  if (!Array.isArray(r?.idlist)) throw new Error(`${ed.id}: PubMed 응답이 비어 있습니다`);
  return r.idlist;
}

async function citations(ids) {
  try {
    const res = await fetch(`https://icite.od.nih.gov/api/pubs?pmids=${ids.join(',')}&fl=pmid,citation_count`, { signal: AbortSignal.timeout(60_000) });
    return new Map((await res.json()).data.map((d) => [String(d.pmid), d.citation_count]));
  } catch { return new Map(); } // 인용 수가 없어도 논문은 저장한다
}

const clean = (s) => decodeEntities((s ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const all = (xml, re) => [...xml.matchAll(re)].map((m) => m[1]);

export function parsePubmed(xml, code) {
  const names = SETS[code].journals, out = [];
  for (const a of all(xml, /<PubmedArticle>(.*?)<\/PubmedArticle>/gs)) {
    const one = (re) => a.match(re)?.[1];
    const types = all(a, /<PublicationType [^>]*>([^<]+)</g);
    if (types.some((t) => /erratum|comment|editorial|news|retract|letter|biography/i.test(t))) continue;
    const pmid = one(/<PMID[^>]*>(\d+)</), title = clean(one(/<ArticleTitle[^>]*>(.*?)<\/ArticleTitle>/s)).replace(/\.$/, '');
    const abstract = clean(all(one(/<Abstract>(.*?)<\/Abstract>/s) ?? '', /<AbstractText[^>]*>(.*?)<\/AbstractText>/gs).join(' '));
    if (!title || !abstract) continue;
    const doi = one(/<ELocationID EIdType="doi"[^>]*>([^<]+)</);
    out.push({
      pmid, title, abstract, keywords: all(a, /<Keyword [^>]*>(.*?)<\/Keyword>/gs).map(clean).join('; ') || null,
      area: names[one(/<MedlineTA>([^<]+)</)] ?? null, status: types.includes('Review') ? 'Review' : null,
      authors: [...(one(/<AuthorList.*?>(.*?)<\/AuthorList>/s) ?? '').matchAll(/<LastName>([^<]+)<\/LastName>(?:<ForeName>([^<]+)<)?/g)].map((m) => clean(`${m[2] ?? ''} ${m[1]}`)).join(', ') || null,
      url: doi ? `https://doi.org/${decodeEntities(doi)}` : `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    });
  }
  return out;
}

export async function downloadJournals(ed) {
  const ids = await journalIds(ed), jobs = [];
  for (let i = 0; i < ids.length; i += 250) jobs.push(ids.slice(i, i + 250));
  const papers = [];
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let part; (part = jobs.shift());) {
      const [xml, cited] = await Promise.all([ask('efetch.fcgi', { retmode: 'xml', id: part.join(',') }), citations(part)]);
      for (const p of parsePubmed(xml, ed.code)) papers.push({ ...p, key: `${ed.id}:${p.pmid}`, citations: cited.get(p.pmid) ?? null,
        rating: null, spread: null, scores: null, soundness: null, contribution: null, presentation: null, pct: null });
    }
  }));
  // 저널마다 인용 규모가 달라 같은 저널·같은 해 안에서만 순위를 매긴다
  if (metricOf(papers)) for (const name of new Set(papers.map((p) => p.area))) assignPercentiles(papers.filter((p) => p.area === name), 'citations');
  return papers;
}
