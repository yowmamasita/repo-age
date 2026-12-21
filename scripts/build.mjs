// Builds extension/content.js, extension/manifest.json, the userscript and dist/ zips from src/.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const { version } = JSON.parse(read('package.json'));
const core = read('src/core.js').replace(/\nif \(typeof module[^\n]*\n/, '\n');
const banner = `// Repo Age ${version} — built from src/ by scripts/build.mjs. https://github.com/yowmamasita/repo-age\n`;

writeFileSync(join(root, 'extension/content.js'), banner + core + '\n' + read('src/platform-extension.js'));
const manifest = JSON.parse(read('extension/manifest.template.json').replace('__VERSION__', version));
// extension/manifest.json serves Chrome, Edge and Safari (the Xcode project points at extension/).
writeFileSync(join(root, 'extension/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
// Firefox: AMO id, built-in data consent, and an event page that honours withdrawn consent.
const firefox = {
  ...manifest,
  background: { scripts: ['background-firefox.js'] },
  browser_specific_settings: {
    gecko: {
      id: 'repo-age@yowmamasita.github.io',
      strict_min_version: '142.0',
      data_collection_permissions: { required: ['browsingActivity'], optional: ['authenticationInfo'] },
    },
  },
};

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
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.listValues
// @grant        GM.registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM.addValueChangeListener
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// ==/UserScript==
`;
mkdirSync(join(root, 'userscript'), { recursive: true });
writeFileSync(join(root, 'userscript/repo-age.user.js'), header + '\n' + banner + core + '\n' + read('src/platform-userscript.js'));

// The Reddit app (reddit/) bundles its own copy of the core, so its source upload is self-contained.
mkdirSync(join(root, 'reddit/src/server/vendor'), { recursive: true });
writeFileSync(join(root, 'reddit/src/server/vendor/core.cjs'), banner + read('src/core.js'));

const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const files = ['manifest.json', 'content.js', 'options.html', 'options.js', 'icons'];
execFileSync('zip', ['-qrX', join(dist, `repo-age-${version}-chrome.zip`), ...files], { cwd: join(root, 'extension') });
const ff = join(dist, 'firefox');
mkdirSync(ff);
for (const f of [...files, 'background-firefox.js']) cpSync(join(root, 'extension', f), join(ff, f), { recursive: true });
// The Firefox bundle knows it is the Firefox bundle: its token and cache writes go through the background page.
writeFileSync(join(ff, 'content.js'), 'var REPO_AGE_FIREFOX = true;\n' + read('extension/content.js'));
writeFileSync(join(ff, 'manifest.json'), JSON.stringify(firefox, null, 2) + '\n');
execFileSync('zip', ['-qrX', join(dist, `repo-age-${version}-firefox.zip`), ...files, 'background-firefox.js'], { cwd: ff });
execFileSync('zip', ['-qrX', join(dist, `repo-age-${version}-source.zip`), 'src', 'scripts', 'extension/manifest.template.json',
  'extension/options.html', 'extension/options.js', 'extension/background-firefox.js', 'extension/icons', 'package.json', 'README.md', 'LICENSE'], { cwd: root });
console.log(`built ${version}`);
