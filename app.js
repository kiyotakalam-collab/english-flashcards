import { isMaterial, bookProgress, setPinned, studyView, STATE_KEY, initializeState, validateState, recordAnswer, emptyRecord, isUnlearned, markAddedToday, parseFeed, upsertWords, restoreBackup, approveDeactivations, validateFeedUrl, matchesSource, shuffleDeck, addPersonalReading } from './core.js';
import { createReviewUI } from './review-ui.js';
import { createListeningUI } from './listening-ui.js';

const $ = id => document.getElementById(id);
let reviewUI, listeningUI, targetedSession = null;
let state, deck = [], index = 0, revealed = false, grading = false;
let sessionMistakes = new Set(), retryingMistakes = false;
let syncPromise = null, syncController, installPrompt;
let snapshot, rawSnapshot;
let recordIndex = new Map();
let historyPage = 0;
const pageSize = 100;
let master, book = 'ex';
const controls = ['mode', 'order', 'start-number', 'end-number', 'history-sort', 'search',
  'listen-mode', 'listen-start', 'listen-end', 'listen-rate', 'listen-translation-delay', 'listen-word-delay'];
const preferences = new Map();
const sessions = new Map();
const values = () => controls.map(id => $(id).value);
function setMaster(next) {
  if (master?.words === next.words && state?.source === book) {
    // Grading and pins do not change book order or membership.
    const { records: rows, pins } = bookProgress(next, book);
    state.records = rows.filter(row => state.ids.has(row.wordId));
    state.pins = new Set(pins?.filter(id => state.ids.has(id)));
    state.settings = next.settings;
    master = next;
    recordIndex = new Map(state.records.map(row => [row.wordId, row]));
    return;
  }
  const reordered = master && master !== next && next.words.some((word, i) =>
    word.range !== master.words[i]?.range && (word.range?.startsWith('EX:') || master.words[i]?.range?.startsWith('EX:')));
  if (reordered) {
    sessions.delete('ex');
    sessions.delete('exPhrases');
    if (book === 'ex' || book === 'exPhrases') listeningUI?.stop();
  }
  if (master && master !== next) {
    const changed = next.words.some((word, i) => {
      const old = master.words[i];
      return old && (old.sources !== word.sources || old.active !== word.active);
    });
    if (changed) {
      listeningUI?.stop();
      sessions.clear();
    }
  }
  master = next;
  state = studyView(master, book);
  recordIndex = new Map(state.records.map(row => [row.wordId, row]));
  if (reordered && (book === 'ex' || book === 'exPhrases') && !revealed && !index && !targetedSession && !retryingMistakes) start();
}
function chooseBook(next) {
  if (grading || next === book) return;
  listeningUI?.stop();
  preferences.set(book, values());
  sessions.set(book, { deck, index, sessionMistakes, retryingMistakes, targetedSession,
    context: $('session-context').textContent, hidden: $('session-context').hidden });
  book = next; historyPage = 0;
  $('today-date-tools').hidden = isMaterial(book);
  $('search').placeholder = isMaterial(book) ? `${sourceLabel(book)}・意味を検索` : '例：clumsy、不器用';
  setMaster(master);
  const tab = book === 'ex' || book === 'target1900' ? 'ex' : book === 'reading' ? 'reading' : 'expressions';
  $('word-picker').hidden = tab !== 'ex';
  $('material-picker').hidden = tab !== 'expressions';
  document.querySelectorAll('[data-book]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.book === tab)));
  preferences.get(book).forEach((value, i) => { $(controls[i]).value = value; });
  updateOrderControl(); renderSummary(); if (!$('review').hidden) reviewUI.render();
  if (!$('history').hidden) renderHistory();
  const saved = sessions.get(book);
  if (!saved || !saved.deck.length) start();
  else {
    ({ deck, index, sessionMistakes, retryingMistakes, targetedSession } = saved);
    revealed = false;
    $('session-context').textContent = saved.context;
    $('session-context').hidden = saved.hidden;
    renderCard();
  }
}
const formatDate = date => date ? new Date(date).toLocaleString('ja-JP') : '未同期';
const recordFor = id => recordIndex.get(id) || emptyRecord(id);
const currentWord = () => state.words.find(word => word.id === deck[index]?.id && word.active);
const sourceLabel = word => ({ex:'準1級EX',target1900:'英単語ターゲット1900',reading:'長文',expressions:'英熟語ターゲット1000',sokujuku:'速読英熟語',exPhrases:'準1級EX（熟語）',phave:'句動詞',idioms:'英熟語'})[word] || '未分類';
function sourceText(word) {
  const label = (word.sources || '').split('|').filter(Boolean).map(sourceLabel).join('・') || '未分類';
  if ((book === 'ex' || book === 'exPhrases') && word.range?.startsWith('EX:')) {
    return label + ' · 教材No.' + word.range.slice(3).replaceAll(',', ' / ');
  }
  return label;
}
function notice(message, error = false) {
  $('notice').textContent = message; $('notice').hidden = !message;
  $('notice').classList.toggle('error', error);
}
function readLatest() {
  const saved = localStorage.getItem(STATE_KEY);
  if (!saved) throw new Error('保存データが見つかりません。再読み込みしてバックアップを確認してください。');
  // Check the actual stored value under the web lock, including other tabs' writes.
  if (saved === rawSnapshot) return snapshot;
  const latest = validateState(JSON.parse(saved));
  if (latest.schemaVersion !== 3) throw Error('旧版の画面を閉じて再読み込みしてください。');
  rawSnapshot = saved;
  snapshot = latest;
  return latest;
}

// Retain one atomic v3 JSON value. Reuse serialized sections by immutable identity.
const serialized = new WeakMap();
function serializeState(next) {
  const { words, records, readingRecords, commonRecords, ...rest } = next;
  const parts = [JSON.stringify(rest).slice(0, -1)];
  for (const [key, rows] of Object.entries({ words, records, readingRecords, commonRecords })) {
    if (!serialized.has(rows)) serialized.set(rows, JSON.stringify(rows));
    parts.push(`"${key}":${serialized.get(rows)}`);
  }
  return parts.join(',') + '}';
}
async function transact(operation) {
  const write = () => {
    const latest = readLatest();
    const next = operation({ ...latest, settings: structuredClone(latest.settings) });
    // One atomic write: failed quota/storage writes leave the previous state intact.
    const raw = serializeState(next);
    try { localStorage.setItem(STATE_KEY, raw); }
    catch { throw new Error('端末に保存できません。空き容量・ブラウザの保存設定を確認し、JSONを書き出してください。'); }
    rawSnapshot = raw;
    snapshot = next;
    const wordsChanged = next.words !== master.words;
    setMaster(next);
    renderSummary();
    if (wordsChanged || !$('settings').hidden) renderSettings();
    if (!$('review').hidden) reviewUI?.render();
    if (!$('history').hidden) renderHistory();
  };
  if (navigator.locks) await navigator.locks.request(STATE_KEY, async () => {
    write();
    // Keep the lock across the task boundary while Chromium propagates
    // localStorage to the next tab before it reads the shared snapshot.
    await new Promise(resolve => setTimeout(resolve, 16));
  });
  else write();
}
function renderSummary() {
  const active = state.numbers;
  const total = state.records.filter(row => active.has(row.wordId)).reduce((sum, record) => ({ correct: sum.correct + record.correctCount, wrong: sum.wrong + record.wrongCount }), { correct: 0, wrong: 0 });
  const pinnedCount = [...state.pins].filter(id => active.has(id)).length;
  $('study-pins').textContent = `付箋で演習（${pinnedCount}語）`;
  $('study-pins').disabled = !pinnedCount;
  $('word-count').textContent = active.size.toLocaleString();
  $('wrong-count').textContent = total.wrong.toLocaleString();
  $('accuracy').textContent = total.correct + total.wrong ? (100 * total.correct / (total.correct + total.wrong)).toFixed(1) : '—';
  updateRangeLimits();
  listeningUI?.refresh();
}
// Values of the editable number fields are already saved per book in preferences.
// Remember the preset separately so a short final block can grow after a sync.
function rangePicker(selectId, startId, endId, onSelect) {
  const select = $(selectId), first = $(startId), last = $(endId);
  const choices = new Map();
  let renderedTotal;
  function apply(choice, total) {
    choices.set(book, choice);
    select.value = choice;
    if (choice === 'manual') return;
    first.value = choice === 'all' ? '1' : choice;
    last.value = choice === 'all' || !total ? '' : String(Math.min(Number(choice) + 99, total));
  }
  function refresh(total) {
    if (renderedTotal !== total) {
      renderedTotal = total;
      const options = [];
      for (let n = 1; n <= total; n += 100) {
        options.push(new Option(`No.${n}〜${Math.min(n + 99, total)}`, String(n)));
      }
      options.push(new Option('番号を手入力', 'manual'), new Option('全範囲', 'all'));
      select.replaceChildren(...options);
      select.disabled = !total;
      first.max = last.max = String(Math.max(1, total));
    }
    const choice = choices.get(book) || '1';
    apply(!total ? 'all' : Number(choice) > total ? '1' : choice, total);
    if (!total) choices.delete(book);
  }
  select.onchange = () => {
    apply(select.value, renderedTotal);
    if (select.value === 'manual') {
      last.value = '';
      first.focus(); first.select();
    } else onSelect?.();
  };
  first.oninput = last.oninput = event => {
    if (event.target === first && select.value !== 'manual') last.value = '';
    apply('manual', renderedTotal);
  };
  return { refresh, all: () => apply('all', renderedTotal) };
}
const studyRange = rangePicker('study-range', 'start-number', 'end-number', start);
const listenRange = rangePicker('listen-range', 'listen-start', 'listen-end');

function updateRangeLimits() {
  if (!state) return;
  const total = state.slots.length;
  const repeated = total - state.numbers.size;
  studyRange.refresh(total);
  listenRange.refresh(total);
  $('range-help').textContent = total ? `No.1〜${total}を100語ずつ選べます。手入力で終了を空欄にすると最後まで出題します。${repeated ? ' 同じ見出し語が複数の番号にある場合、記録は共通です。' : ''}` : 'この登録元に出題できる単語はありません。';
}
function updateOrderControl() {
  const weak = $('mode').value === 'weak';
  $('order').disabled = weak;
  $('order-help').hidden = !weak;
}
function startTargetedSession(ids, label, source = 'all') {
  sessionMistakes = new Set(); retryingMistakes = false;
  targetedSession = { ids: [...ids], label, source };
  const activeWords = state.words.filter(word => word.active && matchesSource(word, source));
  const allowed = new Set(activeWords.map(word => word.id));
  deck = [...new Set(ids)].filter(id => allowed.has(id)).map(id => ({ id }));
  index = 0; revealed = false;
  $('session-context').textContent = `${label} · ${source === 'all' ? 'すべて' : sourceLabel(source)}`;
  $('session-context').hidden = false;
  document.querySelector('[data-panel="study"]').click();
  renderCard(); $('card').focus();
}
function start() {
  sessionMistakes = new Set(); retryingMistakes = false;
  targetedSession = null;
  $('session-context').hidden = true;
  const activeWords = state.slots;
  const total = activeWords.length;
  let first = Number.parseInt($('start-number').value, 10);
  let last = Number.parseInt($('end-number').value, 10);
  first = Number.isInteger(first) ? Math.min(Math.max(first, 1), Math.max(total, 1)) : 1;
  last = Number.isInteger(last) ? Math.min(Math.max(last, first), total) : total;
  $('start-number').value = String(first);
  if ($('end-number').value) $('end-number').value = String(last);
  const selected = total ? activeWords.slice(first - 1, last) : [];
  deck = selected.map((word, i) => ({ id: word.id, number: first + i, added_at: word.added_at })).filter(word => {
    const record = recordFor(word.id);
    return ($('mode').value !== 'pinned' || state.pins.has(word.id)) &&
      ($('mode').value !== 'missed' || record.wrongCount > 0) &&
      ($('mode').value !== 'unlearned' || isUnlearned(record));
  });
  if ($('mode').value === 'pinned') {
    // Repeated textbook entries share one pin. Keep the first position inside the range.
    const seen = new Set();
    deck = deck.filter(item => !seen.has(item.id) && seen.add(item.id));
  }
  if ($('mode').value === 'weak') deck.sort((a, b) => recordFor(b.id).wrongCount - recordFor(a.id).wrongCount);
  else if ($('order').value === 'wrong-rate') deck.sort((a, b) => compareWrongRate(recordFor(a.id), recordFor(b.id)));
  else if ($('order').value === 'random') deck = shuffleDeck(deck);
  index = 0; revealed = false; renderCard();
}
function startMistakeRetry() {
  if (!sessionMistakes.size || retryingMistakes) return;
  retryingMistakes = true;
  const pending = [...sessionMistakes].filter(id => state.words.some(word => word.id === id && word.active));
  sessionMistakes = new Set(pending); deck = pending.map(id => ({ id }));
  index = 0; revealed = false;
  $('session-context').textContent = '今回のテストで間違えた単語 · 正解するまで復習';
  $('session-context').hidden = false;
  renderCard(); $('card').focus();
}
function showPin(button, container, word) {
  const pinned = state.pins.has(word.id);
  container.classList.toggle('is-pinned', pinned);
  button.setAttribute('aria-pressed', String(pinned));
  button.setAttribute('aria-label', `${word.word}の付箋`);
  button.textContent = pinned ? '✓ 付箋付き' : '＋ 付箋';
  button.title = pinned ? '付箋を外す' : '付箋を付ける';
}
async function changePin(button, id) {
  if (!id || button.disabled) return;
  const source = book, enabled = !state.pins.has(id);
  button.disabled = true;
  try {
    await transact(latest => setPinned(latest, source, id, enabled));
    if (book === source && !$('history').hidden && $('mode').value === 'pinned' && !targetedSession && !retryingMistakes) start();
    else renderCard();
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
}
function examplePairs(word, translated) {
  const fragment = document.createDocumentFragment();
  for (const [english, japanese] of word.examples) {
    const pair = document.createElement('span');
    const en = document.createElement('span');
    en.lang = 'en'; en.textContent = english;
    pair.append(en);
    if (translated) {
      const ja = document.createElement('span');
      ja.lang = 'ja'; ja.textContent = japanese;
      pair.append(ja);
    }
    fragment.append(pair);
  }
  return fragment;
}
function renderCard() {
  while (index < deck.length && !currentWord()) { index++; revealed = false; }
  const word = currentWord();
  $('front').textContent = word?.word || (deck.length ? '今日の復習、完了。' : '対象の単語はありません');
  $('card-pin').hidden = !word;
  if (word) showPin($('card-pin'), $('card'), word);
  else $('card').classList.remove('is-pinned');
  $('meaning').textContent = word?.meaning || '';
  $('examples').hidden = !word?.examples;
  $('examples').replaceChildren(...(word?.examples ? [examplePairs(word, revealed)] : []));
  $('card').classList.toggle('phrase-card', !!word?.examples);
  if (word?.examples) $('card').setAttribute('aria-describedby', revealed ? 'meaning examples' : 'examples');
  else $('card').removeAttribute('aria-describedby');
  $('card-source').textContent = word ? sourceText(word) : '';
  $('meaning').hidden = !revealed || !word;
  $('progress').textContent = word ? `No.${deck[index].number ?? state.numbers.get(word.id)?.[0]} · ${String(index + 1).padStart(2, '0')} / ${deck.length} WORDS` : `全 ${deck.length} 語`;
  $('card-wrong').textContent = word ? `この単語の累積誤答 ${recordFor(word.id).wrongCount} 回` : '';
  $('card-hint').textContent = !word && !deck.length && $('mode').value === 'pinned'
    ? 'カードや「単語と記録」の「＋ 付箋」で選び、番号範囲も確認してください。'
    : word ? revealed ? '思い出せましたか？ 下のボタンで記録' : 'タップして意味を確認' : '番号範囲を変えて、もう一度開始できます';
  $('card').disabled = !word;
  $('card').setAttribute('aria-expanded', String(revealed));
  $('card').setAttribute('aria-label', word ? `${word.word}：${revealed ? '意味を隠す' : '意味を表示'}` : '学習終了');
  $('correct').disabled = $('wrong').disabled = !word || !revealed || grading;
  $('skip').disabled = !word || grading || retryingMistakes;
  const complete = !word && deck.length > 0;
  $('session-done').hidden = !complete;
  $('card').hidden = $('answer-actions').hidden = $('study-bottom').hidden = complete;
  $('retry-mistakes').hidden = retryingMistakes || !!word || sessionMistakes.size === 0;
  $('session-done-text').textContent = retryingMistakes ? '今回の誤答をすべて正解しました。' : sessionMistakes.size ? `今回間違えた ${sessionMistakes.size} 語を復習できます。` : '今回のテストは終了しました。';
}
function compareWrongRate(a, b) {
  const first = a.correctCount + a.wrongCount, second = b.correctCount + b.wrongCount;
  if (!first || !second) return second - first;
  return b.wrongCount / second - a.wrongCount / first || b.wrongCount - a.wrongCount;
}

function setupMemo() {
  const panel = $('memo'), toggle = $('memo-toggle'), lines = $('memo-lines'), sheet = $('memo-sheet');
  const table = $('history-rows').closest('.table-wrap');
  let items = [], shown = 0, drag = null, key;
  const view = $('memo-view');
  let covered = true;
  const screenButton = $('memo-screen');
  function layout(full) {
    const y = view.scrollTop;
    panel.classList.toggle('expanded', full);
    screenButton.textContent = full ? '全画面を終了' : '全画面';
    screenButton.focus({preventScroll:true});
    place();
    view.scrollTop = y;
    if (!full) panel.scrollIntoView({block:'nearest'});
  }
  function expand() {
    layout(true);
    if (document.fullscreenEnabled && panel.requestFullscreen) {
      panel.requestFullscreen().catch(() => { /* Keep the viewport layout. */ });
    }
  }
  screenButton.onclick = () => {
    if (!panel.classList.contains('expanded')) expand();
    else if (document.fullscreenElement === panel) document.exitFullscreen().catch(() => layout(false));
    else layout(false);
  };
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && panel.classList.contains('expanded')) layout(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.fullscreenElement && panel.classList.contains('expanded')) layout(false);
  });
  function setCovered(value) {
    covered = value;
    drag = null;
    $('memo-on').setAttribute('aria-pressed',String(value));
    $('memo-off').setAttribute('aria-pressed',String(!value));
    $('memo-hide').hidden = $('memo-help').hidden = !value;
    place();
  }
  $('memo-on').onclick = () => setCovered(true);
  $('memo-off').onclick = () => setCovered(false);
  const edge = i => lines.children[i]?.offsetTop ?? lines.offsetHeight;
  function place(follow = false) {
    $('memo-range').textContent = items.length ? (covered ? shown + ' / ' : '') + items.length + '語' : '該当なし';
    if (follow) view.scrollTop = Math.max(0, edge(shown) - view.clientHeight * 0.42);
    sheet.hidden = !covered || shown >= lines.childElementCount;
    sheet.style.top = edge(shown) + 'px';
    Array.from(lines.children).forEach((line,i) => line.lastChild.setAttribute('aria-hidden', String(covered && i >= shown)));
  }
  function draw() {
    drag = null;
    shown = 0;
    view.scrollTop = 0;
    lines.replaceChildren(...items.map(word => {
      const row = document.createElement('div');
      for (const value of [word.word, word.meaning]) {
        const cell = document.createElement('span');
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }));
    place();
  }
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    table.hidden = !panel.hidden;
    toggle.setAttribute('aria-pressed', String(!panel.hidden));
    toggle.textContent = panel.hidden ? '暗記モード｜赤シート' : '単語と記録に戻る';
    if (!panel.hidden) { renderHistory(); expand(); }
  };
  $('memo-hide').onclick = () => { shown = 0; place(true); };
  sheet.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    sheet.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId,y:e.clientY,top:edge(shown),moved:false};
  };
  sheet.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    const dy = e.clientY-drag.y;
    if (!drag.moved && Math.abs(dy)<6) return;
    drag.moved = true;
    sheet.style.top = Math.max(0,Math.min(lines.offsetHeight,drag.top+dy))+'px';
  };
  sheet.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    if (drag.moved) {
      const y = parseFloat(sheet.style.top);
      shown = 0;
      while (shown < lines.childElementCount && y >= (edge(shown)+edge(shown+1))/2) shown++;
    } else shown++;
    const follow = !drag.moved;
    drag = null;
    place(follow);
  };
  sheet.onlostpointercapture = () => { if (drag) { drag = null; place(); } };
  sheet.onclick = e => { if (!e.detail && !sheet.hidden) { shown++; place(true); } };
  new ResizeObserver(() => { if (!drag && !panel.hidden) place(); }).observe(lines);
  return words => {
    if (panel.hidden) return;
    const next = JSON.stringify([book, historyPage, words.map(w=>[w.id,w.word,w.meaning])]);
    if (key !== next) { key = next; items = words; draw(); }
  };
}
const renderMemo = setupMemo();

