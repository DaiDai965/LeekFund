import * as http from "http";
import * as https from "https";
import * as iconv from "iconv-lite";

/**
 * 股票/基金行情数据
 */
export interface StockQuote {
  code: string; // 原始代码，如 sh000001
  name: string; // 名称
  price: number; // 现价
  open: number; // 开盘
  yestclose: number; // 昨收
  high: number; // 最高
  low: number; // 最低
  volume: number; // 成交量
  amount: number; // 成交额
  percent: number; // 涨跌幅 %
  change: number; // 涨跌额
  time: string; // 时间
  type: "stock" | "fund";
  market: "A" | "HK" | "US" | "FUND";
}

/**
 * 简易 HTTP GET，返回 Buffer
 */
function httpGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(
      url,
      {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 LeekFund/0.0.1",
          Referer: "https://finance.sina.com.cn",
          ...headers,
        },
        timeout: 8000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("请求超时"));
    });
  });
}

/**
 * 将传入的代码统一规范化
 *   sh000001  -> A股
 *   sz399001  -> A股
 *   hk00700   -> 港股
 *   usAAPL    -> 美股
 */
function detectMarket(code: string): "A" | "HK" | "US" {
  const c = code.toLowerCase();
  if (c.startsWith("sh") || c.startsWith("sz")) return "A";
  if (c.startsWith("hk")) return "HK";
  if (c.startsWith("us") || c.startsWith("gb_")) return "US";
  // 兜底视为 A 股
  return "A";
}

/**
 * 转换为新浪格式代码
 */
function toSinaCode(code: string): string {
  const c = code.toLowerCase();
  if (c.startsWith("us")) {
    // usAAPL -> gb_aapl
    return "gb_" + c.substring(2).toLowerCase();
  }
  return c;
}

/**
 * 转换为腾讯格式代码
 *   A股 sh000001 -> sh000001
 *   港股 hk00700 -> hk00700
 *   美股 usAAPL  -> usAAPL.OQ (腾讯需要后缀，这里只用作 fallback)
 */
function toTencentCode(code: string): string {
  return code;
}

/**
 * 解析新浪返回的数据
 * var hq_str_sh000001="上证指数,..."
 */
function parseSina(text: string): StockQuote[] {
  const result: StockQuote[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const m = line.match(/var\s+hq_str_([^=]+)="([^"]*)"/);
    if (!m) continue;
    const rawCode = m[1];
    const parts = m[2].split(",");
    if (parts.length < 3) continue;

    let quote: StockQuote | null = null;
    const market = detectMarket(
      rawCode.startsWith("gb_") ? "us" + rawCode.substring(3) : rawCode,
    );

    if (rawCode.startsWith("gb_")) {
      // 美股：名称,现价,涨跌幅,时间,涨跌额,开盘,最高,最低,昨收,...
      const price = parseFloat(parts[1]) || 0;
      const yest = parseFloat(parts[26]) || parseFloat(parts[8]) || 0;
      quote = {
        code: "us" + rawCode.substring(3).toUpperCase(),
        name: parts[0],
        price,
        open: parseFloat(parts[5]) || 0,
        yestclose: yest,
        high: parseFloat(parts[6]) || 0,
        low: parseFloat(parts[7]) || 0,
        volume: parseFloat(parts[10]) || 0,
        amount: 0,
        percent: parseFloat(parts[2]) || 0,
        change: parseFloat(parts[4]) || 0,
        time: parts[3] || "",
        type: "stock",
        market: "US",
      };
    } else if (rawCode.startsWith("hk")) {
      // 港股：英文名,中文名,开盘,昨收,最高,最低,现价,...,涨跌额,涨跌幅,...,日期,时间
      const price = parseFloat(parts[6]) || 0;
      const yest = parseFloat(parts[3]) || 0;
      quote = {
        code: rawCode,
        name: parts[1] || parts[0],
        price,
        open: parseFloat(parts[2]) || 0,
        yestclose: yest,
        high: parseFloat(parts[4]) || 0,
        low: parseFloat(parts[5]) || 0,
        volume: parseFloat(parts[12]) || 0,
        amount: parseFloat(parts[11]) || 0,
        percent: parseFloat(parts[8]) || 0,
        change: parseFloat(parts[7]) || 0,
        time: (parts[17] || "") + " " + (parts[18] || ""),
        type: "stock",
        market: "HK",
      };
    } else {
      // A 股：名称,开盘,昨收,现价,最高,最低,买一,卖一,成交量,成交额,...,日期,时间
      const price = parseFloat(parts[3]) || 0;
      const yest = parseFloat(parts[2]) || 0;
      const change = price - yest;
      const percent = yest === 0 ? 0 : (change / yest) * 100;
      quote = {
        code: rawCode,
        name: parts[0],
        price,
        open: parseFloat(parts[1]) || 0,
        yestclose: yest,
        high: parseFloat(parts[4]) || 0,
        low: parseFloat(parts[5]) || 0,
        volume: parseFloat(parts[8]) || 0,
        amount: parseFloat(parts[9]) || 0,
        percent,
        change,
        time: (parts[30] || "") + " " + (parts[31] || ""),
        type: "stock",
        market: "A",
      };
    }
    if (quote && quote.price > 0) result.push(quote);
  }
  return result;
}

