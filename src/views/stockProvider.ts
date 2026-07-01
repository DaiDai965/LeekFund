import * as vscode from "vscode";
import { fetchStocks, searchStocks, StockQuote } from "../data/source";
import { showPositionPanel } from "./positionPanel";

/**
 * 全局 StockProvider 单例引用 + 上下文，供命令处理函数访问
 */
let providerRef: StockProvider | undefined;
let contextRef: vscode.ExtensionContext | undefined;

export function setExtensionContext(ctx: vscode.ExtensionContext) {
  contextRef = ctx;
  // 启动时尝试一次配置迁移
  migratePositionsFromConfig();
}

export function getStockProvider(): StockProvider | undefined {
  return providerRef;
}

/**
 * 持仓信息
 */
export interface Position {
  cost: number; // 成本价
  shares: number; // 持仓股数
}

type PositionMap = Record<string, Position>;

const POSITIONS_KEY = "leekme.positions";

/**
 * 持仓持久化：使用 context.globalState（独立于 VSCode 设置文件，
 * 不会被用户改 settings.json 时误清除，且跨会话长期保存）
 */
export function getPositions(): PositionMap {
  if (!contextRef) return {};
  return contextRef.globalState.get<PositionMap>(POSITIONS_KEY, {});
}

async function setPositions(map: PositionMap) {
  if (!contextRef) return;
  await contextRef.globalState.update(POSITIONS_KEY, map);
  // 同步显式 keys，保证 reload 后仍能读取
  try {
    contextRef.globalState.setKeysForSync([POSITIONS_KEY]);
  } catch {
    /* 部分宿主可能不支持，忽略 */
  }
}

/**
 * 从旧版的 workspace 配置迁移到 globalState（一次性）
 */
async function migratePositionsFromConfig() {
  if (!contextRef) return;
  const migrated = contextRef.globalState.get<boolean>(
    "leekme.positionsMigrated",
    false,
  );
  if (migrated) return;
  const fromConfig = vscode.workspace
    .getConfiguration("leekme")
    .get<PositionMap>("positions", {});
  if (fromConfig && Object.keys(fromConfig).length > 0) {
    const current = getPositions();
    // 合并：以 globalState 已有为准，缺失的从 config 补
    const merged: PositionMap = { ...fromConfig, ...current };
    await setPositions(merged);
  }
  await contextRef.globalState.update("leekme.positionsMigrated", true);
}

/**
 * 自选股 TreeItem
 */
class StockTreeItem extends vscode.TreeItem {
  constructor(
    public readonly quote: StockQuote,
    position?: Position,
    pinnedToStatusBar?: boolean,
  ) {
    const priceFmt = quote.price.toFixed(quote.market === "A" ? 2 : 3);
    const pinMark = pinnedToStatusBar ? "📌 " : "";
    super(
      `${pinMark}${quote.name}  ${priceFmt}`,
      vscode.TreeItemCollapsibleState.None,
    );
    const sign = quote.percent >= 0 ? "+" : "";

    // 描述：仅当日涨跌
    const description = `${sign}${quote.percent.toFixed(2)}%  (${sign}${quote.change.toFixed(2)})`;
    const tooltipLines = [
      `**${quote.name}** (${quote.code})`,
      "",
      `- 现价: ${quote.price}`,
      `- 涨跌: ${sign}${quote.change.toFixed(2)} (${sign}${quote.percent.toFixed(2)}%)`,
      `- 开盘: ${quote.open}`,
      `- 昨收: ${quote.yestclose}`,
      `- 最高: ${quote.high}`,
      `- 最低: ${quote.low}`,
      `- 时间: ${quote.time}`,
    ];

    // tooltip 中保留持仓详情（不在 description 中显示）
    if (position && position.shares > 0 && position.cost > 0) {
      const pnl = (quote.price - position.cost) * position.shares;
      const pnlPercent = ((quote.price - position.cost) / position.cost) * 100;
      const pnlSign = pnl >= 0 ? "+" : "";
      tooltipLines.push(
        "",
        `**持仓**`,
        `- 成本: ${position.cost}`,
        `- 数量: ${position.shares}`,
        `- 市值: ${(quote.price * position.shares).toFixed(2)}`,
        `- 盈亏: ${pnlSign}${pnl.toFixed(2)} (${pnlSign}${pnlPercent.toFixed(2)}%)`,
      );
    }

    this.description = description;
    this.tooltip = new vscode.MarkdownString(tooltipLines.join("\n"));
    this.contextValue = "stock";

    // 红涨绿跌
    const color =
      quote.percent > 0
        ? new vscode.ThemeColor("charts.red")
        : quote.percent < 0
          ? new vscode.ThemeColor("charts.green")
          : new vscode.ThemeColor("charts.foreground");
    this.iconPath = new vscode.ThemeIcon(
      quote.percent > 0
        ? "arrow-up"
        : quote.percent < 0
          ? "arrow-down"
          : "dash",
      color,
    );
    this.command = {
      command: "leekme.showChart",
      title: "查看K线",
      arguments: [quote.code],
    };
  }
}

