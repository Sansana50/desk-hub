// =========================================================================
// Desk Core / Desk Hub · 零依赖 Header 鉴权 SSE 流客户端 (public/js/sse-client.js)
// 使用原生 fetch + ReadableStream 传递 X-DeskCore-Token / X-DeskHub-Token 请求头，
// 彻底淘汰 EventSource URL ?token= 明文查询串，避免口令落入浏览器历史或日志。
// =========================================================================

'use strict';

(function attachDeskSseClient(globalObj) {
  function openDeskSse(url, { token = '', onEvent, onError } = {}) {
    let closed = false;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const headers = { Accept: 'text/event-stream' };
    const cleanTok = String(token || '').trim();
    if (cleanTok) {
      headers['X-DeskHub-Token'] = cleanTok;
      headers['X-DeskCore-Token'] = cleanTok;
    }

    function notifyError(err) {
      if (closed) return;
      closed = true;
      if (typeof onError === 'function') {
        try { onError(err); } catch (_) {}
      }
    }

    if (typeof fetch !== 'function') {
      notifyError(new Error('fetch unavailable'));
      return { close() { closed = true; } };
    }

    (async () => {
      try {
        const resp = await fetch(url, {
          method: 'GET',
          headers,
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined
        });
        if (!resp || !resp.ok || !resp.body || typeof resp.body.getReader !== 'function') {
          if (resp && resp.body && typeof resp.body.cancel === 'function') {
            try { resp.body.cancel().catch(() => {}); } catch (_) {}
          }
          const err = new Error(`SSE HTTP ${resp ? resp.status : 0}`);
          err.status = resp ? resp.status : 0;
          notifyError(err);
          return;
        }
        const reader = resp.body.getReader();
        const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
        let buffer = '';
        let eventName = 'message';
        let dataLines = [];

        function dispatchFrame() {
          if (!dataLines.length) {
            eventName = 'message';
            return;
          }
          const ev = eventName || 'message';
          const payload = dataLines.join('\n');
          eventName = 'message';
          dataLines = [];
          if (typeof onEvent === 'function') {
            try { onEvent(ev, payload); } catch (_) {}
          }
        }

        function processLine(rawLine) {
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
          if (line === '') {
            dispatchFrame();
            return;
          }
          if (line.startsWith(':')) return;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim() || 'message';
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
          }
        }

        try {
          while (!closed) {
            const { value, done } = await reader.read();
            if (done) break;
            const chunkText = typeof value === 'string'
              ? value
              : (decoder ? decoder.decode(value, { stream: true }) : String(value || ''));
            buffer += chunkText;
            let idx;
            while ((idx = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, idx);
              buffer = buffer.slice(idx + 1);
              processLine(line);
            }
          }
          if (!closed) {
            if (decoder) buffer += decoder.decode();
            if (buffer) processLine(buffer);
            dispatchFrame();
            notifyError(new Error('SSE stream ended'));
          }
        } finally {
          try { await reader.cancel(); } catch (_) {}
          try { reader.releaseLock(); } catch (_) {}
        }
      } catch (err) {
        notifyError(err);
      }
    })();

    return {
      close() {
        if (closed) return;
        closed = true;
        if (ctrl) {
          try { ctrl.abort(); } catch (_) {}
        }
      }
    };
  }

  globalObj.openDeskSse = openDeskSse;
})(typeof window !== 'undefined' ? window : globalThis);
