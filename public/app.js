import { mountSelect } from './cards-select.jsx';
import { isWeChatTarget } from './wechat.js';
import { cardUrl } from './qr.js';
import { motionControls, officeControls, phoneControls } from './controls.js';
import { cardDraft } from './draft.js';
import { mountLineIcons } from './icons.js';

import { cardRenderer } from './browser-card.js';
const renderCloudCard = cardRenderer(new URL('/assets/', location.origin));

const $ = id => document.getElementById(id);
const app = $('app');
const formatLabel = { domestic: '国内版', international: '海外版' };
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const textFields = ['englishName', 'chineseTitle'];
const signedOutKey = 'viaim-card-signed-out';

function mount(name) {
  $('share-dialog-root').replaceChildren();
  app.replaceChildren($(name + '-view').content.cloneNode(true));
  mountLineIcons(app);
  app.setAttribute('aria-busy', 'false');
}

async function api(path, { body, headers, ...init } = {}) {
  const response = await fetch(path, {
    ...init,
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.error || '操作失败，请稍后重试。'), {
      status: response.status,
      reauthorize: typeof error.reauthorize === 'string' && error.reauthorize.startsWith('/auth/feishu') ? error.reauthorize : ''
    });
  }
  if (response.headers.get('X-Card-Render') === 'canvas') return renderCloudCard(await response.json());
  return response;
}

const json = async (...args) => (await api(...args)).json();
const statusOf = (id, text, blocking = false) => {
  const element = $(id);
  element.classList.toggle('is-blocking', Boolean(text && blocking));
  element.textContent = text;
  element.hidden = !text;
};

async function downloadPng(path, request = api) {
  const result = await request(path);
  const disposition = result.headers.get('Content-Disposition');
  const filename = disposition?.split("filename*=UTF-8''")[1];
  const url = URL.createObjectURL(await result.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename ? decodeURIComponent(filename) : 'viaim-card.png';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function useButton(button, action, onError, refresh = () => {}) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    onError(error);
  } finally {
    button.disabled = false;
    refresh();
  }
}

