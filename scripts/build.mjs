// Builds extension/content.js, extension/manifest.json, the userscript and dist/ zips from src/.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const { version } = JSON.parse(read('package.json'));
const core = read('src/core.js').replace(/\nif \(typeof module[^\n]*\n/, '\n');
const banner = `// Repo Age ${version} — built from src/ by scripts/build.mjs. https://github.com/yowmamasita/repo-age\n`;

writeFileSync(join(root, 'extension/content.js'), banner + core + '\n' + read('src/platform-extension.js'));
writeFileSync(join(root, 'extension/manifest.json'), read('extension/manifest.template.json').replace('__VERSION__', version));

const header = `// ==UserScript==
// @name         Repo Age
// @namespace    https://github.com/yowmamasita/repo-age
// @version      ${version}
// @description  Shows how old a GitHub repository is, measured from its oldest commit, next to the repository name.
// @author       yowmamasita
// @license      MIT
// @homepageURL  https://github.com/yowmamasita/repo-age
// @supportURL   https://github.com/yowmamasita/repo-age/issues
// @downloadURL  https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js
// @updateURL    https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js
// @match        https://github.com/*
// @icon         https://raw.githubusercontent.com/yowmamasita/repo-age/main/extension/icons/icon-48.png
// @connect      api.github.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==
`;
mkdirSync(join(root, 'userscript'), { recursive: true });
writeFileSync(join(root, 'userscript/repo-age.user.js'), header + '\n' + banner + core + '\n' + read('src/platform-userscript.js'));

const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const files = ['manifest.json', 'content.js', 'options.html', 'options.js', 'icons'];
execFileSync('zip', ['-qrX', join(dist, `repo-age-${version}.zip`), ...files], { cwd: join(root, 'extension') });
execFileSync('zip', ['-qrX', join(dist, `repo-age-${version}-source.zip`), 'src', 'scripts', 'extension/manifest.template.json',
  'extension/options.html', 'extension/options.js', 'extension/icons', 'package.json', 'README.md', 'LICENSE'], { cwd: root });
console.log(`built ${version}`);
