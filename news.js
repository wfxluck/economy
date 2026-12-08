const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const pending = new Map();
const directory = path.join(__dirname, 'data', 'news');
const entities = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", emsp: ' ', ensp: ' ' };

function clean(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (original, key) => {
    if (!key.startsWith('#')) return entities[key.toLowerCase()] ?? original;
    const point = /^#x/i.test(key) ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
  }).replace(/<\/?(?:em|strong|b|mark)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ').replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/gu, ' ').trim();
}

async function readPayload(response) {
  const body = (await response.text()).trim();
  const wrapped = /^(?:\/\*\s*\*\/\s*)?[A-Za-z_$][\w$]*\s*\(([\s\S]*)\)\s*;?$/.exec(body);
  return JSON.parse(wrapped ? wrapped[1] : body);
}

async function download(query) {
  const url = new URL('https://search-api-web.eastmoney.com/search/jsonp');
  const callback = 'marketNews';
  const params = { uid: '', keyword: query, type: ['cmsArticleWeb'], client: 'web', clientType: 'web', clientVersion: 'curr',
    param: { cmsArticleWeb: { searchScope: 'default', sort: 'default', pageIndex: 1, pageSize: 20, preTag: '<em>', postTag: '</em>' } } };
  url.search = new URLSearchParams({ cb: callback, param: JSON.stringify(params), _: String(Date.now()) });
  const response = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { Referer: 'https://so.eastmoney.com/', 'User-Agent': 'Mozilla/5.0', Accept: '*/*' } });
  if (!response.ok) throw Error('新闻源 HTTP ' + response.status);
  const result = await readPayload(response);
  const rows = result.result?.cmsArticleWeb;
  if (!Array.isArray(rows)) throw Error('新闻源返回格式异常');
  return rows;
}

