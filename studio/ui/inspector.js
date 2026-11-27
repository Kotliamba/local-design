const groups = [
  [
    'Типографика',
    {
      fontFamily: 'Шрифт',
      fontSize: 'Размер',
      fontWeight: 'Насыщенность',
      lineHeight: 'Интерлиньяж',
      letterSpacing: 'Трекинг',
      textAlign: 'Выравнивание',
      color: 'Цвет',
    },
  ],
  [
    'Размер и компоновка',
    {
      width: 'Ширина',
      height: 'Высота',
      minHeight: 'Мин. высота',
      display: 'Display',
      gap: 'Интервал',
      flexDirection: 'Направление',
      justifyContent: 'По главной оси',
      alignItems: 'По поперечной',
      transform: 'Transform',
    },
  ],
  [
    'Оформление',
    {
      backgroundColor: 'Заливка',
      opacity: 'Прозрачность',
      border: 'Граница',
      borderRadius: 'Скругление',
      borderColor: 'Цвет границы',
      borderStyle: 'Тип границы',
    },
  ],
  [
    'Отступы',
    {
      padding: 'Padding',
      paddingTop: 'Сверху',
      paddingRight: 'Справа',
      paddingBottom: 'Снизу',
      paddingLeft: 'Слева',
      margin: 'Margin',
      marginTop: 'Сверху',
      marginRight: 'Справа',
      marginBottom: 'Снизу',
      marginLeft: 'Слева',
    },
  ],
];

export function sourceElement(doc, target) {
  const explicit = target.attributes?.['data-od-id'];
  let el = explicit && doc.querySelector('[data-od-id="' + CSS.escape(explicit) + '"]');
  if (!el) {
    el = doc.body;
    if (!/^path-(\d+-)*\d+$/.test(target.path)) return null;
    for (const index of target.path.slice(5).split('-')) el = el?.children[Number(index)];
  }
  if (!el || el.localName !== target.tagName) return null;
  // A runtime element can occupy the same ordinal position as a source node.
  // Require matching authored attributes and content before offering a direct save.
  const attrs = Object.entries(target.attributes || {}).filter(
    ([name]) =>
      ![
        'data-od-runtime-id',
        'data-od-edit-selected',
        'data-od-source-path',
        'data-od-editing',
      ].includes(name),
  );
  if (attrs.length !== el.attributes.length || attrs.some(([k, v]) => el.getAttribute(k) !== v))
    return null;
  if ((el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 180) !== target.text) return null;
  return el;
}

export function patchSource(source, target, draft) {
  const doc = new DOMParser().parseFromString(source, 'text/html');
  const el = sourceElement(doc, target);
  if (!el) throw new Error('Элемент создаётся при открытии страницы. Передайте изменения Codex.');
  // Let the HTML parser identify which opening tag in the original bytes owns this node.
  // Apparent tags inside scripts, templates and comments cannot acquire this marker in the live tree.
  const marker = 'data-studio-locate-' + crypto.randomUUID();
  const offsets = [];
  const starts = new RegExp('<' + el.localName + '(?=[\\s/>])', 'gi');
  const marked = source.replace(starts, (match, offset) => {
    offsets.push(offset);
    return match + ' ' + marker + '=' + offset + ' ';
  });
  const markedDoc = new DOMParser().parseFromString(marked, 'text/html');
  const path = [];
  for (let node = el; node !== doc.body; node = node.parentElement)
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
  let mapped = markedDoc.body;
  for (const index of path) mapped = mapped?.children[index];
  const index = mapped?.getAttribute(marker);
  if (index == null || !offsets.includes(Number(index)))
    throw new Error('Не удалось сопоставить элемент с исходной разметкой.');
  const start = Number(index);

  for (const [prop, val] of Object.entries(draft.styles)) {
    const name = prop.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    if (val.trim()) el.style.setProperty(name, val.trim());
    else el.style.removeProperty(name);
  }
  for (const [key, val] of Object.entries(draft.fields)) {
    if (key === 'text') {
      if (el.children.length)
        throw new Error('Для изменения вложенного текста отправьте комментарий Codex.');
      el.textContent = val;
    } else el.setAttribute(key, val);
  }
  const end = tagEnd(source, start);
  const output = el.outerHTML;
  const opening = output.slice(0, tagEnd(output, 0));
  const hasText = Object.hasOwn(draft.fields, 'text');
  const replacement = opening + (hasText ? el.innerHTML : '');
  const boundaries = [end];
  if (hasText) {
    const closing = new RegExp('</' + el.localName + '\\s*>', 'ig');
    closing.lastIndex = end;
    const close = closing.exec(source);
    const nextTag = source.indexOf('<', end);
    boundaries.splice(0, 1, close?.index, nextTag === -1 ? source.length : nextTag);
  }
  for (const boundary of boundaries) {
    if (boundary == null) continue;
    const next = source.slice(0, start) + replacement + source.slice(boundary);
    if (new DOMParser().parseFromString(next, 'text/html').isEqualNode(doc)) return next;
  }
  throw new Error('Разметка изменилась при разборе. Отправьте правку комментарием Codex.');
}

