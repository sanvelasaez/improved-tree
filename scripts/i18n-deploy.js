/**
 * Copies resources/lang/ to the served module (the WSL Docker site) WITHOUT
 * running webpack: editing texts in a .po never needs a build. The PHP reads
 * the .po fresh on every request, so the change is live on reload.
 *
 *   npm run i18n:deploy
 *
 * Same destination override as webpack.config.js: WEBTREES_MODULES_DIR.
 */

const fs = require('fs');
const path = require('path');

const MODULES_DIR = process.env.WEBTREES_MODULES_DIR
  || '\\\\wsl.localhost\\Ubuntu\\home\\svelascs\\webtrees\\webtree-docker\\www\\myfamilytree\\modules_v4';

const SRC = path.resolve(__dirname, '..', 'resources', 'lang');
const DEST = path.join(MODULES_DIR, 'improved-tree', 'resources', 'lang');

fs.mkdirSync(DEST, { recursive: true });

let copied = 0;
fs.readdirSync(SRC).forEach((name) => {
  fs.copyFileSync(path.join(SRC, name), path.join(DEST, name));
  copied += 1;
});

console.log(`${copied} archivos copiados a ${DEST}`);
