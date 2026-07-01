import * as vscode from "vscode";
import { fetchStocks, StockQuote } from "../data/source";
import { getPositions, getStockProvider } from "./stockProvider";
import {
  calcFundQuotePnl,
  getFundPositionMap,
  getFundProvider,
} from "./fundProvider";

/**
 * 构造状态栏汇总 tooltip：顶部总持仓 / 总盈亏，下方每只个股的今日盈亏
 */
function buildSummaryTooltip(): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.isTrusted = true;
  md.supportHtml = false;

  const provider = getStockProvider();
  const quotes: StockQuote[] = provider?.quotes ?? [];
  const positions = getPositions();

  // 汇总
  let totalCost = 0;
  let totalValue = 0;
  let totalPnl = 0;
  let todayPnl = 0;
  const rows: { name: string; code: string; today: number; percent: number }[] =
    [];
  for (const q of quotes) {
    const p = positions[q.code];
    if (!p || p.cost <= 0 || p.shares <= 0) continue;
    totalCost += p.cost * p.shares;
    totalValue += q.price * p.shares;
    totalPnl += (q.price - p.cost) * p.shares;
    const t = q.change * p.shares;
    todayPnl += t;
    rows.push({ name: q.name, code: q.code, today: t, percent: q.percent });
  }
  const sign = (n: number) => (n >= 0 ? "+" : "");
  const totalPercent = totalCost ? (totalPnl / totalCost) * 100 : 0;

  if (rows.length === 0) {
    md.appendMarkdown(`**LeekMe 持仓汇总**\n\n`);
    md.appendMarkdown(`_暂未设置任何自选股的持仓信息_\n`);
    return md;
  }

  md.appendMarkdown(`### 持仓汇总（${rows.length} 只）\n\n`);
  md.appendMarkdown(`- 总市值: **${totalValue.toFixed(2)}**\n`);
  md.appendMarkdown(`- 总成本: ${totalCost.toFixed(2)}\n`);
  md.appendMarkdown(
    `- **总盈亏**: ${sign(totalPnl)}${totalPnl.toFixed(2)}  (${sign(totalPercent)}${totalPercent.toFixed(2)}%)\n`,
  );
  md.appendMarkdown(`\n---\n\n**今日盈亏明细**\n\n`);
  md.appendMarkdown(`| 名称 | 涨幅 | 今日盈亏 |\n`);
  md.appendMarkdown(`| ---- | ---: | -------: |\n`);
  rows
    .sort((a, b) => b.today - a.today)
    .forEach((r) => {
      md.appendMarkdown(
        `| ${r.name} | ${sign(r.percent)}${r.percent.toFixed(2)}% | ${sign(r.today)}${r.today.toFixed(2)} |\n`,
      );
    });
  md.appendMarkdown(
    `\n**今日合计**: ${sign(todayPnl)}${todayPnl.toFixed(2)}\n`,
  );
  return md;
}

/**
 * 构造基金持仓 tooltip：总持仓 / 总盈亏 / 今日盈亏 + 每只基金明细
 */
function buildFundTooltip(): {
  md: vscode.MarkdownString;
  todayTotal: number;
  totalPnl: number;
  hasData: boolean;
} {
  const md = new vscode.MarkdownString();
  md.isTrusted = true;
  const provider = getFundProvider();
  const quotes = provider?.quotes ?? [];
  const positions = getFundPositionMap();
  let totalCost = 0;
  let totalValue = 0;
  let totalPnl = 0;
  let todayPnl = 0;
  const rows: {
    name: string;
    code: string;
    percent: number;
    today: number;
    pnl: number;
    pnlPct: number;
  }[] = [];
  for (const q of quotes) {
    const p = positions[q.code];
    const pnl = calcFundQuotePnl(q, p);
    if (!pnl || !p) continue;
    totalCost += pnl.totalCost;
    totalValue += pnl.marketValue;
    totalPnl += pnl.totalPnl;
    todayPnl += pnl.todayPnl;
    rows.push({
      name: q.name,
      code: q.code,
      percent: q.percent,
      today: pnl.todayPnl,
      pnl: pnl.totalPnl,
      pnlPct: pnl.totalPct,
    });
  }
  const sign = (n: number) => (n >= 0 ? "+" : "");
  if (rows.length === 0) {
    md.appendMarkdown(`**LeekMe 基金持仓**\n\n_暂未设置任何基金持仓_\n`);
    return { md, todayTotal: 0, totalPnl: 0, hasData: false };
  }
  const totalPercent = totalCost ? (totalPnl / totalCost) * 100 : 0;
  md.appendMarkdown(`### 基金持仓（${rows.length} 只）\n\n`);
  md.appendMarkdown(`- 总市值: **${totalValue.toFixed(2)}**\n`);
  md.appendMarkdown(`- 总成本: ${totalCost.toFixed(2)}\n`);
  md.appendMarkdown(
    `- **总盈亏**: ${sign(totalPnl)}${totalPnl.toFixed(2)}  (${sign(totalPercent)}${totalPercent.toFixed(2)}%)\n`,
  );
  md.appendMarkdown(`\n---\n\n**今日盈亏明细**\n\n`);
  md.appendMarkdown(`| 名称 | 涨幅 | 今日盈亏 | 累计盈亏 |\n`);
  md.appendMarkdown(`| ---- | ---: | -------: | -------: |\n`);
  rows
    .sort((a, b) => b.today - a.today)
    .forEach((r) => {
      md.appendMarkdown(
        `| ${r.name} | ${sign(r.percent)}${r.percent.toFixed(2)}% | ${sign(r.today)}${r.today.toFixed(2)} | ${sign(r.pnl)}${r.pnl.toFixed(2)} |\n`,
      );
    });
  md.appendMarkdown(
    `\n**今日合计**: ${sign(todayPnl)}${todayPnl.toFixed(2)}\n`,
  );
  return { md, todayTotal: todayPnl, totalPnl, hasData: true };
}

