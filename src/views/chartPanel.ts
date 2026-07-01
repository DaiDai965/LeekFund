import * as https from "https";
import * as vscode from "vscode";

interface ChartTab {
  label: string;
  kind: "trend" | "kline";
  klt?: number;
}

interface KLinePoint {
  time: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
  pct: number;
}

interface TrendPoint {
  time: string;
  price: number;
  avg: number;
  volume: number;
}

const CHART_TABS: ChartTab[] = [
  { label: "分时", kind: "trend" },
  { label: "日K", kind: "kline", klt: 101 },
  { label: "周K", kind: "kline", klt: 102 },
  { label: "月K", kind: "kline", klt: 103 },
];

export function showChart(code: string) {
  if (!code) {
    vscode.window.showWarningMessage("请提供股票代码");
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    "leekme.chart",
    `图表 - ${code}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );

  const sendChart = async (label: string) => {
    const tab = CHART_TABS.find((x) => x.label === label) ?? CHART_TABS[1];
    try {
      const payload =
        tab.kind === "trend"
          ? await fetchTrend(code)
          : await fetchKLine(code, tab.klt ?? 101);
      panel.webview.postMessage({
        type: "chartData",
        label: tab.label,
        kind: tab.kind,
        payload,
        updatedAt: new Date().toLocaleTimeString(),
      });
    } catch (e) {
      panel.webview.postMessage({
        type: "chartError",
        label: tab.label,
        error: (e as Error).message,
        updatedAt: new Date().toLocaleTimeString(),
      });
    }
  };

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (msg?.type === "ready") {
      await sendChart("日K");
    } else if (msg?.type === "loadChart" && typeof msg.label === "string") {
      await sendChart(msg.label);
    } else if (msg?.type === "openExternal") {
      vscode.env.openExternal(vscode.Uri.parse(getExternalChartUrl(code)));
    }
  });

  panel.webview.html = renderHtml(code, getExternalChartUrl(code));
}

function httpsGetJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 LeekMe/0.0.1",
          Referer: "https://quote.eastmoney.com/",
          Accept: "application/json,text/plain,*/*",
          "Cache-Control": "no-cache",
        },
        timeout: 8000,
      },
      (res) => {
        if (!res.statusCode || res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}`));
          res.resume();
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            const text = Buffer.concat(chunks).toString("utf-8");
            resolve(JSON.parse(text));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
  });
}

function httpsGetText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) LeekMe/0.0.1",
          Referer: "https://finance.sina.com.cn/",
          Accept: "application/json,text/plain,*/*",
          "Cache-Control": "no-cache",
        },
        timeout: 8000,
      },
      (res) => {
        if (!res.statusCode || res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}`));
          res.resume();
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("请求超时")));
  });
}

function toEastMoneySecId(code: string): string {
  const c = code.toLowerCase();
  if (c.startsWith("sh")) return `1.${c.substring(2)}`;
  if (c.startsWith("sz")) return `0.${c.substring(2)}`;
  if (c.startsWith("hk")) return `116.${c.substring(2).padStart(5, "0")}`;
  if (c.startsWith("us")) return `105.${c.substring(2).toUpperCase()}`;
  if (/^6\d{5}$/.test(c)) return `1.${c}`;
  if (/^\d{6}$/.test(c)) return `0.${c}`;
  return c;
}

async function fetchKLine(
  code: string,
  klt: number,
): Promise<{ points: KLinePoint[]; source: string }> {
  try {
    const secid = toEastMoneySecId(code);
    const url =
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}` +
      `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61` +
      `&klt=${klt}&fqt=1&end=20500101&lmt=180&_=${Date.now()}`;
    const json = await httpsGetJson(url);
    const klines: string[] = json?.data?.klines || [];
    if (!klines.length) throw new Error("东方财富无K线数据");
    return {
      source: "eastmoney",
      points: klines.map((row) => {
        const p = row.split(",");
        return {
          time: p[0],
          open: Number(p[1]),
          close: Number(p[2]),
          high: Number(p[3]),
          low: Number(p[4]),
          volume: Number(p[5]),
          pct: Number(p[8] || 0),
        };
      }),
    };
  } catch (e) {
    return fetchSinaKLine(code, klt, (e as Error).message);
  }
}

