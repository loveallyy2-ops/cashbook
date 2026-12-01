// 화면
'use strict';

const state = {
  screen: 'home',          // home | book | stats | history | settings
  bookId: 'main',          // main | emergency | savings
  listBook: 'main',        // 통계 · 내역에서 보는 장부 (main | savings)
  homeMonth: todayStr().slice(0, 7),
  savings: emptyBook(),
  tab: 'calendar',         // calendar | graph
  selected: todayStr(),
  month: todayStr().slice(0, 7),
  graphUnit: 'day',        // day | week | month
  graphPick: null,
  main: emptyBook(),
  vault: null,             // 암호화된 비상금
  open: null,              // 잠금이 풀린 동안만 { key, book }
  days: {},                // 날짜별 걸음수 · 날씨
  holidays: {},            // 직접 추가한 휴일
  meta: {},
};

const BOOK_NAMES = { main: '가계부', emergency: '비상금', savings: '적금' };
const MAX_PHOTOS = 5;
const MEMO_MAX = 200;
const MAX_AMOUNT = 999999999999;

/* ───────── 화면 요소 만들기 ───────── */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}
const button = (label, onclick, cls = 'btn', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);

let toastTimer;
function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

/* 아래에서 올라오는 창 */
const sheets = [];
function openSheet(title, build, { onClose, locked = false } = {}) {
  const body = h('div', { class: 'sheet-body' });
  const close = () => {
    const i = sheets.indexOf(sheet);
    if (i < 0) return;
    sheets.splice(i, 1);
    back.remove();
    document.body.classList.toggle('modal-open', sheets.length > 0);
    if (onClose) onClose();
  };
  const back = h('div', { class: 'sheet-back' },
    h('section', { class: 'sheet', role: 'dialog', 'aria-label': title },
      h('header', { class: 'sheet-head' }, h('h2', null, title), locked ? null : button('닫기', () => close(), 'link')),
      body));
  const sheet = { close };
  sheets.push(sheet);
  document.body.append(back);
  document.body.classList.add('modal-open');
  build(body, close);
  return sheet;
}
const closeAllSheets = () => [...sheets].reverse().forEach(s => s.close());

function ask(message, okLabel = '확인', danger = false) {
  return new Promise(resolve => {
    let answer = false;
    openSheet('확인', (body, close) => {
      body.append(
        h('p', { class: 'message' }, message),
        h('div', { class: 'row' },
          button('취소', close),
          button(okLabel, () => { answer = true; close(); }, danger ? 'btn danger' : 'btn primary')));
    }, { onClose: () => resolve(answer) });
  });
}

// 저장 등 시간이 걸리는 작업: 두 번 눌림 방지 + 오류 안내
async function run(btn, task) {
  if (btn) btn.disabled = true;
  try { await task(); }
  catch (err) { console.error(err); toast(err && err.userMessage ? err.userMessage : '처리하지 못했습니다. 휴대폰 저장 공간을 확인하고 다시 시도해 주세요.'); }
  finally { if (btn) btn.disabled = false; }
}
const userError = message => Object.assign(new Error(message), { userMessage: message });

function moneyInput(value, { allowEmpty = true } = {}) {
  const input = h('input', { type: 'text', inputMode: 'numeric', class: 'money', placeholder: '0', autocomplete: 'off' });
  const format = () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 12);
    input.value = digits === '' ? (allowEmpty ? '' : '0') : comma(Number(digits));
  };
  input.addEventListener('input', format);
  if (value !== null && value !== undefined) input.value = comma(value);
  input.amount = () => input.value === '' ? null : Number(input.value.replace(/\D/g, ''));
  return input;
}
const field = (label, ...nodes) => h('label', { class: 'field' }, h('span', null, label), nodes);

/* ───────── 공통 데이터 ───────── */
const holidayName = d => [HOLIDAYS[d], state.holidays[d]].filter(Boolean).join(', ');
const currentBook = () => state.bookId === 'emergency' ? state.open && state.open.book : state[state.bookId];

// 장부를 바꾸고 저장한다. 저장에 성공했을 때만 화면의 내용을 바꾼다.
let saveQueue = Promise.resolve();
function updateBook(bookId, change, photoChanges = {}) {
  const session = state.open;
  const job = saveQueue.then(async () => {
    if (bookId !== 'emergency') {
      const next = structuredClone(state[bookId]);
      change(next);
      await dbWrite({ set: { [bookId]: next }, ...photoChanges });
      state[bookId] = next;
    } else {
      if (!session || state.open !== session) throw userError('비상금이 잠겼습니다. 다시 열어 주세요.');
      const next = structuredClone(session.book);
      change(next);
      const vault = { ...state.vault, box: await sealBook(session.key, next) };
      await dbWrite({ set: { vault }, ...photoChanges });
      state.vault = vault;
      session.book = next;
    }
  });
  saveQueue = job.catch(() => {});
  return job;
}

/* ───────── 그리기 ───────── */
function render() {
  if (state.screen === 'book' && !currentBook()) state.screen = 'home';
  const view = document.getElementById('view');
  const screens = { home: homeScreen, book: bookScreen, stats: statsScreen, history: historyScreen, settings: settingsScreen };
  const withNav = state.screen !== 'book';
  view.replaceChildren(...[...screens[state.screen](), withNav ? bottomNav() : null].filter(Boolean));
  document.body.dataset.book = state.screen === 'book' ? state.bookId : '';
  document.body.dataset.screen = state.screen;
}

