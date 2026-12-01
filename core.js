// 날짜 · 금액 · 잔액 계산 · 암호화 · 저장소 (화면과 무관한 기능)

/* ───────── 날짜 ───────── */
const pad2 = n => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
function todayStr() {
  const d = new Date();
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
function addDays(s, n) {
  const d = parseDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = s => parseDate(s).getUTCDay();
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
const isDateStr = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseDate(s)) && parseDate(s).toISOString().slice(0, 10) === s;

/* ───────── 금액 ───────── */
const comma = n => Math.round(n).toLocaleString('ko-KR');
const won = n => `${comma(n)}원`;
// 달력 칸처럼 좁은 곳에 쓰는 짧은 표기
function shortWon(n) {
  const a = Math.abs(n);
  const cut = v => String(Math.floor(v * 10) / 10);
  if (a >= 1e8) return `${cut(n / 1e8)}억`;
  if (a >= 1e4) return `${a >= 1e6 ? comma(Math.floor(n / 1e4)) : cut(n / 1e4)}만`;
  return comma(n);
}

/* ───────── 잔액 계산 ─────────
   book = { entries: [{date, type:'in'|'out', amount}], anchors: {날짜: 시작잔액} }
   가장 최근에 입력한 잔액(그 날의 시작 금액)에서 출발해 입금을 더하고 출금을 뺀다. */
function daySummary(book, date) {
  let anchorDate = null;
  for (const d in book.anchors) {
    if (d <= date && (anchorDate === null || d > anchorDate)) anchorDate = d;
  }
  let income = 0, expense = 0;
  let carried = anchorDate === null ? 0 : book.anchors[anchorDate];
  for (const e of book.entries) {
    const signed = e.type === 'in' ? e.amount : -e.amount;
    if (e.date === date) {
      if (e.type === 'in') income += e.amount; else expense += e.amount;
    } else if (anchorDate !== null && e.date >= anchorDate && e.date < date) {
      carried += signed;
    }
  }
  const known = anchorDate !== null;
  return {
    known,
    anchorDate,
    opening: known ? carried : null,
    income,
    expense,
    closing: known ? carried + income - expense : null,
  };
}

function totalsBetween(entries, from, to) {
  let income = 0, expense = 0;
  for (const e of entries) {
    if (e.date >= from && e.date <= to) {
      if (e.type === 'in') income += e.amount; else expense += e.amount;
    }
  }
  return { income, expense };
}

const emptyBook = () => ({ entries: [], anchors: {} });
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');

/* ───────── 비상금 암호화 ─────────
   무작위 열쇠로 내용을 잠그고, 그 열쇠를 비밀번호와 복구코드로 각각 한 번 더 잠근다. */
const PBKDF2_ROUNDS = 310000;
const enc = new TextEncoder();
const dec = new TextDecoder();

async function deriveKey(secret, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ROUNDS, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv, data };
}
const unseal = (key, box) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.iv }, key, box.data);

async function wrapRawKey(raw, secret) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const box = await seal(await deriveKey(secret, salt), raw);
  return { salt, iv: box.iv, data: box.data };
}
const unwrapRawKey = async (wrap, secret) => unseal(await deriveKey(secret, wrap.salt), wrap);
const importDataKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

function makeRecoveryCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0,O,1,I 제외 (32자)
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => chars[b % 32]).join('').match(/.{4}/g).join('-');
}
const cleanCode = s => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

const sealBook = (key, book) => seal(key, enc.encode(JSON.stringify(book)));
const openBook = async (key, box) => JSON.parse(dec.decode(await unseal(key, box)));

async function createVault(password) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const code = makeRecoveryCode();
  const key = await importDataKey(raw);
  const book = emptyBook();
  const vault = {
    pw: await wrapRawKey(raw, password),
    rc: await wrapRawKey(raw, cleanCode(code)),
    box: await sealBook(key, book),
  };
  return { vault, key, book, code };
}

/* ───────── 저장소 (휴대폰 안 IndexedDB) ───────── */
const DB_NAME = 'cashbook';
let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('kv');
        req.result.createObjectStore('photos', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        req.result.onclose = () => { dbPromise = null; };
        resolve(req.result);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}
