import './style.css';
import { DB, uid } from './db.js';
import { parseTxt, parseEpub, parseMobi, isChapterTitleLine } from './parsers.js';
import { synthesizeEdge } from './edge-tts.js';
import { eclipseToggleHtml, mountEclipseToggle } from './eclipse-toggle.js';
import {
  loadSyncConfig, getSyncConfig, getSyncState, isConfigured, saveSyncConfig,
  testConnection, syncNow, scheduleSync, autoSyncOnOpen, noteDeletion, setSyncCallbacks,
  fetchCloudCatalog, uploadBooksToCloud, removeBooksFromCloud, downloadCloudBooks, deleteCloudContent,
} from './sync.js';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Capacitor, registerPlugin } from '@capacitor/core';

const NativeBridge = registerPlugin('WebDav');
const isPC = () => !Capacitor.isNativePlatform() && window.innerWidth >= 900;
import { App as CapApp } from '@capacitor/app';

const app = document.getElementById('app');

const COLORS = {
  yellow: { name: '黄', solid: '#e8c832', bg: 'rgba(247,226,107,.55)' },
  green: { name: '绿', solid: '#4caf6d', bg: 'rgba(126,212,145,.45)' },
  pink: { name: '粉', solid: '#e56ba0', bg: 'rgba(245,163,192,.45)' },
  blue: { name: '蓝', solid: '#4a90d9', bg: 'rgba(142,201,240,.45)' },
  purple: { name: '紫', solid: '#8e6cc8', bg: 'rgba(195,166,242,.45)' },
  orange: { name: '橙', solid: '#e07f2e', bg: 'rgba(247,178,103,.5)' },
};
const HL_STYLES = { wavy: '波浪线', underline: '下划线', strikethrough: '删除线', highlight: '荧光' };
const FLIP_MODES = { simulation: '仿真', cover: '覆盖', smooth: '平移', scroll: '上下', none: '无动画' };
const THEMES = { white: '#ffffff', paper: '#f5efe0', green: '#e3f0e2', blue: '#e2ecf7', sepia: '#e9d8b8', dark: '#1a1c1e' };
// 字体栈：宋体/黑体用系统字体；安卓通常不自带楷体/仿宋/圆体，
// 这三款改用开源字体按需从 CDN 下载分片（霞鹜文楷/朱雀仿宋/寒蝉全圆体，
// 均为 OFL 授权），下载失败或离线时落回系统字体兜底。
const FONTS = {
  default: { name: '默认', css: '-apple-system,"PingFang SC","HarmonyOS Sans SC","MiSans","Noto Sans CJK SC","Microsoft YaHei",sans-serif' },
  serif: { name: '宋体', css: '"Noto Serif CJK SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif' },
  sans: { name: '黑体', css: '"Noto Sans CJK SC","Source Han Sans SC","PingFang SC","HarmonyOS Sans SC","MiSans","Microsoft YaHei",sans-serif' },
  kaiti: {
    name: '楷体', family: 'LXGW WenKai',
    cdn: 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css',
    css: '"LXGW WenKai","KaiTi","STKaiti","Kaiti SC","Noto Serif CJK SC",serif',
  },
  fangsong: {
    name: '仿宋', family: 'Zhuque Fangsong (technical preview)',
    cdn: 'https://cdn.jsdelivr.net/npm/@chinese-fonts/zqfs@3.0.0/dist/ZhuqueFangsong-Regular/result.css',
    css: '"Zhuque Fangsong (technical preview)","FangSong","STFangsong","Noto Serif CJK SC",serif',
  },
  yuanti: {
    name: '圆体', family: '寒蝉全圆体',
    cdn: 'https://cdn.jsdelivr.net/npm/@chinese-fonts/hcqyt@2.0.0/dist/ChillRoundFRegular/result.css',
    css: '"寒蝉全圆体","YouYuan","Yuanti SC","STYuanti","Noto Sans CJK SC",sans-serif',
  },
};
const webFontPromises = {};
const webFontReady = {};
function ensureWebFont(key) {
  const f = FONTS[key];
  if (!f || !f.cdn) return Promise.resolve(true);
  if (webFontPromises[key]) return webFontPromises[key];
  webFontPromises[key] = (async () => {
    await new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = f.cdn;
      link.onload = resolve;
      link.onerror = () => reject(new Error('字体样式下载失败'));
      document.head.appendChild(link);
    });
    // 用当前章节文本预载需要的分片，避免分页后字体才换上导致错位
    const sample = `中文阅读测试${R.fullText ? R.fullText.slice(0, 3000) : ''}`;
    await Promise.race([
      document.fonts.load(`16px "${f.family}"`, sample),
      new Promise((r) => setTimeout(r, 10000)),
    ]);
    webFontReady[key] = true;
    return true;
  })().catch((e) => { delete webFontPromises[key]; throw e; });
  return webFontPromises[key];
}
let customFontName = '';
let customBgData = ''; // 已导入的自定义字体名（存 IndexedDB，不随 WebDAV 同步）
function fontCss() {
  if (settings.font === 'custom' && customFontName) return `"XiaomanCustomFont",${FONTS.serif.css}`;
  return (FONTS[settings.font] || FONTS.serif).css;
}
async function loadCustomFont() {
  try {
    const row = await DB.getKV('customFont');
    if (!row || !row.data) return false;
    const face = new FontFace('XiaomanCustomFont', row.data);
    await face.load();
    document.fonts.add(face);
    customFontName = row.name || '自定义字体';
    return true;
  } catch { return false; }
}

let settings = {
  fontSize: 18, lineHeight: 1.8, font: 'sans', theme: 'paper',
  flipMode: 'smooth', hlColor: 'yellow', hlStyle: 'highlight', brightness: 1, eyeCare: false, autoRead: 0, paraSpacing: 0.9, customBg: false, pinnedGroups: [], pcColumns: 'auto', pcBold: false, pcWidth: 1000, pcSelMenu: 'auto', pdfDouble: true,
  ttsVoice: 'zh-CN-XiaoxiaoNeural', ttsRate: 0, uiTheme: 'dark',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

let toastTimer = null;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

function confirmDialog(message, okText = '确定', cancelText = '取消') {
  return new Promise((resolve) => {
    const scrim = document.createElement('div'); scrim.className = 'scrim dialog-scrim';
    const panel = document.createElement('div'); panel.className = 'app-dialog';
    panel.innerHTML = `<div class="app-dialog-msg">${esc(message).replace(/\n/g, '<br/>')}</div>
      <div class="app-dialog-actions"><button class="btn ghost" data-v="0">${esc(cancelText)}</button>
      <button class="btn" data-v="1">${esc(okText)}</button></div>`;
    const done = (v) => { scrim.remove(); panel.remove(); resolve(v); };
    scrim.onclick = () => done(false);
    panel.querySelectorAll('button').forEach((b) => { b.onclick = () => done(b.dataset.v === '1'); });
    document.body.append(scrim, panel);
  });
}
function promptDialog(label, initial = '', placeholder = '') {
  return new Promise((resolve) => {
    const scrim = document.createElement('div'); scrim.className = 'scrim dialog-scrim';
    const panel = document.createElement('div'); panel.className = 'app-dialog';
    panel.innerHTML = `<div class="app-dialog-title">${esc(label)}</div>
      <input class="sync-input app-dialog-input" type="text" value="${esc(initial)}" placeholder="${esc(placeholder)}" />
      <div class="app-dialog-actions"><button class="btn ghost" data-v="0">取消</button>
      <button class="btn" data-v="1">确定</button></div>`;
    const input = panel.querySelector('input');
    const done = (v) => { scrim.remove(); panel.remove(); resolve(v); };
    scrim.onclick = () => done(null);
    panel.querySelectorAll('button').forEach((b) => { b.onclick = () => done(b.dataset.v === '1' ? input.value : null); });
    input.onkeydown = (e) => { if (e.key === 'Enter') done(input.value); };
    document.body.append(scrim, panel);
    setTimeout(() => input.focus(), 50);
  });
}
function noteEditorDialog(initial = '') {
  return new Promise((resolve) => {
    const scrim = document.createElement('div'); scrim.className = 'scrim dialog-scrim';
    const panel = document.createElement('div'); panel.className = 'app-dialog note-editor';
    panel.innerHTML = `<div class="app-dialog-title">写批注</div>
      <textarea class="note-textarea" placeholder="输入批注，可换行">${esc(initial)}</textarea>
      <div class="app-dialog-actions"><button class="btn ghost" data-v="0">取消</button>
      <button class="btn" data-v="1">保存</button></div>`;
    const input = panel.querySelector('textarea');
    const done = (v) => { scrim.remove(); panel.remove(); resolve(v); };
    scrim.onclick = () => done(null);
    panel.querySelectorAll('button').forEach((b) => { b.onclick = () => done(b.dataset.v === '1' ? input.value : null); });
    document.body.append(scrim, panel);
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 50);
  });
}
async function saveSettings() {
  settings.updatedAt = Date.now();
  await DB.putSettings(settings);
  scheduleSync();
}
// 界面深浅主题（0.1.47 日食开关）：深色=暖黑金铜（现有），浅色=纸感；阅读正文主题不覆盖
function applyUiTheme() {
  document.body.classList.toggle('light-ui', settings.uiTheme === 'light');
}
function bindEclipseToggle() {
  const el = document.getElementById('eclipseToggle');
  if (!el) return;
  mountEclipseToggle(el, settings.uiTheme !== 'light', async (dark) => {
    settings.uiTheme = dark ? 'dark' : 'light';
    applyUiTheme();
    await saveSettings();
  });
}

// ---------------- 书架 ----------------
const COVER_COLORS = ['#33565e', '#7a3b2e', '#4a5d3a', '#5b4a7a', '#8a5a2b', '#2e4a6b', '#6b2e4a', '#3a6b5d'];
function coverColor(title) {
  let h = 0;
  for (const ch of String(title || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return COVER_COLORS[h % COVER_COLORS.length];
}
function coverHtml(b, cls = '') {
  if (b.cover) return `<div class="book-cover has-img ${cls}"><img src="${b.cover}" alt="" draggable="false" /></div>`;
  return `<div class="book-cover generated ${cls}" style="background:${coverColor(b.title)}">
    <span class="cover-title">${esc(b.title)}</span>
    ${b.author ? `<span class="cover-author">${esc(b.author)}</span>` : ''}
  </div>`;
}
function fmtDuration(sec) {
  sec = Math.round(sec || 0);
  if (sec < 60) return sec ? `${sec} 秒` : '0 分钟';
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} 分钟`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}
function fmtWords(n) {
  if (!n) return '';
  return n >= 10000 ? `${(n / 10000).toFixed(1)}万字` : `${n}字`;
}

const shelfBatch = { on: false, selected: new Set() };
let shelfGroup = '';
let shelfTab = 'shelf'; // 'shelf' | 'cloud' 底部并列页签

async function renderShelf() {
  setStatusBarHidden(false);
  const sortMode = settings.shelfSort || 'recentRead';
  const sorters = {
    recentRead: (a, b) => (b.lastReadAt || b.createdAt) - (a.lastReadAt || a.createdAt),
    recentImport: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    title: (a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN'),
    author: (a, b) => String(a.author || '').localeCompare(String(b.author || ''), 'zh-CN'),
  };
  const allBooks = (await DB.listBooks()).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (sorters[sortMode] || sorters.recentRead)(a, b));
  const pinnedGroups = settings.pinnedGroups || [];
  const groups = [...new Set([...(settings.groups || []), ...allBooks.map((b) => b.group).filter(Boolean)])]
    .sort((a, b) => (pinnedGroups.includes(b) ? 1 : 0) - (pinnedGroups.includes(a) ? 1 : 0) || a.localeCompare(b, 'zh-CN'));
  if (shelfGroup && !groups.includes(shelfGroup)) shelfGroup = '';
  const inGroup = !!shelfGroup && shelfGroup !== '__none__';
  // 分组用下拉菜单切换：全部 / 各分组 / 未分组
  const books = !shelfGroup ? allBooks
    : shelfGroup === '__none__' ? allBooks.filter((b) => !b.group)
    : allBooks.filter((b) => b.group === shelfGroup);
  const [allBm, allHl] = await Promise.all([DB.listAllBookmarks(), DB.listAllHighlights()]);
  const counts = {};
  for (const b of allBooks) counts[b.id] = { bm: 0, hl: 0 };
  allBm.forEach((x) => { if (counts[x.bookId]) counts[x.bookId].bm++; });
  allHl.forEach((x) => { if (counts[x.bookId]) counts[x.bookId].hl++; });
  document.body.classList.toggle('pc', isPC());
  app.innerHTML = `
    <div class="shelf ${isPC() ? 'pc-layout' : ''}">
      ${isPC() ? `<aside class="pc-sidebar">
        <div class="pc-logo">小满阅读器</div>
        <button class="pc-add" id="pcAddBook">添加图书</button>
        <div class="pc-side-label">书架</div>
        <button class="pc-side-item ${!shelfGroup ? 'active' : ''}" data-pc-group="">全部图书</button>
        ${allBooks.some((b) => !b.group) ? `<button class="pc-side-item ${shelfGroup === '__none__' ? 'active' : ''}" data-pc-group="__none__">未分组</button>` : ''}
        ${groups.map((g) => `<button class="pc-side-item ${shelfGroup === g ? 'active' : ''}" data-pc-group="${esc(g)}">${pinnedGroups.includes(g) ? '📌 ' : ''}${esc(g)}</button>`).join('')}
        <button class="pc-side-item" id="pcNewGroup">＋ 新建分组</button>
        <div class="pc-side-label">云端存储</div>
        <button class="pc-side-item" id="pcCloud">云端书库</button>
        <button class="pc-side-item" id="pcReading">阅读统计</button>
        <button class="pc-side-item" id="pcSync">同步设置</button>
      </aside><div class="pc-main">` : ''}
      <header class="shelf-hero-head">
        <div class="shelf-head-text">
          <div class="shelf-eyebrow">${new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })} · 共 ${allBooks.length} 本</div>
          <h1 class="shelf-big-title">书架</h1>
        </div>
        <span class="shelf-top-actions">
          ${shelfBatch.on
            ? '<button class="sync-pill" id="batchAll">全选</button><button class="btn import-btn" id="batchDone">完成</button>'
            : `${eclipseToggleHtml(settings.uiTheme !== 'light')}<button class="head-icon-btn" id="syncBtn" title="WebDAV 同步" aria-label="同步"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button><button class="head-icon-btn primary" id="importBtn" title="导入书籍" aria-label="导入"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>`}
        </span>
      </header>
      ${(() => { const hero = !shelfGroup && allBooks.find((b) => b.lastReadAt); if (!hero) return ''; const hp = Math.round(((hero.progress && hero.progress.percent) || 0) * 100); return `<section class="hero-card" id="heroCard" data-id="${hero.id}">
        <div class="hero-cover">${coverHtml(hero)}</div>
        <div class="hero-main">
          <div class="hero-label">继续阅读</div>
          <div class="hero-title">${esc(hero.title)}</div>
          <div class="hero-meta">${esc(hero.author || '佚名')}${hero.chapterTitles && hero.progress ? ' · ' + esc(hero.chapterTitles[hero.progress.chapter] || '') : ''}</div>
          <div class="hero-foot"><div class="progress-bar"><i style="width:${hp}%"></i></div><span>${hp}%</span></div>
        </div>
        <div class="hero-go"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg></div>
      </section>`; })()}
      ${syncStatusHtml()}
      <input class="shelf-search" id="shelfSearch" type="search" placeholder="输入书名或作者，筛选书籍" />
      <div class="shelf-section">
        <select id="groupSelect" class="group-select" title="分组">
          <option value="" ${!shelfGroup ? 'selected' : ''}>全部书籍</option>
          ${groups.map((g) => `<option value="${esc(g)}" ${shelfGroup === g ? 'selected' : ''}>${pinnedGroups.includes(g) ? '📌 ' : ''}${esc(g)}</option>`).join('')}
          ${allBooks.some((b) => !b.group) ? `<option value="__none__" ${shelfGroup === '__none__' ? 'selected' : ''}>未分组</option>` : ''}
          <option value="__new__">＋ 新建分组…</option>
        </select>
        <span class="shelf-tools">
          <select id="shelfSort" class="shelf-sort" title="排列方式">
            ${[['recentRead', '最近阅读'], ['recentImport', '最近导入'], ['title', '按书名'], ['author', '按作者']]
              .map(([v, label]) => `<option value="${v}" ${sortMode === v ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </span></div>
      ${inGroup ? `<div class="group-add-bar">
          <button class="btn ghost" id="groupAddShelf">添加书架书籍</button>
          <button class="btn ghost" id="groupAddLocal">添加本地书籍</button>
          <button class="btn ghost" id="groupManage">分组管理</button>
        </div>` : ''}
      ${books.length
        ? `<div class="book-grid">${books.map((b) => bookCardHtml(b, counts[b.id])).join('')}</div>`
        : shelfGroup
          ? '<div class="empty">这个分组里还没有书</div>'
          : '<div class="empty">书架还是空的<br/>点右上角「导入」，把 txt / epub / pdf / mobi / azw3 加进来吧</div>'}
      <input type="file" id="fileInput" accept=".txt,.epub,.pdf,.mobi,.azw3,.azw" multiple hidden />
      ${shelfBatch.on ? `<div class="batch-bar">
        <span id="batchCount">已选 ${shelfBatch.selected.size} 本</span>
        <button data-batch="group">分组</button>
        <button data-batch="export">导出</button>
        <button data-batch="dellocal" class="danger">删除</button>
      </div>` : ''}
    ${isPC() ? '</div>' : ''}
    </div>
    ${isPC() ? '' : bottomTabBarHtml('shelf')}`;
  bindBottomTabs();
  if (isPC()) {
    document.getElementById('pcAddBook').onclick = () => document.getElementById('fileInput').click();
    document.querySelectorAll('[data-pc-group]').forEach((btn) => {
      btn.onclick = () => { shelfGroup = btn.dataset.pcGroup; renderShelf(); };
    });
    document.getElementById('pcNewGroup').onclick = () => createGroup();
    document.getElementById('pcCloud').onclick = () => { shelfTab = 'cloud'; renderCloudPage(); };
    document.getElementById('pcReading').onclick = () => { shelfTab = 'reading'; renderReadingPage(); };
    document.getElementById('pcSync').onclick = (e) => handleSyncButton(e.currentTarget);
  }
  const searchInput = document.getElementById('shelfSearch');
  if (searchInput) searchInput.oninput = () => {
    const kw = searchInput.value.trim().toLowerCase();
    document.querySelectorAll('.book-card[data-search]').forEach((card) => {
      card.style.display = !kw || card.dataset.search.includes(kw) ? '' : 'none';
    });
  };
  const heroCard = document.getElementById('heroCard');
  if (heroCard) heroCard.onclick = () => openBookAnimated(heroCard.dataset.id, heroCard.querySelector('.book-cover'));
  const importBtn = document.getElementById('importBtn');
  if (importBtn) importBtn.onclick = () => document.getElementById('fileInput').click();
  const syncBtn = document.getElementById('syncBtn');
  if (syncBtn) syncBtn.onclick = (e) => handleSyncButton(e.currentTarget);
  bindEclipseToggle();
  const batchAll = document.getElementById('batchAll');
  if (batchAll) batchAll.onclick = () => handleBatchAction('all', books);
  const batchDone = document.getElementById('batchDone');
  if (batchDone) batchDone.onclick = () => { shelfBatch.on = false; shelfBatch.selected.clear(); renderShelf(); };
  document.getElementById('fileInput').onchange = (e) => importFiles([...e.target.files], inGroup ? shelfGroup : '');
  const createGroup = async () => {
    const name = await promptDialog('新建分组', '', '分组名称，如：小说');
    if (name === null) return;
    const g = name.trim();
    if (!g) { toast('分组名称不能为空'); return; }
    settings.groups = settings.groups || [];
    if (!settings.groups.includes(g)) settings.groups.push(g);
    await saveSettings();
    shelfGroup = g;
    renderShelf();
  };
  const groupSelect = document.getElementById('groupSelect');
  if (groupSelect) groupSelect.onchange = () => {
    if (groupSelect.value === '__new__') { groupSelect.value = shelfGroup; createGroup(); }
    else { shelfGroup = groupSelect.value; renderShelf(); }
  };
  const groupManage = document.getElementById('groupManage');
  if (groupManage) groupManage.onclick = () => openGroupMenu(shelfGroup, groupManage, allBooks);
  const groupAddLocal = document.getElementById('groupAddLocal');
  if (groupAddLocal) groupAddLocal.onclick = () => document.getElementById('fileInput').click();
  const groupAddShelf = document.getElementById('groupAddShelf');
  if (groupAddShelf) groupAddShelf.onclick = () => openGroupAddPicker(shelfGroup, allBooks);
  const sortSelect = document.getElementById('shelfSort');
  if (sortSelect) sortSelect.onchange = async () => {
    settings.shelfSort = sortSelect.value;
    await saveSettings();
    renderShelf();
  };
  app.querySelectorAll('[data-batch]').forEach((btn) => {
    btn.onclick = () => handleBatchAction(btn.dataset.batch, books);
  });
  app.querySelectorAll('.book-card[data-id]').forEach((card) => {
    const book = books.find((b) => b.id === card.dataset.id);
    if (!book) return;
    card.oncontextmenu = (e) => { e.preventDefault(); if (isPC()) openBookMenu(book, card); };
    card.ondragstart = (e) => e.preventDefault();
    let pressTimer = null;
    let longPressedAt = 0;
    card.addEventListener('pointerdown', () => {
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        if (!shelfBatch.on) {
          shelfBatch.on = true;
          shelfBatch.selected = new Set([book.id]);
          longPressedAt = Date.now();
          if (navigator.vibrate) navigator.vibrate(30);
          renderShelf();
        }
      }, 500);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => card.addEventListener(ev, () => clearTimeout(pressTimer)));
    card.onclick = (e) => {
      if (Date.now() - longPressedAt < 600) return; // 长按刚进入多选，松手这次点击不算
      if (isPC() && (e.ctrlKey || e.metaKey)) {
        shelfBatch.on = true;
        if (shelfBatch.selected.has(book.id)) shelfBatch.selected.delete(book.id);
        else shelfBatch.selected.add(book.id);
        if (!shelfBatch.selected.size) shelfBatch.on = false;
        renderShelf();
        return;
      }
      if (shelfBatch.on) {
        if (shelfBatch.selected.has(book.id)) shelfBatch.selected.delete(book.id);
        else shelfBatch.selected.add(book.id);
        renderShelf();
      } else {
        openBookAnimated(book.id, card.querySelector('.book-cover'));
      }
    };
    const menuBtn = card.querySelector('.book-menu-btn');
    if (menuBtn) menuBtn.onclick = (e) => {
      e.stopPropagation();
      openBookMenu(book, e.currentTarget);
    };
  });
}

