const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const webAsset =
  /\.(?:html?|css|m?js|json|webmanifest|wasm|svg|png|jpe?g|gif|webp|avif|bmp|ico|woff2?|ttf|otf|eot|mp[34]|m4[av]|ogg|oga|ogv|wav|webm|vtt|pdf)$/i;
const privateName =
  /^(?:node_modules|credentials?|secrets?|client[_-]secrets?|service[_-]accounts?)(?:[._-].*)?$/i;
const privateFile = /^(?:auth|access[_-]token|refresh[_-]token|serviceAccountKey)\.json$/i;
const html = /\.html?$/i;
const home = fs.realpathSync.native(os.homedir());

function visible(parts) {
  return parts.every((part, i) => {
    if (!i && part === '.od') return parts.length === 1 || ['artifacts', 'outputs'].includes(parts[1]);
    return part && !part.startsWith('.') && !privateName.test(part) && !privateFile.test(part);
  });
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function projectAt(root, name, managed = false) {
  if (!path.isAbsolute(root)) throw new Error('Choose an absolute project folder.');
  root = fs.realpathSync.native(root);
  const system =
    process.platform === 'win32'
      ? [process.env.SystemRoot, process.env.ProgramFiles, process.env.ProgramData]
      : [
          '/etc',
          '/private/etc',
          '/proc',
          '/sys',
          '/dev',
          '/System',
          '/Library',
          ...['Keychains', 'Mail', 'Messages', 'Accounts', 'Cookies'].map((dir) =>
            path.join(home, 'Library', dir),
          ),
        ];
  const sensitive = root
    .split(path.sep)
    .some((part) => privateName.test(part) || /^\.(?:git|ssh|gnupg|aws|docker|kube)$/i.test(part));
  const protectedRoot = system.some((dir) => dir && (inside(dir, root) || inside(root, dir)));
  if (
    !fs.statSync(root).isDirectory() ||
    inside(root, home) ||
    path.parse(root).root === root ||
    (!managed && (sensitive || protectedRoot || path.basename(root).startsWith('.')))
  ) {
    throw new Error('Choose a project folder inside your workspace.');
  }
  const id = createHash('sha256').update(root).digest('hex').slice(0, 32);
  return { id, name: name || path.basename(root), root };
}

function installedDataDirs() {
  const support =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.APPDATA
        : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const namespaces = path.join(support, 'Open Design', 'namespaces');
  const dirs = [];
  if (fs.existsSync(namespaces)) {
    for (const entry of fs.readdirSync(namespaces, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(path.join(namespaces, entry.name, 'data'));
    }
  }
  if (process.env.OD_DATA_DIR && path.isAbsolute(process.env.OD_DATA_DIR))
    dirs.push(process.env.OD_DATA_DIR);
  return dirs;
}

function stamp(file) {
  return ['', '-wal']
    .map((suffix) => {
      const stat = fs.statSync(file + suffix, { bigint: true, throwIfNoEntry: false });
      return stat ? [stat.ino, stat.size, stat.mtimeNs].join(':') : '';
    })
    .join('/');
}

function readSnapshot(file, read) {
  // SQLite can create WAL sidecars even for a read-only connection. Open a private snapshot.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-'));
  const copy = path.join(tmp, 'app.sqlite');
  try {
    for (const suffix of ['', '-wal']) {
      if (!suffix || fs.existsSync(file + suffix))
        fs.copyFileSync(file + suffix, copy + suffix, fs.constants.COPYFILE_FICLONE);
    }
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function makeProjects({ dataDir, legacyDataDirs = installedDataDirs() }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'projects.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS imports (root TEXT PRIMARY KEY, name TEXT NOT NULL)');
  const catalogs = new Map();
  let current;
  let origins;

  function query(file, key, read) {
    let cached = catalogs.get(key);
    try {
      for (let i = 0; i < 2; i++) {
        const version = stamp(file);
        if (cached?.version === version) break;
        const rows = readSnapshot(file, read);
        if (stamp(file) !== version) continue;
        cached = { version, rows };
        catalogs.set(key, cached);
        break;
      }
    } catch {
      /* A catalog can be busy, missing a table or from a newer release. */
    }
    return cached?.rows || [];
  }

  function list() {
    const projects = new Map();
    origins = new Map();
    for (const dir of new Set(legacyDataDirs)) {
      const file = path.join(dir, 'app.sqlite');
      if (!fs.existsSync(file)) continue;
      const rows = query(file, file, (db) =>
        db.prepare('SELECT id, name, metadata_json FROM projects').all(),
      );
      for (const row of rows) {
        try {
          if (!/^[\w.-]{1,128}$/.test(row.id) || /^\.+$/.test(row.id)) continue;
          const base = JSON.parse(row.metadata_json || '{}')?.baseDir;
          const external = typeof base === 'string' && path.isAbsolute(base);
          const root = external ? base : path.join(dir, 'projects', row.id);
          const project = projectAt(root, row.name, !external);
          if (!external && path.join(fs.realpathSync.native(dir), 'projects', row.id) !== project.root)
            continue;
          projects.set(project.id, project);
          if (!origins.has(project.id)) origins.set(project.id, []);
          origins.get(project.id).push({ file, id: row.id });
        } catch {
          /* Missing folders and invalid legacy rows leave other projects usable. */
        }
      }
    }
    for (const { root, name } of db.prepare('SELECT root, name FROM imports').all()) {
      try {
        const project = projectAt(root, name);
        if (project.root === root && !projects.has(project.id)) projects.set(project.id, project);
      } catch {
        /* An imported drive can be offline. */
      }
    }
    current = projects;
    return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function byId(id) {
    if (!current) list();
    const project = current.get(id);
    if (
      !project ||
      fs.realpathSync.native(project.root) !== project.root ||
      !fs.statSync(project.root).isDirectory()
    ) {
      throw new Error('Project folder is unavailable.');
    }
    return project;
  }

  function importFolder(folder) {
    const candidate = projectAt(folder);
    list();
    const project = current.get(candidate.id) || candidate;
    db.prepare(
      'INSERT INTO imports(root, name) VALUES (?, ?) ON CONFLICT(root) DO UPDATE SET name = excluded.name',
    ).run(project.root, project.name);
    current.set(project.id, project);
    return project;
  }

  function resolveFile(id, relativePath) {
    const { root } = byId(id);
    if (
      typeof relativePath !== 'string' ||
      /[\\:\0]/.test(relativePath) ||
      path.isAbsolute(relativePath)
    ) {
      throw new Error('Invalid preview path.');
    }
    const parts = relativePath.split('/');
    if (!parts.at(-1)) parts[parts.length - 1] = 'index.html';
    if (!visible(parts)) throw new Error('Preview path is private.');
    let file = fs.realpathSync.native(path.join(root, ...parts));
    if (!inside(root, file)) throw new Error('Preview path leaves the project.');
    if (fs.statSync(file).isDirectory()) file = fs.realpathSync.native(path.join(file, 'index.html'));
    if (
      !inside(root, file) ||
      !visible(path.relative(root, file).split(path.sep)) ||
      !webAsset.test(file) ||
      !fs.statSync(file).isFile()
    )
      throw new Error('Unavailable preview file.');
    return file;
  }

  async function files(id) {
    const { root } = byId(id);
    const found = [];
    async function walk(parts) {
      const dir = path.join(root, ...parts);
      if ((await fs.promises.realpath(dir)) !== dir) return;
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const child = [...parts, entry.name];
        if (!visible(child)) continue;
        if (entry.isDirectory()) {
          try {
            await walk(child);
          } catch (err) {
            if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'].includes(err.code)) throw err;
          }
        } else if ((entry.isFile() || entry.isSymbolicLink()) && html.test(entry.name)) {
          const rel = child.join('/');
          try {
            if (html.test(resolveFile(id, rel))) found.push(rel);
          } catch {
            /* Broken and out-of-project links are unavailable for preview. */
          }
        }
      }
    }
    await walk([]);
    return found.sort((a, b) => (b === 'index.html') - (a === 'index.html') || a.localeCompare(b));
  }

  function legacyHistory(id) {
    byId(id);
    const history = [];
    for (const source of origins.get(id) || []) {
      const key = [source.file, source.id].join('\0');
      const rows = query(source.file, key, (db) =>
        db
          .prepare(
            `
        SELECT id, file_path, element_id, selector, label, text, position_json, html_hint, note, created_at
        FROM preview_comments WHERE project_id = ? ORDER BY created_at, rowid`,
          )
          .all(source.id),
      );
      for (const row of rows) {
        const file = row.file_path.replaceAll('\\', '/');
        if (!html.test(file) || !visible(file.split('/')) || file.includes(':')) continue;
        let rect;
        try {
          rect = JSON.parse(row.position_json);
        } catch {
          /* Older anchors can lack coordinates. */
        }
        const target = {
          id: row.element_id,
          selector: row.selector,
          label: row.label,
          text: row.text,
          outerHtml: row.html_hint,
        };
        if (rect && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(rect[k])))
          target.rect = rect;
        const date = new Date(row.created_at);
        history.push({
          id:
            'legacy-' +
            createHash('sha256')
              .update(key + '\0' + row.id)
              .digest('hex')
              .slice(0, 32),
          projectId: id,
          file,
          target,
          text: row.note,
          status: 'imported',
          reply: '',
          createdAt: row.created_at && Number.isFinite(date.getTime()) ? date.toISOString() : '',
        });
      }
    }
    return history.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  return { list, importFolder, byId, files, resolveFile, legacyHistory };
}

module.exports = { makeProjects };
