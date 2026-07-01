const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const current = `${pkg.name}-${pkg.version}.vsix`;

for (const file of fs.readdirSync(root)) {
  if (!file.endsWith('.vsix')) continue;
  if (file === current) continue;
  fs.rmSync(path.join(root, file), { force: true });
  console.log(`Removed old VSIX: ${file}`);
}