function parseRow(raw) {
  const title = clean(raw.title ?? raw.art_title);
  const summary = clean(raw.content ?? raw.art_content ?? raw.intro);
  const published = clean(raw.date ?? raw.showTime ?? raw.showtime);
  const link = raw.url ?? raw.articleUrl;
  if (!title || !/^https?:\/\//i.test(link || '')) return null;
  let url;
  try { url = new URL(link); } catch { return null; }
  return { title, summary, published, url: url.href, publisher: clean(raw.mediaName ?? raw.source), raw };
}

async function fetchList(url, referer, field) {
  const response = await fetch(url, { headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const payload = await readPayload(response);
  const rows = payload?.[field];
  if (!Array.isArray(rows)) throw Error(url.hostname + ' 缺少列表字段 ' + field + '，返回字段 ' + Object.keys(payload || {}).slice(0, 10).join(', '));
  return rows;
}

async function announcements(query) {
  const url = new URL('https://www.cninfo.com.cn/new/fulltextSearch/full');
  url.search = new URLSearchParams({ searchkey: query, pageNum: '1', pageSize: '20', isfulltext: 'false' });
  return fetchList(url, 'https://www.cninfo.com.cn/', 'announcements');
}

async function reports(query) {
  const url = new URL('https://reportapi.eastmoney.com/report/list');
  const now = new Date();
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(now.getUTCFullYear() - 1);
  const isCode = /^\d{6}$/.test(query);
  url.search = new URLSearchParams({ code: isCode ? query : '*', qType: '0', industryCode: '*',
    beginTime: cutoff.toISOString().slice(0, 10), endTime: now.toISOString().slice(0, 10),
    pageNo: '1', pageSize: isCode ? '20' : '100' });
  const rows = await fetchList(url, 'https://data.eastmoney.com/', 'data');
  return rows.filter(row => isCode ? row.stockCode === query :
    [row.title, row.stockName, row.orgSName].some(value => clean(value).toLowerCase().includes(query.toLowerCase())));
}

const sources = {
  market: { name: '新浪财经 · 股票频道', async download() {
    const response = await fetch('https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&num=20&page=1', {
      signal: AbortSignal.timeout(9000), headers: { Referer: 'https://finance.sina.com.cn/' }
    });
    if (!response.ok) throw Error('新浪财经 HTTP ' + response.status);
    const rows = (await readPayload(response)).result?.data;
    if (!Array.isArray(rows)) throw Error('新浪财经返回格式异常');
    return rows;
  }, parse(raw) {
    const item = parseRow(raw);
    if (!item) return null;
    const stamp = Number(raw.ctime);
    if (stamp > 0 && Number.isFinite(stamp)) item.published = new Date(stamp * 1000).toISOString();
    item.publisher = clean(raw.media_name || raw.wap_media_name) || '新浪财经';
    return item;
  } },
  news: { name: '东方财富新闻', download, parse: parseRow },
  announcement: { name: '巨潮资讯公告', download: announcements, parse(raw) {
    const title = clean(raw.announcementTitle);
    if (!title || !raw.announcementId) return null;
    const time = Number(raw.announcementTime);
    const published = time > 0 && Number.isFinite(time) ? new Date(time).toISOString() : '';
    const url = new URL('https://www.cninfo.com.cn/new/disclosure/detail');
    url.search = new URLSearchParams({ stockCode: raw.secCode || '', announcementId: raw.announcementId, orgId: raw.orgId || '' });
    return { title, summary: clean(raw.announcementContent) || title, published, url: url.href,
      publisher: clean(raw.secName), stockCode: raw.secCode, raw };
  } },
  report: { name: '东方财富个股研报', download: reports, parse(raw) {
    const title = clean(raw.title);
    if (!title || !/^[a-z0-9]+$/i.test(raw.infoCode || '')) return null;
    return { title, summary: [title, clean(raw.emRatingName)].filter(Boolean).join(' · '),
      published: clean(raw.publishDate), publisher: clean(raw.orgSName), stockCode: raw.stockCode,
      url: 'https://data.eastmoney.com/report/info/' + raw.infoCode + '.html', raw };
  } },
};

async function collect(query, type) {
  const source = sources[type];
  const folder = type === 'news' ? directory : path.join(directory, type);
  const file = path.join(folder, createHash('sha256').update(query).digest('hex') + '.json');
  let previous;
  try { previous = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous && Date.now() - Date.parse(previous.fetchedAt) < 300000) return { ...previous, mode: 'cached' };
  let rows, articles;
  try {
    rows = await source.download(query);
    articles = rows.map(source.parse).filter(Boolean);
    if (rows.length && !articles.length) throw Error('接口缺少可用的新闻摘要或原文链接');
  } catch (error) {
    if (previous) return { ...previous, mode: 'offline' };
    throw Error('东方财富新闻暂时无法读取，请稍后重试。', { cause: error });
  }
  const items = [], links = new Set(), titles = new Set();
  for (const article of [...articles, ...(previous?.items || [])]) {
    const url = new URL(article.url);
    const key = type === 'announcement' ? article.raw.announcementId : url.origin + url.pathname + (url.pathname.endsWith('/') ? url.search : '');
    const headline = article.published.slice(0, 10) + '|' + article.title.replace(/\s+/g, '');
    if (links.has(key) || titles.has(headline)) continue;
    links.add(key);
    titles.add(headline);
    items.push(article);
  }
  const snapshot = { query, source: source.name, fetchedAt: new Date().toISOString(), received: rows.length, items };
  await fs.mkdir(folder, { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(snapshot, null, 2));
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
  return { ...snapshot, mode: 'live' };
}

async function search(query, type = 'news', options = {}) {
  const normalized = query.trim().replace(/^(?:SH|SZ|BJ)(\d{6})$/i, '$1').replace(/^(\d{6})\.(?:SH|SZ|BJ)$/i, '$1');
  const key = type + ':' + normalized;
  if (!pending.has(key)) pending.set(key, collect(normalized, type).finally(() => pending.delete(key)));
  const snapshot = await pending.get(key);
  const date = options.date || '';
  const pageSize = Math.max(1, Math.min(50, Number(options.pageSize) || 5));
  const allItems = [...snapshot.items].sort((left, right) => {
    const leftTime = Date.parse(left.published) || 0;
    const rightTime = Date.parse(right.published) || 0;
    return rightTime - leftTime;
  }).filter(item => !date || item.published.slice(0, 10) === date);
  const pageCount = Math.max(1, Math.ceil(allItems.length / pageSize));
  const page = Math.max(1, Math.min(pageCount, Number(options.page) || 1));
  return { ...snapshot, date, page, pageSize, total: allItems.length, pageCount,
    items: allItems.slice((page - 1) * pageSize, page * pageSize) };
}
module.exports = { search };
