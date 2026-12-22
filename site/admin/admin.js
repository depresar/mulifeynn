/* =========================================================
   Админка mulifeyn (свой код, без сторонних систем; основа — админка Окутано)
   - «Страница»: сайт во фрейме; тексты правятся кликом, фото заменяются кликом.
     Правки вносятся прямо в site/index.html.
   - «Товары»: site/products.js (window.PRODUCTS) — карточки, окно редактирования, порядок перетаскиванием.
   - «Контакты и реквизиты»: window.CONTACTS в site/products.js — подставляются в меню, подвал и документы.
   - «Опубликовать»: изменённые файлы и новые фото — одним коммитом в GitHub,
     GitHub Actions выкладывает сайт в Yandex Cloud за 1–2 минуты.
   ========================================================= */
'use strict';

const REPO = 'depresar/mulifeynn';
const BRANCH = 'main';
const API = 'https://api.github.com/repos/' + REPO;
const ROOT = 'site/';                      // папка сайта в репозитории
const PAGE = ROOT + 'index.html';
const F_PRODUCTS = ROOT + 'products.js';
const IMG_MAX = 1600, IMG_QUALITY = 0.86;
const MAX_PHOTOS = 6;
const TOKEN_KEY = 'mf-admin-token';
const CATS = [['ring', 'Кольца', 'Кольцо'], ['bracelet', 'Браслеты', 'Браслет'], ['necklace', 'Ожерелья', 'Ожерелье'], ['earrings', 'Серьги', 'Серьги']];
const STATUSES = ['', 'самозанятая (плательщик налога на профессиональный доход)', 'индивидуальный предприниматель'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rub = (n) => Number(n || 0).toLocaleString('ru-RU') + ' р.';

let token = '';
const src0 = {};            // опубликованные тексты файлов (путь в репозитории → текст)
let products = [], products0 = [];
let contacts = {}, contacts0 = {};
let edits = null;           // правки страницы: { t: {номер блока: html}, i: {номер фото: путь} }
let pageScan = null;
const pending = new Map();  // путь на сайте (img/…) → Blob (новые фото)
const previews = new Map(); // путь на сайте → blob: URL

/* ---------- Сообщения ---------- */
let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}

/* =========================================================
   GitHub API
   ========================================================= */
async function gh(path, opts = {}) {
  const r = await fetch(path.startsWith('http') ? path : API + path, {
    method: opts.method || 'GET', body: opts.body, cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: opts.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {})
    }
  });
  if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
  return opts.raw ? r.text() : r.json();
}
const readFile = (path) => gh('/contents/' + path + '?ref=' + BRANCH + '&t=' + Date.now(), { raw: true });
const b64text = (s) => {
  const bytes = new TextEncoder().encode(s); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64blob = (blob) => new Promise((res, rej) => {
  const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob);
});
async function commitFiles(files, message) {
  const ref = await gh('/git/ref/heads/' + BRANCH);
  const head = await gh('/git/commits/' + ref.object.sha);
  const tree = [];
  for (const f of files) {
    const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify(f.blob ? { content: await b64blob(f.blob), encoding: 'base64' } : { content: b64text(f.text), encoding: 'base64' }) });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: head.tree.sha, tree }) });
  const commit = await gh('/git/commits', { method: 'POST', body: JSON.stringify({ message, tree: newTree.sha, parents: [ref.object.sha] }) });
  await gh('/git/refs/heads/' + BRANCH, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });
}

/* =========================================================
   products.js: window.CONTACTS = {...}; window.PRODUCTS = [ ... ];
   ========================================================= */
const CONTACTS_RE = /window\.CONTACTS = (\{.*\});/;
function splitProducts(text) {
  const a = text.indexOf('window.PRODUCTS = [');
  const b = text.indexOf('\n];', a);
  if (a < 0 || b < 0) throw new Error('Не удалось прочитать список товаров');
  return { head: text.slice(0, a), json: text.slice(a + 'window.PRODUCTS = '.length, b + 2), tail: text.slice(b + 3) };
}
const parseProducts = (text) => JSON.parse(splitProducts(text).json);
function parseContacts(text) {
  const m = text.match(CONTACTS_RE); if (!m) throw new Error('Не найден блок контактов');
  return JSON.parse(m[1]);
}
function buildProductsFile(list, c) {
  const s = splitProducts(src0[F_PRODUCTS]);
  const head = s.head.replace(CONTACTS_RE, 'window.CONTACTS = ' + JSON.stringify(c) + ';');
  return head + 'window.PRODUCTS = ' + JSON.stringify(list, null, 1) + ';' + s.tail;
}

