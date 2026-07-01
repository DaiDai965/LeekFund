import * as vscode from 'vscode';

/**
 * K线 / 分时图 Webview
 * 直接嵌入新浪财经的图片地址，简单可靠
 *   分时:   https://image.sinajs.cn/newchart/min/n/{code}.gif
 *   日K:   https://image.sinajs.cn/newchart/daily/n/{code}.gif
 *   周K:   https://image.sinajs.cn/newchart/weekly/n/{code}.gif
 *   月K:   https://image.sinajs.cn/newchart/monthly/n/{code}.gif
 *
 * 港股:    https://image.sinajs.cn/newchart/hk_stock/min/{symbol}.gif  (00700)
 * 美股:    https://image.sinajs.cn/newchart/v5/usstock/min/{symbol}.gif (AAPL)
 */
export function showChart(code: string) {
  if (!code) {
    vscode.window.showWarningMessage('请提供股票代码');
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    'leekme.chart',
    `图表 - ${code}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.webview.html = renderHtml(code);
}

function renderHtml(code: string): string {
  const c = code.toLowerCase();
  let urls: { label: string; url: string }[] = [];
  if (c.startsWith('hk')) {
    const sym = c.substring(2);
    urls = [
      { label: '分时', url: `https://image.sinajs.cn/newchart/hk_stock/min/${sym}.gif` },
      { label: '日K', url: `https://image.sinajs.cn/newchart/hk_stock/daily/${sym}.gif` },
      { label: '周K', url: `https://image.sinajs.cn/newchart/hk_stock/weekly/${sym}.gif` },
      { label: '月K', url: `https://image.sinajs.cn/newchart/hk_stock/monthly/${sym}.gif` },
    ];
  } else if (c.startsWith('us')) {
    const sym = c.substring(2).toUpperCase();
    urls = [
      { label: '分时', url: `https://image.sinajs.cn/newchart/v5/usstock/min/${sym}.gif` },
      { label: '日K', url: `https://image.sinajs.cn/newchart/v5/usstock/daily/${sym}.gif` },
      { label: '周K', url: `https://image.sinajs.cn/newchart/v5/usstock/weekly/${sym}.gif` },
      { label: '月K', url: `https://image.sinajs.cn/newchart/v5/usstock/monthly/${sym}.gif` },
    ];
  } else {
    urls = [
      { label: '分时', url: `https://image.sinajs.cn/newchart/min/n/${c}.gif` },
      { label: '日K', url: `https://image.sinajs.cn/newchart/daily/n/${c}.gif` },
      { label: '周K', url: `https://image.sinajs.cn/newchart/weekly/n/${c}.gif` },
      { label: '月K', url: `https://image.sinajs.cn/newchart/monthly/n/${c}.gif` },
    ];
  }

  // 加时间戳防缓存
  const ts = Date.now();
  const imgs = urls
    .map(
      (u) =>
        `<figure><figcaption>${u.label}</figcaption><img src="${u.url}?t=${ts}" alt="${u.label}"/></figure>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="zh">
<head>
  <meta charset="UTF-8" />
  <title>${code}</title>
  <style>
    body { font-family: -apple-system, sans-serif; padding: 16px; background: var(--vscode-editor-background); color: var(--vscode-foreground); }
    h2 { margin: 0 0 12px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    figure { margin: 0; padding: 8px; background: var(--vscode-editorWidget-background); border-radius: 6px; }
    figcaption { font-size: 13px; margin-bottom: 6px; opacity: 0.8; }
    img { width: 100%; height: auto; display: block; background: #fff; border-radius: 4px; }
    button { margin-top: 12px; padding: 6px 14px; cursor: pointer; }
  </style>
</head>
<body>
  <h2>${code}</h2>
  <div class="grid">${imgs}</div>
  <button onclick="location.reload()">刷新图表</button>
</body>
</html>`;
}
