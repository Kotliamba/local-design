const fs = require('node:fs');
const path = require('node:path');

const asset = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const guard = '<script data-od-edit-keyboard-guard>' + asset('keyboard-guard.js') + '</script>';
const bridge = '<script data-od-edit-bridge>' + asset('canvas-bridge.js') + '</script>';
const guides = '<style data-od-edit-bridge-style>' + asset('guides.css') + '</style>';

function injectPreview(html) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const offset = head ? head.index + head[0].length : doctype?.[0].length || 0;
  return html.slice(0, offset) + guard + guides + bridge + html.slice(offset);
}

module.exports = { injectPreview };
