const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const host = '0.0.0.0';
const port = Number(process.env.PORT) || 22928;
const pagePath = path.join(__dirname, 'index.html');
const knownStocks = {
  SZ399001: { name: '深证成指', market: '深圳市场', price: 10398.5, change_pct: 0.68 },
  SH600519: { name: '贵州茅台', market: '上海市场', price: 1468.2, change_pct: 1.26 },
  SZ000001: { name: '平安银行', market: '深圳市场', price: 11.42, change_pct: -0.52 },
  SZ300750: { name: '宁德时代', market: '深圳市场', price: 248.6, change_pct: 1.83 },
  SZ002594: { name: '比亚迪', market: '深圳市场', price: 326.8, change_pct: -0.74 },
  SH600036: { name: '招商银行', market: '上海市场', price: 39.52, change_pct: 0.41 },
  SH601318: { name: '中国平安', market: '上海市场', price: 58.16, change_pct: 0.92 },
  SZ000333: { name: '美的集团', market: '深圳市场', price: 74.35, change_pct: 0.56 },
  SH688981: { name: '中芯国际', market: '上海市场', price: 96.72, change_pct: -1.08 },
  SH601899: { name: '紫金矿业', market: '上海市场', price: 17.84, change_pct: 2.14 },
  SH603259: { name: '药明康德', market: '上海市场', price: 61.28, change_pct: -0.63 },
  AAPL: { name: '苹果公司', market: 'NASDAQ', price: 271.4, change_pct: 0.37 },
  NVDA: { name: '英伟达', market: 'NASDAQ', price: 186.25, change_pct: -1.14 },
};

function stableRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function stockFor(symbol) {
  if (knownStocks[symbol]) return { symbol, ...knownStocks[symbol] };
  const seed = [...symbol].reduce((sum, char, index) => sum + (index + 1) * char.codePointAt(0), 0);
  const random = stableRandom(seed);
  return {
    symbol,
    name: `${symbol} 指数`,
    market: '模拟市场',
    price: Number((12 + random() * 968).toFixed(2)),
    change_pct: Number((-2.8 + random() * 5.6).toFixed(2)),
  };
}

function json(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  response.end(body);
}

async function marketHistory(symbol, range) {
  const match = /^(SH|SZ|BJ)?(\d{6})$/.exec(symbol);
  let ticker = symbol;
  if (match) {
    const exchange = match[1] || (/^[69]/.test(symbol) ? 'SH' : /^[48]/.test(symbol) ? 'BJ' : 'SZ');
    ticker = match[2] + '.' + (exchange === 'SH' ? 'SS' : exchange);
  }
  const [interval, period] = { '1D':['1m','1d'], daily:['1d','6mo'], weekly:['1wk','2y'] }[range];
  const url = new URL('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(ticker));
  url.search = new URLSearchParams({ interval, range: period, includePrePost: 'false' });
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent':'Mozilla/5.0' } });
  if (!response.ok) throw Error('行情源 HTTP ' + response.status);
  const result = (await response.json()).chart?.result?.[0];
  const quotes = result?.indicators?.quote?.[0];
  if (!quotes || !result.timestamp || result.meta?.symbol?.toUpperCase() !== ticker) throw Error('行情源缺少标的数据');
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: result.meta.exchangeTimezoneName,
    year:'numeric', month:'2-digit', day:'2-digit', ...(range === '1D' ? {hour:'2-digit', minute:'2-digit'} : {}) });
  const points = [];
  result.timestamp.forEach((stamp, i) => {
    const value = quotes.close?.[i];
    if (Number.isFinite(value) && value > 0 && Number.isFinite(stamp)) {
      points.push({ time: formatter.format(stamp * 1000), value, open: quotes.open?.[i], high: quotes.high?.[i],
        low: quotes.low?.[i], volume: quotes.volume?.[i] });
    }
  });
  if (!points.length) throw Error('行情源没有有效价格');
  return { symbol, range, points, source:'Yahoo Finance', is_mock:false };
}

