// WebDAV 多端同步：传输层按端选择，数据只存在用户自己的网盘里。
// - Windows（Electron）：走主进程 IPC 发请求，绕过 CORS
// - 安卓（Capacitor）：用自带原生插件（OkHttp）发请求，绕过 CORS；
//   CapacitorHttp 不支持 PROPFIND/MKCOL 这类 WebDAV 方法，不能用
// - 纯网页：fetch，服务器不支持跨域时会在界面上如实报错
import { Capacitor, registerPlugin } from '@capacitor/core';

const WebDavNative = registerPlugin('WebDav');
import { DB } from './db.js';
import {
  REMOTE_DIR, emptyLibrary, serializeLibrary, parseLibrary, mergeLibraries,
  addTombstone, normalizeBaseUrl, basicAuthHeader, bookContentPath,
} from './sync-core.js';

export const DEFAULT_WEBDAV_URL = 'https://dav.jianguoyun.com/dav/';

let config = null; // { url, username, password, autoSync }
let state = { lastSyncAt: 0, lastError: '', tombstones: [] };
let syncing = null;
let debounceTimer = null;
let onRemoteSettings = null; // 回调：远程阅读设置更新时通知界面
let onStatusChange = null;

export function setSyncCallbacks({ settings, status } = {}) {
  if (settings) onRemoteSettings = settings;
  if (status) onStatusChange = status;
}

export async function loadSyncConfig() {
  config = (await DB.getKV('webdav')) || { url: DEFAULT_WEBDAV_URL, username: '', password: '', autoSync: true };
  state = (await DB.getKV('syncState')) || state;
  return config;
}
export const getSyncConfig = () => config;
export const getSyncState = () => state;
export const isConfigured = () => !!(config && config.url && config.username && config.password);

export async function saveSyncConfig(next) {
  config = { ...config, ...next, url: normalizeBaseUrl(next.url || config.url) };
  await DB.putKV('webdav', config);
  return config;
}

async function saveState() {
  await DB.putKV('syncState', state);
  if (onStatusChange) onStatusChange(state);
}

// 删除记录时记墓碑，防止另一端把已删内容同步回来
export async function noteDeletion(type, id) {
  state.tombstones = addTombstone(state.tombstones, type, id);
  await saveState();
  scheduleSync();
}

// ---------- 传输层 ----------
async function transport({ method, url, headers, body }) {
  const bridge = window.xiaomanDesktop;
  if (bridge && bridge.webdavRequest) {
    return bridge.webdavRequest({ method, url, headers, body });
  }
  if (Capacitor.isNativePlatform()) {
    const res = await WebDavNative.request({ method, url, headers, body: body ?? '' });
    return { status: res.status, bodyText: res.bodyText ?? '' };
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body });
  } catch (e) {
    throw new Error('网络请求失败（网页版可能被 WebDAV 服务器的跨域限制拦截，请改用安卓/Windows 版同步）');
  }
  return { status: res.status, bodyText: await res.text() };
}

function davUrl(path) {
  return normalizeBaseUrl(config.url) + REMOTE_DIR + '/' + path;
}
function authHeaders(extra = {}) {
  return { Authorization: basicAuthHeader(config.username, config.password), ...extra };
}

async function dav(method, path, body, contentType) {
  const headers = authHeaders(contentType ? { 'Content-Type': contentType } : {});
  return transport({ method, url: davUrl(path), headers, body });
}

async function ensureRemoteDirs() {
  // MKCOL 已存在时返回 405，忽略
  await dav('MKCOL', '');
  await dav('MKCOL', 'books/');
}

export async function testConnection() {
  if (!isConfigured()) throw new Error('请先填写服务器地址、账号和应用密码');
  const res = await transport({
    method: 'PROPFIND',
    url: normalizeBaseUrl(config.url),
    headers: authHeaders({ Depth: '0', 'Content-Type': 'application/xml' }),
    body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>',
  });
  if (res.status === 207 || res.status === 200) return true;
  if (res.status === 401 || res.status === 403) throw new Error('账号或应用密码不正确（注意要用应用密码，不是登录密码）');
  throw new Error(`服务器返回 ${res.status}，请检查地址是否正确`);
}

