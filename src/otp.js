// =========================================================================
// Desk Hub · 安全 XML 实体解码与高精准验证码 (OTP) 提取模块 (src/otp.js)
// =========================================================================

'use strict';

function safeFromCodePoint(cp) {
  if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
    return '';
  }
  try {
    return String.fromCodePoint(cp);
  } catch (_) {
    return '';
  }
}

/**
 * 解码 Windows Toast XML 实体（对越界或非法代理对码点安全兜底，永不抛 RangeError）
 */
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

/**
 * 仅在包含验证码上下文时提取 4-8 位数字验证码，排除年份、金额、日期与手机号尾号误判
 */
function extractOtpCode(text) {
  const s = String(text || '');
  if (!/(验证码|校验码|动态码|确认码|安全码|取件码|提货码|口令|code|otp|verification|passcode)/i.test(s)) {
    return null;
  }
  // 1) 紧跟在关键词后的 4-8 位纯数字（如 "验证码：482910" / "code is 839201"）
  const m1 = s.match(/(?:验证码|校验码|动态码|确认码|安全码|口令|verification\s*code|passcode|otp|code)(?:\s*(?:is|为|是))?[^0-9A-Za-z]{0,10}(?<![0-9])(\d{4,8})(?![0-9年月日号元块%])/i);
  if (m1) return m1[1];

  // 2) 前置验证码（如 "849206 是您的登录验证码" / "4821 is your verification code"）
  const m2 = s.match(/(?<![0-9])(\d{4,8})(?![0-9年月日号元块%])[^0-9]{0,14}(?:为您的|是您的|为本次|is\s+your|验证码|校验码|动态码|确认码)/i);
  if (m2) return m2[1];

  // 3) 兜底：含有明确验证码语义时提取独立的 6 位标准数字码（避开时间 12:30:00 或金额）
  const m3 = s.match(/(?:^|[^0-9:.])(\d{6})(?![0-9:.年月日号元块%])/);
  if (m3) return m3[1];

  return null;
}

module.exports = {
  decodeXmlEntities,
  extractOtpCode
};