const news = require('./news');
function chineseTicker(symbol) {
  const match = /^(SH|SZ|BJ)?(\d{6})(?:\.(SH|SS|SZ|BJ))?$/.exec(symbol);
  if (!match) return null;
  const code = match[2];
  const exchange = match[1] || match[3] || (/^(?:[48]|92)/.test(code) ? 'BJ' : /^6|^900/.test(code) ? 'SH' : 'SZ');
  return { code, exchange: exchange === 'SS' ? 'SH' : exchange };
}

async function providerJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!response.ok) throw Error('HTTP ' + response.status);
  return response.json();
}

async function eastmoney(stock, range) {
  const minute = range === '1D';
  const url = new URL('https://push2his.eastmoney.com/api/qt/stock/' + (minute ? 'trends2' : 'kline') + '/get');
  url.search = new URLSearchParams({
    secid: (stock.exchange === 'SH' ? '1.' : '0.') + stock.code,
    ut: '7eea3edcaed734bea9cbfc24409ed989',
    fields1: 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58',
    ...(minute ? { ndays:'1', iscr:'0' } : { klt:range === 'daily' ? '101' : '102', fqt:'0', end:'20500101', lmt:range === 'daily' ? '125' : '104' })
  });
  const {data} = await providerJson(url);
  if (data?.code !== stock.code) throw Error('未返回目标证券');
  const rows = minute ? data.trends : data.klines;
  return (rows || []).map(row => {
    const [time,open,close,high,low,volume] = row.split(',');
    return {time, value:Number(close), open:Number(open), high:Number(high), low:Number(low), volume:Number(volume)};
  });
}