/* ───────── 아이콘 ───────── */
const ICONS = {
  home: ['M3 11.5 12 3.5l9 8V20a1.5 1.5 0 0 1-1.500 1.500H15V15H9v6.500H4.500A1.500 1.500 0 0 1 3 20z', true],
  stats: ['M3.500 12h4v9h-4zM10 4h4v17h-4zM16.500 9h4v12h-4z', true],
  history: ['M6 2.500h12A2 2 0 0 1 20 4.500v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM8 7v2h8V7zM8 11v2h8v-2zM8 15v2h5v-2z', true],
  settings: ['M10.300 2h3.400l.5 2.600 1.700.7 2.200-1.500 2.400 2.400-1.500 2.200.7 1.700 2.600.5v3.400l-2.600.5-.7 1.700 1.500 2.200-2.400 2.400-2.200-1.500-1.700.7-.5 2.600h-3.400l-.5-2.600-1.700-.7-2.200 1.500-2.400-2.4 1.500-2.200-.7-1.700-2.6-.5v-3.400l2.6-.5.7-1.700-1.5-2.200 2.4-2.400 2.2 1.500 1.700-.7zM12 8.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z', true],
  bell: ['M6 17V11a6 6 0 0 1 12 0v6l1.500 1.500h-15zM10 21a2.200 2.200 0 0 0 4 0', false],
  gear: null,
  calendar: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 10h18M8 2.500v5M16 2.500v5M7.500 14h1M11.500 14h1M15.500 14h1M7.500 17.500h1M11.500 17.500h1', false],
  down: ['M12 5v13M6 12.500l6 6 6-6', false],
  up: ['M12 19V6M6 11.500l6-6 6 6', false],
};
function icon(name) {
  const [d, filled] = ICONS[name] || ICONS.settings;
  const el = svg('svg', { viewBox: '0 0 24 24', class: `icon ${filled && name !== 'gear' ? 'filled' : 'lined'}`, 'aria-hidden': 'true' });
  el.append(svg('path', { d: ICONS[name] ? d : ICONS.settings[0], 'fill-rule': 'evenodd' }));
  return el;
}
function bottomNav() {
  const item = (id, label) => h('button', {
    type: 'button', class: state.screen === id ? 'nav-item on' : 'nav-item', 'data-nav': id,
    'aria-current': state.screen === id ? 'page' : null,
    onclick: () => {
      if (id === 'stats' || id === 'history') Object.assign(state, { month: todayStr().slice(0, 7), graphPick: null });
      if (id === 'home') state.homeMonth = todayStr().slice(0, 7);
      go(id);
    },
  }, icon(id), h('span', null, label));
  return h('nav', { class: 'bottom-nav' }, item('home', '홈'), item('stats', '통계'), item('history', '내역'), item('settings', '설정'));
}
function go(screen) {
  state.screen = screen;
  render();
  window.scrollTo(0, 0);
}
function topBar(title, ...right) {
  return h('header', { class: 'top' },
    button('‹ 처음', goHome, 'link'),
    h('h1', null, title),
    h('div', { class: 'top-right' }, right));
}
function goHome() {
  if (state.open) lockVault(); else go('home');
}

/* ───────── 첫 화면 ───────── */
function homeScreen() {
  const today = todayStr();
  const month = today.slice(0, 7);
  const [y, m] = today.split('-').map(Number);
  const sum = daySummary(state.main, today);
  const totals = totalsBetween(state.main.entries, `${month}-01`, ymd(y, m, daysInMonth(y, m)));
  const info = state.days[today] || {};
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const notes = notifications();
  const w = info.weather;

  const chip = (name, onclick, ...children) => h('button', { type: 'button', class: 'chip', 'aria-label': name, onclick }, children);
  const total = (cls, arrow, label, value) => h('div', { class: `month-total ${cls}` },
    h('span', { class: 'round' }, icon(arrow)),
    h('div', null, h('span', null, label), h('strong', null, comma(value), h('small', null, '원'))));
  const card = (cls, title, image, sub, onclick) => h('button', { type: 'button', class: `menu-card ${cls}`, onclick },
    h('img', { src: image, alt: '' }),
    h('span', { class: 'menu-title' }, title),
    h('span', { class: 'menu-sub' }, sub));
  const savings = daySummary(state.savings, today);

  return [
    h('header', { class: 'home-top' },
      h('img', { class: 'logo', src: 'logo.png', alt: '' }),
      h('div', { class: 'brand' },
        h('h1', null, '누리&열매', h('span', { class: 'heart', 'aria-hidden': 'true' }, '♥')),
        h('div', { class: 'chips' },
          chip(w ? `날씨 ${weatherText(w.code)[1]} ${Math.round(w.temp)}도, 새로고침` : '날씨 보기', () => loadWeather(),
            weatherBusy ? '날씨 확인 중…' : w ? `${weatherText(w.code)[0]} ${Math.round(w.temp)}°` : '🌤️ 날씨 보기'),
          chip('오늘 걸음수 입력', () => stepsSheet(today), `👟 ${comma(info.steps || 0)}`),
          chip('이번 달 누적 걸음 보기', () => monthStepsSheet(month), `월 ${comma(monthSteps(month))}`))),
      h('button', { type: 'button', class: 'top-icon bell', 'aria-label': notes.length ? `알림 ${notes.length}건` : '알림', onclick: notificationSheet },
        icon('bell'), notes.length ? h('span', { class: 'dot-new' }) : null),
      h('button', { type: 'button', class: 'top-icon gear', 'aria-label': '설정', onclick: () => go('settings') }, icon('gear'))),

    h('section', { class: 'summary' },
      h('img', { class: 'piggy', src: 'piggy.png', alt: '' }),
      h('button', { type: 'button', class: 'balance-now', onclick: () => openBookScreen('main') },
        h('span', null, '이번 달 잔액 ›'),
        sum.known ? h('strong', { class: comma(sum.closing).length > 9 ? 'long' : '' }, comma(sum.closing), h('small', null, '원'))
          : h('em', null, '가계부에서 현금 잔액을', h('br'), '입력해 주세요')),
      h('div', { class: 'month-totals' },
        total('income', 'down', '이번 달 수입', totals.income),
        total('expense', 'up', '이번 달 지출', totals.expense))),

    h('div', { class: 'menu-cards' },
      card('main', '가계부', 'wallet.png', sum.known ? '현금 내역을\n기록하세요' : '눌러서 현금 잔액을\n입력하세요', () => openBookScreen('main')),
      card('emergency', '비상금', 'safe.png', state.vault ? '눌러서 비밀번호를\n입력하세요' : '눌러서 비밀번호를\n만드세요', enterEmergency),
      card('savings', '적금', 'coin.svg', savings.known ? `모은 금액\n${shortWon(savings.closing)}원` : '눌러서 적금을\n기록하세요', () => openBookScreen('savings'))),

    !standalone ? h('p', { class: 'notice' }, '아이폰에서는 Safari 아래쪽 공유 버튼 → "홈 화면에 추가"를 한 뒤, 홈 화면 아이콘으로 열어서 기록하세요. Safari 화면에서 입력한 기록은 홈 화면 앱에 보이지 않을 수 있습니다.') : null,
    homeCalendar(),
  ];
}
function homeCalendar() {
  const [y, m] = state.homeMonth.split('-').map(Number);
  const move = delta => {
    state.homeMonth = delta === 0 ? todayStr().slice(0, 7) : new Date(Date.UTC(y, m - 1 + delta, 1, 12)).toISOString().slice(0, 7);
    render();
  };
  const first = ymd(y, m, 1);
  const start = addDays(first, -weekdayOf(first));
  const count = Math.ceil((weekdayOf(first) + daysInMonth(y, m)) / 7) * 7;
  const recorded = new Set(state.main.entries.map(e => e.date));
  const cells = Array.from({ length: count }, (_, i) => {
    const date = addDays(start, i);
    const inMonth = date.startsWith(state.homeMonth);
    const holiday = holidayName(date);
    const wd = weekdayOf(date);
    const cls = ['hday', !inMonth ? 'out-month' : holiday || wd === 0 ? 'red' : wd === 6 ? 'blue' : '',
      date === todayStr() ? 'today' : ''].join(' ');
    return h('button', {
      type: 'button', class: cls, 'data-date': date,
      'aria-label': `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${holiday}`,
      onclick: () => openBookScreen('main', date),
    },
      h('span', { class: 'num' }, Number(date.slice(8))),
      inMonth && holiday ? h('span', { class: 'hname' }, holiday.startsWith('대체') ? '대체휴일' : holiday) : null,
      inMonth && recorded.has(date) ? h('span', { class: 'mark' }) : null);
  });
  return h('section', { class: 'home-calendar' },
    h('div', { class: 'cal-head' },
      h('span', { class: 'cal-icon' }, icon('calendar')),
      h('h2', null, `${y}년 ${m}월`),
      button('‹', () => move(-1), 'cal-arrow', { 'aria-label': '이전 달' }),
      button('오늘', () => move(0), 'cal-today'),
      button('›', () => move(1), 'cal-arrow', { 'aria-label': '다음 달' })),
    h('div', { class: 'grid week' }, WEEKDAYS.map((d, i) => h('span', { class: i === 0 ? 'red' : i === 6 ? 'blue' : '' }, d))),
    h('div', { class: 'grid cal-body' }, cells),
    HOLIDAY_YEARS.includes(y) ? null : h('p', { class: 'muted small-text center' }, `${y}년 공휴일 정보는 설정에서 추가해 주세요.`));
}
function openBookScreen(id, date = todayStr()) {
  Object.assign(state, { bookId: id, tab: 'calendar', selected: date, month: date.slice(0, 7), graphPick: null });
  go('book');
}

