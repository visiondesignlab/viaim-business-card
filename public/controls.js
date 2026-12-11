import { mountSelect } from './cards-select.jsx';
import { emptyPhone, formatNational, getCountries, getCountryCallingCode, parsePhone, phoneDigits } from './phones.js';

const commonRegions = ['CN', 'HK', 'MO', 'TW', 'SG', 'US', 'GB', 'JP', 'KR', 'DE', 'FR', 'AU', 'CA'];
const regionNames = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
const otherRegions = getCountries().filter(code => !commonRegions.includes(code))
  .sort((a, b) => regionNames.of(a).localeCompare(regionNames.of(b), 'zh-Hans'));
const regions = [...commonRegions, ...otherRegions].map(code => ({
  code, dial: '+' + getCountryCallingCode(code), name: regionNames.of(code)
}));

function controlButton(symbol, label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quiet icon-button';
  button.textContent = symbol;
  button.ariaLabel = label;
  button.title = label;
  button.addEventListener('click', action);
  return button;
}

export function phoneControls(list, add, note, fields, effective, change, manualProfile = false) {
  let automatic = fields.phones === null;
  let rows = structuredClone(effective.phones);
  const valid = phone => /^\+[1-9]\d{0,3}$/.test(phone.dial) && phone.number.length >= 5 &&
    phone.number.length + phone.dial.length - 1 <= 18;

  let regionMenus = [];
  const regionOptions = [...regions.map(option => ({
    value: option.code, label: option.dial + ' ' + option.name
  })), { value: 'custom', label: '手动输入区号' }];

  function render() {
    for (const menu of regionMenus) menu.destroy();
    regionMenus = [];
    list.replaceChildren();
    rows.forEach((row, index) => {
      const item = document.createElement('li');
      item.className = 'phone-row control-block';
      const region = document.createElement('div');
      region.className = 'phone-region';
      const regionMenu = mountSelect(region, {
        label: '电话 ' + (index + 1) + ' 区号', value: row.country, size: 'xsmall',
        options: regionOptions, change(country) {
          row.country = country;
          if (country !== 'custom') row.dial = '+' + getCountryCallingCode(country);
          showValues();
          updated();
        }
      });
      regionMenus.push(regionMenu);
      const dial = document.createElement('input');
      dial.type = 'tel';
      dial.inputMode = 'tel';
      dial.maxLength = 5;
      dial.placeholder = '+86';
      dial.ariaLabel = '电话 ' + (index + 1) + ' 手动区号';
      const number = document.createElement('input');
      number.type = 'tel';
      number.inputMode = 'tel';
      number.autocomplete = 'off';
      number.maxLength = 26;
      number.placeholder = '输入电话号码';
      number.ariaLabel = '电话号码 ' + (index + 1);

      function showValues() {
        regionMenu.update({ value: row.country });
        dial.hidden = row.country !== 'custom';
        dial.value = row.dial;
        number.value = formatNational(row);
      }
      showValues();
      function updated(group) {
        automatic = false;
        change(group);
      }
      dial.addEventListener('input', () => {
        const digits = phoneDigits(dial.value).slice(0, 4);
        row.dial = digits ? '+' + digits : '';
        dial.value = row.dial;
        number.value = formatNational(row);
        updated('dial-' + index);
      });
      number.addEventListener('input', () => {
        const original = number.value;
        const digitCount = phoneDigits(original.slice(0, number.selectionStart ?? original.length)).length;
        const pasted = original.trimStart().startsWith('+') && parsePhone(original);
        if (pasted) {
          Object.assign(row, pasted);
          showValues();
        } else {
          row.number = phoneDigits(original).slice(0, 18);
          number.value = formatNational(row);
          const digits = Array.from(number.value.matchAll(/\d/g));
          if (digitCount < digits.length) {
            const position = digitCount ? digits[digitCount - 1].index + 1 : 0;
            number.setSelectionRange(position, position);
          }
        }
        updated('phone-' + index);
      });
      const remove = controlButton('×', '移除电话 ' + (index + 1), () => {
        rows.splice(index, 1);
        render();
        (list.querySelectorAll('input:not([hidden])')[index] || add).focus();
        updated();
      });
      item.append(region, dial, number, remove);
      list.append(item);
    });
    add.disabled = rows.length >= 3;
  }

  add.addEventListener('click', () => {
    if (rows.length >= 3) return;
    automatic = false;
    rows.push(emptyPhone());
    render();
    list.lastElementChild.querySelector('input:not([hidden])')?.focus();
    change();
  });

  render();
  return {
    get values() { return automatic ? null : rows.filter(row => row.number); },
    get preview() { return automatic ? null : rows.filter(valid); },
    get draft() { return automatic ? null : rows; },
    get invalid() { return rows.some(row => row.number && !valid(row)); },
    update(data, reset) {
      if (reset) automatic = data.fields.phones === null;
      if (automatic || reset) {
        rows = structuredClone(data.effective.phones);
        render();
      }
      note.hidden = Boolean(data.profile.phone || rows.length);
      note.textContent = manualProfile ? '请添加联系电话。' : '飞书暂无可读取的手机号，可手动添加。';
    },
    restore(values, data) {
      automatic = values === null;
      rows = structuredClone(values ?? data.effective.defaultPhones);
      render();
      note.hidden = Boolean(data.profile.phone || rows.length);
    }
  };
}

