// App Store Connect setup for Repo Age (macOS Safari extension, app 6850031342), idempotent. Never submits.
// Needs ASC_KEY_B64, ASC_KEY_ID, ASC_ISSUER in the environment (Bitwarden "App Store Connect API key (dmm-mobile release)").
//   node store/asc-setup.mjs base listing review shots build
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { api } from './asc.mjs';

const APP = '6850031342';
const VERSION = '1.0.0';
const dir = path.dirname(new URL(import.meta.url).pathname);
const steps = process.argv.slice(2);
const ok = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.json?.errors?.map((e) => e.detail || e.title))}`); return r.json; };
const all = async (url) => { const out = []; while (url) { const r = ok(await api('GET', url), url); out.push(...r.data); url = r.links?.next?.replace('https://api.appstoreconnect.apple.com', ''); } return out; };

const EDITABLE = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED'];
const infos = await all(`/v1/apps/${APP}/appInfos`);
const info = infos.find((i) => EDITABLE.includes(i.attributes.state));
let version = (await all(`/v1/apps/${APP}/appStoreVersions?filter[platform]=MAC_OS`)).find((v) => EDITABLE.includes(v.attributes.appStoreState));
if (!info || !version) throw new Error('no editable version / app info');
if (version.attributes.versionString !== VERSION) {
  version = ok(await api('PATCH', `/v1/appStoreVersions/${version.id}`, { data: { type: 'appStoreVersions', id: version.id, attributes: { versionString: VERSION } } }), 'version string').data;
}

if (steps.includes('base')) {
  ok(await api('PATCH', `/v1/apps/${APP}`, { data: { type: 'apps', id: APP, attributes: { contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' } } }), 'content rights');
  ok(await api('PATCH', `/v1/appInfos/${info.id}`, { data: { type: 'appInfos', id: info.id, relationships: {
    primaryCategory: { data: { type: 'appCategories', id: 'DEVELOPER_TOOLS' } } } } }), 'category');
  const BOOL = new Set(['gambling', 'unrestrictedWebAccess', 'lootBox', 'messagingAndChat', 'userGeneratedContent', 'parentalControls', 'ageAssurance',
    'advertising', 'healthOrWellnessTopics', 'socialMedia', 'socialMediaAgeRestricted', 'datingAndRelationships', 'sharedLocation']);
  const ard = ok(await api('GET', `/v1/appInfos/${info.id}/ageRatingDeclaration`), 'age rating').data;
  const attrs = {};
  for (const [k, v] of Object.entries(ard.attributes)) {
    if (['ageRatingOverride', 'ageRatingOverrideV2', 'koreaAgeRatingOverride', 'kidsAgeBand', 'gracRatingClassificationNumber', 'developerAgeRatingInfoUrl'].includes(k)) continue;
    if (typeof v === 'boolean') attrs[k] = false;
    else if (typeof v === 'string') attrs[k] = 'NONE';
    else if (v === null) attrs[k] = BOOL.has(k) ? false : 'NONE';
  }
  ok(await api('PATCH', `/v1/ageRatingDeclarations/${ard.id}`, { data: { type: 'ageRatingDeclarations', id: ard.id, attributes: attrs } }), 'age rating');
  // Free, base territory USA.
  const points = await all(`/v1/apps/${APP}/appPricePoints?filter[territory]=USA&limit=200`);
  const free = points.find((x) => Number(x.attributes.customerPrice) === 0);
  if (!free) throw new Error('no free price point');
  ok(await api('POST', '/v1/appPriceSchedules', { data: { type: 'appPriceSchedules', relationships: {
    app: { data: { type: 'apps', id: APP } }, baseTerritory: { data: { type: 'territories', id: 'USA' } },
    manualPrices: { data: [{ type: 'appPrices', id: '${price}' }] } } },
  included: [{ type: 'appPrices', id: '${price}', attributes: { startDate: null }, relationships: { appPricePoint: { data: { type: 'appPricePoints', id: free.id } } } }] }), 'price');
  // Everywhere except mainland China (needs an ICP filing).
  const everywhere = (await all('/v1/territories?limit=200')).map((t) => t.id);
  const av = await api('GET', `/v1/apps/${APP}/appAvailabilityV2`);
  if (av.status === 200 && av.json.data) {
    const list = await all(`/v2/appAvailabilities/${av.json.data.id}/territoryAvailabilities?limit=200&include=territory`);
    for (const x of list) {
      const want = x.relationships.territory.data.id !== 'CHN';
      if (x.attributes.available !== want) ok(await api('PATCH', `/v1/territoryAvailabilities/${x.id}`, { data: { type: 'territoryAvailabilities', id: x.id, attributes: { available: want } } }), 'territory');
    }
  } else {
    ok(await api('POST', '/v2/appAvailabilities', { data: { type: 'appAvailabilities', attributes: { availableInNewTerritories: true }, relationships: {
      app: { data: { type: 'apps', id: APP } },
      territoryAvailabilities: { data: everywhere.map((t) => ({ type: 'territoryAvailabilities', id: `\${${t}}` })) } } },
    included: everywhere.map((t) => ({ type: 'territoryAvailabilities', id: `\${${t}}`, attributes: { available: t !== 'CHN' },
      relationships: { territory: { data: { type: 'territories', id: t } } } })) }), 'availability');
  }
  ok(await api('PATCH', `/v1/appStoreVersions/${version.id}`, { data: { type: 'appStoreVersions', id: version.id,
    attributes: { copyright: '2026 Ben Adrian Sarmiento', releaseType: 'AFTER_APPROVAL' } } }), 'version');
  console.log('base done:', everywhere.length - 1, 'territories, free');
}

if (steps.includes('listing')) {
  const t = JSON.parse(fs.readFileSync(path.join(dir, 'appstore-en-US.json'), 'utf8'));
  const il = (await all(`/v1/appInfos/${info.id}/appInfoLocalizations`)).find((l) => l.attributes.locale === 'en-US');
  ok(await api('PATCH', `/v1/appInfoLocalizations/${il.id}`, { data: { type: 'appInfoLocalizations', id: il.id,
    attributes: { name: t.name, subtitle: t.subtitle, privacyPolicyUrl: t.privacyPolicyUrl } } }), 'app info');
  const vl = (await all(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`)).find((l) => l.attributes.locale === 'en-US');
  ok(await api('PATCH', `/v1/appStoreVersionLocalizations/${vl.id}`, { data: { type: 'appStoreVersionLocalizations', id: vl.id,
    attributes: { description: t.description, keywords: t.keywords, promotionalText: t.promotionalText, supportUrl: t.supportUrl, marketingUrl: t.marketingUrl } } }), 'version listing');
  console.log('listing done');
}

