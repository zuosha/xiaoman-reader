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
// 提取一个块级元素的纯文本，同时记录内部链接（脚注标注等）和锚点 id 的字符偏移，
// 偏移以归一化空白后的文本为准，和最终存入章节的文本一致
function extractBlock(el) {
  let text = '';
  const links = [];
  const anchors = {};
  const addText = (raw) => {
    let s = String(raw).replace(/\s+/g, ' ');
    if (!text) s = s.replace(/^ /, '');
    else if (text.endsWith(' ') && s.startsWith(' ')) s = s.slice(1);
    text += s;
  };
  const walk = (node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) { addText(child.nodeValue); return; }
      if (child.nodeType !== 1) return;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') { addText(' '); return; }
      if (child.id && !(child.id in anchors)) anchors[child.id] = text.length;
      const href = tag === 'a' ? (child.getAttribute('href') || '').trim() : '';
      const start = text.length;
      walk(child);
      // 只保留书内链接（脚注/尾注/交叉引用），外链不处理
      if (href && !/^(https?:|mailto:)/i.test(href) && text.length > start) {
        links.push({ start, end: text.length, href });
      }
    });
  };
  if (el.id) anchors[el.id] = 0;
  // 脚注容器常是带 id 的 div/aside 包着 p，锚点记到这一段开头
  let anc = el.parentElement;
  while (anc && anc.tagName.toLowerCase() !== 'body') {
    if (anc.id && !(anc.id in anchors)) anchors[anc.id] = 0;
    anc = anc.parentElement;
  }
  walk(el);
  const trimmed = text.replace(/ +$/, '');
  return {
    text: trimmed,
    links: links
      .filter((l) => l.start < trimmed.length)
      .map((l) => ({ ...l, end: Math.min(l.end, trimmed.length) })),
    anchors,
  };
}

function htmlToParagraphs(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,nav').forEach((n) => n.remove());
  const blocks = doc.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,div,aside,figure');
  const paras = [];
  const seenImgs = new Set();
  const pushImg = (img) => {
    if (seenImgs.has(img)) return;
    seenImgs.add(img);
    const src = img.getAttribute('src') || img.getAttribute('xlink:href') || img.getAttribute('href') || '';
    if (src) paras.push({ text: `[[IMG:${src}]]`, links: [], anchors: {}, imageSrc: src });
  };
  blocks.forEach((el) => {
    const hasInnerBlock = el.querySelector('p,h1,h2,h3,h4,h5,h6,li,blockquote');
    if (hasInnerBlock) {
      // 容器块（figure/div 包着图片+图注等）：图片不能丢，文字交给内层块
      el.querySelectorAll('img,image').forEach(pushImg);
      return;
    }
    el.querySelectorAll('img,image').forEach(pushImg);
    const p = extractBlock(el);
    if (p.text) {
      // 小标题（h2-h6）打标记，阅读时凸显；h1 多为章标题不标记
      if (/^H[2-6]$/.test(el.tagName)) p.text = `[[H]]${p.text}`;
      paras.push(p);
    }
  });
  // 兜底：不在任何块里的图片（如 body 直接放 img/svg）
  doc.querySelectorAll('img,image').forEach(pushImg);
  if (!paras.length) {
    const t = (doc.body ? doc.body.textContent : '').replace(/[ \t]+/g, ' ').trim();
    if (t) {
      t.split(/\n+/).map((s) => s.trim()).filter(Boolean)
        .forEach((text) => paras.push({ text, links: [], anchors: {} }));
    }
  }
  return paras;
}