/* =========================================================
   Страница: находим тексты и фото, которые можно править, с их точным местом в файле
   ========================================================= */
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'span', 'small', 'b', 'div', 'dt', 'dd', 'figcaption', 'blockquote', 'a', 'button']);
const VOID = new Set(['img', 'br', 'input', 'meta', 'link', 'source', 'hr', 'use', 'path', 'circle', 'wbr']);
const INLINE_OK = /<\/?(em|b|strong|i|br)\b[^>]*>/gi;
function scanPage(text) {
  const blocks = [], imgs = [], stack = [], els = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g;
  let m;
  while ((m = re.exec(text))) {
    const [tag, close, nameRaw] = m, name = nameRaw.toLowerCase(), at = m.index, end = at + tag.length;
    if (!close && (name === 'script' || name === 'style' || name === 'svg' || name === 'textarea' || name === 'template' || name === 'title')) {
      const c = text.toLowerCase().indexOf('</' + name, end); re.lastIndex = c < 0 ? text.length : c; continue;
    }
    if (!close && name === 'img') {
      if (/class="(loader|hdr|side|foot)/.test(tag) || /logo/.test(tag)) continue;
      const s = tag.match(/\ssrc="([^"]*)"/);
      if (s && !/\$\{/.test(s[1]) && /^img\//.test(s[1])) imgs.push({ at, tagEnd: end, srcAt: at + tag.indexOf(s[0]) + 6, src: s[1] });
      continue;
    }
    if (VOID.has(name)) continue;
    if (!close) { stack.push({ name, at, openEnd: end, tag }); continue; }
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].name === name) { const el = stack.splice(k)[0]; el.closeAt = at; el.end = end; els.push(el); break; }
    }
  }
  els.sort((a, b) => a.at - b.at);
  let taken = -1;
  for (const el of els) {
    if (el.at < taken || !TEXT_TAGS.has(el.name)) continue;
    if (/data-c=|data-doc|class="[^"]*\b(loader|toast|cookie|chk|card|ib|burger|video-note)\b|\sid="(toast|grid|filters|mq|docT|docBody|cartN|favN|sideCap)"/.test(el.tag)) continue;
    const inner = text.slice(el.openEnd, el.closeAt);
    if (/\$\{/.test(inner)) continue;
    let kind = '';
    if (el.name === 'a' || el.name === 'button') {
      if (/^\s*[^<\s][^<]*$/.test(inner)) kind = 'pop';
    } else if (el.name === 'div') {
      if (/^\s*[^<\s][^<]*$/.test(inner)) kind = 'text';
    } else if (!/</.test(inner.replace(INLINE_OK, '')) && inner.replace(INLINE_OK, '').trim()) kind = 'text';
    if (!kind) continue;
    blocks.push({ ...el, kind, inner });
    taken = el.end;
  }
  return { blocks, imgs };
}
function applyRanges(text, changes) {
  changes.sort((a, b) => b.from - a.from);
  for (const c of changes) text = text.slice(0, c.from) + c.value + text.slice(c.to);
  return text;
}
const pageDirty = () => !!edits && (Object.keys(edits.t).length > 0 || Object.keys(edits.i).length > 0);
function buildPage() {
  if (!pageDirty()) return src0[PAGE];
  const ch = [];
  for (const [i, html] of Object.entries(edits.t)) {
    const b = pageScan.blocks[i];
    ch.push({ from: b.openEnd, to: b.closeAt, value: b.kind === 'pop' ? esc(html) : html });
  }
  for (const [i, path] of Object.entries(edits.i)) { const im = pageScan.imgs[i]; ch.push({ from: im.srcAt, to: im.srcAt + im.src.length, value: path }); }
  return applyRanges(src0[PAGE], ch);
}
/* Страница для фрейма: тот же файл + метки data-ae / data-ai, чтобы знать, что правим */
function frameSource() {
  const text = src0[PAGE], ch = [];
  pageScan.blocks.forEach((b, i) => ch.push({ from: b.openEnd - 1, to: b.openEnd - 1, value: ` data-ae="${i}"` }));
  pageScan.imgs.forEach((im, i) => { const at = im.tagEnd - 1 - (text[im.tagEnd - 2] === '/' ? 1 : 0); ch.push({ from: at, to: at, value: ` data-ai="${i}"` }); });
  return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="/">' + applyRanges(text, ch);
}
/* чистим html из редактируемого блока: оставляем только перенос строки и курсив/жирный */
function cleanHtml(html) {
  return String(html)
    .replace(/<(div|p)[^>]*>/gi, '<br>').replace(/<\/(div|p)>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/<(\/?)([a-z0-9]+)([^>]*)>/gi, (m, c, t) => {
      t = t.toLowerCase();
      if (t === 'br') return '<br>';
      if (!['em', 'b', 'strong', 'i'].includes(t)) return '';
      return '<' + c + t + '>';
    })
    .replace(/^(\s|<br>)+|(\s|<br>)+$/g, '')
    .replace(/[ \t]{2,}/g, ' ');
}

/* =========================================================
   Вход и загрузка
   ========================================================= */
