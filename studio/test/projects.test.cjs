const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { makeProjects } = require('../projects.cjs');

function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-projects-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'Атлас');
  const dataDir = path.join(tmp, 'studio');
  const legacy = path.join(tmp, 'legacy');
  fs.mkdirSync(root);
  const open = () => makeProjects({ dataDir, legacyDataDirs: [legacy] });
  return { tmp, root, legacy, open };
}

function put(root, file, text = '') {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

test('import survives restart and lists nested HTML with usable local assets', async (t) => {
  const { root, open } = fixture(t);
  put(root, 'index.html');
  put(root, 'views/mobile/index.htm');
  put(root, '.od/artifacts/first/demo.html');
  const css = put(root, 'assets/theme.css');
  const app = open();
  const project = app.importFolder(root);
  assert.equal(project.name, 'Атлас');
  assert.equal(app.importFolder(root).id, project.id);
  const next = open();
  assert.deepEqual(next.list(), [project]);
  assert.deepEqual(next.byId(project.id), project);
  assert.deepEqual((await next.files(project.id)).sort(), [
    '.od/artifacts/first/demo.html',
    'index.html',
    'views/mobile/index.htm',
  ]);
  assert.equal(next.resolveFile(project.id, 'assets/theme.css'), css);
  assert.equal(next.resolveFile(project.id, ''), path.join(root, 'index.html'));
});

test('preview rejects protected paths, symlink escapes and a replaced project root', async (t) => {
  const { tmp, root, open } = fixture(t);
  const app = open();
  const { id } = app.importFolder(root);
  for (const file of [
    '.git/index.html',
    'node_modules/example/index.html',
    '.od/config.json',
    'credentials.json',
    'auth.json',
  ])
    put(root, file);
  const outside = put(tmp, 'private/index.html');
  fs.symlinkSync(outside, path.join(root, 'alias.html'));
  fs.symlinkSync(path.join(root, '.git'), path.join(root, 'repo'));
  fs.symlinkSync(path.dirname(outside), path.join(root, 'outside'));
  assert.deepEqual(await app.files(id), []);
  for (const file of [
    '.git/index.html',
    'node_modules/example/index.html',
    'credentials.json',
    'auth.json',
    '.od/config.json',
    'alias.html',
    'repo/index.html',
    'outside/index.html',
    '../private/index.html',
    outside,
  ]) {
    assert.throws(() => app.resolveFile(id, file), undefined, file);
  }
  assert.throws(() => app.importFolder(path.parse(root).root));
  assert.throws(() => app.importFolder(os.homedir()));
  fs.renameSync(root, root + '-old');
  fs.symlinkSync(path.dirname(outside), root);
  assert.throws(() => app.byId(id));
  assert.throws(() => app.resolveFile(id, 'index.html'));
});

test('reads managed and folder projects, including live uncheckpointed changes, without modifying the old catalog', async (t) => {
  const { root, legacy, open } = fixture(t);
  const managed = path.join(legacy, 'projects', 'old.2');
  put(managed, 'deck.html');
  const source = path.join(legacy, 'app.sqlite');
  const db = new DatabaseSync(source);
  t.after(() => db.close());
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE projects (id TEXT, name TEXT, metadata_json TEXT)',
  );
  const insert = db.prepare('INSERT INTO projects VALUES (?, ?, ?)');
  insert.run('old-1', 'Original name', JSON.stringify({ baseDir: root }));
  insert.run('old.2', 'Managed deck', JSON.stringify({ baseDir: 'obsolete-relative-folder' }));
  insert.run('../old.2', 'Invalid', null);
  const snapshot = () =>
    fs
      .readdirSync(legacy)
      .filter((s) => s.startsWith('app.sqlite'))
      .map((s) => fs.readFileSync(path.join(legacy, s)));
  const before = snapshot();
  const app = open();
  const projects = app.list();
  assert.deepEqual(projects.map((p) => p.name).sort(), ['Managed deck', 'Original name']);
  const deck = projects.find((p) => p.root === managed);
  assert.deepEqual(await app.files(deck.id), ['deck.html']);
  assert.equal(app.importFolder(root).name, 'Original name');
  assert.equal(app.list().length, 2);
  assert.deepEqual(snapshot(), before);
});

test('old notes stay read-only history with original element anchors, project scope and creation order', (t) => {
  const { root, legacy, open } = fixture(t);
  put(root, 'screens/home.html');
  fs.mkdirSync(legacy);
  const db = new DatabaseSync(path.join(legacy, 'app.sqlite'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE projects (id TEXT, name TEXT, metadata_json TEXT);
    CREATE TABLE preview_comments (id TEXT, project_id TEXT, file_path TEXT, element_id TEXT, selector TEXT,
      label TEXT, text TEXT, position_json TEXT, html_hint TEXT, note TEXT, created_at INTEGER)`);
  db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run(
    'original',
    'Original',
    JSON.stringify({ baseDir: root }),
  );
  const insert = db.prepare('INSERT INTO preview_comments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const add = (id, p, f, date) =>
    insert.run(
      id,
      p,
      f,
      'pin-2',
      '#save',
      'Save button',
      'Save',
      '{"x":8,"y":4,"width":20,"height":12}',
      '<button id="save">',
      'Move it left',
      date,
    );
  add('second', 'original', 'screens/home.html', 2000);
  add('first', 'original', 'screens/home.html', 1000);
  add('other', 'unrelated', 'screens/home.html', 3000);
  add('escape', 'original', '../private.html', 4000);
  const app = open();
  const [p] = app.list();
  const history = app.legacyHistory(p.id);
  assert.equal(history.length, 2);
  assert.equal(new Set(history.map((c) => c.id)).size, 2);
  assert.deepEqual(
    history.map((c) => c.createdAt),
    ['1970-01-01T00:00:01.000Z', '1970-01-01T00:00:02.000Z'],
  );
  const [old] = history;
  assert.equal(old.projectId, p.id);
  assert.equal(old.file, 'screens/home.html');
  assert.equal(old.text, 'Move it left');
  assert.equal(old.reply, '');
  assert.equal(old.status, 'imported');
  assert.equal(old.target.label, 'Save button');
  assert.equal(old.target.text, 'Save');
  assert.equal(old.target.selector, '#save');
  assert.deepEqual(old.target.rect, { x: 8, y: 4, width: 20, height: 12 });
  assert.deepEqual(open().legacyHistory(p.id), history);
  add('new', 'original', 'screens/home.html', 5000);
  assert.equal(app.legacyHistory(p.id).length, 3);
});