function openGroupMenu(group, anchor, allBooks) {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim clear';
  scrim.onclick = closePanels;
  const menu = document.createElement('div');
  menu.className = 'popup-menu';
  const pinned = (settings.pinnedGroups || []).includes(group);
  menu.innerHTML = `
    <button data-act="open">打开分组</button>
    <button data-act="add">添加书架书籍</button>
    <button data-act="rename">重命名分组</button>
    <button data-act="pin">${pinned ? '取消置顶' : '置顶分组'}</button>
    <button data-act="del" class="danger">删除分组（书籍保留）</button>`;
  document.body.append(scrim, menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${clamp(r.right - menu.offsetWidth, 8, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.querySelector('[data-act="open"]').onclick = () => { closePanels(); shelfGroup = group; renderShelf(); };
  menu.querySelector('[data-act="add"]').onclick = () => { closePanels(); openGroupAddPicker(group, allBooks); };
  menu.querySelector('[data-act="rename"]').onclick = async () => {
    closePanels();
    const name = await promptDialog('重命名分组', group, '分组名称');
    if (name === null || !name.trim() || name.trim() === group) return;
    const g = name.trim();
    settings.groups = (settings.groups || []).map((x) => (x === group ? g : x));
    if (!settings.groups.includes(g)) settings.groups.push(g);
    settings.pinnedGroups = (settings.pinnedGroups || []).map((x) => (x === group ? g : x));
    for (const b of allBooks.filter((x) => x.group === group)) {
      b.group = g; b.updatedAt = Date.now();
      await DB.putBook(b);
    }
    await saveSettings();
    scheduleSync();
    if (shelfGroup === group) shelfGroup = g;
    renderShelf();
  };
  menu.querySelector('[data-act="pin"]').onclick = async () => {
    closePanels();
    settings.pinnedGroups = settings.pinnedGroups || [];
    if (pinned) settings.pinnedGroups = settings.pinnedGroups.filter((x) => x !== group);
    else settings.pinnedGroups.push(group);
    await saveSettings();
    renderShelf();
  };
  menu.querySelector('[data-act="del"]').onclick = async () => {
    closePanels();
    if (!await confirmDialog(`删除分组「${group}」？组内书籍保留，变为未分组。`)) return;
    settings.groups = (settings.groups || []).filter((x) => x !== group);
    settings.pinnedGroups = (settings.pinnedGroups || []).filter((x) => x !== group);
    for (const b of allBooks.filter((x) => x.group === group)) {
      b.group = ''; b.updatedAt = Date.now();
      await DB.putBook(b);
    }
    await saveSettings();
    scheduleSync();
    if (shelfGroup === group) shelfGroup = '';
    renderShelf();
  };
}

function requireSync() {
  if (isConfigured()) return true;
  toast('请先配置 WebDAV 同步');
  openSyncPanel();
  return false;
}

async function pickGroup(current = '') {
  const all = await DB.listBooks();
  const groups = [...new Set([...(settings.groups || []), ...all.map((b) => b.group).filter(Boolean)])];
  return new Promise((resolve) => {
    const scrim = document.createElement('div'); scrim.className = 'scrim dialog-scrim';
    const panel = document.createElement('div'); panel.className = 'app-dialog';
    panel.innerHTML = `<div class="app-dialog-title">移动到分组</div>
      <div class="group-pick-list">
        ${groups.map((g) => `<button class="group-pick ${g === current ? 'sel' : ''}" data-g="${esc(g)}">${esc(g)}${g === current ? '（当前）' : ''}</button>`).join('')}
        <button class="group-pick" data-g="__new__">＋ 新建分组…</button>
        <button class="group-pick" data-g="">移出分组</button>
      </div>
      <div class="app-dialog-actions"><button class="btn ghost" data-cancel>取消</button></div>`;
    const done = (v) => { scrim.remove(); panel.remove(); resolve(v); };
    scrim.onclick = () => done(null);
    panel.querySelector('[data-cancel]').onclick = () => done(null);
    panel.querySelectorAll('.group-pick').forEach((btn) => {
      btn.onclick = async () => {
        if (btn.dataset.g === '__new__') {
          const name = await promptDialog('新建分组', '', '分组名称');
          if (name === null || !name.trim()) { done(null); return; }
          const g = name.trim();
          settings.groups = settings.groups || [];
          if (!settings.groups.includes(g)) settings.groups.push(g);
          await saveSettings();
          done(g);
        } else done(btn.dataset.g);
      };
    });
    document.body.append(scrim, panel);
  });
}

function openGroupAddPicker(group, allBooks) {
  const candidates = allBooks.filter((b) => b.group !== group);
  const scrim = document.createElement('div'); scrim.className = 'scrim dialog-scrim';
  const panel = document.createElement('div'); panel.className = 'app-dialog group-add-dialog';
  panel.innerHTML = `<div class="app-dialog-title">添加到「${esc(group)}」</div>
    <div class="group-pick-list">
      ${candidates.length ? candidates.map((b) => `<label class="group-add-row"><input type="checkbox" data-id="${b.id}" /><span>${esc(b.title)}</span><small>${esc(b.author || '佚名')}${b.group ? ` · ${esc(b.group)}` : ''}</small></label>`).join('') : '<div class="empty">没有可添加的书</div>'}
    </div>
    <div class="app-dialog-actions"><button class="btn ghost" data-cancel>取消</button>
    <button class="btn" data-ok>添加选中</button></div>`;
  const done = () => { scrim.remove(); panel.remove(); };
  scrim.onclick = done;
  panel.querySelector('[data-cancel]').onclick = done;
  panel.querySelector('[data-ok]').onclick = async () => {
    const ids = [...panel.querySelectorAll('input:checked')].map((el) => el.dataset.id);
    for (const b of candidates.filter((x) => ids.includes(x.id))) {
      b.group = group; b.updatedAt = Date.now();
      await DB.putBook(b);
    }
    scheduleSync();
    done();
    toast(ids.length ? `已添加 ${ids.length} 本到「${group}」` : '未选择书籍');
    renderShelf();
  };
  document.body.append(scrim, panel);
}

async function handleBatchAction(action, books) {
  if (action === 'all') {
    books.forEach((b) => shelfBatch.selected.add(b.id));
    renderShelf();
    return;
  }
  const selected = books.filter((b) => shelfBatch.selected.has(b.id));
  if (!selected.length) { toast('先选几本书'); return; }
  try {
    if (action === 'export') {
      let ok = 0;
      for (const b of selected) { if (await exportBookFile(b)) ok++; }
      toast(`已导出 ${ok} 本`);
    } else if (action === 'group') {
      const g = await pickGroup();
      if (g === null) return;
      for (const b of selected) { b.group = g; b.updatedAt = Date.now(); await DB.putBook(b); }
      scheduleSync();
      toast(g ? `已移动到分组「${g}」` : '已移出分组');
    } else if (action === 'upload') {
      if (!requireSync()) return;
      const progress = showProgressModal('上传到云端');
      try {
        await uploadBooksToCloud(selected.map((b) => b.id), progress.update);
        toast('已上传到云端');
      } finally { progress.close(); }
    } else if (action === 'uncloud') {
      if (!requireSync()) return;
      if (!await confirmDialog(`把选中的 ${selected.length} 本从云端移除？本地副本保留，其他设备上的副本会变为本地书。`)) return;
      toast('正在从云端移除…');
      await removeBooksFromCloud(selected);
      toast('已从云端移除');
    } else if (action === 'dellocal') {
      if (!await confirmDialog(`删除选中的 ${selected.length} 本的本地副本？已上传云端的书之后还能从云端书库下载回来。`)) return;
      for (const b of selected) await DB.deleteBook(b.id);
      toast('本地副本已删除');
    } else if (action === 'delall') {
      if (!await confirmDialog(`彻底删除选中的 ${selected.length} 本？本地和云端都会删，书签划线一起没了。`)) return;
      for (const b of selected) {
        await noteDeletion('book', b.id);
        await DB.deleteBook(b.id);
        await deleteCloudContent(b);
      }
      if (isConfigured()) syncNow().catch(() => {});
      toast('已彻底删除');
    }
  } catch (err) {
    toast(`操作失败：${err.message || err}`);
  }
  shelfBatch.selected.clear();
  renderShelf();
}

function bookCardHtml(b, c = { bm: 0, hl: 0 }) {
  const pct = Math.round(((b.progress && b.progress.percent) || 0) * 100);
  return `
    <div class="book-card ${shelfBatch.on && shelfBatch.selected.has(b.id) ? 'batch-sel' : ''}" data-id="${b.id}" data-search="${esc((b.title + ' ' + (b.author || '')).toLowerCase())}">
      <div class="cover-wrap">
        ${coverHtml(b)}
        ${b.pinned ? '<span class="pin-badge" title="已置顶">📌</span>' : ''}
        ${shelfBatch.on
          ? `<span class="batch-check">${shelfBatch.selected.has(b.id) ? '✓' : ''}</span>`
          : '<button class="book-menu-btn" title="更多" aria-label="更多操作">⋮</button>'}
        <div class="cover-progress"><i style="width:${pct}%"></i></div>
      </div>
      <div class="book-meta">
        <div class="t">${esc(b.title)}</div>
        <div class="m">${esc(b.author || '佚名')} · ${pct}%${b.cloud ? ' · 已同步' : ''}</div>
      </div>
    </div>`;
}

// 书籍 ⋮ 菜单：改书名/作者、删除
function openBookMenu(book, anchor) {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim clear';
  scrim.onclick = closePanels;
  const menu = document.createElement('div');
  menu.className = 'popup-menu';
  menu.innerHTML = `
    <button data-act="edit">编辑书名和作者</button>
    <button data-act="export">导出原始文件</button>
    ${book.format === 'pdf' ? '' : '<button data-act="resplit">重新识别目录</button>'}
    <button data-act="pin">${book.pinned ? '取消置顶' : '置顶书籍'}</button>
    <button data-act="group">移动到分组${book.group ? '（当前：' + esc(book.group) + '）' : ''}</button>
    ${book.cloud
      ? '<button data-act="uncloud">从云端移除（保留本地）</button>'
      : '<button data-act="upload">上传到云端</button>'}
    <button data-act="dellocal">删除本地副本${book.cloud ? '（云端保留）' : ''}</button>
    <button data-act="del" class="danger">彻底删除（本地+云端）</button>`;
  document.body.append(scrim, menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 12)}px`;
  menu.style.left = `${clamp(r.right - menu.offsetWidth, 8, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.querySelector('[data-act="edit"]').onclick = () => openEditBook(book);
  menu.querySelector('[data-act="export"]').onclick = async () => { closePanels(); if (await exportBookFile(book)) toast('已导出'); };
  const resplitBtn = menu.querySelector('[data-act="resplit"]');
  if (resplitBtn) resplitBtn.onclick = () => { closePanels(); resplitToc(book); };
  menu.querySelector('[data-act="pin"]').onclick = async () => {
    closePanels();
    book.pinned = !book.pinned;
    book.updatedAt = Date.now();
    await DB.putBook(book);
    scheduleSync();
    toast(book.pinned ? '已置顶' : '已取消置顶');
    shelfGroup = '';
    renderShelf();
  };
  menu.querySelector('[data-act="group"]').onclick = async () => {
    closePanels();
    const g = await pickGroup(book.group || '');
    if (g === null) return;
    book.group = g;
    book.updatedAt = Date.now();
    await DB.putBook(book);
    scheduleSync();
    toast(g ? `已移动到分组「${g}」` : '已移出分组');
    renderShelf();
  };
  const uploadBtn = menu.querySelector('[data-act="upload"]');
  if (uploadBtn) uploadBtn.onclick = async () => {
    closePanels();
    if (!requireSync()) return;
    try {
      const progress = showProgressModal('上传到云端');
      try {
        await uploadBooksToCloud([book.id], progress.update);
        toast('已上传到云端');
      } finally { progress.close(); }
    } catch (err) { toast(`上传失败：${err.message || err}`); }
    renderShelf();
  };
  const uncloudBtn = menu.querySelector('[data-act="uncloud"]');
  if (uncloudBtn) uncloudBtn.onclick = async () => {
    closePanels();
    if (!requireSync()) return;
    if (!await confirmDialog(`把《${book.title}》从云端移除？本地副本保留。`)) return;
    try {
      await removeBooksFromCloud([book]);
      toast('已从云端移除');
    } catch (err) { toast(`操作失败：${err.message || err}`); }
    renderShelf();
  };
  menu.querySelector('[data-act="dellocal"]').onclick = async () => {
    closePanels();
    if (await confirmDialog(`删除《${book.title}》的本地副本？${book.cloud ? '云端还留着，之后可从云端书库下载回来。' : '这本书没上传云端，删了就没了。'}`)) {
      await DB.deleteBook(book.id);
      toast('本地副本已删除');
      renderShelf();
    }
  };
  menu.querySelector('[data-act="del"]').onclick = async () => {
    closePanels();
    if (await confirmDialog(`彻底删除《${book.title}》？本地和云端都会删，书签和划线也会一起删除。`)) {
      await noteDeletion('book', book.id);
      await DB.deleteBook(book.id);
      await deleteCloudContent(book);
      if (isConfigured()) syncNow().catch(() => {});
      toast('已彻底删除');
      renderShelf();
    }
  };
}

function openEditBook(book) {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.onclick = closePanels;
  const panel = document.createElement('div');
  panel.className = 'settings edit-book';
  panel.innerHTML = `
    <div class="drawer-head" style="padding:0 0 12px;border:none"><span>编辑书籍</span><button class="icon-btn" data-close>×</button></div>
    <div class="set-row"><label>书名</label><input class="sync-input" id="editTitle" type="text" value="${esc(book.title)}" /></div>
    <div class="set-row"><label>作者</label><input class="sync-input" id="editAuthor" type="text" value="${esc(book.author || '')}" placeholder="佚名" /></div>
    <div class="sync-actions">
      <button class="btn ghost" data-close>取消</button>
      <button class="btn" id="editSave">保存</button>
    </div>`;
  document.body.append(scrim, panel);
  panel.querySelectorAll('[data-close]').forEach((b) => { b.onclick = closePanels; });
  panel.querySelector('#editSave').onclick = async () => {
    const title = panel.querySelector('#editTitle').value.trim();
    if (!title) { toast('书名不能为空'); return; }
    book.title = title;
    book.author = panel.querySelector('#editAuthor').value.trim();
    book.updatedAt = Date.now();
    await DB.putBook(book);
    scheduleSync();
    closePanels();
    toast('已保存');
    renderShelf();
  };
}

// 重新识别目录：按正文里的章标题行（第一篇/第1集/第001章等）把已导入的书重新拆章，
// 不用删书重导；图片按引用保留，书签/划线位置可能偏移
async function resplitToc(book) {
  if (!await confirmDialog('按正文里的章节标题重新拆分目录？\n阅读进度会回到第一章，书签和划线位置可能偏移。')) return;
  toast('正在重新识别目录…');
  try {
    const chapters = await DB.listChapters(book.id);
    const parts = [];
    for (const ch of chapters) {
      let cur = { title: ch.title, lines: [], images: ch.images || [] };
      parts.push(cur);
      for (const line of String(ch.text || '').split('\n')) {
        const plain = line.replace(/^\[\[H\]\]/, '').trim();
        if (isChapterTitleLine(plain) && plain !== ch.title) {
          cur = { title: plain, lines: [], images: ch.images || [] };
          parts.push(cur);
        } else {
          cur.lines.push(line);
        }
      }
    }
    const cleaned = parts
      .map((pt) => {
        const text = pt.lines.join('\n').replace(/^\n+|\n+$/g, '');
        return { title: pt.title, text, images: (pt.images || []).filter((img) => text.includes(`[[IMG:${img.id}]]`)) };
      })
      .filter((pt) => pt.text.trim() || pt.title);
    if (cleaned.length <= chapters.length) {
      toast(`没识别出更多章节（当前 ${chapters.length} 章）`);
      return;
    }
    await DB.deleteChapters(book.id);
    await DB.putChapters(cleaned.map((c, i) => ({
      id: `${book.id}:${i}`, bookId: book.id, idx: i, title: c.title, text: c.text, links: [], images: c.images,
    })));
    book.totalChapters = cleaned.length;
    book.chapterTitles = cleaned.map((c) => c.title);
    book.chapterWordCounts = cleaned.map((c) => c.text.length);
    book.progress = { chapter: 0, page: 0, percent: 0 };
    book.updatedAt = Date.now();
    book.contentUpdatedAt = Date.now();
    await DB.putBook(book);
    scheduleSync();
    toast(`目录重新识别完成：${chapters.length} 章 → ${cleaned.length} 章`);
    renderShelf();
  } catch (err) {
    toast(`重新识别失败：${err.message || err}`);
  }
}

async function exportBookFile(book) {
  try {
    let blob = null; let name = book.title;
    const orig = await DB.getFile(book.id).catch(() => null);
    if (orig) { blob = new Blob([orig]); name += '.' + book.format; }
    else if (book.format === 'txt') {
      const parts = [];
      await DB.eachChapter(book.id, (c) => parts.push(c.title + '\n\n' + c.text));
      blob = new Blob([parts.join('\n\n')], { type: 'text/plain' }); name += '.txt';
    } else { toast(`《${book.title}》是旧版导入的、没存原始文件，重新导入后可导出`); return false; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]/g, '_');
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return true;
  } catch (err) { toast(`导出失败：${err.message || err}`); return false; }
}
async function importFiles(files, targetGroup = '') {
  if (!files.length) return;
  const progress = showProgressModal('导入书籍');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30))); // 先让进度弹窗画出来
  let doneCount = 0;
  let okCount = 0;
  let failCount = 0;
  for (const file of files) {
    progress.update({ current: doneCount, total: files.length, title: file.name });
    try {
      const ext = file.name.split('.').pop().toLowerCase();
      const id = uid();
      if (ext === 'pdf') {
        const buffer = await file.arrayBuffer();
        const pdfjs = await loadPdfjs();
        // 给 pdfjs 传拷贝：它会 detach 传入的 buffer，原件还要存进书架
        const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;
        const book = {
          id, title: file.name.replace(/\.pdf$/i, ''), author: '', format: 'pdf', cover: null,
          totalChapters: doc.numPages, cloud: false, group: targetGroup || '', createdAt: Date.now(), updatedAt: Date.now(), contentUpdatedAt: Date.now(), lastReadAt: 0,
          progress: { chapter: 0, page: 0, percent: 0 },
        };
        await DB.putFile(id, buffer);
        await DB.putBook(book);
        okCount++;
        try { await doc.destroy(); } catch { /* 已导入成功，销毁失败不算导入失败 */ }
      } else if (['txt','epub','mobi','azw3','azw'].includes(ext)) {
        const parsed = ext === 'txt' ? await parseTxt(file) : ext === 'epub' ? await parseEpub(file, (done, total) => progress.update({ current: doneCount + 0.7 * done / Math.max(1, total), total: files.length, title: file.name })) : await parseMobi(file, (done, total) => progress.update({ current: doneCount + 0.7 * done / Math.max(1, total), total: files.length, title: file.name }));
        const book = {
          id, title: parsed.title, author: parsed.author, format: parsed.format, cover: parsed.cover,
          totalChapters: parsed.chapters.length, chapterTitles: parsed.chapters.map((c) => c.title), chapterWordCounts: parsed.chapters.map((c) => c.text.length), wordCount: parsed.chapters.reduce((n, c) => n + c.text.length, 0), cloud: false, group: targetGroup || '', createdAt: Date.now(), updatedAt: Date.now(), contentUpdatedAt: Date.now(), lastReadAt: 0,
          progress: { chapter: 0, page: 0, percent: 0 },
        };
        await DB.putChapters(
          parsed.chapters.map((c, i) => ({ id: `${id}:${i}`, bookId: id, idx: i, title: c.title, text: c.text, links: c.links || [], images: c.images || [] })),
          (done, total) => progress.update({ current: doneCount + 0.7 + 0.3 * done / Math.max(1, total), total: files.length, title: file.name }),
        );
        await DB.putBook(book);
        try { await DB.putFile(id, await file.arrayBuffer()); } catch { /* 原始文件存失败不影响导入 */ }
        okCount++;
      } else {
        failCount++;
        toast(`不支持的格式：${file.name}`);
        continue;
      }
    } catch (err) {
      failCount++;
      console.error(err);
      toast(`导入失败：${file.name}（${err.message || err}）`);
    }
    doneCount++;
    progress.update({ current: doneCount, total: files.length, title: file.name });
  }
  progress.close();
  toast(failCount ? `导入完成：成功 ${okCount} 本，失败 ${failCount} 本` : `导入完成，共 ${okCount} 本`);
  scheduleSync();
  renderShelf();
}

document.addEventListener('dragover', (e) => {
  if (R.book) return;
  e.preventDefault();
  if (!document.querySelector('.drop-overlay')) {
    const o = document.createElement('div');
    o.className = 'drop-overlay';
    o.innerHTML = `<div class="drop-box">松开鼠标，导入书籍${shelfGroup && shelfGroup !== '__none__' ? `到分组「${esc(shelfGroup)}」` : ''}<br/><small>支持 txt / epub / pdf / mobi / azw3，可多选</small></div>`;
    document.body.appendChild(o);
  }
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.querySelector('.drop-overlay')?.remove(); });
document.addEventListener('drop', (e) => {
  document.querySelector('.drop-overlay')?.remove();
  if (R.book) return;
  e.preventDefault();
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) importFiles(files, shelfGroup && shelfGroup !== '__none__' ? shelfGroup : '');
});
let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

// ---------------- 阅读器 ----------------
const R = {
  book: null, toc: [], chapterIdx: 0, chapterTitle: '', fullText: '',
  pages: [], pageIdx: 0, highlights: [], bookmarks: [],
  chapterLinks: {}, chapterImages: {}, returnStack: [],
  pdfDoc: null, pdfPage: 1, flipping: false, barsHidden: false,
};
let stageEl = null, basePageEl = null;

let readTimer = null;
let readTicks = 0;
function startReadTimer() {
  stopReadTimer();
  readTicks = 0;
  readTimer = setInterval(async () => {
    if (!R.book || document.hidden) return;
    R.book.readSeconds = (R.book.readSeconds || 0) + 10;
    readTicks++;
    const day = new Date().toISOString().slice(0, 10);
    const days = (await DB.getKV('readDays')) || {};
    days[day] = (days[day] || 0) + 10;
    DB.putKV('readDays', days).catch(() => {});
    if (readTicks % 6 === 0) DB.putBook(R.book).catch(() => {});
  }, 10000);
}
function stopReadTimer() {
  clearInterval(readTimer);
  readTimer = null;
}