/* ───────── 알림 (앱을 열었을 때 확인) ───────── */
function notifications() {
  const today = todayStr();
  const list = [];
  const hasData = state.main.entries.length > 0 || state.savings.entries.length > 0 || state.vault;
  if (hasData && (!state.meta.lastBackup || Date.now() - state.meta.lastBackup > 30 * 864e5)) {
    list.push({ text: state.meta.lastBackup ? '마지막 백업 후 30일이 지났습니다.' : '아직 백업한 적이 없습니다.', action: ['백업하러 가기', () => go('settings')] });
  }
  for (const id of ['main', 'savings']) {
    const s = daySummary(state[id], today);
    if (s.known && s.closing < 0) list.push({ text: `${BOOK_NAMES[id]} 잔액이 0원보다 적습니다.`, action: ['확인하기', () => openBookScreen(id)] });
  }
  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i);
    const name = holidayName(date);
    if (name) {
      list.push({ text: `${i === 0 ? '오늘은' : `${i}일 뒤 ${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일은`} ${name}입니다.` });
      break;
    }
  }
  return list;
}
function notificationSheet() {
  openSheet('알림', (body, close) => {
    const list = notifications();
    if (!list.length) body.append(h('p', { class: 'muted center' }, '새 알림이 없습니다.'));
    for (const n of list) {
      body.append(h('div', { class: 'note' }, h('p', null, n.text),
        n.action ? button(n.action[0], () => { close(); n.action[1](); }, 'btn small') : null));
    }
  });
}

/* ───────── 통계 · 내역 ───────── */
function listBookBar() {
  return h('nav', { class: 'segments' }, ['main', 'savings'].map(id =>
    button(BOOK_NAMES[id], () => { state.listBook = id; state.graphPick = null; render(); }, state.listBook === id ? 'seg on' : 'seg')));
}
function statsScreen() {
  return [topBar('통계'), listBookBar(), graphView(state[state.listBook])];
}
function historyScreen() {
  const book = state[state.listBook];
  const [y, m] = state.month.split('-').map(Number);
  const move = delta => { shiftMonth(delta); render(); };
  const list = book.entries.filter(e => e.date.startsWith(state.month))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const open = e => {
    Object.assign(state, { bookId: state.listBook, selected: e.date });
    entrySheet(e.type, e);
  };
  return [
    topBar('내역'),
    listBookBar(),
    h('section', { class: 'panel' },
      periodNav(`${y}년 ${m}월`, () => move(-1), () => move(1)),
      list.length === 0 ? h('p', { class: 'muted center' }, '이 달에는 기록이 없습니다.') : null,
      h('ul', { class: 'entries' }, list.map((e, i) => [
        i === 0 || list[i - 1].date !== e.date
          ? h('li', { class: 'date-head' }, `${Number(e.date.slice(5, 7))}월 ${Number(e.date.slice(8))}일 (${WEEKDAYS[weekdayOf(e.date)]})`) : null,
        h('li', null, h('button', { type: 'button', class: 'entry', onclick: () => open(e) },
          h('span', { class: 'entry-memo' }, e.memo || (e.type === 'in' ? '입금' : '출금'),
            e.photos.length ? h('small', null, ` 📎${e.photos.length}`) : null),
          h('strong', { class: e.type }, `${e.type === 'in' ? '+' : '−'}${won(e.amount)}`))),
      ])),
      h('p', { class: 'muted small-text center' }, '비상금 내역은 비상금 화면에서만 볼 수 있습니다.')),
  ];
}

