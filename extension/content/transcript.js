// content/transcript.js
// TutIn Companion Timed Transcript Engine
// Supports HTML5 textTracks, <track> elements, WebVTT, SRT, TTML, and YouTube captions.
// Streams parsed tracks to the native Chrome Side Panel via background port routing.

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.transcript = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;
  const MSG_SOURCE = 'tuneplay-subtitles';
  const THUMBNAIL_URL_RE = /(?:^|[/._-])(thumbnails?|thumbs?|sprites?|storyboards?|trickplay|bif)(?:[/._-]|$)/i;
  const NON_LANG_TOKENS = new Set([
    'sub', 'subs', 'subtitles', 'subtitle', 'caption', 'captions', 'cc', 'track', 'tracks',
    'text', 'vtt', 'webvtt', 'srt', 'ttml', 'dfxp', 'hls', 'web', 'cdn', 'api', 'seg', 'out',
    'vid', 'video', 'videos', 'audio', 'audios', 'play', 'playlist', 'master', 'index', 'default', 'auto'
  ]);
  const MAX_HLS_SEGMENTS = 120;
  const HLS_BATCH_SIZE = 4;

  let shortcutsEnabled = true;
  let currentUrl = location.href;

  // Track registry: trackId -> { id, label, lang, cues, source, baseUrl, loaded, mediaScope, playlistUrl, segmentUrls, isDefault, hlsState }
  const tracks = new Map();
  let selectedTrackId = null;
  let preferredLang = '';
  const fetchedUrls = new Set();
  const boundTextTracks = new WeakSet();
  const boundVideos = new WeakSet();
  const videoToScope = new WeakMap();
  const scopeToVideo = new Map();
  const scopeOrder = [];
  const pendingTextRequests = new Map();
  let textRequestSeq = 1;
  let pushTimer = null;
  let immediateScanTimer = null;
  let activeVideoRef = null;
  let activeVideoSrc = '';
  const debugEvents = [];
  const MAX_DEBUG_EVENTS = 80;

  let languageDisplayNames = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      languageDisplayNames = new Intl.DisplayNames(['en'], { type: 'language' });
    }
  } catch {}

  function pushDebugEvent(entry) {
    const item = {
      ts: Date.now(),
      ...entry
    };
    if (debugEvents.length >= MAX_DEBUG_EVENTS) {
      debugEvents.shift();
    }
    debugEvents.push(item);
  }

  // --- Formatting & Parsing Helpers ---

  function formatCueTime(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
  }

  function decodeEntities(str) {
    if (!str || !str.includes('&')) return str;
    return str
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  function cleanCueText(raw) {
    if (!raw) return '';
    const stripped = String(raw)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\r?\n+/g, ' ');
    return decodeEntities(stripped)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseTimestamp(raw) {
    if (!raw) return NaN;
    const s = String(raw).trim();
    if (/^\d+(\.\d+)?s$/i.test(s)) return parseFloat(s);
    if (/^\d+(\.\d+)?ms$/i.test(s)) return parseFloat(s) / 1000;
    const parts = s.replace(',', '.').split(':');
    if (parts.length === 3) {
      return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
    }
    if (parts.length === 2) {
      return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
    }
    return parseFloat(s);
  }

  function normalizeCues(rawCues) {
    if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
    const sorted = rawCues
      .filter((c) => c && Number.isFinite(c.start) && c.text && c.text.trim())
      .map((c) => ({
        start: Math.max(0, c.start),
        end: Number.isFinite(c.end) && c.end > c.start ? c.end : c.start + 3,
        text: c.text.trim()
      }))
      .sort((a, b) => a.start - b.start);

    const deduped = [];
    for (const cue of sorted) {
      const prev = deduped[deduped.length - 1];
      if (prev && Math.abs(prev.start - cue.start) < 0.15 && prev.text === cue.text) {
        continue;
      }
      if (prev && prev.text === cue.text && cue.start - prev.end < 0.5) {
        prev.end = Math.max(prev.end, cue.end);
        continue;
      }
      deduped.push(cue);
    }
    return deduped;
  }

  function parseVttOrSrt(text) {
    const cues = [];
    const normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalized.split(/\n{2,}/);

    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) continue;
      if (/^(WEBVTT|NOTE\b|STYLE\b|REGION\b)/i.test(lines[0])) continue;

      let timeLineIdx = -1;
      for (let i = 0; i < Math.min(2, lines.length); i++) {
        if (lines[i].includes('-->')) {
          timeLineIdx = i;
          break;
        }
      }
      if (timeLineIdx === -1) continue;

      const timeLine = lines[timeLineIdx];
      const match = timeLine.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
      if (!match) continue;

      const start = parseTimestamp(match[1]);
      const end = parseTimestamp(match[2]);
      const body = cleanCueText(lines.slice(timeLineIdx + 1).join(' '));
      if (Number.isFinite(start) && body) {
        cues.push({ start, end: Number.isFinite(end) ? end : start + 3, text: body });
      }
    }

    return normalizeCues(cues);
  }

  function parseYouTubeJson3(text) {
    try {
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.events)) return [];

      const raw = [];
      for (const ev of data.events) {
        if (!ev || !Array.isArray(ev.segs)) continue;
        const start = (ev.tStartMs || 0) / 1000;
        const dur = (ev.dDurationMs || 2500) / 1000;
        const joined = cleanCueText(ev.segs.map((s) => s.utf8 || '').join(''));
        if (!joined) continue;
        raw.push({ start, end: start + dur, text: joined });
      }

      // Group short auto-caption fragments into readable ~4-6s transcript blocks
      const grouped = [];
      for (const item of raw) {
        const prev = grouped[grouped.length - 1];
        if (
          prev &&
          item.start - prev.start < 5.5 &&
          (prev.text.length + item.text.length) < 120 &&
          !/[.!?]$/.test(prev.text)
        ) {
          prev.text = `${prev.text} ${item.text}`.replace(/\s+/g, ' ').trim();
          prev.end = Math.max(prev.end, item.end);
        } else {
          grouped.push({ ...item });
        }
      }

      return normalizeCues(grouped);
    } catch {
      return [];
    }
  }

  function parseXmlSubtitles(text) {
    try {
      const doc = new DOMParser().parseFromString(text, 'text/xml');
      const cues = [];

      // YouTube XML (<text start="..." dur="...">)
      const textNodes = doc.querySelectorAll('text[start]');
      if (textNodes.length > 0) {
        textNodes.forEach((node) => {
          const start = parseFloat(node.getAttribute('start') || '0');
          const dur = parseFloat(node.getAttribute('dur') || '3');
          const body = cleanCueText(node.textContent || '');
          if (Number.isFinite(start) && body) {
            cues.push({ start, end: start + (Number.isFinite(dur) ? dur : 3), text: body });
          }
        });
        return normalizeCues(cues);
      }

      // YouTube srv3 (<p t="ms" d="ms">) or TTML (<p begin="..." end="...">)
      const pNodes = doc.querySelectorAll('p');
      pNodes.forEach((node) => {
        const tAttr = node.getAttribute('t');
        const beginAttr = node.getAttribute('begin');
        let start = NaN;
        let end = NaN;

        if (tAttr !== null) {
          start = parseFloat(tAttr) / 1000;
          const dAttr = parseFloat(node.getAttribute('d') || '3000');
          end = start + (Number.isFinite(dAttr) ? dAttr / 1000 : 3);
        } else if (beginAttr !== null) {
          start = parseTimestamp(beginAttr);
          const endAttr = node.getAttribute('end');
          const durAttr = node.getAttribute('dur');
          if (endAttr) end = parseTimestamp(endAttr);
          else if (durAttr) end = start + parseTimestamp(durAttr);
          else end = start + 3;
        }

        const body = cleanCueText(node.textContent || '');
        if (Number.isFinite(start) && body) {
          cues.push({ start, end: Number.isFinite(end) ? end : start + 3, text: body });
        }
      });

      return normalizeCues(cues);
    } catch {
      return [];
    }
  }

  function parseSubtitleText(text) {
    if (!text || typeof text !== 'string') return [];
    const trimmed = text.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('{')) return parseYouTubeJson3(trimmed);
    if (trimmed.startsWith('<')) return parseXmlSubtitles(trimmed);
    return parseVttOrSrt(trimmed);
  }

  function mergeCues(existing, incoming) {
    return normalizeCues([...(existing || []), ...(incoming || [])]);
  }

  function formatCuesForCopy(cueList, includeTimestamps) {
    if (!cueList || cueList.length === 0) return '';
    if (includeTimestamps) {
      return cueList.map((c) => `${formatCueTime(c.start)} ${c.text}`).join('\n');
    }
    return cueList.map((c) => c.text).join('\n');
  }

  // --- Track Management & Bridge Push ---

  function isThumbnailUrl(url) {
    return THUMBNAIL_URL_RE.test(String(url || ''));
  }

  function isThumbnailCueList(cues) {
    if (!Array.isArray(cues) || cues.length === 0) return false;
    const sample = cues.slice(0, 10);
    let hits = 0;
    for (const c of sample) {
      const t = c && c.text ? String(c.text).trim() : '';
      if (!t) continue;
      if (/#xywh=/i.test(t) || /^(?:https?:\/\/)?\S+\.(?:jpg|jpeg|png|webp|avif)(?:\?\S*)?(?:#\S*)?$/i.test(t)) {
        hits += 1;
      }
    }
    return hits * 2 >= sample.length;
  }

  function extractMediaScope(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const u = new URL(url, location.href);
      const cleanPath = u.pathname
        .replace(/\/(?:subtitles?|captions?|cc|tracks?|text|vtt)(?:\/.*)?$/i, '')
        .replace(/\/[^/]+\.(?:m3u8|vtt|webvtt|srt|ttml|dfxp)$/i, '');
      return `${u.hostname}${cleanPath}`.replace(/\/+$/, '');
    } catch {
      return '';
    }
  }

  function isValidLangToken(token) {
    if (!token || typeof token !== 'string') return false;
    const clean = token.trim().replace(/_/g, '-');
    if (!/^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/i.test(clean)) return false;
    const base = clean.split('-')[0].toLowerCase();
    return !NON_LANG_TOKENS.has(clean.toLowerCase()) && !NON_LANG_TOKENS.has(base);
  }

  function extractLangFromUrl(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const u = new URL(url, location.href);
      const qLang =
        u.searchParams.get('lang') ||
        u.searchParams.get('tlang') ||
        u.searchParams.get('language') ||
        u.searchParams.get('locale') ||
        u.searchParams.get('srclang');
      if (qLang && isValidLangToken(qLang)) {
        return qLang.trim();
      }

      const parts = u.pathname.split('/').filter(Boolean);
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i].toLowerCase();
        if (['subtitles', 'subtitle', 'captions', 'caption', 'cc', 'tracks', 'text'].includes(seg)) {
          const candidate = parts[i + 1];
          if (isValidLangToken(candidate)) return candidate;
        }
      }

      if (parts.length >= 2) {
        const parent = parts[parts.length - 2];
        if (isValidLangToken(parent)) return parent;
      }

      const filename = parts[parts.length - 1] || '';
      const base = filename.replace(/\.(?:m3u8|vtt|webvtt|srt|ttml|dfxp)$/i, '');
      const baseTokens = base.split(/[._]/);
      for (let i = baseTokens.length - 1; i >= 0; i--) {
        if (isValidLangToken(baseTokens[i])) return baseTokens[i];
      }
      return '';
    } catch {
      return '';
    }
  }

  function formatLanguageLabel(lang, rawLabel) {
    const trimmed = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    const isGeneric = !trimmed || /^(?:subtitles?|captions?|playlist|index|default|\d+)$/i.test(trimmed);
    if (!isGeneric) return trimmed;
    if (lang) {
      try {
        const formatted = languageDisplayNames?.of(lang.replace(/_/g, '-'));
        if (formatted) return formatted;
      } catch {}
      return lang.toUpperCase();
    }
    return 'Subtitles';
  }

  function parseHlsSegmentsFromText(playlistUrl, text) {
    if (!text || typeof text !== 'string') return [];
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!normalized.trimStart().startsWith('#EXTM3U') || /#EXT-X-STREAM-INF/i.test(normalized)) {
      return [];
    }
    const segments = [];
    const seen = new Set();
    for (const rawLine of normalized.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      try {
        const resolved = new URL(line, playlistUrl).href;
        if (seen.has(resolved) || isThumbnailUrl(resolved)) continue;
        if (!/\.(?:vtt|webvtt|srt|ttml|dfxp)(\?|$|#)/i.test(resolved)) continue;
        seen.add(resolved);
        segments.push(resolved);
      } catch {}
    }
    return segments;
  }

  function getActiveMediaScope() {
    const active = activeVideoRef && activeVideoRef.isConnected ? activeVideoRef : utils.findActiveVideo();
    return active ? (videoToScope.get(active) || '') : '';
  }

  function bindScopeToVideo(mediaScope) {
    if (!mediaScope) return null;
    if (!scopeOrder.includes(mediaScope)) {
      scopeOrder.push(mediaScope);
    }
    const existing = scopeToVideo.get(mediaScope);
    if (existing && existing.isConnected) {
      return existing;
    }

    const videos = utils.findAllVideos();
    if (videos.length === 0) return null;

    const isBoundToOther = (v) => {
      const s = videoToScope.get(v);
      return Boolean(s && s !== mediaScope);
    };

    let target = null;
    const active = utils.findActiveVideo();
    if (active && !isBoundToOther(active)) {
      target = active;
    }
    if (!target) {
      target = videos.find((v) => !v.paused && !v.ended && !isBoundToOther(v)) || null;
    }
    if (!target) {
      target =
        videos.find((v) => !isBoundToOther(v) && (v.currentSrc || v.src || v.readyState > 0)) ||
        videos.find((v) => !isBoundToOther(v)) ||
        null;
    }
    if (!target && videos.length === 1 && active) {
      const prevScope = videoToScope.get(active);
      if (prevScope && scopeToVideo.get(prevScope) === active) {
        scopeToVideo.delete(prevScope);
      }
      target = active;
    }

    if (target) {
      videoToScope.set(target, mediaScope);
      scopeToVideo.set(mediaScope, target);
    }
    return target;
  }

  function hasSubtitles() {
    for (const t of tracks.values()) {
      if ((t.cues && t.cues.length > 0) || t.baseUrl || t.playlistUrl || (t.segmentUrls && t.segmentUrls.length > 0)) {
        return true;
      }
    }
    return false;
  }

  function getVisibleTrackList(scopeFilter) {
    const all = Array.from(tracks.values());
    if (!scopeFilter) return all;
    const scoped = all.filter((t) => !t.mediaScope || t.mediaScope === scopeFilter);
    return scoped.length > 0 ? scoped : all;
  }

  function getState() {
    const activeScope = getActiveMediaScope();
    const visibleTracks = getVisibleTrackList(activeScope);

    const labelCounts = new Map();
    for (const t of visibleTracks) {
      const lbl = t.label || '';
      labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
    }

    const serialized = visibleTracks.map((t) => {
      const rawLabel = t.label || (t.lang ? t.lang.toUpperCase() : 'Subtitles');
      let displayLabel = rawLabel;
      if ((labelCounts.get(t.label || '') || 0) > 1 && t.mediaScope) {
        const scopeIdx = scopeOrder.indexOf(t.mediaScope);
        if (scopeIdx >= 0) {
          displayLabel = `${rawLabel} (Video ${scopeIdx + 1})`;
        }
      }
      return {
        id: t.id,
        label: displayLabel,
        lang: t.lang,
        source: t.source,
        loaded: Boolean(t.loaded),
        cues: Array.isArray(t.cues)
          ? t.cues.map((c) => ({ start: c.start, end: c.end, text: c.text }))
          : []
      };
    });

    const visibleIds = new Set(serialized.map((t) => t.id));
    const effectiveSelectedId =
      selectedTrackId && visibleIds.has(selectedTrackId)
        ? selectedTrackId
        : pickBestTrackId(activeScope);

    return {
      tracks: serialized,
      selectedTrackId: effectiveSelectedId
    };
  }

  function flushTracksBroadcast() {
    const state = getState();
    try {
      chrome.runtime?.sendMessage?.({
        type: 'SUBTITLE_TRACKS_UPDATED',
        tracks: state.tracks,
        selectedTrackId: state.selectedTrackId
      }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  function scheduleTracksBroadcast(immediate = false) {
    if (immediate) {
      if (pushTimer) {
        clearTimeout(pushTimer);
        pushTimer = null;
      }
      flushTracksBroadcast();
      return;
    }
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      flushTracksBroadcast();
    }, 120);
  }

  function pushVideoState(video) {
    if (!video) return;
    try {
      const speedState = window.TUNEPLAY.speed
        ? window.TUNEPLAY.speed.getState()
        : { currentSpeed: video.playbackRate };
      chrome.runtime?.sendMessage?.({
        type: 'VIDEO_STATE_PUSH',
        state: {
          hasVideo: true,
          speed: utils.clampSpeed(video.playbackRate || speedState.currentSpeed),
          paused: Boolean(video.paused),
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          hostname: utils.getSiteKey(),
          pageUrl: location.href,
          title: utils.getVideoTitle(video)
        }
      }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  function deriveTrackKey(url, lang, label, mediaScope) {
    const scope = mediaScope || extractMediaScope(url);
    const resolvedLang = (lang || extractLangFromUrl(url) || '').toLowerCase();
    if (scope && resolvedLang) {
      return `media:${scope}:${resolvedLang}`;
    }
    if (scope) {
      try {
        const u = new URL(url, location.href);
        const tail = (u.pathname.split('/').pop() || 'default')
          .replace(/playlist\.m3u8$/i, '')
          .replace(/[-_]?\d+\.(?:vtt|webvtt|srt|ttml|dfxp)$/i, '')
          .replace(/\.(?:vtt|webvtt|srt|ttml|dfxp|m3u8)$/i, '');
        return `media:${scope}:${tail || 'default'}`;
      } catch {
        return `media:${scope}:default`;
      }
    }
    if (resolvedLang) return `net:${resolvedLang}`;
    if (label) return `net:${label.toLowerCase()}`;
    return 'net:default';
  }

  function deriveTrackLabel(url, lang, label) {
    const resolvedLang = lang || extractLangFromUrl(url);
    return formatLanguageLabel(resolvedLang, label);
  }

  function matchesPreferredLang(trackLang, targetLang) {
    if (!trackLang || !targetLang) return false;
    const a = trackLang.toLowerCase().replace(/_/g, '-');
    const b = targetLang.toLowerCase().replace(/_/g, '-');
    return a === b || a.split('-')[0] === b.split('-')[0];
  }

  function pickBestTrackId(scopeFilter = null) {
    const candidates = getVisibleTrackList(scopeFilter);
    if (candidates.length === 0) return null;

    const navLang = (navigator.language || 'en').split('-')[0].toLowerCase();
    const sorted = candidates.slice().sort((a, b) => {
      if (preferredLang) {
        const aPref = matchesPreferredLang(a.lang, preferredLang) ? 1 : 0;
        const bPref = matchesPreferredLang(b.lang, preferredLang) ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
      }

      const aDef = a.isDefault ? 1 : 0;
      const bDef = b.isDefault ? 1 : 0;
      if (aDef !== bDef) return bDef - aDef;

      const aHas = a.cues.length > 0 ? 1 : 0;
      const bHas = b.cues.length > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;

      const aMatch = a.lang.toLowerCase().startsWith(navLang) ? 1 : 0;
      const bMatch = b.lang.toLowerCase().startsWith(navLang) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;

      const aEn = a.lang.toLowerCase().startsWith('en') ? 1 : 0;
      const bEn = b.lang.toLowerCase().startsWith('en') ? 1 : 0;
      return bEn - aEn;
    });

    return sorted[0].id;
  }

  function requestFetchText(url) {
    if (!url) return Promise.resolve({ ok: false, status: 0, text: '' });
    const requestId = `ft-${Date.now()}-${textRequestSeq++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pendingTextRequests.has(requestId)) return;
        pendingTextRequests.delete(requestId);
        fetch(url)
          .then(async (res) => ({
            ok: Boolean(res && res.ok),
            status: res ? res.status : 0,
            text: res && res.ok ? await res.text() : ''
          }))
          .then(resolve)
          .catch(() => resolve({ ok: false, status: 0, text: '' }));
      }, 12000);

      pendingTextRequests.set(requestId, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        }
      });

      try {
        window.postMessage({
          source: MSG_SOURCE,
          type: 'FETCH_TEXT_REQUEST',
          requestId,
          url
        }, '*');
      } catch {
        clearTimeout(timer);
        pendingTextRequests.delete(requestId);
        fetch(url)
          .then(async (res) => ({
            ok: Boolean(res && res.ok),
            status: res ? res.status : 0,
            text: res && res.ok ? await res.text() : ''
          }))
          .then(resolve)
          .catch(() => resolve({ ok: false, status: 0, text: '' }));
      }
    });
  }

  async function loadHlsTrack(track) {
    if (!track || track.hlsState === 'loading' || track.hlsState === 'loaded') return;
    if ((!track.segmentUrls || track.segmentUrls.length === 0) && !track.playlistUrl) return;

    track.hlsState = 'loading';

    try {
      if (!track.segmentUrls || track.segmentUrls.length === 0) {
        const res = await requestFetchText(track.playlistUrl);
        if (!track.segmentUrls || track.segmentUrls.length === 0) {
          if (!res.ok || !res.text) {
            track.hlsState = 'error';
            pushDebugEvent({
              kind: 'hls',
              status: 'playlist-error',
              httpStatus: res.status,
              url: track.playlistUrl
            });
            return;
          }
          track.segmentUrls = parseHlsSegmentsFromText(track.playlistUrl, res.text);
        }
      }

      const segments = (track.segmentUrls || []).slice(0, MAX_HLS_SEGMENTS);
      if (segments.length === 0) {
        track.hlsState = 'error';
        return;
      }

      for (let i = 0; i < segments.length; i += HLS_BATCH_SIZE) {
        const batch = segments.slice(i, i + HLS_BATCH_SIZE);
        for (const segUrl of batch) {
          fetchedUrls.add(segUrl);
        }

        const results = await Promise.all(batch.map((segUrl) => requestFetchText(segUrl)));
        let addedAny = false;
        for (const res of results) {
          if (!res || !res.ok || !res.text) continue;
          const cues = parseSubtitleText(res.text);
          if (cues.length === 0 || isThumbnailCueList(cues)) continue;
          track.cues = mergeCues(track.cues, cues);
          addedAny = true;
        }

        if (addedAny) {
          track.loaded = true;
          scheduleTracksBroadcast();
        }
      }

      track.loaded = true;
      track.hlsState = 'loaded';
      pushDebugEvent({
        kind: 'hls',
        status: 'loaded-playlist',
        url: track.playlistUrl || segments[0] || '',
        cuesCount: track.cues.length,
        preview: `${segments.length} segs (${track.lang || track.label})`
      });
      scheduleTracksBroadcast();
    } catch (err) {
      track.hlsState = 'error';
      pushDebugEvent({
        kind: 'hls',
        status: 'hls-error',
        url: track.playlistUrl || '',
        preview: err && err.message ? err.message : 'HLS assembly failed'
      });
    }
  }

  function loadTrackIfNeeded(track) {
    if (!track || track.loaded) return;
    if (track.source === 'youtube' && track.baseUrl) {
      loadYouTubeTrackIfNeeded(track);
    } else if (track.playlistUrl || (track.segmentUrls && track.segmentUrls.length > 0)) {
      void loadHlsTrack(track);
    }
  }

  function loadYouTubeTrackIfNeeded(track) {
    if (!track || track.loaded || !track.baseUrl) return;
    let url = track.baseUrl;
    if (!url.includes('fmt=')) {
      url += (url.includes('?') ? '&' : '?') + 'fmt=json3';
    }
    try {
      window.postMessage({
        source: MSG_SOURCE,
        type: 'FETCH_YOUTUBE_TRACK',
        url,
        label: track.label,
        lang: track.lang
      }, '*');
    } catch {}
  }

  function upsertTrack({
    id,
    label,
    lang,
    cues,
    source,
    baseUrl,
    loaded = true,
    mediaScope = '',
    playlistUrl = '',
    segmentUrls = null,
    isDefault = false,
    forceSelect = false
  }) {
    if (cues && cues.length > 0 && isThumbnailCueList(cues)) {
      return null;
    }

    const resolvedLabel = formatLanguageLabel(lang || '', label || '');
    let target = tracks.get(id);
    if (target) {
      if (cues && cues.length > 0) {
        target.cues = source === 'youtube' ? normalizeCues(cues) : mergeCues(target.cues, cues);
        target.loaded = true;
      }
      if (resolvedLabel && (!target.label || target.label === 'Subtitles')) {
        target.label = resolvedLabel;
      }
      if (lang && !target.lang) target.lang = lang;
      if (baseUrl) target.baseUrl = baseUrl;
      if (mediaScope && !target.mediaScope) target.mediaScope = mediaScope;
      if (playlistUrl && !target.playlistUrl) target.playlistUrl = playlistUrl;
      if (Array.isArray(segmentUrls) && segmentUrls.length > 0 && (!target.segmentUrls || target.segmentUrls.length < segmentUrls.length)) {
        target.segmentUrls = segmentUrls;
        if (target.hlsState === 'error') {
          target.hlsState = 'idle';
        }
      }
      if (isDefault) target.isDefault = true;
      if (source === 'hls' && target.source === 'resource') {
        target.source = 'hls';
      }
    } else {
      target = {
        id,
        label: resolvedLabel,
        lang: lang || '',
        cues: cues ? normalizeCues(cues) : [],
        source,
        baseUrl: baseUrl || '',
        loaded,
        mediaScope: mediaScope || '',
        playlistUrl: playlistUrl || '',
        segmentUrls: Array.isArray(segmentUrls) ? segmentUrls : [],
        isDefault: Boolean(isDefault),
        hlsState: 'idle'
      };
      tracks.set(id, target);
    }

    const activeScope = getActiveMediaScope();
    const matchesActive = !activeScope || !target.mediaScope || target.mediaScope === activeScope;

    if (forceSelect && matchesActive) {
      selectedTrackId = id;
    } else if (!selectedTrackId || !tracks.has(selectedTrackId)) {
      selectedTrackId = pickBestTrackId(activeScope || null);
    } else if (matchesActive) {
      const cur = tracks.get(selectedTrackId);
      const curWrongScope = cur && activeScope && cur.mediaScope && cur.mediaScope !== activeScope;
      if (curWrongScope) {
        selectedTrackId = pickBestTrackId(activeScope);
      } else if (cur && cur.cues.length === 0 && cues && cues.length > 0 && (!cur.mediaScope || cur.mediaScope === target.mediaScope)) {
        selectedTrackId = id;
      }
    }

    const active = selectedTrackId ? tracks.get(selectedTrackId) : null;
    if (active) {
      loadTrackIfNeeded(active);
    }

    scheduleTracksBroadcast();
    return target;
  }

  function selectTrack(trackId) {
    if (!trackId || !tracks.has(trackId)) return false;
    selectedTrackId = trackId;
    const track = tracks.get(trackId);
    if (track && track.lang) {
      preferredLang = track.lang;
    }
    loadTrackIfNeeded(track);
    scheduleTracksBroadcast(true);
    return true;
  }

  function readTextTrack(tt, index) {
    if (!tt) return;
    if (tt.kind && tt.kind !== 'subtitles' && tt.kind !== 'captions') return;

    if (tt.mode === 'disabled') {
      try {
        tt.mode = 'hidden';
      } catch {}
    }

    const extract = () => {
      if (!tt.cues || tt.cues.length === 0) return;
      const cues = [];
      for (let i = 0; i < tt.cues.length; i++) {
        const c = tt.cues[i];
        const body = cleanCueText(c.text || '');
        if (body) {
          cues.push({ start: c.startTime, end: c.endTime, text: body });
        }
      }
      if (cues.length > 0) {
        const id = `tt:${tt.language || ''}:${tt.label || index}`;
        upsertTrack({
          id,
          label: tt.label || (tt.language ? tt.language.toUpperCase() : 'Subtitles'),
          lang: tt.language || '',
          cues,
          source: 'textTrack'
        });
      }
    };

    extract();

    if (!boundTextTracks.has(tt)) {
      boundTextTracks.add(tt);
      tt.addEventListener('cuechange', extract);
    }
  }

  function fetchSubtitleUrl(url, label, lang, source = 'trackEl') {
    if (!url || fetchedUrls.has(url) || isThumbnailUrl(url)) return;
    fetchedUrls.add(url);

    fetch(url)
      .then((res) => {
        if (!res.ok) {
          pushDebugEvent({
            kind: source,
            status: 'http-error',
            httpStatus: res.status,
            url
          });
          return '';
        }
        return res.text();
      })
      .then((text) => {
        if (!text) return;
        const cues = parseSubtitleText(text);
        if (isThumbnailCueList(cues)) {
          pushDebugEvent({
            kind: source,
            status: 'skipped-thumbnails',
            url,
            cuesCount: cues.length
          });
          return;
        }
        pushDebugEvent({
          kind: source,
          status: cues.length > 0 ? 'parsed' : 'parsed-empty',
          url,
          cuesCount: cues.length,
          bytes: text.length,
          preview: text.slice(0, 140).replace(/\s+/g, ' ').trim()
        });
        if (cues.length > 0) {
          const mediaScope = extractMediaScope(url);
          const resolvedLang = lang || extractLangFromUrl(url);
          if (mediaScope) bindScopeToVideo(mediaScope);
          const id = deriveTrackKey(url, resolvedLang, label, mediaScope);
          upsertTrack({
            id,
            label: deriveTrackLabel(url, resolvedLang, label),
            lang: resolvedLang || '',
            cues,
            source,
            mediaScope
          });
        }
      })
      .catch((err) => {
        pushDebugEvent({
          kind: source,
          status: 'fetch-error',
          url,
          preview: err && err.message ? err.message : 'Fetch failed'
        });
      });
  }

  function scanVideoSubtitles(video) {
    if (!video) return;

    if (video.textTracks && video.textTracks.length > 0) {
      for (let i = 0; i < video.textTracks.length; i++) {
        readTextTrack(video.textTracks[i], i);
      }
    }

    if (!boundVideos.has(video)) {
      boundVideos.add(video);
      if (video.textTracks && typeof video.textTracks.addEventListener === 'function') {
        video.textTracks.addEventListener('addtrack', (e) => {
          if (e.track) readTextTrack(e.track, video.textTracks.length);
        });
      }
    }

    const trackEls = video.querySelectorAll('track[src]');
    trackEls.forEach((el) => {
      const kind = (el.getAttribute('kind') || 'subtitles').toLowerCase();
      if (kind !== 'subtitles' && kind !== 'captions') return;
      const src = el.src || el.getAttribute('src');
      if (src) {
        fetchSubtitleUrl(src, el.label || '', el.srclang || '', 'trackEl');
      }
    });
  }

  function scanResourceTimings() {
    if (!performance || typeof performance.getEntriesByType !== 'function') return;
    try {
      const entries = performance.getEntriesByType('resource');
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i].name;
        if (!name || fetchedUrls.has(name) || isThumbnailUrl(name)) continue;
        if (/\.(vtt|webvtt|srt|ttml|dfxp)(\?|$|#)/i.test(name)) {
          fetchSubtitleUrl(name, '', '', 'resource');
        }
      }
    } catch {}
  }

  function requestYouTubeTracks() {
    if (!/youtube\.com|youtu\.be|youtube-nocookie\.com/i.test(location.hostname)) return;
    try {
      window.postMessage({ source: MSG_SOURCE, type: 'REQUEST_YOUTUBE_TRACKS' }, '*');
    } catch {}
  }

  function clearVideoScopedTracks() {
    let removed = false;
    for (const [id, t] of Array.from(tracks.entries())) {
      if (t.source === 'textTrack' || t.source === 'trackEl') {
        tracks.delete(id);
        removed = true;
      }
    }
    if (removed) {
      const activeScope = getActiveMediaScope();
      if (selectedTrackId && !tracks.has(selectedTrackId)) {
        selectedTrackId = pickBestTrackId(activeScope || null);
      }
      scheduleTracksBroadcast();
    }
  }

  function scanAll() {
    if (location.href !== currentUrl) {
      currentUrl = location.href;
      tracks.clear();
      fetchedUrls.clear();
      scopeToVideo.clear();
      scopeOrder.length = 0;
      selectedTrackId = null;
      activeVideoRef = null;
      activeVideoSrc = '';
      pushDebugEvent({
        kind: 'nav',
        status: 'url-changed',
        url: currentUrl
      });
      scheduleTracksBroadcast(true);
      requestYouTubeTracks();
    }

    for (const s of scopeOrder) {
      const bound = scopeToVideo.get(s);
      if (!bound || !bound.isConnected) {
        bindScopeToVideo(s);
      }
    }

    const activeVideo = utils.findActiveVideo();
    const nextSrc = activeVideo ? (activeVideo.currentSrc || activeVideo.src || '') : '';
    const videoChanged = Boolean(
      activeVideo &&
      (activeVideo !== activeVideoRef || (nextSrc && activeVideoSrc && nextSrc !== activeVideoSrc))
    );

    if (videoChanged) {
      const wasSwitching = activeVideoRef !== null;
      activeVideoRef = activeVideo;
      activeVideoSrc = nextSrc;

      if (wasSwitching) {
        pushDebugEvent({
          kind: 'video',
          status: 'active-video-changed',
          url: nextSrc,
          preview: `videos=${utils.findAllVideos().length}`
        });
        clearVideoScopedTracks();
        const nextScope = videoToScope.get(activeVideo) || '';
        const nextBest = pickBestTrackId(nextScope || null);
        if (nextBest) {
          selectedTrackId = nextBest;
          loadTrackIfNeeded(tracks.get(nextBest));
        }
        scheduleTracksBroadcast(true);
        pushVideoState(activeVideo);
      }
    } else if (activeVideo && nextSrc && !activeVideoSrc) {
      activeVideoSrc = nextSrc;
    }

    if (activeVideo) {
      scanVideoSubtitles(activeVideo);
    } else {
      const videos = utils.findAllVideos();
      for (const v of videos) {
        scanVideoSubtitles(v);
      }
    }
    scanResourceTimings();
  }

  function scheduleImmediateScan() {
    if (immediateScanTimer) return;
    immediateScanTimer = setTimeout(() => {
      immediateScanTimer = null;
      scanAll();
    }, 40);
  }

  // --- Initialization & Listeners ---

  function handleWindowMessage(e) {
    if (e.source !== window || !e.data || e.data.source !== MSG_SOURCE) return;

    if (e.data.type === 'SUBTITLE_DEBUG_EVENT' && e.data.entry) {
      pushDebugEvent(e.data.entry);
      return;
    }

    if (e.data.type === 'SUBTITLE_DEBUG_BATCH' && Array.isArray(e.data.events)) {
      const seen = new Set(debugEvents.map((ev) => `${ev.ts}:${ev.kind}:${ev.status}:${ev.url || ''}`));
      for (const ev of e.data.events) {
        if (!ev) continue;
        const key = `${ev.ts}:${ev.kind}:${ev.status}:${ev.url || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          debugEvents.push(ev);
        }
      }
      debugEvents.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      if (debugEvents.length > MAX_DEBUG_EVENTS) {
        debugEvents.splice(0, debugEvents.length - MAX_DEBUG_EVENTS);
      }
      return;
    }

    if (e.data.type === 'FETCH_TEXT_RESPONSE' && e.data.requestId) {
      const pending = pendingTextRequests.get(e.data.requestId);
      if (pending) {
        pendingTextRequests.delete(e.data.requestId);
        pending.resolve({
          ok: Boolean(e.data.ok),
          status: Number(e.data.status) || 0,
          text: typeof e.data.text === 'string' ? e.data.text : ''
        });
      }
      return;
    }

    if (e.data.type === 'SUBTITLE_HLS_MASTER' && Array.isArray(e.data.tracks)) {
      const mediaScope = extractMediaScope(e.data.masterUrl);
      if (mediaScope) bindScopeToVideo(mediaScope);

      const candidates = [];
      for (const raw of e.data.tracks) {
        if (!raw || !raw.playlistUrl || isThumbnailUrl(raw.playlistUrl)) continue;
        const resolvedLang = raw.lang || extractLangFromUrl(raw.playlistUrl);
        const id = deriveTrackKey(raw.playlistUrl, resolvedLang, raw.label, mediaScope);
        const t = upsertTrack({
          id,
          label: formatLanguageLabel(resolvedLang, raw.label),
          lang: resolvedLang || '',
          cues: [],
          source: 'hls',
          loaded: false,
          mediaScope,
          playlistUrl: raw.playlistUrl,
          isDefault: Boolean(raw.isDefault)
        });
        if (t) candidates.push(t);
      }

      if (candidates.length > 0 && (!mediaScope || mediaScope === getActiveMediaScope() || !selectedTrackId)) {
        const bestId = pickBestTrackId(mediaScope || null);
        const best = bestId ? tracks.get(bestId) : candidates[0];
        if (best) {
          selectedTrackId = best.id;
          loadTrackIfNeeded(best);
          scheduleTracksBroadcast(true);
        }
      }
      return;
    }

    if (e.data.type === 'SUBTITLE_HLS_PLAYLIST' && Array.isArray(e.data.segments)) {
      const playlistUrl = String(e.data.playlistUrl || '');
      if (!playlistUrl || isThumbnailUrl(playlistUrl)) return;
      const mediaScope = extractMediaScope(playlistUrl);
      if (mediaScope) bindScopeToVideo(mediaScope);
      const resolvedLang = extractLangFromUrl(playlistUrl);
      const id = deriveTrackKey(playlistUrl, resolvedLang, '', mediaScope);
      const isCurrentActiveScope = !mediaScope || mediaScope === getActiveMediaScope() || !selectedTrackId;
      if (isCurrentActiveScope && resolvedLang) {
        preferredLang = resolvedLang;
      }
      const track = upsertTrack({
        id,
        label: formatLanguageLabel(resolvedLang, ''),
        lang: resolvedLang || '',
        cues: [],
        source: 'hls',
        loaded: false,
        mediaScope,
        playlistUrl,
        segmentUrls: e.data.segments.filter((s) => s && !isThumbnailUrl(s)),
        forceSelect: isCurrentActiveScope
      });
      if (track && isCurrentActiveScope) {
        void loadHlsTrack(track);
        scheduleTracksBroadcast(true);
      }
      return;
    }

    if (e.data.type === 'SUBTITLE_DATA' && e.data.text) {
      if (e.data.url) fetchedUrls.add(e.data.url);
      if (isThumbnailUrl(e.data.url)) return;
      const cues = parseSubtitleText(e.data.text);
      if (cues.length === 0) {
        pushDebugEvent({
          kind: 'hook',
          status: 'parsed-empty',
          url: e.data.url || '',
          bytes: e.data.text.length
        });
        return;
      }
      if (isThumbnailCueList(cues)) {
        pushDebugEvent({
          kind: 'hook',
          status: 'skipped-thumbnails',
          url: e.data.url || '',
          cuesCount: cues.length
        });
        return;
      }

      let matchedYtId = null;
      if (e.data.url && e.data.url.includes('timedtext')) {
        for (const [tid, t] of tracks.entries()) {
          if (t.source === 'youtube' && e.data.lang && t.lang === e.data.lang) {
            matchedYtId = tid;
            break;
          }
        }
      }

      const mediaScope = matchedYtId ? '' : extractMediaScope(e.data.url);
      if (mediaScope) bindScopeToVideo(mediaScope);
      const resolvedLang = e.data.lang || extractLangFromUrl(e.data.url);
      const id = matchedYtId || deriveTrackKey(e.data.url, resolvedLang, e.data.label, mediaScope);
      pushDebugEvent({
        kind: 'hook',
        status: 'parsed',
        url: e.data.url || '',
        cuesCount: cues.length,
        preview: `track=${id}`
      });
      upsertTrack({
        id,
        label: deriveTrackLabel(e.data.url, resolvedLang, e.data.label),
        lang: resolvedLang || '',
        cues,
        source: matchedYtId ? 'youtube' : 'network',
        loaded: true,
        mediaScope
      });
    } else if (e.data.type === 'YOUTUBE_TRACKS' && Array.isArray(e.data.tracks)) {
      for (const [tid, t] of Array.from(tracks.entries())) {
        if (t.source === 'youtube') tracks.delete(tid);
      }

      e.data.tracks.forEach((t, idx) => {
        const id = `yt:${t.lang || idx}:${t.isAuto ? 'asr' : 'manual'}`;
        upsertTrack({
          id,
          label: t.label || t.lang || 'Subtitles',
          lang: t.lang || '',
          cues: [],
          source: 'youtube',
          baseUrl: t.baseUrl,
          loaded: false
        });
      });

      selectedTrackId = pickBestTrackId();
      const cur = selectedTrackId ? tracks.get(selectedTrackId) : null;
      if (cur && !cur.loaded) {
        loadYouTubeTrackIfNeeded(cur);
      }
      scheduleTracksBroadcast();
    }
  }

  function handleKeyDown(e) {
    if (!shortcutsEnabled) return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== 'KeyT') return;
    if (utils.isEditableTarget(e)) return;

    e.preventDefault();
    e.stopPropagation();
    try {
      chrome.runtime?.sendMessage?.({ type: 'TOGGLE_SIDE_PANEL' }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  function init(initialSettings = {}) {
    if (initialSettings.shortcutsEnabled !== undefined) {
      shortcutsEnabled = Boolean(initialSettings.shortcutsEnabled);
    }

    const onVideoInteract = (ev) => {
      if (ev.target && ev.target.tagName === 'VIDEO') {
        scheduleImmediateScan();
      }
    };
    window.addEventListener('message', handleWindowMessage);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('play', onVideoInteract, true);
    document.addEventListener('playing', onVideoInteract, true);
    document.addEventListener('seeking', onVideoInteract, true);
    document.addEventListener('loadedmetadata', onVideoInteract, true);
    document.addEventListener('pointerdown', onVideoInteract, true);

    chrome.storage?.onChanged?.addListener((changes) => {
      if (changes.shortcutsEnabled !== undefined) {
        shortcutsEnabled = Boolean(changes.shortcutsEnabled.newValue);
      }
    });

    scanAll();
    try {
      window.postMessage({ source: MSG_SOURCE, type: 'REQUEST_BUFFERED_SUBTITLES' }, '*');
      window.postMessage({ source: MSG_SOURCE, type: 'REQUEST_SUBTITLE_DEBUG' }, '*');
    } catch {}
    requestYouTubeTracks();
    setTimeout(() => {
      scanAll();
      requestYouTubeTracks();
    }, 1000);
    setInterval(scanAll, 2500);
  }

  function getDebugSnapshot() {
    try {
      window.postMessage({ source: MSG_SOURCE, type: 'REQUEST_SUBTITLE_DEBUG' }, '*');
    } catch {}

    const videos = utils.findAllVideos();
    const activeVideo = utils.findActiveVideo();
    return {
      frameUrl: location.href,
      isTopFrame: window.top === window,
      timestamp: Date.now(),
      selectedTrackId,
      activeScope: getActiveMediaScope(),
      videos: videos.map((v, idx) => ({
        index: idx,
        isActive: v === activeVideo,
        paused: Boolean(v.paused),
        ended: Boolean(v.ended),
        readyState: v.readyState,
        videoWidth: v.videoWidth || 0,
        videoHeight: v.videoHeight || 0,
        src: v.currentSrc || v.src || '',
        textTracks: Array.from(v.textTracks || []).map((tt) => ({
          kind: tt.kind,
          label: tt.label,
          language: tt.language,
          mode: tt.mode,
          cuesCount: tt.cues ? tt.cues.length : 0
        })),
        trackElements: Array.from(v.querySelectorAll('track')).map((el) => ({
          kind: el.getAttribute('kind') || '',
          srclang: el.getAttribute('srclang') || '',
          label: el.getAttribute('label') || '',
          src: el.src || el.getAttribute('src') || ''
        }))
      })),
      tracks: Array.from(tracks.values()).map((t) => ({
        id: t.id,
        label: t.label,
        lang: t.lang,
        source: t.source,
        mediaScope: t.mediaScope || '',
        segmentsCount: Array.isArray(t.segmentUrls) ? t.segmentUrls.length : 0,
        hlsState: t.hlsState || '',
        loaded: Boolean(t.loaded),
        cuesCount: Array.isArray(t.cues) ? t.cues.length : 0
      })),
      events: debugEvents.slice(-50)
    };
  }

  return {
    init,
    hasSubtitles,
    getState,
    selectTrack,
    getDebugSnapshot,
    // Exposed for automated parser verification
    _parseSubtitleText: parseSubtitleText,
    _formatCuesForCopy: formatCuesForCopy,
    _extractMediaScope: extractMediaScope,
    _extractLangFromUrl: extractLangFromUrl,
    _deriveTrackKey: deriveTrackKey,
    _mergeCues: mergeCues,
    _isThumbnailCueList: isThumbnailCueList
  };
})();
