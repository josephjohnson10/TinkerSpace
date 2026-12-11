const elements = {
  clipSelect: document.getElementById('clip-select'),
  clipBadge: document.getElementById('clip-badge'),
  clipDims: document.getElementById('clip-dims'),
  video: document.getElementById('clip-video'),
  descTrack: document.getElementById('track-descriptions'),
  momentHeading: document.getElementById('moment-heading'),
  momentTime: document.getElementById('moment-time'),
  playClipBtn: document.getElementById('play-clip-btn'),
  readoutText: document.getElementById('readout-text'),
  readoutNote: document.getElementById('readout-note'),
  prevBtn: document.getElementById('prev-btn'),
  readBtn: document.getElementById('read-btn'),
  nextBtn: document.getElementById('next-btn'),
  stopBtn: document.getElementById('stop-btn'),
  qaButtons: [...document.querySelectorAll('.qa-btn')],
  qaAnswer: document.getElementById('qa-answer'),
  footer: document.getElementById('provenance-footer'),
  timelineProgress: document.getElementById('timeline-progress'),
  timelineSegments: document.getElementById('timeline-segments'),
  timeElapsed: document.getElementById('time-elapsed'),
  timeTotal: document.getElementById('time-total'),
};

const INTER_MOMENT_DELAY_MS = 450;

const state = {
  activeClip: null,
  // -1 means Overview; 0..N-1 means Moment index.
  cursor: -1,
  lastSpokenTarget: 'readout',
  speechSessionId: 0,
  isReadingFlow: false,
  isSpeaking: false,
  flowTimerId: null,
  activeUtterance: null,
};

function syncAriaLive() {
  // Suppress polite live updates during app narration or active video playback so
  // screen readers do not talk over browser TTS or match audio.
  const mode = state.isSpeaking || !elements.video.paused ? 'off' : 'polite';
  elements.readoutText.setAttribute('aria-live', mode);
  elements.qaAnswer.setAttribute('aria-live', mode);
}

function setBtnLabel(btn, text) {
  const label = btn.querySelector('.btn-label');
  if (label) label.textContent = text;
  else btn.textContent = text;
}

function updateSpeechLabels() {
  setBtnLabel(elements.readBtn, state.isSpeaking ? 'Pause Reading' : 'Read Aloud');
  elements.readBtn.dataset.speaking = String(state.isSpeaking);
}

function updatePlayLabel() {
  setBtnLabel(elements.playClipBtn, elements.video.paused ? 'Play Clip' : 'Pause Clip');
  elements.playClipBtn.dataset.playing = String(!elements.video.paused);
}

function stopAudio({ pauseVideo = true, keepFlow = false } = {}) {
  state.speechSessionId += 1;
  if (state.flowTimerId !== null) {
    clearTimeout(state.flowTimerId);
    state.flowTimerId = null;
  }
  state.activeUtterance = null;
  if ('speechSynthesis' in window) {
    const synth = window.speechSynthesis;
    if (synth.speaking || synth.pending || synth.paused) {
      synth.cancel();
    }
  }
  if (!keepFlow) {
    state.isReadingFlow = false;
    state.isSpeaking = false;
  }
  if (pauseVideo && !elements.video.paused) {
    elements.video.pause();
  }
  syncAriaLive();
  updatePlayLabel();
  updateSpeechLabels();
}