/**
 * 解析腾讯返回数据
 * v_sh000001="1~上证指数~000001~..."
 */
function parseTencent(text: string): StockQuote[] {
  const result: StockQuote[] = [];
  const lines = text.split("\n");
  for (const line of lines) {
    const m = line.match(/v_([^=]+)="([^"]*)"/);
    if (!m) continue;
    const rawCode = m[1];
    const parts = m[2].split("~");
    if (parts.length < 10) continue;

    const market = detectMarket(rawCode);
    const price = parseFloat(parts[3]) || 0;
    const yest = parseFloat(parts[4]) || 0;
    const open = parseFloat(parts[5]) || 0;
    const high = parseFloat(parts[33]) || 0;
    const low = parseFloat(parts[34]) || 0;
    const change = parseFloat(parts[31]) || price - yest;
    const percent =
      parseFloat(parts[32]) || (yest === 0 ? 0 : (change / yest) * 100);
    result.push({
      code: rawCode,
      name: parts[1],
      price,
      open,
      yestclose: yest,
      high,
      low,
      volume: parseFloat(parts[6]) || 0,
      amount: parseFloat(parts[37]) || 0,
      percent,
      change,
      time: parts[30] || "",
      type: "stock",
      market,
    });
  }
  return result;
}

/**
 * 获取股票行情
 * @param codes 股票代码列表，如 ["sh000001","sz399001","hk00700","usAAPL"]
 * @param source "sina" | "tencent" | "auto"
 */
export async function fetchStocks(
  codes: string[],
  source: "sina" | "tencent" | "auto" = "auto",
): Promise<StockQuote[]> {
  if (codes.length === 0) return [];

  const trySina = async (): Promise<StockQuote[]> => {
    const list = codes.map(toSinaCode).join(",");
    const url = `https://hq.sinajs.cn/list=${list}`;
    const buf = await httpGet(url);
    const text = iconv.decode(buf, "gbk");
    return parseSina(text);
  };

  const tryTencent = async (): Promise<StockQuote[]> => {
    const list = codes.map(toTencentCode).join(",");
    const url = `https://qt.gtimg.cn/q=${list}`;
    const buf = await httpGet(url);
    const text = iconv.decode(buf, "gbk");
    return parseTencent(text);
  };

  if (source === "sina") return trySina();
  if (source === "tencent") return tryTencent();

  // auto: 优先新浪，失败兜底腾讯
  try {
    const data = await trySina();
    if (data.length > 0) return data;
    return await tryTencent();
  } catch (e) {
    return tryTencent();
  }
}

/**
 * 基金净值数据
 */
export interface FundQuote {
  code: string;
  name: string;
  netValue: number; // 单位净值
  estimateValue: number; // 估算净值
  percent: number; // 估算涨跌幅 %
  time: string; // 估算时间
  type: "fund";
  market: "FUND";
}

/**
 * 通过天天基金接口获取基金估值
 * http://fundgz.1234567.com.cn/js/501018.js
 * jsonpgz({"fundcode":"501018","name":"南方原油","jzrq":"2024-12-31","dwjz":"1.0860","gsz":"1.0871","gszzl":"0.10","gztime":"2025-01-02 15:00"});
 */
export async function fetchFunds(codes: string[]): Promise<FundQuote[]> {
  const result: FundQuote[] = [];
  await Promise.all(
    codes.map(async (code) => {
      try {
        const url = `http://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`;
        const buf = await httpGet(url);
        const text = buf.toString("utf-8");
        const m = text.match(/jsonpgz\((.*)\);?/);
        if (!m) return;
        const obj = JSON.parse(m[1]);
        result.push({
          code,
          name: obj.name,
          netValue: parseFloat(obj.dwjz) || 0,
          estimateValue: parseFloat(obj.gsz) || 0,
          percent: parseFloat(obj.gszzl) || 0,
          time: obj.gztime || "",
          type: "fund",
          market: "FUND",
        });
      } catch {
        /* ignore */
      }
    }),
  );
  // 保持顺序
  return codes
    .map((c) => result.find((r) => r.code === c))
    .filter((x): x is FundQuote => !!x);
}

/**
 * 股票搜索建议
 */
export interface StockSuggest {
  code: string; // 规范化后的代码，如 sh600519、hk00700、usAAPL、501018
  name: string; // 名称
  type: string; // 市场类型描述：沪A / 深A / 港股 / 美股 / 基金 等
}

