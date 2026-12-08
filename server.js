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

const news = require('./news');
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);
  if (request.method !== 'GET') return json(response, 405, { error: '仅支持 GET 请求' });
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
      console.error('新闻检索失败', error.cause?.message || error.message);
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
    const seed = [...symbol].reduce((hash, char) => (hash * 31 + char.codePointAt(0)) >>> 0, 0);
    const random = stableRandom(seed);
    let current = stock.price;
    const points = [];
    if (range === '1D') {
      const usMarket = stock.market === 'NASDAQ';
      const count = usMarket ? 79 : 49;
      for (let i = count - 1; i >= 0; i--) {
        const minutes = 570 + i * 5 + (!usMarket && i > 24 ? 90 : 0);
        const time = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
        points.push({ time, value: Number(current.toFixed(2)) });
        current *= 1 + (random() - 0.5) * 0.003;
      }
    } else {
      const date = new Date();
      let lastWeek = '';
      for (let days = 0; days < 135; date.setUTCDate(date.getUTCDate() - 1)) {
        const weekday = date.getUTCDay();
        if (weekday === 0 || weekday === 6) continue;
        const monday = new Date(date);
        monday.setUTCDate(date.getUTCDate() - weekday + 1);
        const week = monday.toISOString().slice(0, 10);
        if (range === 'daily' || week !== lastWeek) {
          points.push({ time: date.toISOString().slice(0, 10), value: Number(current.toFixed(2)) });
        }
        lastWeek = week;
        current *= 1 + (random() - 0.5) * 0.035;
        days++;
        if (points.length === (range === 'daily' ? 60 : 26)) break;
      }
    }
    return json(response, 200, { symbol, range, points: points.reverse() });
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(pagePath).pipe(response);
  }
  return json(response, 404, { error: '未找到请求资源' });
});

server.listen(port, host, () => console.log(`财经报纸行情站已启动，监听端口 ${port}`));