/* ───────── 날씨 · 걸음수 ───────── */
function weatherText(code) {
  if (code === 0) return ['☀️', '맑음'];
  if (code <= 2) return ['🌤️', '구름 조금'];
  if (code === 3) return ['☁️', '흐림'];
  if (code === 45 || code === 48) return ['🌫️', '안개'];
  if (code >= 51 && code <= 57) return ['🌦️', '이슬비'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ['🌧️', '비'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['🌨️', '눈'];
  if (code >= 95) return ['⛈️', '천둥번개'];
  return ['🌡️', '날씨'];
}
let weatherBusy = false;
async function loadWeather() {
  if (weatherBusy) return;
  weatherBusy = true;
  if (state.screen === 'home') render();
  try {
    const pos = await new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(userError('이 기기에서는 위치를 알 수 없습니다'));
      navigator.geolocation.getCurrentPosition(resolve,
        () => reject(userError('위치 권한을 허용해 주세요')),
        { timeout: 15000, maximumAge: 600000 });
    });
    // 위치는 약 1km 단위로 흐리게 만들어 날씨 서비스에만 보낸다
    const url = 'https://api.open-meteo.com/v1/forecast'
      + `?latitude=${pos.coords.latitude.toFixed(2)}&longitude=${pos.coords.longitude.toFixed(2)}`
      + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1';
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`weather ${res.status}`);
    const j = await res.json();
    const weather = {
      temp: j.current.temperature_2m, code: j.current.weather_code,
      max: j.daily.temperature_2m_max[0], min: j.daily.temperature_2m_min[0], at: Date.now(),
    };
    await saveDay(todayStr(), { weather });
    await saveMeta({ weatherOn: true });
  } catch (err) {
    console.warn(err);
    toast(err.userMessage || '날씨를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.');
  } finally {
    weatherBusy = false;
    if (state.screen === 'home') render();
  }
}
async function saveDay(date, patch) {
  const days = { ...state.days, [date]: { ...state.days[date], ...patch } };
  await dbWrite({ set: { days } });
  state.days = days;
}
async function saveMeta(patch) {
  const meta = { ...state.meta, ...patch };
  await dbWrite({ set: { meta } });
  state.meta = meta;
}
// 이번 달에 입력한 걸음수의 합계
function monthDays(month) {
  return Object.keys(state.days).filter(d => d.startsWith(month) && Number.isInteger(state.days[d].steps)).sort();
}
const monthSteps = month => monthDays(month).reduce((sum, d) => sum + state.days[d].steps, 0);
function monthStepsSheet(month) {
  openSheet('이번 달 걸음수', body => {
    const dates = monthDays(month);
    body.append(
      h('p', { class: 'message' }, `날짜별로 입력한 걸음수를 더한 값입니다.\n합계 ${comma(monthSteps(month))}걸음`),
      h('ul', { class: 'entries' }, dates.map(d => h('li', { class: 'holiday-row' },
        h('span', null, `${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일`),
        h('strong', null, `${comma(state.days[d].steps)}걸음`)))),
      h('p', { class: 'muted' }, '다른 날짜의 걸음수는 가계부 달력에서 날짜를 고른 뒤 입력하세요.'));
  });
}
function stepsSheet(date) {
  openSheet('걸음수 입력', (body, close) => {
    const input = moneyInput(state.days[date] ? state.days[date].steps : null);
    const paste = button('복사한 숫자 붙여넣기', async () => {
      try {
        const text = await navigator.clipboard.readText();
        const n = Math.floor(Number(text.replace(/[,\s걸음보]/g, '')));
        if (!text.trim() || !Number.isFinite(n) || n < 0) return toast('복사한 내용에서 걸음수를 찾지 못했습니다.');
        input.value = comma(n);
      } catch { toast('붙여넣기를 허용하지 않았습니다. 직접 입력해 주세요.'); }
    });
    const save = button('저장', () => run(save, async () => {
      await saveDay(date, { steps: input.amount() === null ? undefined : input.amount() });
      close(); render();
    }), 'btn primary wide');
    body.append(field(`${date} 걸음수`, input), paste, save);
  });
}

/* ───────── 비상금 잠금 ───────── */
function enterEmergency() {
  if (!window.crypto || !crypto.subtle) return toast('보안 연결(https)에서만 비상금을 사용할 수 있습니다.');
  if (state.open) return openBookScreen('emergency');
  if (!state.vault) return setupSheet();
  unlockSheet();
}
function passwordInput(placeholder) {
  return h('input', { type: 'password', placeholder, autocomplete: 'off', autocapitalize: 'off', maxLength: 64 });
}
function newPasswordFields() {
  const a = passwordInput('6자 이상');
  const b = passwordInput('한 번 더 입력');
  return {
    nodes: [field('새 비밀번호', a), field('비밀번호 확인', b)],
    value() {
      if (a.value.length < 6) throw userError('비밀번호는 6자 이상이어야 합니다.');
      if (a.value !== b.value) throw userError('두 비밀번호가 서로 다릅니다.');
      return a.value;
    },
  };
}
function setupSheet() {
  openSheet('비상금 비밀번호 만들기', (body, close) => {
    const pw = newPasswordFields();
    const ok = button('만들기', () => run(ok, async () => {
      const made = await createVault(pw.value());
      await dbWrite({ set: { vault: made.vault } });
      state.vault = made.vault;
      close();
      recoverySheet(made.code, () => { state.open = { key: made.key, book: made.book }; openBookScreen('emergency'); });
    }), 'btn primary wide');
    body.append(h('p', { class: 'message' }, '비상금 내용과 영수증은 이 비밀번호로 암호화됩니다.'), ...pw.nodes, ok);
  });
}
function recoverySheet(code, done) {
  openSheet('복구코드를 보관하세요', (body, close) => {
    body.append(
      h('p', { class: 'message' }, '비밀번호를 잊었을 때 필요한 코드입니다. 지금만 보여 드립니다. 종이에 적어 안전한 곳에 보관하세요.'),
      h('p', { class: 'code' }, code),
      button('코드 복사', async () => {
        try { await navigator.clipboard.writeText(code); toast('복사했습니다. 안전한 곳에 붙여넣어 보관하세요.'); }
        catch { toast('복사하지 못했습니다. 직접 적어 주세요.'); }
      }),
      h('p', { class: 'message warn' }, '비밀번호와 복구코드를 모두 잃어버리면 비상금 기록은 누구도 되살릴 수 없습니다.'),
      button('적어 두었습니다', () => { close(); done(); }, 'btn primary wide'));
  }, { locked: true });
}
function unlockSheet() {
  openSheet('비상금 열기', (body, close) => {
    const input = passwordInput('비밀번호');
    const ok = button('열기', () => run(ok, async () => {
      let raw;
      try { raw = await unwrapRawKey(state.vault.pw, input.value); }
      catch { input.value = ''; throw userError('비밀번호가 맞지 않습니다.'); }
      const key = await importDataKey(raw);
      state.open = { key, book: await openBook(key, state.vault.box) };
      close();
      openBookScreen('emergency');
    }), 'btn primary wide');
    input.addEventListener('keydown', e => { if (e.key === 'Enter') ok.click(); });
    body.append(field('비밀번호', input), ok,
      button('비밀번호를 잊었어요', () => { close(); recoverSheet(); }, 'link center'));
    input.focus();
  });
}
function recoverSheet() {
  openSheet('복구코드로 새 비밀번호 만들기', (body, close) => {
    const code = h('input', { type: 'text', placeholder: 'XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', autocapitalize: 'characters' });
    const pw = newPasswordFields();
    const ok = button('비밀번호 바꾸기', () => run(ok, async () => {
      const next = pw.value();
      let raw;
      try { raw = await unwrapRawKey(state.vault.rc, cleanCode(code.value)); }
      catch { throw userError('복구코드가 맞지 않습니다.'); }
      const vault = { ...state.vault, pw: await wrapRawKey(raw, next) };
      await dbWrite({ set: { vault } });
      state.vault = vault;
      close();
      toast('새 비밀번호를 저장했습니다.');
    }), 'btn primary wide');
    body.append(field('복구코드', code), ...pw.nodes, ok);
  });
}
function changePasswordSheet() {
  openSheet('비상금 비밀번호 변경', (body, close) => {
    const old = passwordInput('현재 비밀번호');
    const pw = newPasswordFields();
    const ok = button('변경', () => run(ok, async () => {
      const next = pw.value();
      let raw;
      try { raw = await unwrapRawKey(state.vault.pw, old.value); }
      catch { throw userError('현재 비밀번호가 맞지 않습니다.'); }
      const vault = { ...state.vault, pw: await wrapRawKey(raw, next) };
      await dbWrite({ set: { vault } });
      state.vault = vault;
      close();
      toast('비밀번호를 변경했습니다.');
    }), 'btn primary wide');
    body.append(field('현재 비밀번호', old), ...pw.nodes, ok);
  });
}
function newRecoverySheet() {
  openSheet('새 복구코드 만들기', (body, close) => {
    const input = passwordInput('현재 비밀번호');
    const ok = button('만들기', () => run(ok, async () => {
      let raw;
      try { raw = await unwrapRawKey(state.vault.pw, input.value); }
      catch { throw userError('비밀번호가 맞지 않습니다.'); }
      const code = makeRecoveryCode();
      const vault = { ...state.vault, rc: await wrapRawKey(raw, cleanCode(code)) };
      await dbWrite({ set: { vault } });
      state.vault = vault;
      close();
      recoverySheet(code, () => {});
    }), 'btn primary wide');
    body.append(h('p', { class: 'message' }, '새 코드를 만들면 이전 복구코드는 사용할 수 없습니다.'), field('현재 비밀번호', input), ok);
  });
}
function lockVault() {
  state.open = null;
  closeAllSheets();
  state.bookId = 'main';
  go('home');
}

