const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { makeComments, runCodex } = require('../codex.cjs');

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-comments-'));
  const projects = {};
  for (const id of ['a', 'b']) {
    const root = fs.mkdirSync(path.join(dir, id), { recursive: true });
    fs.writeFileSync(path.join(root, 'page.html'), '<h1>Title</h1>');
    projects[id] = { root: fs.realpathSync(root), id, name: id };
  }
  const dataDir = path.join(dir, 'data');
  const calls = [];
  let notifications = 0;
  const options = {
    projectById: (id) => projects[id],
    dataDir,
    onChange: () => notifications++,
    run(args) {
      return new Promise((resolve, reject) => calls.push({ ...args, resolve, reject }));
    },
  };
  const queues = [];
  const open = () => {
    const queue = makeComments(options);
    queues.push(queue);
    return queue;
  };
  t.after(async () => {
    const closing = queues.map((queue) => queue.close());
    for (const call of calls) call.resolve('closed');
    await Promise.all(closing);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { open, dataDir, projects, calls, notifications: () => notifications };
}

test('serializes each project, persists ordered history and prompts with its own file and context', async (t) => {
  const { open, calls, projects, notifications } = setup(t);
  const queue = open();
  const target = { selector: 'h1', context: 'Title' };
  queue.send('a', 'page.html', target, 'Enlarge this');
  queue.send('a', 'page.html', null, 'More padding');
  queue.send('b', 'page.html', null, 'Different project');
  target.selector = 'body';
  await tick();
  assert.deepEqual(
    calls.map((call) => call.root),
    [projects.a.root, projects.b.root],
  );
  assert.deepEqual(
    queue.history('a').map((row) => row.status),
    ['running', 'queued'],
  );
  const context = JSON.parse(calls[0].prompt.split('\n').at(-1));
  assert.deepEqual(context.target, { selector: 'h1', context: 'Title' });
  assert.equal(context.file, 'page.html');
  calls[1].resolve('Other project reply');
  calls[0].resolve('Heading resized');
  await tick();
  const followup = JSON.parse(calls[2].prompt.split('\n').at(-1));
  assert.deepEqual(followup.previous, [
    { file: 'page.html', text: 'Enlarge this', reply: 'Heading resized' },
  ]);
  calls[2].resolve('Padding added');
  await tick();
  assert.ok(notifications() > 0);
  await queue.close();
  assert.deepEqual(
    open()
      .history('a')
      .map((row) => [row.status, row.reply]),
    [
      ['done', 'Heading resized'],
      ['done', 'Padding added'],
    ],
  );
});

test('cancels queued and active work and waits for the old process before starting a retry', async (t) => {
  const { open, calls } = setup(t);
  const q = open();
  const a = q.send('a', '', null, 'First');
  const b = q.send('a', '', null, 'Second');
  await tick();
  q.cancel(b.id);
  q.cancel(a.id);
  q.send('a', '', null, 'First');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve('Late completion');
  await tick();
  calls[1].reject(new Error('Network unavailable'));
  await tick();
  assert.deepEqual(
    q.history('a').map((row) => [row.status, row.reply]),
    [
      ['cancelled', ''],
      ['cancelled', ''],
      ['error', 'Network unavailable'],
    ],
  );
  const retry = q.send('a', '', null, 'First');
  await tick();
  calls[2].resolve('Recovered');
  await tick();
  assert.equal(q.cancel(retry.id).status, 'done');
});

test('quit drains active children and preserves pending work for the next launch', async (t) => {
  const { open, calls } = setup(t);
  const q = open();
  q.send('a', '', null, 'One');
  q.send('a', '', null, 'Two');
  await tick();
  const closing = q.close();
  assert.equal(calls[0].signal.aborted, true);
  assert.throws(() => q.send('b', '', null, 'Three'), /closing/);
  calls[0].reject(new Error('Stopped'));
  await closing;
  assert.deepEqual(
    q.history('a').map((row) => row.status),
    ['cancelled', 'queued'],
  );
  const restored = open();
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(
    restored.history('a').map((row) => row.status),
    ['cancelled', 'running'],
  );
});

test('interrupted edits require a manual retry and invalid anchors never launch Codex', async (t) => {
  const { open, calls, dataDir, projects } = setup(t);
  const q = open();
  q.send('a', '', null, 'One');
  await q.close();
  const store = path.join(dataDir, 'comments.json');
  const rows = JSON.parse(fs.readFileSync(store));
  rows[0].status = 'running';
  fs.writeFileSync(store, JSON.stringify(rows));
  const restored = open();
  assert.equal(restored.history('a')[0].status, 'error');
  assert.throws(() => restored.send('a', '../b/page.html', null, 'Edit'), /inside the project/);
  fs.symlinkSync(path.join(projects.b.root, 'page.html'), path.join(projects.a.root, 'outside.html'));
  restored.send('a', 'outside.html', null, 'Edit');
  await tick();
  assert.equal(calls.length, 0);
  assert.match(restored.history('a')[1].reply, /outside/);
});

test('runs installed CLI with isolated settings and reads its final JSONL message', async (t) => {
  const { projects } = setup(t);
  const prompt = 'Resize “Title”\nUse 20px';
  const fake = `
    let text = ''
    process.stdin.on('data', data => { text += data })
    process.stdin.on('end', () => {
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Working'}}))
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
    })
  `;
  const result = await runCodex(
    { root: projects.a.root, prompt, signal: new AbortController().signal },
    (cli, args, opts) => {
      assert.equal(cli, 'codex');
      assert.deepEqual(args.slice(args.indexOf('--sandbox'), args.indexOf('--cd') + 2), [
        '--sandbox',
        'workspace-write',
        '--cd',
        projects.a.root,
      ]);
      for (const arg of [
        '--no-daemon',
        '--ignore-user-config',
        '--ephemeral',
        'analytics.enabled=false',
      ])
        assert.ok(args.includes(arg));
      assert.equal(args.at(-1), '-');
      assert.equal(opts.cwd, projects.a.root);
      assert.ok(opts.env.PATH.split(':').includes('/opt/homebrew/bin'));
      assert.equal(opts.env.CODEX_HOME, process.env.CODEX_HOME || undefined);
      return spawn(process.execPath, ['-e', fake], opts);
    },
  );
  assert.equal(result, prompt);
});

test('handles missing CLI and reports CLI turn failures', async (t) => {
  const { projects } = setup(t);
  const args = { root: projects.b.root, prompt: 'test', signal: new AbortController().signal };
  await assert.rejects(
    runCodex(args, (_cli, _args, opts) => spawn('/this-executable-does-not-exist', [], opts)),
    /Codex CLI was not found/,
  );
  const fake = "console.log(JSON.stringify({type:'turn.failed',error:{message:'Please sign in'}}))";
  await assert.rejects(
    runCodex(args, (_cli, _args, opts) => spawn(process.execPath, ['-e', fake], opts)),
    /Please sign in/,
  );
});

test('cancel terminates a live CLI process', async (t) => {
  const { projects } = setup(t);
  const controller = new AbortController();
  let child;
  const result = runCodex(
    { root: projects.a.root, prompt: 'Edit', signal: controller.signal },
    (_cli, _args, opts) => {
      child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], opts);
      child.once('spawn', () => controller.abort());
      return child;
    },
  );
  await assert.rejects(result, /SIGTERM/);
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGGQAAAAASUVORK5CYII=',
  'base64',
);

