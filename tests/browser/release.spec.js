import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.use({ baseURL: 'http://127.0.0.1:4174/english-flashcards/' });
const key = 'ex_flashcards_pwa_v2';
const saved = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);

test('public release starts on EX and works offline from an old portal shortcut', async ({page,context,request}) => {
  await page.goto('portal.html');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const before = await saved(page);
  expect(before.words).toHaveLength(2411);
  expect(before.words.every(w=>w.sources==='ex' && !w.added_at)).toBe(true);
  expect(before.settings.feedUrl).toBe('');
  expect(before.records).toEqual([]);
  expect(before.readingRecords).toEqual([]);
  await expect(page.locator('#end-number')).toHaveAttribute('max','2076');
  for (const name of ['writing.html','usage.html','writing.js','usage.js']) {
    expect((await request.get(new URL(name,page.url()).href)).status()).toBe(404);
  }
  await page.locator('#start-number').fill('2076');
  await page.locator('#restart').click();
  await expect(page.locator('#front')).toHaveText('stamina');
  await page.locator('#card-pin').click();
  await page.locator('#card').click(); await page.locator('#wrong').click();
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await page.locator('[data-panel=history]').click();
  await expect(page.locator('#history-rows tr')).toHaveCount(100);
  await page.locator('#history-next').click();
  await expect(page.locator('.history-number').nth(1)).toHaveText('101');
  await page.locator('#search').fill('stamina');
  await expect(page.locator('#history-rows')).toContainText('2412');
  await page.locator('[data-book=reading]').click();
  await expect(page.locator('#word-count')).toHaveText('0');
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.goto('portal.html');
  await expect(page.locator('#wrong-count')).toHaveText('1');
  expect((await saved(page)).pins.ex).toEqual(['stamina']);
});

test('existing 308-word device receives EX once with local corrections, dates and scores intact', async ({page}) => {
  const words = JSON.parse(readFileSync(new URL('../../initial_words.json',import.meta.url)));
  words[0].meaning = '端末の訳';
  words[0].added_at = '2026-10-01';
  const state = {schemaVersion:3, words, settings:{feedUrl:''}, legacyMigrated:true,
    commonRecords:[], readingRecords:[], pins:{ex:['clumsy'],reading:[]},
    records:[{wordId:'clumsy', correctCount:2,wrongCount:7,lastReviewedAt:null,lastResult:'wrong'}]};
  await page.addInitScript(({key,state})=>{
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
  },{key,state});
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const first = await saved(page);
  expect(first.words).toHaveLength(2419);
  // Saved dates use UTC instants. Midnight October 1 JST is September 30 at 15:00 UTC.
  expect(first.words[0]).toMatchObject({ ...words[0], added_at:'2026-09-30T15:00:00.000Z' });
  expect(first.records[0]).toMatchObject(state.records[0]);
  expect(first.pins).toEqual(state.pins);
  await page.reload(); await expect(page.locator('#wrong-count')).toHaveText('7');
  expect(await saved(page)).toEqual(first);
});

test('Replacement expressions show English before translations, searchable meanings and offline progress', async ({page,context}) => {
  await page.setViewportSize({width:360,height:800});
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.locator('[data-book=expressions]').click();
  await expect(page.locator('#word-count')).toHaveText('1,000');
  await expect(page.locator('#front')).toHaveText('a piece of ～');
  await expect(page.locator('#meaning')).toBeHidden();
  await expect(page.locator('#examples [lang=ja]')).toHaveCount(0);
  await page.locator('#card-pin').click();
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await page.locator('#card').click();
  await expect(page.locator('#examples')).toBeHidden();
  await expect(page.locator('#meaning')).toHaveText('１つの～');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.locator('#wrong').click();
  await expect(page.locator('#front')).toHaveText('a couple of ～');
  await page.locator('[data-panel=history]').click();
  await page.locator('#search').fill('無作為');
  await expect(page.locator('#history-rows')).toContainText('at random');
  await expect(page.locator('#history-rows')).not.toContainText('a piece of ～');
  await page.locator('[data-panel=review]').click();
  await expect(page.locator('[data-source=expressions] [data-bucket=weak] .bucket-count')).toHaveText('1');
  await page.locator('[data-book=ex]').click();
  await expect(page.locator('#wrong-count')).toHaveText('0');
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.locator('[data-book=expressions]').click();
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#front')).toHaveText('a piece of ～');
});