let openingBook = false;
async function openBookAnimated(id, coverEl) {
  if (window.xiaomanDesktop?.openReaderWindow && !location.hash.startsWith('#read=')) {
    const book = await DB.getBook(id);
    await window.xiaomanDesktop.openReaderWindow({ bookId: id, title: book?.title || '小满阅读器' });
    return;
  }
  if (openingBook) return;
  if (coverEl) {
    const r = coverEl.getBoundingClientRect();
    const clone = coverEl.cloneNode(true);
    clone.className += ' open-anim-clone';
    clone.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`;
    document.body.appendChild(clone);
    requestAnimationFrame(() => clone.classList.add('expand'));
    setTimeout(() => clone.remove(), 380);
  }
  await openBook(id);
}

async function openBook(id) {
  if (openingBook) return;
  openingBook = true;
  // 同步放后台，不阻塞打开（切后台回来网络未恢复时同步会挂起，曾导致点书没反应）
  Promise.race([autoSyncOnOpen(), new Promise((res) => setTimeout(res, 8000))]).catch(() => {});
  try {
  const book = await DB.getBook(id);
  if (!book) return;
  R.book = book;
  R.returnStack = [];
  R.chapterLinks = {};
  R.chapterImages = {};
  R.highlights = await DB.listHighlights(id);
  R.bookmarks = await DB.listBookmarks(id);
  book.lastReadAt = Date.now();
  book.updatedAt = Date.now();
  await DB.putBook(book);
  if (book.format === 'pdf') {
    const data = await DB.getFile(id);
    const pdfjs = await loadPdfjs();
    R.pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
    R.pdfPage = clamp(((book.progress && book.progress.chapter) || 0) + 1, 1, R.pdfDoc.numPages);
    R.toc = await pdfToc(R.pdfDoc);
    renderReaderShell();
    await setupPdfScroll();
  } else {
    if (book.chapterTitles && book.chapterTitles.length) {
      R.toc = book.chapterTitles.map((title, idx) => ({ idx, title }));
    } else {
      // 旧书没有目录缓存：加载一次并存回书记录，下次打开不再全量读章节
      const chapters = await DB.listChapters(id);
      R.toc = chapters.map((c) => ({ idx: c.idx, title: c.title }));
      book.chapterTitles = R.toc.map((c) => c.title);
      DB.putBook(book).catch(() => {});
    }
    renderReaderShell();
    const startChapter = clamp((book.progress && book.progress.chapter) || 0, 0, Math.max(0, R.toc.length - 1));
    await loadChapter(startChapter, (book.progress && book.progress.page) || 0);
  }
  updateChrome();
  startReadTimer();
  } catch (err) {
    console.error(err);
    toast(`打开失败：${err.message || err}`);
    R.book = null;
    renderShelf();
  } finally {
    openingBook = false;
  }
}

async function pdfToc(doc) {
  try {
    const outline = await doc.getOutline();
    if (outline && outline.length) {
      const items = [];
      const walk = async (nodes, depth) => {
        for (const node of nodes) {
          let page = null;
          try {
            const dest = typeof node.dest === 'string' ? await doc.getDestination(node.dest) : node.dest;
            if (dest && dest[0]) page = (await doc.getPageIndex(dest[0])) + 1;
          } catch { /* ignore */ }
          if (page) items.push({ idx: page - 1, title: '　'.repeat(depth) + node.title });
          if (node.items && node.items.length) await walk(node.items, depth + 1);
        }
      };
      await walk(outline, 0);
      if (items.length) return items;
    }
  } catch { /* ignore */ }
  return Array.from({ length: doc.numPages }, (_, i) => ({ idx: i, title: `第 ${i + 1} 页` }));
}

function setStatusBarHidden(hidden) {
  if (Capacitor.isNativePlatform()) NativeBridge.setStatusBarHidden({ hidden }).catch(() => {});
}
function applyPcColumns() {
  document.body.style.setProperty('--pc-width', `${settings.pcWidth || 1000}px`);
  document.body.classList.toggle('pc-single', settings.pcColumns === 'single');
  document.body.classList.toggle('pc-double', settings.pcColumns === 'double');
}
async function pcRepaginate() {
  await saveSettings();
  if (!R.book || R.book.format === 'pdf') return;
  const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
  if (settings.flipMode === 'scroll') { R.pages = [R.segments]; R.pageIdx = 0; }
  else { R.pages = paginate(R.segments); R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1); }
  renderBasePage(); updateChrome();
}
function bindPcTopbar() {
  const tocToggle = document.getElementById('pcTocToggle');
  if (tocToggle) tocToggle.onclick = () => {
    const toc = document.getElementById('pcToc');
    const reader = document.getElementById('reader');
    const hidden = toc.style.display === 'none';
    toc.style.display = hidden ? '' : 'none';
    reader.classList.toggle('pc-toc-hidden', !hidden);
    setTimeout(() => { if (settings.flipMode !== 'scroll' && R.book?.format !== 'pdf') pcRepaginate(); }, 300);
    pcRepaginate();
  };
  const mode = document.getElementById('pcReadMode');
  if (mode) mode.onchange = async () => {
    settings.flipMode = mode.value === 'scroll' ? 'scroll' : 'smooth';
    await saveSettings();
    if (R.book.format === 'pdf') { setupPdfScroll(); updateChrome(); }
    else await loadChapter(R.chapterIdx, 0);
  };
  document.querySelectorAll('[data-pc-theme]').forEach((b) => {
    b.onclick = async () => { settings.theme = b.dataset.pcTheme; await saveSettings(); renderReaderShell(); if (R.book.format === 'pdf') setupPdfScroll(); else renderBasePage(); updateChrome(); };
  });
  const fontStep = async (d) => {
    settings.fontSize = clamp(settings.fontSize + d, 14, 28);
    document.getElementById('pcFontVal').textContent = settings.fontSize;
    await pcRepaginate();
  };
  document.getElementById('pcFontMinus').onclick = () => fontStep(-1);
  document.getElementById('pcFontPlus').onclick = () => fontStep(1);
  document.getElementById('pcMoreBtn').onclick = (e) => openPcMoreSettings(e.currentTarget);
}
function openPcMoreSettings(anchor) {
  document.querySelector('.pc-more-panel')?.remove();
  const panel = document.createElement('div');
  panel.className = 'pc-more-panel';
  const radio = (name, val, cur, label) => `<label><input type="radio" name="${name}" value="${val}" ${String(cur) === String(val) ? 'checked' : ''}> ${label}</label>`;
  panel.innerHTML = `
    <div class="pc-more-sec"><div class="pc-more-title">字体</div>
      ${Object.entries(FONTS).map(([k, f]) => radio('pcFont', k, settings.font, f.name)).join('')}</div>
    <div class="pc-more-sec"><div class="pc-more-title">文字加粗</div>
      ${radio('pcBold', '1', settings.pcBold ? '1' : '0', '开启')}${radio('pcBold', '0', settings.pcBold ? '1' : '0', '关闭')}</div>
    <div class="pc-more-sec"><div class="pc-more-title">行间距</div>
      ${[1.0, 1.2, 1.5, 1.75, 2.0].map((v) => radio('pcLH', v, settings.lineHeight, v.toFixed(2).replace(/0$/, ''))).join('')}</div>
    <div class="pc-more-sec"><div class="pc-more-title">阅读区域最大宽度（仅滚动模式）</div>
      ${[800, 1000, 1200, 1400].map((v) => radio('pcWidth', v, settings.pcWidth || 1000, v)).join('')}</div>
    <div class="pc-more-sec"><div class="pc-more-title">分页模式（仅翻页模式）</div>
      ${radio('pcCols', 'auto', settings.pcColumns || 'auto', '自适应')}${radio('pcCols', 'single', settings.pcColumns || 'auto', '强制单页')}${radio('pcCols', 'double', settings.pcColumns || 'auto', '强制双页')}</div>
    <div class="pc-more-sec"><div class="pc-more-title">文字划选菜单</div>
      ${radio('pcSel', 'auto', settings.pcSelMenu || 'auto', '自动弹出')}${radio('pcSel', 'right', settings.pcSelMenu || 'auto', '鼠标右键弹出')}${radio('pcSel', 'off', settings.pcSelMenu || 'auto', '彻底禁止弹出')}</div>`;
  document.body.appendChild(panel);
  const r = anchor.getBoundingClientRect();
  panel.style.left = `${clamp(r.left, 8, window.innerWidth - 470)}px`;
  panel.style.top = `${r.bottom + 6}px`;
  panel.addEventListener('change', async (e) => {
    const { name, value } = e.target;
    if (name === 'pcFont') { settings.font = value; ensureWebFont(value).catch(() => {}); }
    if (name === 'pcBold') settings.pcBold = value === '1';
    if (name === 'pcLH') settings.lineHeight = Number(value);
    if (name === 'pcWidth') { settings.pcWidth = Number(value); applyPcColumns(); }
    if (name === 'pcCols') { settings.pcColumns = value; applyPcColumns(); }
    if (name === 'pcSel') settings.pcSelMenu = value;
    await pcRepaginate();
  });
  setTimeout(() => document.addEventListener('pointerdown', function h(ev) {
    if (!panel.contains(ev.target)) { panel.remove(); document.removeEventListener('pointerdown', h); }
  }), 0);
}
function renderReaderShell() {
  applyPcColumns();
  setStatusBarHidden(true);
  document.body.classList.toggle('pc', isPC());
  const isPdf = R.book.format === 'pdf';
  R.barsHidden = isPC();
  app.innerHTML = `
    <div class="reader ${isPC() ? 'pc-reader' : ''}" id="reader" data-theme="${settings.theme}">
      ${isPC() ? `<div class="reader-bar top pc-topbar">
        <span class="pc-app-name">小满阅读器</span>
        <button class="pc-tool" id="backBtn" title="书架">▦ 书架</button>
        <button class="pc-tool" id="pcTocToggle" title="目录">☰ 目录</button>
        <button class="pc-tool" id="marksBtn" title="笔记">✎ 笔记</button>
        <span class="pc-sep"></span>
        <label class="pc-tool-label">阅读模式 <select id="pcReadMode">
          <option value="flip" ${settings.flipMode !== 'scroll' ? 'selected' : ''}>翻页阅读</option>
          <option value="scroll" ${settings.flipMode === 'scroll' ? 'selected' : ''}>滚动阅读</option>
        </select></label>
        <span class="pc-tool-label">配色 ${Object.entries(THEMES).map(([k, c]) => `<button class="theme-dot ${settings.theme === k ? 'sel' : ''}" data-pc-theme="${k}" style="background:${c}" title="${k}"></button>`).join('')}</span>
        <span class="pc-tool-label">字号 <button class="pc-tool" id="pcFontMinus">−</button> <span id="pcFontVal">${settings.fontSize}</span> <button class="pc-tool" id="pcFontPlus">＋</button></span>
        <button class="pc-tool" id="pcMoreBtn">⚙ 更多设置</button>
        <span class="pc-top-spacer"></span>
        <button class="icon-btn" id="bookmarkBtn" title="加书签" aria-label="加书签"><svg class="bm-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg></button>
      </div>` : `<div class="reader-bar top">
        <button class="icon-btn back-arrow" id="backBtn" aria-label="返回书架">‹</button>
        <div class="title">${esc(R.book.title)}</div>
        <button class="icon-btn" id="bookmarkBtn" title="加书签" aria-label="加书签"><svg class="bm-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3h12v18l-6-4.5L6 21z"/></svg></button>
        <button class="icon-btn" id="readerMenuBtn" title="更多" aria-label="更多">⋮</button>
      </div>`}
      ${isPdf
        ? '<div class="pdf-stage" id="pdfStage"><div class="pdf-pages" id="pdfPages"></div></div>'
        : `${isPC() ? '<aside class="pc-toc" id="pcToc"></aside>' : ''}<div class="page-stage" id="stage"></div>`}
      <div class="page-header" id="pageHeader"></div>
      <div class="bookmark-ribbon" id="bookmarkRibbon" hidden></div>
      <div class="page-footer"><span id="pageNum"></span><span id="pageClock"></span></div>
      <button class="link-back" id="linkBackBtn" hidden>↩ 返回原处</button>
      <div class="reader-bar bottom">
        <div class="bottom-row chapter-row">
          <button class="chapter-btn" id="prevChapterBtn">${isPdf ? '上一页' : '上一章'}</button>
          <input type="range" id="progressSlider" min="0" max="1000" value="0" />
          <button class="chapter-btn" id="nextChapterBtn">${isPdf ? '下一页' : '下一章'}</button>
        </div>
        <div class="page-info" id="pageInfo"></div>
        ${isPC() ? '' : `<div class="toolbar-row">
          <button class="tool-btn" id="tocBtn"><span class="tool-icon">☰</span>目录</button>
          <button class="tool-btn" id="marksBtn"><span class="tool-icon">✎</span>标记</button>
          <button class="tool-btn" id="nightBtn"><span class="tool-icon">${settings.theme === 'dark' ? '☀' : '☾'}</span>${settings.theme === 'dark' ? '日间' : '夜间'}</button>
          ${isPdf ? '' : '<button class="tool-btn" id="ttsBtn"><span class="tool-icon">🎧</span>听书</button>'}
          ${isPdf ? '' : '<button class="tool-btn" id="settingsBtn"><span class="tool-icon">⚙</span>设置</button>'}
        </div>`}
      </div>
    </div>`;
  stageEl = document.getElementById('stage');
  document.getElementById('backBtn').onclick = () => {
    if (isPC() && window.xiaomanDesktop?.showShelf) { saveProgress(); window.xiaomanDesktop.showShelf(); }
    else closeReader();
  };
  const tocBtnEl = document.getElementById('tocBtn'); if (tocBtnEl) tocBtnEl.onclick = () => openDrawer('toc');
  document.getElementById('marksBtn').onclick = () => openDrawer('marks');
  document.getElementById('bookmarkBtn').onclick = addBookmark;
  const menuBtnEl = document.getElementById('readerMenuBtn'); if (menuBtnEl) menuBtnEl.onclick = (e) => openReaderMenu(e.currentTarget);
  const nightBtnEl = document.getElementById('nightBtn'); if (nightBtnEl) nightBtnEl.onclick = toggleNight;
  if (isPC()) bindPcTopbar();
  const setBtn = document.getElementById('settingsBtn');
  if (setBtn) setBtn.onclick = openSettings;
  const ttsBtn = document.getElementById('ttsBtn');
  if (ttsBtn) ttsBtn.onclick = openTtsPanel;
  document.getElementById('prevChapterBtn').onclick = () => jumpChapter(-1);
  document.getElementById('nextChapterBtn').onclick = () => jumpChapter(1);
  const slider = document.getElementById('progressSlider');
  slider.onchange = () => jumpToPercent(Number(slider.value) / 1000);
  document.getElementById('linkBackBtn').onclick = returnFromLink;
  updateLinkBackBtn();
  bindGestures(isPdf ? document.getElementById('pdfStage') : stageEl);
}

let prevTheme = 'paper';
async function toggleNight() {
  if (settings.theme === 'dark') settings.theme = prevTheme === 'dark' ? 'paper' : prevTheme;
  else { prevTheme = settings.theme; settings.theme = 'dark'; }
  await saveSettings();
  renderReaderShell();
  if (R.book.format === 'pdf') await renderPdfPage();
  else renderBasePage();
  updateChrome();
}

async function jumpChapter(dir) {
  if (!R.book) return;
  if (R.book.format === 'pdf') return turnPdfPage(dir);
  const idx = R.chapterIdx + dir;
  if (idx < 0) { toast('已经是第一章了'); return; }
  if (idx >= R.toc.length) { toast('已经是最后一章了'); return; }
  // 点功能区上一章/下一章：功能区保持显示（滑动翻页才隐藏）
  dismissLinkBack();
  await loadChapter(idx, 0);
}

function openReaderMenu(anchor) {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim clear';
  scrim.onclick = closePanels;
  const menu = document.createElement('div');
  menu.className = 'popup-menu';
  menu.innerHTML = `
    <button data-act="bookmark">添加书签</button>
    <button data-act="marks">书签与划线</button>
    <button data-act="toc">目录</button>
    ${R.book.format === 'pdf' ? '' : '<button data-act="settings">阅读设置</button>'}
    <button data-act="sync">${isConfigured() ? '立即同步' : '同步设置'}</button>
    <button data-act="shelf">返回书架</button>`;
  document.body.append(scrim, menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${clamp(r.right - menu.offsetWidth, 8, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.querySelector('[data-act="bookmark"]').onclick = () => { closePanels(); addBookmark(); };
  menu.querySelector('[data-act="marks"]').onclick = () => openDrawer('marks');
  menu.querySelector('[data-act="toc"]').onclick = () => openDrawer('toc');
  const setItem = menu.querySelector('[data-act="settings"]');
  if (setItem) setItem.onclick = openSettings;
  menu.querySelector('[data-act="sync"]').onclick = () => { closePanels(); handleSyncButton(null); };
  menu.querySelector('[data-act="shelf"]').onclick = closeReader;
}

async function closeReader() {
  stopReadTimer();
  if (R.customSel) clearCustomSel();
  // 听书不中断：收起全屏播放页，保留悬浮条+通知栏控制，退出书籍继续播
  if (TTS.active) {
    TTS.detached = true;
    TTS.bookId = R.book.id; TTS.bookTitle = R.book.title; TTS.toc = R.toc; TTS.cover = R.book.cover || '';
    document.getElementById('ttsPlayer')?.remove();
    showTtsFloat();
  }
  clearInterval(autoReadTimer); autoReadTimer = null;
  const wasCloud = R.book && R.book.cloud;
  await saveProgress();
  // 回书架时立刻把进度推到云端，不等防抖
  if (wasCloud && isConfigured()) syncNow().catch(() => {});
  if (R.pdfDoc) { try { await R.pdfDoc.destroy(); } catch { /* ignore */ } R.pdfDoc = null; }
  R.book = null;
  closePanels();
  if (window.xiaomanDesktop?.closeReaderWindow && location.hash.startsWith('#read=')) {
    await window.xiaomanDesktop.closeReaderWindow();
    return;
  }
  if (shelfTab === 'reading') renderReadingPage();
  else renderShelf();
}

function currentPercent() {
  if (!R.book) return 0;
  if (R.book.format === 'pdf') return R.pdfDoc ? R.pdfPage / R.pdfDoc.numPages : 0;
  const total = Math.max(1, R.toc.length);
  const inChapter = R.pages.length ? (R.pageIdx + 1) / R.pages.length : 0;
  return clamp((R.chapterIdx + inChapter) / total, 0, 1);
}

async function saveProgress() {
  if (!R.book) return;
  R.book.progress = {
    chapter: R.book.format === 'pdf' ? R.pdfPage - 1 : R.chapterIdx,
    page: R.pageIdx,
    percent: currentPercent(),
  };
  R.book.lastReadAt = Date.now();
  R.book.updatedAt = Date.now();
  await DB.putBook(R.book);
  // 云端书的阅读进度自动同步（防抖），不用手动点同步
  if (R.book.cloud) scheduleSync();
}

function setBarsHidden(hidden) {
  R.barsHidden = hidden;
  document.getElementById('reader')?.classList.toggle('hide-bars', hidden);
}

function updateChrome() {
  applyBrightness();
  const info = document.getElementById('pageInfo');
  const slider = document.getElementById('progressSlider');
  if (!info || !R.book) return;
  if (R.book.format === 'pdf') {
    info.textContent = `第 ${R.pdfPage} / ${R.pdfDoc.numPages} 页 · ${Math.round(currentPercent() * 100)}%`;
  } else if (settings.flipMode === 'scroll') {
    info.textContent = `${R.chapterTitle} · ${Math.round(currentPercent() * 100)}%`;
  } else {
    info.textContent = `${R.chapterTitle} · ${R.pageIdx + 1}/${R.pages.length} 页 · ${Math.round(currentPercent() * 100)}%`;
  }
  if (slider && document.activeElement !== slider) slider.value = Math.round(currentPercent() * 1000);
  // 当前页有书签时，右上角显示书签缎带标识
  const pageNum = document.getElementById('pageNum');
  if (pageNum) {
    // 当前页码 / 全书总页数（按字数估算全书页数）
    if (R.book.format === 'pdf') {
      pageNum.textContent = `${R.pdfPage}/${R.pdfDoc.numPages}`;
    } else {
      const counts = R.book.chapterWordCounts || [];
      const chapterWords = counts[R.chapterIdx] || (R.fullText || '').length || 1;
      // 每页字数按屏幕容量估算（与当前章长短无关，总页数不跳）
      const lines = Math.max(5, Math.floor((window.innerHeight - 120) / (settings.fontSize * settings.lineHeight)));
      const charsPerLine = Math.max(8, Math.floor((window.innerWidth - 52) / settings.fontSize));
      const charsPerPage = Math.max(50, Math.round(lines * charsPerLine * 0.92));
      const totalPages = Math.max(1, Math.round((R.book.wordCount || chapterWords) / charsPerPage));
      const before = counts.slice(0, R.chapterIdx).reduce((n, x) => n + x, 0);
      let cur = Math.max(1, Math.round(currentPercent() * totalPages));
      // 页码随翻页方向至少变化 1，且不倒退/不乱跳
      const last = R._lastPageNum;
      if (last && last.bookId === R.book.id) {
        const posNow = R.chapterIdx * 100000 + R.pageIdx;
        const posLast = last.chapter * 100000 + (last.page || 0);
        if (posNow > posLast && cur <= last.cur) cur = last.cur + 1;
        else if (posNow < posLast && cur >= last.cur) cur = last.cur - 1;
        else if (posNow === posLast) cur = last.cur;
      }
      cur = clamp(cur, 1, totalPages);
      R._lastPageNum = { bookId: R.book.id, chapter: R.chapterIdx, page: R.pageIdx, cur };
      pageNum.textContent = `${clamp(cur, 1, totalPages)}/${totalPages}`;
    }
  }
  const pageHeader = document.getElementById('pageHeader');
  if (pageHeader) {
    pageHeader.textContent = R.book.format === 'pdf' ? `第 ${R.pdfPage} 页` : (R.chapterTitle || '');
  }
  const clock = document.getElementById('pageClock');
  if (clock) {
    const now = new Date();
    clock.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }
  updateBookmarkRibbon();
  renderPcToc();
}
function renderPcToc() {
  const el = document.getElementById('pcToc');
  if (!el || !R.toc) return;
  if (el.dataset.chapter === String(R.chapterIdx) && el.dataset.book === R.book.id) return;
  el.dataset.chapter = String(R.chapterIdx);
  el.dataset.book = R.book.id;
  const counts = R.book.chapterWordCounts || [];
  const total = counts.reduce((n, x) => n + x, 0) || 1;
  let before = 0;
  el.innerHTML = R.toc.map((t) => {
    const pct = Math.round((before / total) * 100);
    before += counts[t.idx] || 0;
    return `<button class="pc-toc-item ${t.idx === R.chapterIdx ? 'active' : ''}" data-toc="${t.idx}"><span>${esc(t.title)}</span><small>${pct}%</small></button>`;
  }).join('');
  el.querySelectorAll('[data-toc]').forEach((btn) => {
    btn.onclick = () => loadChapter(Number(btn.dataset.toc), 0);
  });
  el.querySelector('.pc-toc-item.active')?.scrollIntoView({ block: 'center' });
  if (!el.querySelector('.pc-toc-resize')) {
    const handle = document.createElement('div');
    handle.className = 'pc-toc-resize';
    el.appendChild(handle);
    handle.onpointerdown = (e) => {
      e.preventDefault();
      const startX = e.clientX; const startW = el.offsetWidth;
      const move = (ev) => { el.style.width = `${clamp(startW + ev.clientX - startX, 180, 520)}px`; };
      const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); if (settings.flipMode !== 'scroll' && R.book?.format !== 'pdf') pcRepaginate(); };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    };
  }
}

function updateBookmarkRibbon(chapter, page) {
  const ch = chapter != null ? chapter : (R.book.format === 'pdf' ? R.pdfPage - 1 : R.chapterIdx);
  const pg = page != null ? page : R.pageIdx;
  const hasBookmark = R.bookmarks.some((b) => b.chapter === ch
    && (R.book.format === 'pdf' || b.page === pg));
  const ribbon = document.getElementById('bookmarkRibbon');
  if (ribbon) ribbon.hidden = true; // 书签缎带已画进每一页，翻页跟着动
  const bmBtn = document.getElementById('bookmarkBtn');
  if (bmBtn) {
    const svg = bmBtn.querySelector('svg');
    if (svg) svg.setAttribute('fill', hasBookmark ? 'currentColor' : 'none');
    bmBtn.classList.toggle('on', hasBookmark);
  }
}

// ---------- 分页 ----------
function normalizeTitle(t) {
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  return String(t || '')
    .replace(/第([一二三四五六七八九十百千]+)([章节回])/, (m, num, unit) => {
      let n = 0;
      if (num.length === 1) n = digits[num] || num;
      else if (num.startsWith('十')) n = 10 + (digits[num[1]] || 0);
      else if (num[1] === '十') n = (digits[num[0]] || 0) * 10 + (digits[num[2]] || 0);
      return `第${n}${unit}`;
    })
    .replace(/[\s　:：、，.。·\-—_《》「」『』()（）【】[\]]/g, '')
    .toLowerCase();
}

function chapterSegments(title, text) {
  const full = `${title}\n${text}`;
  const segments = title ? [{ text: title, start: 0, kind: 'title' }] : [];
  let offset = title.length + 1;
  let checkedFirstPara = false;
  for (const para of text.split('\n')) {
    // 整段作为一个 segment，分页时由 splitToFit 按页拆分；
    // 以前按句切块渲染成多个 <p>，段落中间会出现假换行
    const imgMatch = para.match(/^\[\[IMG:(.+)\]\]$/);
    if (para.startsWith('[[CAP]]')) {
      segments.push({ text: para.slice(7), start: offset + 7, kind: para.length <= 67 ? 'caption' : 'para', first: true, end: true });
      checkedFirstPara = true;
    } else if (para.startsWith('[[H]]')) {
      const hText = para.slice(5);
      const isCap = /^(图|表|Figure|Fig\.|Table)\s*[0-9一二三四五六七八九十]+(?:[-—–.][0-9]+)?(?=[\s:：、]|$)/.test(hText.trim());
      if (!checkedFirstPara && hText.trim() && normalizeTitle(hText) === normalizeTitle(title)) {
        segments.push({ text: para, start: offset, kind: 'hidden' }); // 首段标题与章标题重复，隐藏
      } else {
        segments.push({ text: hText, start: offset + 5, kind: isCap ? 'caption' : 'heading', first: true, end: true });
      }
      checkedFirstPara = true;
    } else if (imgMatch) {
      segments.push({ text: para, start: offset, kind: 'img', imgId: imgMatch[1] });
    } else if (!checkedFirstPara && para.trim()
      && normalizeTitle(para) === normalizeTitle(title)) {
      // 正文首段就是章节标题（旧书解析时没去掉）：隐藏渲染，偏移不变
      segments.push({ text: para, start: offset, kind: 'hidden' });
      checkedFirstPara = true;
    } else {
      const t = para.trim();
      // 旧书没打标题标记：短、无句末标点的段落多半是小标题（仅 epub）
      const isCaption = t.length <= 60 && /^(图|表|Figure|Fig\.|Table)\s*[0-9一二三四五六七八九十]+(?:[-—–.][0-9]+)?(?=[\s:：、]|$)/.test(t) && !/[。！？]/.test(t);
      const wholeLink = (R.chapterLinks[R.chapterIdx] || []).some((l) => l.start <= offset && l.end >= offset + para.length);
      const looksHeading = !wholeLink && R.book && R.book.format === 'epub' && t.length >= 2 && t.length <= 18
        && !isCaption
        && !/[。！？；：，、.!?;:…]/.test(t) && !/^[“"‘'（(]/.test(t) && checkedFirstPara;
      if (t) checkedFirstPara = true;
      segments.push({ text: para, start: offset, kind: isCaption ? 'caption' : looksHeading ? 'heading' : 'para', first: true, end: true });
    }
    offset += para.length + 1;
  }
  return { full, segments };
}

function applyTextStyle(el) {
  el.style.fontSize = `${settings.fontSize}px`;
  el.style.lineHeight = String(settings.lineHeight);
  el.style.fontFamily = fontCss();
  el.style.fontWeight = isPC() && settings.pcBold ? '700' : '';
  el.style.setProperty('--para-gap', `${settings.paraSpacing ?? 0.9}em`);
}

function applyPageBg(pageEl) {
  if (!pageEl) return;
  if (settings.customBg && customBgData) {
    pageEl.style.backgroundImage = `url(${customBgData})`;
    pageEl.style.backgroundSize = 'cover';
    pageEl.style.backgroundPosition = 'center';
  } else {
    pageEl.style.backgroundImage = '';
  }
}

function applyBrightness() {
  const reader = document.getElementById('reader');
  if (!reader) return;
  let dim = document.getElementById('brightnessDim');
  if (!dim) {
    dim = document.createElement('div');
    dim.id = 'brightnessDim';
    dim.className = 'brightness-dim';
    reader.appendChild(dim);
  }
  const b = settings.brightness ?? 1;
  dim.style.opacity = String(Math.max(0, 1 - b) * 0.75);
  reader.classList.toggle('eye-care', !!settings.eyeCare);
  reader.classList.toggle('has-custom-bg', !!(settings.customBg && customBgData));
  reader.style.backgroundImage = ''; // 背景图挂在每一页上，翻页时跟着书页一起动
  document.querySelectorAll('#reader .page').forEach(applyPageBg);
}

let autoReadTimer = null;
function restartAutoRead() {
  clearInterval(autoReadTimer);
  autoReadTimer = null;
  if (settings.autoRead > 0) {
    autoReadTimer = setInterval(() => {
      if (R.book && !document.hidden) turnPage(1);
    }, settings.autoRead * 1000);
  }
}

function cacheChapterLinks(idx, chapter) {
  // 章节文本偏移 -> 阅读器全文偏移（前面还有章节标题和换行）
  const base = chapter.title.length + 1;
  R.chapterLinks[idx] = (chapter.links || []).map((l) => ({
    ...l, start: l.start + base, end: l.end + base,
  }));
}

function cacheChapterImages(idx, chapter) {
  const map = {};
  (chapter.images || []).forEach((img) => { map[img.id] = img.data; });
  R.chapterImages[idx] = map;
}

function segmentHtml(seg) {
  if (seg.kind === 'hidden') return '';
  if (seg.kind === 'img') {
    const data = (R.chapterImages[R.chapterIdx] || {})[seg.imgId];
    if (!data) return `<div class="fig-caption" data-start="${seg.start}">[图片]</div>`;
    const size = (R.imageSizes && R.imageSizes[seg.imgId]) || null;
    // 预留宽高比：图片没解码完时也占对高度，分页测量和实际渲染一致，不挤掉后面的字
    const style = size ? ` style="aspect-ratio:${size.w}/${size.h};width:min(100%,${(62 * size.w / size.h).toFixed(1)}vh)"` : '';
    return `<div class="book-img-wrap" data-start="${seg.start}"><img class="book-img" src="${data}" alt="" draggable="false"${style} /></div>`;
  }
  const end = seg.start + seg.text.length;
  const hits = R.highlights
    .filter((h) => h.chapter === R.chapterIdx && h.end > seg.start && h.start < end)
    .map((h) => ({ ...h, s: Math.max(h.start, seg.start) - seg.start, e: Math.min(h.end, end) - seg.start }))
    .sort((a, b) => a.s - b.s);
  const links = (R.chapterLinks[R.chapterIdx] || [])
    .filter((l) => l.end > seg.start && l.start < end)
    .map((l) => ({ ...l, s: Math.max(l.start, seg.start) - seg.start, e: Math.min(l.end, end) - seg.start }));
  // 听书当前句高亮
  const ttsCur = (TTS.active && TTS.chapterIdx === R.chapterIdx && TTS.sentences[TTS.idx])
    ? TTS.sentences[TTS.idx] : null;
  const ttsRange = ttsCur && ttsCur.end > seg.start && ttsCur.start < end
    ? { s: Math.max(ttsCur.start, seg.start) - seg.start, e: Math.min(ttsCur.end, end) - seg.start }
    : null;
  // 按划线与链接的边界切分，逐段套样式，两者重叠也能正确渲染
  const customSel = (R.customSel && R.customSel.chapter === R.chapterIdx && R.customSel.end > seg.start && R.customSel.start < end)
    ? { s: Math.max(R.customSel.start, seg.start) - seg.start, e: Math.min(R.customSel.end, end) - seg.start } : null;
  const points = new Set([0, seg.text.length]);
  if (customSel) { points.add(customSel.s); points.add(customSel.e); }
  hits.forEach((h) => { points.add(h.s); points.add(h.e); });
  links.forEach((l) => { points.add(l.s); points.add(l.e); });
  if (ttsRange) { points.add(ttsRange.s); points.add(ttsRange.e); }
  const sorted = [...points].sort((a, b) => a - b);
  let html = '';
  for (let i = 0; i + 1 < sorted.length; i++) {
    const s = sorted[i];
    const e = sorted[i + 1];
    if (e <= s) continue;
    let chunk = esc(seg.text.slice(s, e));
    const h = hits.find((x) => x.s <= s && x.e >= e);
    if (h) {
      const c = COLORS[h.color] || COLORS.yellow;
      chunk = `<mark class="hl" data-hl="${h.id}" data-style="${h.style}" style="--hl:${c.bg};--hl-solid:${c.solid}">${chunk}</mark>`;
    }
    if (ttsRange && ttsRange.s <= s && ttsRange.e >= e) chunk = `<mark class="tts-cur">${chunk}</mark>`;
    if (customSel && customSel.s <= s && customSel.e >= e) chunk = `<mark class="custom-sel">${chunk}</mark>`;
    const l = links.find((x) => x.s <= s && x.e >= e);
    if (l) chunk = `<a class="fn-link" data-tc="${l.targetChapter}" data-to="${l.targetOffset}">${chunk}</a>`;
    html += chunk;
  }
  if (seg.kind === 'title') return `<div class="chapter-title" data-start="${seg.start}">${html}</div>`;
  if (seg.kind === 'heading') return `<div class="sub-heading" data-start="${seg.start}">${html}</div>`;
  if (seg.kind === 'caption') return `<div class="fig-caption" data-start="${seg.start}">${html}</div>`;
  const cpl = Math.max(8, Math.floor((window.innerWidth - 52) / settings.fontSize));
  const lastLine = seg.text.length % cpl || cpl;
  const justifyLast = seg.end === false && lastLine / cpl > 0.55;
  const cls = [seg.first ? '' : 'no-indent', seg.end === false ? 'cont' : '', justifyLast ? 'justify-last' : ''].filter(Boolean).join(' ');
  return `<p class="${cls}" data-start="${seg.start}">${html}</p>`;
}

function pageHtml(segments, chapterIdx = R.chapterIdx, pageIdx = R.pageIdx) {
  const has = R.book && R.book.format !== 'pdf'
    && R.bookmarks.some((b) => b.chapter === chapterIdx && b.page === pageIdx);
  const ribbon = has ? '<div class="bookmark-ribbon in-page"></div>' : '';
  return `${ribbon}<div class="page-inner">${segments.map(segmentHtml).join('')}</div>`;
}

function paginate(segments, extraReserve = 0) {
  if (!stageEl) return [segments];
  // 用真实 .page 的克隆测量（同样的内边距/安全区/字号），探针元素和真页面结构不一致
  // 曾导致测量觉得放得下、真机最后一行却被切掉一半、翻页像缺字
  const measurePage = document.createElement('div');
  measurePage.className = 'page';
  measurePage.style.cssText = 'position:absolute;inset:0;visibility:hidden;pointer-events:none;';
  applyTextStyle(measurePage);
  const measure = document.createElement('div');
  measure.className = 'page-inner';
  measurePage.appendChild(measure);
  stageEl.appendChild(measurePage);
  // 底部再留一点余量：安卓导航栏/手势条可能盖住 WebView 底部一截。
  // 注意把测量高度本身缩掉预留量：scrollHeight 最小等于 clientHeight，
  // 若只在比较时减预留，连空内容都会判定放不下（一页一段事故）
  const reserve = Math.ceil(settings.fontSize * settings.lineHeight * 0.45) + 6 + extraReserve;
  const availH = measure.clientHeight - reserve;
  measure.style.height = `${availH}px`;
  const htmlCache = new Map();
  const htmlOf = (seg) => {
    if (!htmlCache.has(seg)) htmlCache.set(seg, segmentHtml(seg));
    return htmlCache.get(seg);
  };
  const fitsHtml = (html) => {
    measure.innerHTML = html;
    if (isPC()) {
      if (measure.scrollWidth > measure.clientWidth + 2) return false;
      // 多栏溢出会被 overflow:hidden 裁掉、scrollWidth 不一定变大，逐个子元素查矩形
      const mr = measure.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(measure);
      for (const r of range.getClientRects()) {
        if (r.width && (r.right > mr.right + 2 || r.bottom > mr.bottom + 2)) return false;
      }
      return true;
    }
    return measure.scrollHeight <= availH;
  };
  const splitToFit = (baseHtml, seg) => {
    if ((seg.kind !== 'para' && seg.kind !== 'heading' && seg.kind !== 'caption') || seg.text.length < 2) return null;
    let lo = 0;
    let hi = seg.text.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const head = { ...seg, text: seg.text.slice(0, mid), end: false };
      if (fitsHtml(baseHtml + segmentHtml(head))) lo = mid;
      else hi = mid - 1;
    }
    if (lo < 1) return null;
    // 尾巴太短（比如只剩一个句号去下一页）：把拆分点提前，让下一页至少带一小截
    if (seg.text.length - lo < 12 && lo > 12) lo = seg.text.length - 12;
    return [
      { ...seg, text: seg.text.slice(0, lo), end: false },
      { ...seg, text: seg.text.slice(lo), start: seg.start + lo, first: false },
    ];
  };
  const pages = [];
  let current = [];
  let currentHtml = '';
  const queue = [...segments];
  while (queue.length) {
    const seg = queue.shift();
    const segHtml = htmlOf(seg);
    if (fitsHtml(currentHtml + segHtml)) {
      current.push(seg);
      currentHtml += segHtml;
    } else if (current.length) {
      const split = splitToFit(currentHtml, seg);
      if (split) current.push(split[0]);
      pages.push(current);
      current = [];
      currentHtml = '';
      queue.unshift(split ? split[1] : seg);
    } else {
      const split = splitToFit('', seg);
      if (split) {
        pages.push([split[0]]);
        queue.unshift(split[1]);
      } else {
        current.push(seg);
        currentHtml += segHtml;
      }
    }
  }
  if (current.length) pages.push(current);
  measurePage.remove();
  return pages.length ? pages : [segments];
}

// 渲染后自检：当前页内容若溢出可见高度（真机导航栏遮挡等），加大预留重排一次
function healPagination() {
  if (!basePageEl || settings.flipMode === 'scroll' || !R.book || R.book.format === 'pdf') return;
  const inner = basePageEl.querySelector('.page-inner');
  if (!inner) return;
  const overflow = isPC() ? inner.scrollWidth - inner.clientWidth : inner.scrollHeight - inner.clientHeight;
  if (overflow > 4) {
    const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
    R.pages = paginate(R.segments, overflow + 16);
    R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1);
    renderBasePage();
    updateChrome();
    saveProgress();
  }
}

async function loadChapter(idx, page = 0, scrollToEnd = false) {
  const chapter = await DB.getChapter(R.book.id, idx);
  if (!chapter) return false;
  R.chapterIdx = idx;
  R.chapterTitle = chapter.title;
  cacheChapterLinks(idx, chapter);
  cacheChapterImages(idx, chapter);
  // 图片先解码并记下尺寸再分页，否则测量时图片高度为 0、分页错位（缺字/末行半截）
  R.imageSizes = {};
  if (chapter.images && chapter.images.length) {
    await Promise.race([
      Promise.all(chapter.images.map((img) => new Promise((resolve) => {
        const el = new Image();
        el.onload = () => {
          if (el.naturalWidth) R.imageSizes[img.id] = { w: el.naturalWidth, h: el.naturalHeight };
          resolve();
        };
        el.onerror = resolve;
        el.src = img.data;
      }))),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  }
  const { full, segments } = chapterSegments(chapter.title, chapter.text);
  R.fullText = full;
  R.segments = segments;
  if (settings.flipMode === 'scroll') {
    R.pages = [segments];
    R.pageIdx = 0;
    renderBasePage();
    const scroller = basePageEl;
    scroller.scrollTop = scrollToEnd ? scroller.scrollHeight : 0;
  } else {
    R.pages = paginate(segments);
    R.pageIdx = clamp(page, 0, R.pages.length - 1);
    renderBasePage();
    healPagination();
  }
  updateChrome();
  saveProgress();
  // 网络字体还没到时先用兜底字体排版，到达后按原进度比例重排
  const fk = settings.font;
  if (FONTS[fk] && FONTS[fk].cdn && !webFontReady[fk]) {
    ensureWebFont(fk).then(() => {
      if (settings.font !== fk || !R.book || R.flipping || settings.flipMode === 'scroll') return;
      const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
      R.pages = paginate(R.segments);
      R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1);
      renderBasePage();
      updateChrome();
    }).catch(() => {});
  }
  return true;
}

function renderBasePage() {
  if (!stageEl) return;
  stageEl.querySelectorAll('.flip-layer, .page:not(.base)').forEach((n) => n.remove());
  let page = stageEl.querySelector('.page.base');
  if (!page) {
    page = document.createElement('div');
    page.className = 'page base';
    stageEl.appendChild(page);
  }
  basePageEl = page;
  page.classList.toggle('scroll-mode', settings.flipMode === 'scroll');
  applyTextStyle(page);
  applyPageBg(page);
  const keepScroll = settings.flipMode === 'scroll' ? page.scrollTop : 0;
  page.innerHTML = pageHtml(R.pages[R.pageIdx] || []);
  page.scrollTop = keepScroll;
  bindMarkClicks(page);
}

function openImageViewer(src) {
  document.querySelector('.img-viewer')?.remove();
  const v = document.createElement('div');
  v.className = 'img-viewer';
  v.innerHTML = `<img src="${src}" alt="图片"><div class="img-viewer-tip">点击关闭 · 右键保存图片</div>`;
  document.body.appendChild(v);
  const img = v.querySelector('img');
  let timer = null;
  img.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    timer = setTimeout(() => {
      document.querySelector('.img-save-btn')?.remove();
      const btn = document.createElement('button');
      btn.className = 'img-save-btn';
      btn.textContent = '保存图片';
      v.appendChild(btn);
      btn.onclick = async (ev) => {
        ev.stopPropagation(); btn.remove();
        try { await NativeBridge.saveImage({ dataUrl: src }); toast('图片已保存到相册'); }
        catch (err) { toast(`保存失败：${err.message || err}`); }
      };
    }, 550);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) =>
    img.addEventListener(ev, () => clearTimeout(timer)));
  v.onclick = () => v.remove(); // 再次点击退出查看
  v.oncontextmenu = (e) => {
    e.preventDefault(); e.stopPropagation();
    document.querySelector('.img-ctx-menu')?.remove();
    const m = document.createElement('div');
    m.className = 'img-ctx-menu';
    m.innerHTML = '<button>保存图片</button>';
    m.style.left = `${e.clientX}px`; m.style.top = `${e.clientY}px`;
    document.body.appendChild(m);
    m.querySelector('button').onclick = async (ev) => {
      ev.stopPropagation(); m.remove();
      try {
        if (Capacitor.isNativePlatform()) { await NativeBridge.saveImage({ dataUrl: src }); toast('图片已保存到相册'); }
        else if (window.xiaomanDesktop?.saveImageAs) {
          const r = await window.xiaomanDesktop.saveImageAs({ dataUrl: src });
          if (r && r.saved) toast(`图片已保存到 ${r.path}`); else if (r && r.error) toast(`保存失败：${r.error}`);
        } else { const a = document.createElement('a'); a.href = src; a.download = 'xiaoman-image.jpg'; a.click(); toast('图片已保存'); }
      } catch (err) { toast(`保存失败：${err.message || err}`); }
    };
    setTimeout(() => document.addEventListener('pointerdown', () => m.remove(), { once: true }), 0);
  };
}
function bindMarkClicks(root) {
  root.querySelectorAll('mark.hl').forEach((m) => {
    m.onclick = (e) => {
      e.stopPropagation();
      const h = R.highlights.find((x) => x.id === m.dataset.hl);
      if (h) showMarkEditor(h, m.getBoundingClientRect());
    };
  });
  root.querySelectorAll('img.book-img').forEach((img) => {
    img.onclick = (e) => { e.stopPropagation(); openImageViewer(img.src); };
  });
  root.querySelectorAll('a.fn-link').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      followLink(Number(a.dataset.tc), Number(a.dataset.to));
    };
  });
}

function updateLinkBackBtn() {
  const btn = document.getElementById('linkBackBtn');
  if (btn) btn.hidden = !R.returnStack.length;
}

// 用户点了屏幕/翻页/跳章等其他操作后，「返回原处」按钮消失（不再保留返回位置）
function dismissLinkBack() {
  if (!R.returnStack.length) return;
  R.returnStack = [];
  updateLinkBackBtn();
}

// 点脚注标注：记住当前位置，跳到注释处，左下角出现「返回原处」
async function followLink(targetChapter, targetOffset) {
  if (!R.book || R.book.format === 'pdf') return;
  R.returnStack.push({
    chapterIdx: R.chapterIdx,
    pageIdx: R.pageIdx,
    scrollTop: basePageEl ? basePageEl.scrollTop : 0,
  });
  updateLinkBackBtn();
  setBarsHidden(true);
  const tocTitle = (R.toc[targetChapter] && R.toc[targetChapter].title) || '';
  await jumpTo(targetChapter, 0, targetOffset + tocTitle.length + 1);
}

async function returnFromLink() {
  const pos = R.returnStack.pop();
  updateLinkBackBtn();
  if (!pos) return;
  await jumpTo(pos.chapterIdx, pos.pageIdx);
  if (settings.flipMode === 'scroll' && basePageEl) basePageEl.scrollTop = pos.scrollTop || 0;
}

// ---------- 听书（Edge 在线语音，失败切系统语音） ----------
const TTS_VOICES = {
  'zh-CN-XiaoxiaoNeural': '晓晓（女）',
  'zh-CN-YunxiNeural': '云希（男）',
  'zh-CN-XiaoyiNeural': '晓伊（女）',
  'zh-CN-YunyangNeural': '云扬（男）',
};
const TTS = {
  active: false, playing: false, useSystem: false,
  chapterIdx: 0, sentences: [], idx: 0,
  audio: null, cache: new Map(), sleepTimer: null, sleepMinutes: 0, generation: 0,
};

function splitSentences(chapterIdx) {
  // 以当前章全文（标题+正文）切句，偏移与阅读器全文一致
  const full = R.fullText;
  const sentences = [];
  const re = /[^。！？；…\n]+[。！？；…]?["」』）)]?/g;
  let m;
  while ((m = re.exec(full))) {
    const text = m[0].trim();
    if (!text || text.startsWith('[[IMG:')) continue;
    const start = m.index + m[0].indexOf(text);
    const para = (full.slice(0, start).match(/\n/g) || []).length;
    const prev = sentences[sentences.length - 1];
    // 短句合并，减少请求次数和句间停顿；单句上限约 140 字
    if (prev && prev.para === para && prev.text.length < 40 && prev.text.length + text.length <= 140) {
      prev.text += text;
      prev.end = start + text.length;
    } else {
      sentences.push({ text, start, end: start + text.length, para });
    }
  }
  return sentences;
}

function ttsAudioUrl(sentence) {
  const key = `${settings.ttsVoice}|${settings.ttsRate}|${sentence.text}`;
  if (!TTS.cache.has(key)) {
    const promise = synthesizeEdge(sentence.text, { voice: settings.ttsVoice, ratePercent: settings.ttsRate })
      .then((blob) => URL.createObjectURL(blob));
    promise.catch(() => TTS.cache.delete(key));
    TTS.cache.set(key, promise);
    // 只缓存最近几句
    if (TTS.cache.size > 6) {
      const oldest = TTS.cache.keys().next().value;
      TTS.cache.get(oldest).then((url) => URL.revokeObjectURL(url)).catch(() => {});
      TTS.cache.delete(oldest);
    }
  }
  return TTS.cache.get(key);
}

function ttsShowSentence() {
  // 高亮当前句并翻到所在页
  if (!R.book || TTS.detached) return;
  if (TTS.chapterIdx !== R.chapterIdx) return;
  const sentence = TTS.sentences[TTS.idx];
  if (!sentence) return;
  if (settings.flipMode !== 'scroll') {
    const pageIdx = R.pages.findIndex((page) =>
      page.some((seg) => sentence.start >= seg.start && sentence.start < seg.start + seg.text.length));
    if (pageIdx >= 0 && pageIdx !== R.pageIdx) {
      R.pageIdx = pageIdx;
      updateChrome();
      saveProgress();
    }
  }
  renderBasePage();
  if (settings.flipMode === 'scroll' && basePageEl) {
    const el = basePageEl.querySelector('.tts-cur');
    if (el) el.scrollIntoView({ block: 'center' });
  }
}

async function ttsPlayCurrent() {
  const generation = TTS.generation;
  const sentence = TTS.sentences[TTS.idx];
  if (!sentence) { await ttsNextChapter(); return; }
  ttsShowSentence();
  updateTtsPanel();
  // 预取下一句
  const next = TTS.sentences[TTS.idx + 1];
  if (next && !TTS.useSystem) ttsAudioUrl(next).catch(() => {});
  if (TTS.useSystem) {
    if (Capacitor.isNativePlatform()) {
      // 安卓 WebView 的 speechSynthesis 基本不出声，走原生系统 TTS
      try {
        const { utteranceId } = await NativeBridge.ttsSpeak({
          text: sentence.text, rate: 1 + settings.ttsRate / 100,
        });
        TTS.currentUtterance = utteranceId;
      } catch (err) {
        // 系统语音也不可用时切回 Edge 重试，不要停在原地
        TTS.useSystem = false;
        TTS.edgeFails = 0;
        toast('系统语音不可用，切回在线语音重试');
        setTimeout(() => { if (TTS.playing) ttsPlayCurrent(); }, 800);
      }
      return;
    }
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    utterance.lang = 'zh-CN';
    utterance.rate = 1 + settings.ttsRate / 100;
    utterance.onend = () => { if (generation === TTS.generation && TTS.playing) ttsAdvance(1); };
    utterance.onerror = () => { if (generation === TTS.generation && TTS.playing) ttsAdvance(1); };
    speechSynthesis.speak(utterance);
    return;
  }
  try {
    const url = await ttsAudioUrl(sentence);
    if (generation !== TTS.generation || !TTS.active) return;
    if (!TTS.audio) TTS.audio = new Audio();
    TTS.audio.src = url;
    TTS.audio.onended = () => { if (generation === TTS.generation && TTS.playing) ttsAdvance(1); };
    TTS.audio.onerror = () => { if (generation === TTS.generation && TTS.playing) ttsAdvance(1); };
    TTS.edgeFails = 0;
    if (TTS.playing) await TTS.audio.play();
  } catch (err) {
    if (generation !== TTS.generation) return;
    console.warn('Edge TTS failed', err);
    TTS.edgeFails = (TTS.edgeFails || 0) + 1;
    if (TTS.edgeFails < 3) {
      // 先重试在线语音（偶发断连很常见），别一失败就切系统语音
      setTimeout(() => { if (TTS.playing && generation === TTS.generation) ttsPlayCurrent(); }, 1000 * TTS.edgeFails);
      return;
    }
    TTS.edgeFails = 0;
    TTS.useSystem = true;
    toast('在线语音连接失败，已切换系统语音');
    ttsPlayCurrent();
  }
}

async function ttsNextChapter() {
  const toc = TTS.detached ? (TTS.toc || []) : R.toc;
  if (TTS.chapterIdx + 1 >= toc.length) { stopTts(); toast('已经读到全书结尾了'); return; }
  if (TTS.detached) {
    const chapter = await DB.getChapter(TTS.bookId, TTS.chapterIdx + 1);
    if (!chapter) { stopTts(); return; }
    TTS.chapterIdx += 1;
    const savedFull = R.fullText;
    R.fullText = `${chapter.title}\n${chapter.text}`;
    TTS.sentences = splitSentences(TTS.chapterIdx);
    R.fullText = savedFull;
  } else {
    await loadChapter(TTS.chapterIdx + 1, 0);
    TTS.chapterIdx = R.chapterIdx;
    TTS.sentences = splitSentences(TTS.chapterIdx);
  }
  TTS.idx = 0;
  TTS.useSystem = false; TTS.edgeFails = 0; // 每章优先在线语音
  renderTtsPlayer();
  updateMediaNotification();
  if (TTS.playing) ttsPlayCurrent();
}

function ttsStopSystem() {
  if (Capacitor.isNativePlatform()) NativeBridge.ttsStop().catch(() => {});
  else if (window.speechSynthesis) speechSynthesis.cancel();
}

function ttsAdvance(dir) {
  TTS.generation++;
  if (TTS.audio) TTS.audio.pause();
  if (TTS.useSystem) ttsStopSystem();
  const nextIdx = TTS.idx + dir;
  if (nextIdx < 0) { TTS.idx = 0; }
  else if (nextIdx >= TTS.sentences.length) {
    if (dir > 0) { ttsNextChapter(); return; }
    TTS.idx = TTS.sentences.length - 1;
  } else TTS.idx = nextIdx;
  if (TTS.playing) ttsPlayCurrent();
  else { ttsShowSentence(); updateTtsPanel(); }
}

function updateMediaNotification() {
  if (!Capacitor.isNativePlatform()) return;
  const toc = TTS.detached ? (TTS.toc || []) : R.toc;
  const chapter = toc && toc[TTS.chapterIdx];
  NativeBridge.mediaUpdate({
    title: TTS.detached ? (TTS.bookTitle || '小满阅读器') : (R.book ? R.book.title : '小满阅读器'),
    text: chapter ? chapter.title : '听书',
    playing: !!TTS.playing,
  }).catch(() => {});
}
function stopTts() {
  TTS.active = false;
  TTS.detached = false;
  if (Capacitor.isNativePlatform()) NativeBridge.mediaStop().catch(() => {});
  TTS.playing = false;
  TTS.generation++;
  if (TTS.audio) { TTS.audio.pause(); TTS.audio.removeAttribute('src'); }
  ttsStopSystem();
  if (TTS.sleepTimer) { clearTimeout(TTS.sleepTimer); TTS.sleepTimer = null; }
  if (TTS.progressTimer) { clearInterval(TTS.progressTimer); TTS.progressTimer = null; }
  document.getElementById('ttsFloat')?.remove();
  document.getElementById('ttsPlayer')?.remove();
  if (R.book && R.book.format !== 'pdf' && basePageEl) renderBasePage();
}

const TTS_RATES = [[-20, '0.8x'], [0, '1.0x'], [25, '1.25x'], [50, '1.5x'], [100, '2.0x']];

function ttsChapterChars() {
  return TTS.sentences.reduce((n, s) => n + s.text.length, 0);
}
function ttsElapsedChars() {
  let n = 0;
  for (let i = 0; i < TTS.idx && i < TTS.sentences.length; i++) n += TTS.sentences[i].text.length;
  const cur = TTS.sentences[TTS.idx];
  if (cur && TTS.audio && TTS.audio.duration > 0) {
    n += cur.text.length * Math.min(1, TTS.audio.currentTime / TTS.audio.duration);
  }
  return n;
}
function fmtClock(sec) {
  sec = Math.max(0, Math.round(sec));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function updateTtsPanel() {
  if (TTS.active) updateMediaNotification();
  const playBtn = document.getElementById('ttsFloatPlay');
  if (playBtn) playBtn.textContent = TTS.playing ? '⏸' : '▶';
  const playerBtn = document.getElementById('ttsPlayerPlay');
  if (playerBtn) playerBtn.textContent = TTS.playing ? '⏸' : '▶';
  // 播放页文本高亮跟随
  const textEl = document.getElementById('ttsPlayerText');
  if (textEl) {
    textEl.querySelectorAll('.tts-sent').forEach((el, i) => {
      el.classList.toggle('cur', i === TTS.idx);
    });
    const cur = textEl.querySelector('.tts-sent.cur');
    if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  updateTtsProgress();
}

function updateTtsProgress() {
  const bar = document.getElementById('ttsProgress');
  if (!bar) return;
  const total = ttsChapterChars() || 1;
  const elapsed = ttsElapsedChars();
  const charsPerSec = 4.2 * (1 + settings.ttsRate / 100);
  bar.value = String(Math.round((elapsed / total) * 1000));
  const label = document.getElementById('ttsProgressLabel');
  if (label) label.textContent = `${fmtClock(elapsed / charsPerSec)} / ${fmtClock(total / charsPerSec)}`;
}

function toggleTtsPlay() {
  TTS.playing = !TTS.playing;
  if (TTS.playing) {
    if (TTS.useSystem && !Capacitor.isNativePlatform() && speechSynthesis.paused) speechSynthesis.resume();
    else if (!TTS.useSystem && TTS.audio && TTS.audio.src && TTS.audio.paused && TTS.audio.currentTime > 0) TTS.audio.play();
    else ttsPlayCurrent();
  } else {
    if (TTS.audio) TTS.audio.pause();
    // 原生系统 TTS 没有暂停，停掉当前句，恢复时重读本句
    if (TTS.useSystem) ttsStopSystem();
  }
  updateTtsPanel();
}

function ttsJumpTo(idx) {
  TTS.generation++;
  if (TTS.audio) TTS.audio.pause();
  if (TTS.useSystem) ttsStopSystem();
  TTS.idx = clamp(idx, 0, Math.max(0, TTS.sentences.length - 1));
  if (TTS.playing) ttsPlayCurrent();
  else { ttsShowSentence(); updateTtsPanel(); }
}

async function ttsJumpChapter(dir) {
  const toc = TTS.detached ? (TTS.toc || []) : R.toc;
  const target = TTS.chapterIdx + dir;
  if (target < 0) { toast('已经是第一章了'); return; }
  if (target >= toc.length) { toast('已经是最后一章了'); return; }
  TTS.generation++;
  if (TTS.audio) TTS.audio.pause();
  if (TTS.useSystem) ttsStopSystem();
  if (TTS.detached) {
    const chapter = await DB.getChapter(TTS.bookId, target);
    if (!chapter) return;
    TTS.chapterIdx = target;
    const savedFull = R.fullText;
    R.fullText = `${chapter.title}\n${chapter.text}`;
    TTS.sentences = splitSentences(target);
    R.fullText = savedFull;
  } else {
    await loadChapter(target, 0);
    TTS.chapterIdx = R.chapterIdx;
    TTS.sentences = splitSentences(TTS.chapterIdx);
  }
  TTS.idx = 0;
  renderTtsPlayer();
  if (TTS.playing) ttsPlayCurrent();
  else updateTtsPanel();
}

function showTtsFloat() {
  document.getElementById('ttsFloat')?.remove();
  const el = document.createElement('div');
  el.className = 'tts-float';
  el.id = 'ttsFloat';
  el.innerHTML = `
    ${(R.book && R.book.cover) || TTS.cover
      ? `<img class="tts-float-cover" src="${(R.book && R.book.cover) || TTS.cover}" alt="" />`
      : `<span class="tts-float-cover generated" style="background:${coverColor(TTS.bookTitle || '书')}">${esc((TTS.bookTitle || '书').slice(0, 1))}</span>`}
    <button id="ttsFloatPlay" title="播放/暂停">▶</button>
    <button id="ttsFloatClose" title="关闭听书">✕</button>`;
  document.body.appendChild(el);
  el.onclick = (e) => {
    if (e.target.closest('button')) return;
    openTtsPlayer();
  };
  el.querySelector('#ttsFloatPlay').onclick = toggleTtsPlay;
  el.querySelector('#ttsFloatClose').onclick = stopTts;
  // 可拖动，松手贴左/右边
  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = el.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.moved = true;
    el.style.left = `${clamp(e.clientX - drag.dx, 0, window.innerWidth - el.offsetWidth)}px`;
    el.style.top = `${clamp(e.clientY - drag.dy, 40, window.innerHeight - el.offsetHeight - 20)}px`;
    el.style.right = 'auto'; el.style.bottom = 'auto';
  });
  el.addEventListener('pointerup', () => {
    if (!drag) return;
    const r = el.getBoundingClientRect();
    el.style.left = r.left + r.width / 2 < window.innerWidth / 2 ? '8px' : `${window.innerWidth - r.width - 8}px`;
    drag = null;
  });
  updateTtsPanel();
}

function renderTtsPlayer() {
  const player = document.getElementById('ttsPlayer');
  if (!player) return;
  const chapter = R.toc[TTS.chapterIdx];
  player.querySelector('#ttsPlayerTitle').textContent = chapter ? chapter.title : R.book.title;
  const paras = [];
  TTS.sentences.forEach((s, i) => {
    const key = s.para || 0;
    if (!paras.length || paras[paras.length - 1].key !== key) paras.push({ key, items: [] });
    paras[paras.length - 1].items.push(`<span class="tts-sent${i === TTS.idx ? ' cur' : ''}" data-i="${i}">${esc(s.text)}</span>`);
  });
  player.querySelector('#ttsPlayerText').innerHTML =
    paras.map((g) => `<p class="tts-para">${g.items.join('')}</p>`).join('');
  player.querySelectorAll('.tts-sent').forEach((el) => {
    el.onclick = () => ttsJumpTo(Number(el.dataset.i));
  });
  updateTtsPanel();
}

function openTtsPlayer() {
  document.getElementById('ttsPlayer')?.remove();
  const player = document.createElement('div');
  player.className = 'tts-player';
  player.id = 'ttsPlayer';
  player.innerHTML = `
    <div class="tts-player-top">
      <button id="ttsCollapse" title="收起">⌄</button>
      <div id="ttsPlayerTitle"></div>
      <span style="width:40px"></span>
    </div>
    <div class="tts-player-text" id="ttsPlayerText"></div>
    <div class="tts-player-controls">
      <div class="tts-progress-row">
        <button id="ttsBack15">-15s</button>
        <input type="range" id="ttsProgress" min="0" max="1000" value="0" />
        <button id="ttsFwd15">+15s</button>
      </div>
      <div class="tts-progress-label" id="ttsProgressLabel">00:00 / 00:00</div>
      <div class="tts-main-controls">
        <button id="ttsPrevChapter" title="上一章">⏮</button>
        <button id="ttsPlayerPlay" class="tts-play" title="播放/暂停">▶</button>
        <button id="ttsNextChapter" title="下一章">⏭</button>
      </div>
      <div class="tts-row"><label>音色</label><div class="seg" id="ttsVoiceSeg">
        ${Object.entries(TTS_VOICES).map(([v, n]) => `<button data-v="${v}" class="${settings.ttsVoice === v ? 'sel' : ''}">${n}</button>`).join('')}
      </div></div>
      <div class="tts-row"><label>语速</label><div class="seg" id="ttsRateSeg">
        ${TTS_RATES.map(([r, label]) => `<button data-v="${r}" class="${settings.ttsRate === r ? 'sel' : ''}">${label}</button>`).join('')}
      </div></div>
      <div class="tts-row"><label>定时</label><div class="seg" id="ttsSleepSeg">
        ${[0, 15, 30, 60].map((m) => `<button data-v="${m}" class="${TTS.sleepMinutes === m ? 'sel' : ''}">${m === 0 ? '关' : `${m}分钟`}</button>`).join('')}
      </div></div>
    </div>`;
  document.body.appendChild(player);
  player.querySelector('#ttsCollapse').onclick = () => {
    player.remove();
    if (TTS.progressTimer) { clearInterval(TTS.progressTimer); TTS.progressTimer = null; }
  };
  player.querySelector('#ttsPlayerPlay').onclick = toggleTtsPlay;
  player.querySelector('#ttsPrevChapter').onclick = () => ttsJumpChapter(-1);
  player.querySelector('#ttsNextChapter').onclick = () => ttsJumpChapter(1);
  const skip = (sec) => {
    const chars = sec * 4.2 * (1 + settings.ttsRate / 100);
    let target = ttsElapsedChars() + chars;
    let acc = 0;
    for (let i = 0; i < TTS.sentences.length; i++) {
      acc += TTS.sentences[i].text.length;
      if (acc >= target) { ttsJumpTo(i); return; }
    }
    ttsJumpTo(TTS.sentences.length - 1);
  };
  player.querySelector('#ttsBack15').onclick = () => skip(-15);
  player.querySelector('#ttsFwd15').onclick = () => skip(15);
  player.querySelector('#ttsProgress').onchange = (e) => {
    const ratio = Number(e.target.value) / 1000;
    const target = ttsChapterChars() * ratio;
    let acc = 0;
    for (let i = 0; i < TTS.sentences.length; i++) {
      acc += TTS.sentences[i].text.length;
      if (acc >= target) { ttsJumpTo(i); return; }
    }
  };
  player.querySelectorAll('#ttsVoiceSeg button').forEach((btn) => {
    btn.onclick = async () => {
      settings.ttsVoice = btn.dataset.v;
      player.querySelectorAll('#ttsVoiceSeg button').forEach((b) => b.classList.toggle('sel', b === btn));
      TTS.cache.clear();
      TTS.useSystem = false;
      await saveSettings();
      if (TTS.playing) { TTS.generation++; if (TTS.audio) TTS.audio.pause(); ttsPlayCurrent(); }
    };
  });
  player.querySelectorAll('#ttsRateSeg button').forEach((btn) => {
    btn.onclick = async () => {
      settings.ttsRate = Number(btn.dataset.v);
      player.querySelectorAll('#ttsRateSeg button').forEach((b) => b.classList.toggle('sel', b === btn));
      TTS.cache.clear();
      await saveSettings();
      if (TTS.playing) { TTS.generation++; if (TTS.audio) TTS.audio.pause(); if (TTS.useSystem) ttsStopSystem(); ttsPlayCurrent(); }
    };
  });
  player.querySelectorAll('#ttsSleepSeg button').forEach((btn) => {
    btn.onclick = () => {
      TTS.sleepMinutes = Number(btn.dataset.v);
      player.querySelectorAll('#ttsSleepSeg button').forEach((b) => b.classList.toggle('sel', b === btn));
      if (TTS.sleepTimer) clearTimeout(TTS.sleepTimer);
      if (TTS.sleepMinutes > 0) {
        TTS.sleepTimer = setTimeout(() => { stopTts(); toast('定时关闭：听书已停止'); }, TTS.sleepMinutes * 60000);
        toast(`将在 ${TTS.sleepMinutes} 分钟后停止听书`);
      }
    };
  });
  renderTtsPlayer();
  if (TTS.progressTimer) clearInterval(TTS.progressTimer);
  TTS.progressTimer = setInterval(updateTtsProgress, 500);
}

function openTtsPanel() {
  if (!R.book || R.book.format === 'pdf') { toast('PDF 暂不支持听书'); return; }
  // 旧语速档位迁移到新档位
  if (settings.ttsRate === 20) settings.ttsRate = 25;
  if (settings.ttsRate === 40) settings.ttsRate = 50;
  if (!TTS.active || TTS.chapterIdx !== R.chapterIdx) {
    TTS.chapterIdx = R.chapterIdx;
    TTS.sentences = splitSentences(TTS.chapterIdx);
    // 从当前页第一段开始读
    const pageSegs = R.pages[R.pageIdx] || [];
    const pageStart = pageSegs.length ? pageSegs[0].start : 0;
    TTS.idx = Math.max(0, TTS.sentences.findIndex((s) => s.end > pageStart));
    TTS.useSystem = false;
  }
  TTS.active = true;
  if (Capacitor.isNativePlatform() && !TTS.listenerReady) {
    TTS.listenerReady = true;
    const onDone = ({ utteranceId }) => {
      if (TTS.playing && TTS.useSystem && utteranceId === TTS.currentUtterance) ttsAdvance(1);
    };
    NativeBridge.addListener('ttsDone', onDone);
    NativeBridge.addListener('mediaAction', ({ cmd }) => {
      if (!TTS.active) return;
      if (cmd === 'toggle') toggleTtsPlay();
      else if (cmd === 'next') ttsJumpChapter(1);
      else if (cmd === 'prev') ttsJumpChapter(-1);
      else if (cmd === 'stop') stopTts();
    });
    NativeBridge.addListener('ttsError', onDone);
  }
  showTtsFloat();
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: R.book.title, artist: '小满阅读器听书' });
      navigator.mediaSession.setActionHandler('play', toggleTtsPlay);
      navigator.mediaSession.setActionHandler('pause', toggleTtsPlay);
      navigator.mediaSession.setActionHandler('previoustrack', () => ttsAdvance(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => ttsAdvance(1));
    } catch { /* ignore */ }
  }
  // 点听书即开始朗读，浮窗控制
  if (!TTS.playing) toggleTtsPlay();
  else updateTtsPanel();
}

// ---------- 翻页 ----------
async function targetPosition(dir) {
  // 返回 {chapterIdx, pageIdx, pages, title, fullText, segments} 或 null（已到头/尾）
  if (settings.flipMode === 'scroll') {
    const next = R.chapterIdx + dir;
    if (next < 0 || next >= R.toc.length) return null;
    return { chapterIdx: next, pageIdx: 0, scrollToEnd: dir < 0 };
  }
  const np = R.pageIdx + dir;
  if (np >= 0 && np < R.pages.length) {
    return { chapterIdx: R.chapterIdx, pageIdx: np, pages: R.pages, title: R.chapterTitle, fullText: R.fullText, segments: R.segments };
  }
  const nc = R.chapterIdx + dir;
  if (nc < 0 || nc >= R.toc.length) return null;
  const chapter = await DB.getChapter(R.book.id, nc);
  if (!chapter) return null;
  cacheChapterLinks(nc, chapter);
  cacheChapterImages(nc, chapter);
  const { full, segments } = chapterSegments(chapter.title, chapter.text);
  // 临时切换 chapterIdx 以便高亮按目标章渲染，paginate 后恢复
  const saved = R.chapterIdx;
  R.chapterIdx = nc;
  const pages = paginate(segments);
  R.chapterIdx = saved;
  return {
    chapterIdx: nc,
    pageIdx: dir > 0 ? 0 : pages.length - 1,
    pages, title: chapter.title, fullText: full, segments,
  };
}

function commitPosition(pos) {
  if (R.customSel) { R.customSel = null; document.querySelectorAll('.sel-handle').forEach((n) => n.remove()); hideSelToolbar(); }
  R.chapterIdx = pos.chapterIdx;
  R.pageIdx = pos.pageIdx;
  if (pos.pages) {
    R.pages = pos.pages;
    R.chapterTitle = pos.title;
    R.fullText = pos.fullText;
    R.segments = pos.segments;
  }
  renderBasePage();
  updateChrome();
  saveProgress();
}

function makePageEl(pos) {
  const wrap = document.createElement('div');
  wrap.className = 'page';
  applyTextStyle(wrap);
  const saved = R.chapterIdx;
  R.chapterIdx = pos.chapterIdx;
  wrap.innerHTML = pageHtml(pos.pages[pos.pageIdx], pos.chapterIdx, pos.pageIdx);
  R.chapterIdx = saved;
  applyPageBg(wrap);
  return wrap;
}

// 建立翻页图层，返回 setProgress(p) 与 cleanup；p=0 当前页，p=1 目标页
function setupFlip(dir, pos) {
  const mode = settings.flipMode;
  const layer = document.createElement('div');
  layer.className = `flip-layer ${mode}`;
  const currentHtml = basePageEl.innerHTML;
  // 先取克隆 HTML 再隐藏底层缎带，否则克隆页的缎带也被隐藏、翻页时缎带不跟书页动
  basePageEl?.querySelectorAll('.bookmark-ribbon').forEach((n) => { n.style.visibility = 'hidden'; });
  const cloneCurrent = () => {
    const p = document.createElement('div');
    p.className = 'page';
    applyTextStyle(p);
    p.innerHTML = currentHtml;
    applyPageBg(p);
    return p;
  };
  let setProgress;
  if (mode === 'simulation') {
    if (dir > 0) {
      // 当前页掀起，目标页在底下
      const under = makePageEl(pos);
      // 注意：不能用 style.cssText 设定位，会覆盖 makePageEl 里 applyTextStyle 的字号/字体/行距，
      // 导致目标页在动画期间以默认小字号+默认字体渲染、动画结束才恢复（翻页闪烁）
      under.style.position = 'absolute';
      under.style.inset = '0';
      under.style.zIndex = '1';
      applyTextStyle(under);
      stageEl.appendChild(under);
      layer.appendChild(cloneCurrent());
      const back = document.createElement('div');
      back.className = 'flip-back';
      layer.appendChild(back);
      layer.style.zIndex = '10';
      stageEl.appendChild(layer);
      setProgress = (p) => { layer.style.transform = `rotateY(${-180 * p}deg)`; };
      return { setProgress, cleanup: () => { layer.remove(); under.remove(); } };
    }
    // 上一页从左侧翻回来盖住当前页
    layer.appendChild(makePageEl(pos));
    const back = document.createElement('div');
    back.className = 'flip-back';
    layer.appendChild(back);
    stageEl.appendChild(layer);
    setProgress = (p) => { layer.style.transform = `rotateY(${-180 * (1 - p)}deg)`; };
    return { setProgress, cleanup: () => layer.remove() };
  }
  if (mode === 'cover') {
    if (dir > 0) {
      layer.appendChild(makePageEl(pos));
      stageEl.appendChild(layer);
      setProgress = (p) => { layer.style.transform = `translateX(${(1 - p) * 100}%)`; };
    } else {
      layer.appendChild(cloneCurrent());
      stageEl.appendChild(layer);
      // 目标页放到底层
      const savedPage = R.pageIdx;
      commitPreview(pos);
      setProgress = (p) => { layer.style.transform = `translateX(${p * 100}%)`; };
      return {
        setProgress,
        cleanup: () => layer.remove(),
        alreadyCommitted: true,
        savedPage,
      };
    }
    return { setProgress, cleanup: () => layer.remove() };
  }
  // smooth：两页一起平移
  const target = makePageEl(pos);
  // 同上：逐个设定位属性并重申文字样式，避免 cssText 覆盖字号/字体
  target.style.position = 'absolute';
  target.style.inset = '0';
  target.style.zIndex = '1';
  applyTextStyle(target);
  stageEl.appendChild(target);
  layer.appendChild(cloneCurrent());
  layer.style.zIndex = '10';
  stageEl.appendChild(layer);
  setProgress = (p) => {
    layer.style.transform = `translateX(${-dir * p * 100}%)`;
    target.style.transform = `translateX(${dir * (1 - p) * 100}%)`;
  };
  return { setProgress, cleanup: () => { layer.remove(); target.remove(); } };
}

// cover 向前翻时先把目标页渲染到底层（不保存进度，取消时由 commitPosition 恢复）
let previewBackup = null;
function commitPreview(pos) {
  previewBackup = {
    chapterIdx: R.chapterIdx, pageIdx: R.pageIdx, pages: R.pages,
    title: R.chapterTitle, fullText: R.fullText, segments: R.segments,
  };
  R.chapterIdx = pos.chapterIdx;
  R.pageIdx = pos.pageIdx;
  R.pages = pos.pages;
  R.chapterTitle = pos.title;
  R.fullText = pos.fullText;
  R.segments = pos.segments;
  const layer = stageEl.querySelector('.flip-layer');
  renderBasePageKeepLayer(layer);
}
function renderBasePageKeepLayer(layer) {
  const page = stageEl.querySelector('.page.base');
  basePageEl = page;
  applyTextStyle(page);
  page.innerHTML = pageHtml(R.pages[R.pageIdx] || []);
  bindMarkClicks(page);
  if (layer) stageEl.appendChild(layer);
}
function restorePreview() {
  basePageEl?.querySelectorAll('.bookmark-ribbon').forEach((n) => { n.style.visibility = ''; });
  if (!previewBackup) return;
  R.chapterIdx = previewBackup.chapterIdx;
  R.pageIdx = previewBackup.pageIdx;
  R.pages = previewBackup.pages;
  R.chapterTitle = previewBackup.title;
  R.fullText = previewBackup.fullText;
  R.segments = previewBackup.segments;
  previewBackup = null;
  renderBasePage();
}

function animateFlip(flip, from, to, done) {
  const start = performance.now();
  const duration = 320 * Math.abs(to - from) + 60;
  const tick = (now) => {
    const t = clamp((now - start) / duration, 0, 1);
    const eased = 1 - Math.pow(1 - t, 3);
    flip.setProgress(from + (to - from) * eased);
    if (t < 1) requestAnimationFrame(tick);
    else done();
  };
  requestAnimationFrame(tick);
}

async function turnPage(dir) {
  if (!R.book || R.flipping) return;
  setBarsHidden(true); hideSelToolbar(); // 翻页隐藏功能区与选字卡片
  if (R.book.format === 'pdf') return turnPdfPage(dir);
  const pos = await targetPosition(dir);
  if (!pos) { toast(dir > 0 ? '已经是最后一页了' : '已经是第一页了'); return; }
  if (settings.flipMode === 'scroll') {
    await loadChapter(pos.chapterIdx, 0, pos.scrollToEnd);
    return;
  }
  if (settings.flipMode === 'none') { commitPosition(pos); return; }
  updateBookmarkRibbon(pos.chapterIdx, pos.pageIdx); // 书签标识立刻跟上，不等动画结束
  R.flipping = true;
  const flip = setupFlip(dir, pos);
  flip.setProgress(0);
  animateFlip(flip, 0, 1, () => {
    flip.cleanup();
    previewBackup = null;
    commitPosition(pos);
    R.flipping = false;
  });
}

async function jumpToPercent(p) {
  if (!R.book) return;
  if (R.book.format === 'pdf') {
    R.pdfPage = clamp(Math.round(p * R.pdfDoc.numPages), 1, R.pdfDoc.numPages);
    if (settings.flipMode !== 'scroll') setupPdfScroll(); else gotoPdfPage(R.pdfPage);
    updateChrome();
    saveProgress();
    return;
  }
  const idx = clamp(Math.floor(p * R.toc.length), 0, R.toc.length - 1);
  dismissLinkBack();
  await loadChapter(idx, 0);
}

async function jumpTo(chapterIdx, pageIdx = 0, highlightStart = null) {
  if (R.book.format === 'pdf') {
    R.pdfPage = clamp(chapterIdx + 1, 1, R.pdfDoc.numPages);
    if (settings.flipMode !== 'scroll') setupPdfScroll(); else gotoPdfPage(R.pdfPage);
    updateChrome();
    saveProgress();
    return;
  }
  await loadChapter(chapterIdx, pageIdx);
  if (highlightStart != null && settings.flipMode === 'scroll' && basePageEl) {
    let target = null;
    basePageEl.querySelectorAll('[data-start]').forEach((el) => {
      if (Number(el.dataset.start) <= highlightStart) target = el;
    });
    if (target) basePageEl.scrollTop = target.offsetTop - 12;
  }
  if (highlightStart != null && settings.flipMode !== 'scroll') {
    const idx = R.pages.findIndex((segs) => segs.some((s) => highlightStart >= s.start && highlightStart < s.start + s.text.length));
    if (idx >= 0 && idx !== R.pageIdx) {
      R.pageIdx = idx;
      renderBasePage();
      updateChrome();
      saveProgress();
    }
  }
}

// ---------- 手势：点按 / 滑动跟手 / 滚轮 / 键盘 ----------
function bindGestures(el) {
  if (!el) return;
  el.style.touchAction = 'pan-y';
  let startX = 0, startY = 0, startT = 0, dragging = false, dragDir = 0, dragPos = null, dragFlip = null, moved = false, preparing = false;

  let longPressTimer = null;
  let selExtending = false;
  const activePointers = new Set();
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    activePointers.add(e.pointerId);
    if (activePointers.size > 1) {
      clearTimeout(longPressTimer);
      dragging = false; dragFlip = null; dragPos = null; moved = true; // 多指手势作废本次触摸
      return;
    } // 多指不选字，只有单指长按才选
    startX = e.clientX; startY = e.clientY; startT = performance.now();
    dragging = false; moved = false; dragDir = 0; dragPos = null; dragFlip = null;
    selExtending = false;
    clearTimeout(longPressTimer);
    if (!isPC() && R.book && R.book.format !== 'pdf' && !R.customSel) {
      const x = e.clientX; const y = e.clientY;
      longPressTimer = setTimeout(() => {
        moved = true;
        if (startCustomSelAt(x, y)) selExtending = true; // 长按后不松手拖动可自由扩展选区
      }, 480);
    }
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    clearTimeout(longPressTimer);
    moved = true; // 翻页图层清理交给下面已有的 pointercancel
  });
  window.addEventListener('blur', () => activePointers.clear());

  el.addEventListener('pointermove', async (e) => {
    if (e.pointerType === 'mouse') return; // PC 鼠标不拖页（会黏住），靠点按/滚轮/方向键翻页
    if (selExtending && R.customSel) {
      const off = caretOffsetAt(e.clientX, e.clientY - 30);
      if (off != null && off > R.customSel.start) {
        R.customSel.end = off;
        showCustomSel(true);
      }
      return;
    }
    if (R.customSel) {
      // 横向滑动明显时取消选中并继续翻页；小幅移动不处理
      if (Math.abs(e.clientX - startX) > 28 && Math.abs(e.clientX - startX) > Math.abs(e.clientY - startY)) clearCustomSel();
      else return;
    }
    if (!R.book || R.flipping || preparing) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { moved = true; clearTimeout(longPressTimer); }
    if (R.book.format === 'pdf' || settings.flipMode === 'scroll') return;
    if (!dragging) {
      if (Math.abs(dx) < 16 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      if (window.getSelection && !window.getSelection().isCollapsed) return;
      preparing = true;
      dragDir = dx < 0 ? 1 : -1;
      dragPos = await targetPosition(dragDir);
      preparing = false;
      if (!dragPos) return;
      dragging = true;
      dragFlip = setupFlip(dragDir, dragPos);
    }
    if (dragging && dragFlip) {
      const p = clamp(Math.abs(dx) / el.clientWidth, 0, 1);
      dragFlip.setProgress(p);
      dragFlip.progress = p;
    }
  });

  const endPointer = (e) => {
    activePointers.delete(e.pointerId);
    clearTimeout(longPressTimer);
    if (!R.book) return;
    if (selExtending) { selExtending = false; showCustomSel(); return; }
    if (R.customSel && !dragging) {
      // 选字状态下点按正文 = 取消选中（不翻页，容忍轻微抖动）
      clearCustomSel();
      return;
    }
    if (dragging && dragFlip) {
      // 单手友好：滑约 50px 即翻页；快速轻扫（位移≥24px 且速度够快）也翻
      const dx = Math.abs(e.clientX - startX);
      const velocity = dx / Math.max(1, performance.now() - startT);
      const commit = dx >= 50 || (dx >= 24 && velocity > 0.35);
      const flip = dragFlip;
      const pos = dragPos;
      dragging = false; dragFlip = null; dragPos = null;
      if (commit) { dismissLinkBack(); setBarsHidden(true); updateBookmarkRibbon(pos.chapterIdx, pos.pageIdx); }
      R.flipping = true;
      animateFlip(flip, flip.progress || 0, commit ? 1 : 0, () => {
        flip.cleanup();
        if (commit) { previewBackup = null; commitPosition(pos); }
        else restorePreview();
        R.flipping = false;
      });
      return;
    }
    // 下拉添加/取消书签（左右翻页模式与 PDF；上下滚动模式不触发以免冲突）
    const dy = e.clientY - startY;
    const dxTotal = e.clientX - startX;
    if (e.pointerType !== 'mouse' && dy > 64 && Math.abs(dy) > Math.abs(dxTotal) * 1.5
        && (R.book.format === 'pdf' || settings.flipMode !== 'scroll')) {
      addBookmark(true);
      return;
    }
    if (moved) { dismissLinkBack(); return; }
    if (R.customSel) { clearCustomSel(); hideSelToolbar(); return; } // 点空白取消选中
    // 点按：左右翻页，中间开关工具栏
    if (window.getSelection && !window.getSelection().isCollapsed) return;
    if (e.target.closest('mark.hl, a.fn-link')) return;
    dismissLinkBack();
    if (isPC()) { setBarsHidden(!R.barsHidden); return; } // PC 左键点击呼出/收起功能框
    const rect = el.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    if (ratio < 0.3) turnPage(-1);
    else if (ratio > 0.7) turnPage(1);
    else setBarsHidden(!R.barsHidden);
  };
  el.addEventListener('pointerup', endPointer);
  el.addEventListener('pointercancel', () => {
    if (dragging && dragFlip) { dragFlip.cleanup(); restorePreview(); dragging = false; dragFlip = null; }
  });

  let wheelLock = 0;
  el.addEventListener('wheel', (e) => {
    if (!R.book || e.ctrlKey) return;
    hideSelToolbar();
    if (settings.flipMode === 'scroll' && R.book.format !== 'pdf') {
      const page = basePageEl;
      const now = Date.now();
      if (page && e.deltaY > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 6 && now - wheelLock > 800) {
        wheelLock = now;
        if (R.chapterIdx < R.toc.length - 1) loadChapter(R.chapterIdx + 1, 0);
      } else if (page && e.deltaY < 0 && page.scrollTop <= 2 && now - wheelLock > 800) {
        wheelLock = now;
        if (R.chapterIdx > 0) loadChapter(R.chapterIdx - 1, 0, true);
      }
      return;
    }
    const now = Date.now();
    if (now - wheelLock < 450 || Math.abs(e.deltaY) < 24) return;
    wheelLock = now;
    turnPage(e.deltaY > 0 ? 1 : -1);
  }, { passive: true });
}

document.addEventListener('keydown', (e) => {
  if (!R.book) return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); turnPage(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); turnPage(-1); }
  else if (e.key === 'Escape') closePanels();
});

// ---------- 划线：选字工具条 ----------
function offsetInChapter(node, nodeOffset) {
  const segEl = node.nodeType === 1 ? node.closest('[data-start]') : node.parentElement?.closest('[data-start]');
  if (!segEl || !stageEl.contains(segEl)) return null;
  const segStart = Number(segEl.dataset.start);
  let acc = 0;
  const walker = document.createTreeWalker(segEl, NodeFilter.SHOW_TEXT);
  let cur;
  while ((cur = walker.nextNode())) {
    if (cur === node) return segStart + acc + nodeOffset;
    acc += cur.textContent.length;
  }
  if (node.nodeType === 1 && segEl.contains(node)) return segStart + acc;
  return null;
}

function currentSelectionRange() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !R.book || R.book.format === 'pdf') return null;
  const range = sel.getRangeAt(0);
  const a = offsetInChapter(range.startContainer, range.startOffset);
  const b = offsetInChapter(range.endContainer, range.endOffset);
  if (a == null || b == null || a === b) return null;
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  const text = R.fullText.slice(start, end);
  if (!text.trim()) return null;
  return { start, end, text, rect: range.getBoundingClientRect() };
}

let selToolbarEl = null;
function hideSelToolbar() {
  selToolbarEl?.remove();
  selToolbarEl = null;
}

async function startTtsFrom(offset) {
  if (!R.book || R.book.format === 'pdf') return;
  TTS.detached = false;
  TTS.chapterIdx = R.chapterIdx;
  TTS.sentences = splitSentences(R.chapterIdx);
  const idx = TTS.sentences.findIndex((s) => offset >= s.start && offset < s.end);
  TTS.idx = idx >= 0 ? idx : 0;
  TTS.active = true;
  TTS.playing = true;
  TTS.generation++;
  showTtsFloat();
  updateMediaNotification();
  ttsPlayCurrent();
}

function showSelToolbar(rangeInfo) {
  hideSelToolbar();
  const el = document.createElement('div');
  el.className = 'sel-toolbar sel-card';
  el.innerHTML = `
    <div class="row actions">
      <button data-act="note" title="批注">💬</button>
      <button data-act="copy" title="复制">⧉</button>
      ${isPC() ? '' : '<button data-act="listen" title="从本段听">🎧</button>'}
      <button data-act="search" title="用浏览器搜索">🌐</button>
    </div>
    <div class="row colors">${Object.entries(COLORS).map(([key, c]) =>
      `<button class="color-dot ${settings.hlColor === key ? 'sel' : ''}" data-color="${key}" title="${c.name}色" style="background:${c.solid}"></button>`).join('')}
    </div>
    <div class="row styles">${Object.entries(HL_STYLES).map(([key, name]) =>
      `<button class="chip ${settings.hlStyle === key ? 'sel' : ''}" data-style="${key}">${name}</button>`).join('')}
    </div>`;
  document.body.appendChild(el);
  positionToolbar(el, rangeInfo.rect);
  selToolbarEl = el;
  // 点颜色：用上次样式（首次默认荧光）；点样式：用上次颜色（首次默认黄色）；选择会记住
  el.querySelectorAll('.color-dot').forEach((dot) => {
    dot.onclick = async () => {
      settings.hlColor = dot.dataset.color;
      if (!settings.hlStyle) settings.hlStyle = 'highlight';
      await saveSettings();
      await addHighlight(rangeInfo, '');
    };
  });
  el.querySelectorAll('[data-style]').forEach((chip) => {
    chip.onclick = async () => {
      settings.hlStyle = chip.dataset.style;
      if (!settings.hlColor) settings.hlColor = 'yellow';
      await saveSettings();
      await addHighlight(rangeInfo, '');
    };
  });
  el.querySelector('[data-act="copy"]').onclick = async () => {
    try { await navigator.clipboard.writeText(rangeInfo.text); toast('已复制'); }
    catch { toast('复制失败'); }
    hideSelToolbar(); clearCustomSel();
  };
  el.querySelector('[data-act="search"]').onclick = () => {
    window.open(`https://www.baidu.com/s?wd=${encodeURIComponent(rangeInfo.text.slice(0, 100))}`, '_blank');
    hideSelToolbar();
  };
  const listenBtn = el.querySelector('[data-act="listen"]'); if (listenBtn) listenBtn.onclick = async () => {
    clearCustomSel(); hideSelToolbar();
    await startTtsFrom(rangeInfo.start);
  };
  el.querySelector('[data-act="note"]').onclick = async () => {
    const note = await noteEditorDialog('');
    if (note === null) return;
    await addHighlight(rangeInfo, note);
  };
}

