import { AsYouType, getCountries, getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js/min';

export { getCountries, getCountryCallingCode, isSupportedCountry };

export const phoneDigits = value => value.normalize('NFKC').replace(/\D/g, '');
export const emptyPhone = () => ({ country: 'CN', dial: '+86', number: '' });

export function parsePhone(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.trim().normalize('NFKC');
  const parsed = parsePhoneNumberFromString(normalized, 'CN');
  if (parsed) {
    return {
      country: parsed.country || 'custom',
      dial: '+' + parsed.countryCallingCode,
      number: parsed.nationalNumber
    };
  }
  const international = normalized.match(/^(\+[1-9]\d{0,3})[\s-]+(.+)$/);
  if (international) {
    const number = phoneDigits(international[2]);
    return number ? { country: 'custom', dial: international[1], number } : null;
  }
  const number = phoneDigits(normalized);
  return number ? { ...emptyPhone(), number } : null;
}

export function formatNational(phone) {
  if (!phone.number) return '';
  try {
    const formatter = new AsYouType(phone.country === 'custom'
      ? { defaultCallingCode: phone.dial.slice(1) } : phone.country);
    return formatter.input(phone.number).replace(/[()-]/g, ' ').replace(/\s+/g, ' ').trim();
  } catch {
    return phone.number;
  }
}

export function formatPhone(phone) {
  return [phone.dial, formatNational(phone)].filter(Boolean).join(' ');
}
