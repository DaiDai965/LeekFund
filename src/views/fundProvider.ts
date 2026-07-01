import * as vscode from "vscode";
import { fetchFunds, FundQuote, searchFunds } from "../data/source";

export interface FundPosition {
  amount: number; // 基金持仓金额
}

type FundPositionMap = Record<string, FundPosition>;

const FUND_POSITIONS_KEY = "leekme.fundPositions";

let providerRef: FundProvider | undefined;
let contextRef: vscode.ExtensionContext | undefined;

export function setFundExtensionContext(ctx: vscode.ExtensionContext) {
  contextRef = ctx;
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

class FundTreeItem extends vscode.TreeItem {
  constructor(public readonly quote: FundQuote, position?: FundPosition) {
    super(
      `${quote.name}  ${quote.estimateValue.toFixed(4)}`,
      vscode.TreeItemCollapsibleState.None,
    );
    const sign = quote.percent >= 0 ? "+" : "";
    this.description = position?.amount
      ? `${sign}${quote.percent.toFixed(2)}%  持仓 ${position.amount.toFixed(2)}`
      : `${sign}${quote.percent.toFixed(2)}%  (净值 ${quote.netValue.toFixed(4)})`;

    const todayPnl = position?.amount
      ? (position.amount * quote.percent) / 100
      : 0;
    const pnlSign = todayPnl >= 0 ? "+" : "";
    const lines = [
      `**${quote.name}** (${quote.code})`,
      "",
      `- 单位净值: ${quote.netValue}`,
      `- 估算净值: ${quote.estimateValue}`,
      `- 估算涨跌: ${sign}${quote.percent.toFixed(2)}%`,
      `- 估算时间: ${quote.time}`,
    ];
    if (position?.amount) {
      lines.push(
        "",
        `**持仓**`,
        `- 持仓金额: ${position.amount.toFixed(2)}`,
        `- 今日估算盈亏: ${pnlSign}${todayPnl.toFixed(2)}`,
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

  private quotes: FundQuote[] = [];

  constructor() {
    providerRef = this;
  }

  refresh() {
    this._onDidChangeTreeData.fire(undefined);
  }

  async update(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("leekme");
    const codes = cfg.get<string[]>("funds", []);
    try {
      this.quotes = await fetchFunds(codes);
    } catch {
      this.quotes = [];
    }
    this.refresh();
  }

  getTreeItem(e: vscode.TreeItem) {
    return e;
  }

  getChildren() {
    if (this.quotes.length === 0)
      return [new EmptyItem("暂无基金，点击 + 添加")];
    const positions = getFundPositions();
    return this.quotes.map((q) => new FundTreeItem(q, positions[q.code]));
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
    `是否设置 ${name ?? code} 的持仓金额？`,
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
  const input = await vscode.window.showInputBox({
    title: `设置 ${name ?? code} 的基金持仓金额`,
    prompt: "输入持仓金额（留空清除）",
    value: cur ? String(cur.amount) : "",
    validateInput: (v) => {
      if (!v.trim()) return null;
      return /^\d+(\.\d+)?$/.test(v.trim()) ? null : "请输入数字";
    },
  });
  if (input === undefined) return;
  const value = input.trim();
  if (!value) {
    delete positions[code];
    await setFundPositions(positions);
    vscode.window.showInformationMessage(`已清除 ${name ?? code} 的基金持仓`);
    return;
  }
  positions[code] = { amount: parseFloat(value) };
  await setFundPositions(positions);
  vscode.window.showInformationMessage(`已保存 ${name ?? code} 基金持仓金额`);
}

export async function setFundPositionCmd(item?: vscode.TreeItem) {
  const quote = (item as any)?.quote as FundQuote | undefined;
  if (quote) {
    await editFundPosition(quote.code, quote.name);
  } else {
    const cfg = vscode.workspace.getConfiguration("leekme");
    const list = cfg.get<string[]>("funds", []);
    const picked = await vscode.window.showQuickPick(list, {
      placeHolder: "选择要设置持仓金额的基金",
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
