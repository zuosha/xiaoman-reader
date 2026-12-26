// WebDAV 同步纯逻辑自测：node scripts/test-sync.mjs
import assert from 'node:assert';
import {
  emptyLibrary, serializeLibrary, parseLibrary, mergeLibraries,
  addTombstone, normalizeBaseUrl, basicAuthHeader, bookContentPath,
} from '../src/sync-core.js';

const now = 1_800_000_000_000;

// 索引序列化往返
const lib = { ...emptyLibrary(), books: [{ id: 'b1', title: '书', updatedAt: 10 }] };
assert.equal(parseLibrary(serializeLibrary(lib)).books[0].id, 'b1');
assert.deepEqual(parseLibrary(''), emptyLibrary());

// 最后写入者胜：进度以 updatedAt 新的为准
const local = { ...emptyLibrary(), books: [{ id: 'b1', title: '书', updatedAt: 200, progress: { percent: 0.5 } }] };
const remote = { ...emptyLibrary(), books: [{ id: 'b1', title: '书', updatedAt: 100, progress: { percent: 0.2 } }] };
assert.equal(mergeLibraries(local, remote, now).books[0].progress.percent, 0.5);
assert.equal(mergeLibraries(remote, local, now).books[0].progress.percent, 0.5);

// 两端各有一本书，合并后都有
const a = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: 1 }] };
const b = { ...emptyLibrary(), books: [{ id: 'b2', updatedAt: 1 }] };
assert.equal(mergeLibraries(a, b, now).books.length, 2);

// 墓碑：删除后另一端的旧记录不能复活，孤儿书签/划线一并清除
const deleted = {
  ...emptyLibrary(),
  tombstones: addTombstone([], 'book', 'b1', now - 1000),
};
const stale = {
  ...emptyLibrary(),
  books: [{ id: 'b1', updatedAt: now - 2000 }],
  bookmarks: [{ id: 'm1', bookId: 'b1', updatedAt: now - 2000 }],
  highlights: [{ id: 'h1', bookId: 'b1', updatedAt: now - 2000 }],
};
const mergedDel = mergeLibraries(deleted, stale, now);
assert.equal(mergedDel.books.length, 0);
assert.equal(mergedDel.bookmarks.length, 0);
assert.equal(mergedDel.highlights.length, 0);
assert.equal(mergedDel.tombstones.length, 1);

// 删除后又被编辑（updatedAt 更新）则保留
const revived = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: now - 500 }] };
assert.equal(mergeLibraries(deleted, revived, now).books.length, 1);

// 单条划线墓碑
const hlDel = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: 1 }], tombstones: addTombstone([], 'highlight', 'h1', now - 1000) };
const hlAlive = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: 1 }], highlights: [{ id: 'h1', bookId: 'b1', createdAt: now - 2000 }] };
assert.equal(mergeLibraries(hlDel, hlAlive, now).highlights.length, 0);

// uncloud 墓碑：从云端移除后索引里不再有这本书；重新上传（updatedAt 更新）则恢复
const unclouded = { ...emptyLibrary(), tombstones: addTombstone([], 'uncloud', 'b1', now - 1000) };
const cloudBook = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: now - 2000 }] };
assert.equal(mergeLibraries(unclouded, cloudBook, now).books.length, 0);
const reuploaded = { ...emptyLibrary(), books: [{ id: 'b1', updatedAt: now - 500 }] };
assert.equal(mergeLibraries(unclouded, reuploaded, now).books.length, 1);

// 设置合并取新
const s1 = { ...emptyLibrary(), settings: { value: { fontSize: 20 }, updatedAt: 10 } };
const s2 = { ...emptyLibrary(), settings: { value: { fontSize: 16 }, updatedAt: 20 } };
assert.equal(mergeLibraries(s1, s2, now).settings.value.fontSize, 16);

// 工具函数
assert.equal(normalizeBaseUrl('dav.jianguoyun.com/dav'), 'https://dav.jianguoyun.com/dav/');
assert.equal(normalizeBaseUrl('https://dav.jianguoyun.com/dav/'), 'https://dav.jianguoyun.com/dav/');
assert.equal(basicAuthHeader('user', 'pass'), 'Basic ' + Buffer.from('user:pass').toString('base64'));
assert.equal(bookContentPath({ id: 'x', format: 'pdf' }), 'books/x.pdf.b64');
assert.equal(bookContentPath({ id: 'x', format: 'epub' }), 'books/x.json');

console.log('sync-core 自测全部通过');