export function officeControls(list, picker, add, auto, note, initial, change) {
  const directory = new Map(initial.offices.map(office => [office.id, office]));
  const headquarters = initial.headquarters ?? initial.offices.find(office => office.label.endsWith(' · 总部'))?.id;
  let data = initial;
  let automatic = data.fields.offices === null;
  let selected = [...data.effective.offices];
  const officeMenu = mountSelect(picker, {
    label: '选择办公地址', placeholder: '选择办公地址',
    change(value) { add.disabled = !value; }
  });

  function render() {
    list.replaceChildren();
    selected.forEach((id, index) => {
      const office = directory.get(id);
      const item = document.createElement('li');
      item.className = 'office-row control-block';
      const description = document.createElement('div');
      const name = document.createElement('strong');
      const address = document.createElement('small');
      name.textContent = office.label;
      address.textContent = office.address;
      description.append(name, address);
      const actions = document.createElement('div');
      actions.className = 'row-actions';
      function move(offset) {
        const target = index + offset;
        if (target < 0 || target >= selected.length) return;
        [selected[index], selected[target]] = [selected[target], selected[index]];
        commit();
        list.children[target]?.querySelector('button:not(:disabled)')?.focus();
      }
      const up = controlButton('↑', '上移 ' + office.label, () => move(-1));
      const down = controlButton('↓', '下移 ' + office.label, () => move(1));
      const remove = controlButton('×', '移除 ' + office.label, () => {
        selected.splice(index, 1);
        commit();
        const next = list.children[index]?.querySelector('button:not(:disabled)');
        if (next) next.focus();
        else officeMenu.focus();
      });
      up.disabled = index === 0;
      down.disabled = index === selected.length - 1;
      actions.append(up, down, remove);
      item.append(description, actions);
      list.append(item);
    });
    const remaining = [...directory.values()].filter(office => !selected.includes(office.id));
    remaining.sort((first, second) => Number(second.id === headquarters) - Number(first.id === headquarters));
    officeMenu.update({
      value: '', disabled: !remaining.length,
      placeholder: remaining.length ? '选择办公地址' : '已选全部地址',
      options: remaining.map(office => ({ value: office.id, label: office.label }))
    });
    add.disabled = true;
    auto.disabled = automatic;
    const city = data.profile.city;
    const automaticallySelected = directory.get(data.effective.defaultOffices[0]);
    note.textContent = automatic
      ? [initial.browserOnly ? '' : (city ? '飞书工作城市 ' + city : '飞书暂无工作城市'), '默认地址 ' + automaticallySelected?.label].filter(Boolean).join(' · ')
      : '地址按上方顺序显示在名片上。';
  }

  function commit() {
    automatic = false;
    render();
    change();
  }

  add.addEventListener('click', () => {
    if (officeMenu.value && !selected.includes(officeMenu.value)) {
      selected.push(officeMenu.value);
      commit();
      officeMenu.focus();
    }
  });
  auto.addEventListener('click', () => {
    automatic = true;
    selected = [...data.effective.defaultOffices];
    render();
    change();
  });
  render();

  return {
    get values() { return automatic ? null : selected; },
    update(next, reset) {
      data = next;
      if (reset) automatic = data.fields.offices === null;
      if (automatic || reset) selected = [...data.effective.offices];
      render();
    },
    restore(values) {
      automatic = values === null;
      selected = (values ?? data.effective.defaultOffices).filter(id => directory.has(id));
      render();
    }
  };
}

