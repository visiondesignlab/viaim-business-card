import { cardFilename, drawCard } from '../shared/card-layout.js';

function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function image(filename, assetBase) {
  const asset = new Image();
  asset.src = new URL(filename, assetBase).href;
  await asset.decode();
  return asset;
}

export function cardRenderer(assetBase) {
  let artwork;
  return async function render({ card, edition, scale, englishTitle = '', editable = false }) {
    artwork ??= Promise.all([image('viaim-logo.svg', assetBase), image('slogan.svg', assetBase)]).catch(
      (error) => {
        artwork = null;
        throw error;
      }
    );
    const canvas = await drawCard(card, scale, {
      createCanvas,
      artwork,
      fontFamilies: '"OPPO Sans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", Arial, sans-serif'
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('浏览器未能生成 PNG，请重试。');
    return new Response(blob, {
      headers: {
        'Content-Type': 'image/png',
        'X-Card-Width': canvas.width,
        'X-Card-Height': canvas.height,
        'X-Card-Scale': scale,
        'X-English-Title': encodeURIComponent(englishTitle),
        'X-English-Title-Editable': String(editable),
        'Content-Disposition':
          "attachment; filename*=UTF-8''" + encodeURIComponent(cardFilename(card.name, edition, scale))
      }
    });
  };
}
