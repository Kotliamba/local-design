const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { packager } = require('@electron/packager');
const manifest = require('../package.json');

async function build() {
  const root = path.resolve(__dirname, '..');
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-package-'));
  try {
    const runtime = ['main.cjs', 'preload.cjs', 'codex.cjs', 'projects.cjs'];
    const ui = [
      'app.js',
      'canvas-bridge.js',
      'guides.css',
      'index.html',
      'inspector.js',
      'logo.svg',
      'preview-bridge.cjs',
      'studio.css',
    ];
    await fs.mkdir(path.join(stage, 'studio/ui'), { recursive: true });
    for (const file of [...runtime, ...ui.map((name) => 'ui/' + name)]) {
      await fs.copyFile(path.join(__dirname, file), path.join(stage, 'studio', file));
    }
    await fs.copyFile(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));
    const { name, productName, version, description, license, main } = manifest;
    await fs.writeFile(
      path.join(stage, 'package.json'),
      JSON.stringify({ name, productName, version, description, license, main }),
    );
    const results = await packager({
      dir: stage,
      name: productName,
      out: path.join(root, 'dist', version),
      overwrite: true,
      asar: true,
      electronVersion: manifest.devDependencies.electron,
      prune: false,
      icon: process.platform === 'darwin' ? path.join(__dirname, 'Studio.icns') : undefined,
      appBundleId: 'local.opendesign.studio',
      appCategoryType: 'public.app-category.developer-tools',
    });
    if (process.platform === 'darwin') {
      for (const output of results) {
        const bundle = path.join(output, productName + '.app');
        execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], {
          stdio: 'inherit',
        });
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
      }
    }
    console.log(results.join('\n'));
  } finally {
    await fs.rm(stage, { force: true, recursive: true });
  }
}
build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
