import * as vscode from "vscode";
import { fetchFunds, FundQuote, searchFunds } from "../data/source";
import { showFundPositionPanel } from "./fundPositionPanel";

/**
 * 基金持仓：持仓份额 + 平均成本（单位净值）
 */
export interface FundPosition {
  shares: number;
  cost: number;
}

type FundPositionMap = Record<string, FundPosition>;

const FUND_POSITIONS_KEY = "leekme.fundPositions";

let providerRef: FundProvider | undefined;
let contextRef: vscode.ExtensionContext | undefined;

export function setFundExtensionContext(ctx: vscode.ExtensionContext) {
  contextRef = ctx;
  cleanLegacyPositions();
}

function getFundPositions(): FundPositionMap {
  if (!contextRef) return {};
  return contextRef.globalState.get<FundPositionMap>(FUND_POSITIONS_KEY, {});
}

async function setFundPositions(map: FundPositionMap) {
  if (!contextRef) return;
  await contextRef.globalState.update(FUND_POSITIONS_KEY, map);
  try {
    contextRef.globalState.setKeysForSync([FUND_POSITIONS_KEY]);
  } catch {
    /* ignore */
  }
}

/**
 * 清理旧版仅有 amount 的记录，丢弃这些历史持仓
 */
function cleanLegacyPositions() {
  if (!contextRef) return;
  const raw = contextRef.globalState.get<Record<string, any>>(
    FUND_POSITIONS_KEY,
    {},
  );
  let changed = false;
  const next: FundPositionMap = {};
  for (const [code, value] of Object.entries(raw || {})) {
    if (
      value &&
      typeof value.shares === "number" &&
      value.shares > 0 &&
      typeof value.cost === "number" &&
      value.cost > 0
    ) {
      next[code] = { shares: value.shares, cost: value.cost };
    } else {
      changed = true;
    }
  }
  if (changed) void setFundPositions(next);
}

/**
 * 根据持仓推算：市值 / 持仓成本 / 总盈亏 / 今日盈亏
 */
function calcFundPnl(quote: FundQuote, position: FundPosition | undefined) {
  if (!position || position.shares <= 0 || position.cost <= 0) return null;
  const price = quote.estimateValue || quote.netValue;
  const marketValue = price * position.shares;
  const totalCost = position.cost * position.shares;
  const totalPnl = marketValue - totalCost;
  const totalPct = totalCost > 0 ? (totalPnl / totalCost) * 100 : 0;
  const todayPnl = position.shares * price * (quote.percent / 100);
  return { marketValue, totalCost, totalPnl, totalPct, todayPnl };
}

class FundTreeItem extends vscode.TreeItem {
  constructor(
    public readonly quote: FundQuote,
    position?: FundPosition,
  ) {
    super(
      `${quote.name}  ${quote.estimateValue.toFixed(4)}`,
      vscode.TreeItemCollapsibleState.None,
    );
    const sign = quote.percent >= 0 ? "+" : "";
    const pnl = calcFundPnl(quote, position);
    if (pnl) {
      const pnlSign = pnl.todayPnl >= 0 ? "+" : "";
      this.description = `${sign}${quote.percent.toFixed(2)}%  今日 ${pnlSign}${pnl.todayPnl.toFixed(2)}`;
    } else {
      this.description = `${sign}${quote.percent.toFixed(2)}%  (净值 ${quote.netValue.toFixed(4)})`;
    }

    const lines = [
      `**${quote.name}** (${quote.code})`,
      "",
      `- 单位净值: ${quote.netValue}`,
      `- 估算净值: ${quote.estimateValue}`,
      `- 估算涨跌: ${sign}${quote.percent.toFixed(2)}%`,
      `- 估算时间: ${quote.time}`,
    ];
    if (pnl && position) {
      const s = (n: number) => (n >= 0 ? "+" : "");
      lines.push(
        "",
        `**持仓**`,
        `- 持有份额: ${position.shares}`,
        `- 平均成本: ${position.cost.toFixed(4)}`,
        `- 持仓成本: ${pnl.totalCost.toFixed(2)}`,
        `- 当前市值: ${pnl.marketValue.toFixed(2)}`,
        `- 总盈亏: ${s(pnl.totalPnl)}${pnl.totalPnl.toFixed(2)} (${s(pnl.totalPct)}${pnl.totalPct.toFixed(2)}%)`,
        `- 今日估算盈亏: ${s(pnl.todayPnl)}${pnl.todayPnl.toFixed(2)}`,
      );
    }
    this.tooltip = new vscode.MarkdownString(lines.join("\n"));
    this.contextValue = "fund";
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
  }
}