async function login(t) {
  token = t;
  const repo = await gh('');
  if (!repo.permissions || !repo.permissions.push) { const e = new Error('no push'); e.status = 403; throw e; }
}
async function boot() {
  let saved = '';
  try { saved = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { /* без хранилища */ }
  if (saved) { try { await login(saved); return start(); } catch (e) { /* ключ устарел */ } }
  $('#login').hidden = false;
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#token').value.trim(), err = $('#login-err');
  err.hidden = true;
  try {
    await login(t);
    try { localStorage.setItem(TOKEN_KEY, t); } catch (e2) { /* без хранилища */ }
    start();
  } catch (ex) {
    err.textContent = ex.status === 401 ? 'Ключ не подходит. Проверьте, что он скопирован целиком.'
      : ex.status === 403 || ex.status === 404 ? 'У этого ключа нет доступа к сайту. Нужен ключ с правом «Contents: Read and write» для репозитория mulifeynn.'
      : 'Не удалось связаться с GitHub. Проверьте интернет и попробуйте ещё раз.';
    err.hidden = false;
  }
});
async function loadAll() {
  const files = [F_PRODUCTS, PAGE];
  const res = await Promise.all(files.map(readFile));
  files.forEach((f, i) => { src0[f] = res[i]; });
  products0 = parseProducts(src0[F_PRODUCTS]); products = clone(products0);
  contacts0 = parseContacts(src0[F_PRODUCTS]); contacts = clone(contacts0);
  pageScan = scanPage(src0[PAGE]); edits = null;
}
async function start() {
  $('#login').hidden = true; $('#app').hidden = false;
  setStatus('Загрузка…');
  try { await loadAll(); } catch (e) { setStatus('Не удалось загрузить сайт'); toast('Ошибка загрузки: ' + e.message, 8000); return; }
  loadFrame(); renderAll(); updateDirty();
}
/* Свежий список с сайта + только те товары, что поменяли здесь */
function mergeProducts(remote) {
  const was = new Map(products0.map((p) => [String(p.id), JSON.stringify(p)]));
  const mine = new Map(products.map((p) => [String(p.id), p]));
  const changed = products.filter((p) => was.get(String(p.id)) !== JSON.stringify(p));
  const removed = new Set(products0.filter((p) => !mine.has(String(p.id))).map((p) => String(p.id)));
  const list = remote.filter((p) => !removed.has(String(p.id))).map((p) => changed.find((x) => String(x.id) === String(p.id)) || p);
  const fresh = changed.filter((c) => !list.some((p) => String(p.id) === String(c.id)));
  products = clone([...fresh, ...list]);
  return products;
}

/* ---------- Состояние ---------- */
const prodDirty = () => JSON.stringify(products) !== JSON.stringify(products0);
const contDirty = () => JSON.stringify(contacts) !== JSON.stringify(contacts0);
const isDirty = () => prodDirty() || contDirty() || pageDirty();
function setStatus(text, cls) { const s = $('#status'); s.textContent = text; s.className = 'status' + (cls ? ' ' + cls : ''); }
function updateDirty() {
  const d = isDirty();
  $('#publish').disabled = !d;
  setStatus(d ? 'Есть неопубликованные изменения' : 'Всё опубликовано', d ? 'is-dirty' : '');
}
window.addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- Вкладки и меню ---------- */
$$('.tab').forEach((tb) => tb.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('is-active', x === tb));
  $$('.pane').forEach((p) => (p.hidden = p.dataset.pane !== tb.dataset.tab));
}));
$('#menu-btn').addEventListener('click', () => ($('#menu').hidden = !$('#menu').hidden));
document.addEventListener('click', (e) => { if (!e.target.closest('#menu, #menu-btn')) $('#menu').hidden = true; });
$('#logout').addEventListener('click', () => {
  if (isDirty() && !window.confirm('Есть неопубликованные изменения. Выйти без публикации?')) return;
  try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* без хранилища */ }
  location.reload();
});
$('#discard').addEventListener('click', () => {
  $('#menu').hidden = true;
  if (!isDirty()) return toast('Неопубликованных изменений нет');
  if (!window.confirm('Отменить все неопубликованные изменения?')) return;
  products = clone(products0); contacts = clone(contacts0); edits = null; pending.clear();
  loadFrame(); renderAll(); updateDirty(); toast('Изменения отменены');
});

/* =========================================================
   Фото
   ========================================================= */