async function dbRead(store, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = fn(db.transaction(store).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const dbGet = key => dbRead('kv', s => s.get(key));
const dbGetPhoto = id => dbRead('photos', s => s.get(id));
const dbAllPhotos = () => dbRead('photos', s => s.getAll());

// 여러 변경을 한 번에 저장 (중간에 실패하면 전부 취소)
async function dbWrite({ set = {}, remove = [], addPhotos = [], removePhotos = [], clearAll = false }) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['kv', 'photos'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('저장 실패'));
    const kv = tx.objectStore('kv');
    const photos = tx.objectStore('photos');
    if (clearAll) { kv.clear(); photos.clear(); }
    for (const k in set) kv.put(set[k], k);
    remove.forEach(k => kv.delete(k));
    addPhotos.forEach(p => photos.put(p));
    removePhotos.forEach(id => photos.delete(id));
  });
}

/* ───────── 백업 파일 ───────── */
function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const binaryReplacer = (k, v) => (v instanceof ArrayBuffer || v instanceof Uint8Array) ? { $b: toB64(v) } : v;
const binaryReviver = (k, v) => (v && typeof v === 'object' && typeof v.$b === 'string') ? fromB64(v.$b) : v;

async function makeBackupBlob() {
  const [main, savings, vault, days, holidays] = await Promise.all(['main', 'savings', 'vault', 'days', 'holidays'].map(dbGet));
  const photos = await dbAllPhotos();
  const head = JSON.stringify({ app: 'cashbook', version: 1, createdAt: new Date().toISOString(), kv: { main, savings, vault, days, holidays } }, binaryReplacer);
  const parts = [head.slice(0, -1), ',"photos":['];
  photos.forEach((p, i) => parts.push((i ? ',' : '') + JSON.stringify(p, binaryReplacer)));
  parts.push(']}');
  return new Blob(parts, { type: 'application/json' });
}

function cleanBook(book) {
  const out = emptyBook();
  if (!book || !Array.isArray(book.entries) || typeof book.anchors !== 'object') throw new Error('가계부 내용이 올바르지 않습니다.');
  for (const e of book.entries) {
    if (!e || !isDateStr(e.date) || !['in', 'out'].includes(e.type) || !Number.isSafeInteger(e.amount) || e.amount < 0) {
      throw new Error('내역 중 올바르지 않은 항목이 있습니다.');
    }
    out.entries.push({
      id: String(e.id), date: e.date, type: e.type, amount: e.amount,
      memo: String(e.memo || ''), photos: Array.isArray(e.photos) ? e.photos.map(String).slice(0, 5) : [],
      createdAt: Number(e.createdAt) || 0,
    });
  }
  for (const d in book.anchors) {
    if (isDateStr(d) && Number.isSafeInteger(book.anchors[d])) out.anchors[d] = book.anchors[d];
  }
  return out;
}

// 백업 파일을 검사한다. 문제가 있으면 오류를 내고 기존 기록은 건드리지 않는다.
function readBackup(text) {
  let data;
  try { data = JSON.parse(text, binaryReviver); } catch { throw new Error('백업 파일이 아니거나 파일이 손상되었습니다.'); }
  if (!data || data.app !== 'cashbook' || data.version !== 1 || !data.kv || !Array.isArray(data.photos)) {
    throw new Error('이 가계부의 백업 파일이 아닙니다.');
  }
  const set = { main: cleanBook(data.kv.main || emptyBook()), savings: cleanBook(data.kv.savings || emptyBook()), days: data.kv.days || {}, holidays: data.kv.holidays || {} };
  const v = data.kv.vault;
  if (v) {
    const ok = [v.pw, v.rc].every(w => w && w.salt && w.iv && w.data) && v.box && v.box.iv && v.box.data;
    if (!ok) throw new Error('비상금 내용이 손상되었습니다.');
    set.vault = v;
  }
  for (const p of data.photos) {
    if (!p || typeof p.id !== 'string' || !(p.data instanceof Uint8Array)) throw new Error('사진 내용이 손상되었습니다.');
  }
  return { set, photos: data.photos, createdAt: data.createdAt };
}
