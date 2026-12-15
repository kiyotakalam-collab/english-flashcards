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

test('Replacement expressions retain supplied order and track answers independently of shared vocabulary', () => {
  const base = splitHistory(createState([{id:'a piece of ～',word:'a piece of ～',meaning:'維持する',sources:'ex|reading'}]));
  const view = studyView(base, 'expressions');
  assert.equal(view.words.length, 1000);
  assert.equal(view.ids.size, 1000);
  assert.equal(new Set(view.words.map(w=>w.word)).size, 1000);
  assert.ok(view.words.every(w => w.word && w.meaning && !w.examples));
  assert.equal(view.words[674].word, 'come close/near to doing');
  assert.equal(view.words[675].word, 'with a view to doing');
  assert.equal(view.words.at(-1).word, 'to date');
  view.words.forEach((entry, i) => assert.equal(entry.id, 'expr1:' + (i + 1)));
  const firstId = view.words[0].id;
  const pinned = setPinned(base, 'expressions', firstId, true);
  const graded = recordAnswer(pinned, firstId, false, first, 'expressions');
  assert.deepEqual(graded.words, base.words);
  assert.deepEqual(graded.records, []);
  assert.deepEqual(graded.readingRecords, []);
  assert.equal(studyView(graded,'ex').pins.size,0);
  assert.equal(createListeningDeck(studyView(graded,'expressions'),{source:'expressions',mode:'missed'})[0].word,'a piece of ～');
  const restored = restoreBackup(base, JSON.parse(JSON.stringify(graded)));
  assert.deepEqual(restoreBackup(restored,graded),graded);
  assert.deepEqual(upsertWords(restored,base.words).state.expressions,graded.expressions);
  assert.throws(()=>setPinned(graded,'expressions','a piece of ～',true));
  assert.throws(()=>recordAnswer(graded,firstId,true,later,'ex'));
});

test('retired PHaVE and PHRASE records survive restore without affecting the replacement', () => {
  const base = splitHistory(old);
  const backup = structuredClone(base);
  for (const [source,id] of [['phave','phave:240069'],['idioms','phrase:239549']]) {
    backup[source] = { records:[{...base.records[0],wordId:id}], pins:[id] };
  }
  const learned = restoreBackup(base,backup);
  const view = studyView(learned,'expressions');
  assert.equal(view.records.length,0);
  assert.equal(view.pins.size,0);
  const id = view.words[0].id;
  const next = recordAnswer(setPinned(learned,'expressions',id,true),id,false,later,'expressions');
  for (const key of ['phave','idioms','records','readingRecords']) assert.deepEqual(next[key],backup[key]);
  assert.throws(()=>recordAnswer(next,'phrase:239549',true,later,'expressions'));
  assert.throws(()=>setPinned(next,'expressions','phave:240069',true));
  assert.deepEqual(restoreBackup(restoreBackup(base,next),next),next);
  assert.deepEqual(restoreBackup(next,learned),next);
});

test('listening retains new list order across the old boundary', () => {
  let state = splitHistory(createState(words));
  const ids = studyView(state,'expressions').slots.slice(149,151).map(w=>w.id);
  for (const id of ids) state = recordAnswer(setPinned(state,'expressions',id,true),id,false,first,'expressions');
  const view = studyView(validateState(state),'expressions');
  assert.deepEqual(view.pins,new Set(ids));
  assert.deepEqual(createListeningDeck(view,{source:'expressions',start:150,end:151,mode:'missed'}).map(w=>w.word),['in other words','in public']);
});

test('identical headwords in the two expression books have independent pins and review histories', () => {
  const base = splitHistory(createState(words));
  const target = studyView(base,'expressions').slots[74];
  const speed = studyView(base,'sokujuku');
  assert.equal(speed.ids.size,1084);
  assert.equal(speed.slots.at(-1).word,'on ～');
  const other = speed.slots[18];
  assert.equal(other.word,target.word);
  const before = recordAnswer(base,target.id,true,first,'expressions');
  const next = recordAnswer(setPinned(before,'sokujuku',other.id,true),other.id,false,later,'sokujuku');
  assert.deepEqual(next.expressions,before.expressions);
  assert.deepEqual(next.expressions.pins,[]);
  assert.throws(()=>recordAnswer(next,target.id,true,later,'sokujuku'));
  assert.deepEqual(createListeningDeck(studyView(next,'sokujuku'),{source:'sokujuku',mode:'missed'}).map(w=>w.number),[19]);
  assert.deepEqual(restoreBackup(restoreBackup(base,next),next),next);
});

test('EX phrase section reuses existing answers and pins without leaking into vocabulary or reading', () => {
  const entries = [2017,2016,1681,1680].map((n,i)=>({...words[i],range:'EX:'+n,sources:'ex|reading'}));
  const base = splitHistory(createState(entries));
  const learned = recordAnswer(setPinned(base,'ex','2',true),'2',false,first,'ex');
  const phrases = studyView(learned,'exPhrases');
  assert.deepEqual(phrases.slots.map(w=>w.id),['2','1']);
  assert.deepEqual(phrases.records,learned.records);
  assert.deepEqual([...phrases.pins],['2']);
  const vocab = studyView(learned,'ex');
  assert.deepEqual(vocab.slots.map(w=>w.id),['3','0']);
  assert.equal(vocab.pins.size,0);
  assert.equal(vocab.records.length,0);
  assert.deepEqual(createListeningDeck(phrases,{source:'exPhrases'}).map(w=>w.id),['2','1']);
  const next = recordAnswer(setPinned(learned,'exPhrases','1',true),'2',true,later,'exPhrases');
  assert.equal(next.records[0].wrongCount,1);
  assert.equal(next.records[0].correctCount,1);
  assert.deepEqual(next.readingRecords,[]);
  assert.deepEqual(next.pins.ex,['2','1']);
  assert.throws(()=>recordAnswer(next,'0',true,later,'exPhrases'));
  const synced = upsertWords(next,[{...entries[2],range:''}]).state;
  assert.deepEqual(studyView(synced,'exPhrases').records,next.records);
  assert.deepEqual(restoreBackup(restoreBackup(base,next),next),next);
});

test('Target 1900 keeps its supplied order and independent progress for an EX headword', () => {
  const base = splitHistory(createState([{id:'vulnerable',word:'vulnerable',meaning:'弱い',sources:'ex'}]));
  const target = studyView(base,'target1900');
  assert.equal(target.ids.size,1899);
  const same = target.slots[994];
  assert.equal(same.word,'vulnerable');
  const learned = recordAnswer(setPinned(base,'target1900',same.id,true),same.id,false,first,'target1900');
  const next = recordAnswer(learned,'vulnerable',true,later,'ex');
  assert.deepEqual(next.target1900,learned.target1900);
  assert.equal(next.records[0].wrongCount,0);
  assert.equal(studyView(next,'ex').pins.size,0);
  assert.deepEqual(createListeningDeck(studyView(next,'target1900'),{source:'target1900',mode:'missed'}).map(w=>w.number),[995]);
  assert.deepEqual(restoreBackup(restoreBackup(base,next),next),next);
  assert.deepEqual(upsertWords(next,base.words).state.target1900,learned.target1900);
});
