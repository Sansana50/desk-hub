// =========================================================================
// Desk Hub · 抗代理漂移智能天气定位与 Open-Meteo 气象解析模块 (src/weather.js)
// =========================================================================

'use strict';

function mapWmoWeather(code, isDay) {
  const c = Number(code);
  const night = isDay === 0;
  if (c === 0) return { text: night ? '晴夜' : '晴朗', icon: night ? '🌙' : '☀️' };
  if (c === 1) return { text: '大部晴朗', icon: night ? '🌙' : '🌤️' };
  if (c === 2) return { text: '多云', icon: night ? '☁️' : '⛅' };
  if (c === 3) return { text: '阴天', icon: '☁️' };
  if (c === 45 || c === 48) return { text: '有雾', icon: '🌫️' };
  if (c >= 51 && c <= 55) return { text: c === 51 ? '微雨' : '细雨', icon: '🌦️' };
  if (c === 56 || c === 57) return { text: '冻毛毛雨', icon: '🌧️' };
  if (c === 61) return { text: '小雨', icon: '🌧️' };
  if (c === 63) return { text: '中雨', icon: '🌧️' };
  if (c === 65) return { text: '大雨', icon: '⛈️' };
  if (c === 66 || c === 67) return { text: '冻雨', icon: '🌧️' };
  if (c >= 71 && c <= 77) return { text: c === 71 ? '小雪' : '降雪', icon: '❄️' };
  if (c >= 80 && c <= 82) return { text: '阵雨', icon: '🌦️' };
  if (c === 85 || c === 86) return { text: '阵雪', icon: '🌨️' };
  if (c >= 95) return { text: '雷阵雨', icon: '⛈️' };
  return { text: '多云', icon: '⛅' };
}

function isChinaTimezone(tz) {
  const s = String(tz || (() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { return ''; }
  })() || '');
  return /^Asia\/(Shanghai|Chongqing|Harbin|Urumqi|Beijing)$/i.test(s);
}

function cleanCityName(raw) {
  return String(raw || '本地').trim().replace(/市$/, '') || '本地';
}

/**
 * 自动 IP 地理定位（抗系统代理漂移增强）：
 * 若本机位于中国时区 (Asia/Shanghai)，优先确保拿到国内真实城市坐标，避免代理节点把天气定位带到新加坡/美日机房
 */
async function resolveAutoLocation(fetchJson, { timeZone } = {}) {
  const expectCn = isChinaTimezone(timeZone);
  let foreignFallback = null;

  // 1) 中国时区下优先尝试国内免代理友好的直连 IP 定位源（太平洋/高德公网归属地 -> 再 geocode 经纬度）
  if (expectCn) {
    try {
      const cnData = await fetchJson('https://whois.pconline.com.cn/ipJson.jsp?json=true', 3200);
      if (cnData && cnData.city) {
        const geo = await geocodeCity(cleanCityName(cnData.city), fetchJson);
        if (geo) return geo;
      }
    } catch (_) {}
  }

  // 2) HTTPS ipwho.is
  try {
    const g1 = await fetchJson('https://ipwho.is/?lang=zh-CN', 4200);
    if (g1 && g1.success && typeof g1.latitude === 'number' && typeof g1.longitude === 'number') {
      const item = { city: cleanCityName(g1.city || g1.region), lat: g1.latitude, lon: g1.longitude, country: g1.country_code || '' };
      if (!expectCn || item.country === 'CN') return item;
      foreignFallback = item;
    }
  } catch (_) {}

  // 3) ip-api.com 兜底
  try {
    const g2 = await fetchJson('http://ip-api.com/json/?lang=zh-CN', 4200);
    if (g2 && g2.status === 'success' && typeof g2.lat === 'number' && typeof g2.lon === 'number') {
      const item = { city: cleanCityName(g2.city || g2.regionName), lat: g2.lat, lon: g2.lon, country: g2.countryCode || '' };
      if (!expectCn || item.country === 'CN') return item;
      if (!foreignFallback) foreignFallback = item;
    }
  } catch (_) {}

  return foreignFallback;
}

async function geocodeCity(name, fetchJson) {
  const q = String(name || '').trim();
  if (!q) return null;
  const u = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=zh&format=json`;
  const data = await fetchJson(u, 5500);
  if (data && Array.isArray(data.results) && data.results.length) {
    const cn = data.results.find(r => r.country_code === 'CN') || data.results[0];
    return {
      city: cleanCityName(cn.name || q),
      lat: cn.latitude,
      lon: cn.longitude
    };
  }
  return null;
}

module.exports = {
  mapWmoWeather,
  isChinaTimezone,
  resolveAutoLocation,
  geocodeCity
};