function entry({ demo, local }, message = '', reauthorize = '') {
  mount('entry');
  $('feishu-login').hidden = demo || local;
  if (reauthorize) $('feishu-login').href = reauthorize;
  $('local-feishu-login').hidden = !local;
  $('demo-login').hidden = !demo;
  if (demo) $('entry-detail').textContent = '使用演示员工资料，体验名片编辑、下载和加密分享。';
  const state = new URLSearchParams(location.search).get('login');
  if (state === 'signed-out' || localStorage.getItem(signedOutKey)) {
    statusOf('entry-status', '已退出登录');
  }
  $('feishu-login').addEventListener('click', () => localStorage.removeItem(signedOutKey));
  if (!demo && !local && !state && !localStorage.getItem(signedOutKey) && /(?:Feishu|Lark)\//i.test(navigator.userAgent)) {
    $('entry-detail').textContent = '正在通过公司飞书验证身份…';
    location.replace(reauthorize || '/auth/feishu');
    return;
  }
  const failures = {
    expired: '本次登录已超时，请重新通过飞书进入。',
    denied: '请使用已开通名片应用的公司飞书账号。',
    unavailable: '暂时无法获取飞书身份或通讯录资料，请稍后再试。'
  };
  $('entry-error').textContent = message || failures[state] || '';
  if (local) {
    $('entry-detail').textContent = '本机试用通过飞书 CLI 授权，完成后会自动进入名片工作台。';
    $('local-feishu-login').addEventListener('click', event => useButton(event.currentTarget, async () => {
      const popup = window.open('about:blank', '_blank');
      if (popup) popup.opener = null;
      statusOf('entry-error', '');
      statusOf('local-feishu-status', '');
      let challenge;
      try {
        challenge = await json('/auth/local/start', { method: 'POST' });
      } catch (error) {
        popup?.close();
        throw error;
      }
      const manualLink = $('local-feishu-link');
      manualLink.href = challenge.url;
      manualLink.hidden = Boolean(popup && !popup.closed);
      $('local-feishu-challenge').hidden = false;
      if (!manualLink.hidden) manualLink.focus();
      else popup.location.replace(challenge.url);
      statusOf('local-feishu-status', '等待飞书授权，完成后自动登录…');
      const deadline = Date.now() + 10 * 60_000;
      while (Date.now() < deadline && $('local-feishu-challenge')) {
        const result = await json('/auth/local/finish', { method: 'POST' });
        if (!result.pending) {
          const data = await json('/api/me');
          popup?.close();
          editor(data);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
      statusOf('local-feishu-status', '');
      throw new Error('本次飞书授权已过期，请重新登录。');
    }, error => {
      statusOf('local-feishu-status', '');
      $('local-feishu-challenge').hidden = true;
      statusOf('entry-error', error.message);
    }));
  }
  $('demo-login').addEventListener('click', event => useButton(event.currentTarget, async () => {
    await api('/api/demo', { method: 'POST' });
    editor(await json('/api/me'));
  }, error => { $('entry-error').textContent = error.message; }));
}

function decodePixels(ctx, width, height) {
  const image = ctx.getImageData(0, 0, width, height);
  const result = window.jsQR(image.data, width, height);
  if (result) return result;

  // Rounded WeChat modules leave narrow white gaps that can split finder patterns.
  const source = image.data;
  const dark = new Uint8Array(width * height);
  for (let index = 0; index < dark.length; index++) {
    const offset = index * 4;
    dark[index] = (source[offset] * 0.299 + source[offset + 1] * 0.587 +
      source[offset + 2] * 0.114) < 150;
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = y * width + x;
      const above = index - width;
      const below = index + width;
      const black = dark[index] || dark[index - 1] || dark[index + 1] ||
        dark[above] || dark[above - 1] || dark[above + 1] ||
        dark[below] || dark[below - 1] || dark[below + 1];
      const offset = index * 4;
      source[offset] = source[offset + 1] = source[offset + 2] = black ? 0 : 255;
    }
  }
  return window.jsQR(source, width, height, { inversionAttempts: 'dontInvert' });
}

function readQr(image) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const longest = Math.max(image.width, image.height);
  for (const limit of [1200, 1900]) {
    const scale = Math.min(1, limit / longest);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const padding = Math.max(16, Math.ceil(Math.max(width, height) * 0.053));
    canvas.width = width + 2 * padding;
    canvas.height = height + 2 * padding;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, padding, padding, width, height);
    const parsed = decodePixels(ctx, canvas.width, canvas.height);
    if (parsed) return Uint8Array.from(parsed.binaryData);
    if (scale === 1) break;
  }
  return null;
}