async function shrinkImageDataUrl(dataUrl) {
  // 大图缩到最宽 1400px 再存：20MB epub 多为图片，缩小后导入/同步都不易爆内存
  try {
    if (dataUrl.length < 600 * 1024 || typeof createImageBitmap !== 'function') return dataUrl;
    const blob = await (await fetch(dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 1400 / bmp.width);
    if (scale >= 1 && dataUrl.length < 2 * 1024 * 1024) return dataUrl;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch { return dataUrl; }
}

export async function parseEpub(file, onProgress) {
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
  const pathToChapter = {};
  let spineDone = 0;
  for (const item of spine) {
    spineDone++;
    if (onProgress) onProgress(spineDone, spine.length);
    if (spineDone % 4 === 0) await new Promise((r) => setTimeout(r, 0)); // 大 epub 解析让出主线程，防卡死闪退
    const path = resolvePath(opfDir, item.href);
    const f = zip.file(path);
    if (!f) continue;
    let paras = htmlToParagraphs(await f.async('string'));
    if (!paras.some((p) => p.text.trim())) continue;
    // 图片：从 zip 取出转 data URL 存进章节，正文里留 [[IMG:id]] 标记段
    const chapterDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const images = [];
    const imageIds = {};
    const resolvedParas = [];
    for (const p of paras) {
      if (!p.imageSrc) { resolvedParas.push(p); continue; }
      const src = p.imageSrc;
      let dataUrl = null;
      if (src.startsWith('data:')) {
        dataUrl = src;
      } else if (!/^https?:/i.test(src)) {
        const imgPath = resolvePath(chapterDir, src);
        if (imageIds[imgPath]) {
          resolvedParas.push({ ...p, text: `[[IMG:${imageIds[imgPath]}]]` });
          continue;
        }
        const imgFile = zip.file(imgPath);
        if (imgFile) {
          const base64 = await imgFile.async('base64');
          if (base64.length < 8 * 1024 * 1024) {
            const ext = imgPath.split('.').pop().toLowerCase();
            const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }[ext] || 'image/jpeg';
            dataUrl = await shrinkImageDataUrl(`data:${mime};base64,${base64}`);
            imageIds[imgPath] = `img${images.length}`;
          }
        }
      }
      if (dataUrl) {
        const id = src.startsWith('data:') ? `img${images.length}` : imageIds[resolvePath(chapterDir, src)];
        images.push({ id, data: dataUrl });
        resolvedParas.push({ ...p, text: `[[IMG:${id}]]` });
      }
      // 取不到的图片段直接丢弃，不留标记
    }
    paras = resolvedParas;
    const heading = paras[0] && paras[0].text.length <= 60 ? paras[0].text : '';
    const chapterTitle = tocTitles[path] || heading || `第 ${chapters.length + 1} 章`;
    // 正文第一段就是章节标题时去掉，避免标题出现两次（阅读器会单独渲染标题）；
    // 标题段上的锚点保留到下一段开头，书内链接仍能跳到本章
    if (paras.length > 1 && paras[0].text === chapterTitle) {
      const dropped = paras.shift();
      for (const id of Object.keys(dropped.anchors)) {
        if (!(id in paras[0].anchors)) paras[0].anchors[id] = 0;
      }
    }
    // 段落偏移换算成章节文本偏移（段落以 \n 连接）
    const anchors = {};
    const rawLinks = [];
    let offset = 0;
    for (const p of paras) {
      for (const [id, at] of Object.entries(p.anchors)) {
        if (!(id in anchors)) anchors[id] = offset + at;
      }
      for (const l of p.links) rawLinks.push({ start: offset + l.start, end: offset + l.end, href: l.href });
      offset += p.text.length + 1;
    }
    if (!(path in pathToChapter)) pathToChapter[path] = chapters.length;
    chapters.push({
      title: chapterTitle,
      text: paras.map((p) => p.text).join('\n'),
      ...(images.length ? { images } : {}),
      path,
      anchors,
      rawLinks,
    });
  }
  if (!chapters.length) throw new Error('EPUB 中没有可读的正文');
  // 把链接 href 解析成 { targetChapter, targetOffset }，解析不到的丢弃
  for (const [idx, chapter] of chapters.entries()) {
    const dir = chapter.path.includes('/') ? chapter.path.slice(0, chapter.path.lastIndexOf('/')) : '';
    const links = [];
    for (const l of chapter.rawLinks) {
      const [filePart, fragRaw] = l.href.split('#');
      let targetChapter = idx;
      if (filePart) {
        const targetPath = resolvePath(dir, filePart);
        if (!(targetPath in pathToChapter)) continue;
        targetChapter = pathToChapter[targetPath];
      }
      let targetOffset = 0;
      if (fragRaw) {
        let frag = fragRaw;
        try { frag = decodeURIComponent(fragRaw); } catch { /* 用原样 */ }
        const anchors = chapters[targetChapter].anchors;
        if (frag in anchors) targetOffset = anchors[frag];
        else if (fragRaw in anchors) targetOffset = anchors[fragRaw];
        else continue;
      }
      links.push({ start: l.start, end: l.end, targetChapter, targetOffset });
    }
    if (links.length) chapter.links = links;
  }
  for (const chapter of chapters) {
    delete chapter.path;
    delete chapter.anchors;
    delete chapter.rawLinks;
  }
  return { title, author, format: 'epub', cover, chapters };
}
