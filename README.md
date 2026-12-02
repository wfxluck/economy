# 市场报行情页

财经报纸风格的股票行情课程项目。Node.js 标准库同时提供网页和 Mock API，不需要安装第三方依赖。

## 启动

在项目目录运行：

```powershell
npm start
```

然后打开 <http://127.0.0.1:8000>。也可以直接运行 `node server.js`。

## API

- `GET /api/v1/health` 服务健康检查
- `GET /api/v1/stocks/search?q=茅台` 搜索已预置股票
- `GET /api/v1/stocks/SZ399001/quote` 查询报价
- `GET /api/v1/stocks/SZ399001/history` 查询模拟日内走势

预置代码包括 `SZ399001`、`SH600519`、`SZ000001`、`AAPL` 和 `NVDA`。其他符合格式的代码也会得到可重复生成的模拟数据。所有行情均为 Mock 数据。
