import { readFileSync } from 'node:fs';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { drawCard } from '../shared/card-layout.js';
export { cardFilename, FORMATS, SCALES } from '../shared/card-layout.js';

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

export async function renderCard(card, scale) {
  const canvas = await drawCard(card, scale, { createCanvas, artwork, fontFamilies });
  return { png: await canvas.encode('png'), width: canvas.width, height: canvas.height };
}
