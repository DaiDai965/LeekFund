import * as vscode from "vscode";
import { StockQuote } from "../data/source";

export interface PositionItem {
  code: string;
  name: string;
  cost: number;
  shares: number;
}

export interface PositionPanelCallbacks {
  onSave: (
    next: Record<string, { cost: number; shares: number }>,
  ) => Promise<void>;
  onDeleteStock: (code: string) => Promise<void>;
}

/**
 * 持仓管理面板：表格形式编辑所有自选股的持仓，支持删除股票
 */
export function showPositionPanel(
  context: vscode.ExtensionContext,
  codes: string[],
  quotes: StockQuote[],
  positions: Record<string, { cost: number; shares: number }>,
  callbacks: PositionPanelCallbacks,
) {
  const panel = vscode.window.createWebviewPanel(
    "leekme.positions",
    "持仓管理",
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );

  const buildItems = (
    codeList: string[],
    qs: StockQuote[],
    ps: Record<string, { cost: number; shares: number }>,
  ): PositionItem[] =>
    codeList.map((code) => {
      const q = qs.find((x) => x.code === code);
      const p = ps[code];
      return {
        code,
        name: q?.name ?? code,
        cost: p?.cost ?? 0,
        shares: p?.shares ?? 0,
      };
    });

  const items = buildItems(codes, quotes, positions);
  panel.webview.html = renderHtml(items, quotes);

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (msg?.type === "save" && Array.isArray(msg.data)) {
      const next: Record<string, { cost: number; shares: number }> = {};
      for (const row of msg.data as PositionItem[]) {
        const cost = Number(row.cost);
        const shares = Number(row.shares);
        if (cost > 0 && shares > 0) {
          next[row.code] = { cost, shares };
        }
      }
      await callbacks.onSave(next);
      panel.webview.postMessage({ type: "saved" });
      vscode.window.showInformationMessage("持仓已保存");
    } else if (msg?.type === "delete" && typeof msg.code === "string") {
      const code = msg.code as string;
      const name =
        (msg.name as string) ||
        items.find((i) => i.code === code)?.name ||
        code;
      const ans = await vscode.window.showWarningMessage(
        `确定删除自选股 ${name}（${code}）？同时会清除其持仓。`,
        { modal: true },
        "删除",
      );
      if (ans !== "删除") {
        panel.webview.postMessage({ type: "deleteCanceled", code });
        return;
      }
      await callbacks.onDeleteStock(code);
      panel.webview.postMessage({ type: "deleted", code });
    } else if (msg?.type === "close") {
      panel.dispose();
    }
  });
}