/* ───────── 장부 화면 ───────── */
function bookScreen() {
  const book = currentBook();
  const tab = (id, label) => button(label, () => { state.tab = id; render(); }, state.tab === id ? 'seg on' : 'seg');
  return [
    topBar(BOOK_NAMES[state.bookId], state.bookId === 'emergency' ? button('잠그기', lockVault, 'btn small') : null),
    h('nav', { class: 'segments' }, tab('calendar', '달력'), tab('graph', '그래프')),
    ...(state.tab === 'calendar' ? [calendarView(book), dayView(book)] : [graphView(book)]),
  ];
}
function shiftMonth(delta) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1, 12));
  state.month = d.toISOString().slice(0, 7);
}
function periodNav(label, onPrev, onNext) {
  return h('div', { class: 'period' },
    button('‹', onPrev, 'btn arrow', { 'aria-label': '이전' }),
    h('strong', null, label),
    button('›', onNext, 'btn arrow', { 'aria-label': '다음' }));
}
function calendarView(book) {
  const [y, m] = state.month.split('-').map(Number);
  const move = delta => {
    shiftMonth(delta);
    state.selected = state.month === todayStr().slice(0, 7) ? todayStr() : `${state.month}-01`;
    render();
  };
  const perDay = {};
  for (const e of book.entries) {
    if (e.date.startsWith(state.month)) {
      const t = perDay[e.date] || (perDay[e.date] = { in: 0, out: 0 });
      t[e.type] += e.amount;
    }
  }
  const cells = [];
  for (let i = 0; i < weekdayOf(`${state.month}-01`); i++) cells.push(h('span'));
  for (let d = 1; d <= daysInMonth(y, m); d++) {
    const date = ymd(y, m, d);
    const holiday = holidayName(date);
    const wd = weekdayOf(date);
    const t = perDay[date];
    const cls = ['day', holiday || wd === 0 ? 'red' : wd === 6 ? 'blue' : '',
      date === state.selected ? 'selected' : '', date === todayStr() ? 'today' : ''].join(' ');
    cells.push(h('button', {
      type: 'button', class: cls, 'data-date': date,
      'aria-label': `${m}월 ${d}일 ${holiday}`,
      onclick: () => { state.selected = date; render(); },
    },
      h('span', { class: 'num' }, d),
      holiday ? h('span', { class: 'hname' }, holiday.startsWith('대체') ? '대체휴일' : holiday) : null,
      t && t.in ? h('span', { class: 'amt in' }, `+${shortWon(t.in)}`) : null,
      t && t.out ? h('span', { class: 'amt out' }, `-${shortWon(t.out)}`) : null));
  }
  return h('section', { class: 'panel calendar' },
    periodNav(`${y}년 ${m}월`, () => move(-1), () => move(1)),
    h('div', { class: 'grid week' }, WEEKDAYS.map((w, i) => h('span', { class: i === 0 ? 'red' : i === 6 ? 'blue' : '' }, w))),
    h('div', { class: 'grid' }, cells),
    HOLIDAY_YEARS.includes(y) ? null : h('p', { class: 'muted small-text' }, `${y}년 공휴일 정보는 아직 없습니다. 설정에서 직접 추가할 수 있습니다.`));
}
function dayView(book) {
  const date = state.selected;
  const [, m, d] = date.split('-').map(Number);
  const sum = daySummary(book, date);
  const holiday = holidayName(date);
  const info = state.days[date] || {};
  const anchored = Object.prototype.hasOwnProperty.call(book.anchors, date);
  const list = book.entries.filter(e => e.date === date).sort((a, b) => a.createdAt - b.createdAt);
  const line = (label, value, cls = '') => h('div', { class: `line ${cls}` }, h('span', null, label), h('strong', null, value));

  return h('section', { class: 'panel' },
    h('h2', null, `${m}월 ${d}일 (${WEEKDAYS[weekdayOf(date)]})`, holiday ? h('span', { class: 'badge holiday' }, holiday) : null),
    h('p', { class: 'day-info' },
      info.weather ? h('span', null, `${weatherText(info.weather.code)[0]} ${Math.round(info.weather.min)}° / ${Math.round(info.weather.max)}°`) : null,
      button(Number.isInteger(info.steps) ? `👟 ${comma(info.steps)}걸음` : '👟 걸음수 입력', () => stepsSheet(date), 'link')),
    h('div', { class: 'balance' },
      line(anchored ? '시작 잔액 (직접 입력)' : '이월 잔액', sum.known ? won(sum.opening) : '—'),
      line('입금', `+ ${won(sum.income)}`, 'in'),
      line('출금', `− ${won(sum.expense)}`, 'out'),
      line('최종 잔액', sum.known ? won(sum.closing) : '—', sum.known && sum.closing < 0 ? 'total negative' : 'total')),
    !sum.known ? h('p', { class: 'notice' }, '현금 잔액을 입력하면 그날부터 잔액이 계산되어 다음 날로 이월됩니다.') : null,
    sum.known && sum.closing < 0 ? h('p', { class: 'notice' }, '잔액이 0원보다 적습니다. 빠진 입금이 있는지 확인해 주세요.') : null,
    button(anchored ? '입력한 잔액 수정' : '현금 잔액 입력', () => balanceSheet(date), 'btn wide'),
    h('ul', { class: 'entries' }, list.map(e => h('li', null,
      h('button', { type: 'button', class: 'entry', onclick: () => entrySheet(e.type, e) },
        h('span', { class: 'entry-memo' }, e.memo || (e.type === 'in' ? '입금' : '출금'),
          e.photos.length ? h('small', null, ` 📎${e.photos.length}`) : null),
        h('strong', { class: e.type }, `${e.type === 'in' ? '+' : '−'}${won(e.amount)}`))))),
    list.length === 0 ? h('p', { class: 'muted center' }, '기록이 없습니다.') : null,
    h('div', { class: 'add-bar' },
      button('+ 입금', () => entrySheet('in'), 'btn big in'),
      button('− 출금', () => entrySheet('out'), 'btn big out')));
}