function positionToolbar(el, rect) {
  // 跟随选中文字：优先放选区上方，放不下放下方；无选区位置时贴底部
  el.style.marginInline = '0';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  const w = el.offsetWidth || 320;
  const h = el.offsetHeight || 110;
  if (!rect) {
    el.style.left = `${Math.max(8, (window.innerWidth - w) / 2)}px`;
    el.style.top = `${window.innerHeight - h - 24}px`;
    return;
  }
  el.style.left = `${clamp(rect.left + rect.width / 2 - w / 2, 8, Math.max(8, window.innerWidth - w - 8))}px`;
  el.style.top = rect.top - h - 14 > 64
    ? `${rect.top - h - 14}px`
    : `${Math.min(rect.bottom + 18, window.innerHeight - h - 16)}px`;
}
function customSelRect() {
  const marks = basePageEl ? basePageEl.querySelectorAll('mark.custom-sel') : [];
  if (!marks.length) return null;
  const firstRects = marks[0].getClientRects();
  const lastRects = marks[marks.length - 1].getClientRects();
  const first = firstRects[0] || marks[0].getBoundingClientRect();
  const last = lastRects[lastRects.length - 1] || marks[marks.length - 1].getBoundingClientRect();
  return {
    left: Math.min(first.left, last.left), right: Math.max(first.right, last.right),
    top: first.top, bottom: last.bottom,
    width: Math.max(first.right, last.right) - Math.min(first.left, last.left),
  };
}

