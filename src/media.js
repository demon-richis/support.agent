'use strict';
// Download (any public source) + convert (ffmpeg) to Discord emoji/sticker files.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_DOWNLOAD = 15 * 1024 * 1024;
const LIMITS = { emoji: 256 * 1024, sticker: 512 * 1024 };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

class UserError extends Error {}

/* ---------- SSRF protection ---------- */
const private4 = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) private4.addSubnet(ip, bits, 'ipv4');
const global6 = new net.BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const special6 = new net.BlockList();
for (const [ip, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) special6.addSubnet(ip, bits, 'ipv6');

function isPublicIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !private4.check(ip, 'ipv4');
  if (family === 6) return global6.check(ip, 'ipv6') && !special6.check(ip, 'ipv6');
  return false;
}

// Runs at connect time, so DNS rebinding cannot bypass the check.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(err);
    const ok = list.filter((a) => isPublicIp(a.address));
    if (!ok.length) return callback(new UserError('That address is private/blocked.'));
    if (options.all) return callback(null, ok);
    callback(null, ok[0].address, ok[0].family);
  });
}

function requestOnce(url, { signal, allowPrivate }) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && net.isIP(host) && !isPublicIp(host)) return reject(new UserError('That address is private/blocked.'));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, {
      agent: false,
      signal,
      lookup: allowPrivate ? undefined : safeLookup,
      headers: { 'user-agent': UA, accept: 'image/*,video/*,text/html;q=0.9,*/*;q=0.8', 'accept-encoding': 'identity' },
    }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        return resolve({ redirect: res.headers.location });
      }
      if (status !== 200) {
        res.destroy();
        return reject(new UserError(`Site refused the download (HTTP ${status}).`));
      }
      const tooBig = new UserError('File is bigger than 15 MB.');
      if (Number(res.headers['content-length']) > MAX_DOWNLOAD) { res.destroy(); return reject(tooBig); }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_DOWNLOAD) { reject(tooBig); res.destroy(); } else chunks.push(c);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new UserError('Download got cut off.')));
      res.on('end', () => {
        try {
          let body = Buffer.concat(chunks);
          const enc = res.headers['content-encoding'];
          const opt = { maxOutputLength: MAX_DOWNLOAD };
          if (enc === 'gzip') body = zlib.gunzipSync(body, opt);
          else if (enc === 'br') body = zlib.brotliDecompressSync(body, opt);
          else if (enc === 'deflate') body = zlib.inflateSync(body, opt);
          resolve({ body, type: res.headers['content-type'] || '' });
        } catch { reject(new UserError('Could not unpack the downloaded file.')); }
      });
    });
    req.on('error', reject);
  });
}

async function download(link, opts = {}) {
  const signal = AbortSignal.timeout(opts.timeout || 20000);
  let url;
  try { url = new URL(link); } catch { throw new UserError('That is not a valid link.'); }
  try {
    for (let hop = 0; hop <= 6; hop++) {
      if (!['http:', 'https:'].includes(url.protocol)) throw new UserError('Only http/https links work.');
      const res = await requestOnce(url, { ...opts, signal });
      if (!res.redirect) return { ...res, url: url.href };
      url = new URL(res.redirect, url);
    }
    throw new UserError('Too many redirects.');
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (signal.aborted) throw new UserError('Download timed out.');
    throw new UserError(`Could not reach that link (${e.code || e.message}).`);
  }
}