function renderHtml(items: PositionItem[], quotes: StockQuote[]): string {
  const priceMap: Record<string, number> = {};
  quotes.forEach((q) => (priceMap[q.code] = q.price));
  const initData = JSON.stringify({ items, priceMap });

  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<title>持仓管理</title>
<style>
  body {
    font-family: -apple-system, "Segoe UI", sans-serif;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 16px;
    margin: 0;
  }
  h2 { margin: 0 0 12px; }
  .tip { opacity: 0.7; font-size: 12px; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; }
  th, td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--vscode-editorWidget-border, #444);
    text-align: left;
    font-size: 13px;
  }
  th { background: var(--vscode-editorWidget-background); font-weight: 600; }
  tr.removing { opacity: 0.3; text-decoration: line-through; }
  input[type="number"] {
    width: 100%;
    box-sizing: border-box;
    padding: 4px 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    border-radius: 3px;
  }
  input[type="number"]:focus { outline: 1px solid var(--vscode-focusBorder); }
  .right { text-align: right; }
  .center { text-align: center; }
  .red { color: #e74c3c; }
  .green { color: #27ae60; }
  .actions {
    position: sticky;
    bottom: 0;
    background: var(--vscode-editor-background);
    padding: 12px 0;
    border-top: 1px solid var(--vscode-editorWidget-border, #444);
    margin-top: 16px;
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  button {
    padding: 6px 18px;
    cursor: pointer;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    border-radius: 3px;
    font-size: 13px;
  }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.danger {
    background: transparent;
    color: #e74c3c;
    padding: 2px 8px;
    font-size: 12px;
    border: 1px solid #e74c3c40;
  }
  button.danger:hover { background: #e74c3c20; }
  .summary {
    margin-top: 14px;
    padding: 10px 14px;
    background: var(--vscode-editorWidget-background);
    border-radius: 4px;
    font-size: 13px;
  }
  .empty { padding: 24px; text-align: center; opacity: 0.6; }
</style>
</head>
<body>
  <h2>持仓管理</h2>
  <div class="tip">编辑成本价与持仓数量，留空或填 0 表示不持仓；点 删除 可移除自选股。</div>
  <table>
    <thead>
      <tr>
        <th style="width:22%">名称</th>
        <th style="width:14%">代码</th>
        <th style="width:10%" class="right">现价</th>
        <th style="width:16%" class="right">成本价</th>
        <th style="width:12%" class="right">数量</th>
        <th style="width:16%" class="right">盈亏</th>
        <th style="width:10%" class="center">操作</th>
      </tr>
    </thead>
    <tbody id="tbody"></tbody>
  </table>
  <div id="emptyTip" class="empty" style="display:none">没有自选股了</div>
  <div class="summary" id="summary"></div>
  <div class="actions">
    <button class="secondary" id="btnCancel">关闭</button>
    <button id="btnSave">保存</button>
  </div>

<script>
  const vscode = acquireVsCodeApi();
  const initial = ${initData};
  let items = initial.items;
  const priceMap = initial.priceMap || {};

  function renderRow(row, idx) {
    const price = priceMap[row.code] || 0;
    return \`<tr data-idx="\${idx}" data-code="\${row.code}">
      <td>\${row.name}</td>
      <td>\${row.code}</td>
      <td class="right price">\${price ? price.toFixed(3) : '-'}</td>
      <td class="right"><input type="number" step="0.001" min="0" class="cost" value="\${row.cost || ''}" placeholder="成本价" /></td>
      <td class="right"><input type="number" step="1" min="0" class="shares" value="\${row.shares || ''}" placeholder="数量" /></td>
      <td class="right pnl">-</td>
      <td class="center"><button class="danger btnDel">删除</button></td>
    </tr>\`;
  }

  const tbody = document.getElementById('tbody');
  const emptyTip = document.getElementById('emptyTip');

  function renderAll() {
    tbody.innerHTML = items.map(renderRow).join('');
    emptyTip.style.display = items.length === 0 ? 'block' : 'none';
    recalc();
  }

  function recalc() {
    let totalCost = 0, totalValue = 0, totalPnl = 0;
    tbody.querySelectorAll('tr').forEach((tr) => {
      const idx = +tr.dataset.idx;
      if (!items[idx]) return;
      const cost = parseFloat(tr.querySelector('.cost').value) || 0;
      const shares = parseFloat(tr.querySelector('.shares').value) || 0;
      const price = priceMap[items[idx].code] || 0;
      items[idx].cost = cost;
      items[idx].shares = shares;
      const pnlCell = tr.querySelector('.pnl');
      if (cost > 0 && shares > 0 && price > 0) {
        const pnl = (price - cost) * shares;
        const percent = ((price - cost) / cost) * 100;
        const sign = pnl >= 0 ? '+' : '';
        pnlCell.textContent = \`\${sign}\${pnl.toFixed(2)} (\${sign}\${percent.toFixed(2)}%)\`;
        pnlCell.className = 'right pnl ' + (pnl >= 0 ? 'red' : 'green');
        totalCost += cost * shares;
        totalValue += price * shares;
        totalPnl += pnl;
      } else {
        pnlCell.textContent = '-';
        pnlCell.className = 'right pnl';
      }
    });
    const sign = totalPnl >= 0 ? '+' : '';
    const cls = totalPnl >= 0 ? 'red' : 'green';
    const percent = totalCost ? (totalPnl / totalCost) * 100 : 0;
    document.getElementById('summary').innerHTML =
      \`总成本: <b>\${totalCost.toFixed(2)}</b> &nbsp;&nbsp;
       总市值: <b>\${totalValue.toFixed(2)}</b> &nbsp;&nbsp;
       总盈亏: <b class="\${cls}">\${sign}\${totalPnl.toFixed(2)} (\${sign}\${percent.toFixed(2)}%)</b>\`;
  }

  tbody.addEventListener('input', recalc);

  tbody.addEventListener('click', (e) => {
    const btn = e.target.closest('.btnDel');
    if (!btn) return;
    const tr = btn.closest('tr');
    const code = tr.dataset.code;
    const item = items.find((i) => i.code === code);
    tr.classList.add('removing');
    vscode.postMessage({ type: 'delete', code, name: item && item.name });
  });

  document.getElementById('btnSave').addEventListener('click', () => {
    vscode.postMessage({ type: 'save', data: items });
  });
  document.getElementById('btnCancel').addEventListener('click', () => {
    vscode.postMessage({ type: 'close' });
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m) return;
    if (m.type === 'saved') {
      const btn = document.getElementById('btnSave');
      const old = btn.textContent;
      btn.textContent = '已保存 ✓';
      setTimeout(() => (btn.textContent = old), 1200);
    } else if (m.type === 'deleted') {
      items = items.filter((i) => i.code !== m.code);
      renderAll();
    } else if (m.type === 'deleteCanceled') {
      // 把虚线状态还原
      const tr = tbody.querySelector('tr[data-code="' + m.code + '"]');
      if (tr) tr.classList.remove('removing');
    }
  });

  renderAll();
</script>
</body>
</html>`;
}