// ---------- 本地快照 ----------
async function localSnapshot() {
  const [books, bookmarks, highlights, readerSettings] = await Promise.all([
    DB.listBooks(), DB.listAllBookmarks(), DB.listAllHighlights(), DB.getSettings(),
  ]);
  return {
    ...emptyLibrary(),
    books,
    bookmarks,
    highlights,
    settings: readerSettings
      ? { value: readerSettings, updatedAt: readerSettings.updatedAt || 0 }
      : null,
    tombstones: state.tombstones || [],
  };
}

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
function base64ToBuffer(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

// 上传一本书的内容（章节 JSON 或 PDF base64），远程已有同版本则跳过
async function uploadBookContent(book, remoteBooks) {
  const remote = remoteBooks.find((b) => b.id === book.id);
  const contentStamp = book.contentUpdatedAt || book.createdAt || 0;
  if (remote && (remote.contentUpdatedAt || remote.createdAt || 0) >= contentStamp) return;
  let body;
  if (book.format === 'pdf') {
    const data = await DB.getFile(book.id);
    if (!data) return;
    body = bufferToBase64(data);
  } else {
    const chapters = await DB.listChapters(book.id);
    if (!chapters.length) return;
    body = JSON.stringify({
      version: 1, bookId: book.id,
      chapters: chapters.map((c) => ({ idx: c.idx, title: c.title, text: c.text, links: c.links || [], images: c.images || [] })),
    });
  }
  const res = await dav('PUT', bookContentPath(book), body, 'text/plain; charset=utf-8');
  if (res.status >= 400) throw new Error(`上传《${book.title}》失败（${res.status}）`);
}

// 本地缺内容时从远程下载（新设备恢复书架）
async function downloadMissingContent(book) {
  if (book.format === 'pdf') {
    if (await DB.getFile(book.id)) return;
    const res = await dav('GET', bookContentPath(book));
    if (res.status === 200 && res.bodyText) await DB.putFile(book.id, base64ToBuffer(res.bodyText));
  } else {
    const chapters = await DB.listChapters(book.id);
    if (chapters.length) return;
    const res = await dav('GET', bookContentPath(book));
    if (res.status === 200 && res.bodyText) {
      const data = JSON.parse(res.bodyText);
      await DB.putChapters((data.chapters || []).map((c) => ({
        id: `${book.id}:${c.idx}`, bookId: book.id, idx: c.idx, title: c.title, text: c.text, links: c.links || [], images: c.images || [],
      })));
    }
  }
}

async function applyMerged(merged, local) {
  const mergedBookIds = new Set(merged.books.map((b) => b.id));
  for (const book of local.books) {
    if (!mergedBookIds.has(book.id)) await DB.deleteBook(book.id);
  }
  for (const book of merged.books) await DB.putBook(book);

  const mergedBm = new Set(merged.bookmarks.map((b) => b.id));
  for (const b of local.bookmarks) if (!mergedBm.has(b.id)) await DB.deleteBookmark(b.id);
  for (const b of merged.bookmarks) await DB.putBookmark(b);

  const mergedHl = new Set(merged.highlights.map((h) => h.id));
  for (const h of local.highlights) if (!mergedHl.has(h.id)) await DB.deleteHighlight(h.id);
  for (const h of merged.highlights) await DB.putHighlight(h);

  if (merged.settings && merged.settings.value) {
    const localStamp = local.settings ? local.settings.updatedAt || 0 : 0;
    if ((merged.settings.updatedAt || 0) > localStamp) {
      await DB.putSettings(merged.settings.value);
      if (onRemoteSettings) onRemoteSettings(merged.settings.value);
    }
  }
  state.tombstones = merged.tombstones;
}

// ---------- 同步主流程 ----------
export function syncNow() {
  if (syncing) return syncing;
  syncing = (async () => {
    if (!isConfigured()) throw new Error('尚未配置 WebDAV');
    try {
      await ensureRemoteDirs();
      const local = await localSnapshot();
      const res = await dav('GET', 'library.json');
      let remote = emptyLibrary();
      if (res.status === 200 && res.bodyText) remote = parseLibrary(res.bodyText);
      else if (res.status !== 404) throw new Error(`读取远程索引失败（${res.status}）`);

      const merged = mergeLibraries(local, remote);
      await applyMerged(merged, local);
      for (const book of merged.books) {
        await uploadBookContent(book, remote.books);
        await downloadMissingContent(book);
      }
      const put = await dav('PUT', 'library.json', serializeLibrary(merged), 'application/json; charset=utf-8');
      if (put.status >= 400) throw new Error(`上传索引失败（${put.status}）`);

      state.lastSyncAt = Date.now();
      state.lastError = '';
      await saveState();
      return { books: merged.books.length };
    } catch (e) {
      state.lastError = e.message || String(e);
      await saveState();
      throw e;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// 进度/标记变化后防抖自动推送
export function scheduleSync() {
  if (!isConfigured() || !config.autoSync) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { syncNow().catch(() => {}); }, 5000);
}

// 打开应用/打开书时自动拉取（合并双向），30 秒内不重复
export function autoSyncOnOpen() {
  if (!isConfigured() || !config.autoSync) return Promise.resolve(false);
  if (Date.now() - (state.lastSyncAt || 0) < 30000) return Promise.resolve(false);
  return syncNow().then(() => true).catch(() => false);
}
