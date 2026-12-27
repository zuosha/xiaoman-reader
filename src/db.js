// IndexedDB 本地存储：书籍、章节、原文件(PDF)、书签、划线、设置全部存本地，无服务器。
const DB_NAME = 'xiaoman-reader';
const DB_VERSION = 1;
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chapters')) {
          const s = db.createObjectStore('chapters', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('bookmarks')) {
          const s = db.createObjectStore('bookmarks', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('highlights')) {
          const s = db.createObjectStore('highlights', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

const put = (store, value) => tx(store, 'readwrite', (s) => s.put(value));
const get = (store, key) => tx(store, 'readonly', (s) => s.get(key));
const del = (store, key) => tx(store, 'readwrite', (s) => s.delete(key));
const getAll = (store) => tx(store, 'readonly', (s) => s.getAll());

function getAllByBook(store, bookId) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const req = db.transaction(store, 'readonly').objectStore(store).index('bookId').getAll(bookId);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      })
  );
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);

export const DB = {
  listBooks: () => getAll('books'),
  getBook: (id) => get('books', id),
  putBook: (book) => put('books', book),
  async deleteBook(id) {
    // 单事务按索引游标删除，不把整本书章节读进内存（大书删除不再卡/闪退）
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const t = db.transaction(['chapters', 'bookmarks', 'highlights', 'files', 'books'], 'readwrite');
      for (const store of ['chapters', 'bookmarks', 'highlights']) {
        const req = t.objectStore(store).index('bookId').openKeyCursor(IDBKeyRange.only(id));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            t.objectStore(store).delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      }
      t.objectStore('files').delete(id);
      t.objectStore('books').delete(id);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },
  async putChapters(chapters, onProgress) {
    // 分批事务写入并让出主线程：大书（图片多）一次写完会卡死/闪退
    const db = await openDB();
    for (let i = 0; i < chapters.length; i += 64) {
      const chunk = chapters.slice(i, i + 64);
      await new Promise((resolve, reject) => {
        const t = db.transaction('chapters', 'readwrite');
        const store = t.objectStore('chapters');
        for (const c of chunk) store.put(c);
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
      if (onProgress) onProgress(Math.min(chapters.length, i + 64), chapters.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  },
  // 逐章游标遍历：大书上传时不把整本章节读进内存（20MB epub 整本读入会闪退）
  async eachChapter(bookId, fn) {
    const db = await openDB();
    const rows = await new Promise((resolve, reject) => {
      const out = [];
      const req = db.transaction('chapters', 'readonly').objectStore('chapters')
        .index('bookId').openCursor(IDBKeyRange.only(bookId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) { out.push(cursor.primaryKey); cursor.continue(); }
        else resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
    rows.sort((a, b) => Number(String(a).split(':').pop()) - Number(String(b).split(':').pop()));
    for (const key of rows) {
      const chapter = await get('chapters', key);
      if (chapter) await fn(chapter);
    }
  },
  async deleteChapters(bookId) {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const t = db.transaction('chapters', 'readwrite');
      const req = t.objectStore('chapters').index('bookId').openKeyCursor(IDBKeyRange.only(bookId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) { t.objectStore('chapters').delete(cursor.primaryKey); cursor.continue(); }
      };
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },
  listChapters: async (bookId) => {
    const list = await getAllByBook('chapters', bookId);
    return list.sort((a, b) => a.idx - b.idx);
  },
  getChapter: (bookId, idx) => get('chapters', `${bookId}:${idx}`),
  putFile: (id, data) => put('files', { id, data }),
  getFile: async (id) => {
    const row = await get('files', id);
    return row ? row.data : null;
  },
  listBookmarks: async (bookId) => {
    const list = await getAllByBook('bookmarks', bookId);
    return list.sort((a, b) => a.createdAt - b.createdAt);
  },
  putBookmark: (b) => put('bookmarks', b),
  deleteBookmark: (id) => del('bookmarks', id),
  listHighlights: async (bookId) => {
    const list = await getAllByBook('highlights', bookId);
    return list.sort((a, b) => a.chapter - b.chapter || a.start - b.start);
  },
  putHighlight: (h) => put('highlights', h),
  deleteHighlight: (id) => del('highlights', id),
  listAllBookmarks: () => getAll('bookmarks'),
  listAllHighlights: () => getAll('highlights'),
  async getKV(key) {
    const row = await get('settings', key);
    return row ? row.value : null;
  },
  putKV: (key, value) => put('settings', { key, value }),
  async getSettings() {
    const row = await get('settings', 'reader');
    return row ? row.value : null;
  },
  putSettings: (value) => put('settings', { key: 'reader', value }),
};
