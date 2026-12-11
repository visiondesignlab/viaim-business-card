import { readFileSync } from 'node:fs';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import QRCode from 'qrcode';
import { isWeChatTarget } from '../public/wechat.js';
import { cardUrl } from '../public/qr.js';

export const WIDTH = 326;
export const FORMATS = new Set(['domestic', 'international']);
export const SCALES = new Set([2, 3, 4]);
const qrModule = 2;
const qrQuiet = qrModule * 4;

const assets = new URL('../public/assets/', import.meta.url);
const svg = name => readFileSync(new URL(name + '.svg', assets), 'utf8').trim();

function rasterizeSvg(markup, width, height) {
  return loadImage(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.ceil(width * 6) +
    '" height="' + Math.ceil(height * 6) + '" viewBox="0 0 ' +
    width + ' ' + height + '">' + markup + '</svg>'
  ));
}

const artwork = Promise.all([
  loadImage(readFileSync(new URL('viaim-logo.svg', assets))),
  rasterizeSvg(svg('slogan'), 136.836, 15.4684)
]);

const fontStack = ['OPPO Sans', 'PingFang SC', 'Noto Sans CJK SC', 'Arial'];
if (process.env.CARD_FONT_REGULAR && process.env.CARD_FONT_MEDIUM) {
  for (const file of [process.env.CARD_FONT_REGULAR, process.env.CARD_FONT_MEDIUM]) {
    if (!GlobalFonts.registerFromPath(file, 'Card Typeface')) {
      throw new Error('无法加载名片字体。请检查 CARD_FONT_REGULAR 和 CARD_FONT_MEDIUM。');
    }
  }
  fontStack.unshift('Card Typeface');
}
const fontFamilies = fontStack.map(family => '"' + family + '"').join(', ');

export function wechatBytes(value) {
  if (typeof value !== 'string' || !/^[\w-]{8,342}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value && isWeChatTarget(bytes) ? bytes : null;
}

function qrBytes(qr) {
  if (typeof qr === 'string') return wechatBytes(qr);
  if (qr?.kind === 'wechat') return wechatBytes(qr.value);
  const url = qr?.kind === 'url' ? cardUrl(qr.value) : null;
  return url ? Buffer.from(url) : null;
}

const lineProfiles = {
  name: { size: 25, weight: 500, height: 30 },
  title: { size: 14, weight: 400, height: 17, spacing: 0.56 },
  titleEn: { size: 11, weight: 400, height: 13, spacing: 0.44 },
  phone: { size: 17, weight: 500, height: 20, spacing: 0.68 },
  email: { size: 14, weight: 400, height: 17, spacing: 0.56 },
  emailEn: { size: 12, weight: 400, height: 14, spacing: 0.48 },
  company: { size: 12, weight: 400, height: 14, spacing: 0.48 },
  address: { size: 10, weight: 400, height: 12, spacing: 0.4, color: '#444444' }
};

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const graphemes = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
const contentWidth = 230;

export function cardFilename(name, edition, scale) {
  const suffix = '-viaim-' + edition + '@' + scale + 'x.png';
  let remaining = 240 - Buffer.byteLength(suffix);
  const sanitized = name.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '').trim();
  let stem = '';
  for (const { segment } of graphemes.segment(sanitized)) {
    remaining -= Buffer.byteLength(segment);
    if (remaining < 0) break;
    stem += segment;
  }
  return (stem.trim() || 'viaim') + suffix;
}

