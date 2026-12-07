// content/utils.js
// TunePlay Shared Utilities — Universal HTML5 Video Discovery & Helpers

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.utils = (function () {
  'use strict';

  const MIN_SPEED = 0.1;
  const MAX_SPEED = 16.0;
  let lastInteractedVideo = null;
  const videoIds = new WeakMap();
  let nextVideoId = 1;

  function getVideoId(video) {
    if (!video || typeof video !== 'object') return 0;
    let id = videoIds.get(video);
    if (!id) {
      id = nextVideoId++;
      videoIds.set(video, id);
    }
    return id;
  }

  function getLastInteractedVideo() {
    return lastInteractedVideo && lastInteractedVideo.isConnected ? lastInteractedVideo : null;
  }

  function installInteractionTrackers() {
    const markVideo = (ev) => {
      const target = ev && ev.target;
      if (target && target.tagName === 'VIDEO') {
        lastInteractedVideo = target;
        getVideoId(target);
      }
    };
    try {
      document.addEventListener('play', markVideo, true);
      document.addEventListener('playing', markVideo, true);
      document.addEventListener('seeking', markVideo, true);
      document.addEventListener('pointerdown', markVideo, true);
    } catch {}
  }
  installInteractionTrackers();

  // 1. Recursively find all <video> elements including inside open Shadow DOMs
  function findAllVideos(root = document, results = []) {
    if (!root || !root.querySelectorAll) return results;

    try {
      const videos = root.querySelectorAll('video');
      for (let i = 0; i < videos.length; i++) {
        results.push(videos[i]);
      }

      // Traverse open shadow roots
      const elements = root.querySelectorAll('*');
      for (let i = 0; i < elements.length; i++) {
        const sr = elements[i].shadowRoot;
        if (sr) {
          findAllVideos(sr, results);
        }
      }
    } catch (e) {}

    return results;
  }

  // 2. Check if a video element is visibly rendered in the viewport
  function getVisibleArea(el) {
    if (!el || !el.getBoundingClientRect) return 0;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return 0;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return 0;

    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const visibleW = Math.max(0, Math.min(rect.right, vw) - Math.max(rect.left, 0));
    const visibleH = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));

    return visibleW * visibleH;
  }

  // 3. Rank and return the best active <video> element in this frame
  function findActiveVideo(preferredVideo = null) {
    if (preferredVideo && preferredVideo.isConnected && preferredVideo.videoWidth > 0) {
      return preferredVideo;
    }

    const videos = findAllVideos();
    if (videos.length === 0) return null;

    let bestVideo = null;
    let bestScore = -1;

    for (const v of videos) {
      let score = 0;
      const visibleArea = getVisibleArea(v);
      const hasFrames = v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;

      if (!v.paused && !v.ended && hasFrames) score += 10000000;
      if (v === lastInteractedVideo && v.isConnected && hasFrames) score += 2000000;
      if (hasFrames) score += 1000000;
      if (visibleArea > 0) score += visibleArea;
      else {
        const rect = v.getBoundingClientRect();
        score += (rect.width * rect.height) * 0.1;
      }

      if (score > bestScore) {
        bestScore = score;
        bestVideo = v;
      }
    }

    return bestVideo;
  }

  // 4. Clamp and normalize playback speed
  function clampSpeed(value) {
    const num = parseFloat(value);
    if (!Number.isFinite(num)) return 1.0;
    const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, num));
    return Math.round(clamped * 100) / 100;
  }

  // 5. Format speed nicely ("1x", "1.25x", "1.5x", "2x", "0.75x")
  function formatSpeed(speed) {
    const clean = clampSpeed(speed);
    if (Number.isInteger(clean)) return `${clean}x`;
    const fixed = clean.toFixed(2).replace(/0$/, '');
    return `${fixed}x`;
  }

  // 6. Format seconds into timestamp ("03m45s" or "1h02m15s")
  function formatTimestamp(seconds) {
    const totalSeconds = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (h > 0) return `${h}h${pad(m)}m${pad(s)}s`;
    return `${pad(m)}m${pad(s)}s`;
  }

  // 7. Extract clean page/video title across any website
  function getVideoTitle(video) {
    try {
      if (video) {
        const directTitle = video.getAttribute('title') || video.getAttribute('aria-label');
        if (directTitle && directTitle.trim().length > 2) {
          return sanitizeFilename(directTitle.trim());
        }
      }

      // Common video player heading selectors (YouTube, Vimeo, generic)
      const heading = document.querySelector(
        'h1.ytd-watch-metadata yt-formatted-string, #title h1, .vp-title-header h1, [data-testid="video-title"]'
      );
      if (heading && heading.textContent && heading.textContent.trim()) {
        return sanitizeFilename(heading.textContent.trim());
      }

      const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
      if (ogTitle && ogTitle.trim()) {
        return sanitizeFilename(ogTitle.trim());
      }

      if (document.title && document.title.trim()) {
        const cleaned = document.title
          .replace(/\s*[-–|]\s*(YouTube|Vimeo|Twitch|Dailymotion|Netflix)\s*$/i, '')
          .trim();
        if (cleaned) return sanitizeFilename(cleaned);
      }

      if (location.hostname) {
        return sanitizeFilename(location.hostname.replace(/^www\./, ''));
      }
    } catch (e) {}

    return 'Video_Screenshot';
  }

  // 8. Sanitize text for safe filenames
  function sanitizeFilename(title) {
    return (title || 'Video_Screenshot')
      .replace(/[/\\?%*:|"<>]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .substring(0, 80) || 'Video_Screenshot';
  }

  // 9. Detect if the user is typing in an input/editable field
  function isEditableTarget(target) {
    if (!target) return false;
    const path = typeof target.composedPath === 'function' ? target.composedPath() : [target];
    for (const el of path) {
      if (!(el instanceof Element)) continue;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      if (el.getAttribute && el.getAttribute('role') === 'textbox') return true;
    }
    return false;
  }

  // 10. Current hostname key for per-site speed storage
  function getSiteKey() {
    try {
      return (location.hostname || 'local').replace(/^www\./, '').toLowerCase();
    } catch (e) {
      return 'local';
    }
  }

  // 11. Convert Blob to Data URL
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  return {
    MIN_SPEED,
    MAX_SPEED,
    findAllVideos,
    getVisibleArea,
    findActiveVideo,
    getVideoId,
    getLastInteractedVideo,
    clampSpeed,
    formatSpeed,
    formatTimestamp,
    getVideoTitle,
    sanitizeFilename,
    isEditableTarget,
    getSiteKey,
    blobToDataUrl
  };
})();