function speakUtterance(text, { continuous = false } = {}) {
  if (!('speechSynthesis' in window)) {
    stopAudio({ pauseVideo: true });
    elements.readoutNote.hidden = false;
    elements.readoutNote.textContent = 'Browser voice is unavailable; readable text remains on screen.';
    return;
  }
  if (!text) return;

  const synth = window.speechSynthesis;
  const hadActiveSpeech = Boolean(synth.speaking || synth.pending || synth.paused);
  stopAudio({ pauseVideo: true, keepFlow: true });
  state.isReadingFlow = continuous;
  state.isSpeaking = true;
  syncAriaLive();
  updateSpeechLabels();

  const sessionId = ++state.speechSessionId;
  const utterance = new SpeechSynthesisUtterance(formatCommentatorSpeech(text));
  utterance.lang = 'en-US';
  const voice = pickCommentatorVoice();
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || 'en-US';
  }
  utterance.rate = 1.05;
  utterance.pitch = 1.0;
  state.activeUtterance = utterance;

  utterance.onend = () => {
    if (sessionId !== state.speechSessionId) return;
    state.activeUtterance = null;

    const events = state.activeClip?.events || [];
    if (continuous && state.isReadingFlow && state.cursor < events.length - 1) {
      const nextIndex = state.cursor + 1;
      state.flowTimerId = setTimeout(() => {
        if (sessionId !== state.speechSessionId || !state.isReadingFlow) return;
        state.flowTimerId = null;
        setCursor(nextIndex, { continueReading: true });
      }, INTER_MOMENT_DELAY_MS);
      return;
    }

    state.isReadingFlow = false;
    state.isSpeaking = false;
    syncAriaLive();
    updateSpeechLabels();
  };

  utterance.onerror = (event) => {
    if (sessionId !== state.speechSessionId) return;
    state.activeUtterance = null;
    state.isReadingFlow = false;
    state.isSpeaking = false;
    syncAriaLive();
    updateSpeechLabels();
    if (event?.error && event.error !== 'canceled' && event.error !== 'interrupted') {
      elements.readoutNote.hidden = false;
      elements.readoutNote.textContent = 'Browser voice could not play; readable text remains on screen.';
    }
  };

  const dispatchSpeech = () => {
    if (sessionId !== state.speechSessionId) return;
    if (synth.paused) synth.resume();
    synth.speak(utterance);
  };

  if (hadActiveSpeech) {
    // Give Chromium a tick after cancel() before queueing the interrupting utterance.
    state.flowTimerId = setTimeout(() => {
      state.flowTimerId = null;
      dispatchSpeech();
    }, 40);
  } else {
    dispatchSpeech();
  }
}

function pickCommentatorVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const english = voices.filter((v) => /^en([-_]|$)/iu.test(v.lang || ''));
  if (!english.length) return null;
  const preferredNames = ['Daniel', 'Arthur', 'Oliver', 'Serena', 'Google UK English Male', 'Samantha'];
  for (const name of preferredNames) {
    const match = english.find((v) => v.name.includes(name));
    if (match) return match;
  }
  return english.find((v) => v.localService) || english[0];
}

