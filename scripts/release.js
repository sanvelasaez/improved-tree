/**
 * Publica una versión: crea el tag `v<CUSTOM_VERSION>` y lo empuja. GitHub
 * Actions (.github/workflows/release.yml) compila el módulo y adjunta
 * improved-tree.tar.gz / .zip a la Release, de donde descargan install.sh e
 * install.ps1. El compilado nunca entra en git.
 *
 *   npm run release
 *
 * Antes de tocar nada exige: rama master sin cambios pendientes y no por
 * detrás de origin, tag libre, y que `npm run build:dist` pase (lint +
 * webpack), para no empujar un tag que CI vaya a rechazar.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function sh(cmd) {
  execSync(cmd, { cwd: ROOT, stdio: 'inherit' });
}

function out(cmd) {
  return execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();
}

function ok(cmd) {
  try {
    execSync(cmd, { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function fail(msg) {
  console.error(`\nERROR: ${msg}`);
  process.exit(1);
}

const version = (fs.readFileSync(path.join(ROOT, 'ImprovedTreeModule.php'), 'utf8')
  .match(/CUSTOM_VERSION = '([^']+)'/) || [])[1];
if (!version) fail('no encuentro CUSTOM_VERSION en ImprovedTreeModule.php');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
  fail(`CUSTOM_VERSION '${version}' no es semver (X.Y.Z o X.Y.Z-beta.1)`);
}
const tag = `v${version}`;

// 1. Estado del repo.
if (out('git rev-parse --abbrev-ref HEAD') !== 'master') fail('hay que publicar desde master');
if (out('git status --porcelain')) fail('hay cambios sin commit; haz commit o stash antes de publicar');
sh('git fetch --quiet --tags origin');
if (!ok('git merge-base --is-ancestor origin/master HEAD')) {
  fail('master local va por detrás de origin/master; haz pull antes de publicar');
}
if (out(`git ls-remote --tags origin refs/tags/${tag}`)) {
  fail(`el tag ${tag} ya está publicado; sube CUSTOM_VERSION en ImprovedTreeModule.php`);
}
if (out(`git tag -l ${tag}`)) {
  fail(`el tag ${tag} existe en local pero no en origin (release anterior fallida): git tag -d ${tag}`);
}

// 2. Prevuelo: el mismo build que hará CI.
fs.rmSync(DIST, { recursive: true, force: true });
sh('npm run build:dist');
const expected = ['module.php', 'ImprovedTreeModule.php', 'GraphBuilder.php',
  path.join('resources', 'js', 'improved-tree.js'),
  path.join('resources', 'css', 'improved-tree.css'),
  path.join('resources', 'views', 'page.phtml'),
  path.join('resources', 'lang', 'es.po')];
const missing = expected.filter((f) => !fs.existsSync(path.join(DIST, f)));
if (missing.length) fail(`dist/ incompleto, faltan: ${missing.join(', ')}`);

// 3. Tag + push (master incluido, por si hay commits locales): dispara el workflow.
// --atomic: o entran master y tag, o ninguno (sin Release de un commit no publicado).
sh(`git tag -a ${tag} -m "improved-tree ${version}"`);
try {
  sh(`git push --atomic origin master ${tag}`);
} catch (e) {
  sh(`git tag -d ${tag}`);
  fail('el push ha fallado; no se ha publicado nada (tag local retirado). Revisa red/permisos y repite.');
}

const origin = out('git remote get-url origin')
  .replace(/^git@github\.com:/, 'https://github.com/')
  .replace(/\.git$/, '');
console.log(`\nTag ${tag} publicado. GitHub Actions compila y publica la Release:`);
console.log(`  ${origin}/actions`);
console.log(`  ${origin}/releases/tag/${tag}`);