async function decodeQr(file) {
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('请上传 10 MB 以内的 PNG、JPG 或 WebP 图片。');
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('无法打开这张图，请保存为 PNG 或 JPG 后重试。');
  });
  let bytes;
  try {
    bytes = readQr(image);
  } finally {
    image.close();
  }
  if (!bytes) throw new Error('图片中没有识别到二维码，请上传清晰的微信个人二维码原图。');
  if (!isWeChatTarget(bytes)) throw new Error('识别出的二维码不是受支持的微信链接。请上传微信个人二维码。');
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function editor(initial, browser = null) {
  const editorRequest = browser?.request ?? api;
  const editorJson = async (...args) => (await editorRequest(...args)).json();
  localStorage.removeItem(signedOutKey);
  if (new URLSearchParams(location.search).get('login') === 'signed-out') history.replaceState(null, '', '/');
  mount('editor');
  $('sign-out').hidden = Boolean(browser);
  if (browser) {
    document.querySelector('.heading p').textContent = '资料保存在当前浏览器，可导出国内版或海外版名片。';
    document.querySelector('.sharing-panel').hidden = true;
    $('sync').textContent = '编辑个人资料';
    $('auto-office').textContent = '恢复默认地址';
  }
  const form = $('details');
  let saved = initial;
  const drafts = cardDraft(initial.draftKey);
  let cachedLocally = false;
  let qr = saved.fields.qr;
  let manualTitle = saved.fields.manualTitle ?? null;
  let editableTitleFor = '';
  let edition = 'domestic';
  let imageUrl;
  let dimensions;
  let previewTimer;
  let previewRequest;
  let previewPending = true;
  let saving = false;
  let saveTimer;
  let mutations = Promise.resolve();
  let acknowledged = JSON.stringify(initial.fields);
  let saveError = '';
  let retryDelay = 1500;
  let exporting = false;
  let exportError = '';
  let qrPending = false;
  const motion = $('preview-motion');
  const image = $('preview');
  const chineseTitleInput = form.elements.chineseTitle;
  const titleOutput = $('staff-title-en');
  const titleInput = $('manual-english-title');
  const urlInput = $('qr-url');
  const scaleSelect = mountSelect($('export-scale'), {
    label: '导出清晰度', value: '3', change: actions,
    options: [2, 3, 4].map(scale => ({ value: String(scale), label: '@' + scale + '×' }))
  });
  const fullscreen = $('fullscreen-preview');
  const fullscreenButton = $('open-fullscreen');
  const fullscreenDownload = $('download-fullscreen');
  const fullscreenImage = $('fullscreen-card');
  const stage = $('preview-stage');
  const initializeButton = $('reset-card');
  const undoButton = $('undo-card');
  const redoButton = $('redo-card');

  fullscreenButton.addEventListener('click', () => {
    if (!imageUrl) return;
    $('fullscreen-title').textContent = formatLabel[edition] + '名片预览';
    fullscreenImage.alt = image.alt;
    fullscreenImage.src = imageUrl;
    fullscreen.showModal();
  });
  $('close-fullscreen').addEventListener('click', () => fullscreen.close());
  fullscreen.addEventListener('click', event => {
    if (!event.target.closest('button, img')) fullscreen.close();
  });
  fullscreen.addEventListener('close', () => {
    fullscreenImage.removeAttribute('src');
    requestAnimationFrame(() => fullscreenButton.focus());
  });


  const phones = phoneControls($('phone-list'), $('add-phone'), $('phone-note'),
    saved.fields, saved.effective, change, Boolean(browser));
  const offices = officeControls($('office-list'), $('office-picker'), $('add-office'),
    $('auto-office'), $('office-note'), saved, change);
  motionControls(motion, stage);

  function currentChineseTitle() {
    return chineseTitleInput.value.trim() || saved.profile.title || '';
  }

  function setEnglishTitle(title, editable) {
    const nextEditableTitle = editable ? currentChineseTitle() : '';
    if (nextEditableTitle !== editableTitleFor) {
      editableTitleFor = nextEditableTitle;
      titleInput.value = manualTitle?.title === editableTitleFor ? manualTitle.value : '';
    }
    titleInput.hidden = !editableTitleFor;
    titleOutput.hidden = Boolean(editableTitleFor);
    titleOutput.textContent = editableTitleFor ? '' : (title || '词库暂无对应职位');
  }

  function directory(info) {
    const { profile, effective, checkedAt } = info;
    $('staff-name').textContent = profile.name || '未同步';
    $('staff-pinyin').textContent = effective.pinyinName || '未同步';
    $('staff-email').textContent = profile.email || (browser ? '未填写' : '飞书未返回');
    if (currentChineseTitle() === effective.chineseTitle) {
      setEnglishTitle(effective.englishTitle, effective.englishTitleEditable);
    } else {
      setEnglishTitle('正在匹配…', false);
    }
    if (!browser) $('sync').title = '上次同步 ' + dateTime.format(checkedAt);
    statusOf('directory-note', browser || profile.title ? '' : '飞书未返回职位，可直接填写中文职位。');
  }

  function applySource(info, current = {}) {
    for (const key of textFields) {
      form.elements.namedItem(key).value = current[key] || info.effective[key] || '';
    }
    directory(info);
  }

  applySource(saved);
  phones.update(saved, true);

  function edits(preview = false) {
    const englishName = form.elements.englishName.value.trim();
    const chineseTitle = chineseTitleInput.value.trim();
    return {
      chineseTitle: chineseTitle === saved.profile.title ? '' : chineseTitle,
      englishName: englishName === saved.effective.defaultName && englishName !== saved.fields.englishName ? '' : englishName,
      ...('manualTitle' in saved.fields && { manualTitle }),
      phones: preview ? phones.preview : phones.values,
      offices: offices.values,
      qr
    };
  }
  function isDirty() {
    return JSON.stringify(edits()) !== acknowledged;
  }
  function draftSnapshot() {
    return structuredClone({ ...edits(), phones: phones.draft });
  }
  function updateDraftBase() {
    drafts.replace(draftSnapshot());
    cachedLocally = drafts.persist(saved.fields);
  }
  function actions() {
    const dirty = isDirty();
    const missing = [];
    if (!(phones.preview ?? saved.effective.phones).length) missing.push('联系电话');
    if (!(offices.values ?? saved.effective.offices).length) missing.push('办公地址');
    if (!qr) missing.push('二维码');
    const requirement = urlRequirement() || (missing.length ? (browser ? '下载前，请补充' : '下载和分享前，请补充') + missing.join('、').replace(/、([^、]+)$/, '和$1') + '。' : '');
    const enabled = !requirement && !dirty && !saving && !phones.invalid && !previewPending && !qrPending && dimensions && saved.ready[edition];

    $('export').disabled = !enabled || exporting;
    fullscreenDownload.disabled = !enabled || exporting;
    fullscreenButton.disabled = !imageUrl || previewPending;
    $('create-share').disabled = Boolean(requirement || phones.invalid || qrPending || (!dirty && !saved.ready[edition]));
    initializeButton.disabled = qrPending;
    undoButton.disabled = initializeButton.disabled || !drafts.canUndo;
    redoButton.disabled = initializeButton.disabled || !drafts.canRedo;
    statusOf('save-status', saving ? '正在保存…' :
      (saveError || (dirty ? (cachedLocally ? '草稿已保存在本机' : '等待自动保存…') : '已保存')), Boolean(saveError));
    const needed = edition === 'international' ? '请完善英文姓名和英文职位。' : '请填写中文职位。';
    const note = phones.invalid ? '请检查国际区号和电话号码。' :
      (dirty || saved.ready[edition] ? '' : needed);
    statusOf('export-note', requirement || note, true);
    statusOf('share-requirements', requirement || note, true);
    statusOf('fullscreen-note', exportError || requirement || note, true);
    const scale = Number(scaleSelect.value);
    $('export-dimensions').textContent = dimensions && !previewPending
      ? 'PNG · ' + (dimensions.width * scale) + ' × ' + (dimensions.height * scale) : 'PNG';
  }

  async function updatePreview() {
    const request = new AbortController();
    previewRequest = request;
    try {
      const result = await editorRequest('/api/me/preview', {
        method: 'POST', body: { edition, fields: edits(true), scale: 4 }, signal: request.signal
      });
      const blob = await result.blob();
      if (request.signal.aborted) return;
      const previous = imageUrl;
      imageUrl = URL.createObjectURL(blob);
      image.src = imageUrl;
      image.alt = formatLabel[edition] + '电子名片预览';
      motion.hidden = false;
      $('preview-loading').hidden = true;
      if (previous) URL.revokeObjectURL(previous);
      const englishTitle = decodeURIComponent(result.headers.get('X-English-Title') || '');
      setEnglishTitle(englishTitle, result.headers.get('X-English-Title-Editable') === 'true');
      const scale = Number(result.headers.get('X-Card-Scale') || 2);
      dimensions = {
        width: Number(result.headers.get('X-Card-Width')) / scale,
        height: Number(result.headers.get('X-Card-Height')) / scale
      };
    } catch (error) {
      if (request.signal.aborted) return;
      dimensions = null;
      if (motion.hidden) statusOf('preview-loading', error.message, true);
      else statusOf('form-error', error.message);
    } finally {
      if (!request.signal.aborted) {
        previewPending = false;
        $('preview-stage').setAttribute('aria-busy', 'false');
        actions();
      }
    }
  }

  function refreshPreview() {
    clearTimeout(previewTimer);
    previewRequest?.abort();
    previewPending = true;
    $('preview-stage').setAttribute('aria-busy', 'true');
    actions();
    previewTimer = setTimeout(updatePreview, 200);
  }

  function change(group) {
    saveError = '';
    retryDelay = 1500;
    drafts.record(draftSnapshot(), group);
    cachedLocally = drafts.persist(saved.fields);
    exportError = '';
    statusOf('form-error', '');
    refreshPreview();
    scheduleSave();
  }

  form.addEventListener('input', event => {
    if (event.target === chineseTitleInput && editableTitleFor !== currentChineseTitle()) {
      setEnglishTitle('正在匹配…', false);
    }
    if (textFields.includes(event.target.name)) change(event.target.name);
  });
  titleInput.addEventListener('input', () => {
    const value = titleInput.value.trim();
    manualTitle = value ? { title: editableTitleFor, value } : null;
    change('manual-title');
  });
  function enqueue(action) {
    const result = mutations.then(action);
    mutations = result.catch(() => {});
    return result;
  }

  function scheduleSave(delay = 500) {
    clearTimeout(saveTimer);
    if (!phones.invalid && (isDirty() || saving)) {
      saveTimer = setTimeout(() => flushSave().catch(() => {}), delay);
    }
  }

  function flushSave() {
    clearTimeout(saveTimer);
    return enqueue(async () => {
      while (isDirty()) {
        if (phones.invalid) throw new Error('请检查国际区号和电话号码。');
        const submitted = structuredClone(edits());
        saving = true;
        saveError = '';
        actions();
        try {
          saved = await editorJson('/api/me', { method: 'PUT', body: submitted });
          acknowledged = JSON.stringify(submitted);
          cachedLocally = drafts.persist(saved.fields);
          retryDelay = 1500;
        } catch (error) {
          const transient = !error.status || error.status >= 500 || error.status === 429;
          if (transient) acknowledged = null;
          saveError = '自动保存失败：' + error.message;
          if (transient) {
            scheduleSave(retryDelay);
            retryDelay = Math.min(retryDelay * 2, 30000);
          }
          throw error;
        } finally {
          saving = false;
          actions();
        }
      }
    });
  }

  window.addEventListener('online', () => scheduleSave(0));
  form.addEventListener('submit', event => {
    event.preventDefault();
    flushSave().catch(() => {});
  });

  $('sync').addEventListener('click', event => useButton(event.currentTarget, () => enqueue(async () => {
    statusOf('form-error', '');
    if (browser) {
      browser.editProfile();
      return;
    }
    const result = await editorJson('/api/me/sync', { method: 'POST' });
    const current = edits();
    saved = result;
    acknowledged = JSON.stringify(saved.fields);
    applySource(saved, current);
    phones.update(saved, false);
    offices.update(saved, false);
    updateDraftBase();
    refreshPreview();
    scheduleSave();
  }), error => {
    if (error.reauthorize) {
      location.assign(error.reauthorize);
      return;
    }
    statusOf('form-error', error.message);
  }));

  document.querySelector('.preview-header [aria-label="名片版本"]').addEventListener('change', event => {
    edition = event.target.value;
    refreshPreview();
  });

  async function download() {
    const scale = Number(scaleSelect.value);
    exporting = true;
    exportError = '';
    actions();
    statusOf('form-error', '');
    try {
      await flushSave();
      await downloadPng('/api/me/export/' + edition + '/' + scale, editorRequest);
    } catch (error) {
      exportError = error.message;
      statusOf('form-error', error.message);
    } finally {
      exporting = false;
      actions();
    }
  }
  $('export').addEventListener('click', download);
  fullscreenDownload.addEventListener('click', download);

  const input = $('qr-file');
  const upload = $('upload-qr');
  const source = form.elements['qr-source'];
  source.value = qr?.kind || 'wechat';
  urlInput.value = qr?.kind === 'url' ? qr.value : '';

  const presetButtons = form.querySelectorAll('[data-qr-preset]');

  function urlRequirement() {
    if (form.elements['qr-source'].value !== 'url') return '';
    const url = cardUrl(urlInput.value);
    if (!url) return '请输入有效网址，补全后最多 256 字节。';
    return qr?.kind === 'url' && qr.value === url ? '' : '请先生成当前网址的二维码。';
  }

  function showQr() {
    $('wechat-controls').hidden = source.value !== 'wechat';
    $('url-controls').hidden = source.value !== 'url';
    $('remove-qr').hidden = !qr;
    $('qr-label').textContent = qr?.kind === 'wechat' ? '替换微信个人二维码' : '上传微信个人二维码';
    const current = qr?.kind === 'wechat' ? '名片显示微信个人码。' :
      (qr?.kind === 'url' ? '名片显示网址二维码。' : '名片可显示一个二维码。');
    const requirement = urlRequirement();
    urlInput.setAttribute('aria-invalid', String(source.value === 'url' && !cardUrl(urlInput.value)));
    statusOf('qr-status', requirement || current, Boolean(requirement));
  }

  async function acceptQr(file) {
    if (!file || qrPending) return;
    qrPending = true;
    source[0].closest('fieldset').disabled = true;
    for (const button of [upload, $('remove-qr'), $('apply-url'), ...presetButtons]) button.disabled = true;
    actions();
    statusOf('form-error', '');
    statusOf('qr-status', '正在识别二维码…');
    try {
      qr = { kind: 'wechat', value: await decodeQr(file) };
      source.value = 'wechat';
      showQr();
      change();
    } catch (error) {
      showQr();
      statusOf('form-error', error.message);
    } finally {
      qrPending = false;
      source[0].closest('fieldset').disabled = false;
      for (const button of [upload, $('remove-qr'), $('apply-url'), ...presetButtons]) button.disabled = false;
      actions();
    }
  }

  function refreshQrControls() {
    showQr();
    actions();
  }
  for (const radio of source) radio.addEventListener('change', refreshQrControls);
  urlInput.addEventListener('input', refreshQrControls);
  upload.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    acceptQr(input.files[0]);
    input.value = '';
  });
  upload.addEventListener('dragover', event => {
    event.preventDefault();
    upload.classList.add('dragging');
  });
  upload.addEventListener('dragleave', () => upload.classList.remove('dragging'));
  upload.addEventListener('drop', event => {
    event.preventDefault();
    upload.classList.remove('dragging');
    acceptQr(event.dataTransfer.files[0]);
  });
  function useUrl() {
    const url = cardUrl(urlInput.value);
    if (!url) {
      refreshQrControls();
      return;
    }
    qr = { kind: 'url', value: url };
    urlInput.value = url;
    showQr();
    change();
  }
  for (const preset of presetButtons) {
    preset.addEventListener('click', () => {
      source.value = 'url';
      urlInput.value = preset.dataset.qrPreset;
      useUrl();
    });
  }
  $('apply-url').addEventListener('click', useUrl);
  urlInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      useUrl();
    }
  });
  $('remove-qr').addEventListener('click', () => {
    qr = null;
    urlInput.value = '';
    showQr();
    change();
  });
  function applyDraft(fields) {
    chineseTitleInput.value = fields.chineseTitle || saved.profile.title || '';
    form.elements.englishName.value = fields.englishName || saved.effective.defaultName;
    manualTitle = fields.manualTitle ?? null;
    editableTitleFor = '';
    directory(saved);
    phones.restore(fields.phones, saved);
    offices.restore(fields.offices);
    qr = fields.qr;
    source.value = qr?.kind || 'wechat';
    urlInput.value = qr?.kind === 'url' ? qr.value : '';
    showQr();
  }

  const cached = drafts.read(saved.fields);
  try {
    if (cached) applyDraft(cached);
  } catch {
    applyDraft(saved.fields);
  }
  showQr();
  updateDraftBase();

  initializeButton.addEventListener('click', () => {
    applyDraft({ chineseTitle: '', englishName: '', manualTitle: null, phones: null, offices: null, qr: null });
    change();
  });
  for (const [button, direction] of [[undoButton, 'undo'], [redoButton, 'redo']]) {
    button.addEventListener('click', () => {
      const fields = drafts.go(direction);
      if (!fields) return;
      applyDraft(fields);
      change();
      if (button.disabled) (direction === 'undo' ? redoButton : undoButton).focus();
    });
  }

  if (!browser) setupSharing(() => edition, saved.publicSharing, flushSave);
  scheduleSave();
  refreshPreview();
}