function formatCommentatorSpeech(text) {
  return String(text || '')
    .replace(/\. (?=[A-Z])/gu, '... ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function currentSpeechText() {
  const clip = state.activeClip;
  if (!clip) return '';
  if (state.lastSpokenTarget === 'answer' && !elements.qaAnswer.hidden) {
    return elements.qaAnswer.textContent;
  }
  if (state.cursor < 0) {
    const warnings = (clip.warnings || []).join(' ');
    const prefix = clip.verificationStatus === 'verified_human' ? 'Match overview.' : 'Draft overview, unverified.';
    return `${prefix} ${clip.overview}${warnings ? ` Caution: ${warnings}` : ''}`;
  }
  const ev = clip.events[state.cursor];
  const unc = (ev.uncertainty || []).join(' ');
  const timeCue = `${ev.startSeconds.toFixed(1)} seconds.`;
  return `${ev.title}, ${timeCue} ${ev.description}${unc ? ` Caution: ${unc}` : ''}`;
}

function syncTimeline() {
  const clip = state.activeClip;
  const dur = Math.max(0.1, Number(clip?.durationSeconds) || 0.1);
  const current = Math.min(dur, Math.max(0, Number(elements.video.currentTime) || 0));
  const pct = (current / dur) * 100;
  elements.timelineProgress.style.width = `${pct.toFixed(2)}%`;
  elements.timeElapsed.textContent = `${current.toFixed(1)}s`;
  elements.timeTotal.textContent = `${dur.toFixed(1)}s`;

  const segButtons = elements.timelineSegments.querySelectorAll('.timeline-seg');
  segButtons.forEach((el, idx) => {
    el.classList.toggle('is-active', idx === state.cursor);
  });
}

function renderTimelineSegments(clip) {
  elements.timelineSegments.innerHTML = '';
  const events = clip?.events || [];
  const dur = Math.max(0.1, Number(clip?.durationSeconds) || 0.1);
  events.forEach((ev, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'timeline-seg';
    btn.tabIndex = -1;
    btn.title = `${ev.startSeconds.toFixed(1)}s – ${ev.endSeconds.toFixed(1)}s: ${ev.title}`;
    const leftPct = Math.max(0, (ev.startSeconds / dur) * 100);
    const widthPct = Math.max(2, ((ev.endSeconds - ev.startSeconds) / dur) * 100);
    btn.style.left = `${leftPct.toFixed(2)}%`;
    btn.style.width = `${Math.min(100 - leftPct, widthPct).toFixed(2)}%`;
    btn.addEventListener('click', () => setCursor(idx, { continueReading: state.isReadingFlow }));
    elements.timelineSegments.appendChild(btn);
  });
}

function updateClipBadges(clip) {
  if (!clip) return;
  if (clip.status === 'not_football') {
    elements.clipBadge.textContent = 'Non-Football Control';
    elements.clipBadge.dataset.kind = 'neutral';
  } else if (clip.verificationStatus === 'verified_human') {
    elements.clipBadge.textContent = 'Human Verified';
    elements.clipBadge.dataset.kind = 'verified';
  } else {
    elements.clipBadge.textContent = 'Unverified AI Draft';
    elements.clipBadge.dataset.kind = 'draft';
  }

  const dims = clip.width && clip.height ? `${clip.width}×${clip.height}` : 'MP4';
  const dur = Number(clip.durationSeconds || 0).toFixed(1);
  elements.clipDims.textContent = `${dims} · ${dur}s`;
}

function renderView() {
  const clip = state.activeClip;
  if (!clip) return;

  const events = clip.events || [];
  const hasMoments = events.length > 0;
  updatePlayLabel();
  updateSpeechLabels();
  updateClipBadges(clip);

  if (state.cursor < 0 || !events[state.cursor]) {
    elements.momentHeading.textContent = hasMoments ? `Overview · ${events.length} moments` : 'Overview';
    elements.momentTime.textContent = `0.0s — ${Number(clip.durationSeconds || 0).toFixed(1)}s`;
    elements.readoutText.textContent = clip.overview;
    const warnings = (clip.warnings || []).join(' ');
    elements.readoutNote.hidden = !warnings;
    elements.readoutNote.textContent = warnings ? `Note: ${warnings}` : '';
  } else {
    const ev = events[state.cursor];
    elements.momentHeading.textContent = `Moment ${state.cursor + 1} of ${events.length}`;
    elements.momentTime.textContent = `${ev.startSeconds.toFixed(1)}s — ${ev.endSeconds.toFixed(1)}s`;
    elements.readoutText.textContent = `${ev.title}. ${ev.description}`;
    const unc = (ev.uncertainty || []).join(' ');
    elements.readoutNote.hidden = !unc;
    elements.readoutNote.textContent = unc ? `Unclear: ${unc}` : '';
  }

  elements.prevBtn.disabled = !hasMoments || state.cursor < 0;
  elements.nextBtn.disabled = !hasMoments || state.cursor >= events.length - 1;
  for (const btn of elements.qaButtons) {
    btn.disabled = !hasMoments || state.cursor < 0;
  }

  elements.footer.textContent = `${clip.sourceLabel} · ${clip.licenseSummary} · ${clip.attribution}`;
  syncTimeline();
}

function clearAnswer() {
  state.lastSpokenTarget = 'readout';
  elements.qaAnswer.hidden = true;
  elements.qaAnswer.textContent = '';
}

function setCursor(nextCursor, { continueReading = false } = {}) {
  stopAudio({ pauseVideo: true, keepFlow: continueReading });
  state.cursor = nextCursor;
  clearAnswer();

  const clip = state.activeClip;
  if (clip && nextCursor >= 0 && clip.events[nextCursor]) {
    elements.video.currentTime = clip.events[nextCursor].startSeconds;
  } else {
    elements.video.currentTime = 0;
  }
  renderView();

  if (continueReading) {
    speakUtterance(currentSpeechText(), { continuous: true });
  }
}

async function askQuestion(kind) {
  const clip = state.activeClip;
  if (!clip || state.cursor < 0) return;
  const speakAnswer = state.isReadingFlow || state.isSpeaking;
  if (speakAnswer) {
    stopAudio({ pauseVideo: true });
  }
  const expectedClipId = clip.id;
  const expectedMoment = state.cursor;
  try {
    const res = await fetch(`/api/clips/${encodeURIComponent(clip.id)}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, momentIndex: expectedMoment }),
    });
    if (!res.ok) throw new Error('Question failed');
    const data = await res.json();
    if (state.activeClip?.id !== expectedClipId || state.cursor !== expectedMoment) return;
    elements.qaAnswer.hidden = false;
    elements.qaAnswer.textContent = data.answer;
    if (speakAnswer) {
      state.lastSpokenTarget = 'readout';
      speakUtterance(data.answer, { continuous: false });
    } else {
      state.lastSpokenTarget = 'answer';
    }
  } catch {
    if (state.activeClip?.id !== expectedClipId || state.cursor !== expectedMoment) return;
    elements.qaAnswer.hidden = false;
    elements.qaAnswer.textContent = 'Unable to load the answer right now.';
    if (speakAnswer) {
      state.lastSpokenTarget = 'readout';
      speakUtterance(elements.qaAnswer.textContent, { continuous: false });
    }
  }
}

async function loadClip(id) {
  stopAudio({ pauseVideo: true });
  try {
    const res = await fetch(`/api/clips/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error('Unavailable');
    const clip = await res.json();
    state.activeClip = clip;
    state.cursor = -1;
    clearAnswer();
    elements.video.src = clip.mediaUrl;
    elements.descTrack.src = `/api/clips/${encodeURIComponent(clip.id)}/vtt?kind=descriptions`;
    renderTimelineSegments(clip);
    renderView();
  } catch {
    elements.readoutText.textContent = 'Unable to load the selected clip.';
  }
}

function findMomentIndexAtTime(events, timeSeconds) {
  if (!events?.length) return -1;
  const exact = events.findIndex((ev) => timeSeconds >= ev.startSeconds && timeSeconds < ev.endSeconds);
  if (exact >= 0) return exact;
  return timeSeconds >= events[events.length - 1].startSeconds ? events.length - 1 : -1;
}

function bindEvents() {
  elements.clipSelect.addEventListener('change', (e) => loadClip(e.target.value));
  elements.prevBtn.addEventListener('click', () => {
    const continueReading = state.isReadingFlow || state.isSpeaking;
    setCursor(Math.max(-1, state.cursor - 1), { continueReading });
  });
  elements.nextBtn.addEventListener('click', () => {
    const max = (state.activeClip?.events?.length || 0) - 1;
    if (max >= 0) {
      const continueReading = state.isReadingFlow || state.isSpeaking;
      setCursor(Math.min(max, state.cursor + 1), { continueReading });
    }
  });
  elements.readBtn.addEventListener('click', () => {
    if (state.isSpeaking) {
      stopAudio({ pauseVideo: true });
      return;
    }
    if (state.lastSpokenTarget === 'answer' && !elements.qaAnswer.hidden) {
      const answerText = elements.qaAnswer.textContent;
      state.lastSpokenTarget = 'readout';
      speakUtterance(answerText, { continuous: false });
      return;
    }
    speakUtterance(currentSpeechText(), { continuous: true });
  });
  elements.stopBtn.addEventListener('click', () => stopAudio({ pauseVideo: true }));

  elements.playClipBtn.addEventListener('click', () => {
    if (elements.video.paused) {
      stopAudio({ pauseVideo: false });
      elements.video.play().catch(() => {});
    } else {
      elements.video.pause();
    }
  });

  elements.video.addEventListener('play', () => {
    stopAudio({ pauseVideo: false });
    syncAriaLive();
    updatePlayLabel();
  });
  elements.video.addEventListener('timeupdate', () => {
    syncTimeline();
    if (elements.video.paused || state.isSpeaking || !state.activeClip) return;
    const events = state.activeClip.events || [];
    const matched = findMomentIndexAtTime(events, elements.video.currentTime);
    if (matched >= 0 && matched !== state.cursor) {
      state.cursor = matched;
      clearAnswer();
      syncAriaLive();
      renderView();
    }
  });
  elements.video.addEventListener('pause', () => {
    updatePlayLabel();
    syncAriaLive();
    syncTimeline();
  });
  elements.video.addEventListener('ended', () => {
    updatePlayLabel();
    syncAriaLive();
    syncTimeline();
  });
  elements.video.addEventListener('error', () => {
    elements.readoutNote.hidden = false;
    elements.readoutNote.textContent = 'The clip audio/video could not be played in this browser.';
  });

  for (const btn of elements.qaButtons) {
    btn.addEventListener('click', () => askQuestion(btn.dataset.qa));
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      stopAudio({ pauseVideo: true });
    } else if (e.key === 'Tab' && state.isSpeaking) {
      // Yield immediately to screen-reader navigation focus so VoiceOver never collides with Read Aloud.
      stopAudio({ pauseVideo: false });
    }
  });
}

async function init() {
  bindEvents();
  try {
    const res = await fetch('/api/clips');
    if (!res.ok) throw new Error('Catalog error');
    const data = await res.json();
    for (const clip of data.clips || []) {
      const opt = document.createElement('option');
      opt.value = clip.id;
      opt.textContent = `${clip.title} (${clip.durationSeconds.toFixed(1)}s)`;
      elements.clipSelect.appendChild(opt);
    }
    const defaultClip = (data.clips || []).find((c) => c.id === 'clip-003') || data.clips?.[0];
    if (defaultClip) {
      elements.clipSelect.value = defaultClip.id;
      await loadClip(defaultClip.id);
    }
  } catch {
    elements.readoutText.textContent = 'Unable to connect to the local replay server.';
  }
}

init();