class ErrorTreeItem extends vscode.TreeItem {
  constructor(message: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon("warning");
  }
}

export class StockProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    vscode.TreeItem | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private _quotes: StockQuote[] = [];
  private lastError: string | null = null;

  constructor(private context: vscode.ExtensionContext) {
    providerRef = this;
  }

  get quotes(): StockQuote[] {
    return this._quotes;
  }

  refresh() {
    this._onDidChangeTreeData.fire(undefined);
  }

  async update(): Promise<StockQuote[]> {
    const cfg = vscode.workspace.getConfiguration("leekme");
    const codes = cfg.get<string[]>("stocks", []);
    const source = cfg.get<"sina" | "tencent" | "auto">("dataSource", "auto");
    try {
      this._quotes = await fetchStocks(codes, source);
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
    }
    this.refresh();
    return this._quotes;
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): vscode.TreeItem[] {
    if (this.lastError)
      return [new ErrorTreeItem(`加载失败：${this.lastError}`)];
    if (this._quotes.length === 0)
      return [new ErrorTreeItem("暂无数据，点击右上角 + 添加自选股")];
    const positions = getPositions();
    const pinned = new Set(
      vscode.workspace
        .getConfiguration("leekme")
        .get<string[]>("statusBarStocks", []),
    );
    return this._quotes.map(
      (q) => new StockTreeItem(q, positions[q.code], pinned.has(q.code)),
    );
  }
}

/**
 * 添加股票命令：边输入边搜索，可在添加时直接录入持仓
 */