function newPassword() {
  return Array.from(crypto.getRandomValues(new Uint8Array(9)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

async function copy(input) {
  try {
    await navigator.clipboard.writeText(input.value);
    return true;
  } catch {
    input.focus();
    input.select();
    return false;
  }
}

function setupSharing(currentEdition, publicSharing, flushSave) {
  const root = $('share-dialog-root');
  root.append($('share-dialog-view').content.cloneNode(true));
  mountLineIcons(root);
  const dialog = $('share-dialog');
  const form = $('share-form');
  const visibility = form.elements.visibility;
  const passwordInput = $('share-password');
  $('share-visibility-field').hidden = !publicSharing;
  function showShareMode() {
    const encrypted = visibility.value === 'encrypted';
    $('share-password-field').hidden = !encrypted;
    passwordInput.required = encrypted;
    passwordInput.disabled = !encrypted;
  }
  form.addEventListener('change', event => {
    if (event.target.name === 'visibility') showShareMode();
  });
  const shareDays = mountSelect($('share-days'), {
    label: '有效期', value: '7',
    options: [1, 7, 30].map(days => ({ value: String(days), label: days + ' 天' }))
  });
  let edition;
  async function shares() {
    try {
      const items = await json('/api/me/shares');
      const list = $('share-list');
      list.replaceChildren();
      list.hidden = !items.length;
      for (const share of items) {
        const row = document.createElement('li');
        const label = document.createElement('div');
        const title = document.createElement('strong');
        const expiry = document.createElement('small');
        title.textContent = formatLabel[share.edition];
        const mode = share.visibility === 'public' ? '公开访问' : '加密链接';
        expiry.textContent = mode + ' · ' + dateTime.format(share.expires) + ' 到期';
        label.append(title, expiry);
        const revoke = document.createElement('button');
        revoke.className = 'quiet';
        revoke.type = 'button';
        revoke.textContent = '撤销';
        revoke.setAttribute('aria-label', '撤销' + formatLabel[share.edition] + '链接');
        revoke.addEventListener('click', () => useButton(revoke, async () => {
          await api('/api/me/shares/' + share.id, { method: 'DELETE' });
          await shares();
          statusOf('share-status', '链接已撤销。');
          $('create-share').focus();
        }, error => statusOf('share-status', error.message, true)));
        const copyLink = document.createElement('button');
        copyLink.className = 'quiet';
        copyLink.type = 'button';
        copyLink.textContent = '复制链接';
        copyLink.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(share.url);
            statusOf('share-status', '链接已复制。');
          } catch {
            statusOf('share-status', '复制失败，请检查浏览器的剪贴板权限。', true);
          }
        });
        const actions = document.createElement('div');
        actions.className = 'share-row-actions';
        actions.append(copyLink, revoke);
        row.append(label, actions);
        list.append(row);
      }
    } catch (error) {
      statusOf('share-status', error.message, true);
    }
  }

  $('create-share').addEventListener('click', () => {
    edition = currentEdition();
    form.reset();
    shareDays.update({ value: '7' });
    visibility.value = publicSharing ? 'public' : 'encrypted';
    showShareMode();
    form.hidden = false;
    $('share-result').hidden = true;
    dialog.setAttribute('aria-labelledby', 'dialog-title');
    $('share-password').value = newPassword();
    $('share-edition').textContent = '分享当前的' + formatLabel[edition] + '名片。';
    statusOf('share-error', '');
    dialog.showModal();
  });
  $('generate-password').addEventListener('click', () => { $('share-password').value = newPassword(); });
  $('close-dialog').addEventListener('click', () => dialog.close());
  $('close-result').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const { top, right, bottom, left } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    $('share-password').value = '';
    $('generated-link').value = '';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const mode = visibility.value;
    const password = mode === 'encrypted' ? passwordInput.value : undefined;
    const days = Number(shareDays.value);
    useButton($('confirm-share'), async () => {
      statusOf('share-error', '');
      await flushSave();
      const result = await json('/api/me/shares', { method: 'POST', body: { edition, visibility: mode, password, days } });
      if (dialog.open) {
        const link = new URL(result.url);
        if (password && !link.hash) link.hash = new URLSearchParams({ pwd: password }).toString();
        $('generated-link').value = link.href;
        statusOf('copy-status', '');
        form.hidden = true;
        $('share-result').hidden = false;
        dialog.setAttribute('aria-labelledby', 'share-result-title');
        $('copy-link').focus();
      }
      await shares();
    }, error => statusOf('share-error', error.message));
  });
  $('copy-link').addEventListener('click', async () => {
    const copied = await copy($('generated-link'));
    statusOf('copy-status', copied ? '分享链接已复制。' : '已选中分享链接，可以手动复制。');
  });
  shares();
}