async function addHighlight(rangeInfo, note) {
  const h = {
    id: uid(), bookId: R.book.id, chapter: R.chapterIdx,
    start: rangeInfo.start, end: rangeInfo.end, text: rangeInfo.text,
    color: settings.hlColor, style: settings.hlStyle, note: note || '',
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  await DB.putHighlight(h);
  scheduleSync();
  R.highlights.push(h);
  hideSelToolbar();
  R.customSel = null; document.querySelectorAll('.sel-handle').forEach((n) => n.remove());
  renderBasePage();
  toast('已标记');
}

function showMarkEditor(h, rect) {
  setBarsHidden(true);
  hideSelToolbar();
  const el = document.createElement('div');
  el.className = 'sel-toolbar sel-card';
  el.innerHTML = `
    ${h.note ? `<div class="row"><span class="sel-note">批注：${esc(h.note)}</span></div>` : ''}
    <div class="row actions">
      <button data-act="note" title="批注">💬</button>
      <button data-act="copy" title="复制">⧉</button>
      <button data-act="search" title="用浏览器搜索">🌐</button>
      <button data-act="del" title="删除标记">🗑</button>
    </div>
    <div class="row colors">${Object.entries(COLORS).map(([key, c]) =>
      `<button class="color-dot ${h.color === key ? 'sel' : ''}" data-color="${key}" style="background:${c.solid}"></button>`).join('')}
    </div>
    <div class="row styles">${Object.entries(HL_STYLES).map(([key, name]) =>
      `<button class="chip ${h.style === key ? 'sel' : ''}" data-style="${key}">${name}</button>`).join('')}
    </div>`;
  document.body.appendChild(el);
  positionToolbar(el, rect);
  selToolbarEl = el;
  const refresh = async () => {
    h.updatedAt = Date.now();
    await DB.putHighlight(h);
    scheduleSync();
    renderBasePage();
    showMarkEditor(h, rect);
  };
  el.querySelectorAll('.color-dot').forEach((dot) => { dot.onclick = () => { h.color = dot.dataset.color; refresh(); }; });
  el.querySelectorAll('[data-style]').forEach((chip) => { chip.onclick = () => { h.style = chip.dataset.style; refresh(); }; });
  el.querySelector('[data-act="note"]').onclick = async () => {
    const note = await noteEditorDialog(h.note || '');
    if (note === null) return;
    h.note = note;
    h.updatedAt = Date.now();
    await DB.putHighlight(h);
    scheduleSync();
    hideSelToolbar();
    toast('批注已保存');
  };
  el.querySelector('[data-act="copy"]').onclick = async () => {
    try { await navigator.clipboard.writeText(h.text); toast('已复制'); } catch { toast('复制失败'); }
    hideSelToolbar();
  };
  el.querySelector('[data-act="search"]').onclick = () => {
    window.open(`https://www.baidu.com/s?wd=${encodeURIComponent(h.text.slice(0, 100))}`, '_blank');
    hideSelToolbar();
  };
  el.querySelector('[data-act="del"]').onclick = async () => {
    await noteDeletion('highlight', h.id);
    await DB.deleteHighlight(h.id);
    R.highlights = R.highlights.filter((x) => x.id !== h.id);
    hideSelToolbar();
    renderBasePage();
    toast('已删除标记');
  };
}

// ---------- 自研选字：长按选句 + 拖动手柄，不用系统选字（无系统浮窗） ----------
function caretOffsetAt(x, y) {
  let node = null; let offset = 0;
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (!r) return null;
    node = r.startContainer; offset = r.startOffset;
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (!pos) return null;
    node = pos.offsetNode; offset = pos.offset;
  } else return null;
  return offsetInChapter(node, offset);
}
function clearCustomSel() {
  if (!R.customSel) return;
  R.customSel = null;
  document.querySelectorAll('.sel-handle').forEach((n) => n.remove());
  hideSelToolbar();
  if (R.book && R.book.format !== 'pdf') renderBasePage();
}
function showCustomSel(light = false) {
  const sel = R.customSel;
  if (!sel) return;
  renderBasePage();
  if (!light) {
    const info = { start: sel.start, end: sel.end, text: R.fullText.slice(sel.start, sel.end), rect: customSelRect() };
    showSelToolbar(info);
  }
  document.querySelectorAll('.sel-handle').forEach((n) => n.remove());
  const marks = basePageEl ? basePageEl.querySelectorAll('mark.custom-sel') : [];
  if (!marks.length) return;
  // 用逐行矩形取首尾：整块 boundingRect 的左边缘是页边距，不是选中文字的起点
  const firstRects = marks[0].getClientRects();
  const lastRects = marks[marks.length - 1].getClientRects();
  const first = firstRects[0] || marks[0].getBoundingClientRect();
  const last = lastRects[lastRects.length - 1] || marks[marks.length - 1].getBoundingClientRect();
  // 首尾手柄做成方向相反的水滴形，一眼分清：起始在选区左上、尖端朝下指字；结束在右下、尖端朝上
  [['start', first.left, first.top], ['end', last.right, last.bottom]].forEach(([which, x, y]) => {
    const h = document.createElement('div');
    h.className = `sel-handle ${which}`;
    const lineH = Math.max(18, settings.fontSize * settings.lineHeight);
    h.style.height = `${lineH}px`;
    h.style.left = `${x - 1}px`;
    h.style.top = which === 'start' ? `${y}px` : `${y - lineH}px`;
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      // 拖动监听挂 window：showCustomSel 会重建手柄，挂手柄自身拖两下就断
      const move = (ev) => {
        const off = caretOffsetAt(ev.clientX, ev.clientY - 30);
        if (off == null || !R.customSel) return;
        if (which === 'start') R.customSel.start = Math.min(off, R.customSel.end - 1);
        else R.customSel.end = Math.max(off, R.customSel.start + 1);
        showCustomSel(true);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        showCustomSel();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    document.body.appendChild(h);
  });
}
function startCustomSelAt(x, y) {
  const off = caretOffsetAt(x, y);
  if (off == null) return false;
  const text = R.fullText;
  let start = off; let end = off;
  const bounds = '。！？；\n.!?;';
  while (start > 0 && !bounds.includes(text[start - 1]) && off - start < 120) start--;
  while (end < text.length && !bounds.includes(text[end]) && end - off < 120) end++;
  if (end < text.length && bounds.includes(text[end]) && text[end] !== '\n') end++;
  if (end <= start) { start = Math.max(0, off - 2); end = Math.min(text.length, off + 2); }
  R.customSel = { chapter: R.chapterIdx, start, end };
  setBarsHidden(true); // 选字操作时隐藏功能区
  if (navigator.vibrate) navigator.vibrate(30);
  showCustomSel();
  return true;
}

document.addEventListener('selectionchange', () => {
  if (!isPC() || settings.pcSelMenu !== 'auto') return; // 手机自研选字；PC 按划选菜单设置
  if (!R.book || R.book.format === 'pdf') return;
  clearTimeout(document._selTimer);
  document._selTimer = setTimeout(() => {
    const info = currentSelectionRange();
    if (info) showSelToolbar(info);
    // 选区变化不隐藏卡片，只在点击其他区域或翻页时消失
  }, 350);
});
document.addEventListener('pointerdown', (e) => {
  if (selToolbarEl && !selToolbarEl.contains(e.target) && !e.target.closest('mark.hl')) hideSelToolbar();
});
document.addEventListener('contextmenu', (e) => {
  if (!isPC() || settings.pcSelMenu !== 'right' || !R.book) return;
  const info = currentSelectionRange();
  if (info) { e.preventDefault(); showSelToolbar(info); }
});

// ---------- 书签 ----------
async function addBookmark(quick = false) {
  if (!R.book) return;
  const isPdf = R.book.format === 'pdf';
  const chapter = isPdf ? R.pdfPage - 1 : R.chapterIdx;
  const existing = R.bookmarks.find((b) => b.chapter === chapter && (isPdf || b.page === R.pageIdx));
  if (existing) {
    if (quick || await confirmDialog('这一页已有书签，删除它？', '删除')) {
      await noteDeletion('bookmark', existing.id);
      await DB.deleteBookmark(existing.id);
      R.bookmarks = R.bookmarks.filter((b) => b.id !== existing.id);
      toast('书签已删除');
    }
    updateChrome();
    if (R.book.format === 'pdf') setupPdfScroll(); else renderBasePage();
    return;
  }
  const note = quick ? '' : await promptDialog('书签备注', '', '可留空');
  if (note === null) return;
  const excerpt = isPdf ? `第 ${R.pdfPage} 页` : (R.pages[R.pageIdx]?.[0]?.text || R.chapterTitle).slice(0, 60);
  const b = {
    id: uid(), bookId: R.book.id, chapter, page: R.pageIdx,
    chapterTitle: isPdf ? `第 ${R.pdfPage} 页` : R.chapterTitle,
    note, excerpt, createdAt: Date.now(), updatedAt: Date.now(),
  };
  await DB.putBookmark(b);
  scheduleSync();
  R.bookmarks.push(b);
  toast('书签已添加');
  updateChrome();
  if (isPdf) setupPdfScroll(); else renderBasePage();
}

// ---------- 抽屉：目录 / 标记 ----------
function closePanels() {
  const had = document.querySelector('.scrim,.drawer,.settings,.popup-menu,.toc-sheet') || selToolbarEl;
  document.querySelectorAll('.scrim,.drawer,.settings,.popup-menu,.toc-sheet').forEach((n) => n.remove());
  hideSelToolbar();
  return !!had;
}

let tocReversed = false;
let tocTab = 'toc';
function openTocSheet() {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.onclick = closePanels;
  const sheet = document.createElement('div');
  sheet.className = 'toc-sheet';
  const reader = document.getElementById('reader');
  if (reader) {
    sheet.style.setProperty('--bg', getComputedStyle(reader).getPropertyValue('--bg'));
    sheet.style.setProperty('--fg', getComputedStyle(reader).getPropertyValue('--fg'));
  }
  const current = R.book.format === 'pdf' ? R.pdfPage - 1 : R.chapterIdx;
  const notesCount = R.highlights.length + R.bookmarks.length;
  const renderList = () => {
    const body = sheet.querySelector('.toc-body');
    if (tocTab === 'notes') {
      const items = [
        ...R.highlights.map((h) => ({ kind: 'hl', chapter: h.chapter, text: h.text, note: h.note })),
        ...R.bookmarks.map((b) => ({ kind: 'bm', chapter: b.chapter, text: b.excerpt || b.chapterTitle, note: b.note })),
      ].sort((a, b) => a.chapter - b.chapter);
      body.innerHTML = items.length
        ? items.map((it, i) => `<button class="toc-item" data-note="${i}">
            <span class="toc-note-tag">${it.kind === 'hl' ? '划线' : '书签'}</span>${esc(it.text.slice(0, 60))}
            ${it.note ? `<span class="toc-note-sub">批注：${esc(it.note)}</span>` : ''}
            <span class="toc-note-sub">${esc((R.toc[it.chapter] && R.toc[it.chapter].title) || '')}</span></button>`).join('')
        : '<div class="empty">还没有划线和书签<br/>长按选中文字可以划线，下拉可以加书签</div>';
      body.querySelectorAll('[data-note]').forEach((el) => {
        el.onclick = async () => {
          const it = items[Number(el.dataset.note)];
          closePanels(); dismissLinkBack();
          await jumpTo(it.chapter, 0);
        };
      });
      return;
    }
    const list = tocReversed ? [...R.toc].reverse() : R.toc;
    const counts = R.book.chapterWordCounts || [];
    const curWords = counts[current];
    const totalPagesEst = R.book.wordCount && curWords && R.pages.length
      ? Math.max(R.pages.length, Math.round(R.book.wordCount / Math.max(1, curWords / R.pages.length)))
      : 0;
    const readPagesEst = totalPagesEst ? Math.max(1, Math.round(currentPercent() * totalPagesEst)) : 0;
    body.innerHTML = list.map((t) => `
      <button class="toc-item ${t.idx === current ? 'current' : ''}" data-idx="${t.idx}">
        <span class="toc-title">${t.idx === current ? '◎ ' : ''}${esc(t.title)}</span>
        ${t.idx === current ? `<span class="toc-cur-meta"><span>${curWords ? `${curWords}字` : ''}</span><span>${totalPagesEst ? `读到 ${readPagesEst}/${totalPagesEst} 页` : ''}</span></span>` : ''}
      </button>`).join('');
    body.querySelectorAll('.toc-item').forEach((item) => {
      item.onclick = async () => { closePanels(); dismissLinkBack(); await jumpTo(Number(item.dataset.idx), 0); };
    });
    const cur = body.querySelector('.toc-item.current');
    if (cur) setTimeout(() => cur.scrollIntoView({ block: 'center' }), 30);
  };
  sheet.innerHTML = `
    <div class="toc-handle"></div>
    <div class="toc-head">
      <div class="toc-book-title">${esc(R.book.title)}</div>
      <button class="icon-btn" data-close aria-label="关闭">×</button>
    </div>
    <div class="toc-tabs">
      <button class="${tocTab === 'toc' ? 'sel' : ''}" data-tab="toc">目录</button>
      <button class="${tocTab === 'notes' ? 'sel' : ''}" data-tab="notes">笔记${notesCount ? `<sup>${notesCount}</sup>` : ''}</button>
    </div>
    <div class="toc-meta"><span>共${R.toc.length}${R.book.format === 'pdf' ? '页' : '章'}</span>
      <button id="tocOrder">${tocReversed ? '正序' : '倒序'}</button></div>
    <div class="toc-body-wrap"><div class="toc-body"></div><div class="toc-scrollbar"><div class="toc-thumb"></div></div></div>`;
  document.body.append(scrim, sheet);
  sheet.querySelector('[data-close]').onclick = closePanels;
  sheet.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      tocTab = btn.dataset.tab;
      sheet.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('sel', b === btn));
      renderList();
    };
  });
  sheet.querySelector('#tocOrder').onclick = (e) => {
    tocReversed = !tocReversed;
    e.currentTarget.textContent = tocReversed ? '正序' : '倒序';
    renderList();
  };
  renderList();
  // 固定长度滚动条：章节再多也好拖
  const tocBody = sheet.querySelector('.toc-body');
  const tocBar = sheet.querySelector('.toc-scrollbar');
  const tocThumb = sheet.querySelector('.toc-thumb');
  const syncThumb = () => {
    const max = tocBody.scrollHeight - tocBody.clientHeight;
    tocBar.style.display = max > 4 ? '' : 'none';
    const trackH = tocBar.clientHeight - 64;
    tocThumb.style.top = `${max > 0 ? (tocBody.scrollTop / max) * trackH : 0}px`;
  };
  tocBody.addEventListener('scroll', syncThumb);
  setTimeout(syncThumb, 60);
  tocThumb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    tocThumb.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startTop = tocBody.scrollTop;
    const max = tocBody.scrollHeight - tocBody.clientHeight;
    const trackH = Math.max(1, tocBar.clientHeight - 64);
    const move = (ev) => { tocBody.scrollTop = startTop + ((ev.clientY - startY) / trackH) * max; };
    const up = () => {
      tocThumb.removeEventListener('pointermove', move);
      tocThumb.removeEventListener('pointerup', up);
    };
    tocThumb.addEventListener('pointermove', move);
    tocThumb.addEventListener('pointerup', up);
  });
  // 旧书没有每章字数：后台算一次存回，下次打开目录就有
  if (!R.book.chapterWordCounts && R.book.format !== 'pdf') {
    DB.listChapters(R.book.id).then(async (chapters) => {
      if (!chapters.length || !R.book) return;
      R.book.chapterWordCounts = chapters.sort((a, b) => a.idx - b.idx).map((c) => (c.text || '').length);
      if (!R.book.wordCount) R.book.wordCount = R.book.chapterWordCounts.reduce((n, x) => n + x, 0);
      await DB.putBook(R.book);
      if (document.body.contains(sheet) && tocTab === 'toc') renderList();
    }).catch(() => {});
  }
}

