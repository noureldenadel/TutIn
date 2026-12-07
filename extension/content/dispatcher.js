// content/dispatcher.js
// TutIn Companion Content Script Bootstrapper & Message Bridge

window.TUNEPLAY = window.TUNEPLAY || {};

(function () {
  'use strict';

  const DEFAULTS = {
    speedEnabled: true,
    playbackRate: 1.0,
    speedStep: 0.25,
    rememberPerSite: false,
    siteSpeeds: {},
    overlayEnabled: true,
    shortcutsEnabled: true,
    sidePanelBtnEnabled: true,
    transcriptEnabled: true,
    screenshotEnabled: true,
    screenshotDownload: false,
    screenshotAction: 'copy',
    smartPauseEnabled: true,
    smartPauseDelay: 4
  };

  let smartPausedVideo = null;

  function syncOverlaySidePanelState(open) {
    if (window.TUNEPLAY.overlay && typeof window.TUNEPLAY.overlay.setTranscriptOpen === 'function') {
      window.TUNEPLAY.overlay.setTranscriptOpen(Boolean(open));
    }
    if (window.TUNEPLAY.playerControls && typeof window.TUNEPLAY.playerControls.setTranscriptOpen === 'function') {
      window.TUNEPLAY.playerControls.setTranscriptOpen(Boolean(open));
    }
  }

  function bootstrap(settings) {
    const merged = { ...DEFAULTS, ...(settings || {}) };

    if (window.TUNEPLAY.overlay) {
      window.TUNEPLAY.overlay.init(merged);
    }
    if (window.TUNEPLAY.playerControls) {
      window.TUNEPLAY.playerControls.init(merged);
    }
    if (window.TUNEPLAY.transcript) {
      window.TUNEPLAY.transcript.init(merged);
    }
    if (window.TUNEPLAY.screenshot) {
      window.TUNEPLAY.screenshot.init(merged);
    }
    if (window.TUNEPLAY.speed) {
      window.TUNEPLAY.speed.init(merged);
    }

    try {
      chrome.runtime?.sendMessage?.({ type: 'GET_SIDE_PANEL_STATE' }, (resp) => {
        void chrome.runtime.lastError;
        if (resp && typeof resp.open === 'boolean') {
          syncOverlaySidePanelState(resp.open);
        }
      });
    } catch {}
  }

  const storageArea = chrome.storage?.sync || chrome.storage?.local;
  if (storageArea) {
    storageArea.get(null, (items) => {
      bootstrap(items);
    });
  } else {
    bootstrap(DEFAULTS);
  }

  chrome.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    const utils = window.TUNEPLAY.utils;

    if (message.type === 'SIDE_PANEL_STATE') {
      syncOverlaySidePanelState(Boolean(message.open));
      return false;
    }

    if (message.type === 'GET_PAGE_METADATA') {
      if (window.top !== window) return false;
      const ogImage = document.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';
      const cleanedTitle = utils.getVideoTitle(utils.findActiveVideo());
      sendResponse({
        url: location.href,
        title: cleanedTitle || document.title || location.hostname,
        ogImage
      });
      return true;
    }

    if (message.type === 'GET_VIDEO_STATE') {
      const video = utils.findActiveVideo();
      if (!video) return false;

      const speedState = window.TUNEPLAY.speed
        ? window.TUNEPLAY.speed.getState()
        : { currentSpeed: video.playbackRate, isEnabled: true };
      sendResponse({
        hasVideo: true,
        speed: utils.clampSpeed(video.playbackRate || speedState.currentSpeed),
        speedEnabled: speedState.isEnabled,
        paused: Boolean(video.paused),
        currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
        hostname: utils.getSiteKey(),
        pageUrl: location.href,
        title: utils.getVideoTitle(video)
      });
      return true;
    }

    if (message.type === 'SEEK_VIDEO') {
      const video = utils.findActiveVideo();
      if (!video) return false;
      const targetTime = Math.max(0, Number(message.time) || 0);
      try {
        video.currentTime = targetTime;
        if (message.playIfPaused && video.paused) {
          void video.play().catch(() => {});
        }
        sendResponse({ success: true, currentTime: video.currentTime });
      } catch (err) {
        sendResponse({ success: false, error: err?.message || 'Seek failed' });
      }
      return true;
    }

    if (message.type === 'SET_VIDEO_PLAYBACK') {
      const video = utils.findActiveVideo();
      if (!video) return false;
      if (message.action === 'pause') {
        if (!video.paused && !video.ended) {
          smartPausedVideo = video;
          video.pause();
          sendResponse({ success: true, pausedByExtension: true });
        } else {
          sendResponse({ success: true, pausedByExtension: false });
        }
        return true;
      }
      if (message.action === 'resume') {
        const target = smartPausedVideo && smartPausedVideo.isConnected ? smartPausedVideo : video;
        const shouldResume = Boolean(smartPausedVideo) || Boolean(message.force);
        smartPausedVideo = null;
        if (shouldResume && target.paused && !target.ended) {
          void target.play().catch(() => {});
        }
        sendResponse({ success: true, resumed: shouldResume });
        return true;
      }
      if (message.action === 'play') {
        smartPausedVideo = null;
        if (video.paused && !video.ended) {
          void video.play().catch(() => {});
        }
        sendResponse({ success: true });
        return true;
      }
      return false;
    }

    if (message.type === 'GET_TRANSCRIPT_STATE') {
      if (window.TUNEPLAY.transcript && typeof window.TUNEPLAY.transcript.getState === 'function') {
        const state = window.TUNEPLAY.transcript.getState();
        const video = utils.findActiveVideo();
        if (video || (state.tracks && state.tracks.length > 0) || window.top === window) {
          sendResponse(state);
          return true;
        }
      }
      return false;
    }

    if (message.type === 'SELECT_TRANSCRIPT_TRACK') {
      if (window.TUNEPLAY.transcript && typeof window.TUNEPLAY.transcript.selectTrack === 'function') {
        const ok = window.TUNEPLAY.transcript.selectTrack(message.trackId);
        if (ok) {
          sendResponse({ success: true });
          return true;
        }
      }
      return false;
    }

    if (message.type === 'BROADCAST_TRANSCRIPT_DEBUG') {
      if (window.TUNEPLAY.transcript && typeof window.TUNEPLAY.transcript.getDebugSnapshot === 'function') {
        const report = window.TUNEPLAY.transcript.getDebugSnapshot();
        if (
          window.top === window ||
          report.videos.length > 0 ||
          report.tracks.length > 0 ||
          report.events.length > 0
        ) {
          try {
            chrome.runtime?.sendMessage?.({
              type: 'TRANSCRIPT_DEBUG_REPORT',
              report
            }, () => {
              void chrome.runtime.lastError;
            });
          } catch {}
        }
      }
      return false;
    }

    if (message.type === 'SET_SPEED') {
      if (window.TUNEPLAY.speed && message.speed !== undefined) {
        const applied = window.TUNEPLAY.speed.setSpeed(message.speed, {
          showFeedback: Boolean(message.showFeedback),
          persist: Boolean(message.persist)
        });
        const video = utils.findActiveVideo();
        if (video) {
          sendResponse({ success: true, speed: applied });
          return true;
        }
      }
      return false;
    }

    if (message.type === 'CAPTURE_SCREENSHOT') {
      const video = utils.findActiveVideo();
      if (!video) return false;

      if (window.TUNEPLAY.screenshot) {
        window.TUNEPLAY.screenshot
          .capture({
            invertAction: Boolean(message.invertAction),
            targetVideo: video,
            returnDataUrl: true,
            silentToast: Boolean(message.silentToast)
          })
          .then((result) =>
            sendResponse({
              ...result,
              currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
              pageUrl: location.href,
              title: utils.getVideoTitle(video)
            })
          )
          .catch((err) => sendResponse({ success: false, error: err?.message || 'Capture failed' }));
        return true;
      }
      return false;
    }

    return false;
  });
})();