function balanceSheet(date) {
  const bookId = state.bookId;
  const book = currentBook();
  const has = Object.prototype.hasOwnProperty.call(book.anchors, date);
  openSheet('현금 잔액 입력', (body, close) => {
    const current = daySummary(book, date);
    const input = moneyInput(has ? book.anchors[date] : current.known ? current.opening : null);
    const save = button('저장', () => run(save, async () => {
      const amount = input.amount();
      if (amount === null) throw userError('잔액을 입력해 주세요. 없으면 0을 입력하세요.');
      await updateBook(bookId, b => { b.anchors[date] = amount; });
      close(); render();
    }), 'btn primary wide');
    body.append(
      h('p', { class: 'message' }, `${date}의 입금·출금을 반영하기 전에 가지고 있던 현금을 입력하세요. 이 날부터 다시 계산합니다.`),
      field('시작 잔액 (원)', input), save);
    if (has) {
      const del = button('직접 입력한 잔액 지우기', async () => {
        if (!await ask('이 날 직접 입력한 잔액을 지울까요? 이전 날짜에서 이월되는 방식으로 돌아갑니다.', '지우기', true)) return;
        run(del, async () => {
          await updateBook(bookId, b => { delete b.anchors[date]; });
          close(); render();
        });
      }, 'link center danger-text');
      body.append(del);
    }
  });
}

/* ───────── 입금 · 출금 입력 ───────── */
async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.75));
    if (!blob) throw new Error('compress failed');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
async function loadPhoto(id, key) {
  const p = await dbGetPhoto(id);
  if (!p) return null;
  const bytes = p.iv ? await unseal(key, p) : p.data;
  return new Blob([bytes], { type: 'image/jpeg' });
}

function entrySheet(initialType, entry) {
  const bookId = state.bookId;
  const key = bookId === 'emergency' ? state.open.key : null;
  let type = initialType;
  let loading = 0;
  let closed = false;
  const photos = entry ? entry.photos.map(id => ({ id, url: null, blob: null })) : [];
  const urls = [];
  const makeUrl = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

  openSheet(entry ? '내역 수정' : '새 내역', (body, close) => {
    const typeBar = h('div', { class: 'segments' });
    const drawType = () => typeBar.replaceChildren(
      ...[['in', '입금'], ['out', '출금']].map(([id, label]) =>
        button(label, () => { type = id; drawType(); }, type === id ? `seg on ${id}` : 'seg')));
    drawType();

    const date = h('input', { type: 'date', value: entry ? entry.date : state.selected, min: '2000-01-01', max: '2099-12-31' });
    const amount = moneyInput(entry ? entry.amount : null);
    const counter = h('small', { class: 'muted' });
    const memo = h('textarea', { rows: 3, maxLength: MEMO_MAX, placeholder: '어디에 사용했는지 적어 주세요', value: entry ? entry.memo : '' });
    const count = () => { counter.textContent = `${memo.value.length} / ${MEMO_MAX}자`; };
    memo.addEventListener('input', count);
    count();

    const thumbs = h('div', { class: 'thumbs' });
    const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    const drawPhotos = () => thumbs.replaceChildren(
      ...photos.map((p, i) => h('div', { class: 'thumb' },
        p.url ? h('img', { src: p.url, alt: `영수증 ${i + 1}`, onclick: () => viewPhoto(p.url) }) : h('span', { class: 'muted' }, p.missing ? '사진 없음' : '…'),
        button('×', async () => {
          if (!await ask('이 사진을 뺄까요? 저장을 눌러야 반영됩니다.', '빼기', true)) return;
          photos.splice(photos.indexOf(p), 1);
          drawPhotos();
        }, 'remove', { 'aria-label': '사진 삭제' }))),
      photos.length < MAX_PHOTOS
        ? button(loading ? '처리 중…' : `📷 영수증\n${photos.length}/${MAX_PHOTOS}`, () => { pickingUntil = Date.now() + 5 * 60000; picker.click(); }, 'add-photo', { disabled: loading > 0 })
        : null,
      picker);
    picker.addEventListener('change', async () => {
      const files = [...picker.files];
      picker.value = '';
      pickingUntil = 0;
      const room = MAX_PHOTOS - photos.length;
      if (files.length > room) toast(`사진은 ${MAX_PHOTOS}장까지 첨부할 수 있습니다.`);
      loading++;
      drawPhotos();
      for (const file of files.slice(0, room)) {
        try {
          const blob = await compressImage(file);
          if (closed) return;
          if (photos.length < MAX_PHOTOS) photos.push({ id: null, blob, url: makeUrl(blob) });
        } catch { toast('열 수 없는 사진이 있습니다.'); }
      }
      loading--;
      drawPhotos();
    });
    drawPhotos();
    photos.forEach(async p => {
      try {
        const blob = await loadPhoto(p.id, key);
        if (closed) return;
        if (blob) p.url = makeUrl(blob); else p.missing = true;
      } catch { p.missing = true; }
      drawPhotos();
    });

    const save = button('저장', () => run(save, async () => {
      if (loading) throw userError('사진을 처리하고 있습니다. 잠시만 기다려 주세요.');
      const value = amount.amount();
      if (!value || value > MAX_AMOUNT) throw userError('금액을 입력해 주세요.');
      if (!isDateStr(date.value)) throw userError('날짜를 선택해 주세요.');
      const added = [];
      const ids = [];
      for (const p of photos) {
        if (p.id) { ids.push(p.id); continue; }
        const id = newId();
        const bytes = await p.blob.arrayBuffer();
        added.push(key ? { id, ...await seal(key, bytes) } : { id, data: bytes });
        ids.push(id);
      }
      const removed = entry ? entry.photos.filter(id => !ids.includes(id)) : [];
      const next = {
        id: entry ? entry.id : newId(), date: date.value, type, amount: value,
        memo: memo.value.trim(), photos: ids, createdAt: entry ? entry.createdAt : Date.now(),
      };
      await updateBook(bookId, b => {
        const i = b.entries.findIndex(e => e.id === next.id);
        if (i >= 0) b.entries[i] = next; else b.entries.push(next);
      }, { addPhotos: added, removePhotos: removed });
      state.selected = next.date;
      state.month = next.date.slice(0, 7);
      close(); render();
      toast('저장했습니다.');
    }), 'btn primary wide');

    body.append(typeBar, field('날짜', date), field('금액 (원)', amount),
      field('사용처 메모', memo, counter),
      h('div', { class: 'field' }, h('span', null, '영수증 사진 (최대 5장)'), thumbs),
      save);

    if (entry) {
      const del = button('이 내역 삭제', async () => {
        if (!await ask('이 내역과 첨부한 사진을 삭제할까요? 되돌릴 수 없습니다.', '삭제', true)) return;
        run(del, async () => {
          await updateBook(bookId, b => { b.entries = b.entries.filter(e => e.id !== entry.id); }, { removePhotos: entry.photos });
          close(); render();
        });
      }, 'link center danger-text');
      body.append(del);
    }
  }, { onClose: () => { closed = true; urls.forEach(u => URL.revokeObjectURL(u)); } });
}
function viewPhoto(url) {
  openSheet('영수증', body => body.append(h('img', { class: 'full-photo', src: url, alt: '영수증 사진' })));
}