export function motionControls(target, stage) {
  const scale = 1.16;
  const parallax = 0.4;
  const rotation = 0.5;
  const key = 'viaim-card-preview-v2';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const touchDevice = navigator.maxTouchPoints > 0 || matchMedia('(any-pointer: coarse)').matches;
  const orientationAPI = window.isSecureContext && touchDevice ? window.DeviceOrientationEvent : null;
  const permissionButton = document.getElementById('enable-tilt');
  const tiltStatus = document.getElementById('tilt-status');
  const backgroundPicker = document.querySelector('.background-picker');
  const needsPermission = typeof orientationAPI?.requestPermission === 'function';
  let tiltAllowed = Boolean(orientationAPI && !needsPermission);
  let hasReading = false;
  let touchPointer;
  let mouseActive = false;
  let sensorOrigin;
  let previewVisible = true;
  let pendingFrame;
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    const backdrop = Array.from(backgroundPicker.querySelectorAll('[name="backdrop"]'))
      .find(input => input.value === saved?.backdrop);
    if (backdrop) backdrop.checked = true;
  } catch { /* The preview also works without browser storage. */ }

  function layout() {
    const zoom = reducedMotion.matches ? 1 : scale;
    // Layout reserves the enlarged size so the image only scales down from its rasterized size.
    stage.style.setProperty('--preview-zoom', zoom);
    target.style.setProperty('--rest-scale', 1 / zoom);
    stage.style.setProperty('--motion-gutter', (reducedMotion.matches ? 12 : 12 + parallax * 9 + rotation * 16) + 'px');
  }

  function updateBackdrop() {
    const backdrop = backgroundPicker.querySelector('[name="backdrop"]:checked').value;
    stage.dataset.backdrop = backdrop;
    try {
      localStorage.setItem(key, JSON.stringify({ backdrop }));
    } catch { /* Browser storage can be disabled. */ }
  }

  function resetPosition() {
    target.removeAttribute('data-hover');
    for (const key of ['--x', '--y', '--rx', '--ry']) target.style.removeProperty(key);
  }

  function move(x, y) {
    target.dataset.hover = 'true';
    const values = { '--x': x * parallax * 9 + 'px', '--y': y * parallax * 9 + 'px',
      '--rx': -y * rotation * 10 + 'deg', '--ry': x * rotation * 10 + 'deg' };
    for (const [key, value] of Object.entries(values)) target.style.setProperty(key, value);
  }

  const limit = value => Math.max(-1, Math.min(1, value));
  function followPointer(event) {
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    move(limit(2 * (event.clientX - rect.left) / rect.width - 1),
      limit(2 * (event.clientY - rect.top) / rect.height - 1));
  }
  target.addEventListener('pointermove', event => {
    if (reducedMotion.matches) return;
    if (event.pointerType === 'mouse') mouseActive = true;
    if (mouseActive && event.pointerType === 'mouse' || touchPointer === event.pointerId) followPointer(event);
  });
  target.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    mouseActive = false;
    sensorOrigin = undefined;
    resetPosition();
  });
  target.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' || hasReading || reducedMotion.matches) return;
    touchPointer = event.pointerId;
    followPointer(event);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    target.addEventListener(type, event => {
      if (touchPointer !== event.pointerId) return;
      touchPointer = undefined;
      resetPosition();
    });
  }

  function updatePermissionButton() {
    permissionButton.hidden = !needsPermission || tiltAllowed || reducedMotion.matches;
  }
  permissionButton.addEventListener('click', async () => {
    permissionButton.disabled = true;
    try {
      tiltAllowed = await orientationAPI.requestPermission() === 'granted';
    } catch {
      tiltAllowed = false;
    } finally {
      permissionButton.disabled = false;
      tiltStatus.textContent = tiltAllowed ? '已开启倾斜预览。' : '无法使用设备传感器，可轻触名片预览动效。';
      tiltStatus.hidden = false;
      updatePermissionButton();
    }
  });
  if (orientationAPI) {
    new IntersectionObserver(([entry]) => {
      previewVisible = entry.isIntersecting;
      if (!previewVisible) {
        sensorOrigin = undefined;
        resetPosition();
      }
    }).observe(target);

    const rotationDelta = (next, original) => ((next - original + 540) % 360) - 180;
    window.addEventListener('deviceorientation', event => {
      if (!tiltAllowed || reducedMotion.matches || !previewVisible || mouseActive || touchPointer != null ||
        !Number.isFinite(event.beta) || !Number.isFinite(event.gamma)) return;
      const screenAngle = screen.orientation?.angle ?? window.orientation ?? 0;
      hasReading = true;
      if (sensorOrigin?.screenAngle !== screenAngle) {
        sensorOrigin = { beta: event.beta, gamma: event.gamma, screenAngle };
        if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
        resetPosition();
        return;
      }
      const across = rotationDelta(event.gamma, sensorOrigin.gamma);
      const along = rotationDelta(event.beta, sensorOrigin.beta);
      const radians = screenAngle * Math.PI / 180;
      const x = (across * Math.cos(radians) + along * Math.sin(radians)) / 18;
      const y = (along * Math.cos(radians) - across * Math.sin(radians)) / 18;
      if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = undefined;
        if (!previewVisible || reducedMotion.matches || mouseActive || touchPointer != null) return;
        if (Math.hypot(x, y) < 0.1) resetPosition();
        else move(limit(x), limit(y));
      });
    }, { passive: true });
    document.addEventListener('visibilitychange', () => {
      sensorOrigin = undefined;
      resetPosition();
    });
  }

  reducedMotion.addEventListener('change', () => {
    sensorOrigin = undefined;
    resetPosition();
    layout();
    updatePermissionButton();
    tiltStatus.hidden = true;
  });
  backgroundPicker.addEventListener('change', updateBackdrop);
  layout();
  updateBackdrop();
  updatePermissionButton();
}
