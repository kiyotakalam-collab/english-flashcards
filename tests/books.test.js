import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATE_KEY, setPinned, createState, initializeState, isUnlearned, parseFeed, recordAnswer,
  restoreBackup, splitHistory, studyView, upsertWords, validateState } from '../core.js';
import { classifyWord, isReviewDue } from '../repetition.js';
import { createListeningDeck } from '../listening.js';

const words = ['ex|reading', 'ex', 'reading', ''].map((sources, i) => ({
  id: String(i), word: 'word' + i, meaning: '訳', sources, ...(i ? {} : { added_at: '2026-10-01' })
}));
const first = '2026-12-01T01:00:00Z';
const later = '2026-12-02T02:00:00Z';
const old = words.reduce((state, word) => recordAnswer(state, word.id, false, first), createState(words));
old.legacyMigrated = true;

test('v2 migration archives every event and seeds only the original memberships once', () => {
  const entries = new Map([[STATE_KEY, JSON.stringify(old)]]);
  const storage = { getItem: k => entries.get(k), setItem: (k, v) => entries.set(k, v) };
  const state = initializeState(storage, words);
  assert.deepEqual(state.words, old.words);
  assert.deepEqual(state.commonRecords, old.records);
  assert.deepEqual(state.records, old.records.slice(0, 2));
  assert.deepEqual(state.readingRecords, [old.records[0], old.records[2]]);
  assert.deepEqual(initializeState(storage, words), state);
  const ex = recordAnswer(state, '0', false, later, 'ex');
  assert.deepEqual(ex.readingRecords, state.readingRecords);
  const reading = recordAnswer(ex, '0', true, later, 'reading');
  assert.deepEqual(reading.records, ex.records);
  assert.equal(reading.readingRecords[0].wrongCount, 1);
  assert.equal(recordAnswer(reading, '0', true).records[0].wrongCount, 2);
  assert.deepEqual(reading.commonRecords, old.records);
  for (const backup of [old, reading, JSON.parse(JSON.stringify(reading))]) {
    assert.deepEqual(restoreBackup(reading, backup), reading);
  }
  const fresh = splitHistory(createState(words));
  assert.deepEqual(restoreBackup(fresh, reading).readingRecords, reading.readingRecords);
  assert.deepEqual(restoreBackup(fresh, old).records, state.records);
  assert.throws(() => validateState({ ...reading, readingRecords: null }));
});

test('registration changes retain hidden records without propagating answers, dates or schedules', () => {
  let state = splitHistory(createState(words));
  state = recordAnswer(state, '1', false, first, 'ex');
  const original = state.records;
  function sync(sources) {
    const feed = parseFeed(JSON.stringify([{ ...words[1], sources }]));
    state = upsertWords(state, feed, later).state;
    assert.equal(state.words[1].added_at, undefined);
    assert.deepEqual(state.records, original);
  }
  sync('ex|reading'); sync('ex|reading');
  const reading = studyView(state, 'reading');
  assert.ok(isUnlearned(reading.records[0]));
  assert.equal(classifyWord(reading.records[0], later), 'new');
  assert.equal(isReviewDue(original[0], later), true);
  assert.equal(createListeningDeck(reading, { mode: 'unlearned', start: 2, end: 2 })[0].id, '1');
  state = recordAnswer(state, '1', true, later, 'reading');
  const learned = state.readingRecords;
  sync('reading');
  assert.throws(() => recordAnswer(state, '1', false, later, 'ex'));
  sync(''); sync(undefined);
  assert.equal(state.words[1].sources, '');
  sync('ex|reading');
  assert.deepEqual(state.readingRecords, learned);
  assert.equal(state.words.length, words.length);
});

test('EX positions include repeats, preserve reading order and append unnumbered extras', () => {
  const data = ['EX:2,4', '', 'EX:3', 'EX:1'].map((range, i) => ({ ...words[i], range, sources: 'ex|reading' }));
  const base = splitHistory(createState(data.map(word => ({ ...word, range: '' }))));
  const learned = recordAnswer(base, '0', false, first, 'reading');
  const state = upsertWords(learned, data).state;
  const view = studyView(state, 'ex');
  assert.deepEqual(view.slots.map(w => w.id), ['3','0','2','0','1']);
  assert.deepEqual(view.numbers.get('0'), [2, 4]);
  assert.equal(view.words.length, 4);
  assert.deepEqual(studyView(state,'reading').slots.map(w => w.id), ['0','1','2','3']);
  assert.deepEqual(state.readingRecords, learned.readingRecords);
  assert.deepEqual(createListeningDeck(view, {source:'ex', start:3, end:4}).map(w=>w.id), ['2','0']);
  assert.deepEqual(studyView(restoreBackup(base,state),'ex').slots, view.slots);
});