function openDrawer(kind) {
  closePanels();
  const reader = document.getElementById('reader');
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.onclick = closePanels;
  const drawer = document.createElement('div');
  drawer.className = `drawer ${kind === 'marks' ? 'right' : ''}`;
  if (reader) {
    drawer.style.setProperty('--bg', getComputedStyle(reader).getPropertyValue('--bg'));
    drawer.style.setProperty('--fg', getComputedStyle(reader).getPropertyValue('--fg'));
  }
  if (kind === 'toc') {
    openTocSheet();
    return;
  } else {
    drawer.innerHTML = `
      <div class="drawer-head"><span>标记</span><button class="icon-btn" data-close>×</button></div>
      <div class="tabs">
        <button class="chip sel" data-tab="highlights">划线 ${R.highlights.filter((h) => !h.note).length}</button>
        <button class="chip" data-tab="notes">批注 ${R.highlights.filter((h) => h.note).length}</button>
        <button class="chip" data-tab="bookmarks">书签 ${R.bookmarks.length}</button>
      </div>
      <div class="drawer-body" id="marksBody"></div>`;
    const body = drawer.querySelector('#marksBody');
    const renderTab = (tab) => {
      drawer.querySelectorAll('[data-tab]').forEach((c) => c.classList.toggle('sel', c.dataset.tab === tab));
      if (tab === 'highlights' || tab === 'notes') {
        const list = R.highlights.filter((h) => tab === 'notes' ? h.note : !h.note);
        body.innerHTML = list.length ? list.map((h) => {
          const c = COLORS[h.color] || COLORS.yellow;
          const chap = R.toc.find((t) => t.idx === h.chapter);
          return `<div class="mark-item" data-hl="${h.id}" style="--hl-solid:${c.solid}">
            <div class="q">${esc(h.text)}</div>
            ${h.note ? `<div class="n">${esc(h.note)}</div>` : ''}
            <div class="m"><span>${esc(chap ? chap.title : '')}</span><button data-del-hl="${h.id}">删除</button></div>
          </div>`;
        }).join('') : `<div class="empty">${tab === 'notes' ? '还没有批注<br/>选中文字点批注按钮添加' : '还没有划线<br/>选中文字就能标记'}</div>`;
        body.querySelectorAll('.mark-item').forEach((item) => {
          item.onclick = async (e) => {
            if (e.target.closest('[data-del-hl]')) return;
            const h = R.highlights.find((x) => x.id === item.dataset.hl);
            closePanels();
            if (h) await jumpTo(h.chapter, 0, h.start);
          };
        });
        body.querySelectorAll('[data-del-hl]').forEach((btn) => {
          btn.onclick = async () => {
            await noteDeletion('highlight', btn.dataset.delHl);
            await DB.deleteHighlight(btn.dataset.delHl);
            R.highlights = R.highlights.filter((x) => x.id !== btn.dataset.delHl);
            renderBasePage();
            renderTab(tab);
          };
        });
      } else {
        body.innerHTML = R.bookmarks.length ? R.bookmarks.map((b) => `
          <div class="mark-item" data-bm="${b.id}">
            <div class="q">${esc(b.excerpt || b.chapterTitle)}</div>
            ${b.note ? `<div class="n">${esc(b.note)}</div>` : ''}
            <div class="m"><span>${esc(b.chapterTitle || '')}</span><button data-del-bm="${b.id}">删除</button></div>
          </div>`).join('') : '<div class="empty">还没有书签<br/>点顶部的「书签」添加</div>';
        body.querySelectorAll('.mark-item').forEach((item) => {
          item.onclick = async (e) => {
            if (e.target.closest('[data-del-bm]')) return;
            const b = R.bookmarks.find((x) => x.id === item.dataset.bm);
            closePanels();
            if (b) await jumpTo(b.chapter, b.page || 0);
          };
        });
        body.querySelectorAll('[data-del-bm]').forEach((btn) => {
          btn.onclick = async () => {
            await noteDeletion('bookmark', btn.dataset.delBm);
            await DB.deleteBookmark(btn.dataset.delBm);
            R.bookmarks = R.bookmarks.filter((x) => x.id !== btn.dataset.delBm);
            renderTab('bookmarks');
          };
        });
      }
    };
    drawer.querySelectorAll('[data-tab]').forEach((c) => { c.onclick = () => renderTab(c.dataset.tab); });
    renderTab('highlights');
  }
  drawer.querySelector('[data-close]').onclick = closePanels;
  document.body.append(scrim, drawer);
}

