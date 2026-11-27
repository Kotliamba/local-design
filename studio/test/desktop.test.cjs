const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const executablePath = require('electron');

test(
  'imports, inspects, saves, sends an anchored comment and restores history',
  { timeout: 70000 },
  async (t) => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-desktop-'));
    const root = path.join(tmp, 'Design fixture');
    const dataDir = path.join(tmp, 'profile');
    await fs.mkdir(path.join(root, 'assets'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'index.html'),
      '<!doctype html><!--top--><html><head><link rel="stylesheet" href="/assets/view.css"></head><body><button id="confirm" data-private="local-fixture">Before</button></body></html><!--bottom-->',
    );
    await fs.writeFile(path.join(root, 'assets/view.css'), 'button{padding:16px;color:rgb(1, 2, 3)}');
    const bin = path.join(tmp, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(
      path.join(bin, 'codex'),
      `#!/usr/bin/env node
const fs = require('node:fs');
let prompt = '';
process.stdin.on('data', c => prompt += c);
process.stdin.on('end', () => {
  const payload = JSON.parse(prompt.trim().split('\\n').at(-1));
  if (!payload.target.selector || payload.file !== 'index.html' || prompt.includes('local-fixture')) process.exit(2);
  fs.writeFileSync('index.html', fs.readFileSync('index.html', 'utf8').replace('Manual', 'Applied'));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Applied the comment.'}}));
});\n`,
      { mode: 0o755 },
    );
    let desktop;
    t.after(async () => {
      await desktop?.close();
      await fs.rm(tmp, { force: true, recursive: true });
    });
    async function open() {
      desktop = await _electron.launch({
        executablePath,
        args: [path.resolve(__dirname, '../..')],
        env: {
          ...process.env,
          OD_LOCAL_DATA_DIR: dataDir,
          PATH: bin + path.delimiter + process.env.PATH,
        },
        timeout: 18000,
      });
      const page = await desktop.firstWindow();
      page.setDefaultTimeout(8500);
      await page.locator('#home h1').waitFor();
      return page;
    }
    let page = await open();
    await desktop.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ filePaths: [folder], canceled: false });
    }, root);
    await page.locator('#import').click();
    const preview = () => page.frameLocator('#preview').locator('#confirm');
    await preview().waitFor();
    assert.equal(await preview().evaluate((el) => getComputedStyle(el).color), 'rgb(1, 2, 3)');
    assert.equal(await preview().evaluate(() => typeof window.studio), 'undefined');

    const reloaded = page.waitForEvent('framenavigated', {
      predicate: (frame) => frame.url().startsWith('od-preview:'),
    });
    await fs.appendFile(path.join(root, 'assets/view.css'), 'button{border-width:7px}');
    await reloaded;
    const refreshed = page.frameLocator('#preview').locator('#confirm');
    await refreshed.waitFor();
    assert.equal(await refreshed.evaluate((el) => getComputedStyle(el).borderTopWidth), '7px');
    await fs.writeFile(path.join(root, 'second.html'), '<h1>Second</h1>');
    await page.locator('#file option[value="second.html"]').waitFor({ state: 'attached' });
    await preview().evaluate((el) => {
      window.pageKeys = 0;
      window.addEventListener('keydown', () => window.pageKeys++, true);
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    });
    assert.ok(
      await preview().evaluate(
        () =>
          !Object.hasOwn(window, 'addEventListener') && !Object.hasOwn(document, 'removeEventListener'),
      ),
    );
    await page.locator('[data-mode=inspect]').click();
    await preview().click();
    await preview().press('x');
    await preview().press('Escape');
    assert.equal(await preview().textContent(), 'Before');
    assert.equal(await preview().evaluate(() => window.pageKeys), 1);
    await page.locator('[data-field=text]').fill('Manual');
    await page.locator('#draft-actions button').filter({ hasText: 'Сохранить' }).click();
    await page.waitForFunction(() =>
      window.studio.projects().then(async (rows) => {
        const project = rows.find((p) => p.name === 'Design fixture');
        return (await window.studio.readHtml(project.id, 'index.html')).includes('Manual');
      }),
    );
    await page.locator('[data-mode=comment]').click();
    await preview().click();
    await page.locator('#message').fill('Apply this change');
    await page.locator('#send').click();
    await page.getByText('Applied the comment.', { exact: true }).waitFor();
    await page.waitForFunction(async () => {
      const project = (await window.studio.projects()).find((p) => p.name === 'Design fixture');
      return (await window.studio.readHtml(project.id, 'index.html')).includes('Applied');
    });
    assert.equal(
      await fs.readFile(path.join(root, 'assets/view.css'), 'utf8'),
      'button{padding:16px;color:rgb(1, 2, 3)}button{border-width:7px}',
    );
    await desktop.close();
    desktop = null;

    page = await open();
    await page.getByText('Design fixture', { exact: true }).first().click();
    await preview().waitFor();
    assert.equal(await preview().textContent(), 'Applied');
    await page.locator('[data-mode=comment]').click();
    await page.getByText('Applied the comment.', { exact: true }).waitFor();
    const pin = page.frameLocator('#preview').getByRole('button', { name: /Комментарий 1/ });
    await pin.click();
    assert.equal(
      await page.locator('.history-item').evaluate((el) => document.activeElement === el),
      true,
    );
    await page.locator('[data-mode=preview]').click();
    await pin.waitFor({ state: 'detached' });
    const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
    assert.ok(html.startsWith('<!doctype html><!--top-->') && html.endsWith('<!--bottom-->'));
  },
);
