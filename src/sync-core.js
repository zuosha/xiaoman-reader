// WebDAV 同步的纯逻辑：远程索引结构、冲突合并（最后写入者胜）、墓碑处理。
// 不依赖 IndexedDB / 网络，可在 Node 里直接自测（scripts/test-sync.mjs）。
//
// 远程目录结构（位于用户 WebDAV 根目录下）：
//   xiaoman-reader/library.json        索引：书籍元信息（含进度）、书签、划线、阅读设置、墓碑
//   xiaoman-reader/books/<id>.json     txt/epub 的章节数据
//   xiaoman-reader/books/<id>.pdf.b64  pdf 原文件（base64 文本，保证各端传输一致）

export const LIBRARY_VERSION = 1;
export const REMOTE_DIR = 'xiaoman-reader';

export function emptyLibrary() {
  return {
    version: LIBRARY_VERSION,
    updatedAt: 0,
    books: [],
    bookmarks: [],
    highlights: [],
    settings: null, // { value, updatedAt }
    stats: null, // { days: { 'YYYY-MM-DD': 秒 } } 每日阅读时长
    tombstones: [], // { type: 'book'|'bookmark'|'highlight', id, deletedAt }
  };
}

export function serializeLibrary(lib) {
  return JSON.stringify({ ...lib, version: LIBRARY_VERSION });
}

export function parseLibrary(text) {
  if (!text) return emptyLibrary();
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object') throw new Error('远程索引格式不正确');
  return {
    version: data.version || LIBRARY_VERSION,
    updatedAt: data.updatedAt || 0,
    books: Array.isArray(data.books) ? data.books : [],
    bookmarks: Array.isArray(data.bookmarks) ? data.bookmarks : [],
    highlights: Array.isArray(data.highlights) ? data.highlights : [],
    settings: data.settings || null,
    stats: data.stats || null,
    tombstones: Array.isArray(data.tombstones) ? data.tombstones : [],
  };
}

const stampOf = (rec) => rec.updatedAt || rec.createdAt || 0;

// 合并一组同类记录：按 id 取 updatedAt 较新者（最后写入者胜）
function mergeRecords(localList, remoteList) {
  const byId = new Map();
  for (const rec of [...(remoteList || []), ...(localList || [])]) {
    if (!rec || !rec.id) continue;
    const prev = byId.get(rec.id);
    if (!prev || stampOf(rec) >= stampOf(prev)) byId.set(rec.id, rec);
  }
  return [...byId.values()];
}

function mergeTombstones(localList, remoteList, now) {
  const byKey = new Map();
  for (const t of [...(remoteList || []), ...(localList || [])]) {
    if (!t || !t.type || !t.id) continue;
    const key = `${t.type}:${t.id}`;
    const prev = byKey.get(key);
    if (!prev || (t.deletedAt || 0) >= (prev.deletedAt || 0)) byKey.set(key, t);
  }
  // 墓碑保留一年，避免无限膨胀；一年前的删除默认各端早已同步到
  const cutoff = now - 365 * 24 * 3600 * 1000;
  return [...byKey.values()].filter((t) => (t.deletedAt || 0) >= cutoff);
}

// 合并本地与远程索引，返回合并结果（不修改入参）
export function mergeLibraries(local, remote, now = Date.now()) {
  const tombstones = mergeTombstones(local.tombstones, remote.tombstones, now);
  const tombByKey = new Map(tombstones.map((t) => [`${t.type}:${t.id}`, t.deletedAt || 0]));

  const applyTombstones = (type, records) =>
    records.filter((rec) => {
      const deletedAt = tombByKey.get(`${type}:${rec.id}`);
      // 删除时间不早于记录更新时间才算删掉；删除后又被编辑过的记录保留
      return deletedAt === undefined || deletedAt < stampOf(rec);
    });

  // 'book' 墓碑=彻底删除；'uncloud' 墓碑=从云端移除（各端保留本地副本，只是不再同步）
  const books = applyTombstones('uncloud', applyTombstones('book', mergeRecords(local.books, remote.books)));
  // 阅读时长取各端最大值，避免后写入的设备把累计时长冲小
  const readSecById = {};
  for (const b of [...(local.books || []), ...(remote.books || [])]) {
    if (b && b.id) readSecById[b.id] = Math.max(readSecById[b.id] || 0, b.readSeconds || 0);
  }
  for (const b of books) if (readSecById[b.id]) b.readSeconds = readSecById[b.id];
  // 每日阅读时长同样按天取最大值合并
  const days = {};
  for (const src of [local.stats, remote.stats]) {
    for (const [day, sec] of Object.entries((src && src.days) || {})) {
      days[day] = Math.max(days[day] || 0, sec || 0);
    }
  }
  const stats = Object.keys(days).length ? { days } : null;
  const aliveBookIds = new Set(books.map((b) => b.id));
  // 已删书籍的书签/划线一并清掉，避免孤儿记录
  const bookmarks = applyTombstones('bookmark', mergeRecords(local.bookmarks, remote.bookmarks))
    .filter((b) => aliveBookIds.has(b.bookId));
  const highlights = applyTombstones('highlight', mergeRecords(local.highlights, remote.highlights))
    .filter((h) => aliveBookIds.has(h.bookId));

  let settings = null;
  const ls = local.settings;
  const rs = remote.settings;
  if (ls && rs) settings = (ls.updatedAt || 0) >= (rs.updatedAt || 0) ? ls : rs;
  else settings = ls || rs || null;

  return {
    version: LIBRARY_VERSION,
    updatedAt: now,
    books,
    bookmarks,
    highlights,
    settings,
    stats,
    tombstones,
  };
}

// 记录一次删除（返回新的墓碑列表）
export function addTombstone(tombstones, type, id, deletedAt = Date.now()) {
  const rest = (tombstones || []).filter((t) => !(t.type === type && t.id === id));
  return [...rest, { type, id, deletedAt }];
}

export function normalizeBaseUrl(url) {
  let u = String(url || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  if (!u.endsWith('/')) u += '/';
  return u;
}

export function basicAuthHeader(username, password) {
  const raw = `${username || ''}:${password || ''}`;
  // 兼容非 ASCII 账号/密码
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return 'Basic ' + btoa(bin);
}

export function bookContentPath(book) {
  return book.format === 'pdf' ? `books/${book.id}.pdf.b64` : `books/${book.id}.json`;
}