/**
 * 状态栏行情管理器：根据配置在状态栏左侧渲染 N 个 StatusBarItem
 * 点击任一项弹出操作菜单：查看K线 / 从状态栏移除
 * 鼠标悬停 → 显示自选股全部持仓汇总 + 每只今日盈亏
 */
export class StatusBarManager {
  private items: vscode.StatusBarItem[] = [];
  private codeMap: string[] = [];
  private fundItem: vscode.StatusBarItem | undefined;

  constructor(private context: vscode.ExtensionContext) {
    context.subscriptions.push(
      vscode.commands.registerCommand(
        "leekme.statusBarItemClicked",
        async (code: string) => this.onItemClicked(code),
      ),
      vscode.commands.registerCommand("leekme.statusBarFundClicked", async () =>
        this.onFundClicked(),
      ),
    );
  }

  dispose() {
    this.items.forEach((i) => i.dispose());
    this.items = [];
    this.codeMap = [];
    this.fundItem?.dispose();
    this.fundItem = undefined;
  }

  private async onFundClicked() {
    const picked = await vscode.window.showQuickPick(
      [
        { label: "$(list-ordered) 打开基金持仓管理面板", action: "panel" },
        { label: "$(refresh) 刷新基金行情", action: "refresh" },
      ],
      { placeHolder: "基金操作" },
    );
    if (!picked) return;
    if (picked.action === "panel") {
      await vscode.commands.executeCommand("leekme.setAllFundPositions");
    } else if (picked.action === "refresh") {
      await vscode.commands.executeCommand("leekme.refresh");
    }
  }

  private async onItemClicked(code: string) {
    const picked = await vscode.window.showQuickPick(
      [
        { label: "$(graph) 查看K线/分时图", action: "chart" },
        { label: "$(close) 从状态栏移除", action: "remove" },
      ],
      { placeHolder: `${code} 操作` },
    );
    if (!picked) return;
    if (picked.action === "chart") {
      await vscode.commands.executeCommand("leekme.showChart", code);
    } else if (picked.action === "remove") {
      const cfg = vscode.workspace.getConfiguration("leekme");
      const cur = cfg.get<string[]>("statusBarStocks", []);
      const next = cur.filter((c) => c !== code);
      await cfg.update(
        "statusBarStocks",
        next,
        vscode.ConfigurationTarget.Global,
      );
      vscode.window.showInformationMessage(`已从状态栏移除 ${code}`);
      await this.update();
    }
  }

  /**
   * 拉取并刷新
   */
  async update() {
    const cfg = vscode.workspace.getConfiguration("leekme");
    if (cfg.get<boolean>("hideStatusBar", false)) {
      this.dispose();
      return;
    }
    const codes = cfg.get<string[]>("statusBarStocks", []);
    const source = cfg.get<"sina" | "tencent" | "auto">("dataSource", "auto");

    let quotes: StockQuote[] = [];
    try {
      quotes = await fetchStocks(codes, source);
    } catch {
      quotes = [];
    }

    if (this.items.length !== quotes.length) {
      this.dispose();
      for (let i = 0; i < quotes.length; i++) {
        const item = vscode.window.createStatusBarItem(
          vscode.StatusBarAlignment.Left,
          1000 - i,
        );
        this.items.push(item);
      }
    }

    this.codeMap = quotes.map((q) => q.code);

    quotes.forEach((q, idx) => {
      const item = this.items[idx];
      const sign = q.percent >= 0 ? "+" : "";
      const arrow = q.percent > 0 ? "↑" : q.percent < 0 ? "↓" : "·";
      item.text = `${q.name} ${q.price.toFixed(2)} ${arrow}${sign}${q.percent.toFixed(2)}%`;
      // 悬浮时显示完整汇总
      item.tooltip = buildSummaryTooltip();
      item.color =
        q.percent > 0
          ? new vscode.ThemeColor("charts.red")
          : q.percent < 0
            ? new vscode.ThemeColor("charts.green")
            : undefined;
      item.command = {
        command: "leekme.statusBarItemClicked",
        title: "操作",
        arguments: [q.code],
      };
      item.show();
    });

    // 更新基金状态栏项
    this.updateFundItem();
  }

  private updateFundItem() {
    const cfg = vscode.workspace.getConfiguration("leekme");
    if (cfg.get<boolean>("hideStatusBar", false)) {
      this.fundItem?.dispose();
      this.fundItem = undefined;
      return;
    }
    if (!this.fundItem) {
      this.fundItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        500,
      );
      this.fundItem.command = {
        command: "leekme.statusBarFundClicked",
        title: "基金操作",
      };
    }
    const tip = buildFundTooltip();
    const sign = (n: number) => (n >= 0 ? "+" : "");
    if (tip.hasData) {
      this.fundItem.text = `$(symbol-class) 基金 ${sign(tip.todayTotal)}${tip.todayTotal.toFixed(2)}`;
      this.fundItem.color =
        tip.todayTotal > 0
          ? new vscode.ThemeColor("charts.red")
          : tip.todayTotal < 0
            ? new vscode.ThemeColor("charts.green")
            : undefined;
    } else {
      this.fundItem.text = `$(symbol-class) 基金`;
      this.fundItem.color = undefined;
    }
    this.fundItem.tooltip = tip.md;
    this.fundItem.show();
  }
}
