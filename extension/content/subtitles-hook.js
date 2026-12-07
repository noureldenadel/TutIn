// content/subtitles-hook.js
// TunePlay MAIN-world Passive Subtitle Sniffer
// Observes subtitle fetches (.vtt, .srt, .ttml, YouTube timedtext) & YouTube caption tracks
// without altering or delaying host page requests.

(function () {
  'use strict';

  if (window.__TUNEPLAY_SUB_HOOK__) return;
  window.__TUNEPLAY_SUB_HOOK__ = true;

  const MSG_SOURCE = 'tuneplay-subtitles';
  const SUB_URL_RE = /(\.(vtt|webvtt|srt|ttml|dfxp)(\?|$|#)|\/api\/timedtext\b|subtitle|caption|closedcaption|texttrack)/i;
  const SUB_MIME_RE = /(text\/vtt|application\/x-subrip|application\/ttml\+xml|text\/srt)/i;
  const DEBUG_URL_RE = /(\.(vtt|webvtt|srt|ttml|dfxp)(\?|$|#)|\.m3u8(\?|$|#)|\/api\/timedtext\b|subtitle|caption|closedcaption|texttrack)/i;
  const MEDIA_SKIP_RE = /\.(mp4|m4s|m4a|m4v|ts|webm|mkv|mp3|aac|ogg|jpg|jpeg|png|webp|avif|gif|woff2?|css|js)(\?|$)/i;
  const THUMBNAIL_URL_RE = /(?:^|[/._-])(thumbnails?|thumbs?|sprites?|storyboards?|trickplay|bif)(?:[/._-]|$)/i;
  const bufferedPayloads = [];
  const MAX_BUFFERED = 80;
  const debugEvents = [];
  const MAX_DEBUG_EVENTS = 80;

  function resolveRelativeUrl(rawUri, baseUrl) {
    if (!rawUri || typeof rawUri !== 'string') return '';
    try {
      return new URL(rawUri.trim(), baseUrl).href;
    } catch {
      return '';
    }
  }

  function parseHlsAttributes(attrStr) {
    const attrs = {};
    if (!attrStr || typeof attrStr !== 'string') return attrs;
    const re = /([A-Z0-9-]+)=("(?:[^"\\]|\\.)*"|[^,]*)/gi;
    let match;
    while ((match = re.exec(attrStr)) !== null) {
      const key = match[1].toUpperCase();
      let val = match[2] || '';
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      }
      attrs[key] = val;
    }
    return attrs;
  }

  function looksLikeThumbnailVtt(url, text) {
    if (THUMBNAIL_URL_RE.test(String(url || ''))) return true;
    if (!text || typeof text !== 'string') return false;
    const slice = text.slice(0, 8000);
    if (/#xywh=/i.test(slice)) return true;
    const imageLines = slice.match(/^[^\r\n]+\.(?:jpg|jpeg|png|webp|avif)(?:\?[^\r\n]*)?(?:#[^\r\n]*)?$/gim);
    return Boolean(imageLines && imageLines.length >= 2);
  }

  function parseHlsMasterSubtitleTracks(masterUrl, text) {
    if (!text || typeof text !== 'string') return [];
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const results = [];
    const seen = new Set();

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('#EXT-X-MEDIA:')) continue;
      const attrs = parseHlsAttributes(line.slice('#EXT-X-MEDIA:'.length));
      const type = (attrs.TYPE || '').toUpperCase();
      if (type !== 'SUBTITLES' && type !== 'CLOSED-CAPTIONS') continue;
      if (!attrs.URI) continue;
      const playlistUrl = resolveRelativeUrl(attrs.URI, masterUrl);
      if (!playlistUrl || THUMBNAIL_URL_RE.test(playlistUrl) || seen.has(playlistUrl)) continue;
      seen.add(playlistUrl);
      results.push({
        playlistUrl,
        lang: attrs.LANGUAGE || '',
        label: attrs.NAME || '',
        isDefault: (attrs.DEFAULT || '').toUpperCase() === 'YES',
        isAutoSelect: (attrs.AUTOSELECT || '').toUpperCase() === 'YES',
        masterUrl: String(masterUrl || '')
      });
    }
    return results;
  }

  function parseHlsSubtitleSegments(playlistUrl, text) {
    if (!text || typeof text !== 'string') return [];
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!normalized.trimStart().startsWith('#EXTM3U')) return [];
    if (/#EXT-X-STREAM-INF/i.test(normalized)) return [];

    const lines = normalized.split('\n');
    const segments = [];
    const seen = new Set();

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const resolved = resolveRelativeUrl(line, playlistUrl);
      if (!resolved || seen.has(resolved)) continue;
      if (THUMBNAIL_URL_RE.test(resolved) || MEDIA_SKIP_RE.test(resolved)) continue;
      if (!/\.(?:vtt|webvtt|srt|ttml|dfxp)(\?|$|#)/i.test(resolved)) continue;
      seen.add(resolved);
      segments.push(resolved);
    }
    return segments;
  }

  function pushBufferedPayload(payload) {
    if (bufferedPayloads.length >= MAX_BUFFERED) {
      bufferedPayloads.shift();
    }
    bufferedPayloads.push(payload);
    try {
      window.postMessage(payload, '*');
    } catch {}
  }

  function extractSubtitleLinks(text) {
    if (!text || typeof text !== 'string') return [];
    const slice = text.slice(0, 24000);
    const links = new Set();
    const absRe = /https?:\/\/[^\s"'<>\\]+\.(?:vtt|srt|ttml|dfxp|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
    let m;
    while ((m = absRe.exec(slice)) !== null && links.size < 6) {
      links.add(m[0]);
    }
    const relRe = /(?:^|[\r\n"'])([^#\s"'<>\\]+\.(?:vtt|srt|ttml|dfxp)(?:\?[^\s"'<>\\]*)?)/gi;
    while ((m = relRe.exec(slice)) !== null && links.size < 6) {
      links.add(m[1]);
    }
    return Array.from(links);
  }

  function recordDebugEvent(entry) {
    const item = {
      ts: Date.now(),
      ...entry
    };
    if (debugEvents.length >= MAX_DEBUG_EVENTS) {
      debugEvents.shift();
    }
    debugEvents.push(item);
    try {
      window.postMessage({
        source: MSG_SOURCE,
        type: 'SUBTITLE_DEBUG_EVENT',
        entry: item
      }, '*');
    } catch {}
  }

  function looksLikeSubtitleUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (MEDIA_SKIP_RE.test(url)) return false;
    return SUB_URL_RE.test(url);
  }

  function looksLikeSubtitleBody(text) {
    if (!text || text.length < 10 || text.length > 5 * 1024 * 1024) return false;
    const head = text.slice(0, 600).trim();
    if (head.startsWith('WEBVTT')) return true;
    if (/^\d+\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(head)) return true;
    if (head.includes('<transcript>') || head.includes('<timedtext') || head.includes('<tt ') || head.includes('<tt>')) return true;
    if (head.startsWith('{') && head.includes('"events"') && head.includes('"tStartMs"')) return true;
    return false;
  }

  function emitSubtitlePayload(url, text, label, lang) {
    if (!looksLikeSubtitleBody(text)) return;
    if (looksLikeThumbnailVtt(url, text)) return;
    const payload = {
      source: MSG_SOURCE,
      type: 'SUBTITLE_DATA',
      url: String(url || ''),
      text,
      label: label || '',
      lang: lang || ''
    };

    // Buffer early subtitle fetches made before content scripts reach document_idle
    pushBufferedPayload(payload);
  }

  function inspectNetworkPayload(kind, url, contentType, text) {
    if (looksLikeThumbnailVtt(url, text)) {
      recordDebugEvent({
        kind,
        status: 'skipped-thumbnails',
        url: String(url || ''),
        contentType: contentType || '',
        bytes: text ? text.length : 0
      });
      return;
    }

    const head = String(text || '').slice(0, 400).trim();
    const isM3u8 = head.startsWith('#EXTM3U') || /\.m3u8(\?|$|#)/i.test(String(url || ''));
    if (isM3u8) {
      const masterTracks = parseHlsMasterSubtitleTracks(url, text);
      if (masterTracks.length > 0) {
        recordDebugEvent({
          kind,
          status: 'captured-hls-master',
          url: String(url || ''),
          contentType: contentType || '',
          bytes: text ? text.length : 0,
          links: masterTracks.slice(0, 6).map((t) => t.playlistUrl),
          preview: `${masterTracks.length} subtitle tracks`
        });
        pushBufferedPayload({
          source: MSG_SOURCE,
          type: 'SUBTITLE_HLS_MASTER',
          masterUrl: String(url || ''),
          tracks: masterTracks
        });
        return;
      }

      const segments = parseHlsSubtitleSegments(url, text);
      if (segments.length > 0) {
        recordDebugEvent({
          kind,
          status: 'captured-hls-playlist',
          url: String(url || ''),
          contentType: contentType || '',
          bytes: text ? text.length : 0,
          links: segments.slice(0, 6),
          preview: `${segments.length} segments`
        });
        pushBufferedPayload({
          source: MSG_SOURCE,
          type: 'SUBTITLE_HLS_PLAYLIST',
          playlistUrl: String(url || ''),
          segments
        });
        return;
      }
    }

    if (looksLikeSubtitleBody(text)) {
      recordDebugEvent({
        kind,
        status: 'captured',
        url: String(url || ''),
        contentType: contentType || '',
        bytes: text.length,
        preview: text.slice(0, 140).replace(/\s+/g, ' ').trim()
      });
      emitSubtitlePayload(url, text);
      return;
    }

    const links = extractSubtitleLinks(text);
    const status = isM3u8
      ? 'skipped-m3u8'
      : links.length > 0
        ? 'skipped-links'
        : 'skipped-body';

    recordDebugEvent({
      kind,
      status,
      url: String(url || ''),
      contentType: contentType || '',
      bytes: text ? text.length : 0,
      links,
      preview: head.slice(0, 160).replace(/\s+/g, ' ').trim()
    });
  }

  // 1. Passive fetch() observer
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === 'string' ? req : (req && req.url) || '';
        promise.then((res) => {
          if (!res) return;
          const resUrl = res.url || url;
          const contentType = (res.headers && res.headers.get('content-type')) || '';
          const isCandidate =
            (!MEDIA_SKIP_RE.test(resUrl) && DEBUG_URL_RE.test(resUrl)) ||
            SUB_MIME_RE.test(contentType);
          if (!isCandidate) return;
          if (/video\/|audio\/|image\//i.test(contentType)) return;
          if (!res.ok) {
            recordDebugEvent({
              kind: 'fetch',
              status: 'http-error',
              httpStatus: res.status,
              url: resUrl,
              contentType
            });
            return;
          }

          res.clone().text().then((body) => {
            if (looksLikeSubtitleUrl(resUrl) || SUB_MIME_RE.test(contentType)) {
              inspectNetworkPayload('fetch', resUrl, contentType, body);
            } else {
              const links = extractSubtitleLinks(body);
              if (links.length > 0 || /\.m3u8(\?|$|#)/i.test(resUrl)) {
                inspectNetworkPayload('fetch', resUrl, contentType, body);
              }
            }
          }).catch(() => {});
        }).catch(() => {});
      } catch (e) {}
      return promise;
    };
  }

  // 2. Passive XMLHttpRequest observer
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__tpUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      this.addEventListener('load', function () {
        try {
          const url = this.responseURL || this.__tpUrl || '';
          const contentType = this.getResponseHeader ? (this.getResponseHeader('content-type') || '') : '';
          const isCandidate =
            (!MEDIA_SKIP_RE.test(url) && DEBUG_URL_RE.test(url)) ||
            SUB_MIME_RE.test(contentType);
          if (!isCandidate) return;
          if (/video\/|audio\/|image\//i.test(contentType)) return;

          if (this.status && this.status >= 400) {
            recordDebugEvent({
              kind: 'xhr',
              status: 'http-error',
              httpStatus: this.status,
              url,
              contentType
            });
            return;
          }

          if (this.responseType === '' || this.responseType === 'text') {
            inspectNetworkPayload('xhr', url, contentType, this.responseText || '');
          } else if (
            this.responseType === 'arraybuffer' &&
            (this.response instanceof ArrayBuffer || Object.prototype.toString.call(this.response) === '[object ArrayBuffer]')
          ) {
            if (this.response.byteLength > 0 && this.response.byteLength <= 5 * 1024 * 1024) {
              const decoded = new TextDecoder('utf-8').decode(this.response);
              inspectNetworkPayload('xhr', url, contentType, decoded);
            }
          } else if (this.responseType === 'json' && this.response) {
            if (this.response.events) {
              inspectNetworkPayload('xhr', url, contentType, JSON.stringify(this.response));
            } else {
              const serialized = JSON.stringify(this.response);
              const links = extractSubtitleLinks(serialized);
              if (links.length > 0) {
                inspectNetworkPayload('xhr', url, contentType, serialized);
              }
            }
          }
        } catch (e) {}
      });
    } catch (e) {}
    return origSend.apply(this, args);
  };

  // 3. YouTube caption track discovery (works even when CC is off)
  function extractYouTubeTracks() {
    try {
      let playerResp = null;
      const moviePlayer = document.getElementById('movie_player');
      if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
        playerResp = moviePlayer.getPlayerResponse();
      }
      if (!playerResp && window.ytInitialPlayerResponse) {
        playerResp = window.ytInitialPlayerResponse;
      }

      const list = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (!Array.isArray(list) || list.length === 0) return null;

      const videoId = playerResp?.videoDetails?.videoId || '';
      const tracks = list
        .filter((t) => t && t.baseUrl)
        .map((t) => ({
          baseUrl: t.baseUrl,
          lang: t.languageCode || '',
          label: t.name?.simpleText || t.name?.runs?.map((r) => r.text).join('') || t.languageCode || 'Subtitles',
          isAuto: t.kind === 'asr'
        }));

      if (tracks.length === 0) return null;
      return { videoId, tracks };
    } catch (e) {
      return null;
    }
  }

  function postYouTubeTracks() {
    const info = extractYouTubeTracks();
    if (!info) return;
    try {
      window.postMessage({
        source: MSG_SOURCE,
        type: 'YOUTUBE_TRACKS',
        videoId: info.videoId,
        tracks: info.tracks
      }, '*');
    } catch (e) {}
  }

  // Respond to explicit requests from isolated content script
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== MSG_SOURCE) return;
    if (e.data.type === 'REQUEST_BUFFERED_SUBTITLES') {
      for (let i = 0; i < bufferedPayloads.length; i++) {
        try {
          window.postMessage(bufferedPayloads[i], '*');
        } catch (err) {}
      }
    } else if (e.data.type === 'REQUEST_SUBTITLE_DEBUG') {
      try {
        window.postMessage({
          source: MSG_SOURCE,
          type: 'SUBTITLE_DEBUG_BATCH',
          events: debugEvents.slice()
        }, '*');
      } catch (err) {}
    } else if (e.data.type === 'REQUEST_YOUTUBE_TRACKS') {
      postYouTubeTracks();
    } else if (e.data.type === 'FETCH_YOUTUBE_TRACK' && e.data.url) {
      const fetchUrl = e.data.url;
      origFetch.call(window, fetchUrl)
        .then((res) => (res.ok ? res.text() : ''))
        .then((text) => {
          if (text) {
            emitSubtitlePayload(fetchUrl, text, e.data.label || '', e.data.lang || '');
          }
        })
        .catch(() => {});
    } else if (e.data.type === 'FETCH_TEXT_REQUEST' && e.data.requestId && e.data.url) {
      const { requestId, url: targetUrl } = e.data;
      origFetch.call(window, targetUrl)
        .then(async (res) => {
          const text = res && res.ok ? await res.text() : '';
          window.postMessage({
            source: MSG_SOURCE,
            type: 'FETCH_TEXT_RESPONSE',
            requestId,
            ok: Boolean(res && res.ok),
            status: res ? res.status : 0,
            text: text || ''
          }, '*');
        })
        .catch(() => {
          try {
            window.postMessage({
              source: MSG_SOURCE,
              type: 'FETCH_TEXT_RESPONSE',
              requestId,
              ok: false,
              status: 0,
              text: ''
            }, '*');
          } catch {}
        });
    }
  });

  // Auto-emit YouTube tracks on SPA navigation
  window.addEventListener('yt-navigate-finish', () => {
    setTimeout(postYouTubeTracks, 400);
  });
})();