/* ───────── 그래프 ───────── */
function graphData(book) {
  const [y, m] = state.month.split('-').map(Number);
  const make = (label, title, from, to) => ({ label, title, ...totalsBetween(book.entries, from, to) });
  if (state.graphUnit === 'month') {
    return Array.from({ length: 12 }, (_, i) =>
      make(`${i + 1}`, `${i + 1}월`, ymd(y, i + 1, 1), ymd(y, i + 1, daysInMonth(y, i + 1))));
  }
  const last = daysInMonth(y, m);
  if (state.graphUnit === 'day') {
    return Array.from({ length: last }, (_, i) => make(`${i + 1}`, `${m}월 ${i + 1}일`, ymd(y, m, i + 1), ymd(y, m, i + 1)));
  }
  const weeks = [];
  for (let start = 1; start <= last;) {
    const end = Math.min(last, start + 6 - weekdayOf(ymd(y, m, start)));
    const n = weeks.length + 1;
    weeks.push(make(`${n}주`, `${n}주 (${m}/${start}~${m}/${end})`, ymd(y, m, start), ymd(y, m, end)));
    start = end + 1;
  }
  return weeks;
}
function svg(tag, attrs, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
function niceMax(v) {
  if (v <= 0) return 10000;
  const unit = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 2, 4, 5, 8, 10].map(s => s * unit).find(s => s >= v);
}
function barPath(x, base, w, height) {
  const r = Math.min(4, w / 2, height);
  return `M${x},${base}V${base - height + r}Q${x},${base - height} ${x + r},${base - height}H${x + w - r}Q${x + w},${base - height} ${x + w},${base - height + r}V${base}Z`;
}
function barChart(data) {
  const slot = state.graphUnit === 'day' ? 24 : state.graphUnit === 'month' ? 38 : 56;
  const H = 220, top = 10, base = H - 24;
  const W = Math.max(300, data.length * slot);
  const step = W / data.length;
  const max = niceMax(Math.max(...data.map(d => Math.max(d.income, d.expense))));
  const barW = Math.min(16, (step - 6) / 2);
  const y = v => base - (v / max) * (base - top);

  const plot = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '입금과 출금 막대그래프' });
  for (const f of [0, 0.5, 1]) plot.append(svg('line', { x1: 0, x2: W, y1: y(max * f), y2: y(max * f), class: 'gridline' }));
  data.forEach((d, i) => {
    const cx = i * step + step / 2;
    const picked = state.graphPick === i;
    if (picked) plot.append(svg('rect', { x: i * step, y: 0, width: step, height: base, class: 'pick' }));
    [['in', d.income, cx - barW - 1], ['out', d.expense, cx + 1]].forEach(([cls, v, x]) => {
      if (v > 0) plot.append(svg('path', { d: barPath(x, base, barW, Math.max(2, base - y(v))), class: `bar ${cls}` }));
    });
    const label = svg('text', { x: cx, y: H - 7, 'text-anchor': 'middle', class: 'axis' });
    label.textContent = d.label;
    const hit = svg('rect', { x: i * step, y: 0, width: step, height: H, fill: 'transparent', 'data-index': i });
    hit.addEventListener('click', () => { state.graphPick = i; render(); });
    plot.append(label, hit);
  });
  const axis = h('div', { class: 'y-axis', 'aria-hidden': 'true' },
    [1, 0.5, 0].map(f => h('span', null, shortWon(max * f))));
  const scroller = h('div', { class: 'chart-scroll' }, plot);
  // 선택한 막대나 오늘이 보이도록 이동
  const [ty, tm, td] = todayStr().split('-').map(Number);
  const focus = state.graphPick !== null ? state.graphPick
    : state.graphUnit === 'day' && state.month === todayStr().slice(0, 7) ? td - 1 : 0;
  requestAnimationFrame(() => { scroller.scrollLeft = focus * step - scroller.clientWidth / 2; });
  return h('div', { class: 'chart' }, axis, scroller);
}
function graphView(book) {
  const [y, m] = state.month.split('-').map(Number);
  const yearly = state.graphUnit === 'month';
  const move = delta => { shiftMonth(yearly ? delta * 12 : delta); state.graphPick = null; state.selected = `${state.month}-01`; render(); };
  const unit = (id, label) => button(label, () => { state.graphUnit = id; state.graphPick = null; render(); }, state.graphUnit === id ? 'seg on' : 'seg');
  const data = graphData(book);
  const income = data.reduce((s, d) => s + d.income, 0);
  const expense = data.reduce((s, d) => s + d.expense, 0);
  const pick = state.graphPick !== null ? data[state.graphPick] : null;
  const rows = data.filter(d => d.income || d.expense);

  return h('section', { class: 'panel' },
    h('nav', { class: 'segments' }, unit('day', '일별'), unit('week', '주별'), unit('month', '월별')),
    periodNav(yearly ? `${y}년` : `${y}년 ${m}월`, () => move(-1), () => move(1)),
    h('div', { class: 'totals' },
      h('div', null, h('span', null, h('i', { class: 'dot in' }), '입금 합계'), h('strong', null, won(income))),
      h('div', null, h('span', null, h('i', { class: 'dot out' }), '출금 합계'), h('strong', null, won(expense)))),
    rows.length === 0 ? h('p', { class: 'muted center' }, '이 기간에는 기록이 없습니다.') : [
      barChart(data),
      h('p', { class: 'readout', 'aria-live': 'polite' }, pick
        ? `${pick.title} · 입금 ${won(pick.income)} · 출금 ${won(pick.expense)}`
        : '막대를 누르면 금액을 보여줍니다.'),
      h('table', null,
        h('thead', null, h('tr', null, h('th', null, '기간'), h('th', null, '입금'), h('th', null, '출금'))),
        h('tbody', null, rows.map(d => h('tr', null, h('td', null, d.title), h('td', null, comma(d.income)), h('td', null, comma(d.expense)))))),
    ]);
}

