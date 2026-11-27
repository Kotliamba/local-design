import { element, patchSource, renderInspector, sourceElement } from './inspector.js';

const $ = (id) => document.getElementById(id);
const api = window.studio;
const icons = {
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 6a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4',
  cursor: 'M5 3l13 9-6 1.5L9 20z',
  inspect: 'M9 4H4v5 M15 4h5v5 M4 15v5h5 M15 20h5v-5 M9 9h6v6H9z',
  chat: 'M4 4h16v12H9l-5 4z',
  monitor: 'M3 4h18v13H3z M12 17v3 M8 20h8',
  reload: 'M20 7v5h-5 M19 9a8 8 0 1 0 .2 6',
  close: 'M6 6l12 12 M18 6L6 18',
  arrow: 'M4 12h15 M13 6l6 6-6 6',
  'arrow-up': 'M12 19V5 M6 11l6-6 6 6',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.65',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'icon',
    'aria-hidden': 'true',
  }))
    svg.setAttribute(k, v);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', icons[name]);
  svg.append(path);
  return svg;
}
for (const node of document.querySelectorAll('[data-icon]')) node.append(icon(node.dataset.icon));

let project = null,
  files = [],
  file = '',
  url = '',
  mode = 'preview',
  target = null;
let source = '',
  sourceDoc = null,
  route = '',
  scroll = { x: 0, y: 0 },
  restore = null,
  focusSelector = '';
let frame = $('preview'),
  epoch = 0,
  historyRequest = 0,
  comments = [],
  deferredRefresh = false,
  refreshFileList = false;
let noticeTimer,
  refreshTimer,
  sending = false;