export async function addStockCmd() {
  const qp = vscode.window.createQuickPick<
    vscode.QuickPickItem & { code?: string }
  >();
  qp.title = "添加股票 / 基金";
  qp.placeholder =
    "输入股票名称、拼音首字母或代码，例如：平安、PAYH、600519、AAPL";
  qp.matchOnDescription = true;
  qp.matchOnDetail = true;
  qp.busy = false;

  let token = 0;

  const doSearch = async (keyword: string) => {
    const my = ++token;
    if (!keyword.trim()) {
      qp.items = [];
      return;
    }
    qp.busy = true;
    try {
      const list = await searchStocks(keyword);
      if (my !== token) return;
      qp.items = list.map((s: { name: string; code: string; type: string }) => ({
        label: `$(graph) ${s.name}`,
        description: s.code,
        detail: s.type,
        code: s.code,
      }));
    } finally {
      if (my === token) qp.busy = false;
    }
  };

  let timer: NodeJS.Timeout | undefined;
  qp.onDidChangeValue((value) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => doSearch(value), 200);
  });

  qp.onDidAccept(async () => {
    const sel = qp.selectedItems[0];
    qp.hide();
    let code: string | undefined;
    let name: string | undefined;
    if (sel && sel.code) {
      code = sel.code;
      // 从 label 去掉前面的 $(graph) 图标
      name = (sel.label || "").replace(/^\$\(graph\)\s*/, "");
    } else {
      const raw = qp.value.trim();
      if (raw) code = raw;
    }
    if (!code) return;
    await addCodeToConfig(code, name);
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

async function addCodeToConfig(code: string, name?: string) {
  const cfg = vscode.workspace.getConfiguration("leekme");
  const list = cfg.get<string[]>("stocks", []);
  const already = list.includes(code);
  if (!already) {
    list.push(code);
    await cfg.update("stocks", list, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`已添加 ${name ?? code}`);
  } else {
    vscode.window.showInformationMessage(`${name ?? code} 已存在`);
  }

  // 立即刷新自选股列表
  providerRef?.update();

  // 询问是否录入持仓
  const choice = await vscode.window.showInformationMessage(
    `是否为 ${name ?? code} 设置持仓（成本价 / 数量）？`,
    "立即设置",
    "稍后",
  );
  if (choice === "立即设置") {
    await editPosition(code, name);
    providerRef?.update();
  }
}

/**
 * 弹出输入框设置 / 修改持仓
 * 返回 "cancel" 表示用户按下了 ESC，调用方可据此中断批量流程
 */
async function editPosition(
  code: string,
  name?: string,
): Promise<"ok" | "cancel"> {
  const positions = getPositions();
  const cur = positions[code];

  const costInput = await vscode.window.showInputBox({
    title: `设置 ${name ?? code} 的成本价`,
    prompt: "输入成本价（留空清除持仓）",
    value: cur ? String(cur.cost) : "",
    validateInput: (v) => {
      if (!v.trim()) return null;
      return /^\d+(\.\d+)?$/.test(v.trim()) ? null : "请输入数字";
    },
  });
  if (costInput === undefined) return "cancel";
  const cost = costInput.trim();
  if (!cost) {
    delete positions[code];
    await setPositions(positions);
    vscode.window.showInformationMessage(`已清除 ${name ?? code} 的持仓`);
    return "ok";
  }

  const sharesInput = await vscode.window.showInputBox({
    title: `设置 ${name ?? code} 的持仓数量`,
    prompt: "输入持仓股数（A股以股为单位）",
    value: cur ? String(cur.shares) : "100",
    validateInput: (v) =>
      /^\d+(\.\d+)?$/.test(v.trim()) ? null : "请输入数字",
  });
  if (sharesInput === undefined) return "cancel";

  positions[code] = {
    cost: parseFloat(cost),
    shares: parseFloat(sharesInput.trim()),
  };
  await setPositions(positions);
  vscode.window.showInformationMessage(`已保存 ${name ?? code} 持仓信息`);
  return "ok";
}

/**
 * 设置持仓命令（右键菜单触发）
 */
export async function setPositionCmd(item: vscode.TreeItem) {
  const quote = (item as any).quote as StockQuote | undefined;
  if (!quote) {
    // 没传 item 时让用户选
    const cfg = vscode.workspace.getConfiguration("leekme");
    const list = cfg.get<string[]>("stocks", []);
    const picked = await vscode.window.showQuickPick(list, {
      placeHolder: "选择要设置持仓的股票",
    });
    if (!picked) return;
    await editPosition(picked);
  } else {
    await editPosition(quote.code, quote.name);
  }
  providerRef?.update();
}

/**
 * 批量设置全部自选股持仓：打开 Webview 表格面板编辑
 */
export async function setAllPositionsCmd() {
  const cfg = vscode.workspace.getConfiguration("leekme");
  const codes = cfg.get<string[]>("stocks", []);
  if (codes.length === 0) {
    vscode.window.showInformationMessage("暂无自选股，请先添加");
    return;
  }
  const positions = getPositions();
  const quotes = providerRef?.quotes ?? [];

  showPositionPanel(contextRef!, codes, quotes, positions, {
    onSave: async (next) => {
      await setPositions(next);
      providerRef?.update();
    },
    onDeleteStock: async (code) => {
      const cfg2 = vscode.workspace.getConfiguration("leekme");
      const list = cfg2.get<string[]>("stocks", []).filter((c) => c !== code);
      await cfg2.update("stocks", list, vscode.ConfigurationTarget.Global);
      const ps = getPositions();
      if (ps[code]) {
        delete ps[code];
        await setPositions(ps);
      }
      providerRef?.update();
    },
  });
}

/**
 * 切换股票是否显示在状态栏（右键菜单触发）
 *   - 若已在状态栏：移除并提示
 *   - 否则：加入状态栏
 *   - 当传入 item 为 undefined（命令面板调用）时，弹 QuickPick 让用户选
 */
export async function toggleStatusBarStockCmd(item?: vscode.TreeItem) {
  const cfg = vscode.workspace.getConfiguration("leekme");
  let code: string | undefined;
  let name: string | undefined;
  const quote = (item as any)?.quote as StockQuote | undefined;
  if (quote) {
    code = quote.code;
    name = quote.name;
  } else {
    const list = cfg.get<string[]>("stocks", []);
    const quotes = providerRef?.quotes ?? [];
    const picked = await vscode.window.showQuickPick(
      list.map((c) => {
        const q = quotes.find((x) => x.code === c);
        return {
          label: q?.name ?? c,
          description: c,
          code: c,
        };
      }),
      { placeHolder: "选择要切换状态栏显示的股票" },
    );
    if (!picked) return;
    code = (picked as any).code;
    name = picked.label;
  }
  if (!code) return;

  const cur = cfg.get<string[]>("statusBarStocks", []);
  let next: string[];
  let msg: string;
  if (cur.includes(code)) {
    next = cur.filter((c) => c !== code);
    msg = `已从状态栏移除 ${name ?? code}`;
  } else {
    next = [...cur, code];
    msg = `已添加 ${name ?? code} 到状态栏`;
  }
  await cfg.update("statusBarStocks", next, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(msg);
}

/**
 * 删除股票命令
 */
export async function removeStockCmd(item: vscode.TreeItem) {
  const quote = (item as any).quote as StockQuote | undefined;
  if (!quote) return;
  const cfg = vscode.workspace.getConfiguration("leekme");
  const list = cfg.get<string[]>("stocks", []).filter((c) => c !== quote.code);
  await cfg.update("stocks", list, vscode.ConfigurationTarget.Global);

  // 顺手清掉对应持仓
  const positions = getPositions();
  if (positions[quote.code]) {
    delete positions[quote.code];
    await setPositions(positions);
  }

  vscode.window.showInformationMessage(`已删除 ${quote.name}`);
  providerRef?.update();
}