if (steps.includes('review')) {
  const notes = fs.readFileSync(path.join(dir, 'appstore-review-notes.txt'), 'utf8').trim();
  const attrs = { contactFirstName: 'Ben Adrian', contactLastName: 'Sarmiento', contactEmail: 'hallo@sarmiento.cc', demoAccountRequired: false, notes };
  const cur = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`);
  if (cur.status === 200 && cur.json.data) {
    ok(await api('PATCH', `/v1/appStoreReviewDetails/${cur.json.data.id}`, { data: { type: 'appStoreReviewDetails', id: cur.json.data.id, attributes: attrs } }), 'review detail');
  } else {
    // Phone number copied from Wissensinseln's review details so it never lands in this repo.
    const wv = (await all('/v1/apps/6845373366/appStoreVersions?filter[platform]=TV_OS&limit=1'))[0];
    const w = ok(await api('GET', `/v1/appStoreVersions/${wv.id}/appStoreReviewDetail`), 'wissensinseln review').data;
    ok(await api('POST', '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: { ...attrs, contactPhone: w.attributes.contactPhone },
      relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } }), 'review detail');
  }
  console.log('review details set');
}

if (steps.includes('shots')) {
  const files = ['screenshot-light.png', 'screenshot-dark.png'];
  for (const f of files) {
    const id = execFileSync('magick', ['identify', '-regard-warnings', '-format', '%m %w %h', path.join(dir, f)]).toString().trim();
    if (id !== 'PNG 1280 800') throw new Error(`${f} is ${id}`);
  }
  const loc = (await all(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`)).find((l) => l.attributes.locale === 'en-US');
  let set = (await all(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets`)).find((s) => s.attributes.screenshotDisplayType === 'APP_DESKTOP');
  if (!set) set = ok(await api('POST', '/v1/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: 'APP_DESKTOP' },
    relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: loc.id } } } } }), 'screenshot set').data;
  const old = await all(`/v1/appScreenshotSets/${set.id}/appScreenshots`);
  const added = [];
  for (const file of files) {
    const buf = fs.readFileSync(path.join(dir, file));
    const shot = ok(await api('POST', '/v1/appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: file, fileSize: buf.length },
      relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: set.id } } } } }), file).data;
    for (const op of shot.attributes.uploadOperations) {
      const headers = Object.fromEntries((op.requestHeaders || []).map((h) => [h.name, h.value]));
      const put = await fetch(op.url, { method: op.method, headers, body: buf.subarray(op.offset, op.offset + op.length) });
      if (!put.ok) throw new Error(`${file} chunk ${put.status}`);
    }
    ok(await api('PATCH', `/v1/appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id,
      attributes: { uploaded: true, sourceFileChecksum: crypto.createHash('md5').update(buf).digest('hex') } } }), file);
    added.push({ id: shot.id, file });
  }
  for (const a of added) {
    for (let i = 0; ; i++) {
      const st = ok(await api('GET', `/v1/appScreenshots/${a.id}`), a.file).data.attributes.assetDeliveryState?.state;
      if (st === 'COMPLETE') break;
      if (st === 'FAILED' || i > 60) throw new Error(`${a.file} processing ${st}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  for (const o of old) ok(await api('DELETE', `/v1/appScreenshots/${o.id}`), 'delete old screenshot');
  console.log('screenshots:', added.length);
}

if (steps.includes('build')) {
  const builds = await all(`/v1/builds?filter[app]=${APP}&filter[processingState]=VALID&sort=-uploadedDate&limit=1`);
  if (!builds.length) throw new Error('no valid build');
  const b = builds[0];
  if (b.attributes.usesNonExemptEncryption === null) {
    ok(await api('PATCH', `/v1/builds/${b.id}`, { data: { type: 'builds', id: b.id, attributes: { usesNonExemptEncryption: false } } }), 'encryption');
  }
  ok(await api('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, { data: { type: 'builds', id: b.id } }), 'attach build');
  console.log('build attached:', b.attributes.version);
}