// ---------- 设置 ----------
function openSettings() {
  closePanels();
  const reader = document.getElementById('reader');
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.onclick = closePanels;
  const panel = document.createElement('div');
  panel.className = 'settings';
  if (reader) {
    panel.style.setProperty('--bg', getComputedStyle(reader).getPropertyValue('--bg'));
    panel.style.setProperty('--fg', getComputedStyle(reader).getPropertyValue('--fg'));
  }
  panel.innerHTML = `
    <div class="set-row"><label>亮度</label>
      <input type="range" id="brightness" min="0.3" max="1" step="0.05" value="${settings.brightness ?? 1}" />
      </div>
    <div class="set-row"><label>字号</label>
      <button class="pill-btn font-step" id="fontMinus">A⁻</button>
      <span class="set-val" id="fontSizeVal">${settings.fontSize}</span>
      <button class="pill-btn font-step" id="fontPlus">A⁺</button>
      <span class="font-current">${esc((FONTS[settings.font] || {}).name || customFontName || '默认')}</span></div>
    <div class="set-row"><label>字体</label><div class="seg" id="fontSeg">
      ${Object.entries(FONTS).map(([k, f]) => `<button data-v="${k}" class="${settings.font === k ? 'sel' : ''}" style="font-family:${esc(f.css)}">${f.name}</button>`).join('')}
      ${customFontName ? `<button data-v="custom" class="${settings.font === 'custom' ? 'sel' : ''}" style="font-family:'XiaomanCustomFont',serif">${esc(customFontName)}</button>` : ''}
    </div></div>
    <div class="set-row"><label>颜色</label><div class="seg" id="themeSeg">
      ${Object.entries(THEMES).map(([k, color]) => `<button class="theme-dot ${settings.theme === k ? 'sel' : ''}" data-v="${k}" style="background:${color}" title="${k}"></button>`).join('')}
    </div></div>
    <div class="set-row"><label>背景</label>
      <button class="pill-btn ${settings.customBg ? 'sel' : ''}" id="customBgBtn">${settings.customBg ? '自定义背景（开）' : '＋ 自定义背景图片'}</button>
      ${customBgData ? '<button class="pill-btn" id="customBgRemove">移除</button>' : ''}
      <input type="file" id="bgFileInput" accept="image/*" hidden /></div>
    ${isPC() ? `<div class="set-row"><label>分页</label><div class="seg" id="pcColSeg">
      ${[['auto', '自适应'], ['single', '单页'], ['double', '双页']].map(([k, n]) => `<button data-v="${k}" class="${(settings.pcColumns || 'auto') === k ? 'sel' : ''}">${n}</button>`).join('')}
    </div></div>` : ''}
    <div class="set-row"><label>翻页</label><div class="seg" id="flipSeg">
      ${Object.entries(FLIP_MODES).map(([k, n]) => `<button data-v="${k}" class="${settings.flipMode === k ? 'sel' : ''}">${n}</button>`).join('')}
    </div></div>
    <div class="set-row"><label>其他</label>
      <button class="pill-btn ${settings.autoRead ? 'sel' : ''}" id="autoReadBtn">${settings.autoRead ? `自动阅读 ${settings.autoRead}秒/页` : '开启自动阅读 ▷'}</button>
      <button class="pill-btn" id="spacingBtn">间距设置</button></div>
    <div id="spacingBox" hidden>
      <div class="set-row"><label>行距</label>
        <input type="range" id="lineHeight" min="1.4" max="2.4" step="0.1" value="${settings.lineHeight}" />
        <span class="set-val" id="lineHeightVal">${settings.lineHeight.toFixed(1)}</span></div>
      <div class="set-row"><label>段距</label>
        <input type="range" id="paraSpacing" min="0" max="1.8" step="0.1" value="${settings.paraSpacing ?? 0.9}" />
        <span class="set-val" id="paraSpacingVal">${(settings.paraSpacing ?? 0.9).toFixed(1)}</span></div>
    </div>
    <div class="set-row"><label></label><div class="font-import">
      <button class="btn ghost font-import-btn" id="importFontBtn">导入字体文件（ttf / otf）</button>
      <input type="file" id="fontFileInput" accept=".ttf,.otf,.woff,.woff2" hidden />
      <div class="font-tip">楷体/仿宋/圆体为开源字体，首次选用时联网下载，之后缓存；离线自动用系统字体替代。导入的字体只存本机。</div>
    </div></div>`;
  document.body.append(scrim, panel);

  // 同步重排：不 await 读章/存设置，避免与翻页竞态导致字体延迟/错乱
  const repaginate = async () => {
    if (R.book && R.book.format !== 'pdf' && R.segments) {
      const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
      R.flipping = false;
      previewBackup = null;
      if (settings.flipMode === 'scroll') {
        R.pages = [R.segments];
        R.pageIdx = 0;
      } else {
        R.pages = paginate(R.segments);
        R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1);
      }
      renderBasePage();
      updateChrome();
    }
    await saveSettings();
  };
  const segBind = (id, key, after) => {
    panel.querySelectorAll(`#${id} button`).forEach((btn) => {
      btn.onclick = async () => {
        settings[key] = btn.dataset.v;
        panel.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle('sel', b === btn));
        if (after) await after();
        else await saveSettings();
      };
    });
  };
  segBind('flipSeg', 'flipMode', repaginate);
  if (panel.querySelector('#pcColSeg')) segBind('pcColSeg', 'pcColumns', async () => { applyPcColumns(); await repaginate(); });
  segBind('fontSeg', 'font', async () => {
    if (FONTS[settings.font] && FONTS[settings.font].cdn && !webFontReady[settings.font]) {
      toast('正在下载字体…');
      try { await ensureWebFont(settings.font); }
      catch { toast('字体下载失败，先用系统字体替代，联网后重新选择即可'); }
    }
    await repaginate();
  });
  // 预载三款网络字体，让设置里的字体预览就是真实效果
  Object.keys(FONTS).forEach((k) => ensureWebFont(k).catch(() => {}));
  const fontInput = panel.querySelector('#fontFileInput');
  panel.querySelector('#importFontBtn').onclick = () => fontInput.click();
  fontInput.onchange = async () => {
    const file = fontInput.files[0];
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) { toast('字体文件太大了（上限 30MB）'); return; }
    try {
      const data = await file.arrayBuffer();
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 12) || '自定义字体';
      await DB.putKV('customFont', { name, data });
      if (!(await loadCustomFont())) throw new Error('字体加载失败');
      settings.font = 'custom';
      await repaginate();
      toast(`已导入字体「${name}」`);
      openSettings();
    } catch (e) {
      toast(`导入字体失败：${e.message || e}`);
    }
  };
  segBind('themeSeg', 'theme', async () => {
    settings.eyeCare = false;
    applyBrightness();
    await saveSettings();
    document.getElementById('reader')?.setAttribute('data-theme', settings.theme);
    panel.style.setProperty('--bg', THEMES[settings.theme]);
  });
  const stepFont = async (delta) => {
    settings.fontSize = clamp(settings.fontSize + delta, 14, 28);
    panel.querySelector('#fontSizeVal').textContent = settings.fontSize;
    await repaginate();
  };
  panel.querySelector('#fontMinus').onclick = () => stepFont(-1);
  panel.querySelector('#fontPlus').onclick = () => stepFont(1);
  const bright = panel.querySelector('#brightness');
  bright.oninput = () => { settings.brightness = Number(bright.value); applyBrightness(); };
  bright.onchange = () => saveSettings();
  const bgInput = panel.querySelector('#bgFileInput');
  panel.querySelector('#customBgBtn').onclick = async () => {
    if (customBgData && !settings.customBg) {
      settings.customBg = true;
      applyBrightness();
      await saveSettings();
      openSettings();
    } else if (settings.customBg) {
      settings.customBg = false;
      applyBrightness();
      await saveSettings();
      openSettings();
    } else bgInput.click();
  };
  bgInput.onchange = async () => {
    const file = bgInput.files[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast('图片太大了（上限 8MB）'); return; }
    const data = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
    customBgData = data;
    await DB.putKV('customBg', data);
    settings.customBg = true;
    applyBrightness();
    await saveSettings();
    toast('自定义背景已启用');
    openSettings();
  };
  const bgRemove = panel.querySelector('#customBgRemove');
  if (bgRemove) bgRemove.onclick = async () => {
    customBgData = '';
    settings.customBg = false;
    await DB.putKV('customBg', '');
    applyBrightness();
    await saveSettings();
    openSettings();
  };
  panel.querySelector('#spacingBtn').onclick = () => {
    const box = panel.querySelector('#spacingBox');
    box.hidden = !box.hidden;
  };
  const ps = panel.querySelector('#paraSpacing');
  ps.oninput = () => { panel.querySelector('#paraSpacingVal').textContent = Number(ps.value).toFixed(1); };
  ps.onchange = async () => { settings.paraSpacing = Number(ps.value); await repaginate(); };
  panel.querySelector('#autoReadBtn').onclick = async (e) => {
    const options = [0, 10, 15, 20, 30, 45, 60];
    const idx = options.indexOf(settings.autoRead || 0);
    settings.autoRead = options[(idx + 1) % options.length];
    e.currentTarget.textContent = settings.autoRead ? `自动阅读 ${settings.autoRead}秒/页` : '开启自动阅读 ▷';
    e.currentTarget.classList.toggle('sel', !!settings.autoRead);
    restartAutoRead();
    await saveSettings();
  };
  const lh = panel.querySelector('#lineHeight');
  lh.oninput = () => { panel.querySelector('#lineHeightVal').textContent = Number(lh.value).toFixed(1); };
  lh.onchange = async () => { settings.lineHeight = Number(lh.value); await repaginate(); };
}

// ---------- PDF：上下连续滚动，页面懒渲染 ----------
let pdfObserver = null;
async function setupPdfScroll() {
  const stage = document.getElementById('pdfStage');
  const wrap = document.getElementById('pdfPages');
  if (!stage || !wrap || !R.pdfDoc) return;
  const flip = settings.flipMode !== 'scroll';
  stage.classList.toggle('pdf-flip', flip);
  const zoom = R.pdfZoom || 1;
  const fitWidth = (flip ? Math.min((stage.clientWidth - 60) / 2, (stage.clientHeight - 30) * 0.72, 760) : Math.min(stage.clientWidth - 20, 900)) * zoom;
  wrap.innerHTML = '';
  const first = await R.pdfDoc.getPage(1);
  const vp1 = first.getViewport({ scale: 1 });
  const estHeight = fitWidth * (vp1.height / vp1.width);
  first.cleanup();
  for (let i = flip ? R.pdfPage : 1; i <= (flip ? Math.min(R.pdfPage + (settings.pdfDouble === false ? 0 : 1), R.pdfDoc.numPages) : R.pdfDoc.numPages); i++) {
    const holder = document.createElement('div');
    holder.className = 'pdf-page-holder';
    holder.dataset.page = i;
    holder.style.width = `${fitWidth}px`;
    holder.style.height = `${estHeight}px`;
    holder.innerHTML = `<div class="pdf-page-num">${i}</div>${R.bookmarks.some((b) => b.chapter === i - 1) ? '<div class="bookmark-ribbon in-page"></div>' : ''}`;
    wrap.appendChild(holder);
  }
  if (pdfObserver) pdfObserver.disconnect();
  pdfObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) renderPdfHolder(entry.target, fitWidth);
    }
  }, { root: stage, rootMargin: '120% 0px' });
  wrap.querySelectorAll('.pdf-page-holder').forEach((h) => pdfObserver.observe(h));
  let scrollTimer = null;
  stage.onscroll = () => {
    // 以视口中心所在页为当前页，更新进度（防抖保存）
    const mid = stage.scrollTop + stage.clientHeight / 2;
    let page = 1;
    for (const h of wrap.children) {
      if (h.offsetTop <= mid) page = Number(h.dataset.page);
      else break;
    }
    if (page !== R.pdfPage) {
      R.pdfPage = page;
      updateChrome();
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(saveProgress, 600);
    }
  };
  gotoPdfPage(R.pdfPage, true);
  bindPdfExtras(stage);
}
function bindPdfExtras(stage) {
  if (!stage) return;
  if (stage._extrasBound) { updatePdfPageInput(); return; }
  stage._extrasBound = true;
  const bar = document.createElement('div');
  bar.className = 'pdf-page-jump';
  bar.innerHTML = `<input id="pdfPageInput" type="number" min="1" value="${R.pdfPage}" /> / <span id="pdfPageTotal">${R.pdfDoc.numPages}</span> 页 <button id="pdfDoubleBtn">${settings.pdfDouble === false ? '单页' : '双页'}</button>`;
  stage.parentElement.appendChild(bar);
  bar.querySelector('#pdfDoubleBtn').onclick = async () => {
    settings.pdfDouble = settings.pdfDouble === false;
    await saveSettings();
    bar.querySelector('#pdfDoubleBtn').textContent = settings.pdfDouble ? '双页' : '单页';
    setupPdfScroll();
  };
  bar.querySelector('input').onchange = (e) => {
    const n = clamp(parseInt(e.target.value, 10) || 1, 1, R.pdfDoc.numPages);
    R.pdfPage = n;
    if (settings.flipMode !== 'scroll') setupPdfScroll(); else gotoPdfPage(n);
    updateChrome(); saveProgress();
  };
  stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    R.pdfZoom = clamp((R.pdfZoom || 1) * (e.deltaY < 0 ? 1.15 : 0.87), 0.4, 3);
    clearTimeout(stage._zoomT);
    stage._zoomT = setTimeout(() => setupPdfScroll(), 180);
  }, { passive: false });
  let pan = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    pan = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    stage.classList.add('panning');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pan) return;
    stage.scrollLeft = pan.sl - (e.clientX - pan.x);
    stage.scrollTop = pan.st - (e.clientY - pan.y);
  });
  ['pointerup', 'pointercancel'].forEach((ev) => stage.addEventListener(ev, () => { pan = null; stage.classList.remove('panning'); }));
}
function updatePdfPageInput() {
  const input = document.getElementById('pdfPageInput');
  if (input && document.activeElement !== input) input.value = R.pdfPage;
  const total = document.getElementById('pdfPageTotal');
  if (total && R.pdfDoc) total.textContent = R.pdfDoc.numPages;
}