function renderHistory() {
  const query = $('search').value.trim().toLowerCase();
  const numbers = new Map([...state.numbers].map(([id, list]) => [id, list[0]]));
  const positions = new Map(state.words.map((word, position) => [word.id, position]));
  const words = state.words.filter(word => (!$('pinned-only').checked || state.pins.has(word.id)) && ($('show-inactive').checked || word.active) && `${word.word} ${word.meaning} ${word.examples?.flat().join(' ') || ''}`.toLowerCase().includes(query));
  const byNumber = (a, b) => (numbers.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (numbers.get(b.id) ?? Number.MAX_SAFE_INTEGER) || positions.get(a.id) - positions.get(b.id);
  const byWrongCount = (a, b) => recordFor(b.id).wrongCount - recordFor(a.id).wrongCount || byNumber(a, b);
  const byWrongRate = (a, b) => compareWrongRate(recordFor(a.id), recordFor(b.id)) || byNumber(a, b);
  const comparator = { number: byNumber, 'wrong-count': byWrongCount, 'wrong-rate': byWrongRate }[$('history-sort').value] || byNumber;
  words.sort(comparator);
  $('history-count').textContent = `${words.length} 語`;
  $('personal-reading-add').hidden = book !== 'reading';
  const pages = Math.max(1, Math.ceil(words.length / pageSize));
  historyPage = Math.min(historyPage, pages - 1);
  $('history-pages').hidden = pages === 1;
  $('history-page').textContent = `${historyPage + 1} / ${pages}`;
  $('history-prev').disabled = historyPage === 0;
  $('history-next').disabled = historyPage + 1 >= pages;
  const fragment = document.createDocumentFragment();
  renderMemo(words.slice(historyPage * pageSize, (historyPage + 1) * pageSize));
  for (const word of words.slice(historyPage * pageSize, (historyPage + 1) * pageSize)) {
    const record = recordFor(word.id), total = record.correctCount + record.wrongCount;
    const row = document.createElement('tr'); row.dataset.wordId = word.id;
    const number = document.createElement('td'); number.className = 'history-number'; number.textContent = state.numbers.get(word.id)?.join(' / ') ?? '—';
    const cell = document.createElement('td'), name = document.createElement('strong'), meaning = document.createElement('small');
    cell.className = 'history-word';
    name.textContent = word.word; meaning.textContent = word.meaning;
    cell.append(name, meaning);
    if (word.examples) {
      const details = document.createElement('details'), label = document.createElement('summary');
      label.textContent = `例文と訳（${word.examples.length}）`;
      const body = document.createElement('div');
      body.className = 'examples';
      body.append(examplePairs(word, true));
      details.append(label, body); cell.append(details);
    }
    const source = document.createElement('span');
    source.className = 'source-tag'; source.textContent = sourceText(word) + (book === 'reading' && word.localReading?.source ? ` · ${word.localReading.source}` : '');
    const pin = document.createElement('button');
    pin.type = 'button'; pin.className = 'pin';
    showPin(pin, row, word);
    cell.append(source, pin);
    if (!word.active) { const label = document.createElement('span'); label.className = 'inactive'; label.textContent = '非表示'; cell.append(label); }
    row.append(number, cell);
    for (const [position, value] of [total, record.correctCount, record.wrongCount, total ? `${(100 * record.correctCount / total).toFixed(1)}%` : '—'].entries()) {
      const td = document.createElement('td'); td.textContent = value;
      if (position === 2) td.className = 'wrong-cell';
      row.append(td);
    }
    fragment.append(row);
  }
  if (!words.length) {
    const row = document.createElement('tr'), cell = document.createElement('td');
    cell.colSpan = 6; cell.textContent = '該当する単語はありません。'; row.append(cell); fragment.append(row);
  }
  $('history-rows').replaceChildren(fragment);
}
function renderSettings() {
  $("today-date-tools").hidden = isMaterial(book);
  const unknown = master.words.filter(word => !word.sources);
  $('unknown-count').textContent = `未分類の単語（${unknown.length} 語）`;
  const archive = new Map(master.commonRecords.map(row => [row.wordId, row]));
  $('unknown-list').replaceChildren(...unknown.map(word => {
    const li = document.createElement('li'), row = archive.get(word.id);
    li.textContent = `${word.word} · ${word.meaning} [${word.id}] 旧正答 ${row?.correctCount || 0} / 旧誤答 ${row?.wrongCount || 0}`;
    return li;
  }));
  const settings = state.settings;
  $('last-sync').textContent = formatDate(settings.lastSyncAt);
  $('last-added').textContent = settings.lastSyncAt ? `${settings.lastAdded} 語` : '—';
  $('sync-status').textContent = settings.lastSyncError || (settings.feedUrl ? settings.lastSyncAt ? '同期済み' : '同期待ち' : 'URL未設定');
  $('sync-status').classList.toggle('error', !!settings.lastSyncError);
  $('pending-box').hidden = !settings.pendingDeactivations.length;
  $('pending-description').textContent = `${settings.pendingDeactivations.length} 語が単語マスターで非表示に指定されています。確認するまでは学習対象に残します。`;
}
function connection() {
  $('connection').textContent = navigator.onLine ? 'オンライン' : 'オフライン';
  $('connection').classList.toggle('offline', !navigator.onLine);
}
async function grade(correct) {
  const word = currentWord();
  if (!word || !revealed || grading) return;
  grading = true; $('word-material').disabled = $('material').disabled = $('show-reading').disabled = true; renderCard();
  try {
    const currentDeck = deck;
    const source = book;
    await transact(latest => {
      if (currentDeck !== deck || !revealed || currentWord()?.id !== word.id) throw Error('問題が変更されました。');
      return recordAnswer(latest, word.id, correct, undefined, source);
    });
    if (currentDeck !== deck) return;
    if (retryingMistakes) {
      if (correct) sessionMistakes.delete(word.id);
    } else if (!correct) sessionMistakes.add(word.id);
    index++; revealed = false;
    if (retryingMistakes && index >= deck.length && sessionMistakes.size) {
      // Repeat only still-missed words until each has been answered correctly.
      const pending = [...sessionMistakes].filter(id => state.words.some(item => item.id === id && item.active));
      sessionMistakes = new Set(pending); deck = pending.map(id => ({ id }));
      index = 0;
    }
  } catch (error) { notice(error.message, true); }
  finally { grading = false; $('word-material').disabled = $('material').disabled = $('show-reading').disabled = false; renderCard(); }
}
async function runSync(manual) {
  const url = state.settings.feedUrl;
  if (!url) { if (manual) notice('同期先の公開CSV / JSON URLを設定してください。'); return; }
  if (!navigator.onLine) { if (manual) notice('オフラインです。保存済みの単語で学習できます。'); return; }
  $('sync-now').disabled = true; $('sync-status').textContent = '同期中…';
  syncController = new AbortController();
  const timeout = setTimeout(() => syncController.abort(), 20000);
  try {
    const response = await fetch(validateFeedUrl(url), { signal: syncController.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(`取得失敗 (HTTP ${response.status})`);
    const body = await response.text();
    if (body.length > 10 * 1024 * 1024) throw new Error('単語フィードが大きすぎます（上限10MB）。');
    const words = parseFeed(body); let result;
    await transact(latest => {
      if (latest.settings.feedUrl !== url) return latest;
      result = upsertWords(latest, words);
      result.state.settings.lastSyncAt = new Date().toISOString();
      result.state.settings.lastSyncError = ''; result.state.settings.lastAdded = result.added;
      return result.state;
    });
    if (result) {
      notice(`同期しました。${result.added} 語追加・${result.updated} 語更新。学習回数はそのままです。${result.added ? '追加語は「最初から」で出題されます。' : ''}`);
      // A formerly empty book can become available on sync.
      if (!deck.length && !targetedSession) start();
      else renderCard();
    }
  } catch (error) {
    const message = error.name === 'AbortError' ? '同期を中断しました（時間切れ、またはURL変更）。' : `同期失敗：${error.message}。URL・公開設定・CORSを確認してください。`;
    try { await transact(latest => {
      if (latest.settings.feedUrl === url) latest.settings.lastSyncError = message;
      return latest;
    }); } catch (saveError) { notice(saveError.message, true); return; }
    notice(`${message} 保存済みの単語と履歴は保持されています。`, true);
  } finally { clearTimeout(timeout); $('sync-now').disabled = false; renderSettings(); }
}
function sync(manual = false) {
  if (!syncPromise) syncPromise = runSync(manual).finally(() => { syncPromise = null; });
  return syncPromise;
}
function download(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename;
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 3000);
}
function bindEvents() {
  $('bulk-reading-form').onsubmit = async event => {
    event.preventDefault();
    const input = $('bulk-words'), status = $('bulk-status'), save = $('bulk-save');
    if (save.disabled) return;
    const text = input.value;
    save.disabled = true;
    try {
      let result;
      await transact(latest => {
        result = addPersonalReading(latest, text);
        return result.state;
      });
      status.textContent = `${result.added}語を追加、${result.skipped}語を除外（重複・非表示）。`;
      if (input.value === text) input.value = '';
      if (book === 'reading' && !deck.length) start();
      else renderCard();
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  };
  $('personal-reading-form').onsubmit = async event => {
    event.preventDefault();
    const singleWord = $('personal-word').value.trim(), meaning = $('personal-meaning').value.trim(), source = $('personal-source').value.trim();
    const status = $('personal-reading-status');
    if (!singleWord || !meaning) { status.textContent = '英単語と日本語訳を入力してください。'; return; }
    const payload = [singleWord, meaning, source].map(value => value.replaceAll('\t', ' ')).join('\t');
    $('personal-submit').disabled = true;
    try {
      let result;
      await transact(latest => { result = addPersonalReading(latest, payload); return result.state; });
      status.textContent = `${result.added}語を追加・${result.skipped}語を除外（登録済み／非表示）。この端末だけに保存しました。`;
      for (const id of ['personal-word', 'personal-meaning', 'personal-source' ]) $(id).value = '';
      if (book === 'reading' && !deck.length) start();
      else renderCard();
    } catch (error) { status.textContent = error.message; }
    finally { $('personal-submit').disabled = false; }
  };
  document.querySelectorAll('[data-panel]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-panel]').forEach(tab => {
      tab.classList.toggle('active', tab === button);
      if (tab === button) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
    });
    document.querySelectorAll('.tab-panel').forEach(panel => { panel.hidden = panel.id !== button.dataset.panel; });
    if (button.dataset.panel === 'settings') renderSettings();
    if (button.dataset.panel === 'history') renderHistory();
    if (button.dataset.panel === 'review') reviewUI?.render();
  }));
  $('card-pin').onclick = () => changePin($('card-pin'), currentWord()?.id);
  $('history-rows').onclick = event => {
    const button = event.target.closest('button.pin');
    if (button) changePin(button, button.closest('tr').dataset.wordId);
  };
  const resetHistory = () => { historyPage = 0; renderHistory(); };
  $('pinned-only').onchange = resetHistory;
  $('history-prev').onclick = () => { historyPage--; renderHistory(); };
  $('history-next').onclick = () => { historyPage++; renderHistory(); };
  $('study-pins').onclick = () => {
    $('mode').value = 'pinned';
    studyRange.all();
    updateOrderControl(); start();
    document.querySelector('[data-panel="study"]').click();
    $('card').focus();
  };
  $('card').onclick = () => { if (!grading && currentWord()) { revealed = !revealed; renderCard(); } };
  $('wrong').onclick = () => grade(false); $('correct').onclick = () => grade(true);
  $('restart').onclick = start;
  $('mark-added-today').onclick = async () => {
    try {
      const words = state.slots;
      const first = Number($('start-number').value), last = Number($('end-number').value);
      if (!$('end-number').value.trim() || !Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > words.length) throw new Error('先に、今日追加した単語の開始番号と終了番号を指定してください。終了番号は空欄にしないでください。');
      const ids = [...new Set(words.slice(first - 1, last).filter(word => !word.added_at).map(word => word.id))];
      if (!ids.length) { notice('この範囲の追加日はすでに記録されています。変更しませんでした。'); return; }
      if (!confirm(`No.${first}〜${last}のうち、追加日が不明な${ids.length}語を今日の追加分として記録します。すでに追加日がある単語と学習履歴は変更しません。よろしいですか？`)) return;
      await transact(latest => markAddedToday(latest, ids));
      start(); notice(`${ids.length}語の追加日を今日として記録しました。学習履歴はそのままです。`);
    } catch (error) { notice(error.message, true); }
  };
  $('retry-mistakes').onclick = startMistakeRetry;
  $('again').onclick = () => targetedSession ? startTargetedSession(targetedSession.ids, targetedSession.label, targetedSession.source) : start();
  $('mode').onchange = () => { updateOrderControl(); start(); };
  $('order').onchange = start;
  $('skip').onclick = () => { if (retryingMistakes) return; index++; revealed = false; renderCard(); };
  $('search').oninput = $('show-inactive').onchange = $('history-sort').onchange = resetHistory;
  $('sync-now').onclick = () => sync(true);
  $('sync-form').onsubmit = async event => {
    event.preventDefault();
    try {
      const feedUrl = validateFeedUrl($('feed-url').value);
      if (syncPromise) { syncController?.abort(); await syncPromise; }
      await transact(latest => {
        if (latest.settings.feedUrl !== feedUrl) Object.assign(latest.settings, { lastSyncAt: null, lastSyncError: '', lastAdded: 0, pendingDeactivations: [] });
        latest.settings.feedUrl = feedUrl; return latest;
      });
      $('feed-url').value = feedUrl;
      if (feedUrl) await sync(true); else notice('自動同期を停止しました。保存済みの単語と履歴で学習できます。');
    } catch (error) { notice(error.message, true); }
  };
  $('backup').onclick = () => {
    try { setMaster(readLatest()); download(JSON.stringify({ ...master, exportedAt: new Date().toISOString() }, null, 2), `kotoba-backup-${new Date().toISOString().slice(0, 10)}.json`); }
    catch (error) { notice(error.message, true); }
  };
  $('restore').onchange = async event => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('10MB以下のJSONファイルを指定してください。');
      const data = JSON.parse(await file.text());
      const preview = restoreBackup(readLatest(), data);
      const increased = ['records', 'readingRecords', 'commonRecords'].flatMap(key => preview[key].filter(record => {
        const old = master[key].find(row => row.wordId === record.wordId) || emptyRecord(record.wordId);
        return record.correctCount > old.correctCount || record.wrongCount > old.wrongCount;
      })).length;
      const bundledChanges = ['expressions', 'sokujuku', 'target1900', 'phave', 'idioms'].flatMap(source => (preview[source]?.records || []).filter(row => {
        const old = master[source]?.records.find(item => item.wordId === row.wordId) || emptyRecord(row.wordId);
        return row.correctCount > old.correctCount || row.wrongCount > old.wrongCount;
      })).length;
      if (!confirm(`「${file.name}」を取り込みます。\n増加する記録（旧共通含む）：${increased + bundledChanges} 件\n追加される単語：${preview.words.length - master.words.length} 語\n現在の正答・誤答回数は減りません。続けますか？`)) return;
      await transact(latest => restoreBackup(latest, data));
      sessions.clear(); listeningUI.stop(); start(); notice('バックアップを取り込みました。現在とバックアップの大きい回数をそれぞれ保持しました。');
    } catch (error) { notice(`取り込めませんでした：${error.message} 現在の履歴は変更していません。`, true); }
    finally { event.target.value = ''; }
  };
  $('approve-inactive').onclick = async () => {
    try {
      setMaster(readLatest());
      const pending = state.settings.pendingDeactivations;
      const names = master.words.filter(word => pending.includes(word.id)).map(word => word.word);
      if (!confirm(`次の ${names.length} 語を学習対象から非表示にします。履歴は保持します。\n\n${names.join('、')}`)) return;
      await transact(latest => {
        // Approval is limited to the IDs actually displayed to the user.
        const other = latest.settings.pendingDeactivations.filter(id => !pending.includes(id));
        latest.settings.pendingDeactivations = pending;
        const next = approveDeactivations(latest); next.settings.pendingDeactivations = other;
        return next;
      });
      renderCard(); notice('対象の単語を非表示にしました。学習履歴は保持しています。');
    } catch (error) { notice(error.message, true); }
  };
  $('persist').onclick = async () => {
    try {
      const granted = await navigator.storage?.persist?.();
      $('persist-status').textContent = granted ? '長期保存が許可されました。JSONバックアップも保管してください。' : '長期保存は許可されませんでした。定期的にJSONを書き出してください。';
    } catch { $('persist-status').textContent = 'このブラウザでは長期保存をリクエストできません。'; }
  };
  window.addEventListener('online', () => { connection(); sync(); });
  window.addEventListener('offline', connection);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    try { setMaster(readLatest()); renderSummary(); renderSettings(); if (!$('review').hidden) reviewUI?.render(); renderCard(); if (!$('history').hidden) renderHistory(); }
    catch (error) { notice(error.message, true); }
    void sync();
  });
  window.addEventListener('storage', event => {
    if (event.key === STATE_KEY) {
      try { setMaster(readLatest()); renderSummary(); renderSettings(); if (!$('review').hidden) reviewUI?.render(); renderCard(); if (!$('history').hidden) renderHistory(); }
      catch (error) { notice(error.message, true); }
    }
  });
}
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; $('install').hidden = false; });
$('install').onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt(); await installPrompt.userChoice;
  installPrompt = null; $('install').hidden = true;
};
window.addEventListener('appinstalled', () => { $('install').hidden = true; notice('インストールしました。ホーム画面から起動できます。'); });
async function setupOffline() {
  if (!('serviceWorker' in navigator)) { $('offline-status').textContent = 'オフライン機能にはHTTPSとService Worker対応ブラウザが必要です。'; return; }
  try {
    const workers = navigator.serviceWorker;
    const registration = await workers.register('./sw.js', { updateViaCache: 'none' });
    const banner = $('update-banner'), message = $('update-message'), button = $('update-app');
    let controller = workers.controller;
    let reloadNeeded = false;
    let updateTimer;
    function showUpdate() {
      if ((!registration.waiting || !workers.controller) && !reloadNeeded) return;
      message.textContent = 'アプリの最新版が使えます';
      banner.hidden = false;
    }
    function watchInstall() {
      const worker = registration.installing;
      worker?.addEventListener('statechange', showUpdate);
    }
    registration.addEventListener('updatefound', watchInstall);
    watchInstall();
    workers.addEventListener('controllerchange', () => {
      if (controller) {
        reloadNeeded = true;
        if (button.disabled) { location.reload(); return; }
      }
      controller = workers.controller;
      showUpdate();
    });
    button.onclick = () => {
      if (grading) {
        message.textContent = '回答の保存が終わってから更新できます';
        return;
      }
      if (reloadNeeded) { location.reload(); return; }
      if (!registration.waiting) return;
      button.disabled = true;
      message.textContent = 'アプリを更新しています…';
      clearTimeout(updateTimer);
      updateTimer = setTimeout(() => {
        button.disabled = false;
        message.textContent = 'もう一度「今すぐ更新」を押してください';
      }, 10000);
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    };
    async function checkUpdate() {
      if (!navigator.onLine || document.visibilityState === 'hidden') return;
      try { await registration.update(); } catch { /* Continue with the installed version. */ }
      showUpdate();
    }
    showUpdate();
    void checkUpdate();
    window.addEventListener('focus', checkUpdate);
    window.addEventListener('online', checkUpdate);
    document.addEventListener('visibilitychange', checkUpdate);
    await navigator.serviceWorker.ready;
    $('offline-status').textContent = '✓ オフラインの準備ができました。通信がなくても起動・学習できます。';
  } catch (error) { $('offline-status').textContent = `オフライン準備に失敗：${error.message}。接続を確認して再読み込みしてください。`; }
}
async function boot() {
  connection();
  try {
    let initial = [];
    const alreadySaved = !!localStorage.getItem(STATE_KEY);
    try {
      // Also load the EX seed on older installed devices to restore missing
      // provenance without touching translations, IDs or learning records.
      const response = await fetch('./initial_words.json');
      if (!response.ok) throw new Error('初期単語を取得できませんでした。');
      initial = await response.json();
    } catch (error) {
      if (!alreadySaved) throw new Error('初期単語を読み込めません。接続を確認して再読み込みしてください。');
      // An already-installed app must still start from its saved vocabulary.
    }
    const initialize = () => {
      snapshot = initializeState(localStorage, initial);
      rawSnapshot = localStorage.getItem(STATE_KEY);
      return snapshot;
    };
    function setupPicker(select, key) {
      const options = Array.from(select.options, option => option.value);
      for (const source of options) preferences.set(source, values());
      const previous = localStorage.getItem(key);
      select.value = options.includes(previous) ? previous : options[0];
      select.onchange = () => {
        chooseBook(select.value);
        select.value = book;
        try { localStorage.setItem(key, book); }
        catch { notice('教材の選択を保存できませんでした。', true); }
      };
      return select;
    }
    const vocabulary = setupPicker($('word-material'), STATE_KEY + ':wordMaterial');
    const material = setupPicker($('material'), STATE_KEY + ':material');
    book = vocabulary.value;
    if (book === 'target1900') $('search').placeholder = sourceLabel(book) + '・意味を検索';
    setMaster(navigator.locks ? await navigator.locks.request(STATE_KEY, initialize) : initialize());
    preferences.set('reading', values());
    const readingKey = STATE_KEY + ':showReading';
    const toggle = $('show-reading');
    const readingTab = document.querySelector('[data-book=reading]');
    function showReading(visible) {
      if (!visible && book === 'reading') chooseBook(vocabulary.value);
      readingTab.hidden = !visible;
      toggle.checked = visible;
    }
    showReading(localStorage.getItem(readingKey) !== 'false');
    toggle.onchange = () => {
      try {
        localStorage.setItem(readingKey, String(toggle.checked));
        showReading(toggle.checked);
      } catch (error) {
        toggle.checked = !readingTab.hidden;
        notice(error.message, true);
      }
    };
    const listeningKey = STATE_KEY + ':showListening';
    const listeningToggle = $('show-listening');
    const listeningTab = document.querySelector('[data-panel="listening"]');
    listeningTab.hidden = localStorage.getItem(listeningKey) === 'false';
    listeningToggle.checked = !listeningTab.hidden;
    listeningToggle.onchange = () => {
      try {
        localStorage.setItem(listeningKey, String(listeningToggle.checked));
        listeningTab.hidden = !listeningToggle.checked;
        if (listeningTab.hidden) listeningUI?.stop();
      } catch (error) {
        listeningToggle.checked = !listeningTab.hidden;
        notice(error.message, true);
      }
    };
    const pickers = { ex: vocabulary, expressions: material };
    document.querySelectorAll('[data-book]').forEach(button => {
      const tab = button.dataset.book;
      button.onclick = () => chooseBook(pickers[tab]?.value ?? tab);
    });
    $('feed-url').value = state.settings.feedUrl;
    reviewUI = createReviewUI({ getState: () => state, startSession: startTargetedSession });
    bindEvents(); updateOrderControl(); renderSummary(); renderSettings(); start();
    listeningUI = createListeningUI({ getState: () => state });
    void setupOffline(); void sync();
  } catch (error) {
    $('fatal').textContent = `起動できませんでした：${error.message} 保存データは削除していません。元のJSONバックアップを保管し、保存設定とデータ形式を確認してください。`;
    $('fatal').hidden = false; $('front').textContent = '読み込みを確認してください';
    // Keep recovery accessible even though normal navigation has not initialized.
    const recover = document.createElement('button');
    recover.textContent = '保存データを復旧用JSONとして書き出す';
    recover.onclick = () => {
      try {
        const raw = localStorage.getItem(STATE_KEY) || localStorage.getItem('study_flashcards_mistakes_v1');
        if (raw) download(raw, 'kotoba-recovery.json'); else notice('保存データが見つかりません。', true);
      } catch { notice('ブラウザの保存領域にアクセスできません。保存の許可設定を確認してください。', true); }
    };
    $('fatal').append(document.createElement('br'), recover);
  }
}
void boot();