function normalizeEastMoneyCode(item: any): string | null {
  const code = String(item.Code || item.code || "").trim();
  const quoteId = String(item.QuoteID || item.quoteId || "").trim();
  const market = String(
    item.MarketType || item.SecurityTypeName || item.TypeName || "",
  );
  if (!code) return null;
  if (/^\d{6}$/.test(code)) {
    if (market.includes("基金")) return code;
    if (quoteId.startsWith("1.") || market.includes("沪")) return `sh${code}`;
    if (quoteId.startsWith("0.") || market.includes("深")) return `sz${code}`;
    return code;
  }
  if (/^\d{5}$/.test(code) || market.includes("港")) return `hk${code.padStart(5, "0")}`;
  if (/^[A-Za-z.]+$/.test(code) || market.includes("美")) return `us${code.toUpperCase()}`;
  return code;
}

async function searchEastMoney(keyword: string): Promise<StockSuggest[]> {
  const url =
    `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(keyword)}` +
    `&type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=20`;
  const buf = await httpGet(url, { Referer: "https://www.eastmoney.com/" });
  const text = buf.toString("utf-8");
  const json = JSON.parse(text);
  const data: any[] =
    json?.QuotationCodeTable?.Data ||
    json?.QuotationCodeTable?.data ||
    json?.Data ||
    json?.data ||
    [];
  const result: StockSuggest[] = [];
  for (const item of data) {
    const code = normalizeEastMoneyCode(item);
    const name = String(item.Name || item.name || "").trim();
    const type = String(
      item.SecurityTypeName || item.MarketType || item.TypeName || "其它",
    ).trim();
    if (!code || !name) continue;
    result.push({ code, name, type });
  }
  return result;
}

/** 新浪 suggest 兜底 */
async function searchSina(keyword: string): Promise<StockSuggest[]> {
  const url = `https://suggest3.sinajs.cn/suggest/type=&key=${encodeURIComponent(keyword)}`;
  const buf = await httpGet(url);
  const text = iconv.decode(buf, "gbk");
  const m = text.match(/="([^"]*)"/);
  if (!m) return [];
  const list = m[1].split(";").filter(Boolean);
  const typeMap: Record<string, string> = {
    "11": "沪/深A",
    "12": "基金",
    "13": "债券",
    "15": "指数",
    "21": "指数",
    "31": "港股",
    "33": "ETF",
    "41": "美股",
    "71": "期货",
    "72": "外汇",
  };
  const result: StockSuggest[] = [];
  for (const row of list) {
    const cols = row.split(",");
    if (cols.length < 4) continue;
    const name = cols[0];
    const typeCode = cols[1];
    let code = cols[3];
    if (!code) continue;
    if (typeCode === "41" && !code.startsWith("gb_") && !code.startsWith("us")) {
      code = "us" + code.toUpperCase();
    } else if (code.startsWith("gb_")) {
      code = "us" + code.substring(3).toUpperCase();
    }
    result.push({ code, name, type: typeMap[typeCode] || "其它" });
  }
  return result;
}

function uniqueSuggest(list: StockSuggest[]): StockSuggest[] {
  const seen = new Set<string>();
  const result: StockSuggest[] = [];
  for (const item of list) {
    if (seen.has(item.code)) continue;
    seen.add(item.code);
    result.push(item);
  }
  return result;
}

/**
 * 搜索股票/指数/基金建议：东方财富优先，新浪兜底
 */
export async function searchStocks(keyword: string): Promise<StockSuggest[]> {
  const kw = keyword.trim();
  if (!kw) return [];
  try {
    const em = await searchEastMoney(kw);
    if (em.length > 0) {
      // 同时补一次新浪作为兜底补全，但东方财富结果排前面
      try {
        const sina = await searchSina(kw);
        return uniqueSuggest([...em, ...sina]).slice(0, 20);
      } catch {
        return uniqueSuggest(em).slice(0, 20);
      }
    }
  } catch {
    // fallback below
  }
  try {
    return uniqueSuggest(await searchSina(kw)).slice(0, 20);
  } catch {
    return [];
  }
}

/**
 * 基金搜索建议：东方财富优先，新浪兜底，返回 6 位基金代码
 */
export async function searchFunds(keyword: string): Promise<StockSuggest[]> {
  const list = await searchStocks(keyword);
  return uniqueSuggest(
    list
      .filter((x) => /基金|ETF|LOF|场内|场外/.test(x.type) || /^\d{6}$/.test(x.code))
      .map((x) => {
        const codeMatch = x.code.match(/\d{6}/);
        return {
          ...x,
          code: codeMatch ? codeMatch[0] : x.code,
          type: /基金|ETF|LOF/.test(x.type) ? x.type : "基金",
        };
      })
      .filter((x) => /^\d{6}$/.test(x.code)),
  ).slice(0, 20);
}

