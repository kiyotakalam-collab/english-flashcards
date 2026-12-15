import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// The old 308-word test fixture and retired apps never enter the Pages artifact.
const legacy = process.argv.includes('--legacy-tests');
const dir = legacy ? 'test-dist' : 'dist';
const assets = ['index.html', 'portal.html', 'refresh.html', 'addition-dates.html', 'addition-dates.js',
  'addition-date-recovery.html', 'addition-date-recovery.js', 'styles.css', 'app.js', 'listening.js',
  'listening-ui.js', 'listening.css', 'core.js', 'expressions.js', 'sokujuku.js', 'target1900.js', 'repetition.js', 'review-ui.js', 'initial_words.json',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];
const sources = new Map([['initial_words.json', 'ex_words.json']]);
if (legacy) {
  const { WRITING_BANK_RELEASE } = await import('../writing-bank-manifest.js');
  sources.clear();
  sources.set('portal.html', 'tests/legacy/portal.html');
  assets.push('usage.html','usage.css','usage.js','usage-core.js','usage-data.js','writing.html',
    'writing.js','writing-ai.js','writing-bank.js','writing-bank-import.js','writing-bank-loader.js',
    'writing-bank-manifest.js', ...WRITING_BANK_RELEASE.files, 'writing.css','writing-core.js','writing-data.js');
}
await rm(dir, { recursive: true, force: true });
const worker = (await readFile('sw.js', 'utf8')).replace('/* SHELL */ []',
  JSON.stringify(['./', ...assets.map(path => './' + path)]));
const hash = createHash('sha256').update(worker);
for (const path of assets) {
  const data = await readFile(sources.get(path) || path);
  hash.update(path).update(data);
  await mkdir(dir + '/' + path.split('/').slice(0,-1).join('/'), { recursive: true });
  await writeFile(dir + '/' + path, data);
}
const version = hash.digest('hex').slice(0, 16);
await writeFile(dir + '/sw.js', worker.replace('__BUILD_VERSION__', version));
await writeFile(dir + '/.nojekyll', '');
console.log(`Built ${dir}/ (offline cache ${version})`);
