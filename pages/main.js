import { editor } from '../public/app.js';
import { cardData, defaults, normalizeFields, resolveFields, titleKey } from '../server/fields.js';
import { cardFilename, drawCard, FORMATS } from '../shared/card-layout.js';
import officeConfig from '../config.offices.json';
import titles from '../config.job-titles.json';
import profileForm from './profile.html';

const prefix = 'viaim-business-card:pages:v1:';
const profileKey = prefix + 'profile';
const fieldsKey = prefix + 'fields';
const officeIndex = new Map(officeConfig.offices.map(office => [office.id, office]));
const translations = new Map(Object.entries(titles).map(([name, value]) => [titleKey(name), value]));
const app = document.getElementById('app');

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function profileScreen(profile) {
  app.innerHTML = profileForm;
  app.setAttribute('aria-busy', 'false');
  const form = app.querySelector('form');
  form.elements.name.value = profile?.name ?? '';
  form.elements.email.value = profile?.email ?? '';
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) {
      form.querySelector('[role="alert"]').textContent = '请填写姓名。';
      form.elements.name.focus();
      return;
    }
    try {
      localStorage.setItem(profileKey, JSON.stringify({ name, email: form.elements.email.value.trim() }));
      location.replace(location.pathname);
    } catch {
      form.querySelector('[role="alert"]').textContent = '无法保存资料，请允许本站使用浏览器存储。';
    }
  });
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function image(filename) {
  const asset = new Image();
  asset.src = './assets/' + filename;
  await asset.decode();
  return asset;
}

function openEditor(profile) {
  const artwork = Promise.all([image('viaim-logo.svg'), image('slogan.svg')]);
  let fields = normalizeFields(read(fieldsKey) ?? defaults, officeIndex);

  function resolve(value) {
    return resolveFields(profile, value, officeConfig, translations);
  }
  function compose(value, effective, edition) {
    return cardData(profile, value, effective, officeIndex, officeConfig, edition);
  }
  function data() {
    const effective = resolve(fields);
    return {
      browserOnly: true, profile, effective, fields, draftKey: prefix + 'editor',
      offices: officeConfig.offices, headquarters: officeConfig.headquarters,
      ready: Object.fromEntries(Array.from(FORMATS, edition => [edition, compose(fields, effective, edition).canExport]))
    };
  }
  async function request(path, { method, body } = {}) {
    if (path === '/api/me' && method === 'PUT') {
      const next = normalizeFields(body, officeIndex);
      localStorage.setItem(fieldsKey, JSON.stringify(next));
      fields = next;
      return Response.json(data());
    }
    const preview = path === '/api/me/preview';
    const match = /^\/api\/me\/export\/(domestic|international)\/([234])$/.exec(path);
    if (!preview && !match) throw new Error('此功能需要连接企业名片服务。');
    const value = preview ? normalizeFields(body.fields, officeIndex) : fields;
    const edition = preview ? body.edition : match[1];
    const scale = preview ? body.scale : Number(match[2]);
    const effective = resolve(value);
    const card = compose(value, effective, edition);
    if (!preview && !card.canExport) throw new Error(card.exportIssue);
    const canvas = await drawCard(card, scale, {
      createCanvas, artwork, fontFamilies: '"OPPO Sans", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", Arial, sans-serif'
    });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('浏览器未能生成 PNG，请重试。');
    return new Response(blob, { headers: {
      'Content-Type': 'image/png',
      'X-Card-Width': canvas.width, 'X-Card-Height': canvas.height, 'X-Card-Scale': scale,
      'X-English-Title': encodeURIComponent(effective.englishTitle),
      'X-English-Title-Editable': String(effective.englishTitleEditable),
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(cardFilename(card.name, edition, scale))
    } });
  }

  editor(data(), { request, editProfile: () => location.assign('?profile') });
}

try {
  const profile = read(profileKey);
  if (profile?.name && !new URLSearchParams(location.search).has('profile')) openEditor(profile);
  else profileScreen(profile);
} catch (error) {
  app.textContent = error.message;
  app.setAttribute('aria-busy', 'false');
}
