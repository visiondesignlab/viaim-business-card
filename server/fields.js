import { pinyin } from 'pinyin-pro';
import { cardUrl } from '../public/qr.js';
import { formatPhone, getCountryCallingCode, isSupportedCountry, parsePhone, phoneDigits } from '../public/phones.js';
import { wechatBytes } from '../public/wechat.js';

export const defaults = Object.freeze({
  chineseTitle: '', englishName: '', manualTitle: null, phones: null, offices: null, qr: null
});

const english = /\p{Script=Latin}/u;
const han = /\p{Script=Han}/u;
const compoundNames = ['欧阳', '司马', '上官', '诸葛', '司徒', '夏侯', '皇甫', '尉迟', '慕容', '令狐', '长孙', '宇文', '东方', '独孤', '南宫'];

function pinyinParts(name) {
  if (!han.test(name)) return [name];
  const value = name.trim().replace(/\s+/g, '');
  const surname = compoundNames.find(item => value.startsWith(item)) || Array.from(value)[0];
  const syllables = part => pinyin(part, { toneType: 'none', type: 'array' }).join('');
  return [surname, value.slice(surname.length)].filter(Boolean).map(syllables)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1));
}

export function pinyinName(name) {
  return pinyinParts(name).join(' ');
}

export const titleKey = title => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function checkedLine(value, max, description) {
  if (typeof value !== 'string' || value.length > max || /\p{Cc}/u.test(value)) {
    throw new Error(description + '格式有误或超过长度限制。');
  }
  return value.trim();
}

function checkedPhone(value) {
  if (!value || typeof value.number !== 'string' || typeof value.dial !== 'string' ||
    typeof value.country !== 'string' || !/^[\d\s().-]*$/.test(value.number)) {
    throw new Error('电话号码格式有误。');
  }
  const number = phoneDigits(value.number);
  if (!number) return null;
  const country = value.country;
  const dial = country === 'custom' ? value.dial.trim() :
    (isSupportedCountry(country) ? '+' + getCountryCallingCode(country) : '');
  if (!/^\+[1-9]\d{0,3}$/.test(dial) || number.length < 5 ||
    number.length + dial.length - 1 > 18) {
    throw new Error('请输入有效的国际区号和电话号码。');
  }
  return { country, dial, number };
}

export function normalizeFields(input, officeIndex, legacy = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('名片信息格式有误。');
  const chineseTitle = checkedLine(input.chineseTitle ?? '', 140, '中文职位');
  const englishName = checkedLine(input.englishName ?? '', 80, '英文姓名');
  if (englishName && (!english.test(englishName) || han.test(englishName))) throw new Error('请填写拉丁字母姓名。');

  let manualTitle = null;
  if (input.manualTitle != null) {
    const title = checkedLine(input.manualTitle.title, 140, '中文职位');
    const value = checkedLine(input.manualTitle.value, 140, '英文职位');
    if (value && (!title || !english.test(value) || han.test(value))) throw new Error('请填写英文职位。');
    if (value) manualTitle = { title, value };
  }

  let phones = input.phones ?? null;
  if (legacy && typeof phones === 'string') phones = phones.split('\n').map(parsePhone).filter(Boolean);
  if (phones !== null) {
    if (!Array.isArray(phones) || phones.length > 3) throw new Error('最多可填写三个电话号码。');
    phones = phones.map(checkedPhone).filter(Boolean);
  }

  let offices = input.offices ?? null;
  if (legacy && input.offices === undefined && typeof input.office === 'string') {
    offices = input.office === '' ? [] : (officeIndex.has(input.office) ? [input.office] : null);
  }
  if (offices !== null) {
    if (!Array.isArray(offices) || offices.length > officeIndex.size || new Set(offices).size !== offices.length ||
      offices.some(id => !officeIndex.has(id))) throw new Error('请选择有效的办公地址，地址不能重复。');
  }

  let qr = input.qr ?? null;
  if (legacy && input.qr === undefined && input.wechat) qr = { kind: 'wechat', value: input.wechat };
  if (qr !== null) {
    if (qr.kind === 'wechat' && wechatBytes(qr.value)) qr = { kind: 'wechat', value: qr.value };
    else if (qr.kind === 'url' && cardUrl(qr.value)) qr = { kind: 'url', value: cardUrl(qr.value) };
    else throw new Error('请上传有效的微信二维码，或输入完整的 HTTP 或 HTTPS 网址。');
  }
  return { chineseTitle, englishName, manualTitle, phones, offices, qr };
}

export function resolveFields(profile, fields, officeConfig, translations) {
  const title = fields.chineseTitle || profile.title || '';
  const automaticTitle = translations.get(titleKey(title)) || (english.test(title) && !han.test(title) ? title : '');
  const manualTitle = fields.manualTitle?.title === title ? fields.manualTitle.value : '';
  const parts = pinyinParts(profile.name || '');
  const directoryPinyin = profile.pinyinName || parts.join(' ');
  const defaultName = profile.englishName || (parts.length === 2 ? `${parts[1]} ${parts[0]}` : directoryPinyin);
  const city = profile.city?.toLowerCase().replace(/市$/, '').trim();
  const officeMatch = city && officeConfig.offices.find(office =>
    [office.city, ...(office.aliases ?? [])].some(label => label.toLowerCase() === city)
  );
  const defaultOffices = [officeMatch?.id || officeConfig.headquarters];
  const defaultPhone = parsePhone(profile.phone);
  const defaultPhones = defaultPhone ? [defaultPhone] : [];
  return {
    chineseTitle: title,
    englishTitle: automaticTitle || manualTitle,
    englishTitleEditable: Boolean(title && !automaticTitle),
    englishName: fields.englishName || defaultName,
    pinyinName: directoryPinyin,
    offices: fields.offices ?? defaultOffices,
    phones: fields.phones ?? defaultPhones,
    defaultName,
    defaultOffices, defaultPhones
  };
}

export function requiredCardDetails(phones, offices, qr) {
  const missing = [];
  if (!phones?.length) missing.push('联系电话');
  if (!offices?.length) missing.push('办公地址');
  if (!qr) missing.push('二维码');
  return missing.length ? '下载和分享前，请补充' + missing.join('、').replace(/、([^、]+)$/, '和$1') + '。' : '';
}

export function cardData(profile, fields, resolved, officeIndex, officeConfig, edition) {
  const overseas = edition === 'international';
  const { chineseTitle, englishTitle, englishName, phones, offices } = resolved;
  const domesticEnglishName = fields.englishName || profile.englishName || resolved.pinyinName;
  const names = overseas ? [englishName].filter(Boolean) : [...new Set([profile.name, domesticEnglishName].filter(Boolean))];
  const name = names.join('  ');
  const exportIssue = requiredCardDetails(phones, offices, fields.qr) ||
    (name && chineseTitle && (!overseas || englishTitle) ? '' : '请先完善该版本的姓名和职位。');
  return {
    name,
    names,
    titles: overseas ? [englishTitle] : [...new Set([chineseTitle, englishTitle].filter(Boolean))],
    canExport: !exportIssue,
    exportIssue,
    phones: phones.map(formatPhone),
    email: profile.email,
    qr: fields.qr,
    company: offices.length ? (overseas ? officeConfig.companyEn : officeConfig.company) : '',
    addresses: offices.map(id => officeIndex.get(id)[overseas ? 'addressEn' : 'address']),
    overseas
  };
}
