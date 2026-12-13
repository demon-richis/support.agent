'use strict';
// Emoji names come from the text written on the image (offline OCR, no AI API).
const path = require('node:path');
const { createWorker, PSM } = require('tesseract.js');
const media = require('./media');

const LANG_DIR = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

const cleanName = (text, max = 32) => {
  const name = String(text || '').normalize('NFKD').replace(/['’]/g, '').replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, max).replace(/_$/, '');
  return name.length >= 2 ? name : '';
};

let workerPromise;
let queue = Promise.resolve();

function getWorker() {
  workerPromise ||= (async () => {
    const worker = await createWorker('eng', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none', errorHandler: (e) => console.error('OCR:', e) });
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '150' });
    return worker;
  })().catch((e) => { workerPromise = null; throw e; });
  return workerPromise;
}

async function stopOcr() {
  const current = workerPromise;
  workerPromise = null;
  if (current) await current.then((w) => w.terminate()).catch(() => {});
}

// Keep only words the OCR is sure about, so plain pictures do not become gibberish names.
function pickWords(blocks) {
  const words = [];
  for (const block of blocks || []) for (const p of block.paragraphs) for (const line of p.lines) for (const w of line.words) {
    const text = w.text.replace(/[^A-Za-z0-9'’]/g, '');
    const min = text.length >= 3 ? 65 : 85;
    if (text.length >= 2 && w.confidence >= min && /[A-Za-z]/.test(text)) words.push({ text, conf: w.confidence });
  }
  return words;
}

const score = (words) => words.reduce((sum, w) => sum + (w.conf - 50) * w.text.length, 0);

async function recognizeAll(images) {
  const worker = await getWorker();
  let best = [];
  for (const image of images) {
    const { data } = await worker.recognize(image, {}, { blocks: true });
    const words = pickWords(data.blocks);
    if (score(words) > score(best)) best = words;
  }
  return best;
}

// Returns '' when there is no readable text. Never throws.
function readText(buf, kind) {
  const job = queue.then(async () => {
    let timer;
    try {
      const images = await media.ocrFrames(buf, kind);
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), 15000); });
      const words = await Promise.race([recognizeAll(images), timeout]);
      return cleanName(words.map((w) => w.text).join('_').toLowerCase());
    } catch (e) {
      console.error('OCR:', e.message || e);
      await stopOcr();
      return '';
    } finally { clearTimeout(timer); }
  });
  queue = job.catch(() => {});
  return job;
}

// Name from the file name in a link; hashes, IDs and camera names are ignored.
function nameFromLink(link) {
  try {
    const url = new URL(link);
    if (url.hostname === 'cdn.discordapp.com' || url.hostname === 'media.discordapp.net') {
      if (/\/(emojis|stickers)\//.test(url.pathname)) return '';
    }
    const base = decodeURIComponent(url.pathname.split('/').pop() || '').replace(/\.\w{2,5}$/, '');
    if (/\d{4,}|[a-f0-9]{12,}|^(image|unknown|download|img|photo|screenshot)/i.test(base) || !/[A-Za-z]{2}/.test(base)) return '';
    return cleanName(base);
  } catch { return ''; }
}

module.exports = { cleanName, pickWords, readText, nameFromLink, stopOcr };