/* ───────── 설정 ───────── */
function settingsScreen() {
  const custom = Object.keys(state.holidays).sort();
  const hDate = h('input', { type: 'date', value: todayStr() });
  const hName = h('input', { type: 'text', placeholder: '예: 임시공휴일', maxLength: 20 });
  const add = button('휴일 추가', () => run(add, async () => {
    if (!isDateStr(hDate.value) || !hName.value.trim()) throw userError('날짜와 이름을 입력해 주세요.');
    const holidays = { ...state.holidays, [hDate.value]: hName.value.trim() };
    await dbWrite({ set: { holidays } });
    state.holidays = holidays;
    render();
  }), 'btn wide');

  const picker = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  picker.addEventListener('change', () => {
    const file = picker.files[0];
    picker.value = '';
    if (file) restore(file);
  });

  return [
    topBar('설정'),
    h('section', { class: 'panel' },
      h('h2', null, '백업과 복원'),
      h('p', { class: 'message' }, '기록은 이 휴대폰 안에만 저장됩니다. 앱을 지우거나 휴대폰을 바꾸기 전에 꼭 백업해서 "파일" 앱의 iCloud Drive 등에 보관하세요.'),
      h('p', { class: 'muted' }, state.meta.lastBackup ? `마지막 백업: ${new Date(state.meta.lastBackup).toLocaleDateString('ko-KR')}` : '아직 백업한 적이 없습니다.'),
      button('백업 파일 만들기', backup, 'btn primary wide'),
      button('백업 파일에서 복원', () => picker.click(), 'btn wide'),
      picker,
      h('p', { class: 'muted small-text' }, '가계부·적금 내용과 사진은 백업 파일에 암호 없이 담깁니다. 비상금은 암호화된 상태로 담기며, 복원 후 백업 당시의 비밀번호가 필요합니다.')),
    h('section', { class: 'panel' },
      h('h2', null, '휴일 직접 추가'),
      field('날짜', hDate), field('이름', hName), add,
      h('ul', { class: 'entries' }, custom.map(d => h('li', { class: 'holiday-row' },
        h('span', null, `${d} ${state.holidays[d]}`),
        button('삭제', async () => {
          if (!await ask(`${d} ${state.holidays[d]}을(를) 삭제할까요?`, '삭제', true)) return;
          run(null, async () => {
            const holidays = { ...state.holidays };
            delete holidays[d];
            await dbWrite({ set: { holidays } });
            state.holidays = holidays;
            render();
          });
        }, 'link danger-text'))))),
    state.vault ? h('section', { class: 'panel' },
      h('h2', null, '비상금'),
      button('비밀번호 변경', changePasswordSheet, 'btn wide'),
      button('새 복구코드 만들기', newRecoverySheet, 'btn wide'),
      button('비상금 전체 초기화', resetVault, 'link center danger-text')) : null,
    h('p', { class: 'muted small-text center' }, '날씨 자료: Open-Meteo.com (CC BY 4.0)'),
  ];
}
async function resetVault() {
  if (!await ask('비상금의 모든 기록과 영수증 사진을 삭제합니다. 되돌릴 수 없습니다. 계속할까요?', '계속', true)) return;
  if (!await ask('정말 삭제할까요? 마지막 확인입니다.', '모두 삭제', true)) return;
  run(null, async () => {
    const photos = await dbAllPhotos();
    await dbWrite({ remove: ['vault'], removePhotos: photos.filter(p => p.iv).map(p => p.id) });
    state.vault = null;
    render();
    toast('비상금을 초기화했습니다.');
  });
}
function backup() {
  openSheet('백업', async body => {
    body.append(h('p', { class: 'message' }, '백업 파일을 만들고 있습니다…'));
    try {
      const blob = await makeBackupBlob();
      const file = new File([blob], `가계부백업_${todayStr()}.json`, { type: 'application/json' });
      const save = button('파일 저장하기', () => run(save, async () => {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file] }); }
          catch (err) { if (err.name === 'AbortError') return; throw err; }
        } else {
          const url = URL.createObjectURL(file);
          h('a', { href: url, download: file.name }).click();
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
        await saveMeta({ lastBackup: Date.now() });
        render();
      }), 'btn primary wide');
      body.replaceChildren(
        h('p', { class: 'message' }, `파일이 준비되었습니다 (${(file.size / 1048576).toFixed(1)}MB). 아래 버튼을 누르고 "파일에 저장"을 선택하세요.`),
        save);
    } catch (err) {
      console.error(err);
      body.replaceChildren(h('p', { class: 'message warn' }, '백업 파일을 만들지 못했습니다.'));
    }
  });
}
async function restore(file) {
  let data;
  try { data = readBackup(await file.text()); }
  catch (err) { console.warn(err); return toast(err.message || '파일을 읽지 못했습니다.'); }
  const when = data.createdAt ? new Date(data.createdAt).toLocaleString('ko-KR') : '알 수 없음';
  if (!await ask(`백업 날짜: ${when}\n내역: 가계부 ${data.set.main.entries.length}건${data.set.vault ? ' + 비상금' : ''}\n\n지금 휴대폰의 기록을 모두 지우고 이 백업으로 바꿉니다.`, '복원', true)) return;
  run(null, async () => {
    await dbWrite({ clearAll: true, set: { ...data.set, meta: state.meta }, addPhotos: data.photos });
    await loadAll();
    go('home');
    toast('복원했습니다.');
  });
}

/* ───────── 시작 ───────── */
async function loadAll() {
  const [main, savings, vault, days, holidays, meta] = await Promise.all(['main', 'savings', 'vault', 'days', 'holidays', 'meta'].map(dbGet));
  Object.assign(state, { main: main || emptyBook(), savings: savings || emptyBook(), vault: vault || null, days: days || {}, holidays: holidays || {}, meta: meta || {}, open: null });
}
function refreshWeatherIfOld() {
  const w = (state.days[todayStr()] || {}).weather;
  if (state.meta.weatherOn && navigator.onLine && (!w || Date.now() - w.at > 3 * 3600e3)) loadWeather();
}

// 다른 앱으로 나가면 비상금 화면을 가리고, 1분이 지나면 잠근다
let hiddenAt = 0;
let pickingUntil = 0;   // 사진을 고르는 동안은 최대 5분까지 기다린다
let lastDay = todayStr();
let lockTimer;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (state.open) {
      document.body.classList.add('privacy');
      if (Date.now() > pickingUntil) lockTimer = setTimeout(lockVault, 60000);
    }
    return;
  }
  clearTimeout(lockTimer);
  const limit = Date.now() < pickingUntil ? 5 * 60000 : 60000;
  if (state.open && Date.now() - hiddenAt >= limit) lockVault();
  document.body.classList.remove('privacy');
  if (lastDay !== todayStr()) {
    if (state.selected === lastDay) { state.selected = todayStr(); state.month = todayStr().slice(0, 7); }
    lastDay = todayStr();
    if (!sheets.length) render();
  }
  if (state.screen === 'home') refreshWeatherIfOld();
});

(async function start() {
  try {
    await loadAll();
  } catch (err) {
    console.error(err);
    document.getElementById('view').replaceChildren(h('p', { class: 'notice' }, '저장소를 열 수 없습니다. 개인정보 보호 브라우징을 끄고 다시 열어 주세요.'));
    return;
  }
  render();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(err => console.warn(err));
  refreshWeatherIfOld();
})();
