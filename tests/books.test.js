import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATE_KEY, createState, initializeState, isUnlearned, parseFeed, recordAnswer,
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
