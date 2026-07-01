import * as vscode from "vscode";
import { FundQuote } from "../data/source";

export interface FundPositionItem {
  code: string;
  name: string;
  cost: number; // 平均成本 / 建仓净值
  shares: number; // 持仓份额
}

export interface FundPositionPanelCallbacks {
  onSave: (
    next: Record<string, { shares: number; cost: number }>,
  ) => Promise<void>;
  onDeleteFund: (code: string) => Promise<void>;
}

/**
 * 基金持仓管理面板：表格形式编辑所有基金的份额和平均成本
 */
export function showFundPositionPanel(
  _context: vscode.ExtensionContext,
  codes: string[],
  quotes: FundQuote[],
  positions: Record<string, { shares: number; cost: number }>,
  callbacks: FundPositionPanelCallbacks,
) {
  const panel = vscode.window.createWebviewPanel(
    "leekme.fundPositions",
    "基金持仓管理",
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );

  const items: FundPositionItem[] = codes.map((code) => {
    const q = quotes.find((x) => x.code === code);
    const p = positions[code] || {};
    return {
      code,
      name: q?.name ?? code,
      cost: p.cost ?? 0,
      shares: p.shares ?? 0,
    };
  });

  panel.webview.html = renderHtml(items, quotes);

  panel.webview.onDidReceiveMessage(async (msg) => {
    if (msg?.type === "save" && Array.isArray(msg.data)) {
      const next: Record<string, { shares: number; cost: number }> = {};
      for (const row of msg.data as FundPositionItem[]) {
        const shares = Number(row.shares);
        const cost = Number(row.cost);
        if (shares > 0 && cost > 0) {
          next[row.code] = { shares, cost };
        }
      }
      await callbacks.onSave(next);
      panel.webview.postMessage({ type: "saved" });
      vscode.window.showInformationMessage("基金持仓已保存");
    } else if (msg?.type === "delete" && typeof msg.code === "string") {
      const code = msg.code as string;
      const name =
        (msg.name as string) ||
        items.find((i) => i.code === code)?.name ||
        code;
      const ans = await vscode.window.showWarningMessage(
        `确定删除基金 ${name}（${code}）？同时会清除其持仓。`,
        { modal: true },
        "删除",
      );
      if (ans !== "删除") {
        panel.webview.postMessage({ type: "deleteCanceled", code });
        return;
      }
      await callbacks.onDeleteFund(code);
      panel.webview.postMessage({ type: "deleted", code });
    } else if (msg?.type === "close") {
      panel.dispose();
    }
  });
}

function renderHtml(items: FundPositionItem[], quotes: FundQuote[]): string {
  const priceMap: Record<string, number> = {};
  quotes.forEach((q) => (priceMap[q.code] = q.estimateValue || q.netValue));
  const initData = JSON.stringify({ items, priceMap });

  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="UTF-8" />
<title>基金持仓管理</title>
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
    position: sticky; bottom: 0;
    background: var(--vscode-editor-background);
    padding: 12px 0;
    border-top: 1px solid var(--vscode-editorWidget-border, #444);
    margin-top: 16px;
    display: flex; gap: 8px; justify-content: flex-end;
  }
  button {
    padding: 6px 18px; cursor: pointer;
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none; border-radius: 3px; font-size: 13px;
  }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.danger {
    background: transparent; color: #e74c3c;
    padding: 2px 8px; font-size: 12px; border: 1px solid #e74c3c40;
  }
  button.danger:hover { background: #e74c3c20; }
  .summary {
    margin-top: 14px; padding: 10px 14px;
    background: var(--vscode-editorWidget-background);
    border-radius: 4px; font-size: 13px;
  }
  .empty { padding: 24px; text-align: center; opacity: 0.6; }
</style>
</head>
<body>
  <h2>基金持仓管理</h2>
  <div class="tip">编辑持仓份额与平均成本，留空或填 0 表示不持仓；点 删除 可移除基金。</div>
  <table>
    <thead>
      <tr>
        <th style="width:24%">名称</th>
        <th style="width:12%">代码</th>
        <th style="width:12%" class="right">估算净值</th>
        <th style="width:16%" class="right">持仓份额</th>
        <th style="width:16%" class="right">平均成本</th>
        <th style="width:12%" class="right">总盈亏</th>
        <th style="width:8%" class="center">操作</th>
      </tr>
    </thead>
    <tbody id="tbody"></tbody>
  </table>
  <div id="emptyTip" class="empty" style="display:none">没有基金了</div>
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
      <td class="right price">\${price ? price.toFixed(4) : '-'}</td>
      <td class="right"><input type="number" step="0.01" min="0" class="shares" value="\${row.shares || ''}" placeholder="份额" /></td>
      <td class="right"><input type="number" step="0.0001" min="0" class="cost" value="\${row.cost || ''}" placeholder="平均成本" /></td>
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
      const shares = parseFloat(tr.querySelector('.shares').value) || 0;
      const cost = parseFloat(tr.querySelector('.cost').value) || 0;
      const price = priceMap[items[idx].code] || 0;
      items[idx].shares = shares;
      items[idx].cost = cost;
      const pnlCell = tr.querySelector('.pnl');
      if (shares > 0 && cost > 0 && price > 0) {
        const marketValue = price * shares;
        const costValue = cost * shares;
        const pnl = marketValue - costValue;
        const percent = ((price - cost) / cost) * 100;
        const sign = pnl >= 0 ? '+' : '';
        pnlCell.textContent = \`\${sign}\${pnl.toFixed(2)} (\${sign}\${percent.toFixed(2)}%)\`;
        pnlCell.className = 'right pnl ' + (pnl >= 0 ? 'red' : 'green');
        totalCost += costValue;
        totalValue += marketValue;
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
      const tr = tbody.querySelector('tr[data-code="' + m.code + '"]');
      if (tr) tr.classList.remove('removing');
    }
  });

  renderAll();
</script>
</body>
</html>`;
}
