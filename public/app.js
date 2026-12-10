const elements = {
  clipSelect: document.getElementById('clip-select'),
  video: document.getElementById('clip-video'),
  descTrack: document.getElementById('track-descriptions'),
  momentHeading: document.getElementById('moment-heading'),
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
};

const state = {
  activeClip: null,
  // -1 means Overview; 0..N-1 means Moment index.
  cursor: -1,
  lastSpokenTarget: 'readout',
  speechSessionId: 0,
};

function stopAudio({ pauseVideo = true } = {}) {
  state.speechSessionId += 1;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  if (pauseVideo && !elements.video.paused) {
    elements.video.pause();
  }
  updatePlayLabel();
}

function speakText(text) {
  if (!('speechSynthesis' in window)) {
    elements.readoutNote.hidden = false;
    elements.readoutNote.textContent = 'Browser voice is unavailable; readable text remains on screen.';
    return;
  }
  stopAudio({ pauseVideo: true });
  const sessionId = ++state.speechSessionId;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.onend = () => {
    if (sessionId !== state.speechSessionId) return;
  };
  utterance.onerror = () => {
    if (sessionId !== state.speechSessionId) return;
  };
  window.speechSynthesis.speak(utterance);
}

function updatePlayLabel() {
  elements.playClipBtn.textContent = elements.video.paused ? 'Play Clip' : 'Pause Clip';
}

function currentSpeechText() {
  const clip = state.activeClip;
  if (!clip) return '';
  if (state.lastSpokenTarget === 'answer' && !elements.qaAnswer.hidden) {
    return elements.qaAnswer.textContent;
  }
  if (state.cursor < 0) {
    const warnings = (clip.warnings || []).join(' ');
    return warnings ? `${clip.overview} Caveat: ${warnings}` : clip.overview;
  }
  const ev = clip.events[state.cursor];
  const unc = (ev.uncertainty || []).join(' ');
  return `Moment ${state.cursor + 1} of ${clip.events.length}, ${ev.startSeconds.toFixed(1)} seconds. ${ev.title}. ${ev.description}${unc ? ` Note: ${unc}` : ''}`;
}

function renderView() {
  const clip = state.activeClip;
  if (!clip) return;

  const events = clip.events || [];
  const hasMoments = events.length > 0;

  if (state.cursor < 0 || !hasMoments) {
    elements.momentHeading.textContent = clip.status === 'not_football'
      ? 'Overview · Not football'
      : `Overview · ${events.length} moment${events.length === 1 ? '' : 's'}`;
    elements.readoutText.textContent = clip.overview;
    const warnings = (clip.warnings || []).join(' ');
    elements.readoutNote.hidden = !warnings;
    elements.readoutNote.textContent = warnings ? `Note: ${warnings}` : '';
  } else {
    const ev = events[state.cursor];
    elements.momentHeading.textContent = `Moment ${state.cursor + 1} of ${events.length} (${ev.startSeconds.toFixed(1)}s – ${ev.endSeconds.toFixed(1)}s)`;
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
}

function setCursor(nextCursor) {
  stopAudio({ pauseVideo: true });
  state.cursor = nextCursor;
  state.lastSpokenTarget = 'readout';
  elements.qaAnswer.hidden = true;
  elements.qaAnswer.textContent = '';

  const clip = state.activeClip;
  if (clip && nextCursor >= 0 && clip.events[nextCursor]) {
    elements.video.currentTime = clip.events[nextCursor].startSeconds;
  } else {
    elements.video.currentTime = 0;
  }
  renderView();
}

async function askQuestion(kind) {
  const clip = state.activeClip;
  if (!clip || state.cursor < 0) return;
  try {
    const res = await fetch(`/api/clips/${encodeURIComponent(clip.id)}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, momentIndex: state.cursor }),
    });
    if (!res.ok) throw new Error('Question failed');
    const data = await res.json();
    state.lastSpokenTarget = 'answer';
    elements.qaAnswer.hidden = false;
    elements.qaAnswer.textContent = data.answer;
  } catch {
    elements.qaAnswer.hidden = false;
    elements.qaAnswer.textContent = 'Unable to load the answer right now.';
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
    state.lastSpokenTarget = 'readout';
    elements.qaAnswer.hidden = true;
    elements.qaAnswer.textContent = '';
    elements.video.src = clip.mediaUrl;
    elements.descTrack.src = `/api/clips/${encodeURIComponent(clip.id)}/vtt?kind=descriptions`;
    renderView();
  } catch {
    elements.readoutText.textContent = 'Unable to load the selected clip.';
  }
}

function bindEvents() {
  elements.clipSelect.addEventListener('change', (e) => loadClip(e.target.value));
  elements.prevBtn.addEventListener('click', () => setCursor(Math.max(-1, state.cursor - 1)));
  elements.nextBtn.addEventListener('click', () => {
    const max = (state.activeClip?.events?.length || 0) - 1;
    if (max >= 0) setCursor(Math.min(max, state.cursor + 1));
  });
  elements.readBtn.addEventListener('click', () => {
    speakText(currentSpeechText());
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
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    state.speechSessionId += 1;
    updatePlayLabel();
  });
  elements.video.addEventListener('pause', updatePlayLabel);
  elements.video.addEventListener('ended', updatePlayLabel);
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