test('No.151 has its own translation, pins, review and offline progress', async ({ page,context }) => {
  await page.setViewportSize({width:360,height:800});
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.locator('[data-book=expressions]').click();
  await page.fill('#start-number','151');
  await page.click('#restart');
  await expect(page.locator('#word-count')).toHaveText('1,000');
  await expect(page.locator('#front')).toHaveText('in public');
  await expect(page.locator('#meaning')).toBeHidden();
  await expect(page.locator('#examples [lang=ja]')).toHaveCount(0);
  await page.locator('#card-pin').click();
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await page.locator('#card').click();
  await expect(page.locator('#meaning')).toHaveText('人前で、公然と');
  await page.locator('#wrong').click();
  await expect(page.locator('#front')).toHaveText('in reality');
  await page.locator('[data-panel=review]').click();
  await expect(page.locator('[data-source=expressions] [data-bucket=weak] .bucket-count')).toHaveText('1');
  await page.locator('[data-book=ex]').click();
  await expect(page.locator('#wrong-count')).toHaveText('0');
  await page.locator('[data-book=expressions]').click();
  await expect(page.locator('#word-count')).toHaveText('1,000');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.locator('[data-book=expressions]').click();
  await page.fill('#start-number','151');
  await page.click('#restart');
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await page.locator('#start-number').fill('675');
  await page.locator('#restart').click();
  await expect(page.locator('#front')).toHaveText('come close/near to doing');
  await page.click('#skip');
  await expect(page.locator('#front')).toHaveText('with a view to doing');
  await page.fill('#start-number','1000');
  await page.click('#restart');
  await expect(page.locator('#front')).toHaveText('to date');
});