test('snapshots attachments outside the project and retrieves only the owning comment’s images', async (t) => {
  const { open, calls, dataDir } = setup(t);
  const q = open();
  const selection = Uint8Array.from(png);
  const row = q.send('a', 'page.html', null, 'Match this screenshot', [
    { name: '../ref.png', data: selection },
  ]);
  selection.fill(0);
  const [image] = row.images;
  assert.deepEqual(image, { id: image.id, name: 'ref.png', type: 'image/png', size: png.length });
  assert.throws(() => q.readImage('b', row.id, image.id), /not found/);
  assert.throws(() => q.readImage('a', row.id, '../private'), /not found/);
  await tick();
  const [filename] = calls[0].imagePaths;
  assert.ok(filename.startsWith(dataDir + path.sep));
  assert.deepEqual(fs.readFileSync(filename), png);
  assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(row).includes(dataDir));
  calls[0].resolve('Updated');
  await tick();
  await q.close();
  const restored = open();
  assert.deepEqual(restored.history('a')[0].images, [image]);
  assert.deepEqual(restored.readImage('a', row.id, image.id), { type: 'image/png', data: png });
});

test('rejects unrecognized and oversized images without enqueuing partial attachments', (t) => {
  const { open, dataDir } = setup(t);
  const q = open();
  const send = (images) => q.send('a', 'page.html', null, 'Match screenshots', images);
  assert.throws(() => send([{ data: png }, { data: Buffer.from('not a PNG') }]), /PNG, JPEG or WebP/);
  assert.throws(() => send([{ data: Buffer.alloc(10 * 1024 * 1024 + 1) }]), /10 MiB/);
  assert.throws(() => send(Array(5).fill({ data: png })), /four images/);
  assert.deepEqual(q.history('a'), []);
  assert.ok(!fs.existsSync(path.join(dataDir, 'comment-images')));
});
