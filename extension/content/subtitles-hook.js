// content/subtitles-hook.js
// TunePlay MAIN-world Passive Subtitle Sniffer
// Observes subtitle fetches (.vtt, .srt, .ttml, YouTube timedtext) & YouTube caption tracks
// without altering or delaying host page requests.

(function () {
  'use strict';

  if (window.__TUNEPLAY_SUB_HOOK__) return;
  window.__TUNEPLAY_SUB_HOOK__ = true;

  const MSG_SOURCE = 'tuneplay-subtitles';
  const SUB_URL_RE = /(\.vtt(\?|$|#)|\.srt(\?|$|#)|\.ttml(\?|$|#)|\.dfxp(\?|$|#)|\/api\/timedtext\b|subtitle|caption|closedcaption|texttrack)/i;
  const SUB_MIME_RE = /(text\/vtt|application\/x-subrip|application\/ttml\+xml|text\/srt)/i;
  const MEDIA_SKIP_RE = /\.(mp4|m4s|m4a|m4v|ts|webm|mkv|mp3|aac|ogg|jpg|jpeg|png|webp|gif|woff2?|css|js)(\?|$)/i;
  const bufferedPayloads = [];
  const MAX_BUFFERED = 40;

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
    const payload = {
      source: MSG_SOURCE,
      type: 'SUBTITLE_DATA',
      url: String(url || ''),
      text,
      label: label || '',
      lang: lang || ''
    };

    // Buffer early subtitle fetches made before content scripts reach document_idle
    if (bufferedPayloads.length >= MAX_BUFFERED) {
      bufferedPayloads.shift();
    }
    bufferedPayloads.push(payload);

    try {
      window.postMessage(payload, '*');
    } catch (e) {}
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
          if (!res || !res.ok) return;
          const resUrl = res.url || url;
          const contentType = (res.headers && res.headers.get('content-type')) || '';
          if (!looksLikeSubtitleUrl(resUrl) && !SUB_MIME_RE.test(contentType)) return;
          if (/video\/|audio\/|image\//i.test(contentType)) return;

          res.clone().text().then((body) => {
            emitSubtitlePayload(resUrl, body);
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
          if (!looksLikeSubtitleUrl(url) && !SUB_MIME_RE.test(contentType)) return;
          if (/video\/|audio\/|image\//i.test(contentType)) return;

          if (this.responseType === '' || this.responseType === 'text') {
            emitSubtitlePayload(url, this.responseText);
          } else if (this.responseType === 'json' && this.response && this.response.events) {
            emitSubtitlePayload(url, JSON.stringify(this.response));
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
    }
  });

  // Auto-emit YouTube tracks on SPA navigation
  window.addEventListener('yt-navigate-finish', () => {
    setTimeout(postYouTubeTracks, 400);
  });
})();