test('pins are per book, independent of learning and merge by ID on restore', () => {
  const base = splitHistory(old);
  const pinned = setPinned(base, 'ex', '0', true);
  assert.deepEqual(pinned.records, base.records);
  assert.deepEqual(pinned.readingRecords, base.readingRecords);
  assert.ok(studyView(pinned, 'ex').pins.has('0'));
  assert.equal(studyView(pinned, 'reading').pins.size, 0);
  const synced = upsertWords(pinned, [{ ...words[0], meaning: '修正' }]).state;
  const local = setPinned(base, 'reading', '0', true);
  const merged = restoreBackup(restoreBackup(local, synced), synced);
  assert.deepEqual(merged.pins, { ex:['0'], reading:['0'] });
  assert.deepEqual(setPinned(merged, 'ex', '0', false).pins, { ex:[], reading:['0'] });
  assert.throws(() => validateState({ ...merged, pins:{ ex:['missing'], reading:[] } }));
});

test('v3 grading keeps vocabulary and unaffected rows reusable without mutating saved history', () => {
  const base = splitHistory(old);
  const before = structuredClone(base);
  const next = recordAnswer(base, '0', true, later, 'ex');
  assert.equal(next.words, base.words);
  assert.equal(next.readingRecords, base.readingRecords);
  assert.equal(next.commonRecords, base.commonRecords);
  assert.equal(next.records[1], base.records[1]);
  assert.notEqual(next.records[0], base.records[0]);
  assert.deepEqual(base, before);
});

test('PHaVE pairs retain CSV order and track answers independently of shared vocabulary', () => {
  const base = splitHistory(createState([{id:'hold out',word:'hold out',meaning:'維持する',sources:'ex|reading'}]));
  const view = studyView(base, 'phave');
  assert.equal(view.words.length, 150);
  assert.equal(view.ids.size, 150);
  const pairs = view.words.flatMap(w => w.examples);
  assert.equal(pairs.length, 152);
  assert.ok(pairs.every(([en,ja]) => en.trim() && ja.trim()));
  assert.equal(view.words.at(-1).word, 'pass on');
  const firstId = view.words[0].id;
  const pinned = setPinned(base, 'phave', firstId, true);
  const graded = recordAnswer(pinned, firstId, false, first, 'phave');
  assert.deepEqual(graded.words, base.words);
  assert.deepEqual(graded.records, []);
  assert.deepEqual(graded.readingRecords, []);
  assert.equal(studyView(graded,'ex').pins.size,0);
  assert.equal(createListeningDeck(studyView(graded,'phave'),{source:'phave',mode:'missed'})[0].word,'hold out');
  const restored = restoreBackup(base, JSON.parse(JSON.stringify(graded)));
  assert.deepEqual(restoreBackup(restored,graded),graded);
  assert.deepEqual(upsertWords(restored,base.words).state.phave,graded.phave);
  assert.throws(()=>setPinned(graded,'phave','hold out',true));
  assert.throws(()=>recordAnswer(graded,firstId,true,later,'ex'));
});

test('PHRASE keeps 447 unique entries after PHaVE exclusion, with separate progress', () => {
  const base = splitHistory(old);
  const verbs = studyView(base, 'phave'), idioms = studyView(base, 'idioms');
  const normalize = w => w.word.trim().toLowerCase().replace(/\s+/g,' ');
  assert.equal(new Set([...verbs.words, ...idioms.words].map(normalize)).size, 597);
  assert.equal(idioms.ids.size, 447);
  assert.equal(idioms.slots.length, 447);
  assert.equal(idioms.slots[0].word, 'used to');
  assert.equal(idioms.slots.at(-1).word, 'get to');
  assert.ok(idioms.words.every(w => w.meaning && w.examples.length === 1 && w.examples[0].every(Boolean)));
  const learned = recordAnswer(base, verbs.words[0].id, true, first, 'phave');
  const id = idioms.words[0].id;
  const next = recordAnswer(setPinned(learned, 'idioms', id, true), id, false, later, 'idioms');
  assert.deepEqual(next.phave, learned.phave);
  assert.deepEqual(next.records, learned.records);
  assert.deepEqual(next.readingRecords, learned.readingRecords);
  assert.throws(() => recordAnswer(next,id,true,later,'phave'));
  assert.equal(createListeningDeck(studyView(next,'idioms'),{source:'idioms',mode:'missed'})[0].word,'used to');
  assert.deepEqual(restoreBackup(restoreBackup(base,next),next),next);
  assert.deepEqual(restoreBackup(next,learned),next);
});

test('combined view retains both original stores and plays across the boundary', () => {
  let state = splitHistory(createState(words));
  const verb = studyView(state,'phave').words[149].id;
  const idiom = studyView(state,'idioms').words[0].id;
  state = recordAnswer(setPinned(state,'phave',verb,true),verb,false,first,'phave');
  const prior = state.phave;
  state = recordAnswer(setPinned(state,'expressions',idiom,true),idiom,false,first,'expressions');
  assert.deepEqual(state.phave,prior);
  assert.equal(state.idioms.records[0].wordId,idiom);
  assert.equal(state.expressions,undefined);
  const view = studyView(validateState(state),'expressions');
  assert.deepEqual(view.pins,new Set([verb,idiom]));
  assert.deepEqual(createListeningDeck(view,{source:'expressions',start:150,end:151,mode:'missed'}).map(w=>w.id),[verb,idiom]);
});
