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
let state = { lastSyncAt: 0, lastError: '', tombstones: [], cloudCatalog: [] };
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
// 只有标记 cloud 的书才参与同步；本地书（cloud=false）不上传，
// 云端有但本地没下载的书只出现在云端目录里，不自动进书架。
async function localSnapshot() {
  const [allBooks, allBookmarks, allHighlights, readerSettings, readDays] = await Promise.all([
    DB.listBooks(), DB.listAllBookmarks(), DB.listAllHighlights(), DB.getSettings(), DB.getKV('readDays'),
  ]);
  const books = [];
  for (const b of allBooks.filter((x) => x.cloud)) {
    // 封面原图可能几 MB，进 library.json 会让每次同步都背着它跑、易闪退：同步前缩到小图
    if (b.cover && b.cover.length > 400000) {
      const small = await shrinkCover(b.cover);
      if (small && small.length < b.cover.length) {
        const updated = { ...b, cover: small };
        await DB.putBook(updated);
        books.push(updated);
        continue;
      }
    }
    books.push(b);
  }
  const cloudIds = new Set(books.map((b) => b.id));
  return {
    ...emptyLibrary(),
    allBooks,
    books,
    bookmarks: allBookmarks.filter((x) => cloudIds.has(x.bookId)),
    highlights: allHighlights.filter((x) => cloudIds.has(x.bookId)),
    settings: readerSettings
      ? { value: readerSettings, updatedAt: readerSettings.updatedAt || 0 }
      : null,
    stats: readDays ? { days: readDays } : null,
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
    // 分片上传：大书（几十 MB 的 epub）整本拼一个 JSON 过原生桥会内存溢出闪退，
    // 改成每片约 1.5MB 逐片 PUT，最后写一份清单指向各分片
    const PART_LIMIT = 1500000;
    let part = [];
    let partSize = 0;
    let partIdx = 0;
    const flush = async () => {
      if (!part.length) return;
      const res = await dav('PUT', `books/${book.id}.part${partIdx}.json`,
        JSON.stringify({ version: 2, bookId: book.id, chapters: part }), 'text/plain; charset=utf-8');
      if (res.status >= 400) throw new Error(`上传《${book.title}》失败（${res.status}）`);
      partIdx++;
      part = [];
      partSize = 0;
      await new Promise((r) => setTimeout(r, 0));
    };
    let seen = 0;
    await DB.eachChapter(book.id, async (c) => {
      seen++;
      const item = { idx: c.idx, title: c.title, text: c.text, links: c.links || [], images: c.images || [] };
      const size = (c.text || '').length + (c.images || []).reduce((n, im) => n + (im.data || im.dataUrl || '').length, 0);
      if (part.length && partSize + size > PART_LIMIT) await flush();
      part.push(item);
      partSize += size;
    });
    if (!seen) return;
    await flush();
    body = JSON.stringify({ version: 2, bookId: book.id, parts: partIdx });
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
      const put = (list) => DB.putChapters(list.map((c) => ({
        id: `${book.id}:${c.idx}`, bookId: book.id, idx: c.idx, title: c.title, text: c.text, links: c.links || [], images: c.images || [],
      })));
      if (data.parts) {
        // 分片格式：逐片下载逐片入库，避免整本进内存
        for (let i = 0; i < data.parts; i++) {
          const partRes = await dav('GET', `books/${book.id}.part${i}.json`);
          if (partRes.status === 200 && partRes.bodyText) {
            await put(JSON.parse(partRes.bodyText).chapters || []);
          }
          await new Promise((r) => setTimeout(r, 0));
        }
      } else {
        await put(data.chapters || []);
      }
    }
  }
}

async function applyMerged(merged, local) {
  const mergedBookIds = new Set(merged.books.map((b) => b.id));
  const localIds = new Set(local.allBooks.map((b) => b.id));
  const uncloudIds = new Set(
    merged.tombstones.filter((t) => t.type === 'uncloud').map((t) => t.id),
  );
  const shelfIds = new Set(localIds);
  for (const book of local.allBooks) {
    if (!book.cloud || mergedBookIds.has(book.id)) continue;
    if (uncloudIds.has(book.id)) {
      // 从云端移除了：保留本地副本，改为本地书
      await DB.putBook({ ...book, cloud: false });
    } else {
      // 在其他设备被彻底删除
      await DB.deleteBook(book.id);
      shelfIds.delete(book.id);
    }
  }
  // 云端有但本地没下载的书不进书架，只进云端目录
  for (const book of merged.books) {
    if (localIds.has(book.id)) await DB.putBook({ ...book, cloud: true });
  }
  state.cloudCatalog = merged.books.map((b) => (b.cover && b.cover.length > 400000 ? { ...b, cover: '' } : b));

  const mergedBm = new Set(merged.bookmarks.map((b) => b.id));
  for (const b of local.bookmarks) if (!mergedBm.has(b.id)) await DB.deleteBookmark(b.id);
  for (const b of merged.bookmarks) if (shelfIds.has(b.bookId)) await DB.putBookmark(b);

  const mergedHl = new Set(merged.highlights.map((h) => h.id));
  for (const h of local.highlights) if (!mergedHl.has(h.id)) await DB.deleteHighlight(h.id);
  for (const h of merged.highlights) if (shelfIds.has(h.bookId)) await DB.putHighlight(h);

  if (merged.settings && merged.settings.value) {
    const localStamp = local.settings ? local.settings.updatedAt || 0 : 0;
    if ((merged.settings.updatedAt || 0) > localStamp) {
      await DB.putSettings(merged.settings.value);
      if (onRemoteSettings) onRemoteSettings(merged.settings.value);
    }
  }
  if (merged.stats && merged.stats.days) await DB.putKV('readDays', merged.stats.days);
  state.tombstones = merged.tombstones;
}

