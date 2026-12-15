import { target1900 } from './target1900.js';
import { sokujuku } from './sokujuku.js';
import { expressions, retiredIds } from './expressions.js';
import { normalizeSchedule, scheduleAnswer, tokyoDateKey } from './repetition.js';

// Bundled books use their own fixed IDs and never participate in Sheets sync.
const bundled = new Map([['expressions', expressions], ['sokujuku', sokujuku], ['target1900', target1900]]);
const bundledIds = new Map([...Object.entries(retiredIds), ...Array.from(bundled, ([key, rows]) => [key, new Set(rows.map(w => w.id))])]);
export const isBundled = source => bundled.has(source);

export const STATE_KEY = 'ex_flashcards_pwa_v2';
export const LEGACY_KEY = 'study_flashcards_mistakes_v1';
/**
 * Randomize a quiz without changing the stable vocabulary order or learning records.
 * Fisher-Yates selects each permutation with equal probability (assuming uniform rng).
 */
export function shuffleDeck(ids, rng = Math.random) {
  const shuffled = [...ids];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

export const normalizeWord = word => word.trim().toLowerCase().replaceAll('ß', 'ss').replaceAll('ς', 'σ');
const clone = value => structuredClone(value);
const SOURCE_ORDER = ['ex', 'reading'];
/** Source tags are additive. Empty/missing tags mean unclassified, not deletion. */
export function normalizeSources(value) {
  if (value == null || value === '') return '';
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split('|') : null;
  if (!parts) throw new Error('sources は ex、reading、ex|reading、または空欄を指定してください。');
  const tags = new Set(parts.map(part => {
    if (typeof part !== 'string') throw new Error('sources に不正な値があります。');
    return part.trim().toLowerCase();
  }).filter(Boolean));
  if ([...tags].some(tag => !SOURCE_ORDER.includes(tag))) throw new Error('sources に未対応の登録元があります。');
  return SOURCE_ORDER.filter(tag => tags.has(tag)).join('|');
}
export function mergeSources(...values) {
  return normalizeSources(values.flatMap(value => normalizeSources(value).split('|')).filter(Boolean));
}
// EX edition 2 has a contiguous idiom section. Keep the master source and IDs
// unchanged so old answers, schedules, pins and backups need no migration.
export const isMaterial = source => source === 'exPhrases' || isBundled(source);
function isExPhrase(word) {
  const n = Number(/^EX:(\d+)$/.exec(word.range)?.[1]);
  return n >= 1681 && n <= 2016;
}
export function matchesSource(word, source) {
  if (source === 'exPhrases') return isExPhrase(word) && matchesSource(word, 'ex');
  if (isBundled(source) || isBundled(word.sources)) return source === word.sources || source === 'all';
  return source === 'all' || (SOURCE_ORDER.includes(source) && normalizeSources(word.sources).split('|').includes(source));
}
const required = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} が空、または文字列ではありません。`);
  return value.trim();
};
const count = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('学習回数は0以上の整数にしてください。');
  return value;
};
function activeValue(value) {
  if (value === undefined || value === '') return true;
  if (value === true || String(value).trim().toLowerCase() === 'true') return true;
  if (value === false || String(value).trim().toLowerCase() === 'false') return false;
  throw new Error('active は TRUE または FALSE にしてください。');
}
function addedAt(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('追加日が不正です。');
  if (!value.trim()) return undefined;
  const text = value.trim(), day = text.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day + 'T00:00:00Z')) ||
      new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) !== day ||
      (text.length !== 10 && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(text))) throw new Error('追加日は日付またはタイムゾーン付き日時にしてください。');
  const date = new Date(text.length === 10 ? text + 'T00:00:00+09:00' : text);
  if (!Number.isFinite(date.getTime())) throw new Error('追加日が不正です。');
  return date.toISOString();
}
export function isAddedToday(word, now = new Date()) {
  if (!word?.added_at) return false;
  try { return tokyoDateKey(word.added_at) === tokyoDateKey(now); } catch { return false; }
}
/** Explicit user annotation for historical rows whose addition day was never saved. */
export function markAddedToday(state, ids, now = new Date().toISOString()) {
  const targets = new Set(ids), known = new Set(state.words.map(word => word.id));
  if (!targets.size || [...targets].some(id => !known.has(id))) throw new Error('追加日を指定する単語が見つかりません。');
  const date = addedAt(now instanceof Date ? now.toISOString() : now);
  if (!date) throw new Error('追加日が不正です。');
  const next = clone(state);
  next.words = next.words.map(word => targets.has(word.id) && !word.added_at ? { ...word, added_at: date } : word);
  return next;
}
export function validateWords(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 50000) throw new Error('単語データは1〜50,000件の配列が必要です。');
  const ids = new Map(), names = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('単語データの形式が不正です。');
    const word = {
      id: required(row.id, 'id'), word: required(row.word, 'word'), meaning: required(row.meaning, 'meaning'),
      range: String(row.range ?? '').trim(), active: activeValue(row.active), updated_at: String(row.updated_at ?? '').trim(), sources: normalizeSources(row.sources)
    };
    if (row.localReading != null) {
      word.localReading = { meaning: required(row.localReading.meaning, 'localReading.meaning'), source: String(row.localReading.source ?? '').trim() };
      const localDate = addedAt(row.localReading.added_at);
      if (localDate) word.localReading.added_at = localDate;
      word.sources = mergeSources(word.sources, 'reading');
    }
    const date = addedAt(row.added_at);
    if (date) word.added_at = date;
    const previous = ids.get(word.id), normalized = normalizeWord(word.word);
    if (previous && JSON.stringify(previous) !== JSON.stringify(word)) throw new Error(`id が重複しています: ${word.id}`);
    if (names.has(normalized) && names.get(normalized) !== word.id) throw new Error(`同じ単語に異なるidがあります: ${word.word}`);
    ids.set(word.id, word); names.set(normalized, word.id);
  }
  return [...ids.values()];
}

// RFC 4180: quoted commas, doubled quotes, CRLF and quoted line breaks.
export function parseCSV(text) {
  const rows = []; let row = [], cell = '', quoted = false, closed = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === '"') {
      if (cell || closed) throw new Error('CSVの引用符が不正です。');
      quoted = true;
    } else if (char === ',' || char === '\n' || char === '\r') {
      row.push(cell); cell = ''; closed = false;
      if (char !== ',') {
        if (row.some(value => value.trim())) rows.push(row);
        row = [];
        if (char === '\r' && text[i + 1] === '\n') i++;
      }
    } else {
      if (closed) throw new Error('CSVの引用符の後に不正な文字があります。');
      cell += char;
    }
  }
  if (quoted) throw new Error('CSVの引用符が閉じていません。');
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  const headers = rows.shift()?.map(value => value.trim());
  if (!headers || !['id', 'word', 'meaning'].every(name => headers.includes(name)) || new Set(headers).size !== headers.length) {
    throw new Error('CSVの先頭行に id,word,meaning が必要です。Sheetsの編集URLではなく公開CSV URLを設定してください。');
  }
  return rows.map(cells => {
    if (cells.length !== headers.length) throw new Error('CSVの列数が一致しません。');
    return Object.fromEntries(headers.map((name, index) => [name, cells[index]]));
  });
}
export function parseFeed(text) {
  const source = text.trim();
  if (!source || source.startsWith('<')) throw new Error('公開データを取得できません。公開範囲とCSV / JSON URLを確認してください。');
  const data = source.startsWith('[') || source.startsWith('{') ? JSON.parse(source) : parseCSV(source);
  const rows = Array.isArray(data) ? data : data.words;
  const words = validateWords(rows);
  // A legacy feed without the column carries no membership update.
  const explicit = new Set(rows.filter(row => Object.hasOwn(row, 'sources')).map(row => row.id.trim()));
  for (const word of words) if (!explicit.has(word.id)) word.sourcesProvided = false;
  return words;
}

export function emptyRecord(id) {
  return { wordId: id, correctCount: 0, wrongCount: 0, lastReviewedAt: null, lastResult: null, ...normalizeSchedule(), answerHistory: [] };
}
/** A zero-count placeholder is still new; legacy counts and answer metadata are history. */
export function isUnlearned(record) {
  return !record || !(record.correctCount > 0 || record.wrongCount > 0 ||
    record.lastReviewedAt || record.lastResult || record.answerHistory?.length);
}
function validateAnswerHistory(history = []) {
  if (!Array.isArray(history)) throw new Error('解答履歴が不正です。');
  const seen = new Set();
  return history.map(event => {
    const id = required(event?.id, 'answer id');
    if (seen.has(id) || !['correct', 'wrong'].includes(event.result) ||
        typeof event.reviewedAt !== 'string' || !Number.isFinite(Date.parse(event.reviewedAt))) throw new Error('解答履歴が不正です。');
    seen.add(id);
    return { id, reviewedAt: event.reviewedAt, result: event.result };
  }).sort((a, b) => Date.parse(a.reviewedAt) - Date.parse(b.reviewedAt) || a.id.localeCompare(b.id));
}
function validateRecord(record) {
  const wordId = required(record?.wordId, 'wordId');
  if (record.lastResult !== null && !['correct', 'wrong'].includes(record.lastResult)) throw new Error('lastResult が不正です。');
  if (record.lastReviewedAt !== null && (typeof record.lastReviewedAt !== 'string' || !Number.isFinite(Date.parse(record.lastReviewedAt)))) throw new Error('学習日時が不正です。');
  return { wordId, correctCount: count(record.correctCount), wrongCount: count(record.wrongCount), lastReviewedAt: record.lastReviewedAt, lastResult: record.lastResult, ...normalizeSchedule(record), answerHistory: validateAnswerHistory(record.answerHistory) };
}
export function createState(initialWords) {
  return {
    schemaVersion: 2, words: validateWords(initialWords), records: [], legacyMigrated: false,
    settings: { feedUrl: '', lastSyncAt: null, lastSyncError: '', lastAdded: 0, pendingDeactivations: [] }
  };
}
export function validateState(data) {
  if (![2, 3].includes(data?.schemaVersion) || !Array.isArray(data.records) || !data.settings || typeof data.settings.feedUrl !== 'string') throw new Error('対応していないバックアップ形式です。');
  const words = validateWords(data.words), ids = new Set(words.map(word => word.id));
  function checked(rows, allowed = ids) {
    if (!Array.isArray(rows)) throw new Error('学習記録がありません。');
    const records = rows.map(validateRecord);
    if (new Set(records.map(row => row.wordId)).size !== records.length || records.some(row => !allowed.has(row.wordId))) throw new Error('学習記録のidが不正です。');
    return records;
  }
  if (data.pins !== undefined && !SOURCE_ORDER.every(source =>
    Array.isArray(data.pins?.[source]) && data.pins[source].every(id => ids.has(id)))) {
    throw Error('付箋のデータが不正です。');
  }
  const progress = {};
  for (const [source, allowed] of bundledIds) {
    const book = data[source];
    if (book === undefined) continue;
    if (!Array.isArray(book?.pins) || !book.pins.every(id => allowed.has(id))) {
      throw Error('単語帳の付箋データが不正です。');
    }
    progress[source] = { records: checked(book.records, allowed), pins: [...new Set(book.pins)] };
  }
  const split = data.schemaVersion === 3 ? {
    readingRecords: checked(data.readingRecords), commonRecords: checked(data.commonRecords)
  } : {};
  return { ...clone(data), words, records: checked(data.records), ...split, ...progress, settings: {
    feedUrl: data.settings.feedUrl,
    lastSyncAt: data.settings.lastSyncAt || null, lastSyncError: String(data.settings.lastSyncError || ''),
    lastAdded: Number(data.settings.lastAdded) || 0,
    pendingDeactivations: Array.isArray(data.settings.pendingDeactivations) ? data.settings.pendingDeactivations.filter(id => ids.has(id)) : []
  } };
}
// v3 keeps records for EX, with independent reading and archived v2 rows.
export function splitHistory(state) {
  if (state.schemaVersion === 3) return state;
  const words = new Map(state.words.map(word => [word.id, word]));
  const forSource = source => clone(state.records.filter(row => matchesSource(words.get(row.wordId), source)));
  return { ...state, schemaVersion: 3, commonRecords: clone(state.records),
    records: forSource('ex'), readingRecords: forSource('reading') };
}

// Each printed position points to the same master object, even for repeated entries.
export function bookOrder(words, source) {
  if (source !== 'ex' && source !== 'exPhrases') return words;
  const numbered = [], extras = [];
  for (const word of words) {
    const match = /^EX:([1-9]\d{0,5}(?:,[1-9]\d{0,5})*)$/.exec(word.range);
    if (!match) extras.push(word);
    else for (const n of new Set(match[1].split(','))) numbered.push({ word, n: Number(n) });
  }
  return numbered.sort((a, b) => a.n - b.n).map(entry => entry.word).concat(extras);
}

export function bookProgress(state, source) {
  if (isBundled(source)) return state[source] || { records: [], pins: [] };
  return { records: source === 'reading' ? state.readingRecords : state.records, pins: state.pins?.[source === 'exPhrases' ? 'ex' : source] };
}

function storageSource(state, source, id) {
  if (source !== 'exPhrases') return source;
  if (!state.words.some(w => w.id === id && matchesSource(w, source))) throw Error('この熟語は現在の学習対象ではありません。');
  return 'ex';
}

export function setPinned(state, source, id, enabled) {
  source = storageSource(state, source, id);
  if (isBundled(source)) {
    if (!bundledIds.get(source).has(id)) throw Error('単語が見つかりません。');
    const progress = bookProgress(state, source);
    const pins = new Set(progress.pins);
    if (enabled) pins.add(id);
    else pins.delete(id);
    return { ...state, [source]: { ...progress, pins: [...pins] } };
  }
  if (!SOURCE_ORDER.includes(source) || !state.words.some(word => word.id === id && matchesSource(word, source))) {
    throw Error('この単語は現在の単語帳にありません。');
  }
  const pins = state.pins || { ex: [], reading: [] };
  const selected = new Set(pins[source]);
  if (enabled) selected.add(id);
  else selected.delete(id);
  return { ...state, pins: { ...pins, [source]: [...selected] } };
}

export function studyView(state, source) {
  let words = bundled.get(source) ?? state.words.filter(word =>
    matchesSource(word, source) && (source !== 'ex' || !isExPhrase(word)));
  if (source === 'reading') words = words.map(word => word.localReading ? { ...word, meaning: word.localReading.meaning, added_at: word.localReading.added_at || word.added_at } : word);
  const ids = new Set(words.map(word => word.id));
  const { records, pins } = bookProgress(state, source);
  const slots = bookOrder(words.filter(word => word.active), source);
  const numbers = new Map();
  slots.forEach((word, i) => {
    if (!numbers.has(word.id)) numbers.set(word.id, []);
    numbers.get(word.id).push(i + 1);
  });
  return { source, words, slots, numbers, ids, pins: new Set(pins?.filter(id => ids.has(id))), records: records.filter(row => ids.has(row.wordId)), settings: state.settings };
}

export function recordAnswer(state, id, correct, now = new Date().toISOString(), source = 'ex') {
  source = storageSource(state, source, id);
  const eligible = isBundled(source) ? bundledIds.get(source).has(id) : state.words.some(word => word.id === id && word.active &&
      (state.schemaVersion === 2 || (SOURCE_ORDER.includes(source) && matchesSource(word, source))));
  if (!eligible) throw new Error('この単語は現在の学習対象ではありません。');
  // Legacy v2 callers can still edit their returned backup in place.
  if (state.schemaVersion === 2) state = clone(state);
  // Share immutable vocabulary and unaffected rows. Only this answer changes.
  const key = source === 'reading' ? 'readingRecords' : 'records';
  const progress = bookProgress(state, source);
  const rows = progress.records.slice();
  const next = isBundled(source)
    ? { ...state, [source]: { ...progress, records: rows } }
    : { ...state, [key]: rows };
  const position = rows.findIndex(row => row.wordId === id);
  const record = position < 0 ? emptyRecord(id) : { ...rows[position] };
  rows[position < 0 ? rows.length : position] = record;
  const schedule = scheduleAnswer(record, correct, now);
  const scheduleTime = new Date(now).toISOString();
  const field = correct ? 'correctCount' : 'wrongCount';
  record[field] = count(record[field] + 1);
  Object.assign(record, schedule, { lastReviewedAt: scheduleTime, lastResult: correct ? 'correct' : 'wrong' });
  record.answerHistory = [...(record.answerHistory || [])];
  record.answerHistory.push({ id: crypto.randomUUID(), reviewedAt: scheduleTime, result: record.lastResult });
  record.answerHistory = validateAnswerHistory(record.answerHistory);
  return next;
}
// Personal entries never leave browser storage. Existing IDs and EX translations stay intact.
export function addPersonalReading(state, text, now = new Date().toISOString()) {
  if (typeof text !== 'string') throw Error('単語データを入力してください。');
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (!rows.length || rows.length > 5000) throw Error('1〜5,000行を入力してください。');
  const date = addedAt(now);
  const next = clone(state);
  const names = new Map(next.words.map(word => [normalizeWord(word.word), word]));
  const ids = new Set(next.words.map(word => word.id));
  let added = 0, skipped = 0;
  for (const [i, line] of rows.entries()) {
    const cells = line.split('\t').map(cell => cell.trim());
    if (cells.length < 2 || cells.length > 3 || !cells[0] || !cells[1]) throw Error(`${i + 1}行目：英単語と日本語訳をタブで区切ってください。`);
    const [word, meaning, source = ''] = cells;
    const key = normalizeWord(word);
    const existing = names.get(key);
    if (existing && (!existing.active || matchesSource(existing, 'reading'))) { skipped++; continue; }
    const localReading = { meaning, source, added_at: date };
    if (existing) {
      existing.sources = mergeSources(existing.sources, 'reading');
      existing.localReading = localReading;
    } else {
      let id = key;
      while (ids.has(id)) id = 'local:' + id;
      const entry = { id, word, meaning, range: '', active: true, updated_at: date, added_at: date, sources: 'reading', localReading };
      next.words.push(entry); names.set(key, entry); ids.add(id);
    }
    added++;
  }
  validateWords(next.words);
  return { state: next, added, skipped };
}
export function upsertWords(state, incoming, now = new Date().toISOString()) {
  const explicit = new Set(Array.isArray(incoming) ? incoming.filter(row =>
    row && Object.hasOwn(row, 'sources') && row.sourcesProvided !== false).map(row => String(row.id).trim()) : []);
  incoming = validateWords(incoming);
  const date = addedAt(now instanceof Date ? now.toISOString() : now);
  if (!date) throw new Error('追加日が不正です。');
  const next = clone(state), ids = new Map(next.words.map(word => [word.id, word]));
  const positions = new Map(next.words.map((word, i) => [word.id, i]));
  const names = new Map(next.words.map(word => [normalizeWord(word.word), word.id]));
  // Resolve by id only. A new id for an existing spelling is a source error,
  // never permission to detach its learning history.
  const incomingById = new Map(incoming.map(word => [word.id, word]));
  const finalWords = next.words.map(word => {
    const updated = incomingById.get(word.id);
    return updated || word;
  });
  finalWords.push(...incoming.filter(word => !ids.has(word.id)));
  validateWords(finalWords);
  let added = 0, updated = 0;
  const pending = new Set(next.settings.pendingDeactivations);
  for (const word of incoming) {
    const old = ids.get(word.id);
    if (!old && names.has(normalizeWord(word.word))) throw new Error(`既存単語のidを変更できません: ${word.word}`);
    if (old) {
      if (!word.active && old.active) pending.add(word.id);
      else pending.delete(word.id);
      const replacement = { ...word, sources: explicit.has(word.id) ? word.sources : old.sources, active: word.active ? true : old.active };
      if (old.range?.startsWith('EX:') && !word.range.startsWith('EX:')) replacement.range = old.range;
      if (old.localReading) {
        replacement.localReading = old.localReading;
        replacement.sources = mergeSources(replacement.sources, 'reading');
      }
      if (old.added_at) replacement.added_at = old.added_at;
      if (JSON.stringify(old) !== JSON.stringify(replacement)) updated++;
      next.words[positions.get(word.id)] = replacement;
    } else { next.words.push({ ...word, added_at: word.added_at || date }); added++; }
  }
  next.settings.pendingDeactivations = [...pending];
  return { state: next, added, updated };
}
export function approveDeactivations(state) {
  const next = clone(state), pending = new Set(next.settings.pendingDeactivations);
  next.words = next.words.map(word => pending.has(word.id) ? { ...word, active: false } : word);
  next.settings.pendingDeactivations = [];
  return next;
}
function mergeRecord(state, incoming) {
  const old = state.records.find(row => row.wordId === incoming.wordId);
  if (!old) { state.records.push(incoming); return; }
  const events = new Map(validateAnswerHistory(old.answerHistory).map(event => [event.id, event]));
  for (const event of validateAnswerHistory(incoming.answerHistory)) {
    const previous = events.get(event.id);
    if (previous && (Date.parse(previous.reviewedAt) !== Date.parse(event.reviewedAt) || previous.result !== event.result)) {
      throw new Error('同じ解答IDの履歴が一致しません。');
    }
    if (!previous) events.set(event.id, event);
  }
  old.answerHistory = [...events.values()].sort((a, b) => Date.parse(a.reviewedAt) - Date.parse(b.reviewedAt) || a.id.localeCompare(b.id));
  old.correctCount = Math.max(old.correctCount, incoming.correctCount);
  old.wrongCount = Math.max(old.wrongCount, incoming.wrongCount);
  // Select a whole review event, never add streaks or select the largest one.
  // Compare instants, not ISO spellings (backups may contain timezone offsets).
  const oldTime = old.lastReviewedAt === null ? -Infinity : Date.parse(old.lastReviewedAt);
  const incomingTime = incoming.lastReviewedAt === null ? -Infinity : Date.parse(incoming.lastReviewedAt);
  if (incomingTime > oldTime) {
    Object.assign(old, normalizeSchedule(incoming), { lastReviewedAt: incoming.lastReviewedAt, lastResult: incoming.lastResult });
  } else if (incomingTime === oldTime && Number.isFinite(oldTime) && old.lastResult === incoming.lastResult &&
      !normalizeSchedule(old).nextReviewAt && normalizeSchedule(incoming).nextReviewAt) {
    // Same known review: a schedule-bearing backup can enrich an older client.
    Object.assign(old, normalizeSchedule(incoming));
  }
}
export function restoreBackup(state, data) {
  if (state.schemaVersion === 3) {
    const next = clone(state);
    // Convert only the import. Never redistribute rows from the live archive.
    let backup;
    if (Array.isArray(data)) {
      backup = splitHistory(restoreBackup(createState(state.words), data));
    } else {
      const imported = validateState(data);
      if (imported.schemaVersion === 2) {
        const known = new Map(state.words.map(word => [word.id, word.sources]));
        imported.words.forEach((word, i) => {
          if (!Object.hasOwn(data.words[i], 'sources')) word.sources = known.get(word.id) || '';
        });
      }
      backup = splitHistory(imported);
    }
    const existing = new Map(next.words.map(word => [word.id, word]));
    for (const word of backup.words) {
      const old = existing.get(word.id);
      if (!old) next.words.push(word);
      else {
        if (!old.added_at && word.added_at) old.added_at = word.added_at;
        if (!next.settings.lastSyncAt) {
          old.sources = word.sources;
          if (word.range.startsWith('EX:')) old.range = word.range;
        }
        if (!old.localReading && word.localReading) old.localReading = word.localReading;
        if (old.localReading) old.sources = mergeSources(old.sources, 'reading');
      }
    }
    validateWords(next.words);
    for (const source of bundledIds.keys()) {
      if (!backup[source]) continue;
      next[source] ??= { records: [], pins: [] };
      next[source].pins = [...new Set([...next[source].pins, ...backup[source].pins])];
      for (const row of backup[source].records) mergeRecord(next[source], row);
    }
    if (backup.pins) {
      next.pins ??= { ex: [], reading: [] };
      for (const source of SOURCE_ORDER) {
        next.pins[source] = [...new Set([...next.pins[source], ...backup.pins[source]])];
      }
    }
    for (const key of ['records', 'readingRecords', 'commonRecords']) {
      for (const row of backup[key]) mergeRecord({ records: next[key] }, row);
    }
    return next;
  }
  const next = clone(state);
  next.records = next.records.map(validateRecord);
  if (Array.isArray(data)) {
    if (!data.length) throw new Error('旧バックアップが空です。');
    const names = new Map(next.words.map(word => [normalizeWord(word.word), word]));
    const seen = new Set();
    for (const row of data) {
      const word = required(row?.word, 'word'), normalized = normalizeWord(word);
      if (seen.has(normalized)) throw new Error(`旧バックアップの単語が重複しています: ${word}`);
      seen.add(normalized);
      const correctCount = count(row.right), wrongCount = count(row.wrong);
      let target = names.get(normalized);
      if (!target) {
        let id = `legacy:${normalized}`;
        while (next.words.some(word => word.id === id)) id += ':';
        const meaning = typeof row.meaning === 'string' ? row.meaning.trim() : '';
        target = { id, word, meaning: meaning || '（訳は未登録）', range: '', active: true, updated_at: '', sources: '' };
        next.words.push(target); names.set(normalized, target);
      }
      mergeRecord(next, { ...emptyRecord(target.id), correctCount, wrongCount });
    }
  } else {
    const backup = validateState(data);
    // Existing master data wins; backups can add missing words, never roll back
    // a corrected translation, spelling, activation or synchronization settings.
    for (const word of backup.words) {
      const existing = next.words.find(row => row.id === word.id);
      if (existing) {
        existing.sources = mergeSources(existing.sources, word.sources);
        if (!existing.added_at && word.added_at) existing.added_at = word.added_at;
      }
      else next.words.push(word);
    }
    validateWords(next.words);
    for (const record of backup.records) mergeRecord(next, record);
  }
  return next;
}
// Install the full EX edition once. Keep local corrections, dates and inactive flags.
// Merge after splitting old history so added membership never inherits reading answers.
function installEdition(state, initialWords) {
  if (!initialWords.some(word => word.range === 'EX:1')) return state;
  if (state.exEdition === 2) {
    // Older Sheets imports could clear textbook numbers.
    const missing = state.words.filter(w => !w.range.startsWith('EX:') && matchesSource(w, 'ex'));
    if (!missing.length) return state;
    const ranges = new Map(initialWords.map(w => [w.id, w.range]));
    let changed = false;
    for (const word of missing) {
      const range = ranges.get(word.id);
      if (range?.startsWith('EX:')) { word.range = range; changed = true; }
    }
    return changed ? { ...state } : state;
  }
  const byId = new Map(state.words.map(word => [word.id, word]));
  const byName = new Map(state.words.map(word => [normalizeWord(word.word), word]));
  for (const seed of validateWords(initialWords)) {
    const existing = byId.get(seed.id) || byName.get(normalizeWord(seed.word));
    if (!existing) state.words.push(seed);
    else {
      existing.sources = mergeSources(existing.sources, 'ex');
      existing.range = seed.range;
    }
  }
  return { ...state, exEdition: 2 };
}

export function initializeState(storage, initialWords) {
  const saved = storage.getItem(STATE_KEY);
  const parsed = saved ? JSON.parse(saved) : null;
  let state = saved ? validateState(parsed) : createState(initialWords);
  if (state.schemaVersion === 3) {
    const upgraded = installEdition(state, initialWords);
    if (upgraded !== state) storage.setItem(STATE_KEY, JSON.stringify(upgraded));
    return upgraded;
  }
  if (!state.legacyMigrated) {
    const legacy = storage.getItem(LEGACY_KEY);
    if (legacy) {
      const data = JSON.parse(legacy);
      if (!Array.isArray(data)) throw new Error('旧学習記録の形式が不正です。');
      if (data.length) state = restoreBackup(state, data);
    }
    state.legacyMigrated = true;
  }
  // The original bundled 308 words are EX vocabulary even on old saved devices.
  // Never replace saved word text, IDs, scores or other provenance.
  const seedSources = new Map(initialWords.map(word => [word.id, normalizeSources(word.sources)]));
  state.words = state.words.map((word, index) => {
    if (parsed?.words[index] && Object.hasOwn(parsed.words[index], 'sources')) return word;
    const sources = seedSources.get(word.id) || word.sources;
    if (sources === word.sources) return word;
    return { ...word, sources };
  });
  state = installEdition(splitHistory(state), initialWords);
  storage.setItem(STATE_KEY, JSON.stringify(state));
  return state;
}
export function validateFeedUrl(value) {
  if (!value.trim()) return '';
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('公開CSV / JSONの完全なHTTPS URLを入力してください。'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('認証情報を含まないHTTPS URLを指定してください。');
  return url.href;
}
