const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const host = '127.0.0.0';
const port = 2928;
const pagePath = path.join(__dirname, 'index.html');
const knownStocks = {
  SZ399001: { name: '深证成指', market: '深圳市场', price: 10398.5, change_pct: 0.68 },
  SH600519: { name: '贵州茅台', market: '上海市场', price: 1468.2, change_pct: 1.26 },
  SZ000001: { name: '平安银行', market: '深圳市场', price: 11.42, change_pct: -0.52 },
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

const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);
  if (request.method !== 'GET') return json(response, 405, { error: '仅支持 GET 请求' });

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
    const seed = [...symbol].reduce((sum, char) => sum + char.codePointAt(0), 0);
    const random = stableRandom(seed);
    const value = stock.price * (1 - stock.change_pct / 100);
    let current = value;
    const points = Array.from({ length: 48 }, (_, index) => {
      current = Math.max(0.01, current * (1 + (random() - 0.5) * 0.007));
      const minute = index + 30;
      return { time: `${String(9 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`, value: Number(current.toFixed(2)) };
    });
    points[points.length - 1].value = stock.price;
    return json(response, 200, { symbol, range: '1D', points });
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(pagePath).pipe(response);
  }
  return json(response, 404, { error: '未找到请求资源' });
});

server.listen(port, host, () => console.log(`财经报纸行情站已启动：http://${host}:${port}`));
