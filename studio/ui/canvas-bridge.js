// Canvas selection and measurement behavior from OpenDesign v0.27.2.
(function () {
  var enabled = false;
  var commentMode = false;
  var lockedId = null;
  var discoverySelector =
    'main, nav, section, article, aside, header, footer, div, h1, h2, h3, h4, h5, h6, p, a, button, img, ul, ol, li, dl, dt, dd, table, thead, tbody, tfoot, tr, td, th, caption, blockquote, figure, figcaption, label, summary, pre, code, strong, em, b, i, small, mark, span, input, textarea, select, option, form, video, svg, [data-od-label]';
  var hostNodeSelector =
    '[data-od-sandbox-shim],[data-od-deck-bridge],[data-od-comment-bridge],[data-od-comment-pins],[data-od-edit-bridge],[data-od-comment-bridge-style],[data-od-edit-bridge-style],[data-od-edit-guides-layer],[data-od-edit-keyboard-guard],[data-od-deck-fix]';
  var sourcePathAttr = 'data-od-source-path';
  var styleProps = [
    'fontFamily',
    'fontSize',
    'fontWeight',
    'color',
    'textAlign',
    'lineHeight',
    'letterSpacing',
    'width',
    'height',
    'minHeight',
    'gap',
    'flexDirection',
    'justifyContent',
    'alignItems',
    'backgroundColor',
    'opacity',
    'padding',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'margin',
    'marginTop',
    'marginRight',
    'marginBottom',
    'marginLeft',
    'border',
    'borderTopWidth',
    'borderRightWidth',
    'borderBottomWidth',
    'borderLeftWidth',
    'borderStyle',
    'borderColor',
    'borderRadius',
    'transform',
    'display',
  ];
  var pins = [];
  var pinsFrame = 0;
  var pinObserver = null;
  function clearPins() {
    document.querySelector('[data-od-comment-pins]')?.remove();
    if (pinObserver) {
      pinObserver.disconnect();
      pinObserver = null;
    }
    cancelAnimationFrame(pinsFrame);
    pinsFrame = 0;
  }
  function schedulePins() {
    if (!commentMode || !pins.length || pinsFrame) return;
    pinsFrame = requestAnimationFrame(drawPins);
  }
  function drawPins() {
    pinsFrame = 0;
    if (!commentMode || !document.body) return;
    var layer = document.querySelector('[data-od-comment-pins]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-od-comment-pins', '');
      document.body.append(layer);
      pinObserver = new MutationObserver(function (records) {
        if (
          records.some(function (r) {
            return !layer.contains(r.target) && !r.target.closest?.(hostNodeSelector);
          })
        )
          schedulePins();
      });
      pinObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    var fragment = document.createDocumentFragment(),
      occupied = [];
    pins.forEach(function (pin) {
      if (pin.route != null && pin.route !== location.search + location.hash) return;
      var el;
      try {
        el = document.querySelector(pin.selector);
      } catch (_) {
        return;
      }
      if (!el || el.closest(hostNodeSelector)) return;
      if (pin.screen && el.closest('[data-screen]')?.dataset.screen !== pin.screen) return;
      if (pin.state && el.closest('[data-state]')?.dataset.state !== pin.state) return;
      var rect = el.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        rect.bottom < 0 ||
        rect.right < 0 ||
        rect.top > innerHeight ||
        rect.left > innerWidth
      )
        return;
      var x = Math.max(2, Math.min(innerWidth - 24, rect.left + 4));
      var y = Math.max(2, Math.min(innerHeight - 24, rect.top - 10));
      var index = occupied.filter(function (pos) {
        return Math.abs(pos.x - x) < 20 && Math.abs(pos.y - y) < 20;
      }).length;
      occupied.push({ x: x, y: y });
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = String(pin.number);
      button.title = pin.title;
      button.setAttribute('aria-label', 'Комментарий ' + pin.number + '. ' + pin.title);
      button.style.setProperty('left', Math.min(innerWidth - 24, x + index * 24) + 'px', 'important');
      button.style.setProperty('top', y + 'px', 'important');
      button.onclick = function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        window.parent.postMessage({ type: 'studio-pin', id: pin.id }, '*');
      };
      fragment.append(button);
    });
    layer.replaceChildren(fragment);
  }
  window.addEventListener('resize', schedulePins);
  window.addEventListener('scroll', schedulePins, true);
  window.addEventListener('hashchange', schedulePins);
  function isHostNode(el) {
    return !!(el && el.matches && el.matches(hostNodeSelector));
  }
  function domPath(el) {
    var parts = [];
    var node = el;
    while (node && node !== document.body) {
      var parent = node.parentElement;
      if (!parent) break;
      var children = Array.prototype.slice.call(parent.children).filter(function (child) {
        return !isHostNode(child);
      });
      parts.unshift(children.indexOf(node));
      node = parent;
    }
    return parts.length ? 'path-' + parts.join('-') : '';
  }
  function stableId(el) {
    var explicit = el.getAttribute('data-od-id');
    if (explicit) return explicit;
    var generated =
      el.getAttribute(sourcePathAttr) || el.getAttribute('data-od-runtime-id') || domPath(el);
    if (generated) el.setAttribute('data-od-runtime-id', generated);
    return generated || 'unknown';
  }
  function isDiscoveryTarget(el) {
    return !!(el && el.matches && el.matches(discoverySelector));
  }
  function isTextLeaf(el) {
    var text = (el.textContent || '').trim();
    if (!text) return false;
    return el.children.length === 0;
  }
  function inferKind(el) {
    var explicit = el.getAttribute('data-od-edit');
    if (explicit) return explicit;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'a') return 'link';
    if (tag === 'img') return 'image';
    if (isTextLeaf(el)) return 'text';
    return 'container';
  }
  function labelFor(el, id, kind) {
    var explicit = el.getAttribute('data-od-label');
    if (explicit) return explicit;
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 42);
    if (kind === 'image') return el.getAttribute('alt') || id;
    return tag + ' #' + id;
  }
  function attrsFor(el) {
    var attrs = {};
    for (var i = 0; i < el.attributes.length; i++) {
      var attr = el.attributes[i];
      if (!attr || attr.name.indexOf('data-od-runtime') === 0 || attr.name === 'data-od-edit-selected')
        continue;
      attrs[attr.name] = attr.value;
    }
    return attrs;
  }
  function stylesFor(el) {
    var computed = window.getComputedStyle(el);
    var styles = {};
    styleProps.forEach(function (prop) {
      styles[prop] = el.style[prop] || computed[prop] || '';
    });
    return styles;
  }
  function rectFor(el) {
    if (!el || !el.getBoundingClientRect) return null;
    var rect = el.getBoundingClientRect();
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }
  function computedSummaryFor(el) {
    var computed = window.getComputedStyle(el);
    return {
      display: computed.display || '',
      position: computed.position || '',
      fontFamily: computed.fontFamily || '',
      fontSize: computed.fontSize || '',
      fontWeight: computed.fontWeight || '',
      lineHeight: computed.lineHeight || '',
      letterSpacing: computed.letterSpacing || '',
      color: computed.color || '',
      backgroundColor: computed.backgroundColor || '',
      borderColor: computed.borderColor || '',
      borderRadius: computed.borderRadius || '',
      padding: computed.padding || '',
      margin: computed.margin || '',
    };
  }
  function siblingRectsFor(el) {
    var parent = el && el.parentElement;
    if (!parent) return [];
    return Array.prototype.slice
      .call(parent.children)
      .filter(function (child) {
        return child !== el && !isHostNode(child);
      })
      .map(rectFor)
      .filter(Boolean)
      .slice(0, 24);
  }
  function alignmentGuidesFor(rect, parentRect) {
    var guides = [];
    if (!rect) return guides;
    guides.push({ orientation: 'vertical', position: rect.x, label: 'left' });
    guides.push({
      orientation: 'vertical',
      position: rect.x + Math.round(rect.width / 2),
      label: 'center',
    });
    guides.push({ orientation: 'vertical', position: rect.x + rect.width, label: 'right' });
    guides.push({ orientation: 'horizontal', position: rect.y, label: 'top' });
    guides.push({
      orientation: 'horizontal',
      position: rect.y + Math.round(rect.height / 2),
      label: 'middle',
    });
    guides.push({ orientation: 'horizontal', position: rect.y + rect.height, label: 'bottom' });
    if (parentRect) {
      guides.push({
        orientation: 'vertical',
        position: parentRect.x + Math.round(parentRect.width / 2),
        label: 'parent center',
      });
      guides.push({
        orientation: 'horizontal',
        position: parentRect.y + Math.round(parentRect.height / 2),
        label: 'parent middle',
      });
    }
    return guides;
  }
  function measurementsFor(rect, parentRect, siblings) {
    var measurements = [];
    if (!rect || !parentRect) return measurements;
    measurements.push({
      label: 'left',
      value: Math.max(0, Math.round(rect.x - parentRect.x)),
      orientation: 'horizontal',
      from: parentRect,
      to: rect,
    });
    measurements.push({
      label: 'top',
      value: Math.max(0, Math.round(rect.y - parentRect.y)),
      orientation: 'vertical',
      from: parentRect,
      to: rect,
    });
    measurements.push({
      label: 'right',
      value: Math.max(0, Math.round(parentRect.x + parentRect.width - rect.x - rect.width)),
      orientation: 'horizontal',
      from: rect,
      to: parentRect,
    });
    measurements.push({
      label: 'bottom',
      value: Math.max(0, Math.round(parentRect.y + parentRect.height - rect.y - rect.height)),
      orientation: 'vertical',
      from: rect,
      to: parentRect,
    });
    var nearest = (siblings || [])
      .map(function (sibling) {
        var horizontalGap =
          sibling.x >= rect.x + rect.width
            ? sibling.x - rect.x - rect.width
            : rect.x >= sibling.x + sibling.width
              ? rect.x - sibling.x - sibling.width
              : null;
        var verticalGap =
          sibling.y >= rect.y + rect.height
            ? sibling.y - rect.y - rect.height
            : rect.y >= sibling.y + sibling.height
              ? rect.y - sibling.y - sibling.height
              : null;
        var gap = horizontalGap !== null ? horizontalGap : verticalGap;
        return gap === null
          ? null
          : {
              sibling: sibling,
              gap: Math.round(gap),
              orientation: horizontalGap !== null ? 'horizontal' : 'vertical',
            };
      })
      .filter(Boolean)
      .sort(function (a, b) {
        return a.gap - b.gap;
      })[0];
    if (nearest) {
      measurements.push({
        label: 'nearest',
        value: Math.max(0, nearest.gap),
        orientation: nearest.orientation,
        from: rect,
        to: nearest.sibling,
      });
    }
    return measurements;
  }
  function isLayoutContainer(el) {
    var display = window.getComputedStyle(el).display || '';
    if (display.indexOf('flex') >= 0 || display.indexOf('grid') >= 0) return true;
    return hasOwnDisplayHiddenState(el) && inferKind(el) === 'container';
  }
  function hasOwnDisplayHiddenState(el) {
    var computed = window.getComputedStyle(el);
    return computed.display === 'none' || el.hasAttribute('hidden');
  }
  function hasHiddenAncestorDisplayState(el) {
    var node = el;
    while (node && node !== document.documentElement) {
      if (hasOwnDisplayHiddenState(node)) return true;
      node = node.parentElement;
    }
    return false;
  }
  function isHiddenTarget(el, rect) {
    var targetVisibility = window.getComputedStyle(el).visibility;
    if (targetVisibility === 'hidden' || targetVisibility === 'collapse') return true;
    return hasHiddenAncestorDisplayState(el);
  }
  function selectorFor(el) {
    var parts = [];
    for (var node = el; node && node !== document.documentElement; node = node.parentElement) {
      var token = node.localName;
      if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {
        parts.unshift('#' + CSS.escape(node.id));
        break;
      }
      var attr = ['data-od-id', 'data-od-label'].find(function (key) {
        return !!node.getAttribute(key);
      });
      if (attr) token += '[' + attr + '=' + CSS.escape(node.getAttribute(attr) || ' ') + ']';
      if (
        node.parentElement &&
        Array.from(node.parentElement.children).filter(function (child) {
          return child.matches(token);
        }).length > 1
      ) {
        token += ':nth-child(' + (Array.from(node.parentElement.children).indexOf(node) + 1) + ')';
      }
      parts.unshift(token);
    }
    return parts.join(' > ');
  }
  function targetFrom(el, includeOuterHtml) {
    var rect = el.getBoundingClientRect();
    var ownRect = rectFor(el);
    var parentRect = rectFor(el.parentElement);
    var siblingRects = siblingRectsFor(el);
    var kind = inferKind(el);
    var id = stableId(el);
    var hidden = isHiddenTarget(el, rect);
    var fields = {};
    if (kind === 'link') {
      fields.text = (el.textContent || '').trim();
      fields.href = el.getAttribute('href') || '';
    } else if (kind === 'image') {
      fields.src = el.getAttribute('src') || '';
      fields.alt = el.getAttribute('alt') || '';
    } else {
      fields.text = (el.textContent || '').trim();
    }
    return {
      id: id,
      path: domPath(el),
      selector: selectorFor(el),
      route: location.search + location.hash,
      screen: el.closest('[data-screen]')?.dataset.screen || '',
      state: el.closest('[data-state]')?.dataset.state || '',
      leaf: !el.children.length,
      kind: kind,
      label: labelFor(el, id, kind),
      tagName: el.tagName ? el.tagName.toLowerCase() : 'element',
      className: typeof el.className === 'string' ? el.className : '',
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 180),
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      fields: fields,
      attributes: attrsFor(el),
      styles: stylesFor(el),
      computedSummary: computedSummaryFor(el),
      parentRect: parentRect,
      siblingRects: siblingRects,
      measurements: measurementsFor(ownRect, parentRect, siblingRects),
      alignmentGuides: alignmentGuidesFor(ownRect, parentRect),
      isLayoutContainer: isLayoutContainer(el),
      isHidden: hidden,
      outerHtml: includeOuterHtml
        ? (el.outerHTML || '')
            .replace(/\sdata-od-runtime-id="[^"]*"/g, '')
            .replace(/\sdata-od-source-path="[^"]*"/g, '')
            .replace(/\sdata-od-id="path-[^"]*"/g, '')
            .replace(/\sdata-od-edit-selected="[^"]*"/g, '')
        : '',
    };
  }
  var lastHoverId = null;
  var lastHoverEl = null;
  var guidesMemoryEl = null;
  var guidesMemoryId = null;
  var guidesMemoryClearedAt = 0;
  var guidesEnabled = true;
  var selectedTargetId = null;
  var DRAG_THRESHOLD = 4;
  var dragPending = null;
  var justDragged = false;
  function readTranslateBase(el) {
    var raw = (el.style && el.style.transform) || '';
    var base = { prefix: '', tx: 0, ty: 0 };
    var m = raw.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/);
    if (m) {
      base.tx = parseFloat(m[1]) || 0;
      base.ty = parseFloat(m[2]) || 0;
      base.prefix = raw.replace(m[0], '').replace(/\s+/g, ' ').trim();
    } else if (raw && raw !== 'none') {
      base.prefix = raw.trim();
    }
    return base;
  }
  function composeTransform(prefix, tx, ty) {
    var t = 'translate(' + Math.round(tx) + 'px, ' + Math.round(ty) + 'px)';
    return prefix ? prefix + ' ' + t : t;
  }
  function clearHoverTracking() {
    if (lastHoverEl) guidesMemoryClearedAt = Date.now();
    lastHoverId = null;
    lastHoverEl = null;
  }
  function ensureGuidesLayer() {
    var layer = document.querySelector('[data-od-edit-guides-layer]');
    if (layer) return layer;
    layer = document.createElement('div');
    layer.setAttribute('data-od-edit-guides-layer', 'true');
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
    return layer;
  }
  function clearGuidesLayer() {
    var layer = document.querySelector('[data-od-edit-guides-layer]');
    if (layer) layer.replaceChildren();
  }
  function addGuideNode(layer, className, style, text) {
    var node = document.createElement('div');
    node.className = className;
    Object.keys(style || {}).forEach(function (key) {
      node.style[key] = style[key];
    });
    if (text) node.textContent = text;
    layer.appendChild(node);
  }
  function renderBox(layer, target, mode) {
    if (!target || !target.rect) return;
    var rect = target.rect;
    addGuideNode(layer, 'od-edit-guide-box od-edit-guide-box-' + mode, {
      left: rect.x + 'px',
      top: rect.y + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
    });
  }
  function renderSelectedChrome(layer, target) {
    if (!target || !target.rect) return;
    renderBox(layer, target, 'selected');
    var rect = target.rect;
    var points = [
      [rect.x, rect.y],
      [rect.x + rect.width / 2, rect.y],
      [rect.x + rect.width, rect.y],
      [rect.x, rect.y + rect.height / 2],
      [rect.x + rect.width, rect.y + rect.height / 2],
      [rect.x, rect.y + rect.height],
      [rect.x + rect.width / 2, rect.y + rect.height],
      [rect.x + rect.width, rect.y + rect.height],
    ];
    for (var i = 0; i < points.length; i++) {
      addGuideNode(layer, 'od-edit-guide-handle', {
        left: Math.round(points[i][0]) + 'px',
        top: Math.round(points[i][1]) + 'px',
      });
    }
  }
  function renderSelectedChromeForCurrent() {
    if (!enabled || !guidesEnabled || !selectedTargetId) {
      clearGuidesLayer();
      return;
    }
    var selectedEl = findById(selectedTargetId);
    if (!selectedEl) {
      clearGuidesLayer();
      return;
    }
    var layer = ensureGuidesLayer();
    layer.replaceChildren();
    renderSelectedChrome(layer, targetFrom(selectedEl, false));
  }
  function rectCenter(rect) {
    return {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
  }
  function addRelationMeasurement(layer, selectedRect, hoverRect) {
    var selectedCenter = rectCenter(selectedRect);
    var hoverCenter = rectCenter(hoverRect);
    var horizontalGap = null;
    var verticalGap = null;
    if (hoverRect.x >= selectedRect.x + selectedRect.width) {
      horizontalGap = {
        value: Math.round(hoverRect.x - selectedRect.x - selectedRect.width),
        x1: selectedRect.x + selectedRect.width,
        x2: hoverRect.x,
        y: hoverCenter.y,
      };
    } else if (selectedRect.x >= hoverRect.x + hoverRect.width) {
      horizontalGap = {
        value: Math.round(selectedRect.x - hoverRect.x - hoverRect.width),
        x1: hoverRect.x + hoverRect.width,
        x2: selectedRect.x,
        y: hoverCenter.y,
      };
    }
    if (hoverRect.y >= selectedRect.y + selectedRect.height) {
      verticalGap = {
        value: Math.round(hoverRect.y - selectedRect.y - selectedRect.height),
        y1: selectedRect.y + selectedRect.height,
        y2: hoverRect.y,
        x: hoverCenter.x,
      };
    } else if (selectedRect.y >= hoverRect.y + hoverRect.height) {
      verticalGap = {
        value: Math.round(selectedRect.y - hoverRect.y - hoverRect.height),
        y1: hoverRect.y + hoverRect.height,
        y2: selectedRect.y,
        x: hoverCenter.x,
      };
    }
    var chosen =
      horizontalGap && (!verticalGap || horizontalGap.value <= verticalGap.value)
        ? { orientation: 'horizontal', gap: horizontalGap }
        : verticalGap
          ? { orientation: 'vertical', gap: verticalGap }
          : null;
    if (!chosen) {
      return;
    }
    if (chosen.orientation === 'horizontal') {
      var hg = chosen.gap;
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-h od-edit-guide-line-distance', {
        left: Math.min(hg.x1, hg.x2) + 'px',
        top: hg.y + 'px',
        width: Math.abs(hg.x2 - hg.x1) + 'px',
      });
      addGuideNode(
        layer,
        'od-edit-guide-measure',
        {
          left:
            Math.max(
              6,
              Math.min(
                window.innerWidth - 72,
                Math.min(hg.x1, hg.x2) + Math.abs(hg.x2 - hg.x1) / 2 - 18,
              ),
            ) + 'px',
          top: Math.max(6, Math.min(window.innerHeight - 24, hg.y + 8)) + 'px',
        },
        hg.value + 'px',
      );
    } else {
      var vg = chosen.gap;
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-v od-edit-guide-line-distance', {
        left: vg.x + 'px',
        top: Math.min(vg.y1, vg.y2) + 'px',
        height: Math.abs(vg.y2 - vg.y1) + 'px',
      });
      addGuideNode(
        layer,
        'od-edit-guide-measure',
        {
          left: Math.max(6, Math.min(window.innerWidth - 72, vg.x + 8)) + 'px',
          top:
            Math.max(
              6,
              Math.min(
                window.innerHeight - 24,
                Math.min(vg.y1, vg.y2) + Math.abs(vg.y2 - vg.y1) / 2 - 10,
              ),
            ) + 'px',
        },
        vg.value + 'px',
      );
    }
  }
  function renderReferenceGuides(layer, rect) {
    [rect.x, rect.x + rect.width].forEach(function (x) {
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-v od-edit-guide-line-reference', {
        left: x + 'px',
        top: '0px',
        height: window.innerHeight + 'px',
      });
    });
    [rect.y, rect.y + rect.height].forEach(function (y) {
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-h od-edit-guide-line-reference', {
        left: '0px',
        top: y + 'px',
        width: window.innerWidth + 'px',
      });
    });
  }
  function renderHoverRelation(hoverTarget) {
    if (!enabled || !guidesEnabled || !hoverTarget || !hoverTarget.rect) {
      clearGuidesLayer();
      return;
    }
    var selectedEl = selectedTargetId ? findById(selectedTargetId) : null;
    if (selectedEl && stableId(selectedEl) === hoverTarget.id) {
      renderSelectedChromeForCurrent();
      return;
    }
    var layer = ensureGuidesLayer();
    layer.replaceChildren();
    renderReferenceGuides(layer, hoverTarget.rect);
    if (selectedEl) {
      renderSelectedChrome(layer, targetFrom(selectedEl, false));
    }
    renderBox(layer, hoverTarget, 'hover');
    if (selectedEl) {
      addRelationMeasurement(layer, targetFrom(selectedEl, false).rect, hoverTarget.rect);
    }
  }
  function postHoverTarget(el) {
    if (!enabled || !el) return;
    var id = stableId(el);
    if (id === lastHoverId) return;
    lastHoverId = id;
    lastHoverEl = el;
    guidesMemoryEl = el;
    guidesMemoryId = id;
    var target = targetFrom(el, false);
    renderHoverRelation(target);
  }
  function renderHoverRelationOnly(el) {
    if (!enabled || !el) return;
    var id = stableId(el);
    if (id === lastHoverId) return;
    lastHoverId = id;
    lastHoverEl = el;
    guidesMemoryEl = el;
    guidesMemoryId = id;
    renderHoverRelation(targetFrom(el, false));
  }
  function clearSelectedTarget() {
    var selected = document.querySelectorAll('[data-od-edit-selected]');
    for (var i = 0; i < selected.length; i++) selected[i].removeAttribute('data-od-edit-selected');
  }
  function setSelectedTarget(id) {
    clearSelectedTarget();
    selectedTargetId = id || null;
    if (!id) return;
    var el = findById(id);
    if (el) el.setAttribute('data-od-edit-selected', 'true');
    renderSelectedChromeForCurrent();
  }
  function closestTarget(event) {
    var el = event.target;
    while (el && el !== document.documentElement) {
      if (
        el !== document.body &&
        el !== document.documentElement &&
        !el.closest(hostNodeSelector) &&
        isDiscoveryTarget(el)
      ) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }
  function caretRangeFromClick(clickEvent) {
    try {
      if (document.caretPositionFromPoint) {
        var position = document.caretPositionFromPoint(clickEvent.clientX, clickEvent.clientY);
        if (!position) return null;
        var positionRange = document.createRange();
        positionRange.setStart(position.offsetNode, position.offset);
        positionRange.collapse(true);
        return positionRange;
      }
      if (document.caretRangeFromPoint) {
        return document.caretRangeFromPoint(clickEvent.clientX, clickEvent.clientY);
      }
    } catch (e) {}
    return null;
  }
  function placeCaretFromClick(clickEvent, el) {
    var range = caretRangeFromClick(clickEvent);
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    try {
      var sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) {}
  }
  var guard = window.__odEditGuard || null;
  var activeTextEdit = null;
  document.addEventListener(
    'input',
    function (ev) {
      if (activeTextEdit && ev.target === activeTextEdit.el) {
        window.parent.postMessage(
          { type: 'studio-text-input', id: stableId(ev.target), value: ev.target.textContent },
          '*',
        );
      }
    },
    true,
  );
  function postTextSession(el, active, extra) {
    if (!el) return;
    window.parent.postMessage(
      Object.assign(
        {
          type: 'od-edit-text-session',
          id: stableId(el),
          active: !!active,
        },
        extra || {},
      ),
      '*',
    );
  }
  function finishActiveTextEdit(commit) {
    if (!activeTextEdit) return false;
    var session = activeTextEdit;
    activeTextEdit = null;
    var el = session.el;
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-od-editing');
    el.removeEventListener('keydown', session.onKey);
    if (guard) guard.editingEl = null;
    var value = (el.textContent || '').trim();
    var changed = value !== session.originalText.trim();
    if (commit && changed) {
      window.parent.postMessage(
        {
          type: 'od-edit-text-commit',
          id: stableId(el),
          value: value,
        },
        '*',
      );
    } else if (!commit) {
      el.textContent = session.originalText;
    }
    postTextSession(el, false, { committed: !!commit, changed: changed });
    return true;
  }
  function makeEditable(el, clickEvent) {
    if (!el) return;
    if (activeTextEdit && activeTextEdit.el === el) {
      placeCaretFromClick(clickEvent, el);
      return;
    }
    if (activeTextEdit) finishActiveTextEdit(true);
    if (el.getAttribute('contenteditable') === 'true') return;
    var originalText = el.textContent || '';
    clearSelectedTarget();
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('data-od-editing', 'true');
    if (guard) guard.editingEl = el;
    try {
      el.focus();
    } catch (e) {}
    placeCaretFromClick(clickEvent, el);
    function onKey(ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        finishActiveTextEdit(true);
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finishActiveTextEdit(false);
      }
    }
    activeTextEdit = { el: el, originalText: originalText, onKey: onKey };
    el.addEventListener('keydown', onKey);
    postTextSession(el, true);
  }
  function camelToKebab(name) {
    return String(name).replace(/[A-Z]/g, function (m) {
      return '-' + m.toLowerCase();
    });
  }
  function cssEscapeId(value) {
    if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
    return String(value).replace(/"/g, '\\"');
  }
  function findById(id) {
    if (!id) return null;
    if (id === '__body__') return document.body;
    var el =
      document.querySelector('[data-od-id="' + cssEscapeId(id) + '"]') ||
      document.querySelector('[data-od-runtime-id="' + cssEscapeId(id) + '"]') ||
      document.querySelector('[' + sourcePathAttr + '="' + cssEscapeId(id) + '"]');
    if (el) return el;
    if (typeof id === 'string' && id.indexOf('path-') === 0) {
      var parts = id
        .slice('path-'.length)
        .split('-')
        .map(function (s) {
          return Number(s);
        });
      var node = document.body;
      for (var i = 0; i < parts.length; i++) {
        if (!node) return null;
        var idx = parts[i];
        if (!Number.isInteger(idx) || idx < 0) return null;
        var children = Array.prototype.slice.call(node.children).filter(function (c) {
          return !isHostNode(c);
        });
        node = children[idx] || null;
      }
      return node;
    }
    return null;
  }
  function applyPreviewStyles(id, styles, version) {
    var el = findById(id);
    if (!el) {
      window.parent.postMessage(
        {
          type: 'od-edit-preview-style-applied',
          id: id || '',
          version: Number(version) || 0,
          ok: false,
          error: 'Target not found',
        },
        '*',
      );
      return;
    }
    var keys = Object.keys(styles || {});
    try {
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var value = styles[key];
        var cssName = camelToKebab(key);
        if (typeof value !== 'string' || value.trim() === '') el.style.removeProperty(cssName);
        else el.style.setProperty(cssName, value.trim());
      }
      window.parent.postMessage(
        { type: 'od-edit-preview-style-applied', id: id, version: Number(version) || 0, ok: true },
        '*',
      );
    } catch (e) {
      window.parent.postMessage(
        {
          type: 'od-edit-preview-style-applied',
          id: id,
          version: Number(version) || 0,
          ok: false,
          error: e && e.message ? String(e.message) : 'Could not apply preview styles',
        },
        '*',
      );
    }
  }
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent || !ev.data) return;
    if (ev.data.type === 'studio-pins') {
      pins = Array.isArray(ev.data.pins) ? ev.data.pins : [];
      if (commentMode && pins.length) schedulePins();
      else clearPins();
      return;
    }
    if (ev.data.type === 'studio-preview-field' && ['alt', 'src', 'href'].includes(ev.data.key)) {
      var fieldEl = findById(ev.data.id);
      if (fieldEl) fieldEl.setAttribute(ev.data.key, String(ev.data.value));
      return;
    }
    if (ev.data.type === 'studio-scroll') {
      window.scrollTo(ev.data.x, ev.data.y);
      return;
    }
    if (ev.data.type === 'studio-lock') {
      lockedId = ev.data.id;
      return;
    }
    if (ev.data.type === 'studio-focus' && typeof ev.data.selector === 'string') {
      try {
        var match = document.querySelector(ev.data.selector);
        if (match && !match.closest(hostNodeSelector)) {
          match.scrollIntoView({ block: 'nearest' });
          setSelectedTarget(stableId(match));
          window.parent.postMessage({ type: 'od-edit-select', target: targetFrom(match, true) }, '*');
        }
      } catch (_) {}
      return;
    }
    if (ev.data.type === 'od-edit-mode') {
      enabled = !!ev.data.enabled;
      commentMode = !!ev.data.commentMode;
      if (!commentMode) clearPins();
      else schedulePins();
      document.documentElement.toggleAttribute('data-od-edit-mode', enabled);
      if (!enabled) {
        finishActiveTextEdit(true);
        clearSelectedTarget();
        clearGuidesLayer();
        clearHoverTracking();
        guidesMemoryEl = null;
        guidesMemoryId = null;
        guidesMemoryClearedAt = 0;
      }

      return;
    }
    if (ev.data.type === 'od-edit-selected-target') {
      setSelectedTarget(ev.data.id || null);
      if (!ev.data.id) clearGuidesLayer();
      else {
        renderSelectedChromeForCurrent();
      }
      return;
    }
    if (ev.data.type === 'od-edit-guides-mode') {
      guidesEnabled = ev.data.enabled !== false;
      if (!guidesEnabled) clearGuidesLayer();
      return;
    }
    if (ev.data.type === 'od-edit-hover-reset') {
      clearHoverTracking();
      renderSelectedChromeForCurrent();
      return;
    }
    if (ev.data.type === 'od-edit-preview-style') {
      applyPreviewStyles(ev.data.id, ev.data.styles || {}, ev.data.version);
      return;
    }
    if (ev.data.type === 'od-edit-preview-text') {
      var ptEl = findById(ev.data.id || '');
      if (ptEl && ptEl !== document.body && ptEl.children.length === 0) {
        ptEl.textContent = String(ev.data.value == null ? '' : ev.data.value);
      }
      return;
    }
    if (ev.data.type === 'od-edit-text-finish') {
      finishActiveTextEdit(ev.data.commit !== false);
      return;
    }
  });
  document.addEventListener(
    'pointerdown',
    function (ev) {
      if (!enabled || activeTextEdit || commentMode || lockedId) return;
      if (ev.button !== undefined && ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest('[data-od-editing="true"]')) return;
      var el = closestTarget(ev);
      if (!el) {
        dragPending = null;
        return;
      }
      var base = readTranslateBase(el);
      dragPending = {
        el: el,
        id: stableId(el),
        startX: ev.clientX,
        startY: ev.clientY,
        prefix: base.prefix,
        baseTx: base.tx,
        baseTy: base.ty,
        started: false,
      };
    },
    true,
  );
  document.addEventListener(
    'pointerup',
    function (ev) {
      if (!dragPending) return;
      var drag = dragPending;
      dragPending = null;
      if (!drag.started) return; // never moved past threshold → let click select
      justDragged = true;
      ev.preventDefault();
      ev.stopPropagation();
      var transform = drag.el.style.transform || '';
      var msg = { type: 'od-edit-drag-commit', id: drag.id, transform: transform };
      if (drag.bumpedDisplay) msg.display = 'inline-block';
      window.parent.postMessage(msg, '*');
    },
    true,
  );
  document.addEventListener(
    'click',
    function (ev) {
      if (!enabled || ev.target.closest?.('[data-od-comment-pins]')) return;
      if (justDragged) {
        justDragged = false;
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.target && ev.target.closest && ev.target.closest('[data-od-editing="true"]')) return;
      ev.preventDefault();
      ev.stopPropagation();
      var el = closestTarget(ev);
      if (!el) {
        if (lockedId) return;
        if (activeTextEdit) finishActiveTextEdit(true);
        setSelectedTarget(null);
        window.parent.postMessage({ type: 'od-edit-background' }, '*');
        return;
      }
      if (lockedId && lockedId !== stableId(el)) {
        window.parent.postMessage({ type: 'studio-locked' }, '*');
        return;
      }
      if (activeTextEdit && activeTextEdit.el !== el) finishActiveTextEdit(true);
      var kind = inferKind(el);
      var selectedTarget = targetFrom(el, true);
      setSelectedTarget(selectedTarget.id);
      renderSelectedChromeForCurrent();
      window.parent.postMessage({ type: 'od-edit-select', target: selectedTarget }, '*');

      if (!commentMode && (kind === 'text' || kind === 'link') && !el.children.length) {
        makeEditable(el, ev);
        return;
      }
    },
    true,
  );
  document.addEventListener(
    'pointerover',
    function (ev) {
      if (!enabled) return;
      if (dragPending && dragPending.started) return;
      if (activeTextEdit) {
        var hoverEditEl = closestTarget(ev);
        if (!hoverEditEl) {
          clearHoverTracking();
          renderSelectedChromeForCurrent();
          return;
        }
        renderHoverRelationOnly(hoverEditEl);
        return;
      }
      if (ev.target && ev.target.closest && ev.target.closest('[data-od-editing="true"]')) return;
      var el = closestTarget(ev);
      if (!el) return;
      postHoverTarget(el);
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    function (ev) {
      if (!enabled) return;
      if (dragPending) {
        var dx = ev.clientX - dragPending.startX;
        var dy = ev.clientY - dragPending.startY;
        if (!dragPending.started && (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD)) {
          dragPending.started = true;
          try {
            var disp = window.getComputedStyle(dragPending.el).display;
            if (disp === 'inline') {
              dragPending.el.style.display = 'inline-block';
              dragPending.bumpedDisplay = true;
            }
          } catch (e) {}
          if (selectedTargetId !== dragPending.id) {
            setSelectedTarget(dragPending.id);
            window.parent.postMessage(
              { type: 'od-edit-select', target: targetFrom(dragPending.el, true) },
              '*',
            );
          }
        }
        if (dragPending.started) {
          dragPending.el.style.transform = composeTransform(
            dragPending.prefix,
            dragPending.baseTx + dx,
            dragPending.baseTy + dy,
          );
          if (guidesEnabled) {
            var dragLayer = ensureGuidesLayer();
            dragLayer.replaceChildren();
            var dragTarget = targetFrom(dragPending.el, false);
            renderReferenceGuides(dragLayer, dragTarget.rect);
            renderSelectedChrome(dragLayer, dragTarget);
          } else {
            renderSelectedChromeForCurrent();
          }
          ev.preventDefault();
        }
        return;
      }
      var hoveredEl = closestTarget(ev);
      if (activeTextEdit) {
        if (!hoveredEl || (activeTextEdit.el && stableId(activeTextEdit.el) === stableId(hoveredEl))) {
          clearHoverTracking();
          renderSelectedChromeForCurrent();
        }
        return;
      }
      if (!hoveredEl) {
        clearHoverTracking();
        renderSelectedChromeForCurrent();
        return;
      }
      postHoverTarget(hoveredEl);
    },
    true,
  );
  window.addEventListener('resize', renderSelectedChromeForCurrent);
  var hoverGuidesScrollScheduled = false;
  var scheduleGuideFrame = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : function (cb) {
        return setTimeout(cb, 16);
      };
  window.addEventListener(
    'scroll',
    function () {
      if (!enabled || hoverGuidesScrollScheduled) return;
      hoverGuidesScrollScheduled = true;
      scheduleGuideFrame(function () {
        hoverGuidesScrollScheduled = false;
        if (!lastHoverEl) return;
        if (!lastHoverEl.isConnected) {
          lastHoverEl = null;
          clearGuidesLayer();
          return;
        }
        renderHoverRelation(targetFrom(lastHoverEl, false));
      });
    },
    true,
  );
  function reportLocation() {
    window.parent.postMessage(
      { type: 'studio-location', href: location.href, x: scrollX, y: scrollY },
      '*',
    );
  }
  window.addEventListener('hashchange', reportLocation);
  window.addEventListener('popstate', reportLocation);
  window.addEventListener('scroll', reportLocation, { passive: true });
  window.addEventListener('load', reportLocation);
  reportLocation();
  document.documentElement.toggleAttribute('data-od-edit-mode', enabled);
})();
