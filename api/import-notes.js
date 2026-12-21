// api/import-notes.js
// Standalone Notion "Import Today's Notes" webhook for Gumball's class Noting pages.
// Zero dependencies. CommonJS. Node 20+ (uses global fetch).
//
// Flow (triggered by a Notion /button -> Send webhook):
//   1. Verify the shared secret (Authorization: Bearer <IMPORT_SECRET> or x-import-secret).
//   2. Detect the course (X-Course header, or page id / course code in the JSON body).
//   3. Read the 4 editable containers on that class's Noting page
//      (Scratchpad, Quick Formulas, Questions to Ask, Ideas & Reminders).
//   4. Create a dated row in "Lecture Intake & Notes" linked to the course.
//   5. Only after the row is fully written, reset those 4 containers to their blank starter.
//
// Env vars: NOTION_TOKEN (Notion internal integration secret), IMPORT_SECRET (shared secret).

'use strict';

const crypto = require('crypto');

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const LECTURE_DB_ID = '43ccdb90-5ee6-8191-a216-f017d4e05825';
const TIME_ZONE = 'America/Los_Angeles';
const STARTER_HINT = 'Click any open space below and start typing.';

const COURSES = [
  { code: 'MAT1250', label: 'MAT 1250', notingPageId: '43ccdb905ee6817ebea4e40fea0c88d1', courseRowId: '43ccdb905ee681069d68f87b2f9f22fc' },
  { code: 'MHR3010', label: 'MHR 3010', notingPageId: '43ccdb905ee6812aa5d6e9b1b6cd25de', courseRowId: '43ccdb905ee6818397b2eccca5e59f87' },
  { code: 'IBM3012', label: 'IBM 3012', notingPageId: '43ccdb905ee6819099bbc0d8481c1103', courseRowId: '43ccdb905ee681e7a743c7f445f9afd1' },
  { code: 'PLS2010', label: 'PLS 2010', notingPageId: '43ccdb905ee681d7a5feef790103f933', courseRowId: '43ccdb905ee681f5a726c7a3a6419e6f' },
];

// The only 4 blocks on a Noting page the importer ever reads or resets.
const CONTAINERS = {
  scratchpad: { type: 'callout', label: 'scratchpad' },
  formulas: { type: 'toggle', label: 'quick formulas' },
  questions: { type: 'callout', label: 'questions to ask' },
  ideas: { type: 'callout', label: 'ideas & reminders' },
};
const CONTAINER_KEYS = Object.keys(CONTAINERS);

const SECTION_HEADINGS = {
  scratchpad: 'Scratchpad Notes',
  formulas: 'Formulas, Commands & Snippets',
  questions: 'Questions to Ask',
  ideas: 'Ideas & Reminders',
};

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const normId = (v) => String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');
const normCode = (v) => String(v || '').toUpperCase().replace(/[\s\-_]/g, '');
const dashId = (id) => {
  const n = normId(id);
  return n.length === 32 ? n.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : id;
};

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function getDates(now = new Date()) {
  const isoDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const prettyDate = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
  }).format(now);
  return { isoDate, prettyDate };
}

