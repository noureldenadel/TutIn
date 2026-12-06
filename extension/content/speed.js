// content/speed.js
// TunePlay Universal Playback Speed Controller

window.TUNEPLAY = window.TUNEPLAY || {};

window.TUNEPLAY.speed = (function () {
  'use strict';

  const utils = window.TUNEPLAY.utils;

  let isEnabled = true;
  let currentSpeed = 1.0;
  let lastCustomSpeed = 1.5;
  let speedStep = 0.25;
  let rememberPerSite = false;
  let siteSpeeds = {};
  let shortcutsEnabled = true;

  // Track videos we've already attached listeners to
  const boundVideos = new WeakSet();
  // Timestamp of last programmatic rate enforcement per video to avoid loops
  const lastLoadEventMap = new WeakMap();
  let isApplyingInternally = false;
  let storageDebounceTimer = null;

  function getTargetSpeed() {
    if (!isEnabled) return 1.0;
    return utils.clampSpeed(currentSpeed);
  }

  function applySpeedToVideo(video, speed = getTargetSpeed()) {
    if (!video) return;
    const clamped = utils.clampSpeed(speed);

    try {
      if (Math.abs(video.playbackRate - clamped) > 0.001) {
        isApplyingInternally = true;
        video.playbackRate = clamped;
        video.defaultPlaybackRate = clamped;
        isApplyingInternally = false;
      }
    } catch (err) {
      isApplyingInternally = false;
    }
  }

  function applySpeedToAll(speed = getTargetSpeed()) {
    const videos = utils.findAllVideos();
    for (const v of videos) {
      bindVideo(v);
      applySpeedToVideo(v, speed);
    }
    notifyOverlay(speed);
  }

  function notifyOverlay(speed = getTargetSpeed()) {
    if (window.TUNEPLAY.overlay && typeof window.TUNEPLAY.overlay.updateSpeedDisplay === 'function') {
      window.TUNEPLAY.overlay.updateSpeedDisplay(speed, isEnabled);
    }
  }

  function bindVideo(video) {
    if (!video || boundVideos.has(video)) return;
    boundVideos.add(video);

    const enforceOnLoad = () => {
      lastLoadEventMap.set(video, Date.now());
      if (isEnabled) {
        applySpeedToVideo(video, getTargetSpeed());
      }
    };

    ['loadedmetadata', 'canplay', 'play', 'playing', 'durationchange'].forEach((evt) => {
      video.addEventListener(evt, enforceOnLoad, { passive: true });
    });

    // Guard against players resetting playbackRate right after media starts
    video.addEventListener('ratechange', () => {
      if (isApplyingInternally || !isEnabled) return;

      const target = getTargetSpeed();
      if (Math.abs(video.playbackRate - target) < 0.001) return;

      const lastLoad = lastLoadEventMap.get(video) || 0;
      const sinceLoad = Date.now() - lastLoad;

      // If the player reset speed to 1.0 right after loading/playing, re-enforce desired speed
      if (sinceLoad < 2000 && Math.abs(video.playbackRate - 1.0) < 0.001 && Math.abs(target - 1.0) > 0.001) {
        applySpeedToVideo(video, target);
      } else {
        // Sync with explicit native player speed changes so UI stays consistent
        const externalRate = utils.clampSpeed(video.playbackRate);
        if (Math.abs(externalRate - currentSpeed) > 0.001) {
          currentSpeed = externalRate;
          if (Math.abs(currentSpeed - 1.0) > 0.001) {
            lastCustomSpeed = currentSpeed;
          }
          notifyOverlay(currentSpeed);
        }
      }
    }, { passive: true });

    if (isEnabled) {
      applySpeedToVideo(video, getTargetSpeed());
    }
  }

  function persistSpeed(speed) {
    if (storageDebounceTimer) clearTimeout(storageDebounceTimer);
    storageDebounceTimer = setTimeout(() => {
      const payload = { playbackRate: speed };
      if (rememberPerSite) {
        const host = utils.getSiteKey();
        siteSpeeds = { ...siteSpeeds, [host]: speed };
        payload.siteSpeeds = siteSpeeds;
      }
      chrome.storage?.sync?.set(payload);
      chrome.storage?.local?.set(payload);
    }, 180);
  }

  function setSpeed(newSpeed, { showFeedback = false, persist = true, targetVideo = null } = {}) {
    const clamped = utils.clampSpeed(newSpeed);
    currentSpeed = clamped;
    if (Math.abs(clamped - 1.0) > 0.001) {
      lastCustomSpeed = clamped;
    }

    if (!isEnabled) {
      isEnabled = true;
      chrome.storage?.sync?.set({ speedEnabled: true });
    }

    applySpeedToAll(clamped);

    if (persist) {
      persistSpeed(clamped);
    }

    if (showFeedback && window.TUNEPLAY.overlay) {
      const active = targetVideo || utils.findActiveVideo();
      window.TUNEPLAY.overlay.showToast(`Speed: ${utils.formatSpeed(clamped)}`, 'speed', active);
    }

    return clamped;
  }

  function stepSpeed(delta, options = {}) {
    const base = isEnabled ? currentSpeed : 1.0;
    return setSpeed(base + delta, options);
  }

  function toggleResetSpeed(options = {}) {
    if (Math.abs(currentSpeed - 1.0) > 0.001) {
      lastCustomSpeed = currentSpeed;
      return setSpeed(1.0, options);
    }
    const restore = Math.abs(lastCustomSpeed - 1.0) > 0.001 ? lastCustomSpeed : 1.5;
    return setSpeed(restore, options);
  }

  function scanAndAttach() {
    const videos = utils.findAllVideos();
    for (const v of videos) {
      bindVideo(v);
      if (isEnabled && Math.abs(v.playbackRate - getTargetSpeed()) > 0.001) {
        // Only enforce if video just initialized or matches default 1.0 when user wants custom speed
        const lastLoad = lastLoadEventMap.get(v) || 0;
        if (Date.now() - lastLoad < 1500) {
          applySpeedToVideo(v, getTargetSpeed());
        }
      }
    }
  }

  function loadFromSettings(settings = {}) {
    if (settings.speedEnabled !== undefined) {
      isEnabled = Boolean(settings.speedEnabled);
    }
    if (settings.speedStep !== undefined) {
      speedStep = Math.max(0.05, Math.min(1.0, parseFloat(settings.speedStep) || 0.25));
    }
    if (settings.rememberPerSite !== undefined) {
      rememberPerSite = Boolean(settings.rememberPerSite);
    }
    if (settings.siteSpeeds && typeof settings.siteSpeeds === 'object') {
      siteSpeeds = { ...settings.siteSpeeds };
    }
    if (settings.shortcutsEnabled !== undefined) {
      shortcutsEnabled = Boolean(settings.shortcutsEnabled);
    }

    const host = utils.getSiteKey();
    if (rememberPerSite && siteSpeeds[host] !== undefined) {
      currentSpeed = utils.clampSpeed(siteSpeeds[host]);
    } else if (settings.playbackRate !== undefined) {
      currentSpeed = utils.clampSpeed(settings.playbackRate);
    }

    if (Math.abs(currentSpeed - 1.0) > 0.001) {
      lastCustomSpeed = currentSpeed;
    }

    applySpeedToAll(getTargetSpeed());
  }

  // Keyboard shortcuts: [ slower, ] faster, \ toggle 1x / previous speed
  function handleKeyDown(e) {
    if (!shortcutsEnabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (utils.isEditableTarget(e)) return;

    const key = e.key;
    if (key !== '[' && key !== ']' && key !== '{' && key !== '}' && key !== '\\') return;

    const activeVideo = utils.findActiveVideo();
    if (!activeVideo) return;

    e.preventDefault();
    e.stopPropagation();

    const fineStep = e.shiftKey ? 0.1 : speedStep;

    if (key === '[' || key === '{') {
      stepSpeed(-fineStep, { showFeedback: true, persist: true, targetVideo: activeVideo });
    } else if (key === ']' || key === '}') {
      stepSpeed(fineStep, { showFeedback: true, persist: true, targetVideo: activeVideo });
    } else if (key === '\\') {
      toggleResetSpeed({ showFeedback: true, persist: true, targetVideo: activeVideo });
    }
  }

  function init(initialSettings) {
    loadFromSettings(initialSettings);

    // Capture play/loadedmetadata globally (catches dynamically inserted & shadow DOM videos)
    document.addEventListener('play', (e) => {
      const target = e.composedPath ? e.composedPath()[0] : e.target;
      if (target && target.tagName === 'VIDEO') {
        bindVideo(target);
        if (isEnabled) applySpeedToVideo(target, getTargetSpeed());
      }
    }, true);

    document.addEventListener('loadedmetadata', (e) => {
      const target = e.composedPath ? e.composedPath()[0] : e.target;
      if (target && target.tagName === 'VIDEO') {
        lastLoadEventMap.set(target, Date.now());
        bindVideo(target);
        if (isEnabled) applySpeedToVideo(target, getTargetSpeed());
      }
    }, true);

    document.addEventListener('keydown', handleKeyDown, true);

    // Watch storage updates in real time
    chrome.storage?.onChanged?.addListener((changes) => {
      let needsApply = false;

      if (changes.speedEnabled !== undefined) {
        isEnabled = Boolean(changes.speedEnabled.newValue);
        needsApply = true;
      }
      if (changes.speedStep !== undefined) {
        speedStep = Math.max(0.05, Math.min(1.0, parseFloat(changes.speedStep.newValue) || 0.25));
      }
      if (changes.rememberPerSite !== undefined) {
        rememberPerSite = Boolean(changes.rememberPerSite.newValue);
        const host = utils.getSiteKey();
        if (rememberPerSite && siteSpeeds[host] !== undefined) {
          currentSpeed = utils.clampSpeed(siteSpeeds[host]);
        }
        needsApply = true;
      }
      if (changes.siteSpeeds !== undefined && changes.siteSpeeds.newValue) {
        siteSpeeds = { ...changes.siteSpeeds.newValue };
        if (rememberPerSite) {
          const host = utils.getSiteKey();
          if (siteSpeeds[host] !== undefined) {
            currentSpeed = utils.clampSpeed(siteSpeeds[host]);
            needsApply = true;
          }
        }
      }
      if (changes.playbackRate !== undefined && !rememberPerSite) {
        currentSpeed = utils.clampSpeed(changes.playbackRate.newValue);
        if (Math.abs(currentSpeed - 1.0) > 0.001) {
          lastCustomSpeed = currentSpeed;
        }
        needsApply = true;
      }
      if (changes.shortcutsEnabled !== undefined) {
        shortcutsEnabled = Boolean(changes.shortcutsEnabled.newValue);
      }

      if (needsApply) {
        applySpeedToAll(getTargetSpeed());
      }
    });

    scanAndAttach();
    setInterval(scanAndAttach, 1500);
  }

  return {
    init,
    setSpeed,
    stepSpeed,
    toggleResetSpeed,
    applySpeedToAll,
    getState: () => ({
      isEnabled,
      currentSpeed: getTargetSpeed(),
      speedStep,
      rememberPerSite
    })
  };
})();