async function renderPdfHolder(holder, fitWidth) {
  if (!R.pdfDoc || holder.dataset.rendered) return;
  holder.dataset.rendered = '1';
  try {
    const page = await R.pdfDoc.getPage(Number(holder.dataset.page));
    const baseViewport = page.getViewport({ scale: 1 });
    // 限制画布像素总量，避免大 PDF 在安卓 WebView 里因内存闪退
    let scale = (fitWidth / baseViewport.width) * Math.min(window.devicePixelRatio || 1, 1.5);
    const maxPixels = 2048 * 2048;
    const pixels = baseViewport.width * scale * baseViewport.height * scale;
    if (pixels > maxPixels) scale *= Math.sqrt(maxPixels / pixels);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${fitWidth}px`;
    canvas.style.height = 'auto';
    holder.style.height = 'auto';
    holder.innerHTML = '';
    holder.appendChild(canvas);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    page.cleanup();
  } catch {
    delete holder.dataset.rendered;
  }
}

function gotoPdfPage(pageNum, instant = false) {
  const holder = document.querySelector(`.pdf-page-holder[data-page="${pageNum}"]`);
  if (holder) holder.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' });
}

async function turnPdfPage(dir) {
  const step = settings.flipMode !== 'scroll' && settings.pdfDouble !== false ? 2 : 1;
  const next = clamp(R.pdfPage + dir * step, 1, R.pdfDoc.numPages);
  if (next === R.pdfPage) { toast(dir > 0 ? '已经是最后一页了' : '已经是第一页了'); return; }
  setBarsHidden(true);
  R.pdfPage = next;
  if (settings.flipMode !== 'scroll') setupPdfScroll(); else gotoPdfPage(next);
  updateChrome();
  saveProgress();
}

let resizeTimer = null;
let lastPcLayout = isPC();
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(async () => {
    const pcNow = isPC();
    document.body.classList.toggle('pc', pcNow);
    if (!R.book) {
      if (pcNow !== lastPcLayout) { lastPcLayout = pcNow; renderShelf(); }
      return;
    }
    if (pcNow !== lastPcLayout) {
      // 跨过宽屏/窄屏档位：重建阅读界面（侧边栏/双栏切换），保持章节和页内位置
      lastPcLayout = pcNow;
      const chapter = R.chapterIdx;
      const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
      renderReaderShell();
      if (R.book.format === 'pdf') { setupPdfScroll(); updateChrome(); return; }
      await loadChapter(chapter, 0);
      R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1);
      renderBasePage();
      updateChrome();
      return;
    }
    if (R.book.format === 'pdf') setupPdfScroll();
    else if (settings.flipMode !== 'scroll') {
      const ratio = R.pages.length ? R.pageIdx / R.pages.length : 0;
      R.pages = paginate(R.segments);
      R.pageIdx = clamp(Math.floor(ratio * R.pages.length), 0, R.pages.length - 1);
      renderBasePage();
      updateChrome();
    }
  }, 250);
});

// ---------- 启动 ----------
// ---------- 云端书库 ----------
function syncStatusHtml() {
  if (!isConfigured()) return '';
  const st = getSyncState();
  const text = st.lastError
    ? `同步失败：${st.lastError}`
    : st.lastSyncAt
      ? `上次同步：${new Date(st.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}`
      : '尚未同步';
  return `<div class="sync-status${st.lastError ? ' error' : ''}">${esc(text)}</div>`;
}

function bottomTabBarHtml(active) {
  return `
    <nav class="bottom-tabs">
      <button class="${active === 'shelf' ? 'active' : ''}" data-tab="shelf"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>书架</button>
      <button class="${active === 'reading' ? 'active' : ''}" data-tab="reading"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>阅读</button>
      <button class="${active === 'cloud' ? 'active' : ''}" data-tab="cloud"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19a4.5 4.5 0 0 0 .42-8.98 6 6 0 0 0-11.7 1.62A4 4 0 0 0 7 19z"/></svg>云端</button>
    </nav>`;
}

function bindBottomTabs() {
  document.querySelectorAll('.bottom-tabs [data-tab]').forEach((btn) => {
    btn.onclick = () => {
      shelfTab = btn.dataset.tab;
      if (shelfTab === 'cloud') renderCloudPage();
      else if (shelfTab === 'reading') renderReadingPage();
      else renderShelf();
    };
  });
}

function openCloudPanel() {
  shelfTab = 'cloud';
  renderCloudPage();
}

// 阅读页：继续阅读 + 阅读统计（与书架、云端并列）

function pcMainNav(active) {
  if (!isPC()) return '';
  return `<div class="pc-main-nav">
    <button data-nav="shelf" class="${active === 'shelf' ? 'active' : ''}">书架</button>
    <button data-nav="cloud" class="${active === 'cloud' ? 'active' : ''}">云端书库</button>
    <button data-nav="reading" class="${active === 'reading' ? 'active' : ''}">阅读统计</button>
    <button data-nav="sync">同步设置</button>
  </div>`;
}
function bindPcMainNav() {
  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = (e) => {
      if (b.dataset.nav === 'shelf') { shelfTab = 'shelf'; renderShelf(); }
      else if (b.dataset.nav === 'cloud') { shelfTab = 'cloud'; renderCloudPage(); }
      else if (b.dataset.nav === 'reading') { shelfTab = 'reading'; renderReadingPage(); }
      else handleSyncButton(e.currentTarget);
    };
  });
}
async function renderReadingPage() {
  closePanels();
  const allBooks = await DB.listBooks();
  const sorted = [...allBooks].sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
  const cont = sorted.find((b) => b.progress && b.progress.percent > 0 && b.progress.percent < 0.999) || sorted[0];
  const readDays = (await DB.getKV('readDays')) || {};
  const todayKey = new Date().toISOString().slice(0, 10);
  const todaySec = readDays[todayKey] || (await DB.getKV(`readDay:${todayKey}`)) || 0;
  const totalSec = allBooks.reduce((n, b) => n + (b.readSeconds || 0), 0);
  const reading = allBooks.filter((b) => b.progress && b.progress.percent > 0 && b.progress.percent < 0.999).length;
  const finished = allBooks.filter((b) => b.progress && b.progress.percent >= 0.999).length;
  const contPct = cont ? ((cont.progress && cont.progress.percent) || 0) : 0;
  app.innerHTML = `
    <div class="shelf reading-page">${pcMainNav('reading')}
      <div class="shelf-topbar"><span class="shelf-title">阅读</span></div>
      ${cont ? `
        <div class="continue-card" id="continueCard" data-id="${cont.id}">
          ${coverHtml(cont, 'cont-cover')}
          <div class="cont-main">
            <div class="cont-label">继续阅读</div>
            <div class="cont-title">${esc(cont.title)}</div>
            <div class="cont-meta">${esc(cont.author || '佚名')} · 读到第 ${((cont.progress && cont.progress.chapter) || 0) + 1} ${cont.format === 'pdf' ? '页' : '章'}${cont.readSeconds ? ` · 已读 ${fmtDuration(cont.readSeconds)}` : ''}</div>
            <div class="cont-foot">
              <span>已读 ${(contPct * 100).toFixed(1)}%</span>
              <span>${cont.totalChapters || 0} ${cont.format === 'pdf' ? '页' : '章'}${cont.wordCount ? ` · ${fmtWords(cont.wordCount)}` : ''}</span>
            </div>
            <div class="progress-bar"><i style="width:${contPct * 100}%"></i></div>
          </div>
        </div>` : '<div class="empty">还没有开始阅读的书<br/>去书架导入一本吧</div>'}
      <div class="stat-grid">
        <div class="stat-card"><div class="stat-num">${fmtDuration(todaySec)}</div><div class="stat-label">今日阅读</div></div>
        <div class="stat-card"><div class="stat-num">${fmtDuration(totalSec)}</div><div class="stat-label">累计阅读</div></div>
        <div class="stat-card"><div class="stat-num">${reading} 本</div><div class="stat-label">正在读</div></div>
        <div class="stat-card"><div class="stat-num">${finished} 本</div><div class="stat-label">已读完</div></div>
      </div>
      <div class="shelf-section"><span>全部书籍阅读情况</span></div>
      ${sorted.length ? `<div class="reading-list">${sorted.map((b) => {
        const pct = Math.round(((b.progress && b.progress.percent) || 0) * 100);
        return `<div class="reading-row" data-id="${b.id}">
          ${coverHtml(b, 'reading-cover')}
          <div class="reading-main">
            <div class="reading-title">${esc(b.title)}</div>
            <div class="reading-meta">${esc(b.author || '佚名')} · ${esc((b.format || '').toUpperCase())}${b.group ? ` · ${esc(b.group)}` : ''}</div>
            <div class="progress-bar"><i style="width:${pct}%"></i></div>
            <div class="reading-meta">${pct}% · 第 ${((b.progress && b.progress.chapter) || 0) + 1}/${b.totalChapters || 0} ${b.format === 'pdf' ? '页' : '章'} · 阅读 ${fmtDuration(b.readSeconds)}${b.lastReadAt ? ` · 上次 ${new Date(b.lastReadAt).toLocaleDateString('zh-CN')}` : ' · 未读过'}</div>
          </div>
        </div>`;
      }).join('')}</div>` : ''}
    </div>
    ${bottomTabBarHtml('reading')}`;
  bindBottomTabs(); bindPcMainNav();
  if (cont) document.getElementById('continueCard').onclick = (e) => openBookAnimated(cont.id, e.currentTarget.querySelector('.book-cover'));
  app.querySelectorAll('.reading-row').forEach((row) => {
    row.onclick = () => openBookAnimated(row.dataset.id, row.querySelector('.book-cover'));
  });
}

// 云端页：与书架并列的独立界面（底部页签切换）
async function renderCloudPage() {
  if (!requireSync()) { shelfTab = 'shelf'; return; }
  closePanels();
  app.innerHTML = `
    <div class="shelf cloud-page">${pcMainNav('cloud')}
      <div class="shelf-head">
        <div>
          <h1>云端书库</h1>
          <div class="shelf-count" id="cloudCount">正在读取云端目录…</div>
        </div>
        <span><button class="btn ghost" id="cloudSelectAll">全选</button>
        <button class="btn ghost" id="cloudSyncSettings">同步设置</button>
        <button class="btn ghost" id="cloudRefresh">刷新</button></span>
      </div>
      <input class="shelf-search" id="cloudSearch" type="search" placeholder="输入书名或作者，筛选云端书籍" />
      <div class="cloud-list" id="cloudList"><div class="empty">正在读取云端目录…</div></div>
      <div class="sync-actions cloud-actions">
        <button class="btn ghost" id="cloudRemove">删除云端副本</button>
        <button class="btn" id="cloudDownload">下载选中到本地</button>
      </div>
    </div>
    ${bottomTabBarHtml('cloud')}`;
  bindBottomTabs(); bindPcMainNav();
  const listEl = document.getElementById('cloudList');
  const countEl = document.getElementById('cloudCount');
  let catalog = [];
  let localIds = new Set();
  const renderList = () => {
    countEl.textContent = `云端共 ${catalog.length} 本书`;
    if (!catalog.length) {
      listEl.innerHTML = '<div class="empty">云端还没有书<br/>在书架上选书「上传到云端」后会出现在这里</div>';
      return;
    }
    listEl.innerHTML = catalog.map((b) => `
      <label class="cloud-row" data-search="${esc((b.title + ' ' + (b.author || '')).toLowerCase())}">
        <input type="checkbox" data-cloud-id="${b.id}" />
        ${coverHtml(b, 'cloud-cover')}
        <span class="cloud-main">
          <span class="cloud-title">${esc(b.title)}</span>
          <span class="cloud-meta">${esc(b.author || '佚名')} · ${esc((b.format || '').toUpperCase())} · ${b.totalChapters || 0} ${b.format === 'pdf' ? '页' : '章'}${b.group ? ` · ${esc(b.group)}` : ''}</span>
        </span>
        <span class="cloud-state ${localIds.has(b.id) ? 'in-shelf' : 'only-cloud'}">${localIds.has(b.id) ? '✓ 已在本地书架' : '仅云端'}</span>
      </label>`).join('');
  };
  const refresh = async () => {
    try {
      catalog = await fetchCloudCatalog();
      localIds = new Set((await DB.listBooks()).map((b) => b.id));
      renderList();
    } catch (err) {
      countEl.textContent = '读取失败';
      listEl.innerHTML = `<div class="empty">读取云端目录失败：${esc(err.message || String(err))}</div>`;
    }
  };
  const selectedMetas = () => [...document.querySelectorAll('[data-cloud-id]:checked')]
    .map((el) => catalog.find((b) => b.id === el.dataset.cloudId)).filter(Boolean);
  document.getElementById('cloudRefresh').onclick = refresh;
  document.getElementById('cloudSyncSettings').onclick = openSyncPanel;
  document.getElementById('cloudSelectAll').onclick = (e) => {
    const boxes = [...document.querySelectorAll('.cloud-row input[type=checkbox]')];
    const allChecked = boxes.length && boxes.every((b) => b.checked);
    boxes.forEach((b) => { b.checked = !allChecked; });
    e.currentTarget.textContent = allChecked ? '全选' : '取消全选';
  };
  const cloudSearch = document.getElementById('cloudSearch');
  cloudSearch.oninput = () => {
    const kw = cloudSearch.value.trim().toLowerCase();
    document.querySelectorAll('.cloud-row').forEach((row) => {
      row.style.display = !kw || row.dataset.search.includes(kw) ? '' : 'none';
    });
  };
  document.getElementById('cloudDownload').onclick = async () => {
    const metas = selectedMetas();
    if (!metas.length) { toast('先勾选要下载的书'); return; }
    try {
      const progress = showProgressModal('下载到本地');
      try {
        await downloadCloudBooks(metas, progress.update);
      } finally { progress.close(); }
      toast('下载完成，已加入书架');
      await refresh();
    } catch (err) { toast(`下载失败：${err.message || err}`); }
  };
  document.getElementById('cloudRemove').onclick = async () => {
    const metas = selectedMetas();
    if (!metas.length) { toast('先勾选要删除的云端副本'); return; }
    if (!await confirmDialog(`删除选中的 ${metas.length} 本的云端副本？本地已下载的副本保留，变为本地书。`)) return;
    try {
      await removeBooksFromCloud(metas);
      toast('云端副本已删除');
      await refresh();
    } catch (err) { toast(`操作失败：${err.message || err}`); }
  };
  refresh();
}

// 上传/下载进度弹窗
function showProgressModal(title) {
  closePanels();
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const panel = document.createElement('div');
  panel.className = 'settings progress-modal';
  panel.innerHTML = `
    <div class="drawer-head" style="padding:0 0 12px;border:none"><span>${esc(title)}</span></div>
    <div class="progress-bar big"><i id="progFill" style="width:0%"></i></div>
    <div class="progress-text" id="progText">准备中…</div>`;
  document.body.append(scrim, panel);
  return {
    update({ current, total, title: bookTitle }) {
      const pct = total ? Math.round((current / total) * 100) : 100;
      panel.querySelector('#progFill').style.width = `${pct}%`;
      panel.querySelector('#progText').textContent =
        `${current} / ${total} 本（${pct}%）${bookTitle ? ` · 《${bookTitle}》` : ''}`;
    },
    close() { scrim.remove(); panel.remove(); },
  };
}

async function handleSyncButton(btn) {
  if (!isConfigured()) { openSyncPanel(); return; }
  const books = await DB.listBooks();
  const localOnly = books.filter((b) => !b.cloud);
  let uploadAll = false;
  if (localOnly.length) {
    uploadAll = await confirmDialog(
      `书架有 ${localOnly.length} 本本地书还没上传云端。\n\n点「确定」：把本地书全部上传并同步\n点「取消」：只同步已上传的书`,
    );
  }
  if (btn) { btn.disabled = true; btn.textContent = '⇅ 同步中…'; }
  const progress = showProgressModal(uploadAll ? '上传并同步' : '同步中');
  try {
    if (uploadAll) await uploadBooksToCloud(localOnly.map((b) => b.id), progress.update);
    else await syncNow(progress.update);
    toast('同步完成');
  } catch (e) {
    toast(`同步失败：${e.message || e}`);
  } finally {
    progress.close();
  }
  if (!R.book) renderShelf();
}

function openSyncPanel() {
  closePanels();
  const cfg = getSyncConfig() || {};
  const st = getSyncState();
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.onclick = closePanels;
  const panel = document.createElement('div');
  panel.className = 'settings sync-panel';
  panel.innerHTML = `
    <div class="drawer-head" style="padding:0 0 12px;border:none"><span>WebDAV 多端同步</span><button class="icon-btn" data-close>×</button></div>
    <p class="sync-tip">书籍、进度、书签、划线和阅读设置会同步到你自己的网盘（坚果云等支持 WebDAV 的服务），不经过任何第三方服务器。密码只存在本机。</p>
    <div class="set-row"><label>服务器</label><input class="sync-input" id="davUrl" type="text" inputmode="url" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(cfg.url || '')}" placeholder="https://dav.jianguoyun.com/dav/" /></div>
    <div class="set-row"><label>账号</label><input class="sync-input" id="davUser" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(cfg.username || '')}" placeholder="网盘账号（邮箱）" /></div>
    <div class="set-row"><label>应用密码</label><input class="sync-input masked-input" id="davPass" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(cfg.password || '')}" placeholder="在网盘里生成的应用密码（可长按粘贴）" /><button class="btn ghost pass-toggle" id="davPassToggle" type="button">显示</button></div>
    <div class="set-row"><label>自动同步</label>
      <label class="sync-check"><input type="checkbox" id="davAuto" ${cfg.autoSync !== false ? 'checked' : ''} /> 打开应用/书籍时拉取，进度变化后自动推送</label></div>
    <div class="sync-status-line" id="davStatus">${st.lastError
      ? `上次同步失败：${esc(st.lastError)}`
      : st.lastSyncAt ? `上次同步：${new Date(st.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}` : '尚未同步'}</div>
    <div class="sync-actions">
      <button class="btn ghost" id="davTest">测试连接</button>
      <button class="btn" id="davSync">保存并立即同步</button>
    </div>
    <p class="sync-tip">坚果云用法：网页版登录后到「账户信息 → 安全选项」添加第三方应用授权，生成应用密码填到上面。纯网页版可能被服务器跨域限制拦截，安卓/Windows 版不受影响。</p>`;
  document.body.append(scrim, panel);
  panel.querySelector('[data-close]').onclick = closePanels;
  // 密码框用 type=text + CSS 遮罩，避免安卓安全键盘弹出导致无法粘贴；按钮切换显示/隐藏
  const passInput = panel.querySelector('#davPass');
  const passToggle = panel.querySelector('#davPassToggle');
  passToggle.onclick = () => {
    const masked = passInput.classList.toggle('masked-input');
    passToggle.textContent = masked ? '显示' : '隐藏';
    passInput.focus();
  };
  const readForm = () => ({
    url: panel.querySelector('#davUrl').value,
    username: panel.querySelector('#davUser').value.trim(),
    password: panel.querySelector('#davPass').value,
    autoSync: panel.querySelector('#davAuto').checked,
  });
  const statusEl = panel.querySelector('#davStatus');
  panel.querySelector('#davTest').onclick = async () => {
    await saveSyncConfig(readForm());
    statusEl.textContent = '正在测试连接…';
    try {
      await testConnection();
      statusEl.textContent = '连接成功，可以同步了';
    } catch (e) {
      statusEl.textContent = `连接失败：${e.message || e}`;
    }
  };
  panel.querySelector('#davSync').onclick = async () => {
    await saveSyncConfig(readForm());
    if (!isConfigured()) { statusEl.textContent = '请先填写服务器、账号和应用密码'; return; }
    statusEl.textContent = '正在同步…';
    try {
      const r = await syncNow();
      statusEl.textContent = `同步完成，书架共 ${r.books} 本书`;
      toast('同步完成');
      if (!R.book) renderShelf();
    } catch (e) {
      statusEl.textContent = `同步失败：${e.message || e}`;
    }
  };
}

// ---------- 安卓返回键 / 切后台恢复 ----------
function handleBackButton() {
  const player = document.getElementById('ttsPlayer');
  if (player) { player.remove(); return; } // 听书播放页先收起回浮窗
  if (closePanels()) return; // 先关弹窗/菜单/抽屉
  if (R.book) { closeReader(); return; } // 阅读中回书架
  if (shelfBatch.on) { shelfBatch.on = false; shelfBatch.selected.clear(); renderShelf(); return; } // 多选时先取消选中
  if (shelfGroup) { shelfGroup = ''; renderShelf(); return; } // 分组里先回全部
  if (shelfTab !== 'shelf') { shelfTab = 'shelf'; renderShelf(); return; }
  if (Capacitor.isNativePlatform()) CapApp.exitApp(); // 书架再按才退出
}
if (Capacitor.isNativePlatform()) {
  CapApp.addListener('backButton', handleBackButton);
  CapApp.addListener('appStateChange', ({ isActive }) => {
    if (isActive && !R.book) { closePanels(); renderShelf(); }
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && R.book && R.book.cloud && isConfigured()) {
    // 切后台前把阅读进度推到云端
    saveProgress().then(() => syncNow()).catch(() => {});
  }
  if (!document.hidden && !R.book) { closePanels(); renderShelf(); }
});

// ---------- 启动 ----------
(async () => {
  const saved = await DB.getSettings();
  if (saved) settings = { ...settings, ...saved };
  applyUiTheme();
  // v0.1.24：按用户要求默认平移+黑体，已装用户一次性切换（之后可自行改回）
  if (!(await DB.getKV('defaultsV24'))) {
    settings.flipMode = 'smooth';
    settings.font = 'sans';
    await DB.putKV('defaultsV24', true);
    await DB.putSettings(settings);
  }
  await loadCustomFont();
  customBgData = (await DB.getKV('customBg')) || '';
  if (settings.font === 'custom' && !customFontName) settings.font = 'serif';
  ensureWebFont(settings.font).catch(() => {});
  await loadSyncConfig();
  // 云端标记迁移：旧版所有书都自动同步过，已配置且同步过的书标记为云端书；
  // 之后新导入的书默认只存本地，由用户选择上传
  if (!(await DB.getKV('cloudMigrated'))) {
    const wasSynced = isConfigured() && (getSyncState().lastSyncAt || 0) > 0;
    for (const book of await DB.listBooks()) {
      if (book.cloud === undefined) await DB.putBook({ ...book, cloud: wasSynced });
    }
    await DB.putKV('cloudMigrated', true);
  }
  setSyncCallbacks({
    settings: (value) => { settings = { ...settings, ...value }; },
  });
  const readMatch = location.hash.match(/^#read=(.+)$/);
  if (readMatch) {
    await openBook(decodeURIComponent(readMatch[1]));
  } else {
    renderShelf();
    if (await autoSyncOnOpen()) renderShelf();
  }
})();