function headerValue(req, name) {
  const h = req.headers || {};
  const v = h[name] !== undefined ? h[name] : h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

async function readBody(req) {
  let body = req.body;
  if (body === undefined || body === null) {
    if (typeof req[Symbol.asyncIterator] === 'function') {
      const chunks = [];
      for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
      body = Buffer.concat(chunks).toString('utf8');
    } else {
      body = '';
    }
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    const s = body.trim();
    if (!s) return {};
    try { return JSON.parse(s); } catch (_) {
      // Maybe form-encoded.
      const params = new URLSearchParams(s);
      const obj = {};
      for (const [k, v] of params.entries()) obj[k] = v;
      return obj;
    }
  }
  return body;
}

function send(res, status, payload) {
  res.statusCode = status;
  if (typeof res.setHeader === 'function') res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

// ---------------------------------------------------------------------------
// Auth + course detection
// ---------------------------------------------------------------------------

function checkAuth(req, secret) {
  const candidates = [];
  const auth = headerValue(req, 'authorization');
  if (auth) {
    const a = String(auth).trim();
    const m = /^Bearer\s+(.+)$/i.exec(a);
    if (m) candidates.push(m[1].trim());
    else candidates.push(a); // tolerate a bare secret in Authorization
  }
  const x = headerValue(req, 'x-import-secret');
  if (x) candidates.push(String(x).trim());
  return candidates.some((c) => c && safeEqual(c, secret));
}

function matchCourse(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const code = normCode(s);
  for (const c of COURSES) if (c.code === code) return c;
  const id = normId(s);
  if (id.length === 32) {
    for (const c of COURSES) if (c.notingPageId === id) return c;
  }
  // Also accept a Notion URL containing the page id.
  for (const c of COURSES) if (id.length > 32 && id.includes(c.notingPageId)) return c;
  return null;
}

function detectCourse(req, body) {
  const fromHeader = matchCourse(headerValue(req, 'x-course'));
  if (fromHeader) return fromHeader;
  const b = body && typeof body === 'object' ? body : {};
  const candidates = [
    b.data && b.data.id,
    b.source && b.source.id,
    b.page_id, b.pageId, b.course,
    b.data && b.data.course,
    b.source && b.source.course,
    headerValue(req, 'x-course'), // could be a URL/id form
  ];
  for (const v of candidates) {
    const c = matchCourse(v);
    if (c) return c;
  }
  // Last resort: Notion may include the page URL.
  for (const v of [b.data && b.data.url, b.url]) {
    const c = matchCourse(v);
    if (c) return c;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Notion REST helper
// ---------------------------------------------------------------------------

class NotionError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function makeNotion(token) {
  return async function notionFetch(path, options = {}) {
    const method = options.method || 'GET';
    let attempt = 0;
    for (;;) {
      attempt++;
      let res;
      try {
        res = await fetch(NOTION_API + path, {
          method,
          headers: {
            Authorization: 'Bearer ' + token,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        });
      } catch (e) {
        if (attempt < 3) { await sleep(500 * attempt); continue; }
        throw new NotionError('Network error calling Notion ' + method + ' ' + path + ': ' + e.message, 0, 'network_error');
      }
      if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && attempt < 5) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 5000) : 400 * attempt);
        continue;
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
      if (!res.ok) {
        const msg = (json && (json.message || json.raw)) || res.statusText;
        throw new NotionError('Notion ' + method + ' ' + path + ' failed (' + res.status + '): ' + msg, res.status, json && json.code);
      }
      return json;
    }
  };
}

async function listChildren(notion, blockId) {
  const out = [];
  let cursor;
  do {
    const qs = new URLSearchParams({ page_size: '100' });
    if (cursor) qs.set('start_cursor', cursor);
    const page = await notion('/blocks/' + blockId + '/children?' + qs.toString());
    for (const b of page.results || []) out.push(b);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  return out;
}

// ---------------------------------------------------------------------------
// Block helpers
// ---------------------------------------------------------------------------

function richTextOf(block) {
  const d = block && block[block.type];
  return d && Array.isArray(d.rich_text) ? d.rich_text : [];
}

function plainText(rich) {
  if (!Array.isArray(rich)) return '';
  return rich.map((r) => (r.plain_text !== undefined ? r.plain_text : (r.text && r.text.content) || (r.equation && r.equation.expression) || '')).join('');
}

function blockText(block) {
  const d = block && block[block.type];
  let t = plainText(richTextOf(block));
  if (!t && d && Array.isArray(d.caption)) t = plainText(d.caption);
  if (!t && d && typeof d.title === 'string') t = d.title;
  if (!t && d && Array.isArray(d.title)) t = plainText(d.title);
  return t;
}

function cleanAnnotations(a) {
  if (!a || typeof a !== 'object') return undefined;
  const out = {};
  for (const k of ['bold', 'italic', 'strikethrough', 'underline', 'code', 'color']) {
    if (a[k] !== undefined) out[k] = a[k];
  }
  return Object.keys(out).length ? out : undefined;
}

function textItem(content, annotations) {
  const item = { type: 'text', text: { content: String(content) } };
  const ann = cleanAnnotations(annotations);
  if (ann) item.annotations = ann;
  return item;
}

// Convert a rich_text array from a GET response into a writable rich_text array.
function sanitizeRichText(rich) {
  if (!Array.isArray(rich)) return [];
  const out = [];
  for (const r of rich) {
    if (!r || typeof r !== 'object') continue;
    const ann = cleanAnnotations(r.annotations);
    if (r.type === 'text' && r.text) {
      const item = { type: 'text', text: { content: String(r.text.content || '') } };
      if (r.text.link && r.text.link.url) item.text.link = { url: r.text.link.url };
      if (ann) item.annotations = ann;
      out.push(item);
    } else if (r.type === 'equation' && r.equation) {
      const item = { type: 'equation', equation: { expression: String(r.equation.expression || '') } };
      if (ann) item.annotations = ann;
      out.push(item);
    } else if (r.type === 'mention' && r.mention) {
      const m = r.mention;
      let mention = null;
      if (m.type === 'page' && m.page && m.page.id) mention = { type: 'page', page: { id: m.page.id } };
      else if (m.type === 'database' && m.database && m.database.id) mention = { type: 'database', database: { id: m.database.id } };
      else if (m.type === 'date' && m.date && m.date.start) {
        mention = { type: 'date', date: { start: m.date.start } };
        if (m.date.end) mention.date.end = m.date.end;
        if (m.date.time_zone) mention.date.time_zone = m.date.time_zone;
      }
      if (mention) {
        const item = { type: 'mention', mention };
        if (ann) item.annotations = ann;
        out.push(item);
      } else if (r.plain_text) {
        // user / link_preview / template mentions etc: keep the visible text (with link if any).
        const item = textItem(r.plain_text, r.annotations);
        if (r.href && /^https?:/i.test(r.href)) item.text.link = { url: r.href };
        out.push(item);
      }
    } else if (r.plain_text) {
      out.push(textItem(r.plain_text, r.annotations));
    }
  }
  // Drop empty text items (Notion rejects empty content in some cases).
  return out.filter((r) => !(r.type === 'text' && r.text.content === ''));
}

const CODE_LANGUAGES = new Set(['abap','abc','agda','arduino','ascii art','assembly','bash','basic','bnf','c','c#','c++','clojure','coffeescript','coq','css','dart','dhall','diff','docker','ebnf','elixir','elm','erlang','f#','flow','fortran','fsharp','gherkin','glsl','go','graphql','groovy','haskell','hcl','html','idris','java','javascript','json','julia','kotlin','latex','less','lisp','livescript','llvm ir','lua','makefile','markdown','markup','matlab','mathematica','mermaid','nix','notion formula','objective-c','ocaml','pascal','perl','php','plain text','powershell','prolog','protobuf','purescript','python','r','racket','reason','ruby','rust','sass','scala','scheme','scss','shell','smalltalk','solidity','sql','swift','toml','typescript','vb.net','verilog','vhdl','visual basic','webassembly','xml','yaml','java/c/c++/c#']);

function cleanIcon(icon) {
  if (!icon || typeof icon !== 'object') return undefined;
  if (icon.type === 'emoji' && icon.emoji) return { type: 'emoji', emoji: icon.emoji };
  if (icon.type === 'external' && icon.external && icon.external.url) return { type: 'external', external: { url: icon.external.url } };
  if (icon.type === 'custom_emoji' && icon.custom_emoji && icon.custom_emoji.id) return { type: 'custom_emoji', custom_emoji: { id: icon.custom_emoji.id } };
  return undefined; // uploaded file icons expire; skip rather than fail
}

const TEXT_TYPES = new Set(['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'toggle', 'quote', 'callout']);
const CHILD_CAPABLE = new Set(['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'toggle', 'quote', 'callout']);

// Convert one retrieved block (+ its already-fetched _children) into create-block objects.
// depth: 0 = direct child of a container. Children can nest at most 2 levels in a create request.
function convertBlock(block, depth = 0) {
  const type = block.type;
  const d = block[type] || {};
  const kids = Array.isArray(block._children) ? block._children : [];
  let converted = [];
  for (const k of kids) converted = converted.concat(convertBlock(k, depth + 1));

  let out = null;
  if (TEXT_TYPES.has(type)) {
    const data = { rich_text: sanitizeRichText(d.rich_text) };
    if (d.color && d.color !== 'default') data.color = d.color;
    if (type === 'to_do') data.checked = !!d.checked;
    if ((type === 'heading_1' || type === 'heading_2' || type === 'heading_3') && d.is_toggleable) data.is_toggleable = true;
    if (type === 'callout') {
      const icon = cleanIcon(d.icon);
      if (icon) data.icon = icon;
    }
    out = { object: 'block', type, [type]: data };
  } else if (type === 'code') {
    const data = { rich_text: sanitizeRichText(d.rich_text) };
    data.language = CODE_LANGUAGES.has(d.language) ? d.language : 'plain text';
    if (Array.isArray(d.caption) && d.caption.length) data.caption = sanitizeRichText(d.caption);
    out = { object: 'block', type: 'code', code: data };
  } else if (type === 'equation') {
    out = { object: 'block', type: 'equation', equation: { expression: String(d.expression || '') } };
  } else if (type === 'divider') {
    out = { object: 'block', type: 'divider', divider: {} };
  } else if (type === 'bookmark') {
    if (d.url) {
      const data = { url: d.url };
      if (Array.isArray(d.caption) && d.caption.length) data.caption = sanitizeRichText(d.caption);
      out = { object: 'block', type: 'bookmark', bookmark: data };
    }
  }

  if (!out) {
    // Exotic / unsupported (image, file, embed, table, synced block, child page, ...):
    // keep whatever readable text/caption/url it has as a paragraph so nothing is lost and nothing crashes.
    const rt = sanitizeRichText(richTextOf(block));
    let fallback = rt;
    if (!fallback.length && Array.isArray(d.caption) && d.caption.length) fallback = sanitizeRichText(d.caption);
    const url = d.url || (d.external && d.external.url) || null;
    if (!fallback.length) {
      const t = blockText(block);
      if (t) fallback = [textItem(t)];
    }
    if (url && /^https?:/i.test(url) && !plainText(fallback).includes(url)) {
      const link = textItem(url);
      link.text.link = { url };
      fallback = fallback.concat(fallback.length ? [textItem(' ')] : [], [link]);
    }
    if (type === 'child_page' && d.title && !fallback.length) fallback = [textItem(d.title)];
    if (!fallback.length && !converted.length) return []; // nothing readable, skip silently
    if (!fallback.length) fallback = [textItem('(' + type.replace(/_/g, ' ') + ')')];
    out = { object: 'block', type: 'paragraph', paragraph: { rich_text: fallback } };
  }

  if (converted.length) {
    const outType = out.type;
    if (CHILD_CAPABLE.has(outType) && depth < 2) {
      out[outType].children = (out[outType].children || []).concat(converted);
      if ((outType === 'heading_1' || outType === 'heading_2' || outType === 'heading_3')) out[outType].is_toggleable = true;
      return [out];
    }
    // Too deep to nest (or parent can't hold children): flatten after the block.
    return [out].concat(converted);
  }
  return [out];
}

// ---------------------------------------------------------------------------
// Blank / starter detection
// ---------------------------------------------------------------------------

function isBlankTextBlock(block) {
  return blockText(block).trim() === '';
}

function hasContentDeep(block) {
  if (block.type === 'divider') return false;
  if (!isBlankTextBlock(block)) return true;
  const kids = block._children || [];
  return kids.some(hasContentDeep);
}

// Filter a container's (fetched, nested) children down to real user content.
function filterUserContent(key, blocks) {
  const kept = [];
  for (const b of blocks) {
    if (b.type === 'divider') { kept.push(b); continue; } // handled below
    if (key === 'scratchpad' && b.type === 'paragraph' && blockText(b).includes(STARTER_HINT)) {
      // Drop the hint line itself, but keep any nested content under it.
      for (const k of b._children || []) if (hasContentDeep(k)) kept.push(k);
      continue;
    }
    if (hasContentDeep(b)) { kept.push(b); continue; }
    // Blank block: ignore (empty paragraph, empty code, empty bullet, empty to_do, ...).
  }
  // Dividers: keep only when real content exists both before and after.
  const real = (b) => b.type !== 'divider';
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const b = kept[i];
    if (b.type !== 'divider') { out.push(b); continue; }
    const before = out.some(real);
    const after = kept.slice(i + 1).some(real);
    if (before && after && out[out.length - 1] && out[out.length - 1].type !== 'divider') out.push(b);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Container discovery
// ---------------------------------------------------------------------------

async function findContainers(notion, pageId) {
  const found = {};
  async function walk(parentId, depth) {
    const children = await listChildren(notion, parentId);
    for (const b of children) {
      const text = blockText(b).toLowerCase();
      for (const key of CONTAINER_KEYS) {
        const spec = CONTAINERS[key];
        if (!found[key] && b.type === spec.type && text.includes(spec.label)) {
          found[key] = b;
        }
      }
      if ((b.type === 'column_list' || b.type === 'column') && b.has_children && depth < 3) {
        await walk(b.id, depth + 1);
      }
    }
  }
  await walk(pageId, 0);
  return found;
}

async function fetchDeep(notion, blockId, depth) {
  const children = await listChildren(notion, blockId);
  if (depth < 2) {
    for (const c of children) {
      if (c.has_children) c._children = await fetchDeep(notion, c.id, depth + 1);
    }
  }
  return children;
}

// ---------------------------------------------------------------------------
// Starter content for reset
// ---------------------------------------------------------------------------

const emptyParagraph = () => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [] } });
const divider = () => ({ object: 'block', type: 'divider', divider: {} });
const emptyTodo = () => ({ object: 'block', type: 'to_do', to_do: { rich_text: [], checked: false } });

function starterChildren(key) {
  if (key === 'scratchpad') {
    return [
      { object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: STARTER_HINT }, annotations: { italic: true, color: 'gray' } }] } },
      emptyParagraph(), emptyParagraph(), emptyParagraph(),
      divider(),
      emptyParagraph(), emptyParagraph(), emptyParagraph(),
      divider(),
      emptyParagraph(), emptyParagraph(), emptyParagraph(),
    ];
  }
  if (key === 'formulas') {
    return [
      { object: 'block', type: 'code', code: { rich_text: [], language: 'plain text' } },
      { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: [] } },
    ];
  }
  return [emptyTodo(), emptyTodo(), emptyTodo()];
}