/* ---------- Source detection ---------- */
function sniff(b) {
  if (!b || b.length < 12) return null;
  const s = (a, z) => b.toString('latin1', a, z);
  if (s(0, 8) === '\x89PNG\r\n\x1a\n') {
    const idat = b.indexOf('IDAT');
    const actl = b.indexOf('acTL');
    return actl > 0 && actl < idat ? 'apng' : 'png';
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'webp';
  if (s(4, 8) === 'ftyp') return /avi[fs]/.test(s(8, 12)) ? 'avif' : 'mp4';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (s(0, 2) === 'BM') return 'bmp';
  return null;
}

const unescapeHtml = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x2F;/gi, '/').replace(/&#47;/g, '/');

function extractMedia(html, base) {
  html = html.replace(/\\u002[Ff]/g, '/').replace(/\\\//g, '/');
  const meta = {};
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    return m ? unescapeHtml(m[1] ?? m[2] ?? m[3]) : null;
  };
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(tag, 'property') || attr(tag, 'name') || attr(tag, 'itemprop') || '').toLowerCase();
    const val = attr(tag, 'content');
    if (key && val) (meta[key] ||= []).push(val);
  }
  const pick = (...keys) => keys.flatMap((k) => meta[k] || []);
  const videos = pick('og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream');
  const images = pick('og:image:secure_url', 'og:image:url', 'og:image', 'twitter:image', 'twitter:image:src', 'image');
  const extra = [];
  for (const [tag] of html.matchAll(/<(?:link|img|video|source)\b[^>]*>/gi)) {
    if (/^<link/i.test(tag)) { if (/image_src/i.test(tag)) extra.push(attr(tag, 'href')); } else extra.push(attr(tag, 'src'));
  }
  const gifs = [...images, ...videos].filter((u) => /\.gif(\?|$)/i.test(u));
  // Pinterest: the preview is a still jpg; look for the original GIF with the same file hash.
  for (const u of images) {
    const hash = u.match(/pinimg\.com\/.*\/([a-f0-9]{32})\./i)?.[1];
    if (!hash) continue;
    const gif = html.match(new RegExp(`https://i\\.pinimg\\.com/originals/[\\w/]*${hash}\\.gif`, 'i'));
    if (gif) gifs.unshift(gif[0]);
  }
  const out = [];
  for (const raw of [...gifs, ...videos, ...images, ...extra]) {
    if (!raw || raw.startsWith('data:')) continue;
    try {
      const href = new URL(raw, base).href;
      if (!out.includes(href)) out.push(href);
    } catch { /* bad URL in page */ }
  }
  return out;
}

async function fetchMedia(link, opts = {}) {
  const first = await download(link, opts);
  const kind = sniff(first.body);
  if (kind) return { buf: first.body, kind };
  if (!/html/i.test(first.type) && !/^\s*</.test(first.body.toString('utf8', 0, 200))) throw new UserError('That file type is not supported.');
  for (const candidate of extractMedia(first.body.toString('utf8'), first.url).slice(0, 6)) {
    try {
      const res = await download(candidate, { ...opts, timeout: 15000 });
      const k = sniff(res.body);
      if (k) return { buf: res.body, kind: k };
    } catch { /* try next candidate */ }
  }
  throw new UserError('No image/GIF found on that page. It may need login — upload the file instead.');
}

/* ---------- Conversion ---------- */
let running = 0;
const queue = [];
async function withSlot(fn) { // max 2 conversions at once (phone friendly)
  if (running >= 2) await new Promise((r) => queue.push(r));
  else running++;
  try { return await fn(); } finally { const next = queue.shift(); if (next) next(); else running--; }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); } else resolve(stdout);
    });
  });
}

const DEMUXER = { png: 'png_pipe', apng: 'apng', jpg: 'jpeg_pipe', gif: 'gif', webp: 'webp_pipe', bmp: 'bmp_pipe', mp4: 'mov', avif: 'mov', webm: 'matroska' };

const ffmpeg = (input, demuxer, args) => run('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe',
  '-max_pixels', '40000000', '-f', demuxer, '-i', input, ...args]);

async function webpToGif(input, output) { // ffmpeg cannot read animated WebP
  const tools = process.platform === 'win32' ? ['magick'] : ['magick', 'convert'];
  for (const tool of tools) {
    try {
      await run(tool, ['-limit', 'memory', '256MiB', '-limit', 'disk', '1GiB', `webp:${input}`, '-coalesce', output]);
      return;
    } catch (e) { if (e.code !== 'ENOENT') throw new UserError('This animated WebP could not be read.'); }
  }
  throw new UserError('Animated WebP needs ImageMagick (`pkg install imagemagick`). Or send a GIF.');
}

async function frameCount(input, demuxer) {
  const out = await ffmpeg(input, demuxer, ['-map', '0:v:0', '-frames:v', '2', '-f', 'framemd5', '-']);
  return out.split('\n').filter((l) => l && !l.startsWith('#')).length;
}

const fit = (n) => `scale=${n}:${n}:force_original_aspect_ratio=decrease:flags=lanczos`;
const palette = (colors) => `split[a][b];[a]palettegen=max_colors=${colors}:reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=3`;

