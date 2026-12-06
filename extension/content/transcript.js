// content/transcript.js
// TutIn Companion Timed Transcript Engine
// Supports HTML5 textTracks, <track> elements, WebVTT, SRT, TTML, and YouTube captions.
// Streams parsed tracks to the native Chrome Side Panel via background port routing.

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.transcript = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;
  const MSG_SOURCE = 'tuneplay-subtitles';

  let shortcutsEnabled = true;
  let currentUrl = location.href;

  // Track registry: trackId -> { id, label, lang, cues: [{start, end, text}], source, baseUrl, loaded }
  const tracks = new Map();
  let selectedTrackId = null;
  const fetchedUrls = new Set();
  const boundTextTracks = new WeakSet();
  const boundVideos = new WeakSet();
  let pushTimer = null;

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

  function hasSubtitles() {
    for (const t of tracks.values()) {
      if ((t.cues && t.cues.length > 0) || t.baseUrl) return true;
    }
    return false;
  }

  function getState() {
    const serialized = Array.from(tracks.values()).map((t) => ({
      id: t.id,
      label: t.label,
      lang: t.lang,
      source: t.source,
      loaded: Boolean(t.loaded),
      cues: Array.isArray(t.cues)
        ? t.cues.map((c) => ({ start: c.start, end: c.end, text: c.text }))
        : []
    }));
    return {
      tracks: serialized,
      selectedTrackId
    };
  }

  function scheduleTracksBroadcast() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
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
    }, 120);
  }

  function deriveTrackKey(url, lang, label) {
    if (lang) return `net:${lang.toLowerCase()}`;
    if (label) return `net:${label.toLowerCase()}`;
    try {
      const u = new URL(url, location.href);
      const qLang = u.searchParams.get('lang') || u.searchParams.get('tlang');
      if (qLang) return `net:${qLang.toLowerCase()}`;
      const cleanPath = u.pathname.replace(/[-_]?\d+\.vtt$/i, '.vtt');
      return `net:${u.hostname}${cleanPath}`;
    } catch {
      return 'net:default';
    }
  }

  function deriveTrackLabel(url, lang, label) {
    if (label) return label;
    if (lang) return lang.toUpperCase();
    try {
      const u = new URL(url, location.href);
      const qLang = u.searchParams.get('lang') || u.searchParams.get('tlang');
      if (qLang) return qLang.toUpperCase();
      const base = u.pathname.split('/').pop() || 'Subtitles';
      const cleaned = base.replace(/\.(vtt|srt|ttml|dfxp)$/i, '').replace(/[-_]?\d+$/, '');
      return cleaned && cleaned.length <= 24 ? cleaned : 'Subtitles';
    } catch {
      return 'Subtitles';
    }
  }

  function pickBestTrackId() {
    const all = Array.from(tracks.values());
    if (all.length === 0) return null;

    const navLang = (navigator.language || 'en').split('-')[0].toLowerCase();
    all.sort((a, b) => {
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

    return all[0].id;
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

  function upsertTrack({ id, label, lang, cues, source, baseUrl, loaded = true }) {
    const existing = tracks.get(id);
    if (existing) {
      if (cues && cues.length > 0) {
        existing.cues = source === 'network' ? mergeCues(existing.cues, cues) : normalizeCues(cues);
        existing.loaded = true;
      }
      if (label && (!existing.label || existing.label === 'Subtitles')) existing.label = label;
      if (lang && !existing.lang) existing.lang = lang;
      if (baseUrl) existing.baseUrl = baseUrl;
    } else {
      tracks.set(id, {
        id,
        label: label || (lang ? lang.toUpperCase() : 'Subtitles'),
        lang: lang || '',
        cues: cues ? normalizeCues(cues) : [],
        source,
        baseUrl: baseUrl || '',
        loaded
      });
    }

    if (!selectedTrackId || !tracks.has(selectedTrackId)) {
      selectedTrackId = pickBestTrackId();
    } else {
      const cur = tracks.get(selectedTrackId);
      if (cur && cur.cues.length === 0 && cues && cues.length > 0) {
        selectedTrackId = id;
      }
    }

    const active = selectedTrackId ? tracks.get(selectedTrackId) : null;
    if (active && !active.loaded && active.baseUrl) {
      loadYouTubeTrackIfNeeded(active);
    }

    scheduleTracksBroadcast();
  }

  function selectTrack(trackId) {
    if (!trackId || !tracks.has(trackId)) return false;
    selectedTrackId = trackId;
    const track = tracks.get(trackId);
    if (track && !track.loaded && track.baseUrl) {
      loadYouTubeTrackIfNeeded(track);
    }
    scheduleTracksBroadcast();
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

  function fetchSubtitleUrl(url, label, lang) {
    if (!url || fetchedUrls.has(url)) return;
    fetchedUrls.add(url);

    fetch(url)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        const cues = parseSubtitleText(text);
        if (cues.length > 0) {
          const id = deriveTrackKey(url, lang, label);
          upsertTrack({
            id,
            label: deriveTrackLabel(url, lang, label),
            lang: lang || '',
            cues,
            source: 'network'
          });
        }
      })
      .catch(() => {});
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
        fetchSubtitleUrl(src, el.label || '', el.srclang || '');
      }
    });
  }

  function scanResourceTimings() {
    if (!performance || typeof performance.getEntriesByType !== 'function') return;
    try {
      const entries = performance.getEntriesByType('resource');
      for (let i = 0; i < entries.length; i++) {
        const name = entries[i].name;
        if (!name || fetchedUrls.has(name)) continue;
        if (/\.(vtt|srt|ttml|dfxp)(\?|$|#)/i.test(name)) {
          fetchSubtitleUrl(name, '', '');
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

  function scanAll() {
    if (location.href !== currentUrl) {
      currentUrl = location.href;
      tracks.clear();
      fetchedUrls.clear();
      selectedTrackId = null;
      scheduleTracksBroadcast();
      requestYouTubeTracks();
    }

    const videos = utils.findAllVideos();
    for (const v of videos) {
      scanVideoSubtitles(v);
    }
    scanResourceTimings();
  }

  // --- Initialization & Listeners ---

  function handleWindowMessage(e) {
    if (e.source !== window || !e.data || e.data.source !== MSG_SOURCE) return;

    if (e.data.type === 'SUBTITLE_DATA' && e.data.text) {
      const cues = parseSubtitleText(e.data.text);
      if (cues.length === 0) return;

      let matchedYtId = null;
      if (e.data.url && e.data.url.includes('timedtext')) {
        for (const [tid, t] of tracks.entries()) {
          if (t.source === 'youtube' && e.data.lang && t.lang === e.data.lang) {
            matchedYtId = tid;
            break;
          }
        }
      }

      const id = matchedYtId || deriveTrackKey(e.data.url, e.data.lang, e.data.label);
      upsertTrack({
        id,
        label: deriveTrackLabel(e.data.url, e.data.lang, e.data.label),
        lang: e.data.lang || '',
        cues,
        source: matchedYtId ? 'youtube' : 'network',
        loaded: true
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

    window.addEventListener('message', handleWindowMessage);
    document.addEventListener('keydown', handleKeyDown, true);

    chrome.storage?.onChanged?.addListener((changes) => {
      if (changes.shortcutsEnabled !== undefined) {
        shortcutsEnabled = Boolean(changes.shortcutsEnabled.newValue);
      }
    });

    scanAll();
    try {
      window.postMessage({ source: MSG_SOURCE, type: 'REQUEST_BUFFERED_SUBTITLES' }, '*');
    } catch {}
    requestYouTubeTracks();
    setTimeout(() => {
      scanAll();
      requestYouTubeTracks();
    }, 1000);
    setInterval(scanAll, 2500);
  }

  return {
    init,
    hasSubtitles,
    getState,
    selectTrack,
    // Exposed for automated parser verification
    _parseSubtitleText: parseSubtitleText,
    _formatCuesForCopy: formatCuesForCopy
  };
})();
