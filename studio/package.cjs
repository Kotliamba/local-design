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
    await fs.cp(__dirname, path.join(stage, 'studio'), {
      recursive: true,
      filter: (source) => !['test', 'package.cjs', 'Studio.icns'].includes(path.basename(source)),
    });
    await fs.copyFile(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));
    const { name, productName, version, description, license, main } = manifest;
    await fs.writeFile(
      path.join(stage, 'package.json'),
      JSON.stringify({ name, productName, version, description, license, main }),
    );
    const results = await packager({
      dir: stage,
      name: productName,
      out: path.join(root, 'dist'),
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