test('mobile study blocks and custom input stay separate per book', async ({page}) => {
  await page.goto('./');
  const range = page.locator('#study-range');
  const progress = page.locator('#progress');
  await expect(progress).toContainText('No.1 · 01 / 100');
  for (const width of [360,393]) {
    await page.setViewportSize({width,height:800});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  for (const [choice,start,count] of [['101',101,100],['2001',2001,76],['all',1,2076]]) {
    await range.selectOption(choice);
    await expect(progress).toContainText(`No.${start} · 01 / ${count}`);
  }
  await range.selectOption('manual');
  await page.fill('#start-number','97');
  await page.fill('#end-number','103');
  await page.click('#restart');
  await expect(progress).toContainText('No.97 · 01 / 7');
  await page.click('[data-book=expressions]');
  await range.selectOption('101');
  await expect(progress).toContainText('No.101 · 01 / 100');
  await range.selectOption('601');
  await expect(progress).toContainText('No.601 · 01 / 100');
  await range.selectOption('901');
  await expect(progress).toContainText('No.901 · 01 / 100');
  await page.click('[data-book=ex]');
  await expect(range).toHaveValue('manual');
  await expect(progress).toContainText('No.97 · 01 / 7');
});

test('reading visibility persists without changing the word store', async ({page}) => {
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const before = await saved(page);
  const reading = page.locator('[data-book=reading]');
  await reading.click();
  await page.click('[data-panel=settings]');
  await page.uncheck('#show-reading');
  await expect(reading).toBeHidden();
  await expect(page.locator('[data-book=ex]')).toHaveAttribute('aria-pressed','true');
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await expect(reading).toBeHidden();
  await page.click('[data-panel=settings]');
  await page.check('#show-reading');
  await expect(reading).toBeVisible();
  expect(await saved(page)).toEqual(before);
});

test('personal reading form aligns three labeled inputs and accepts an optional source', async ({page}) => {
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.click('[data-book=reading]');
  await page.click('[data-panel=history]');
  await page.click('#personal-reading-add summary');
  const form = page.locator('#personal-reading-form');
  await expect(form.locator('label')).toHaveText(['英単語','日本語訳','出典（任意）']);
  for (const [width, word, source] of [[360,'test phrase one','第23段落'],[393,'test phrase two','']]) {
    await page.setViewportSize({width,height:800});
    const rows = await form.locator('label').evaluateAll(labels => labels.map(label => {
      const a = label.getBoundingClientRect(), b = label.control.getBoundingClientRect();
      return { x: b.left, aligned: a.right <= b.left && a.top >= b.top && a.bottom <= b.bottom && b.right <= innerWidth };
    }));
    expect(rows.every(row => row.aligned && row.x === rows[0].x)).toBe(true);
    await form.getByLabel('英単語').fill(word);
    await form.getByLabel('日本語訳').fill('テスト');
    await form.getByLabel('出典（任意）').fill(source);
    await form.getByRole('button').click();
    await expect(form.getByLabel('英単語')).toHaveValue('');
  }
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const entries = (await saved(page)).words.filter(w=>w.localReading);
  expect(entries.map(w=>w.localReading.source)).toEqual(['第23段落','']);
});

test('expression selector remembers the last book offline and isolates ranges and records',async({page,context})=>{
  await page.setViewportSize({width:360,height:800});
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const material = page.locator('#material');
  await expect(page.locator('.books button')).toHaveText(['単語帳', '熟語帳', '長文']);
  await expect(material).toBeHidden();
  await page.click('[data-book=expressions]');
  await page.selectOption('#study-range','201');
  await material.selectOption('sokujuku');
  await expect(page.locator('#front')).toHaveText('be late for ～');
  await expect(page.locator('#word-count')).toHaveText('1,084');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.click('#card-pin');
  await page.click('#card');
  await page.click('#wrong');
  await expect(page.locator('#front')).toHaveText('once in a while');
  await material.selectOption('expressions');
  await expect(page.locator('#study-range')).toHaveValue('201');
  await expect(page.locator('#wrong-count')).toHaveText('0');
  await material.selectOption('sokujuku');
  await expect(page.locator('#front')).toHaveText('once in a while');
  await page.selectOption('#study-range','1001');
  await expect(page.locator('#progress')).toContainText('No.1001 · 01 / 84');
  await page.click('[data-panel=review]');
  await expect(page.locator('[data-source=sokujuku] [data-bucket=weak] .bucket-count')).toHaveText('1');
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.click('[data-book=expressions]');
  await expect(material).toHaveValue('sokujuku');
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
});

test('EX vocabulary skips printed 1681–2016 and 熟語帳 retains those entries offline',async({page,context})=>{
  await page.goto('./');
  await expect(page.locator('#word-count')).toHaveText('2,075');
  await page.fill('#start-number','1681');
  await page.click('#restart');
  await expect(page.locator('#front')).toHaveText('species');
  await expect(page.locator('#card-source')).toContainText('教材No.2017');
  await page.getByRole('button',{name:'熟語帳',exact:true}).click();
  await page.selectOption('#material','exPhrases');
  await expect(page.locator('#word-count')).toHaveText('336');
  await expect(page.locator('#front')).toHaveText('fall back on ～');
  await expect(page.locator('#card-source')).toContainText('教材No.1681');
  await page.click('#card-pin');
  await page.click('#card');
  await page.click('#wrong');
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await page.fill('#start-number','336');
  await page.click('#restart');
  await expect(page.locator('#front')).toHaveText('pitch in');
  await page.click('[data-panel=review]');
  await expect(page.locator('[data-source=exPhrases] [data-bucket=weak] .bucket-count')).toHaveText('1');
  await page.click('[data-book=ex]');
  await expect(page.locator('#wrong-count')).toHaveText('0');
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#front')).toHaveText('vulnerable');
  await page.click('[data-book=expressions]');
  await expect(page.locator('#material')).toHaveValue('exPhrases');
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#wrong-count')).toHaveText('1');
});

test('単語帳 remembers Target 1900 offline separately from 熟語帳',async({page,context})=>{
  await page.setViewportSize({width:360,height:800});
  await page.goto('./');
  await expect(page.locator('#front')).toHaveText('vulnerable');
  const picker = page.locator('#word-material');
  await page.selectOption('#study-range','201');
  await picker.selectOption('target1900');
  await expect(page.locator('#word-count')).toHaveText('1,899');
  await expect(page.locator('#front')).toHaveText('create');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.click('#card-pin');
  await page.click('#card');
  await page.click('#wrong');
  await expect(page.locator('#front')).toHaveText('increase');
  await picker.selectOption('ex');
  await expect(page.locator('#study-range')).toHaveValue('201');
  await expect(page.locator('#wrong-count')).toHaveText('0');
  await picker.selectOption('target1900');
  await page.click('[data-book=expressions]');
  await expect(picker).toBeHidden();
  await page.selectOption('#material','sokujuku');
  await page.click('[data-book=ex]');
  await expect(page.locator('#front')).toHaveText('increase');
  await page.selectOption('#study-range','1801');
  await expect(page.locator('#progress')).toContainText('No.1801 · 01 / 99');
  await page.fill('#start-number','1899');
  await page.click('#restart');
  await expect(page.locator('#front')).toHaveText('mortal');
  await page.click('[data-panel=review]');
  await expect(page.locator('[data-source=target1900] [data-bucket=weak] .bucket-count')).toHaveText('1');
  await expect(page.locator('#offline-status')).toContainText('準備ができました');
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#front')).toHaveText('create');
  await expect(page.locator('#wrong-count')).toHaveText('1');
  await expect(page.locator('#card-pin')).toHaveAttribute('aria-pressed','true');
  await page.click('[data-book=expressions]');
  await expect(page.locator('#material')).toHaveValue('sokujuku');
});