async function tencent(stock, range) {
  const ticker = stock.exchange.toLowerCase() + stock.code;
  const minute = range === '1D';
  const period = range === 'daily' ? 'day' : 'week';
  const url = new URL(minute ? 'https://web.ifzq.gtimg.cn/appstock/app/minute/query' : 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get');
  url.searchParams.set(minute ? 'code' : 'param', minute ? ticker : [ticker,period,'','',period === 'day' ? 125 : 104,''].join(','));
  const stockData = (await providerJson(url)).data?.[ticker];
  if (!stockData) throw Error('未返回目标证券');
  if (minute) {
    const day = String(stockData.data?.date || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('缺少分时日期');
    return stockData.data.data.map(row => {
      const [hhmm,close] = row.split(/\s+/);
      return { time:day + ' ' + hhmm.replace(/^(\d{2})(\d{2})$/, '$1:$2'), value:Number(close) };
    });
  }
  return (stockData[period] || []).map(([time,open,close,high,low,volume]) =>
    ({ time, value:Number(close), open:Number(open), high:Number(high), low:Number(low), volume:Number(volume) }));
}

const activeHistory = new Map();
function withIndicators(history) {
  const closes = history.points.map(point => point.value);
  const points = history.points.map((point, index) => {
    const window = closes.slice(Math.max(0, index - 19), index + 1);
    const ma5 = window.length >= 5 ? window.slice(-5).reduce((sum, value) => sum + value, 0) / 5 : null;
    if (window.length < 20) return { ...point, ma5, bollUpper: null, bollLower: null };
    const mean = window.reduce((sum, value) => sum + value, 0) / 20;
    const deviation = Math.sqrt(window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 20);
    return { ...point, ma5, bollUpper: mean + 2 * deviation, bollLower: mean - 2 * deviation };
  });
  const volumeUnit = history.source === 'Yahoo Finance' ? '股' : '手';
  return { ...history, volumeUnit, points };
}

function simulateHistory(record, symbol, range) {
  const prices = record.points.filter(p => Number.isFinite(p.value) && p.value > 0 && p.time);
  if (!prices.length) return null;
  const anchor = prices.at(-1);
  const periodsPerDay = { '1D': chineseTicker(symbol) ? 240 : 390, daily:1, weekly:0.2 };
  const step = range === '1D' ? 5 : 1;
  const scale = Math.sqrt(step * periodsPerDay[record.range] / periodsPerDay[range]);
  const returns = prices.slice(1).map((point, i) => Math.log(point.value / prices[i].value));
  const random = stableRandom([...symbol + range + anchor.time].reduce((hash, char) => (31 * hash + char.charCodeAt(0)) >>> 0, 0));
  const count = range === '1D' ? periodsPerDay['1D'] / step : range === 'daily' ? 60 : 26;
  const unit = { '1D':'交易分钟', daily:'交易日', weekly:'周' }[range];
  const points = [{ time:'基准', value:anchor.value }];
  for (let i = 1; i <= count; i++) {
    const sampled = returns.length ? returns[Math.floor(random() * returns.length)] : 0;
    const value = points[i - 1].value * Math.exp(sampled * scale);
    points.push({ time:'模拟 +' + i * step + ' ' + unit, value });
  }
  return { symbol, range, points, is_mock:true, mode:'simulated', source:record.source,
    anchorTime:anchor.time, anchorPrice:anchor.value, anchorRange:record.range };
}
async function readHistory(symbol, range) {
  const stock = chineseTicker(symbol);
  const key = (stock ? stock.exchange + stock.code : symbol) + '-' + range;
  const folder = path.join(__dirname, 'data', 'history');
  const file = path.join(folder, Buffer.from(key).toString('hex') + '.json');
  let saved;
  try {
    const record = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    if (record.is_mock === false && record.range === range && record.points?.length) saved = record;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('历史缓存读取失败', key, error.message);
  }
  if (saved && Date.now() - Date.parse(saved.fetchedAt) < (range === '1D' ? 60000 : 900000)) return {...saved, symbol, mode:'cached'};
  const providers = [];
  let partial;
  if (stock) providers.push(['东方财富', () => eastmoney(stock, range)], ['腾讯证券', () => tencent(stock, range)]);
  providers.push(['Yahoo Finance', async () => (await marketHistory(stock ? stock.exchange + stock.code : symbol, range)).points]);
  for (const [source, getPoints] of providers) {
    try {
      const points = (await getPoints()).filter(p => p.time && Number.isFinite(p.value) && p.value > 0);
      if (!points.length) throw Error('没有有效价格');
      const result = { symbol, range, points, source, is_mock:false, fetchedAt:new Date().toISOString() };
      if (!points.some(p => [p.open, p.high, p.low].every(value => Number.isFinite(value) && value > 0)
        && p.high >= Math.max(p.open, p.value) && p.low <= Math.min(p.open, p.value)
        && Number.isFinite(p.volume) && p.volume >= 0)) {
        partial ??= result;
        continue;
      }
      const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
      try {
        await fs.promises.mkdir(folder, {recursive:true});
        await fs.promises.writeFile(temp, JSON.stringify(result));
        await fs.promises.rename(temp, file);
      } catch (error) { console.warn('历史缓存写入失败', key, error.message); }
      return {...result, mode:'live'};
    } catch (error) { console.warn('历史行情', source, key, error.cause?.code || error.message); }
  }
  if (saved) return {...saved, symbol, mode:'offline'};
  if (partial) return {...partial, mode:'live'};
  const candidates = [];
  for (const other of ['1D','daily','weekly'].filter(value => value !== range)) {
    const otherKey = (stock ? stock.exchange + stock.code : symbol) + '-' + other;
    const otherFile = path.join(folder, Buffer.from(otherKey).toString('hex') + '.json');
    try {
      const record = JSON.parse(await fs.promises.readFile(otherFile, 'utf8'));
      if (record.is_mock === false && record.range === other && record.points?.length) candidates.push(record);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('历史缓存读取失败', otherKey, error.message);
    }
  }
  candidates.sort((a,b) => String(b.points.at(-1).time).localeCompare(String(a.points.at(-1).time)));
  for (const candidate of candidates) {
    const simulation = simulateHistory(candidate, symbol, range);
    if (simulation) return simulation;
  }
  throw Error('行情源暂不可用，这只股票尚无真实价格可用于模拟。');
}
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);
  if (request.method !== 'GET') return json(response, 405, { error: '仅支持 GET 请求' });
  if (url.pathname === '/api/v1/market-briefs') {
    const errors = [];
    let saved;
    let empty;
    for (const source of ['news', 'market']) {
      try {
        const result = await news.search('A股市场', source, { pageSize: 3 });
        if (result.items.length && result.mode !== 'offline') return json(response, 200, result);
        if (result.items.length) saved ??= result;
        else empty = result;
      } catch (error) {
        const reason = error.cause || error;
        const code = reason.cause?.code || reason.code;
        console.error('市场简讯', source, reason.message, code || '');
        errors.push(source === 'news' ? '东方财富' : '新浪财经');
        if (['EACCES','EROFS','ENOSPC'].includes(code)) {
          return json(response, 503, { error: '服务器无法保存新闻，请检查 data/news 的写权限和剩余空间。' });
        }
      }
    }
    if (saved || empty) return json(response, 200, saved || empty);
    return json(response, 503, { error: errors.join('、') + '均未返回可用报道，请查看 Node 服务日志中的“市场简讯”。' });
  }
  if (url.pathname === '/api/v1/news') {
    const query = (url.searchParams.get('q') || '').trim();
    if (!query || query.length > 80) return json(response, 400, { error: '请输入 1 至 80 个字符的股票代码或关键词' });
    try {
      const source = url.searchParams.get('source') || 'news';
      if (!['news', 'announcement', 'report'].includes(source)) return json(response, 400, { error: '未知来源' });
      const date = url.searchParams.get('date') || '';
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(response, 400, { error: '日期格式应为 YYYY-MM-DD' });
      const page = Number(url.searchParams.get('page') || 1);
      const pageSize = Number(url.searchParams.get('pageSize') || 5);
      if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
        return json(response, 400, { error: '页码必须为正整数，每页最多 50 条' });
      }
      return json(response, 200, await news.search(query, source, { date, page, pageSize }));
    } catch (error) {
      console.error('新闻检索失败', url.searchParams.get('source') || 'news', error.cause?.message || error.message);
      return json(response, 503, { error: '未能读取或保存新闻，请检查服务端网络和数据目录后重试。' });
    }
  }

  if (url.pathname === '/api/v1/health') {
    return json(response, 200, { status: 'ok', data_source: 'mock' });
  }
  if (url.pathname === '/api/v1/stocks/search') {
    const query = (url.searchParams.get('q') || '').trim().toLowerCase();
    const items = Object.entries(knownStocks)
      .filter(([symbol, details]) => !query || symbol.toLowerCase().includes(query) || details.name.toLowerCase().includes(query))
      .slice(0, 8)
      .map(([symbol, details]) => ({ symbol, name: details.name, market: details.market }));
    return json(response, 200, { items });
  }

  const quoteMatch = url.pathname.match(/^\/api\/v1\/stocks\/([^/]+)\/quote$/);
  if (quoteMatch) {
    const symbol = decodeURIComponent(quoteMatch[1]).toUpperCase();
    if (!/^[A-Z0-9.^_-]{1,16}$/.test(symbol)) return json(response, 400, { error: '股票代码格式不正确' });
    const stock = stockFor(symbol);
    const change = Number((stock.price * stock.change_pct / 100).toFixed(2));
    return json(response, 200, {
      ...stock,
      change,
      prev_close: Number((stock.price - change).toFixed(2)),
      open: Number((stock.price * 0.996).toFixed(2)),
      high: Number((stock.price * 1.012).toFixed(2)),
      low: Number((stock.price * 0.987).toFixed(2)),
      volume: '2.84亿',
      turnover: '186.32亿',
      pe: '18.6',
      market_cap: '2.41万亿',
      is_mock: true,
    });
  }

  const historyMatch = url.pathname.match(/^\/api\/v1\/stocks\/([^/]+)\/history$/);
  if (historyMatch) {
    const symbol = decodeURIComponent(historyMatch[1]).toUpperCase();
    if (!/^[A-Z0-9.^_-]{1,16}$/.test(symbol)) return json(response, 400, { error: '股票代码格式不正确' });
    const stock = stockFor(symbol);
    const range = url.searchParams.get('range') || '1D';
    if (!['1D', 'daily', 'weekly'].includes(range)) return json(response, 400, { error: '未知图表周期' });
    const key = symbol + '-' + range;
    if (!activeHistory.has(key)) activeHistory.set(key, readHistory(symbol, range).finally(() => activeHistory.delete(key)));
    try {
      return json(response, 200, withIndicators(await activeHistory.get(key)));
    } catch (error) {
      return json(response, 503, { error: error.message });
    }
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(pagePath).pipe(response);
  }
  return json(response, 404, { error: '未找到请求资源' });
});

server.listen(port, host, () => console.log(`财经报纸行情站已启动，监听端口 ${port}`));