async function resetContainer(notion, key, container) {
  const children = await listChildren(notion, container.id);
  for (let i = 0; i < children.length; i += 3) {
    const batch = children.slice(i, i + 3);
    await Promise.all(batch.map((c) => notion('/blocks/' + c.id, { method: 'DELETE' })));
  }
  await notion('/blocks/' + container.id + '/children', { method: 'PATCH', body: { children: starterChildren(key) } });
}

// ---------------------------------------------------------------------------
// Row creation
// ---------------------------------------------------------------------------

function heading3(text) {
  return { object: 'block', type: 'heading_3', heading_3: { rich_text: [textItem(text)] } };
}

function buildRowChildren(sections) {
  const out = [];
  for (const key of CONTAINER_KEYS) {
    const blocks = sections[key] || [];
    if (!blocks.length) continue;
    out.push(heading3(SECTION_HEADINGS[key]));
    for (const b of blocks) out.push(...convertBlock(b, 0));
  }
  return out;
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function createLectureRow(notion, course, dates, children) {
  const title = course.label + ' — ' + dates.prettyDate;
  const payload = {
    parent: { database_id: LECTURE_DB_ID },
    properties: {
      'Lecture Title': { title: [textItem(title)] },
      Course: { relation: [{ id: dashId(course.courseRowId) }] },
      Date: { date: { start: dates.isoDate } },
      'Input Type': { select: { name: 'Live Notes' } },
      Status: { select: { name: 'Raw Dump' } },
    },
    children: children.slice(0, 100),
  };
  const page = await notion('/pages', { method: 'POST', body: payload });
  for (const part of chunk(children.slice(100), 100)) {
    await notion('/blocks/' + page.id + '/children', { method: 'PATCH', body: { children: part } });
  }
  return { page, title };
}

// ---------------------------------------------------------------------------
// Core import
// ---------------------------------------------------------------------------

async function runImport(notion, course, now = new Date()) {
  const containers = await findContainers(notion, course.notingPageId);
  const foundKeys = CONTAINER_KEYS.filter((k) => containers[k]);
  if (!foundKeys.length) {
    const err = new Error('Could not find the Scratchpad / Quick Formulas / Questions / Ideas blocks on the ' + course.label + ' Noting page. Nothing was changed.');
    err.statusCode = 500;
    throw err;
  }

  const sections = {};
  for (const key of foundKeys) {
    const kids = containers[key].has_children ? await fetchDeep(notion, containers[key].id, 0) : [];
    sections[key] = filterUserContent(key, kids);
  }

  const total = CONTAINER_KEYS.reduce((n, k) => n + (sections[k] ? sections[k].length : 0), 0);
  if (total === 0) {
    return { status: 200, body: { ok: true, skipped: true, course: course.code, reason: 'Noting page is already blank' } };
  }

  const dates = getDates(now);
  const rowChildren = buildRowChildren(sections);
  const { page, title } = await createLectureRow(notion, course, dates, rowChildren);

  // Row is fully written. Now reset only the 4 containers.
  const resetWarnings = [];
  for (const key of foundKeys) {
    try {
      await resetContainer(notion, key, containers[key]);
    } catch (e) {
      resetWarnings.push(key + ': ' + e.message);
    }
  }

  const body = {
    ok: true,
    course: course.code,
    date: dates.isoDate,
    title,
    createdPageId: page.id,
    createdUrl: page.url || ('https://www.notion.so/' + normId(page.id)),
  };
  if (resetWarnings.length) {
    body.resetWarnings = resetWarnings;
    body.note = 'Notes were imported, but part of the Noting page could not be reset. Clear it by hand before the next import to avoid duplicates.';
  }
  return { status: 200, body };
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

async function handler(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return send(res, 200, { ok: true, service: 'school-notion-notes-importer' });
  }
  if (method !== 'POST') {
    return send(res, 405, { ok: false, error: 'Method not allowed. Use POST.' });
  }

  const secret = process.env.IMPORT_SECRET;
  const token = process.env.NOTION_TOKEN;
  const missing = [];
  if (!secret) missing.push('IMPORT_SECRET');
  if (!token) missing.push('NOTION_TOKEN');
  if (missing.length) {
    return send(res, 500, { ok: false, error: 'Server is missing environment variable(s): ' + missing.join(', ') + '. Add them in Vercel → Settings → Environment Variables, then redeploy.' });
  }

  if (!checkAuth(req, secret)) {
    return send(res, 401, { ok: false, error: 'Unauthorized: missing or wrong secret. Set the Authorization header to "Bearer <IMPORT_SECRET>".' });
  }

  let body = {};
  try { body = await readBody(req); } catch (_) { body = {}; }

  const course = detectCourse(req, body);
  if (!course) {
    return send(res, 400, { ok: false, error: 'No valid course matched. Add a custom header X-Course with one of: ' + COURSES.map((c) => c.code).join(', ') + '.' });
  }

  try {
    const result = await runImport(makeNotion(token), course);
    return send(res, result.status, result.body);
  } catch (e) {
    console.error('[import-notes]', course.code, e && e.stack || e);
    let hint;
    if (e instanceof NotionError && (e.status === 401)) hint = 'Notion rejected NOTION_TOKEN. Check the integration secret in Vercel.';
    if (e instanceof NotionError && (e.status === 404 || e.code === 'object_not_found')) hint = 'Notion could not see a page. Make sure the integration is added under ••• → Connections on the Noting pages and on Lecture Intake & Notes.';
    return send(res, e.statusCode || 502, { ok: false, course: course.code, error: e.message, hint, note: 'If the import failed before the row was created, your Noting page was not cleared.' });
  }
}

module.exports = handler;
module.exports.default = handler;
module.exports._internals = {
  COURSES, CONTAINERS, getDates, matchCourse, detectCourse, checkAuth, sanitizeRichText, convertBlock,
  filterUserContent, buildRowChildren, starterChildren, runImport, makeNotion, findContainers, plainText, blockText,
};