// target: 'emoji' | 'sticker'
function convert(buf, kind, target) {
  return withSlot(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'emo-'));
    try {
      let input = path.join(dir, `in.${kind}`);
      await fs.writeFile(input, buf);
      if (kind === 'webp' && buf.toString('latin1', 12, 16) === 'VP8X' && buf[20] & 2) {
        const gif = path.join(dir, 'webp.gif');
        await webpToGif(input, gif);
        input = gif;
        kind = 'gif';
      }
      const demuxer = DEMUXER[kind];
      if (!demuxer) throw new UserError('That file type is not supported.');
      const animated = ['gif', 'apng', 'mp4', 'webm', 'avif'].includes(kind) && (await frameCount(input, demuxer)) > 1;
      const limit = LIMITS[target];
      const sticker = target === 'sticker';
      const pad = sticker ? ',pad=320:320:(ow-iw)/2:(oh-ih)/2:color=0x00000000' : '';
      const out = path.join(dir, animated ? 'out.gif' : 'out.png');
      // [size, fps, colors, seconds]: try best quality first, shrink until it fits.
      const steps = animated
        ? (sticker
          ? [[320, 20, 256, 5], [320, 12, 128, 5], [320, 10, 64, 4], [240, 10, 48, 4], [160, 8, 32, 3], [96, 6, 16, 2], [64, 5, 8, 2]]
          : [[128, 20, 256, 8], [128, 15, 128, 7], [96, 12, 96, 6], [96, 10, 64, 5], [64, 8, 48, 4], [48, 8, 32, 3]])
        : (sticker ? [[320, 0, 0], [320, 0, 256], [320, 0, 64]] : [[128, 0, 0], [128, 0, 64], [96, 0, 32]]);
      for (const [size, fps, colors, seconds] of steps) {
        const scale = sticker ? `format=rgba,${fit(320)}${pad}` : `format=rgba,${fit(size)}`;
        // Smaller sticker steps lose detail but keep the required 320x320 canvas.
        const shrink = sticker && size < 320 ? `format=rgba,${fit(size)},${fit(320).replace('lanczos', 'neighbor')}${pad}` : scale;
        let vf = shrink;
        if (animated) vf = `fps=${fps},${shrink},${palette(colors)}`;
        else if (colors) vf = `${shrink},${palette(colors)}`;
        const args = ['-map', '0:v:0', '-an', '-vf', vf];
        args.push(...(animated ? ['-t', String(seconds), '-loop', '0', '-gifflags', '-transdiff'] : ['-frames:v', '1', '-update', '1']));
        await ffmpeg(input, demuxer, [...args, out]);
        const result = await fs.readFile(out);
        if (result.length && result.length <= limit) return { buf: result, ext: animated ? 'gif' : 'png', animated };
      }
      throw new UserError('Too detailed to fit Discord’s size limit. Try a shorter/simpler one.');
    } catch (e) {
      if (e instanceof UserError) throw e;
      if (e.code === 'ENOENT') throw new UserError('ffmpeg is not installed on the bot host.');
      console.error('ffmpeg:', e.stderr || e.message);
      throw new UserError('Could not read that image/video (broken or unsupported file).');
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// Large black/white variants of one frame, which OCR reads much better than the tiny emoji.
async function ocrFrames(buf, kind) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocr-'));
  try {
    const input = path.join(dir, `in.${kind}`);
    await fs.writeFile(input, buf);
    const flat = (bg) => `thumbnail=60,format=rgba,scale=900:900:force_original_aspect_ratio=decrease:flags=lanczos,`
      + `split[a][b];[a]drawbox=c=${bg}:t=fill:replace=1[c];[c][b]overlay=format=auto,format=gray,pad=iw+40:ih+40:20:20:color=${bg}`;
    // plain, inverted, and "white meme text" mask
    const filters = [flat('white'), `${flat('black')},negate`, `${flat('black')},lutyuv=y='if(gt(val,225),0,255)'`];
    const out = [];
    for (const [n, vf] of filters.entries()) {
      const file = path.join(dir, `${n}.png`);
      await ffmpeg(input, DEMUXER[kind], ['-map', '0:v:0', '-vf', vf, '-frames:v', '1', '-update', '1', file]);
      out.push(await fs.readFile(file));
    }
    return out;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { UserError, LIMITS, isPublicIp, download, sniff, extractMedia, fetchMedia, convert, ocrFrames };
