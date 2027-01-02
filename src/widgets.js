// =========================================================================
// Desk Hub · 自定义 JSON 数据小组件采集与安全点路径提取引擎 (src/widgets.js)
// =========================================================================

'use strict';

const { validateExternalHttpUrl } = require('./security');

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * 零依赖安全提取 JSON 点路径（如 "data.temp"、"items[0].stars"、"result.0.value"）
 * 免疫原型链访问，若 pathExpr 为空则自动选取顶层首个数值/字符串字段
 */
function extractJsonPath(data, pathExpr) {
  if (data == null) return null;
  const expr = String(pathExpr || '').trim();
  if (!expr) {
    if (typeof data === 'number' || typeof data === 'string' || typeof data === 'boolean') {
      return String(data).slice(0, 48);
    }
    if (typeof data === 'object' && !Array.isArray(data)) {
      for (const k of ['value', 'count', 'temp', 'price', 'status', 'total', 'state']) {
        if (Object.prototype.hasOwnProperty.call(data, k) && (typeof data[k] === 'number' || typeof data[k] === 'string')) {
          return String(data[k]).slice(0, 48);
        }
      }
    }
    return null;
  }

  const tokens = expr
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map(s => s.trim())
    .filter(Boolean);

  let cur = data;
  for (const tok of tokens) {
    if (cur == null || typeof cur !== 'object') return null;
    if (FORBIDDEN_KEYS.has(tok)) return null;
    if (Array.isArray(cur)) {
      const idx = parseInt(tok, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return null;
      cur = cur[idx];
    } else if (Object.prototype.hasOwnProperty.call(cur, tok)) {
      cur = cur[tok];
    } else {
      return null;
    }
  }

  if (cur == null) return null;
  if (typeof cur === 'number') {
    return Number.isInteger(cur) ? String(cur) : String(+cur.toFixed(2));
  }
  if (typeof cur === 'string' || typeof cur === 'boolean') {
    return String(cur).trim().slice(0, 48);
  }
  if (Array.isArray(cur)) {
    return String(cur.length);
  }
  return null;
}

/**
 * 创建带 TTL 内存缓存、SSRF 校验与响应体积上限的 Widget 数据拉取器
 */
function createWidgetFetcher({
  fetchFn = globalThis.fetch,
  selfPort = 0,
  allowLocalhost = false,
  allowPrivateLan = true,
  nowFn = () => Date.now(),
  maxResponseBytes = 256 * 1024
} = {}) {
  const cache = new Map();
  const inflight = new Map();

  async function fetchSingleWidget(w, force = false) {
    const id = String(w.id || '');
    const now = nowFn();
    const ttlMs = Math.max(10, Number(w.refreshSec) || 60) * 1000;
    const cacheKey = `${w.url}|${w.jsonPath || ''}`;
    const hit = cache.get(cacheKey);
    if (!force && hit && (now - hit.updatedAt) < ttlMs) {
      return { id, icon: w.icon, label: w.label, unit: w.unit || '', ...hit };
    }

    const urlCheck = validateExternalHttpUrl(w.url, { selfPort, allowLocalhost, allowPrivateLan });
    if (!urlCheck.ok) {
      return { id, icon: w.icon, label: w.label, unit: w.unit || '', ok: false, value: '--', error: urlCheck.msg, updatedAt: now };
    }

    if (inflight.has(cacheKey)) {
      const shared = await inflight.get(cacheKey);
      return { id, icon: w.icon, label: w.label, unit: w.unit || '', ...shared };
    }

    const task = (async () => {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 5000);
      try {
        const r = await fetchFn(urlCheck.url, {
          method: 'GET',
          signal: c.signal,
          redirect: 'error',
          headers: { 'Accept': 'application/json, text/plain;q=0.8', 'User-Agent': 'DeskHub-Widget/3.8' }
        });
        const closeResp = () => {
          if (r && typeof r.destroy === 'function') {
            try { r.destroy(); } catch (_) {}
          } else if (r && r.body && typeof r.body.cancel === 'function') {
            try { r.body.cancel().catch(() => {}); } catch (_) {}
          }
        };
        if (!r.ok) { closeResp(); throw new Error('HTTP ' + r.status); }
        const contentLen = parseInt((r.headers && r.headers.get && r.headers.get('content-length')) || '0', 10);
        if (Number.isFinite(contentLen) && contentLen > maxResponseBytes) { closeResp(); throw new Error('响应体积过大'); }
        const text = await r.text();
        if (text.length > maxResponseBytes) throw new Error('响应体积过大');
        let val = null;
        const trimmed = text.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          const json = JSON.parse(trimmed);
          val = extractJsonPath(json, w.jsonPath);
        } else if (!w.jsonPath) {
          val = trimmed.slice(0, 48);
        }
        const resObj = {
          ok: val !== null && val !== '',
          value: (val !== null && val !== '') ? val : '--',
          error: (val !== null && val !== '') ? '' : '未匹配到字段',
          updatedAt: nowFn()
        };
        cache.set(cacheKey, resObj);
        if (cache.size > 32) {
          const oldest = cache.keys().next().value;
          cache.delete(oldest);
        }
        return resObj;
      } catch (err) {
        const failObj = {
          ok: false,
          value: hit ? hit.value : '--',
          error: err && err.message ? err.message : '请求失败',
          updatedAt: nowFn()
        };
        cache.set(cacheKey, failObj);
        return failObj;
      } finally {
        clearTimeout(t);
        inflight.delete(cacheKey);
      }
    })();

    inflight.set(cacheKey, task);
    const out = await task;
    return { id, icon: w.icon, label: w.label, unit: w.unit || '', ...out };
  }

  async function evaluateWidgets(widgets, force = false) {
    const list = Array.isArray(widgets) ? widgets.slice(0, 4) : [];
    if (!list.length) return [];
    return await Promise.all(list.map(w => fetchSingleWidget(w, force)));
  }

  return {
    fetchSingleWidget,
    evaluateWidgets
  };
}

module.exports = {
  extractJsonPath,
  createWidgetFetcher
};