function tagEnd(html, start) {
  let quote = '';
  for (let i = start + 1; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i + 1;
  }
  return html.length;
}

export function element(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export function renderInspector(view, target, draft, direct, actions) {
  const open = new Set(
    [...view.querySelectorAll('details[open]')].map((item) => item.firstChild.textContent),
  );
  view.replaceChildren();
  if (!target) {
    const empty = element('div', 'empty');
    empty.append(
      element('strong', '', 'Выберите элемент'),
      element('p', '', 'Щёлкните по элементу на холсте, чтобы увидеть его размеры и изменить свойства.'),
    );
    view.append(empty);
    return;
  }
  const selection = element('div', 'selection');
  selection.append(
    element('strong', '', target.label),
    element('code', '', target.selector),
    element(
      'span',
      'metrics',
      Math.round(target.rect.width) + ' × ' + Math.round(target.rect.height) + ' px',
    ),
  );
  const actionsRow = element('div', 'draft-actions');
  actionsRow.id = 'draft-actions';
  const save = element('button', 'primary', direct ? 'Сохранить в HTML' : 'Применить с Codex');
  save.id = 'apply';
  save.onclick = actions.save;
  const discard = element('button', '', 'Сбросить');
  discard.onclick = actions.discard;
  actionsRow.append(save, discard);
  actionsRow.hidden = !Object.keys(draft.styles).length && !Object.keys(draft.fields).length;
  view.append(actionsRow, selection);
  function section(title, expanded) {
    const box = element('details');
    box.open = open.has(title) || expanded;
    box.append(element('summary', '', title));
    view.append(box);
    return box;
  }
  function field(box, label, key, value, category, multiline = false) {
    const row = element('label', 'field');
    row.append(element('span', '', label));
    const input = element(multiline ? 'textarea' : 'input');
    if (multiline) input.rows = 3;
    input.value = draft[category][key] ?? value ?? '';
    input.setAttribute('data-field', key);
    input.spellcheck = category === 'fields';
    input.oninput = () => actions.change(category, key, input.value);
    row.append(input);
    box.append(row);
  }
  const editableFields = Object.entries(target.fields || {}).filter(
    ([key]) => key !== 'text' || target.leaf,
  );
  if (editableFields.length) {
    const content = section('Содержимое', true);
    const labels = { text: 'Текст', href: 'Ссылка', alt: 'Описание', src: 'Источник' };
    for (const [key, value] of editableFields)
      field(content, labels[key], key, value, 'fields', key === 'text');
  }
  for (const [title, props] of groups) {
    const box = section(title, title === 'Типографика' && target.leaf);
    for (const [key, label] of Object.entries(props))
      field(box, label, key, target.styles[key], 'styles');
  }
  const dimensions = section('Измерения', false);
  const labels = {
    left: 'Слева',
    top: 'Сверху',
    right: 'Справа',
    bottom: 'Снизу',
    nearest: 'До соседа',
  };
  for (const item of target.measurements || [])
    dimensions.append(element('div', 'field', labels[item.label] + ' · ' + item.value + ' px'));
}