async function fetchSinaKLine(
  code: string,
  klt: number,
  reason: string,
): Promise<{ points: KLinePoint[]; source: string }> {
  const c = code.toLowerCase();
  if (!c.startsWith("sh") && !c.startsWith("sz")) {
    throw new Error(`东方财富加载失败：${reason}`);
  }
  const scale = klt === 102 ? 1200 : klt === 103 ? 7200 : 240;
  const url =
    `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketData.getKLineData?symbol=${c}` +
    `&scale=${scale}&ma=no&datalen=180&_=${Date.now()}`;
  const text = await httpsGetText(url);
  const rows: any[] = JSON.parse(text);
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`新浪兜底也未获取到K线数据（${reason}）`);
  }
  const points = rows.map((r, i) => {
    const close = Number(r.close);
    const prev = i > 0 ? Number(rows[i - 1].close) : Number(r.open);
    const pct = prev ? ((close - prev) / prev) * 100 : 0;
    return {
      time: String(r.day),
      open: Number(r.open),
      close,
      high: Number(r.high),
      low: Number(r.low),
      volume: Number(r.volume || 0),
      pct,
    };
  });
  return { points, source: "sina" };
}

async function fetchTrend(
  code: string,
): Promise<{ points: TrendPoint[]; preClose: number }> {
  const secid = toEastMoneySecId(code);
  const url =
    `https://push2.eastmoney.com/api/qt/stock/trends2/get?secid=${encodeURIComponent(secid)}` +
    `&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13` +
    `&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&iscca=0&ndays=1&_=${Date.now()}`;
  const json = await httpsGetJson(url);
  const trends: string[] = json?.data?.trends || [];
  if (!trends.length) throw new Error("未获取到分时数据");
  const preClose = Number(json?.data?.preClose || 0);
  const points = trends.map((row) => {
    const p = row.split(",");
    return {
      time: p[0],
      price: Number(p[2]),
      avg: Number(p[3] || p[2]),
      volume: Number(p[4] || 0),
    };
  });
  return { points, preClose };
}

