// txt / epub 解析。pdf 由 pdfjs-dist 在阅读器里直接渲染。
import JSZip from 'jszip';

export function decodeText(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

const CHAPTER_RE =
  /^\s*(第[0-9零一二三四五六七八九十百千万两]+[章回节卷篇部集][^\n]{0,40}|Chapter\s+\d+[^\n]{0,40}|序章|楔子|引子|尾声|后记|番外[^\n]{0,30})\s*$/i;

// 把 txt 全文拆成章节：[{title, text}]，text 为段落以 \n 分隔
export function splitTxtChapters(raw) {
  const text = raw.replace(/\r\n?/g, '\n').replace(/ /g, ' ');
  const lines = text.split('\n');
  const chapters = [];
  let current = null;
  const push = () => {
    if (current && current.body.join('').trim()) {
      chapters.push({ title: current.title, text: cleanParagraphs(current.body) });
    }
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && trimmed.length <= 50 && CHAPTER_RE.test(trimmed)) {
      push();
      current = { title: trimmed, body: [] };
    } else {
      if (!current) current = { title: '正文', body: [] };
      current.body.push(line);
    }
  }
  push();
  if (chapters.length <= 1) {
    // 没识别出章节标题时按字数切块
    const body = chapters.length ? chapters[0].text : cleanParagraphs(lines);
    const paras = body.split('\n');
    const chunked = [];
    let buf = [];
    let len = 0;
    for (const p of paras) {
      buf.push(p);
      len += p.length;
      if (len >= 6000) {
        chunked.push({ title: `第 ${chunked.length + 1} 部分`, text: buf.join('\n') });
        buf = [];
        len = 0;
      }
    }
    if (buf.join('').trim()) chunked.push({ title: `第 ${chunked.length + 1} 部分`, text: buf.join('\n') });
    return chunked.length ? chunked : [{ title: '正文', text: body }];
  }
  return chapters;
}

function cleanParagraphs(lines) {
  return lines
    .map((l) => l.replace(/^[ 　\t]+/, '').trimEnd())
    .filter((l) => l.trim().length > 0)
    .join('\n');
}

export async function parseTxt(file) {
  const buffer = await file.arrayBuffer();
  const chapters = splitTxtChapters(decodeText(buffer));
  return {
    title: file.name.replace(/\.txt$/i, ''),
    author: '',
    format: 'txt',
    cover: null,
    chapters,
  };
}

// ---------- EPUB ----------
function xmlDoc(str) {
  return new DOMParser().parseFromString(str, 'application/xml');
}
function tagText(doc, names) {
  for (const name of names) {
    const els = doc.getElementsByTagName(name);
    if (els.length && els[0].textContent.trim()) return els[0].textContent.trim();
  }
  return '';
}
function resolvePath(baseDir, href) {
  const clean = decodeURIComponent(href.split('#')[0]);
  const parts = (baseDir ? baseDir.split('/') : []).concat(clean.split('/'));
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}
function htmlToParagraphs(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,nav').forEach((n) => n.remove());
  const blocks = doc.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,div');
  const paras = [];
  const seen = new Set();
  blocks.forEach((el) => {
    // 只取叶子块，避免 div 套 p 重复
    if (el.querySelector('p,h1,h2,h3,h4,h5,h6,li,blockquote')) return;
    const t = el.textContent.replace(/\s+/g, ' ').trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      paras.push(t);
    }
  });
  if (!paras.length) {
    const t = (doc.body ? doc.body.textContent : '').replace(/[ \t]+/g, ' ').trim();
    if (t) paras.push(...t.split(/\n+/).map((s) => s.trim()).filter(Boolean));
  }
  return paras;
}

export async function parseEpub(file) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) throw new Error('不是有效的 EPUB 文件');
  const container = xmlDoc(await containerFile.async('string'));
  const rootfile = container.getElementsByTagName('rootfile')[0];
  const opfPath = rootfile && rootfile.getAttribute('full-path');
  if (!opfPath || !zip.file(opfPath)) throw new Error('EPUB 缺少 OPF 文件');
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
  const opf = xmlDoc(await zip.file(opfPath).async('string'));

  const title = tagText(opf, ['dc:title', 'title']) || file.name.replace(/\.epub$/i, '');
  const author = tagText(opf, ['dc:creator', 'creator']);

  const manifest = {};
  Array.from(opf.getElementsByTagName('item')).forEach((item) => {
    manifest[item.getAttribute('id')] = {
      href: item.getAttribute('href') || '',
      mediaType: item.getAttribute('media-type') || '',
      properties: item.getAttribute('properties') || '',
    };
  });

  // 目录标题：优先 nav，其次 ncx
  const tocTitles = {};
  const navItem = Object.values(manifest).find((m) => m.properties.includes('nav'));
  if (navItem) {
    const navPath = resolvePath(opfDir, navItem.href);
    const navFile = zip.file(navPath);
    if (navFile) {
      const navDoc = new DOMParser().parseFromString(await navFile.async('string'), 'text/html');
      navDoc.querySelectorAll('a[href]').forEach((a) => {
        const p = resolvePath(navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '', a.getAttribute('href'));
        const t = a.textContent.replace(/\s+/g, ' ').trim();
        if (t && !tocTitles[p]) tocTitles[p] = t;
      });
    }
  }
  const ncxItem = Object.values(manifest).find((m) => m.mediaType.includes('ncx'));
  if (ncxItem && !Object.keys(tocTitles).length) {
    const ncxPath = resolvePath(opfDir, ncxItem.href);
    const ncxFile = zip.file(ncxPath);
    if (ncxFile) {
      const ncx = xmlDoc(await ncxFile.async('string'));
      Array.from(ncx.getElementsByTagName('navPoint')).forEach((np) => {
        const label = np.getElementsByTagName('text')[0];
        const content = np.getElementsByTagName('content')[0];
        if (label && content) {
          const p = resolvePath(ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '', content.getAttribute('src') || '');
          const t = label.textContent.trim();
          if (t && !tocTitles[p]) tocTitles[p] = t;
        }
      });
    }
  }

  // 封面
  let cover = null;
  let coverItem = Object.values(manifest).find((m) => m.properties.includes('cover-image'));
  if (!coverItem) {
    const meta = Array.from(opf.getElementsByTagName('meta')).find((m) => m.getAttribute('name') === 'cover');
    if (meta) coverItem = manifest[meta.getAttribute('content')];
  }
  if (coverItem) {
    const coverFile = zip.file(resolvePath(opfDir, coverItem.href));
    if (coverFile) {
      const base64 = await coverFile.async('base64');
      cover = `data:${coverItem.mediaType || 'image/jpeg'};base64,${base64}`;
    }
  }

  const spine = Array.from(opf.getElementsByTagName('itemref'))
    .map((ref) => manifest[ref.getAttribute('idref')])
    .filter((m) => m && /html|xml/.test(m.mediaType));
  const chapters = [];
  for (const item of spine) {
    const path = resolvePath(opfDir, item.href);
    const f = zip.file(path);
    if (!f) continue;
    const paras = htmlToParagraphs(await f.async('string'));
    if (!paras.join('').trim()) continue;
    const heading = paras[0] && paras[0].length <= 60 ? paras[0] : '';
    chapters.push({
      title: tocTitles[path] || heading || `第 ${chapters.length + 1} 章`,
      text: paras.join('\n'),
    });
  }
  if (!chapters.length) throw new Error('EPUB 中没有可读的正文');
  return { title, author, format: 'epub', cover, chapters };
}