const blank = () => ({ styles: {}, fields: {} });
let draft = blank();
const dirty = () => Object.keys(draft.styles).length + Object.keys(draft.fields).length > 0;
const origin = () => url && new URL(url).protocol + '//' + new URL(url).host;
const post = (type, props = {}) => {
  if (url) frame.contentWindow?.postMessage({ type, ...props }, origin());
};
function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($('notice').hidden = true), 5500);
}
function fail(e) {
  notice(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
}
function guarded(fn) {
  return (...args) =>
    Promise.resolve()
      .then(() => fn(...args))
      .catch(fail);
}
function pending() {
  if (dirty()) {
    notice('Сохраните или сбросьте изменения в инспекторе.');
    return true;
  }
  return false;
}
function clearDraft() {
  draft = blank();
  post('studio-lock', { id: null });
}
function updateControls() {
  $('workspace').hidden = !project;
  $('home').hidden = !!project;
  $('import').hidden = !!project;
  $('breadcrumb').hidden = !project;
  $('panel').hidden = mode === 'preview' || !project;
  $('inspect-view').hidden = mode !== 'inspect';
  $('comment-view').hidden = mode !== 'comment';
  $('panel-name').textContent = mode === 'comment' ? 'Комментарии' : 'Инспектор';
  for (const btn of document.querySelectorAll('[data-mode]')) {
    btn.setAttribute('aria-pressed', String(mode === btn.dataset.mode));
    btn.disabled = !file;
  }
  for (const name of ['zoom', 'device', 'reload']) $(name).disabled = !file;
}
async function home() {
  if (pending()) return;
  if (
    project &&
    ($('message').value.trim() || $('images').files.length) &&
    !window.confirm('Закрыть проект и удалить черновик комментария?')
  )
    return;
  epoch++;
  clearTimeout(refreshTimer);
  project = null;
  file = '';
  url = '';
  target = null;
  mode = 'preview';
  comments = [];
  source = '';
  sourceDoc = null;
  files = [];
  $('history').replaceChildren();
  $('inspect-view').replaceChildren();
  $('file').replaceChildren();
  frame.removeAttribute('src');
  frame.replaceWith((frame = frame.cloneNode(false)));
  $('message').value = '';
  $('images').value = '';
  updateImages();
  updateControls();
  await api.leaveProject();
  const projects = await api.projects();
  if (project) return;
  $('project-count').textContent = projects.length || '';
  const list = $('project-list');
  list.replaceChildren();
  if (!projects.length) {
    const empty = element('div', 'home-empty empty');
    empty.append(
      icon('folder'),
      element('strong', '', 'Откройте первый проект'),
      element('p', '', 'Выберите папку с HTML-страницами.'),
    );
    list.append(empty);
  }
  for (const p of projects) {
    const row = element('button', 'project-row');
    const folder = element('span', 'folder-icon');
    folder.append(icon('folder'));
    const meta = element('span', 'project-meta');
    meta.append(element('strong', '', p.name), element('span', 'path', p.root));
    row.append(folder, meta, icon('arrow'));
    row.onclick = guarded(() => openProject(p));
    list.append(row);
  }
}
function fileOptions() {
  $('file').replaceChildren(...files.map((name) => new Option(name, name)));
  $('file').value = file;
  $('file').disabled = !files.length;
}
async function openProject(p) {
  const token = ++epoch;
  project = p;
  mode = 'preview';
  target = null;
  comments = [];
  file = '';
  url = '';
  $('project-name').textContent = p.name;
  $('project-name').title = p.root;
  $('canvas-empty').hidden = false;
  $('canvas-empty').textContent = 'Открываем проект…';
  $('frame-box').hidden = true;
  updateControls();
  const entries = await api.files(p.id);
  if (epoch !== token) return;
  files = entries;
  file = files.find((f) => /^index\.html?$/i.test(f)) || files[0] || '';
  fileOptions();
  if (file) await openFile(file);
  else {
    $('canvas-empty').textContent = 'В папке нет HTML-страниц.';
    updateControls();
  }
  if (project?.id === p.id) await history(false);
}
async function openFile(next, suffix = '', focus = '', position = null) {
  const token = ++epoch;
  clearTimeout(refreshTimer);
  deferredRefresh = false;
  refreshFileList = false;
  file = next;
  url = '';
  sourceDoc = null;
  draft = blank();
  target = null;
  route = suffix;
  scroll = { x: 0, y: 0 };
  $('file').value = file;
  updateControls();
  inspector();
  commentTarget();
  const [base, html] = await Promise.all([
    api.previewUrl(project.id, file),
    api.readHtml(project.id, file),
  ]);
  if (epoch !== token) return;
  url = base;
  source = html;
  restore = position;
  focusSelector = focus;
  const newFrame = frame.cloneNode(false);
  newFrame.src = url + suffix;
  frame.replaceWith(newFrame);
  frame = newFrame;
  frame.addEventListener('load', () => {
    if (token !== epoch) return;
    sendMode();
    if (restore) {
      post('studio-scroll', restore);
      restore = null;
    }
    if (focusSelector) {
      post('studio-focus', { selector: focusSelector });
      focusSelector = '';
    }
  });
  $('canvas-empty').hidden = true;
  $('frame-box').hidden = false;
  size();
}
function size() {
  const canvas = $('canvas');
  const space = getComputedStyle(canvas);
  const zoom = Number($('zoom').value);
  const width =
    Number($('device').value) ||
    Math.max(
      1,
      (canvas.clientWidth - parseFloat(space.paddingLeft) - parseFloat(space.paddingRight)) / zoom,
    );
  const height = Math.max(
    1,
    (canvas.clientHeight - parseFloat(space.paddingTop) - parseFloat(space.paddingBottom)) / zoom,
  );
  Object.assign(frame.style, {
    width: width + 'px',
    height: height + 'px',
    transform: 'scale(' + zoom + ')',
  });
  Object.assign($('frame-box').style, { width: width * zoom + 'px', height: height * zoom + 'px' });
}
new ResizeObserver(size).observe($('canvas'));
$('device').onchange = size;
$('zoom').onchange = size;
function pins() {
  if (mode !== 'comment') return;
  const sorted = comments.slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  post('studio-pins', {
    pins: sorted.flatMap((r, i) =>
      r.file === file && r.target?.selector
        ? [
            {
              id: r.id,
              number: i + 1,
              selector: r.target.selector,
              route: r.target.route,
              screen: r.target.screen,
              state: r.target.state,
              title: r.text.slice(0, 100),
            },
          ]
        : [],
    ),
  });
}
function sendMode() {
  post('od-edit-mode', { enabled: mode !== 'preview', commentMode: mode === 'comment' });
  pins();
}
function setMode(next) {
  if (mode === next || pending()) return;
  post('od-edit-text-finish', { commit: true });
  mode = next;
  updateControls();
  sendMode();
  if (mode === 'preview') {
    target = null;
    post('od-edit-selected-target', { id: null });
  }
  if (mode === 'inspect') inspector();
  if (mode === 'comment') {
    commentTarget();
    history(false).catch(fail);
  }
}
function inspector() {
  if (mode !== 'inspect') return;
  if (target && !sourceDoc) sourceDoc = new DOMParser().parseFromString(source, 'text/html');
  const direct = !!(sourceDoc && target && sourceElement(sourceDoc, target));
  renderInspector($('inspect-view'), target, draft, direct, {
    change,
    save: guarded(apply),
    discard: guarded(discard),
  });
}
function change(category, key, value, live = true) {
  if (!target) return;
  if (value === (target[category]?.[key] ?? '')) delete draft[category][key];
  else draft[category][key] = value;
  if (live) {
    if (category === 'styles')
      post('od-edit-preview-style', { id: target.id, styles: { [key]: value } });
    else if (key === 'text') post('od-edit-preview-text', { id: target.id, value });
    else post('studio-preview-field', { id: target.id, key, value });
  }
  post('studio-lock', { id: dirty() ? target.id : null });
  if ($('draft-actions')) $('draft-actions').hidden = !dirty();
  if (!dirty() && deferredRefresh) scheduleRefresh();
}
async function discard() {
  const selector = target?.selector || '';
  clearDraft();
  await openFile(file, route, selector, { ...scroll });
}
function anchor(t) {
  if (!t) return { selector: 'body', text: '', route, label: 'Страница' };
  return {
    selector: t.selector,
    text: t.text,
    label: t.label,
    route: t.route,
    screen: t.screen,
    state: t.state,
    tagName: t.tagName,
    rect: t.rect,
    styles: t.computedSummary,
  };
}
async function apply() {
  if (!dirty() || sending) return;
  const p = project.id,
    current = file,
    selector = target.selector;
  const direct = !!sourceElement(sourceDoc, target);
  for (const [prop, value] of Object.entries(draft.styles)) {
    const css = prop.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    if (value.trim() && !CSS.supports(css, value))
      throw new Error('Проверьте значение CSS для ' + css + ' (при необходимости укажите единицы).');
  }
  const btn = $('apply');
  btn.disabled = true;
  sending = true;
  try {
    if (direct) {
      const next = patchSource(source, target, draft);
      await api.saveHtml(p, file, source, next);
    } else {
      await api.send(
        p,
        file,
        anchor(target),
        'Примени изменения инспектора в исходниках проекта.\n' + JSON.stringify(draft, null, 2),
      );
    }
    if (project?.id !== p || file !== current) return;
    clearDraft();
    if (!direct) {
      mode = 'comment';
      updateControls();
    }
    await openFile(file, route, selector, { ...scroll });
    await history(false);
    notice(direct ? 'Изменения сохранены.' : 'Изменения переданы Codex.');
  } finally {
    sending = false;
    btn.disabled = false;
  }
}
function commentTarget() {
  const el = $('comment-target');
  el.replaceChildren();
  el.append(element('span', 'target-chip', target ? target.label : file || 'Страница'));
  if (target) el.title = target.selector;
  else el.title = 'Комментарий ко всей странице';
}
const states = {
  queued: 'В очереди',
  running: 'В работе',
  done: 'Готово',
  cancelled: 'Отменён',
  error: 'Ошибка',
  imported: 'Из OpenDesign',
};
function drawHistory() {
  const list = $('history');
  list.replaceChildren();
  const count = comments.length;
  $('comment-count').textContent = count;
  $('comment-count').hidden = !count;
  $('history-count').textContent = count || '';
  if (!count) list.append(element('p', 'empty', 'Здесь появятся комментарии и ответы Codex.'));
  for (const row of [...comments].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))) {
    const card = element('article', 'history-item');
    card.dataset.commentId = row.id;
    card.tabIndex = -1;
    const head = element('div', 'comment-head');
    const status = element('span', 'status', states[row.status] || row.status);
    status.dataset.status = row.status;
    const date = new Date(row.createdAt);
    const time = element(
      'time',
      '',
      isNaN(date)
        ? ''
        : date.toLocaleString('ru', {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          }),
    );
    head.append(element('span', 'pin-number', String(count - list.childElementCount)), status, time);
    const jump = element(
      'button',
      'history-target',
      [row.file, row.target?.label || row.target?.selector].filter(Boolean).join(' › '),
    );
    jump.disabled = !files.includes(row.file);
    jump.title = row.target?.selector || row.file;
    jump.onclick = guarded(() => {
      if (!pending())
        return openFile(row.file, safeRoute(row.target?.route), row.target?.selector || '');
    });
    card.append(head, jump, element('p', '', row.text));
    if (row.images?.length) {
      const attachments = element('div', 'history-images');
      for (const image of row.images) {
        const button = element('button', '', image.name);
        button.onclick = guarded(async () => {
          const id = project.id;
          const { type, data } = await api.readImage(id, row.id, image.id);
          if (project?.id !== id) return;
          const src = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(new Blob([data], { type }));
          });
          if (project?.id !== id) return;
          $('image-name').textContent = image.name;
          $('image-preview').alt = image.name;
          $('image-preview').src = src;
          $('image-dialog').showModal();
        });
        attachments.append(button);
      }
      card.append(attachments);
    }
    if (row.reply) card.append(element('p', 'reply', row.reply));
    if (row.status === 'running' || row.status === 'queued') {
      const cancel = element('button', '', 'Отменить');
      cancel.onclick = guarded(async () => {
        await api.cancel(row.id);
        await history(false);
      });
      card.append(cancel);
    }
    list.append(card);
  }
}
async function history(notify = true) {
  if (!project) return;
  const id = project.id,
    request = ++historyRequest;
  const items = await api.history(id);
  if (project?.id !== id || request !== historyRequest) return;
  const prev = new Map(comments.map((r) => [r.id, r.status]));
  comments = items;
  drawHistory();
  pins();
  if (notify && items.some((r) => r.status === 'done' && prev.get(r.id) !== 'done')) scheduleRefresh();
}
function safeRoute(value) {
  return typeof value === 'string' && /^[?#]/.test(value) ? value : '';
}
function scheduleRefresh(entriesChanged = true) {
  if (!file) return;
  refreshFileList ||= entriesChanged;
  if (dirty() || sending) {
    deferredRefresh = true;
    return;
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(
    guarded(async () => {
      if (dirty() || sending) {
        deferredRefresh = true;
        return;
      }
      if (refreshFileList) {
        const id = project.id,
          token = epoch;
        const entries = await api.files(id);
        if (project?.id !== id || token !== epoch) return;
        files = entries;
        fileOptions();
      }
      if (files.includes(file)) await openFile(file, route, target?.selector, { ...scroll });
      else if (files.length) await openFile(files[0]);
      else {
        file = '';
        url = '';
        $('frame-box').hidden = true;
        $('canvas-empty').hidden = false;
        $('canvas-empty').textContent = 'В папке нет HTML-страниц.';
        updateControls();
      }
    }),
    240,
  );
}
window.addEventListener(
  'message',
  guarded(async (event) => {
    if (event.source !== frame.contentWindow || !url || event.origin !== origin() || !event.data) return;
    const m = event.data;
    if (m.type === 'studio-location') {
      const page = new URL(m.href);
      if (page.protocol + '//' + page.host !== origin()) return;
      const rel = decodeURIComponent(page.pathname.slice(1));
      if (!files.includes(rel)) return;
      if (file !== rel) {
        // Native in-frame navigation must retarget source reads and subsequent comments.
        const nextRoute = page.search + page.hash;
        await openFile(rel, nextRoute);
        return;
      }
      const nextRoute = page.search + page.hash;
      if (nextRoute !== route) {
        target = null;
        clearDraft();
        inspector();
        commentTarget();
      }
      route = nextRoute;
      scroll = { x: Number(m.x) || 0, y: Number(m.y) || 0 };
      return;
    }
    if (mode === 'preview') return;
    if (m.type === 'studio-pin' && mode === 'comment') {
      const row = comments.find((r) => r.id === m.id && r.file === file);
      if (!row) return;
      const card = [...$('history').children].find((el) => el.dataset.commentId === row.id);
      if (card) {
        card.scrollIntoView({ block: 'nearest' });
        card.focus({ preventScroll: true });
      }
      return;
    }
    if (m.type === 'studio-locked') {
      pending();
      return;
    }
    if (m.type === 'od-edit-select') {
      if (!m.target?.id || !m.target.selector || !m.target.rect || !m.target.styles) return;
      if (dirty() && target?.id === m.target.id) return;
      if (dirty()) {
        post('od-edit-selected-target', { id: target.id });
        pending();
        return;
      }
      target = m.target;
      inspector();
      commentTarget();
      if (mode === 'comment') $('message').focus();
    } else if (m.type === 'od-edit-background' && !dirty()) {
      target = null;
      inspector();
      commentTarget();
    } else if (m.type === 'od-edit-drag-commit' && target?.id === m.id) {
      change('styles', 'transform', m.transform, false);
      if (m.display) change('styles', 'display', m.display, false);
      inspector();
    } else if (
      (m.type === 'od-edit-text-commit' || m.type === 'studio-text-input') &&
      target?.id === m.id
    ) {
      change('fields', 'text', m.value, false);
      const input = $('inspect-view').querySelector('[data-field="text"]');
      if (input) input.value = m.value;
    } else if (
      m.type === 'od-edit-text-session' &&
      !m.active &&
      m.committed === false &&
      target?.id === m.id
    ) {
      change('fields', 'text', target.fields.text, false);
      inspector();
    }
  }),
);
$('canvas').addEventListener('pointerleave', () => post('od-edit-hover-reset'));
for (const btn of document.querySelectorAll('[data-mode]'))
  btn.onclick = () => setMode(btn.dataset.mode);
$('file').onchange = guarded(() => {
  if (pending()) {
    $('file').value = file;
    return;
  }
  return openFile($('file').value);
});
$('reload').onclick = guarded(() => {
  if (!pending()) return openFile(file, route, target?.selector, { ...scroll });
});
$('close-panel').onclick = () => setMode('preview');
$('brand').onclick = $('back').onclick = guarded(home);
$('import').onclick = guarded(async () => {
  const p = await api.importFolder();
  if (p) await openProject(p);
});
$('image-close').onclick = () => $('image-dialog').close();
$('image-dialog').onclose = () => $('image-preview').removeAttribute('src');
function updateImages() {
  const names = [...$('images').files].map((f) => f.name);
  $('attached').hidden = !names.length;
  $('attached').querySelector('span').textContent = names.join(', ');
}
$('images').onchange = updateImages;
$('clear-images').onclick = () => {
  $('images').value = '';
  updateImages();
};
$('composer').onsubmit = (event) => {
  event.preventDefault();
  guarded(async () => {
    const message = $('message').value.trim();
    if (!message || sending) return;
    const p = project.id,
      current = file,
      where = anchor(target);
    sending = true;
    $('send').disabled = true;
    try {
      const selected = [...$('images').files];
      if (
        selected.length > 4 ||
        selected.some((f) => f.size > 10485760) ||
        selected.reduce((sum, f) => sum + f.size, 0) > 25165824
      )
        throw new Error('Добавьте до четырёх изображений: до 10 МиБ каждое и до 24 МиБ в сумме.');
      const images = await Promise.all(
        selected.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })),
      );
      await api.send(p, current, where, message, images);
      if (project?.id !== p) return;
      if ($('message').value.trim() === message) $('message').value = '';
      $('images').value = '';
      updateImages();
      await history(false);
    } finally {
      sending = false;
      $('send').disabled = false;
      if (deferredRefresh && !dirty()) scheduleRefresh();
    }
  })();
};
$('message').onkeydown = (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
};
api.onChange(
  guarded(async (change) => {
    if (!project || (change?.projectId && change.projectId !== project.id)) return;
    if (change?.kind === 'files') scheduleRefresh(change.entriesChanged);
    else await history(true);
  }),
);
guarded(home)();