function getExternalChartUrl(code: string): string {
  const c = code.toLowerCase();
  if (c.startsWith("hk"))
    return `https://quote.eastmoney.com/hk/${c.substring(2)}.html`;
  if (c.startsWith("us"))
    return `https://quote.eastmoney.com/us/${c.substring(2).toUpperCase()}.html`;
  if (c.startsWith("sh"))
    return `https://quote.eastmoney.com/sh${c.substring(2)}.html`;
  if (c.startsWith("sz"))
    return `https://quote.eastmoney.com/sz${c.substring(2)}.html`;
  return `https://so.eastmoney.com/web/s?keyword=${encodeURIComponent(code)}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderHtml(code: string, externalUrl: string): string {
  const payload = JSON.stringify({ code, tabs: CHART_TABS, externalUrl });
  return `<!DOCTYPE html>
<html lang="zh">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <title>${escapeHtml(code)}</title>
  <style>
    * { box-sizing: border-box; }
    html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: #05070d; color: #dbeafe; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    body { display: flex; flex-direction: column; }
    .topbar { height: 54px; min-height: 54px; padding: 8px 12px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px; background: #0b1020; border-bottom: 1px solid #20283a; }
    .title { font-size: 15px; font-weight: 800; color: #f8fafc; }
    .title span { margin-left: 8px; color: #94a3b8; font-weight: 500; font-size: 12px; }
    .tabs, .actions { display: flex; align-items: center; gap: 8px; }
    .tabs { justify-content: center; }
    .actions { justify-content: flex-end; }
    button { height: 32px; padding: 0 13px; border-radius: 5px; border: 1px solid #334155; background: #111827; color: #cbd5e1; cursor: pointer; font-size: 13px; }
    button:hover { background: #1e293b; color: #fff; }
    button.active { background: #b91c1c; color: #fff; border-color: #ef4444; }
    .status { min-width: 138px; text-align: right; color: #94a3b8; font-size: 12px; }
    .stage { flex: 1; min-height: 0; padding: 10px; background: #05070d; }
    .panel { width: 100%; height: 100%; position: relative; border: 1px solid #1f2937; background: #080b12; border-radius: 8px; overflow: hidden; }
    canvas { width: 100%; height: 100%; display: block; }
    .loading, .error { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center; color: #94a3b8; line-height: 1.8; background: #080b12; }
    .error { color: #fecaca; }
    .spinner { width: 34px; height: 34px; border: 3px solid #1e293b; border-top-color: #ef4444; border-radius: 50%; animation: spin .8s linear infinite; margin: 0 auto 12px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .overlay { position: absolute; left: 12px; bottom: 10px; color: #64748b; font-size: 12px; background: rgba(2, 6, 23, .72); padding: 4px 8px; border-radius: 999px; pointer-events: none; }
    .tooltip { position: absolute; z-index: 5; min-width: 190px; max-width: 280px; padding: 9px 10px; border-radius: 8px; background: rgba(15, 23, 42, .96); border: 1px solid #334155; box-shadow: 0 12px 30px rgba(0,0,0,.45); color: #dbeafe; font-size: 12px; line-height: 1.55; pointer-events: none; display: none; white-space: nowrap; }
    .tooltip .row { display: flex; justify-content: space-between; gap: 12px; }
    .tooltip .title { font-size: 12px; color: #e2e8f0; margin-bottom: 4px; font-weight: 700; }
    .tooltip .red { color: #ef4444; }
    .tooltip .green { color: #22c55e; }
    .tooltip .blue { color: #38bdf8; }
    @media (max-width: 860px) { .topbar { height: auto; grid-template-columns: 1fr; } .tabs { justify-content: flex-start; flex-wrap: wrap; } .actions { justify-content: space-between; } .status { text-align: left; } }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="title">${escapeHtml(code)} <span id="activeLabel">日K</span></div>
    <div class="tabs" id="tabs"></div>
    <div class="actions">
      <button id="external">网页图表</button>
      <div class="status" id="status">准备加载</div>
    </div>
  </div>
  <div class="stage">
    <div class="panel" id="panel">
      <canvas id="canvas"></canvas>
      <div class="loading" id="loading"><div><div class="spinner"></div>正在加载日K...</div></div>
      <div class="overlay" id="overlay">同花顺风格 · 5 秒自动刷新</div>
      <div class="tooltip" id="tooltip"></div>
    </div>
  </div>
<script>
const vscode = acquireVsCodeApi();
const payload = ${payload};
let active = '日K';
let loading = false;
let timer = null;
const intervalMs = 5000;
let lastData = null;
let chartMeta = null;
let hoverIndex = -1;

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const loadingEl = document.getElementById('loading');
const statusEl = document.getElementById('status');
const tooltipEl = document.getElementById('tooltip');

function setStatus(text) { statusEl.textContent = text; }
function sign(n) { return n >= 0 ? '+' : ''; }
function color(up) { return up ? '#ef4444' : '#22c55e'; }
function fmt(n, d = 2) { return Number.isFinite(n) ? n.toFixed(d) : '--'; }

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(300, Math.floor(rect.width * dpr));
  canvas.height = Math.max(240, Math.floor(rect.height * dpr));
  canvas.style.width = rect.width + 'px';
  canvas.style.height = rect.height + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (lastData) draw(lastData.kind, lastData.payload, lastData.label);
}
window.addEventListener('resize', resizeCanvas);

function renderTabs() {
  const tabs = document.getElementById('tabs');
  tabs.innerHTML = '';
  payload.tabs.forEach((tab) => {
    const btn = document.createElement('button');
    btn.textContent = tab.label;
    btn.className = tab.label === active ? 'active' : '';
    btn.onclick = () => requestChart(tab.label, false);
    tabs.appendChild(btn);
  });
}

function requestChart(label, auto = false) {
  if (loading) return;
  loading = true;
  active = label;
  renderTabs();
  document.getElementById('activeLabel').textContent = label;
  if (!auto) loadingEl.style.display = 'flex';
  tooltipEl.style.display = 'none';
  hoverIndex = -1;
  setStatus(auto ? '自动刷新...' : '加载中...');
  vscode.postMessage({ type: 'loadChart', label });
}

function startTimer() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => requestChart(active, true), intervalMs);
}

function clear() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#080b12';
  ctx.fillRect(0, 0, w, h);
}
function drawGrid(left, top, width, height, rows = 4, cols = 4) {
  ctx.strokeStyle = '#1f2937';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (let i = 0; i <= rows; i++) {
    const y = top + (height / rows) * i;
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + width, y); ctx.stroke();
  }
  for (let i = 0; i <= cols; i++) {
    const x = left + (width / cols) * i;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + height); ctx.stroke();
  }
  ctx.setLineDash([]);
}
function drawText(text, x, y, fill = '#94a3b8', align = 'left') {
  ctx.fillStyle = fill; ctx.font = '12px -apple-system, Segoe UI, sans-serif'; ctx.textAlign = align; ctx.fillText(text, x, y);
}
function ma(points, n) {
  return points.map((_, i) => {
    if (i < n - 1) return null;
    let sum = 0;
    for (let j = i - n + 1; j <= i; j++) sum += points[j].close;
    return sum / n;
  });
}
function drawLine(values, xFor, yFor, stroke) {
  ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.beginPath();
  let started = false;
  values.forEach((v, i) => {
    if (v == null) return;
    const x = xFor(i), y = yFor(v);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function drawTooltipBox(lines, x, y, positive) {
  const panel = document.getElementById('panel');
  const rect = panel.getBoundingClientRect();
  tooltipEl.innerHTML = lines.map((line, idx) => {
    const cls = line.cls || '';
    if (idx === 0) return '<div class="title">' + line.text + '</div>';
    const parts = String(line.text).split(':');
    if (parts.length >= 2) {
      return '<div class="row ' + cls + '"><span>' + parts[0] + '</span><b>' + parts.slice(1).join(':').trim() + '</b></div>';
    }
    return '<div class="row ' + cls + '"><span>' + line.text + '</span></div>';
  }).join('');
  tooltipEl.style.borderColor = positive ? '#ef4444' : '#22c55e';
  tooltipEl.style.display = 'block';
  const tw = tooltipEl.offsetWidth;
  const th = tooltipEl.offsetHeight;
  let left = x + 14;
  let top = y + 14;
  if (left + tw > rect.width - 8) left = x - tw - 14;
  if (top + th > rect.height - 8) top = y - th - 14;
  tooltipEl.style.left = Math.max(8, left) + 'px';
  tooltipEl.style.top = Math.max(8, top) + 'px';
}

function drawCrosshair(index) {
  if (!chartMeta || !lastData) return;
  const m = chartMeta;
  const points = m.points;
  if (!points || index < 0 || index >= points.length) return;
  draw(lastData.kind, lastData.payload, lastData.label, false);
  const p = points[index];
  const x = m.xFor(index);
  const price = m.kind === 'trend' ? p.price : p.close;
  const y = m.yFor(price);
  const up = m.kind === 'trend' ? price >= m.preClose : p.close >= p.open;
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, .75)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(x, m.top);
  ctx.lineTo(x, m.bottom);
  ctx.moveTo(m.left, y);
  ctx.lineTo(m.right, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = up ? '#ef4444' : '#22c55e';
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fill();
  let lines;
  if (m.kind === 'trend') {
    const change = price - m.preClose;
    const pct = m.preClose ? change / m.preClose * 100 : 0;
    lines = [
      { text: p.time },
      { text: '价格: ' + fmt(price), cls: up ? 'red' : 'green' },
      { text: '涨跌: ' + sign(change) + fmt(change) + ' (' + sign(pct) + fmt(pct) + '%)', cls: up ? 'red' : 'green' },
      { text: '均价: ' + fmt(p.avg), cls: 'blue' },
      { text: '成交量: ' + fmt(p.volume, 0) },
    ];
  } else {
    const prevClose = index > 0 ? points[index - 1].close : p.open;
    const change = p.close - prevClose;
    const pct = prevClose ? change / prevClose * 100 : p.pct;
    lines = [
      { text: p.time },
      { text: '开: ' + fmt(p.open) + '  高: ' + fmt(p.high) },
      { text: '低/收: ' + fmt(p.low) + ' / ' + fmt(p.close), cls: up ? 'red' : 'green' },
      { text: '涨跌: ' + sign(change) + fmt(change) + ' (' + sign(pct) + fmt(pct) + '%)', cls: change >= 0 ? 'red' : 'green' },
      { text: '成交量: ' + fmt(p.volume, 0) },
    ];
  }
  drawTooltipBox(lines, x, y, up);
  ctx.restore();
}

function drawKLine(payload, label) {
  const points = payload.points || [];
  clear();
  if (!points.length) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const pad = { l: 64, r: 68, t: 26, b: 72 };
  const volH = Math.max(70, h * 0.18);
  const priceH = h - pad.t - pad.b - volH - 16;
  const chartW = w - pad.l - pad.r;
  const lows = points.map(p => p.low), highs = points.map(p => p.high);
  let min = Math.min(...lows), max = Math.max(...highs);
  const extra = (max - min) * 0.08 || max * 0.01;
  min -= extra; max += extra;
  const maxVol = Math.max(...points.map(p => p.volume), 1);
  const xStep = chartW / points.length;
  const candleW = Math.max(2, Math.min(12, xStep * 0.62));
  const xFor = i => pad.l + i * xStep + xStep / 2;
  const yFor = price => pad.t + (max - price) / (max - min) * priceH;
  const volTop = pad.t + priceH + 16;
  drawGrid(pad.l, pad.t, chartW, priceH, 4, 4);
  drawGrid(pad.l, volTop, chartW, volH, 2, 4);
  [0, .25, .5, .75, 1].forEach(r => drawText(fmt(max - (max-min)*r), w - 10, pad.t + priceH * r + 4, '#64748b', 'right'));
  points.forEach((p, i) => {
    const x = xFor(i);
    const up = p.close >= p.open;
    ctx.strokeStyle = color(up); ctx.fillStyle = color(up); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, yFor(p.high)); ctx.lineTo(x, yFor(p.low)); ctx.stroke();
    const y1 = yFor(Math.max(p.open, p.close));
    const y2 = yFor(Math.min(p.open, p.close));
    const bodyH = Math.max(1, y2 - y1);
    if (up) ctx.strokeRect(x - candleW/2, y1, candleW, bodyH);
    else ctx.fillRect(x - candleW/2, y1, candleW, bodyH);
    const vh = p.volume / maxVol * volH;
    ctx.fillRect(x - candleW/2, volTop + volH - vh, candleW, vh);
  });
  drawLine(ma(points, 5), xFor, yFor, '#facc15');
  drawLine(ma(points, 10), xFor, yFor, '#38bdf8');
  drawLine(ma(points, 20), xFor, yFor, '#c084fc');
  const last = points[points.length - 1];
  const up = last.close >= last.open;
  drawText(label + '  O:' + fmt(last.open) + ' H:' + fmt(last.high) + ' L:' + fmt(last.low) + ' C:' + fmt(last.close) + '  ' + sign(last.pct) + fmt(last.pct) + '%', pad.l, 18, color(up));
  drawText('MA5', pad.l + 8, pad.t + 16, '#facc15'); drawText('MA10', pad.l + 48, pad.t + 16, '#38bdf8'); drawText('MA20', pad.l + 96, pad.t + 16, '#c084fc');
  drawText(points[0].time, pad.l, h - 18, '#64748b');
  drawText(points[points.length - 1].time, pad.l + chartW, h - 18, '#64748b', 'right');
  chartMeta = {
    kind: 'kline', points, left: pad.l, right: pad.l + chartW,
    top: pad.t, bottom: volTop + volH,
    xFor, yFor,
    indexForX: (x) => Math.max(0, Math.min(points.length - 1, Math.round((x - pad.l - xStep / 2) / xStep)))
  };
}

function drawTrend(payload) {
  const points = payload.points || [];
  clear();
  if (!points.length) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const pad = { l: 64, r: 68, t: 28, b: 48 };
  const chartW = w - pad.l - pad.r;
  const chartH = h - pad.t - pad.b;
  const pre = payload.preClose || points[0].price;
  const prices = points.flatMap(p => [p.price, p.avg]).filter(Boolean);
  const maxDiff = Math.max(...prices.map(p => Math.abs(p - pre)), pre * 0.01);
  const max = pre + maxDiff * 1.08, min = pre - maxDiff * 1.08;
  const xFor = i => pad.l + i / Math.max(1, points.length - 1) * chartW;
  const yFor = price => pad.t + (max - price) / (max - min) * chartH;
  drawGrid(pad.l, pad.t, chartW, chartH, 4, 4);
  ctx.strokeStyle = '#475569'; ctx.beginPath(); ctx.moveTo(pad.l, yFor(pre)); ctx.lineTo(pad.l + chartW, yFor(pre)); ctx.stroke();
  drawLine(points.map(p => p.price), xFor, yFor, '#facc15');
  drawLine(points.map(p => p.avg), xFor, yFor, '#38bdf8');
  const last = points[points.length - 1];
  const pct = pre ? ((last.price - pre) / pre) * 100 : 0;
  drawText('分时  现价:' + fmt(last.price) + '  均价:' + fmt(last.avg) + '  ' + sign(pct) + fmt(pct) + '%', pad.l, 18, pct >= 0 ? '#ef4444' : '#22c55e');
  [0, .25, .5, .75, 1].forEach(r => {
    const price = max - (max-min)*r;
    drawText(fmt(price), w - 10, pad.t + chartH * r + 4, '#64748b', 'right');
  });
  drawText(points[0].time.slice(11), pad.l, h - 18, '#64748b');
  drawText(points[points.length - 1].time.slice(11), pad.l + chartW, h - 18, '#64748b', 'right');
  chartMeta = {
    kind: 'trend', points, preClose: pre,
    left: pad.l, right: pad.l + chartW, top: pad.t, bottom: pad.t + chartH,
    xFor, yFor,
    indexForX: (x) => Math.max(0, Math.min(points.length - 1, Math.round((x - pad.l) / chartW * (points.length - 1))))
  };
}

function draw(kind, payload, label) {
  if (kind === 'trend') drawTrend(payload);
  else drawKLine(payload, label);
}

canvas.addEventListener('mousemove', (e) => {
  if (!chartMeta || !lastData) return;
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  if (x < chartMeta.left || x > chartMeta.right || y < chartMeta.top || y > chartMeta.bottom) {
    if (hoverIndex !== -1) {
      hoverIndex = -1;
      tooltipEl.style.display = 'none';
      draw(lastData.kind, lastData.payload, lastData.label);
    }
    return;
  }
  const idx = chartMeta.indexForX(x);
  if (idx !== hoverIndex) {
    hoverIndex = idx;
    drawCrosshair(idx);
  } else {
    drawCrosshair(idx);
  }
});
canvas.addEventListener('mouseleave', () => {
  if (!lastData) return;
  hoverIndex = -1;
  tooltipEl.style.display = 'none';
  draw(lastData.kind, lastData.payload, lastData.label);
});

document.getElementById('external').addEventListener('click', () => vscode.postMessage({ type: 'openExternal' }));
window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg) return;
  loading = false;
  loadingEl.style.display = 'none';
  if (msg.type === 'chartData') {
    lastData = { kind: msg.kind, payload: msg.payload, label: msg.label };
    draw(msg.kind, msg.payload, msg.label);
    setStatus('已更新 ' + msg.updatedAt);
    startTimer();
  } else if (msg.type === 'chartError') {
    loadingEl.className = 'error';
    loadingEl.style.display = 'flex';
    loadingEl.innerHTML = '<div><h3>' + msg.label + ' 加载失败</h3><div>' + msg.error + '</div><p>5 秒后自动重试，也可打开网页图表。</p></div>';
    setStatus('失败 ' + msg.updatedAt);
    startTimer();
  }
});

renderTabs(); resizeCanvas(); vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
