/**
 * Publica el módulo compilado en la rama `dist` del repo, de la que se
 * instala con un solo comando (ver README, "Instalación con un comando"):
 *
 *   npm run release
 *
 * Pasos: limpia dist/, compila (build:dist: lint + webpack producción +
 * PHP/views/lang), y sube el CONTENIDO de dist/ como rama huérfana `dist`
 * (force push: la rama es un artefacto, su historial no importa).
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function sh(cmd, cwd) {
  execSync(cmd, { cwd: cwd || ROOT, stdio: 'inherit' });
}

// 1. Build desde cero para no arrastrar restos (webpack no limpia la salida).
fs.rmSync(DIST, { recursive: true, force: true });
sh('npm run build:dist');

const expected = ['module.php', 'ImprovedTreeModule.php', 'GraphBuilder.php',
  path.join('resources', 'js', 'improved-tree.js'),
  path.join('resources', 'css', 'improved-tree.css'),
  path.join('resources', 'views', 'page.phtml'),
  path.join('resources', 'lang', 'es.po')];
const missing = expected.filter((f) => !fs.existsSync(path.join(DIST, f)));
if (missing.length) {
  console.error(`dist/ incompleto, faltan: ${missing.join(', ')}`);
  process.exit(1);
}

// 2. Rama huérfana con el contenido de dist/ (repo git desechable dentro).
// La versión solo etiqueta el commit; la fuente es CUSTOM_VERSION.
const origin = execSync('git remote get-url origin', { cwd: ROOT }).toString().trim();
const version = (fs.readFileSync(path.join(ROOT, 'ImprovedTreeModule.php'), 'utf8')
  .match(/CUSTOM_VERSION = '([^']+)'/) || [null, 'dev'])[1];
const gitDir = path.join(DIST, '.git');

fs.rmSync(gitDir, { recursive: true, force: true });
try {
  sh('git init -b dist', DIST);
  sh('git add -A', DIST);
  sh(`git -c user.name=release -c user.email=release@improved-tree commit -m "improved-tree ${version} (${new Date().toISOString()})"`, DIST);
  sh(`git push --force "${origin}" dist:dist`, DIST);
} finally {
  fs.rmSync(gitDir, { recursive: true, force: true });
}

console.log(`\nPublicado improved-tree ${version} en la rama dist de ${origin}`);