// ---------- 同步主流程 ----------
export function syncNow(onProgress) {
  if (syncing) return syncing;
  syncing = (async () => {
    if (!isConfigured()) throw new Error('尚未配置 WebDAV');
    try {
      state.syncInProgressAt = Date.now();
      await saveState();
      await ensureRemoteDirs();
      const local = await localSnapshot();
      const res = await dav('GET', 'library.json');
      let remote = emptyLibrary();
      if (res.status === 200 && res.bodyText) remote = parseLibrary(res.bodyText);
      else if (res.status !== 404) throw new Error(`读取远程索引失败（${res.status}）`);

      const merged = mergeLibraries(local, remote);
      await applyMerged(merged, local);
      const localIds = new Set(local.allBooks.map((b) => b.id));
      const toSync = merged.books.filter((b) => localIds.has(b.id));
      let done = 0;
      for (const book of toSync) {
        if (onProgress) onProgress({ current: done, total: toSync.length, title: book.title });
        await uploadBookContent(book, remote.books);
        await downloadMissingContent(book);
        done++;
        if (onProgress) onProgress({ current: done, total: toSync.length, title: book.title });
        // 让出主线程，避免批量大书上传时界面卡死/被系统杀掉
        await new Promise((r) => setTimeout(r, 0));
      }
      const put = await dav('PUT', 'library.json', serializeLibrary(merged), 'application/json; charset=utf-8');
      if (put.status >= 400) throw new Error(`上传索引失败（${put.status}）`);

      state.lastSyncAt = Date.now();
      state.lastError = '';
      state.syncInProgressAt = 0;
      await saveState();
      return { books: local.allBooks.length, cloudBooks: merged.books.length };
    } catch (e) {
      state.lastError = e.message || String(e);
      state.syncInProgressAt = 0;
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

// ---------- 云端书库操作 ----------
// 拉取云端目录（不下载书籍内容）
export async function fetchCloudCatalog() {
  if (!isConfigured()) throw new Error('尚未配置 WebDAV');
  await ensureRemoteDirs();
  const res = await dav('GET', 'library.json');
  let remote = emptyLibrary();
  if (res.status === 200 && res.bodyText) remote = parseLibrary(res.bodyText);
  else if (res.status !== 404) throw new Error(`读取云端目录失败（${res.status}）`);
  state.cloudCatalog = remote.books;
  await saveState();
  return remote.books;
}

// 把本地书上传到云端（标记后同步，内容随同步上传）
export async function uploadBooksToCloud(ids, onProgress) {
  const books = await DB.listBooks();
  for (const book of books) {
    if (ids.includes(book.id) && !book.cloud) {
      await DB.putBook({ ...book, cloud: true, updatedAt: Date.now() });
    }
  }
  return syncNow(onProgress);
}

// 从云端移除（保留本地副本）：记 uncloud 墓碑、删云端内容文件、同步索引
export async function removeBooksFromCloud(books) {
  for (const book of books) {
    const local = (await DB.listBooks()).find((b) => b.id === book.id);
    if (local && local.cloud) await DB.putBook({ ...local, cloud: false });
    state.tombstones = addTombstone(state.tombstones, 'uncloud', book.id);
    try { await dav('DELETE', bookContentPath(book)); } catch { /* 内容文件删不掉不阻塞 */ }
  }
  await saveState();
  return syncNow();
}

// 把云端书下载到本地书架（内容+书签划线）
export async function downloadCloudBooks(metas, onProgress) {
  const localIds = new Set((await DB.listBooks()).map((b) => b.id));
  let done = 0;
  for (const meta of metas) {
    if (onProgress) onProgress({ current: done, total: metas.length, title: meta.title });
    if (!localIds.has(meta.id)) await DB.putBook({ ...meta, cloud: true });
    await downloadMissingContent(meta);
    done++;
    if (onProgress) onProgress({ current: done, total: metas.length, title: meta.title });
  }
  return syncNow();
}

// 彻底删除时顺手删云端内容文件（索引靠墓碑同步清理）
export async function deleteCloudContent(book) {
  if (!isConfigured()) return;
  try { await dav('DELETE', bookContentPath(book)); } catch { /* 忽略 */ }
}

// 打开应用/打开书时自动拉取（合并双向），30 秒内不重复
export function autoSyncOnOpen() {
  if (!isConfigured() || !config.autoSync) return Promise.resolve(false);
  // 上次同步没跑完就退出了（闪退/被杀）：跳过自动同步，避免每次打开都重试到卡死
  if (state.syncInProgressAt) {
    state.syncInProgressAt = 0;
    state.lastError = '上次同步未完成，已跳过自动同步；可手动点「同步」重试';
    saveState().catch(() => {});
    return Promise.resolve(false);
  }
  if (Date.now() - (state.lastSyncAt || 0) < 30000) return Promise.resolve(false);
  return syncNow().then(() => true).catch(() => false);
}

async function shrinkCover(dataUrl) {
  try {
    const img = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const scale = Math.min(1, 360 / img.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch { return null; }
}
