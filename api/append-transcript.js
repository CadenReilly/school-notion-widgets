// api/append-transcript.js
// Standalone endpoint that saves a Whisper transcript into Notion for Gumball's class Noting pages.
// Zero dependencies. CommonJS. Node 20+ (uses global fetch).
//
// Called by recorder.html (the in-browser Whisper recorder widget):
//   1. Verify the shared secret (Authorization: Bearer <IMPORT_SECRET> or x-import-secret).
//   2. Read { course, transcript, mode, label } from the JSON body.
//   3. mode "noting" (default): append the transcript under a bold timestamp header
//      inside the Scratchpad callout of that class's Noting page.
//      mode "lecture": create a new dated row in "Lecture Intake & Notes" linked to the course
//      (Input Type "Transcript / Audio", Status "Raw Dump") and put the transcript inside it.
//   Long transcripts are split into paragraph blocks of <= 1,800 characters and written
//   100 blocks per API call, so Notion's 2,000-character / 100-block limits are never hit.
//
// Env vars (same as api/import-notes.js): NOTION_TOKEN, IMPORT_SECRET.

'use strict';

const crypto = require('crypto');

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const LECTURE_DB_ID = '43ccdb90-5ee6-8191-a216-f017d4e05825';
const TIME_ZONE = 'America/Los_Angeles';

const MAX_BLOCK_CHARS = 1800; // Notion's hard limit is 2,000 per rich_text item.
const BLOCKS_PER_CALL = 100;  // Notion's hard limit is 100 children per request.
const MAX_RICH_TEXT_ITEMS = 100; // per block
const MAX_LABEL_CHARS = 100;
const MAX_TRANSCRIPT_CHARS = 1500000;

const COURSES = [
  { code: 'MAT1250', label: 'MAT 1250', notingPageId: '43ccdb905ee6817ebea4e40fea0c88d1', courseRowId: '43ccdb905ee681069d68f87b2f9f22fc' },
  { code: 'MHR3010', label: 'MHR 3010', notingPageId: '43ccdb905ee6812aa5d6e9b1b6cd25de', courseRowId: '43ccdb905ee6818397b2eccca5e59f87' },
  { code: 'IBM3012', label: 'IBM 3012', notingPageId: '43ccdb905ee6819099bbc0d8481c1103', courseRowId: '43ccdb905ee681e7a743c7f445f9afd1' },
  { code: 'PLS2010', label: 'PLS 2010', notingPageId: '43ccdb905ee681d7a5feef790103f933', courseRowId: '43ccdb905ee681f5a726c7a3a6419e6f' },
];

const SCRATCHPAD = { type: 'callout', label: 'scratchpad' };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Import-Secret, X-Course',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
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
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(now);
  return { isoDate, prettyDate, time };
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
      const params = new URLSearchParams(s);
      const obj = {};
      for (const [k, v] of params.entries()) obj[k] = v;
      return obj;
    }
  }
  return body;
}

function setCors(res) {
  if (typeof res.setHeader !== 'function') return;
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
}

function send(res, status, payload) {
  res.statusCode = status;
  setCors(res);
  if (typeof res.setHeader === 'function') res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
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
  for (const c of COURSES) if (id.length > 32 && id.includes(c.notingPageId)) return c;
  return null;
}

function detectCourse(req, body) {
  const b = body && typeof body === 'object' ? body : {};
  for (const v of [b.course, headerValue(req, 'x-course'), b.page_id, b.pageId]) {
    const c = matchCourse(v);
    if (c) return c;
  }
  return null;
}

function normalizeMode(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 'noting';
  const m = String(value).trim().toLowerCase();
  if (m === 'noting' || m === 'lecture') return m;
  return null;
}

function cleanLabel(value) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_CHARS);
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

function plainText(rich) {
  if (!Array.isArray(rich)) return '';
  return rich.map((r) => (r.plain_text !== undefined ? r.plain_text : (r.text && r.text.content) || '')).join('');
}

function blockText(block) {
  const d = block && block[block.type];
  if (!d) return '';
  if (Array.isArray(d.rich_text)) return plainText(d.rich_text);
  if (typeof d.title === 'string') return d.title;
  return '';
}