async function guest() {
  mount('guest');
  mountLineIcons(document.querySelector('.topbar'));
  const path = location.pathname;
  const form = $('unlock-form');
  const image = $('guest-image');
  const download = $('download-guest');
  async function unlock(downloadable) {
    const response = await api(path + '/image');
    const url = URL.createObjectURL(await response.blob());
    $('locked').hidden = true;
    $('unlocked').hidden = false;
    download.hidden = false;
    download.disabled = downloadable !== true;
    statusOf('guest-download-note', downloadable === undefined
      ? '此链接由旧版生成，请联系分享者在新版重新创建链接以下载高清名片。'
      : downloadable === false ? '这张名片的资料未填完整，暂不可下载。' : '', true);
    image.src = url;
    window.addEventListener('pagehide', () => URL.revokeObjectURL(url), {once: true});
  }
  function unlockFromResponse(response) {
    const allowed = response.headers.get('X-Card-Downloadable');
    return unlock(allowed === null ? undefined : allowed === 'true');
  }
  download.addEventListener('click', () => useButton(download, async () => {
    statusOf('guest-download-note', '');
    await downloadPng(path + '/download');
  }, error => statusOf('guest-download-note', error.message, true)));
  image.addEventListener('error', () => {
    $('locked').hidden = false;
    $('unlocked').hidden = true;
    download.hidden = true;
    statusOf('unlock-error', '名片暂时无法显示，请重新验证密码。');
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const password = $('unlock-password').value;
    statusOf('unlock-error', '');
    useButton(form.querySelector('button'), async () => {
      const response = await api(path + '/access', { method: 'POST', body: { password } });
      form.reset();
      await unlockFromResponse(response);
    }, error => statusOf('unlock-error', error.message));
  });
  try {
    const access = await json(path + '/access');
    if (access.unlocked) {
      await unlock(access.downloadable);
    } else {
      const password = new URLSearchParams(location.hash.slice(1)).get('pwd');
      if (!password || password.length < 10 || password.length > 72) {
        $('locked').hidden = false;
        return;
      }
      await unlockFromResponse(await api(path + '/access', { method: 'POST', body: { password } }));
    }
  } catch (error) {
    $('locked').hidden = false;
    statusOf('unlock-error', error.message);
    if (error.status === 404) form.querySelector('button').disabled = true;
  }
}