class EmptyItem extends vscode.TreeItem {
  constructor(msg: string) {
    super(msg);
    this.iconPath = new vscode.ThemeIcon("info");
  }
}

export class FundProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    vscode.TreeItem | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private _quotes: FundQuote[] = [];

  constructor() {
    providerRef = this;
  }

  get quotes(): FundQuote[] {
    return this._quotes;
  }

  refresh() {
    this._onDidChangeTreeData.fire(undefined);
  }

  async update(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("leekme");
    const codes = cfg.get<string[]>("funds", []);
    try {
      this._quotes = await fetchFunds(codes);
    } catch {
      this._quotes = [];
    }
    this.refresh();
  }

  getTreeItem(e: vscode.TreeItem) {
    return e;
  }

  getChildren() {
    if (this._quotes.length === 0)
      return [new EmptyItem("暂无基金，点击 + 添加")];
    const positions = getFundPositions();
    return this._quotes.map((q) => new FundTreeItem(q, positions[q.code]));
  }
}

export async function addFundCmd() {
  const qp = vscode.window.createQuickPick<
    vscode.QuickPickItem & { code?: string; name?: string }
  >();
  qp.title = "添加基金";
  qp.placeholder = "输入基金名称、拼音或代码，例如：南方原油、501018";
  qp.matchOnDescription = true;
  qp.matchOnDetail = true;

  let token = 0;
  let timer: NodeJS.Timeout | undefined;

  const doSearch = async (keyword: string) => {
    const my = ++token;
    if (!keyword.trim()) {
      qp.items = [];
      return;
    }
    qp.busy = true;
    try {
      const list = await searchFunds(keyword);
      if (my !== token) return;
      qp.items = list.map((f) => ({
        label: `$(symbol-class) ${f.name}`,
        description: f.code,
        detail: f.type,
        code: f.code,
        name: f.name,
      }));
    } finally {
      if (my === token) qp.busy = false;
    }
  };

  qp.onDidChangeValue((value) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => doSearch(value), 200);
  });

  qp.onDidAccept(async () => {
    const sel = qp.selectedItems[0];
    qp.hide();
    const raw = qp.value.trim();
    const code = sel?.code ?? raw;
    const name = sel?.name ?? code;
    if (!/^\d{6}$/.test(code)) {
      vscode.window.showWarningMessage("请选择或输入 6 位基金代码");
      return;
    }
    await addFundToConfig(code, name);
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

async function addFundToConfig(code: string, name?: string) {
  const cfg = vscode.workspace.getConfiguration("leekme");
  const list = cfg.get<string[]>("funds", []);
  const already = list.includes(code);
  if (!already) {
    list.push(code);
    await cfg.update("funds", list, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`已添加基金 ${name ?? code}`);
  } else {
    vscode.window.showInformationMessage(`${name ?? code} 已存在`);
  }
  providerRef?.update();

  const choice = await vscode.window.showInformationMessage(
    `是否设置 ${name ?? code} 的持仓（份额 + 平均成本）？`,
    "立即设置",
    "稍后",
  );
  if (choice === "立即设置") {
    await editFundPosition(code, name);
    providerRef?.update();
  }
}

async function editFundPosition(code: string, name?: string) {
  const positions = getFundPositions();
  const cur = positions[code];

  const sharesInput = await vscode.window.showInputBox({
    title: `设置 ${name ?? code} 的持仓份额`,
    prompt: "输入基金持仓份额（留空清除持仓）",
    value: cur ? String(cur.shares) : "",
    validateInput: (v) => {
      if (!v.trim()) return null;
      return /^\d+(\.\d+)?$/.test(v.trim()) ? null : "请输入数字";
    },
  });
  if (sharesInput === undefined) return;
  const sharesText = sharesInput.trim();
  if (!sharesText) {
    delete positions[code];
    await setFundPositions(positions);
    vscode.window.showInformationMessage(`已清除 ${name ?? code} 的基金持仓`);
    return;
  }

  const costInput = await vscode.window.showInputBox({
    title: `设置 ${name ?? code} 的平均成本（单位净值）`,
    prompt: "输入建仓时的单位净值 / 平均成本",
    value: cur ? String(cur.cost) : "",
    validateInput: (v) =>
      /^\d+(\.\d+)?$/.test(v.trim()) ? null : "请输入数字",
  });
  if (costInput === undefined) return;

  positions[code] = {
    shares: parseFloat(sharesText),
    cost: parseFloat(costInput.trim()),
  };
  await setFundPositions(positions);
  vscode.window.showInformationMessage(`已保存 ${name ?? code} 基金持仓`);
}

export async function setFundPositionCmd(item?: vscode.TreeItem) {
  const quote = (item as any)?.quote as FundQuote | undefined;
  if (quote) {
    await editFundPosition(quote.code, quote.name);
  } else {
    const cfg = vscode.workspace.getConfiguration("leekme");
    const list = cfg.get<string[]>("funds", []);
    const picked = await vscode.window.showQuickPick(list, {
      placeHolder: "选择要设置持仓的基金",
    });
    if (!picked) return;
    await editFundPosition(picked);
  }
  providerRef?.update();
}

export async function removeFundCmd(item: vscode.TreeItem) {
  const quote = (item as any).quote as FundQuote | undefined;
  if (!quote) return;
  const cfg = vscode.workspace.getConfiguration("leekme");
  const list = cfg.get<string[]>("funds", []).filter((c) => c !== quote.code);
  await cfg.update("funds", list, vscode.ConfigurationTarget.Global);
  const positions = getFundPositions();
  if (positions[quote.code]) {
    delete positions[quote.code];
    await setFundPositions(positions);
  }
  providerRef?.update();
}

export function getFundPositionMap(): FundPositionMap {
  return getFundPositions();
}

export function getFundProvider(): FundProvider | undefined {
  return providerRef;
}

export function calcFundQuotePnl(
  quote: FundQuote,
  position: FundPosition | undefined,
) {
  return calcFundPnl(quote, position);
}

/**
 * 打开基金持仓管理面板：表格形式编辑所有基金的持仓份额和平均成本
 */
export async function setAllFundPositionsCmd() {
  if (!contextRef) return;
  const cfg = vscode.workspace.getConfiguration("leekme");
  const codes = cfg.get<string[]>("funds", []);
  if (codes.length === 0) {
    vscode.window.showInformationMessage("暂无自选基金，请先添加");
    return;
  }
  const positions = getFundPositions();
  const quotes = providerRef?.quotes ?? [];

  showFundPositionPanel(contextRef, codes, quotes, positions, {
    onSave: async (next) => {
      await setFundPositions(next);
      providerRef?.update();
    },
    onDeleteFund: async (code) => {
      const cfg2 = vscode.workspace.getConfiguration("leekme");
      const list = cfg2.get<string[]>("funds", []).filter((c) => c !== code);
      await cfg2.update("funds", list, vscode.ConfigurationTarget.Global);
      const ps = getFundPositions();
      if (ps[code]) {
        delete ps[code];
        await setFundPositions(ps);
      }
      providerRef?.update();
    },
  });
}
