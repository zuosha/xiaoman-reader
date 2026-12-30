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
  /^\s*(第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章回节卷篇部集幕][^\n]{0,48}|卷[0-9零一二三四五六七八九十百]+[^\n]{0,40}|Chapter\s+\d+[^\n]{0,40}|序章|楔子|引子|尾声|后记|番外[^\n]{0,30})\s*$/i;
export function isChapterTitleLine(t) {
  const s = String(t || '').trim();
  return s.length >= 2 && s.length <= 60 && CHAPTER_RE.test(s);
}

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
    if (isChapterTitleLine(trimmed)) {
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
  const clean = decodeURIComponent(href.split('#')[0].split('?')[0]);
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
  const blocks = doc.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,div,aside,figure,figcaption');
  const paras = [];
  const seenImgs = new Set();
  const pushImg = (img) => {
    if (seenImgs.has(img)) return;
    seenImgs.add(img);
    const srcset = (img.getAttribute('srcset') || '').split(',')[0].trim().split(/\s+/)[0];
    const styleBg = (img.getAttribute('style') || '').match(/url\(['"]?([^'")]+)['"]?\)/);
    const src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data')
      || img.getAttribute('poster') || srcset
      || img.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
      || img.getAttribute('xlink:href') || img.getAttribute('href')
      || (styleBg ? styleBg[1] : '') || '';
    if (src) paras.push({ text: `[[IMG:${src}]]`, links: [], anchors: {}, imageSrc: src });
  };
  blocks.forEach((el) => {
    const hasInnerBlock = el.querySelector('p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption');
    if (hasInnerBlock) {
      // 容器块（figure/div 包着图片+图注等）：图片不能丢，文字交给内层块
      el.querySelectorAll('img,image,object,embed,input[type=image],video[poster],[style*="background"]').forEach(pushImg);
      return;
    }
    el.querySelectorAll('img,image,object,embed,input[type=image],video[poster],[style*="background"]').forEach(pushImg);
    // 目录页：一块里塞了很多链接（每章一个 a），逐个链接拆成一段，保留跳转
    const linkEls = Array.from(el.querySelectorAll('a[href]'))
      .filter((a) => a.textContent.trim() && !/^(https?:|mailto:)/i.test(a.getAttribute('href') || ''));
    if (linkEls.length >= 3) {
      linkEls.forEach((a) => {
        const t = a.textContent.replace(/\s+/g, ' ').trim();
        paras.push({ text: t, links: [{ start: 0, end: t.length, href: a.getAttribute('href') }], anchors: a.id ? { [a.id]: 0 } : {} });
      });
      return;
    }
    const p = extractBlock(el);
    if (p.text) {
      // 小标题（h2-h6）打标记，阅读时凸显；h1 多为章标题不标记；图注单独标记不凸显
      const isCap = p.text.length <= 60 && !/[。！？]/.test(p.text)
        && (el.tagName === 'FIGCAPTION' || /^(图|表|Figure|Fig\.|Table)\s*[0-9一二三四五六七八九十]+(?:[-—–.][0-9]+)?(?=[\s:：、]|$)/.test(p.text));
      if (isCap) { p.text = `[[CAP]]${p.text}`; (p.links||[]).forEach(l=>{l.start+=7;l.end+=7;}); }
      else if (/^H[2-6]$/.test(el.tagName)) { p.text = `[[H]]${p.text}`; (p.links||[]).forEach(l=>{l.start+=5;l.end+=5;}); }
      paras.push(p);
    }
  });
  // 兜底：不在任何块里的图片（如 body 直接放 img/svg）
  doc.querySelectorAll('img,image,object,embed,input[type=image],video[poster],[style*="background"]').forEach(pushImg);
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
    if (dataUrl.length < 3 * 1024 * 1024 || typeof createImageBitmap !== 'function') return dataUrl;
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

async function blobToDataUrl(blob) {
  if (typeof FileReader !== 'function') {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
    return `data:${blob.type || 'application/octet-stream'};base64,${btoa(bin)}`;
  }
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

export async function parseEpub(file, onProgress) {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  // zip 内文件名可能带 URL 编码或大小写差异，建一张归一化索引兜底查找
  const zipIndex = {};
  Object.keys(zip.files).forEach((name) => {
    zipIndex[name] = name;
    try { zipIndex[decodeURIComponent(name)] = name; } catch { /* ignore */ }
    zipIndex[name.toLowerCase()] = name;
  });
  const zipFile = (path) => {
    const direct = zip.file(path)
      || zip.file(zipIndex[path] || '')
      || zip.file(zipIndex[String(path).toLowerCase()] || '');
    if (direct) return direct;
    // 路径对不上时按文件名兜底找（有些 epub 图片引用路径和实际存放不一致）
    const base = String(path).split('/').pop().toLowerCase();
    const hit = Object.keys(zipIndex).find((k) => k.split('/').pop() === base);
    return hit ? zip.file(zipIndex[hit]) : null;
  };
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

  // 目录标题：优先 nav，其次 ncx；同时保留带锚点的有序目录条目，
  // 多章塞在同一个 spine 文件里时靠锚点拆章（否则目录只认到文件级）
  const tocTitles = {};
  const tocEntries = [];
  const navItem = Object.values(manifest).find((m) => m.properties.includes('nav'));
  if (navItem) {
    const navPath = resolvePath(opfDir, navItem.href);
    const navFile = zip.file(navPath);
    if (navFile) {
      const navDoc = new DOMParser().parseFromString(await navFile.async('string'), 'text/html');
      navDoc.querySelectorAll('a[href]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const p = resolvePath(navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/')) : '', href);
        const t = a.textContent.replace(/\s+/g, ' ').trim();
        if (t && !tocTitles[p]) tocTitles[p] = t;
        if (t) tocEntries.push({ title: t, path: p, anchor: href.includes('#') ? decodeURIComponent(href.split('#')[1]) : '' });
      });
    }
  }
  const ncxItem = Object.values(manifest).find((m) => m.mediaType.includes('ncx'));
  if (ncxItem && !tocEntries.length) {
    const ncxPath = resolvePath(opfDir, ncxItem.href);
    const ncxFile = zip.file(ncxPath);
    if (ncxFile) {
      const ncx = xmlDoc(await ncxFile.async('string'));
      Array.from(ncx.getElementsByTagName('navPoint')).forEach((np) => {
        const label = np.getElementsByTagName('text')[0];
        const content = np.getElementsByTagName('content')[0];
        if (label && content) {
          const src = content.getAttribute('src') || '';
          const p = resolvePath(ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/')) : '', src);
          const t = label.textContent.trim();
          if (t && !tocTitles[p]) tocTitles[p] = t;
          if (t) tocEntries.push({ title: t, path: p, anchor: src.includes('#') ? decodeURIComponent(src.split('#')[1]) : '' });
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
    const coverFile = zipFile(resolvePath(opfDir, coverItem.href));
    if (coverFile) {
      cover = await blobToDataUrl(await coverFile.async('blob'));
    }
  }

  const spine = Array.from(opf.getElementsByTagName('itemref'))
    .map((ref) => ({ ...manifest[ref.getAttribute('idref')], linear: ref.getAttribute('linear') }))
    .filter((m) => m && /html|xml/.test(m.mediaType)
      && m.linear !== 'no' // 总目录等非线性页不进正文
      && !m.properties.includes('nav')); // 目录文件本身不进正文
  const chapters = [];
  const pathToChapter = {};
  const imageCache = {};
  let spineDone = 0;
  let lastYield = Date.now();
  for (const item of spine) {
    spineDone++;
    if (onProgress) onProgress(spineDone, spine.length);
    if (Date.now() - lastYield > 60) { lastYield = Date.now(); await new Promise((r) => setTimeout(r, 0)); }
    const path = resolvePath(opfDir, item.href);
    const f = zipFile(path);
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
        const imgFile = zipFile(imgPath);
        if (imgFile) {
          if (imageCache[imgPath]) {
            dataUrl = imageCache[imgPath];
          } else {
            const blob = await imgFile.async('blob');
            const ext = imgPath.split('.').pop().toLowerCase();
            const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' }[ext] || 'image/jpeg';
            dataUrl = await shrinkImageDataUrl(await blobToDataUrl(new Blob([blob], { type: mime })));
            imageCache[imgPath] = dataUrl;
          }
          imageIds[imgPath] = `img${images.length}`;
        }
      }
      if (dataUrl) {
        const id = src.startsWith('data:') ? `img${images.length}` : imageIds[resolvePath(chapterDir, src)];
        images.push({ id, data: dataUrl });
        resolvedParas.push({ ...p, text: `[[IMG:${id}]]` });
      } else if (!/^https?:/i.test(src)) {
        // 取不到也留个占位标记，阅读时显示 [图片]，方便定位是哪张丢了
        resolvedParas.push({ ...p, text: '[[IMG:missing]]' });
      }
    }
    paras = resolvedParas;
    const firstPlain = paras[0] ? paras[0].text.replace(/^\[\[H\]\]/, '') : '';
    const heading = isChapterTitleLine(firstPlain) ? firstPlain : '';
    const chapterTitle = tocTitles[path] || heading || ''; // 不编造章名，没有标题就留空
    // 正文第一段就是章节标题时去掉，避免标题出现两次（阅读器会单独渲染标题）；
    // 标题段上的锚点保留到下一段开头，书内链接仍能跳到本章
    if (paras.length > 1 && (paras[0].text === chapterTitle || paras[0].text === `[[H]]${chapterTitle}`)) {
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
    // 一个 spine 文件里塞了多章（第一篇/第1集/第001章 这类标题在正文里）时按标题拆开，
    // 否则目录只认到文件级、章节标题全埋在正文里
    const parts = [{ title: chapterTitle, paras: [] }];
    const fileToc = tocEntries.filter((e) => e.path === path);
    let tocIdx = 0;
    for (const p of paras) {
      // 目录锚点命中：从这一段起是新的一章
      while (tocIdx < fileToc.length) {
        const entry = fileToc[tocIdx];
        const plain = p.text.replace(/^\[\[(H|CAP)\]\]/, '').trim();
        const hit = (entry.anchor && p.anchors && entry.anchor in p.anchors)
          || (tocIdx > 0 && (plain === entry.title
            || (entry.title.length >= 4 && plain.startsWith(entry.title) && plain.length <= entry.title.length + 12)));
        if (!hit) break;
        tocIdx++;
        if (parts[parts.length - 1].paras.length) parts.push({ title: entry.title, paras: [] });
        else parts[parts.length - 1].title = entry.title;
      }
      const plain = p.text.replace(/^\[\[H\]\]/, '');
      if (p.text.startsWith('[[H]]') && isChapterTitleLine(plain)
          && (parts[parts.length - 1].paras.length || parts.length > 1)) {
        parts.push({ title: plain, paras: [] });
      } else if (p.text.startsWith('[[H]]') && isChapterTitleLine(plain) && !parts[0].paras.length) {
        parts[0].title = plain; // 文件开头就是章标题：用作本章标题，不重复进正文
      } else {
        parts[parts.length - 1].paras.push(p);
      }
    }
    for (const part of parts) {
      // 篇/集这类只有标题、正文在下一章的也保留进目录
      if (!part.paras.some((p) => p.text.trim()) && !isChapterTitleLine(part.title)) continue;
      const partText = part.paras.map((p) => p.text).join('\n');
      const partImages = images.filter((img) => partText.includes(`[[IMG:${img.id}]]`));
      // 锚点/链接偏移按拆分后的本章文本重算
      const partAnchors = {};
      const partRawLinks = [];
      let pOff = 0;
      for (const pp of part.paras) {
        for (const [id, at] of Object.entries(pp.anchors)) {
          if (!(id in partAnchors)) partAnchors[id] = pOff + at;
        }
        for (const l of pp.links) partRawLinks.push({ start: pOff + l.start, end: pOff + l.end, href: l.href });
        pOff += pp.text.length + 1;
      }
      chapters.push({
        title: part.title,
        text: partText,
        ...(partImages.length ? { images: partImages } : {}),
        path,
        anchors: partAnchors,
        rawLinks: partRawLinks,
      });
    }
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
        // 锚点可能在同一文件拆出的后面几章里，逐章找
        const targetPath = chapters[targetChapter].path;
        let found = false;
        for (let ci = targetChapter; ci < chapters.length && chapters[ci].path === targetPath; ci++) {
          const anchors = chapters[ci].anchors;
          if (frag in anchors) { targetChapter = ci; targetOffset = anchors[frag]; found = true; break; }
          if (fragRaw in anchors) { targetChapter = ci; targetOffset = anchors[fragRaw]; found = true; break; }
        }
        if (!found) targetOffset = 0; // 锚点找不到也跳到该章开头，不丢链接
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
  // 封面/扉页被目录条目安上“第 N 章”时改回本名
  for (const ch of chapters) {
    const textLen = (ch.text || '').replace(/\[\[IMG:[^\]]+\]\]/g, '').trim().length;
    if (/^第\s*\d+\s*章$/.test(ch.title || '') && textLen < 40) {
      const firstLine = (ch.text || '').split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('[['));
      ch.title = (ch.images && Object.keys(ch.images).length) ? '封面' : (firstLine || '扉页');
    }
  }
  return { title, author, format: 'epub', cover, chapters };
}

// MOBI / AZW3(KF8)：用 @lingo-reader/mobi-parser（foliate-js 移植）解析，
// 章节 HTML 复用 epub 的段落提取；图片 blob 转 dataURL 存入章节。
export async function parseMobi(file, onProgress) {
  const ext = file.name.split('.').pop().toLowerCase();
  const { initMobiFile, initKf8File } = await import('@lingo-reader/mobi-parser');
  let book;
  try {
    book = ext === 'azw3' ? await initKf8File(file) : await initMobiFile(file);
  } catch (e) {
    // .azw/.mobi 里也可能装 KF8，换一个解析器再试
    book = ext === 'azw3' ? await initMobiFile(file) : await initKf8File(file);
  }
  try {
    const meta = book.getMetadata() || {};
    const title = meta.title || file.name.replace(/\.(mobi|azw3?|prc)$/i, '');
    const author = Array.isArray(meta.author) ? meta.author.join(' ') : (meta.author || '');
    let cover = null;
    try {
      const coverUrl = book.getCoverImage();
      if (coverUrl) cover = await shrinkImageDataUrl(await blobToDataUrl(await (await fetch(coverUrl)).blob()));
    } catch { /* 无封面不影响导入 */ }
    // 目录标题按 spine id 对应；没有目录条目的章节不编造标题
    const titleById = {};
    const walkToc = (items) => (items || []).forEach((it) => {
      try {
        const r = book.resolveHref(it.href);
        if (r && r.id && !(r.id in titleById)) titleById[r.id] = it.label;
      } catch { /* ignore */ }
      walkToc(it.children);
    });
    try { walkToc(book.getToc()); } catch { /* 无目录 */ }
    const spine = book.getSpine() || [];
    const chapters = [];
    for (let i = 0; i < spine.length; i++) {
      if (onProgress) onProgress(i, spine.length);
      const part = book.loadChapter(spine[i].id);
      const html = part && part.html ? part.html : (spine[i].text || '');
      if (!html) continue;
      const paras = htmlToParagraphs(html);
      const images = [];
      const lines = [];
      for (const p of paras) {
        if (p.imageSrc) {
          const src = p.imageSrc;
          if (/^(blob:|data:)/.test(src)) {
            try {
              const dataUrl = src.startsWith('data:') ? src
                : await shrinkImageDataUrl(await blobToDataUrl(await (await fetch(src)).blob()));
              const id = `img${images.length}`;
              images.push({ id, data: dataUrl });
              lines.push(`[[IMG:${id}]]`);
              continue;
            } catch { /* 图片取不到就跳过，不留坏标记 */ }
          }
          continue;
        }
        if (p.text) lines.push(p.text);
      }
      const text = lines.join('\n');
      if (!text.trim()) continue;
      chapters.push({ title: titleById[spine[i].id] || '', text, links: [], ...(images.length ? { images } : {}) });
    }
    if (!chapters.length) throw new Error('没解析出正文，可能是带 DRM 的 Kindle 书');
    return { title, author, format: ext === 'azw3' ? 'azw3' : 'mobi', cover, chapters };
  } finally {
    try { book.destroy(); } catch { /* ignore */ }
  }
}