// Same recursive finder idea as import-notes.js: look at top-level blocks and inside columns.
async function findScratchpad(notion, pageId) {
  async function walk(parentId, depth) {
    const children = await listChildren(notion, parentId);
    for (const b of children) {
      if (b.type === SCRATCHPAD.type && blockText(b).toLowerCase().includes(SCRATCHPAD.label)) return b;
    }
    if (depth < 3) {
      for (const b of children) {
        if ((b.type === 'column_list' || b.type === 'column') && b.has_children) {
          const hit = await walk(b.id, depth + 1);
          if (hit) return hit;
        }
      }
    }
    return null;
  }
  return walk(pageId, 0);
}

// Split a string into pieces of <= max UTF-16 units without cutting a surrogate pair.
function hardSplit(s, max) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(s.length, i + max);
    if (end < s.length) {
      const c = s.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

// Find the best cut point (<= max) in a long piece: sentence end, then clause, then space.
function bestCut(s, max) {
  const window = s.slice(0, max);
  const minCut = Math.floor(max * 0.3);
  const patterns = [/[.!?]["')\]]?\s+/g, /[;:,]\s+/g, /\s+/g];
  for (const re of patterns) {
    let last = -1;
    let m;
    while ((m = re.exec(window)) !== null) {
      const end = m.index + m[0].length;
      if (end <= max) last = end;
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    if (last >= minCut) return last;
  }
  return -1;
}

function splitLongPiece(piece, max) {
  const out = [];
  let rest = piece;
  while (rest.length > max) {
    let cut = bestCut(rest, max);
    if (cut <= 0) {
      cut = max;
      const c = rest.charCodeAt(cut - 1);
      if (c >= 0xd800 && c <= 0xdbff) cut--;
    }
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// Turn a transcript into paragraph texts, each <= max chars, preferring paragraph then sentence boundaries.
function splitTranscript(transcript, max = MAX_BLOCK_CHARS) {
  const text = String(transcript || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const paragraphs = text.split(/\n\s*\n+/).map((p) => p.replace(/[ \t]+\n/g, '\n').trim()).filter(Boolean);
  const pieces = [];
  for (const p of paragraphs) {
    if (p.length <= max) { pieces.push(p); continue; }
    // Pack lines of one paragraph together until adding the next would exceed max.
    const lines = p.split('\n').map((l) => l.trim()).filter(Boolean);
    let buf = '';
    for (const line of lines) {
      const candidate = buf ? buf + '\n' + line : line;
      if (candidate.length <= max) { buf = candidate; continue; }
      if (buf) { pieces.push(buf); buf = ''; }
      if (line.length <= max) buf = line;
      else pieces.push(...splitLongPiece(line, max));
    }
    if (buf) pieces.push(buf);
  }
  return pieces;
}

function textItem(content, annotations) {
  const item = { type: 'text', text: { content: String(content) } };
  if (annotations) item.annotations = annotations;
  return item;
}

// A paragraph block. Single line breaks inside become Notion line breaks (still one block).
function paragraphBlock(text) {
  const parts = String(text).split('\n');
  const rich = [];
  parts.forEach((part, i) => {
    if (i > 0) rich.push(textItem('\n'));
    if (part) rich.push(textItem(part));
  });
  // Notion allows at most 100 rich_text items per block; fall back to one item (newlines kept) if needed.
  const items = rich.length > MAX_RICH_TEXT_ITEMS ? [textItem(String(text))] : rich;
  return { object: 'block', type: 'paragraph', paragraph: { rich_text: items } };
}

function headerBlock(dates, label) {
  const text = '🎙️ Whisper Transcript — ' + dates.time + (label ? ' · ' + label : '');
  return { object: 'block', type: 'paragraph', paragraph: { rich_text: [textItem(text, { bold: true })] } };
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function appendBlocks(notion, parentId, blocks) {
  let added = 0;
  for (const part of chunk(blocks, BLOCKS_PER_CALL)) {
    await notion('/blocks/' + parentId + '/children', { method: 'PATCH', body: { children: part } });
    added += part.length;
  }
  return added;
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

async function appendToNoting(notion, course, transcriptBlocks, dates, label) {
  const scratchpad = await findScratchpad(notion, course.notingPageId);
  if (!scratchpad) {
    throw new HttpError(500, 'Could not find the Scratchpad callout on the ' + course.label + ' Noting page. Nothing was changed.');
  }
  const blocks = [headerBlock(dates, label), ...transcriptBlocks];
  const blocksAdded = await appendBlocks(notion, scratchpad.id, blocks);
  return {
    targetId: course.notingPageId,
    targetUrl: 'https://www.notion.so/' + course.notingPageId,
    blocksAdded,
  };
}

async function createLectureRow(notion, course, transcriptBlocks, dates, label) {
  const title = course.label + ' — ' + dates.prettyDate + (label ? ' (' + label + ')' : '');
  const children = [headerBlock(dates, label), ...transcriptBlocks];
  const payload = {
    parent: { database_id: LECTURE_DB_ID },
    properties: {
      'Lecture Title': { title: [textItem(title)] },
      Course: { relation: [{ id: dashId(course.courseRowId) }] },
      Date: { date: { start: dates.isoDate } },
      'Input Type': { select: { name: 'Transcript / Audio' } },
      Status: { select: { name: 'Raw Dump' } },
    },
    children: children.slice(0, BLOCKS_PER_CALL),
  };
  const page = await notion('/pages', { method: 'POST', body: payload });
  let blocksAdded = Math.min(children.length, BLOCKS_PER_CALL);
  try {
    blocksAdded += await appendBlocks(notion, page.id, children.slice(BLOCKS_PER_CALL));
  } catch (e) {
    e.partialPage = page;
    throw e;
  }
  return {
    title,
    targetId: page.id,
    targetUrl: page.url || ('https://www.notion.so/' + normId(page.id)),
    blocksAdded,
  };
}

async function runAppend(notion, course, mode, transcript, label, now = new Date()) {
  const dates = getDates(now);
  const transcriptBlocks = splitTranscript(transcript).map(paragraphBlock);
  if (!transcriptBlocks.length) throw new HttpError(400, 'Transcript is empty.');
  const result = mode === 'lecture'
    ? await createLectureRow(notion, course, transcriptBlocks, dates, label)
    : await appendToNoting(notion, course, transcriptBlocks, dates, label);
  return { ok: true, mode, course: course.code, date: dates.isoDate, ...result };
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

async function handler(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    setCors(res);
    return res.end();
  }
  if (method === 'GET' || method === 'HEAD') {
    return send(res, 200, { ok: true, service: 'school-notion-transcript-uploader' });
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
    return send(res, 401, { ok: false, error: 'Unauthorized: missing or wrong secret. Check the IMPORT_SECRET saved in the recorder.' });
  }

  let body;
  try {
    body = await readBody(req);
  } catch (_) {
    return send(res, 400, { ok: false, error: 'Could not read the request body.' });
  }
  if (!body || typeof body !== 'object') body = {};

  const course = detectCourse(req, body);
  if (!course) {
    return send(res, 400, { ok: false, error: 'No valid course matched. Send "course" as one of: ' + COURSES.map((c) => c.code).join(', ') + '.' });
  }

  const mode = normalizeMode(body.mode);
  if (!mode) {
    return send(res, 400, { ok: false, course: course.code, error: 'Unknown mode. Use "noting" or "lecture".' });
  }

  const transcript = typeof body.transcript === 'string' ? body.transcript : '';
  if (!transcript.trim()) {
    return send(res, 400, { ok: false, course: course.code, error: 'Transcript is empty. Nothing was sent to Notion.' });
  }
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return send(res, 413, { ok: false, course: course.code, error: 'Transcript is too large to upload in one go.' });
  }
  const label = cleanLabel(body.label);

  try {
    const result = await runAppend(makeNotion(token), course, mode, transcript, label);
    return send(res, 200, result);
  } catch (e) {
    console.error('[append-transcript]', course.code, mode, (e && e.stack) || e);
    let hint;
    if (e instanceof NotionError && e.status === 401) hint = 'Notion rejected NOTION_TOKEN. Check the integration secret in Vercel.';
    if (e instanceof NotionError && (e.status === 404 || e.code === 'object_not_found')) hint = 'Notion could not see a page. Make sure the integration is added under ••• → Connections on Spring Semester 2027 (which covers the Noting pages and Lecture Intake & Notes).';
    const payload = { ok: false, mode, course: course.code, error: e.message, hint };
    if (e.partialPage) {
      payload.targetId = e.partialPage.id;
      payload.targetUrl = e.partialPage.url || ('https://www.notion.so/' + normId(e.partialPage.id));
      payload.note = 'The lecture row was created, but part of the transcript could not be written. Open the row to check before sending again.';
    }
    return send(res, e.statusCode || 502, payload);
  }
}

module.exports = handler;
module.exports.default = handler;
module.exports._internals = {
  COURSES, getDates, matchCourse, detectCourse, checkAuth, normalizeMode, cleanLabel,
  splitTranscript, paragraphBlock, headerBlock, findScratchpad, runAppend, makeNotion,
  MAX_BLOCK_CHARS, BLOCKS_PER_CALL,
};
