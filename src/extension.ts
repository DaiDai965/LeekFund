import * as vscode from "vscode";
import {
  StockProvider,
  addStockCmd,
  removeStockCmd,
  setPositionCmd,
  setAllPositionsCmd,
  toggleStatusBarStockCmd,
  setExtensionContext,
} from "./views/stockProvider";
import {
  FundProvider,
  addFundCmd,
  removeFundCmd,
  setFundPositionCmd,
  setAllFundPositionsCmd,
  setFundExtensionContext,
} from "./views/fundProvider";
import { StatusBarManager } from "./views/statusBar";
import { showChart } from "./views/chartPanel";

let timer: NodeJS.Timeout | undefined;

export function activate(context: vscode.ExtensionContext) {
  setExtensionContext(context);
  setFundExtensionContext(context);
  const stockProvider = new StockProvider(context);
  const fundProvider = new FundProvider();
  const statusBar = new StatusBarManager(context);

  vscode.window.registerTreeDataProvider("leekme.stocks", stockProvider);
  vscode.window.registerTreeDataProvider("leekme.funds", fundProvider);

  // 注册命令
  context.subscriptions.push(
    vscode.commands.registerCommand("leekme.addStock", addStockCmd),
    vscode.commands.registerCommand("leekme.removeStock", removeStockCmd),
    vscode.commands.registerCommand("leekme.setPosition", setPositionCmd),
    vscode.commands.registerCommand(
      "leekme.setAllPositions",
      setAllPositionsCmd,
    ),
    vscode.commands.registerCommand(
      "leekme.toggleStatusBarStock",
      toggleStatusBarStockCmd,
    ),
    vscode.commands.registerCommand("leekme.addFund", addFundCmd),
    vscode.commands.registerCommand(
      "leekme.setFundPosition",
      setFundPositionCmd,
    ),
    vscode.commands.registerCommand(
      "leekme.setAllFundPositions",
      setAllFundPositionsCmd,
    ),
    vscode.commands.registerCommand("leekme.removeFund", removeFundCmd),
    vscode.commands.registerCommand("leekme.refresh", () => refreshAll()),
    vscode.commands.registerCommand("leekme.showChart", (code?: string) => {
      if (code) {
        showChart(code);
        return;
      }
      // 没传参时让用户选
      const cfg = vscode.workspace.getConfiguration("leekme");
      const list = cfg.get<string[]>("stocks", []);
      vscode.window
        .showQuickPick(list, { placeHolder: "选择要查看的股票" })
        .then((c) => {
          if (c) showChart(c);
        });
    }),
    vscode.commands.registerCommand("leekme.toggleStatusBar", async () => {
      const cfg = vscode.workspace.getConfiguration("leekme");
      const cur = cfg.get<boolean>("hideStatusBar", false);
      await cfg.update(
        "hideStatusBar",
        !cur,
        vscode.ConfigurationTarget.Global,
      );
      await statusBar.update();
    }),
  );

  // 配置变更时立即重启轮询
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("leekme")) {
        scheduleRefresh();
        refreshAll();
      }
    }),
    { dispose: () => statusBar.dispose() },
    { dispose: () => timer && clearInterval(timer) },
  );

  const refreshAll = async () => {
    await Promise.all([
      stockProvider.update(),
      fundProvider.update(),
      statusBar.update(),
    ]);
  };

  const scheduleRefresh = () => {
    if (timer) clearInterval(timer);
    const interval = vscode.workspace
      .getConfiguration("leekme")
      .get<number>("refreshInterval", 5000);
    timer = setInterval(refreshAll, Math.max(2000, interval));
  };

  refreshAll();
  scheduleRefresh();
}

export function deactivate() {
  if (timer) clearInterval(timer);
}
