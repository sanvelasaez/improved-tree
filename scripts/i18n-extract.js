/**
 * Regenerates the translation template (resources/lang/improved-tree.pot)
 * from the module sources, and audits the .po catalogues against it.
 *
 *   npm run i18n           -> rewrite the .pot
 *   npm run i18n:check     -> .pot + report missing/orphan entries per .po
 *
 * msgids come from two places:
 *   - I18N::translate('…') literals in the PHP files and .phtml views
 *   - the values of resources/lang/js-labels.json (the JS bundle's English
 *     texts; the JSON keys are what src/js code passes to t())
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LANG_DIR = path.join(ROOT, 'resources', 'lang');
const POT_FILE = path.join(LANG_DIR, 'improved-tree.pot');

// ------------------------------------------------------------ collect msgids

function phpUnquote(literal) {
  const quote = literal[0];
  const body = literal.slice(1, -1);
  if (quote === "'") {
    return body.replace(/\\(['\\])/g, '$1');
  }
  return body.replace(/\\(["\\$nrt])/g, (m2, c) => (
    { n: '\n', r: '\r', t: '\t' }[c] || c
  ));
}

function extractFromPhp(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  const re = /I18N::translate\(\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
  let m = re.exec(src);
  while (m !== null) {
    out.push(phpUnquote(m[1]));
    m = re.exec(src);
  }
  return out;
}

function listFiles(dir, ext) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .map((f) => path.join(dir, f));
}

function collectMsgids() {
  const msgids = new Set();
  const phpFiles = [
    ...listFiles(ROOT, '.php'),
    ...listFiles(path.join(ROOT, 'resources', 'views'), '.phtml'),
  ];
  phpFiles.forEach((f) => extractFromPhp(f).forEach((s) => msgids.add(s)));

  const labels = JSON.parse(fs.readFileSync(path.join(LANG_DIR, 'js-labels.json'), 'utf8'));
  Object.values(labels).forEach((s) => msgids.add(s));

  return msgids;
}

// ------------------------------------------------------------ po read/write

function poEscape(s) {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
}

function poUnescape(s) {
  return s.replace(/\\(["\\nrt])/g, (m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] || c));
}

// Minimal reader, same shape the module's runtime parser accepts: one entry
// per blank-line-separated block, single-line msgid/msgstr (plus quoted
// continuation lines), '#' comments.
function readPo(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/).filter((l) => !l.startsWith('#')).map((l) => l.trim());
  const merged = lines.join('\n').replace(/"\n"/g, '');
  const entries = new Map();
  merged.split(/\n{2,}/).forEach((block) => {
    let msgid = null;
    let msgstr = null;
    block.split('\n').forEach((line) => {
      const m = line.match(/^(msgid|msgstr) "(.*)"$/);
      if (m) {
        if (m[1] === 'msgid') msgid = poUnescape(m[2]);
        else msgstr = poUnescape(m[2]);
      }
    });
    if (msgid) {
      entries.set(msgid, msgstr || '');
    }
  });
  return entries;
}

function writePot(msgids) {
  const header = [
    'msgid ""',
    'msgstr ""',
    '"Project-Id-Version: improved-tree\\n"',
    '"MIME-Version: 1.0\\n"',
    '"Content-Type: text/plain; charset=UTF-8\\n"',
    '"Content-Transfer-Encoding: 8bit\\n"',
  ].join('\n');
  const body = [...msgids].sort().map((id) => (
    `msgid "${poEscape(id)}"\nmsgstr ""`
  )).join('\n\n');
  fs.writeFileSync(POT_FILE, `${header}\n\n${body}\n`, 'utf8');
}

// ------------------------------------------------------------ main

const msgids = collectMsgids();
writePot(msgids);
console.log(`improved-tree.pot: ${msgids.size} msgids`);

if (process.argv.includes('--check')) {
  const poFiles = listFiles(LANG_DIR, '.po');
  poFiles.forEach((file) => {
    const entries = readPo(file);
    const missing = [...msgids].filter((id) => !entries.has(id) || entries.get(id) === '');
    const orphans = [...entries.keys()].filter((id) => !msgids.has(id));
    console.log(`\n${path.basename(file)}: ${entries.size} entries, ${missing.length} untranslated, ${orphans.length} orphans`);
    missing.forEach((id) => console.log(`  [missing] ${id}`));
    orphans.forEach((id) => console.log(`  [orphan]  ${id}`));
  });
}