function pickFiles(multiple) {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = !!multiple;
    inp.onchange = () => res([...inp.files]); inp.click();
  });
}
async function compress(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, IMG_MAX / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let blob = await new Promise((r) => c.toBlob(r, 'image/webp', IMG_QUALITY)), ext = 'webp';
  if (!blob || blob.type !== 'image/webp') { blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', IMG_QUALITY)); ext = 'jpg'; }
  return { blob, ext };
}
/* folder — путь на сайте, например img/products/ (в репозитории — site/img/products/) */
async function addImage(file, folder) {
  toast('Обрабатываем фото…', 1500);
  const { blob, ext } = await compress(file);
  const d = new Date(), stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const path = folder + stamp + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  pending.set(path, blob); previews.set(path, URL.createObjectURL(blob));
  return path;
}
const src = (p) => (!p ? '' : previews.get(p) || '/' + p.replace(/^\//, ''));

/* =========================================================
   Страница: сайт во фрейме, правка кликом
   ========================================================= */
const frame = $('#frame');
function loadFrame() { frame.srcdoc = frameSource(); }
$$('#device button').forEach((b) => b.addEventListener('click', () => {
  $$('#device button').forEach((x) => x.classList.toggle('is-active', x === b));
  $('#stage').classList.toggle('is-mobile', b.dataset.device === 'mobile');
}));
const FRAME_CSS = `
  [data-ae] { outline: 1px dashed transparent; outline-offset: 3px; transition: outline-color .15s, background .15s; }
  [data-ae]:hover { outline-color: #B08A3E; background: rgba(176,138,62,.08); cursor: text; }
  [data-ae][data-pop]:hover { cursor: pointer; }
  [data-ae]:focus { outline: 2px solid #B08A3E; background: rgba(176,138,62,.12); }
  img[data-ai] { cursor: pointer; }
  img[data-ai]:hover { outline: 3px solid #B08A3E; outline-offset: -3px; }
  .loader, .cookie, .snow { display: none !important; }
  .mf-tip { position: fixed; z-index: 99999; background: #111; color: #fff; font: 500 12px/1.3 Onest, Arial, sans-serif; padding: 6px 10px; pointer-events: none; }
`;
frame.addEventListener('load', () => {
  const d = frame.contentDocument; if (!d || !d.body) return;
  const st = d.createElement('style'); st.textContent = FRAME_CSS; d.head.appendChild(st);
  $$('[data-ae]', d).forEach((el) => {
    const b = pageScan.blocks[+el.dataset.ae];
    if (b && b.kind === 'pop') el.dataset.pop = '1'; else el.setAttribute('contenteditable', 'true');
  });
  if (edits) {
    for (const [i, html] of Object.entries(edits.t)) { const el = d.querySelector(`[data-ae="${i}"]`); if (!el) continue; if (el.dataset.pop) el.textContent = html; else el.innerHTML = html; }
    for (const [i, path] of Object.entries(edits.i)) { const im = d.querySelector(`img[data-ai="${i}"]`); if (im) im.src = src(path); }
  }
  setupFrame(d);
});
function setupFrame(d) {
  let tip = null;
  d.addEventListener('mousemove', (e) => {
    const t = e.target;
    const label = t.closest('[data-pop]') ? 'Нажмите, чтобы изменить надпись'
      : t.closest('[data-ae]') ? 'Кликните и печатайте'
      : t.closest('img[data-ai]') ? 'Нажмите, чтобы заменить фото'
      : t.closest('[data-c], .foot, .side') ? 'Контакты и реквизиты — во вкладке «Контакты»'
      : t.closest('.card, #grid') ? 'Товары — во вкладке «Товары»' : '';
    if (!tip) { tip = d.createElement('div'); tip.className = 'mf-tip'; d.body.appendChild(tip); }
    tip.hidden = !label; tip.textContent = label;
    tip.style.left = (e.clientX + 14) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
  });
  d.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('[contenteditable]')) { e.preventDefault(); return; }
    const pop = t.closest('[data-pop]');
    if (pop) { e.preventDefault(); e.stopPropagation(); return editPop(+pop.dataset.ae, pop); }
    const im = t.closest('img[data-ai]');
    if (im) { e.preventDefault(); e.stopPropagation(); return replacePageImage(+im.dataset.ai, im); }
    if (t.closest('a, button')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  d.addEventListener('input', (e) => {
    const el = e.target.closest && e.target.closest('[data-ae]'); if (!el) return;
    setText(+el.dataset.ae, cleanHtml(el.innerHTML));
  });
  d.addEventListener('keydown', (e) => {
    const el = e.target.closest && e.target.closest('[contenteditable]');
    if (!el || e.key !== 'Enter') return;
    e.preventDefault();
    if (e.shiftKey) d.execCommand('insertLineBreak'); else el.blur();
  });
  d.addEventListener('paste', (e) => {
    const el = e.target.closest && e.target.closest('[contenteditable]'); if (!el) return;
    e.preventDefault();
    d.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
  });
}
const pageEdits = () => (edits = edits || { t: {}, i: {} });
const popText = (b) => b.inner.replace(/\s+/g, ' ').trim().replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
function setText(i, html) {
  const b = pageScan.blocks[i], e = pageEdits();
  if (html === cleanHtml(b.inner) || (b.kind === 'pop' && html === popText(b))) delete e.t[i]; else e.t[i] = html;
  updateDirty();
}
function editPop(i, el) {
  const b = pageScan.blocks[i];
  const cur = pageEdits().t[i] != null ? pageEdits().t[i] : popText(b);
  openModal('Надпись на кнопке', `<label class="field"><span>Текст</span><input id="pop-v" value="${esc(cur)}"></label>`,
    '<span class="spacer"></span><button class="btn btn--wine" id="pop-ok">Готово</button>');
  const inp = $('#pop-v'); inp.focus(); inp.select();
  const done = () => {
    const v = inp.value.replace(/\s+/g, ' ').trim(); if (!v) return toast('Надпись не может быть пустой');
    setText(i, v); el.textContent = v; closeModal();
  };
  $('#pop-ok').onclick = done;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
}
async function replacePageImage(i, im) {
  const [f] = await pickFiles(false); if (!f) return;
  const path = await addImage(f, 'img/uploads/');
  pageEdits().i[i] = path; im.src = previews.get(path); im.removeAttribute('srcset');
  updateDirty(); toast('Фото заменено. Не забудьте «Опубликовать».');
}

/* =========================================================
   Окно
   ========================================================= */
let onModalClose = null;
function openModal(title, bodyHtml, footHtml, onClose) {
  for (const id of ['m-body', 'm-foot']) { const el = $('#' + id), fresh = el.cloneNode(false); el.replaceWith(fresh); }
  $('#m-title').textContent = title; $('#m-body').innerHTML = bodyHtml; $('#m-foot').innerHTML = footHtml || '';
  $('#modal').hidden = false; onModalClose = onClose || null;
}
function closeModal() {
  if ($('#modal').hidden) return;
  $('#modal').hidden = true; const cb = onModalClose; onModalClose = null;
  if (cb) cb(); updateDirty();
}
$('#m-close').addEventListener('click', closeModal);
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

/* =========================================================
   Товары
   ========================================================= */
let pFilter = 'all', pSearch = '';
const catLabel = (t) => (CATS.find((c) => c[0] === t) || [t, t])[1];
const catOne = (t) => (CATS.find((c) => c[0] === t) || [t, t, t])[2];
const pTitle = (p) => catOne(p.t) + ' ' + (p.n || 'без названия');

function renderProducts() {
  $('#p-filters').innerHTML = [['all', 'Все', products.length]].concat(CATS.map(([id, n]) => [id, n, products.filter((p) => p.t === id).length]))
    .map(([id, n, k]) => `<button data-f="${esc(id)}" class="${pFilter === id ? 'is-active' : ''}">${esc(n)}<sup>${k}</sup></button>`).join('');
  const q = pSearch.toLowerCase();
  $('#p-grid').innerHTML = products.map((p, i) => ({ p, i }))
    .filter(({ p }) => (pFilter === 'all' || p.t === pFilter) && (!q || (pTitle(p) + ' ' + (p.d || '')).toLowerCase().includes(q)))
    .map(({ p, i }) => `<div class="pcard ${sel.has(String(p.id)) ? 'is-sel' : ''} ${p.hidden ? 'is-hidden' : ''} ${p.pre ? 'is-out' : ''}" draggable="true" data-i="${i}">
      ${p.hidden ? '<span class="badge badge--hidden">Скрыт</span>' : p.pre ? '<span class="badge">Предзаказ</span>' : ''}
      <span class="pcard__ph"><img src="${esc(src(p.img))}" alt="" loading="lazy"><button type="button" class="pcard__sel" data-sel aria-label="Выделить" title="Выделить (с Shift — несколько подряд)"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></button></span>
      <div class="pcard__body"><span class="pcard__name">${esc(p.n || 'Без названия')}</span>
      <span class="pcard__meta">${esc(catOne(p.t))} · ${p.pre ? 'нет в наличии' : 'в наличии'}</span>
      <span class="pcard__price">${p.p ? rub(p.p) : 'Цена не указана'}</span></div></div>`).join('') ||
    '<p class="hint">Товаров не найдено.</p>';
  renderSel();
}
/* ---------- Выделение нескольких товаров ---------- */
const sel = new Set(); let selLast = null;
const visibleIds = () => $$('.pcard', $('#p-grid')).map((c) => String(products[+c.dataset.i].id));
function renderSel() {
  for (const id of [...sel]) if (!products.some((p) => String(p.id) === id)) sel.delete(id);
  const n = sel.size, vis = visibleIds(), allOn = vis.length && vis.every((id) => sel.has(id));
  $('#selbar').hidden = !n; document.body.classList.toggle('has-sel', !!n);
  if (!n) return;
  const chosen = products.filter((p) => sel.has(String(p.id)));
  $('#sel-n').textContent = 'Выбрано: ' + n;
  $('#sel-all').textContent = allOn ? 'Снять со всех' : `Выбрать все (${vis.length})`;
  $('#sel-hide').disabled = chosen.every((p) => p.hidden);
  $('#sel-show').disabled = chosen.every((p) => !p.hidden);
}
function toggleSel(card, range) {
  const id = String(products[+card.dataset.i].id), vis = visibleIds();
  if (range && selLast && vis.includes(selLast)) {
    const [a, b] = [vis.indexOf(selLast), vis.indexOf(id)].sort((x, y) => x - y);
    vis.slice(a, b + 1).forEach((x) => sel.add(x));
  } else if (sel.has(id)) sel.delete(id); else sel.add(id);
  selLast = id; renderProducts();
}
$('#sel-all').addEventListener('click', () => {
  const vis = visibleIds();
  if (vis.length && vis.every((id) => sel.has(id))) vis.forEach((id) => sel.delete(id)); else vis.forEach((id) => sel.add(id));
  renderProducts();
});
$('#sel-clear').addEventListener('click', () => { sel.clear(); renderProducts(); });
const bulk = (fn, msg) => { const list = products.filter((p) => sel.has(String(p.id))); list.forEach(fn); const n = list.length; sel.clear(); renderProducts(); updateDirty(); toast(msg(n) + ' Не забудьте «Опубликовать».', 5000); };
$('#sel-hide').addEventListener('click', () => bulk((p) => { p.hidden = true; }, (n) => `Скрыто товаров: ${n}.`));
$('#sel-show').addEventListener('click', () => {
  const noImg = products.filter((p) => sel.has(String(p.id)) && !p.img);
  if (noImg.length) return toast(`У ${noImg.length} из выбранных нет фото — их нельзя показать. Добавьте фото.`, 6000);
  bulk((p) => { delete p.hidden; }, (n) => `Показано на сайте: ${n}.`);
});
$('#sel-del').addEventListener('click', () => {
  const n = sel.size;
  if (!window.confirm(`Удалить выбранные товары (${n}) с сайта насовсем? Если хотите убрать их на время — лучше «Скрыть с сайта».`)) return;
  for (let i = products.length - 1; i >= 0; i--) if (sel.has(String(products[i].id))) products.splice(i, 1);
  sel.clear(); renderProducts(); updateDirty(); toast(`Удалено товаров: ${n}. Не забудьте «Опубликовать».`, 5000);
});
$('#p-filters').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { pFilter = b.dataset.f; renderProducts(); } });
$('#p-search').addEventListener('input', (e) => { pSearch = e.target.value; renderProducts(); });
$('#p-grid').addEventListener('click', (e) => {
  const c = e.target.closest('.pcard'); if (!c) return;
  if (e.target.closest('[data-sel]') || sel.size || e.shiftKey || e.metaKey || e.ctrlKey) return toggleSel(c, e.shiftKey);
  openProduct(products[+c.dataset.i].id);
});
(function dragSort() {
  const box = $('#p-grid'); let from = null;
  box.addEventListener('dragstart', (e) => { const c = e.target.closest('.pcard'); if (c) { from = +c.dataset.i; c.classList.add('is-drag'); } });
  box.addEventListener('dragend', () => { $$('.pcard', box).forEach((c) => c.classList.remove('is-drag', 'is-over')); from = null; });
  box.addEventListener('dragover', (e) => { e.preventDefault(); $$('.pcard', box).forEach((c) => c.classList.remove('is-over')); const c = e.target.closest('.pcard'); if (c) c.classList.add('is-over'); });
  box.addEventListener('drop', (e) => {
    e.preventDefault(); const c = e.target.closest('.pcard'); if (from == null || !c) return;
    const to = +c.dataset.i; const [m] = products.splice(from, 1); products.splice(to, 0, m); from = null;
    renderProducts(); updateDirty();
  });
})();
const newId = () => Date.now();
$('#p-add').addEventListener('click', () => {
  const t = pFilter !== 'all' ? pFilter : 'ring';
  const p = { id: newId(), t, n: '«Новое изделие»', p: 0, img: '', d: '', hidden: true };
  products.unshift(p); renderProducts(); updateDirty(); openProduct(p.id);
  toast('Товар создан скрытым. Заполните поля и поставьте галочку «Показывать на сайте».', 6000);
});

function openProduct(id) {
  const p = products.find((x) => String(x.id) === String(id)); if (!p) return;
  openModal(pTitle(p), `
    <div class="gal" id="pp-gal"></div>
    <div class="hint lg">До ${MAX_PHOTOS} фото. Первое — главное, оно в каталоге. Порядок меняйте стрелками или перетаскиванием, можно выбрать сразу несколько файлов.<br>Лучше всего — изделие на белом фоне, вертикальный кадр. Большие фото сжимаются автоматически.</div>
    <div class="hint sm">До ${MAX_PHOTOS} фото, первое — главное. ‹ › — порядок, ⟳ — заменить, × — удалить.</div>
    <label class="check"><input type="checkbox" id="pp-show" ${p.hidden ? '' : 'checked'}> Показывать на сайте</label>
    <div class="row">
      <label class="field"><span>Название (как на сайте, например «Ромашка»)</span><input id="pp-title" value="${esc(p.n)}"></label>
      <label class="field"><span>Раздел</span><select id="pp-cat">${CATS.map(([v, , one]) => `<option value="${v}" ${v === p.t ? 'selected' : ''}>${one}</option>`).join('')}</select></label>
    </div>
    <div class="row3">
      <label class="field"><span>Цена, ₽</span><input id="pp-price" type="number" min="0" step="1" value="${p.p || ''}"></label>
      <span></span><span></span>
    </div>
    <label class="field"><span>Описание</span><textarea id="pp-text" placeholder="Например: белое фарфоровое кольцо с объёмным цветком и золотой серединкой">${esc(p.d || '')}</textarea></label>
    <div class="field"><span>Наличие</span><div class="radios">
      <label><input type="radio" name="pp-stock" value="in" ${p.pre ? '' : 'checked'}> В наличии<small> — на сайте кнопка «В корзину»</small></label>
      <label><input type="radio" name="pp-stock" value="pre" ${p.pre ? 'checked' : ''}> Нет в наличии — предзаказ<small> — на сайте кнопка «Предзаказ»</small></label>
    </div></div>
  `, `<button class="btn btn--danger" id="pp-del">Удалить<span class="lg">&nbsp;товар</span></button><button class="btn btn--ghost" id="pp-dup"><span class="lg">Дублировать</span><span class="sm">Копия</span></button>
      <span class="spacer"></span><button class="btn btn--wine" id="pp-ok">Готово</button>`, () => renderProducts());

  const body = $('#m-body');
  const sync = () => {
    if ($('#pp-show').checked) delete p.hidden; else p.hidden = true;
    p.n = $('#pp-title').value.trim();
    p.t = $('#pp-cat').value;
    p.p = Math.max(0, Math.round(Number($('#pp-price').value) || 0));
    p.d = $('#pp-text').value.trim();
    if ((body.querySelector('[name=pp-stock]:checked') || {}).value === 'pre') p.pre = true; else delete p.pre;
    $('#m-title').textContent = pTitle(p);
    updateDirty();
  };
  body.addEventListener('input', sync); body.addEventListener('change', sync);
  const gal = $('#pp-gal');
  const photos = () => [p.img, ...(p.imgs || [])].filter(Boolean);
  const setPhotos = (list) => { p.img = list[0] || ''; if (list.length > 1) p.imgs = list.slice(1); else delete p.imgs; drawGal(); updateDirty(); };
  const addFiles = async (files) => {
    const list = photos(), room = MAX_PHOTOS - list.length;
    files = [...files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    if (room <= 0) return toast(`Не больше ${MAX_PHOTOS} фото у товара`);
    if (files.length > room) toast(`Добавлено ${room} из ${files.length}: не больше ${MAX_PHOTOS} фото у товара`);
    for (const f of files.slice(0, room)) list.push(await addImage(f, 'img/products/'));
    setPhotos(list);
  };
  let dragFrom = null;
  function drawGal() {
    const list = photos();
    gal.innerHTML = list.map((ph, i) => `
      <figure class="gal__item" draggable="true" data-i="${i}">
        <img src="${esc(src(ph))}" alt="">
        ${i === 0 ? '<span class="gal__main">Главное</span>' : ''}
        <div class="gal__tools">
          <button type="button" data-mv="-1" ${i === 0 ? 'disabled' : ''} title="Левее">‹</button>
          <button type="button" data-rep title="Заменить">⟳</button>
          <button type="button" data-del title="Удалить">×</button>
          <button type="button" data-mv="1" ${i === list.length - 1 ? 'disabled' : ''} title="Правее">›</button>
        </div>
      </figure>`).join('') + (list.length < MAX_PHOTOS ? `<button type="button" class="gal__add" id="pp-add"><b>+</b>${list.length ? 'Добавить фото' : 'Добавить фото товара'}<small>${list.length} из ${MAX_PHOTOS}</small></button>` : '');
  }
  drawGal();
  gal.addEventListener('click', async (e) => {
    if (e.target.closest('#pp-add')) return addFiles(await pickFiles(true));
    const it = e.target.closest('.gal__item'); if (!it) return;
    const i = +it.dataset.i, list = photos(), b = e.target.closest('button');
    if (b?.dataset.mv) { const j = i + +b.dataset.mv; [list[i], list[j]] = [list[j], list[i]]; return setPhotos(list); }
    if (b?.hasAttribute('data-del')) { list.splice(i, 1); return setPhotos(list); }
    if (b?.hasAttribute('data-rep') || !b) { const [f] = await pickFiles(false); if (f) { list[i] = await addImage(f, 'img/products/'); setPhotos(list); } }
  });
  gal.addEventListener('dragstart', (e) => { const it = e.target.closest('.gal__item'); if (it) { dragFrom = +it.dataset.i; e.dataTransfer.effectAllowed = 'move'; } });
  gal.addEventListener('dragover', (e) => { e.preventDefault(); gal.classList.add('is-drop'); });
  gal.addEventListener('dragleave', (e) => { if (!gal.contains(e.relatedTarget)) gal.classList.remove('is-drop'); });
  gal.addEventListener('drop', (e) => {
    e.preventDefault(); gal.classList.remove('is-drop');
    if (e.dataTransfer.files.length) { dragFrom = null; return addFiles(e.dataTransfer.files); }
    const to = e.target.closest('.gal__item');
    if (dragFrom !== null && to) { const list = photos(), [x] = list.splice(dragFrom, 1); list.splice(+to.dataset.i, 0, x); setPhotos(list); }
    dragFrom = null;
  });
  $('#pp-ok').onclick = () => {
    if (!p.hidden && !p.img) return toast('Добавьте фото — без него товар нельзя показать на сайте');
    if (!p.hidden && !p.n) return toast('Укажите название');
    closeModal();
  };
  $('#pp-del').onclick = () => {
    if (!window.confirm(`Удалить «${pTitle(p)}» с сайта насовсем? Если изделия просто нет в наличии — лучше отметьте «Нет в наличии — предзаказ».`)) return;
    products.splice(products.indexOf(p), 1); closeModal(); toast('Товар удалён. Не забудьте «Опубликовать».');
  };
  $('#pp-dup').onclick = () => {
    const c = { ...clone(p), id: newId(), hidden: true };
    products.splice(products.indexOf(p) + 1, 0, c); closeModal(); openProduct(c.id);
    toast('Копия создана скрытой — поменяйте фото и название и поставьте «Показывать на сайте».', 6000);
  };
}

/* =========================================================
   Контакты и реквизиты
   ========================================================= */
const CF = [['tg', 'Telegram (ник без @)', 'mulifeynn'], ['phone', 'Телефон (Telegram, WhatsApp)', '+7 900 000-00-00'], ['email', 'E-mail', 'name@mail.ru']];
const RF = [['fio', 'ФИО полностью', 'Иванова Анна Сергеевна'], ['inn', 'ИНН', '12 цифр'], ['ogrnip', 'ОГРНИП (только для ИП)', '15 цифр'], ['address', 'Почтовый адрес для писем', 'индекс, город, улица, дом']];
function renderContacts() {
  $('#c-form').innerHTML = `<div class="group"><h3>Связь</h3><div class="row">${CF.map(([k, l, ph]) =>
    `<label class="field"><span>${l}</span><input data-k="${k}" value="${esc(contacts[k])}" placeholder="${esc(ph)}"></label>`).join('')}</div></div>
    <div class="group"><h3>Реквизиты продавца</h3>
      <p class="hint">Подставляются в подвал сайта и в документы вместо жёлтых пустых мест. Пустое поле — на сайте остаётся пометка «заполнить».</p>
      <label class="field"><span>Статус</span><select data-k="status">${STATUSES.map((s) => `<option value="${esc(s)}" ${s === (contacts.status || '') ? 'selected' : ''}>${s ? esc(s) : '— не выбран —'}</option>`).join('')}</select></label>
      <div class="row">${RF.map(([k, l, ph]) => `<label class="field"><span>${l}</span><input data-k="${k}" value="${esc(contacts[k])}" placeholder="${esc(ph)}"></label>`).join('')}</div></div>`;
}
$('#c-form').addEventListener('input', (e) => {
  const k = e.target.dataset.k; if (!k) return;
  let v = e.target.value.trim(); if (k === 'tg') v = v.replace(/^@/, '').replace(/^https?:\/\/t\.me\//, '');
  contacts[k] = v; updateDirty();
});
$('#c-form').addEventListener('change', (e) => { const k = e.target.dataset.k; if (k) { contacts[k] = e.target.value.trim(); updateDirty(); } });

function renderAll() { renderProducts(); renderContacts(); }

/* =========================================================
   Публикация
   ========================================================= */
function validate() {
  if (products.some((p) => !p.hidden && !p.img)) return 'У товара на сайте нет фото: ' + pTitle(products.find((p) => !p.hidden && !p.img));
  if (products.some((p) => !p.hidden && !p.n)) return 'У товара на сайте нет названия';
  if (!contacts.tg || !contacts.phone || !contacts.email) return 'Укажите Telegram, телефон и e-mail во вкладке «Контакты»';
  if (contacts.inn && !/^\d{10}(\d{2})?$/.test(contacts.inn)) return 'ИНН должен состоять из 10 или 12 цифр';
  return '';
}
$('#publish').addEventListener('click', async () => {
  const fd = frame.contentDocument; if (fd && fd.activeElement && fd.activeElement.blur) fd.activeElement.blur();
  const err = validate(); if (err) return toast(err, 6000);
  const out = {};
  if (prodDirty() || contDirty()) out[F_PRODUCTS] = buildProductsFile(products, contacts);
  if (pageDirty()) out[PAGE] = buildPage();
  if (out[F_PRODUCTS]) { // новая версия файла с товарами — чтобы браузеры не показывали старый
    const d = new Date(), v = d.getFullYear() + [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join('');
    out[PAGE] = (out[PAGE] || src0[PAGE]).replace(/products\.js\?v=\d+/, 'products.js?v=' + v);
  }
  const files = Object.entries(out).map(([path, text]) => ({ path, text }));
  const all = Object.values(out).join('\n');
  for (const [p, blob] of pending) if (all.includes(p)) files.push({ path: ROOT + p, blob });
  if (!files.length) return updateDirty();
  const what = [prodDirty() && 'товары', contDirty() && 'контакты', pageDirty() && 'тексты/фото страницы'].filter(Boolean).join(', ');
  const btn = $('#publish'); btn.disabled = true; setStatus('Публикуем…');
  try {
    // Защита: если сайт изменили с другого устройства — не затираем чужие правки
    for (const f of files) {
      if (f.blob || !(f.path in src0)) continue;
      const now = await readFile(f.path);
      if (now === src0[f.path]) continue;
      if (f.path === F_PRODUCTS && !contDirty()) { src0[F_PRODUCTS] = now; contacts0 = parseContacts(now); contacts = clone(contacts0); f.text = out[F_PRODUCTS] = buildProductsFile(mergeProducts(parseProducts(now)), contacts); continue; }
      if (f.path === PAGE && !pageDirty()) { f.text = out[PAGE] = now.replace(/products\.js\?v=\d+/, f.text.match(/products\.js\?v=\d+/)?.[0] || '$&'); src0[PAGE] = now; continue; }
      const e = new Error('changed'); e.status = 409; throw e;
    }
    await commitFiles(files, 'Админка: ' + what);
    Object.assign(src0, out);
    products0 = clone(products); contacts0 = clone(contacts);
    pageScan = scanPage(src0[PAGE]); edits = null; pending.clear();
    loadFrame(); renderAll();
    setStatus('Опубликовано — на сайте через 1–2 минуты', 'is-ok'); btn.disabled = true;
    toast('Готово! Изменения появятся на сайте через 1–2 минуты.', 6000);
  } catch (e) {
    updateDirty();
    toast(e.status === 409 || e.status === 422 ? 'Сайт только что изменили в другом месте. Обновите страницу админки и повторите правку.'
      : 'Не удалось опубликовать (' + e.message + '). Проверьте интернет и попробуйте ещё раз.', 8000);
  }
});

boot();