export async function start() {
  if (location.pathname.startsWith('/s/')) {
    await guest();
    return;
  }
  const config = await json('/api/config');
  const signedOut = new URLSearchParams(location.search).get('login') === 'signed-out';
  if (signedOut && !localStorage.getItem(signedOutKey)) {
    localStorage.setItem(signedOutKey, '1');
    await api('/api/sign-out', { method: 'POST' }).catch(() => {});
  }
  $('demo-indicator').hidden = !config.demo;
  $('sign-out').addEventListener('click', event => useButton(event.currentTarget, async () => {
    await api('/api/sign-out', { method: 'POST' });
    localStorage.setItem(signedOutKey, '1');
    location.replace('/?login=signed-out');
  }, error => statusOf('form-error', error.message)));
  if (signedOut || localStorage.getItem(signedOutKey)) {
    entry(config);
    return;
  }
  try {
    editor(await json('/api/me'));
  } catch (error) {
    if (error.status === 401 && config.resume) {
      try {
        await api('/auth/local/resume', { method: 'POST' });
        editor(await json('/api/me'));
        return;
      } catch {
        // A previous browser session may have expired while the preview was updating.
      }
    }
    entry(config, error.status === 401 && !error.reauthorize ? '' : error.message, error.reauthorize);
  }
}