function wrap(ctx, content, maxWidth) {
  const lines = [];
  for (const paragraph of content.split('\n')) {
    let line = '';
    for (const { segment } of words.segment(paragraph)) {
      if (!line && !segment.trim()) continue;
      if (ctx.measureText(line + segment).width <= maxWidth) {
        line += segment;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!segment.trim()) continue;
      if (ctx.measureText(segment).width <= maxWidth) {
        line = segment;
        continue;
      }
      for (const { segment: character } of graphemes.segment(segment)) {
        if (line && ctx.measureText(line + character).width > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
    }
    if (line) lines.push(line.trimEnd());
  }
  return lines;
}

function layout(ctx, card) {
  const items = [];
  ctx.textBaseline = 'middle';
  let y = 114;
  function useStyle(style) {
    const design = lineProfiles[style];
    const font = design.weight + ' ' + design.size + 'px ' + fontFamilies;
    ctx.font = font;
    ctx.letterSpacing = (design.spacing ?? 0) + 'px';
    return { font, design };
  }
  function line(value, style) {
    if (!value) return;
    const { font, design } = useStyle(style);
    const half = design.height / 2;
    for (const text of wrap(ctx, value, contentWidth)) {
      const metrics = ctx.measureText(text);
      const extraAbove = Math.max(0, Math.ceil(metrics.actualBoundingBoxAscent - half - 1));
      const extraBelow = Math.max(0, Math.ceil(metrics.actualBoundingBoxDescent - half - 1));
      items.push({ text, font, design, baseline: y + half + extraAbove });
      y += design.height + extraAbove + extraBelow;
    }
  }

  const joinedName = card.name || (card.overseas ? 'English name' : '姓名');
  // Older saved shares recorded the bilingual name as a single string.
  const separator = card.overseas ? -1 : joinedName.indexOf('  ');
  const names = card.names ?? (separator < 0 ? [joinedName] :
    [joinedName.slice(0, separator), joinedName.slice(separator + 2)]);
  useStyle('name');
  if (names.length > 1 && ctx.measureText(joinedName).width > contentWidth) {
    names.forEach((name, index) => {
      if (index) y += 3;
      line(name, 'name');
    });
  } else {
    line(joinedName, 'name');
  }
  y += card.overseas ? 8 : 6;
  const title = card.titles.filter(Boolean);
  if (title.length === 0) title.push(card.overseas ? 'English title' : '飞书职位');
  title.forEach((text, index) => {
    if (index) y += 4;
    line(text, card.overseas ? 'titleEn' : 'title');
  });
  y += 28;
  if (card.phones.length || card.email) {
    card.phones.forEach(phone => line(phone, 'phone'));
    if (card.email) {
      if (card.phones.length) y += 6;
      line(card.email, card.overseas ? 'emailEn' : 'email');
    }
  }
  y += 64;
  const bytes = qrBytes(card.qr);
  const qr = bytes ? QRCode.create([{ data: bytes, mode: 'byte' }], {
    errorCorrectionLevel: 'M'
  }).modules : null;
  const qrSize = qr ? Math.max(64, qr.size * qrModule + 2 * qrQuiet) : 64;
  const qrTop = y + (qr ? qrQuiet : 0);
  y += qrSize + 16;
  line(card.company?.toUpperCase(), 'company');
  const addresses = card.addresses ?? (card.address ? [card.address] : []);
  if (card.company && addresses.length) y += 4;
  addresses.forEach((address, index) => {
    if (index) y += 5;
    line(address.toUpperCase(), 'address');
  });
  return { items, qr, qrTop, qrSize, innerBottom: y + 24 };
}

function drawQr(ctx, qr, top, slot) {
  if (!qr) {
    ctx.fillStyle = '#e5e5e5';
    ctx.fillRect(48, top, slot, slot);
    return;
  }
  ctx.fillStyle = '#000000';
  for (let row = 0; row < qr.size; row++) {
    for (let col = 0; col < qr.size; col++) {
      if (qr.get(row, col)) {
        ctx.fillRect(48 + col * qrModule, top + row * qrModule, qrModule, qrModule);
      }
    }
  }
}

export async function renderCard(card, scale) {
  const { items, qr, qrTop, qrSize, innerBottom } = layout(createCanvas(1, 1).getContext('2d'), card);
  const height = innerBottom + 60;
  const canvas = createCanvas(WIDTH * scale, height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, '#ff3b0f');
  gradient.addColorStop(1, '#ffffff');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, height);

  ctx.roundRect(24.25, 32.25, 277.5, innerBottom - 32.5, 12);
  ctx.fillStyle = '#fefbf8';
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.04)';
  ctx.lineWidth = 0.5;
  ctx.stroke();

  const [logo, slogan] = await artwork;
  ctx.drawImage(logo, 48, 59.172, 66, 66 * logo.height / logo.width);
  ctx.drawImage(slogan, (WIDTH - 136.836) / 2, innerBottom + 16, 136.836, 15.4684);
  ctx.textBaseline = 'middle';
  for (const { text, font, design, baseline } of items) {
    ctx.font = font;
    ctx.letterSpacing = (design.spacing ?? 0) + 'px';
    ctx.fillStyle = design.color ?? '#000000';
    ctx.fillText(text, 48, baseline);
  }
  drawQr(ctx, qr, qrTop, qrSize);
  return { png: await canvas.encode('png'), width: WIDTH * scale, height: height * scale };
}
