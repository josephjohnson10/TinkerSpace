const elements = {
  clipSelect: document.getElementById('clip-select'),
  reloadClipBtn: document.getElementById('reload-clip-btn'),
  localVideoInput: document.getElementById('local-video-input'),
  video: document.getElementById('clip-video'),
  descTrack: document.getElementById('track-descriptions'),
  chapTrack: document.getElementById('track-chapters'),
  statusPill: document.getElementById('clip-status-pill'),
  statusBanner: document.getElementById('status-banner'),
  liveBox: document.getElementById('live-narration'),
  overview: document.getElementById('clip-overview'),
  warnings: document.getElementById('clip-warnings'),
  momentsHeading: document.getElementById('moments-heading'),
  momentsList: document.getElementById('moments-list'),
  momentCount: document.getElementById('moment-count'),
  qaAnswer: document.getElementById('qa-answer'),
  autoNarratePlayback: document.getElementById('auto-narrate-playback'),
  pauseForAd: document.getElementById('pause-for-ad'),
  enableShortcuts: document.getElementById('enable-shortcuts'),
  speechRate: document.getElementById('speech-rate'),
  stopSpeechBtn: document.getElementById('stop-speech-btn'),
  readOverviewBtn: document.getElementById('read-overview-btn'),
  prevBtn: document.getElementById('prev-moment-btn'),
  repeatBtn: document.getElementById('repeat-moment-btn'),
  nextBtn: document.getElementById('next-moment-btn'),
  playToggleBtn: document.getElementById('play-toggle-btn'),
  exploreMomentsBtn: document.getElementById('explore-moments-btn'),
  footer: document.getElementById('provenance-footer'),
  authorForm: document.getElementById('author-form'),
  cueStart: document.getElementById('cue-start'),
  cueEnd: document.getElementById('cue-end'),
  cueTitle: document.getElementById('cue-title'),
  cueDescription: document.getElementById('cue-description'),
  cueKeeperVis: document.getElementById('cue-keeper-vis'),
  cueKeeperDesc: document.getElementById('cue-keeper-desc'),
  cueUncertainty: document.getElementById('cue-uncertainty'),
  markStartBtn: document.getElementById('mark-start-btn'),
  markEndBtn: document.getElementById('mark-end-btn'),
  exportVttBtn: document.getElementById('export-vtt-btn'),
  exportJsonBtn: document.getElementById('export-json-btn'),
  importCuesBtn: document.getElementById('import-cues-btn'),
  importCuesInput: document.getElementById('import-cues-input'),
  authorFeedback: document.getElementById('author-feedback'),
};

const state = {
  clips: [],
  activeClip: null,
  activeMomentIndex: -1,
  isLocalFile: false,
  localVideoUrl: null,
  trackUrls: [],
  spokenCueIds: new Set(),
  lastCueTime: 0,
  pausedForSpeech: false,
  speechSessionId: 0,
};

function announceStatus(message) {
  if (elements.statusBanner) {
    elements.statusBanner.textContent = message;
  }
}

function narrationMode() {
  const checked = document.querySelector('input[name="narration-mode"]:checked');
  return checked ? checked.value : 'speech';
}

function syncLiveRegions() {
  const ariaValue = narrationMode() === 'aria' ? 'polite' : 'off';
  elements.liveBox.setAttribute('aria-live', ariaValue);
  elements.qaAnswer.setAttribute('aria-live', ariaValue);
  if (narrationMode() !== 'speech') {
    stopSpeech({ pauseVideo: false, resumeIfPaused: false });
  }
}

function stopSpeech({ pauseVideo = false, resumeIfPaused = false } = {}) {
  state.speechSessionId += 1;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  const shouldResume = !pauseVideo && resumeIfPaused && state.pausedForSpeech;
  state.pausedForSpeech = false;
  if (pauseVideo && !elements.video.paused) {
    elements.video.pause();
  } else if (shouldResume && elements.video.paused) {
    elements.video.play().catch(() => {});
  }
}

function speakText(text, { pauseVideo = true, resumeAfterPlayback = false } = {}) {
  elements.liveBox.textContent = text;
  const mode = narrationMode();
  if (mode !== 'speech') {
    return;
  }
  if (!('speechSynthesis' in window)) {
    announceStatus('Browser speech synthesis is unavailable; description text is shown on screen.');
    return;
  }

  stopSpeech({ pauseVideo: false, resumeIfPaused: false });
  const sessionId = ++state.speechSessionId;
  const wasPlaying = !elements.video.paused;
  if (pauseVideo && wasPlaying) {
    state.pausedForSpeech = resumeAfterPlayback && elements.pauseForAd.checked;
    elements.video.pause();
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.rate = Number(elements.speechRate.value) || 1;
  utterance.onend = () => {
    if (sessionId !== state.speechSessionId) return;
    const resume = state.pausedForSpeech;
    state.pausedForSpeech = false;
    if (resume && elements.video.paused) {
      elements.video.play().catch(() => {});
    }
  };
  utterance.onerror = () => {
    if (sessionId !== state.speechSessionId) return;
    state.pausedForSpeech = false;
    announceStatus('Speech narration stopped or unavailable; readable text remains available.');
  };
  window.speechSynthesis.speak(utterance);
}

function formatSeconds(sec) {
  return `${Number(sec).toFixed(1)}s`;
}

function formatVttTime(seconds) {
  const totalMs = Math.round(Math.max(0, Number(seconds) || 0) * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function buildLocalVtt(events, kind) {
  const cues = events.map((ev, i) => {
    const text = (kind === 'chapters' ? ev.title : ev.description)
      .replace(/\r/gu, '')
      .replace(/-->/gu, '—>')
      .trim();
    return `${ev.id || `moment-${i + 1}`}\n${formatVttTime(ev.startSeconds)} --> ${formatVttTime(ev.endSeconds)}\n${text}`;
  });
  return cues.length ? `WEBVTT\n\n${cues.join('\n\n')}\n` : 'WEBVTT\n\n';
}

function revokeTrackUrls() {
  for (const url of state.trackUrls) {
    URL.revokeObjectURL(url);
  }
  state.trackUrls = [];
}

function syncTracks() {
  revokeTrackUrls();
  if (!state.activeClip) return;

  if (!state.isLocalFile && state.activeClip.id && !state.activeClip.dirtyTracks) {
    elements.descTrack.src = `/api/clips/${state.activeClip.id}/vtt?kind=descriptions`;
    elements.chapTrack.src = `/api/clips/${state.activeClip.id}/vtt?kind=chapters`;
  } else {
    const descBlob = new Blob([buildLocalVtt(state.activeClip.events, 'descriptions')], { type: 'text/vtt' });
    const chapBlob = new Blob([buildLocalVtt(state.activeClip.events, 'chapters')], { type: 'text/vtt' });
    const descUrl = URL.createObjectURL(descBlob);
    const chapUrl = URL.createObjectURL(chapBlob);
    state.trackUrls.push(descUrl, chapUrl);
    elements.descTrack.src = descUrl;
    elements.chapTrack.src = chapUrl;
  }

  for (const track of elements.video.textTracks) {
    track.mode = 'hidden';
  }
}

function renderClip() {
  const clip = state.activeClip;
  if (!clip) return;

  elements.statusPill.textContent = `${clip.status} · ${clip.verificationStatus}`;
  elements.overview.textContent = clip.overview;

  elements.warnings.replaceChildren();
  for (const warning of clip.warnings || []) {
    const li = document.createElement('li');
    li.textContent = warning;
    elements.warnings.appendChild(li);
  }

  elements.momentsList.replaceChildren();
  const events = clip.events || [];
  elements.momentCount.textContent = `${events.length} moment${events.length === 1 ? '' : 's'}`;

  if (events.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'moment-card';
    empty.textContent = 'No football moments recorded for this clip. Use Coach / Volunteer Authoring below to add cues.';
    elements.momentsList.appendChild(empty);
  } else {
    events.forEach((ev, index) => {
      const li = document.createElement('li');
      li.className = `moment-card${index === state.activeMomentIndex ? ' is-active' : ''}`;

      const meta = document.createElement('div');
      meta.className = 'moment-meta';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = `Moment ${index + 1}`;
      const timeSpan = document.createElement('span');
      timeSpan.textContent = `${formatSeconds(ev.startSeconds)} – ${formatSeconds(ev.endSeconds)}`;
      meta.append(labelSpan, timeSpan);

      const title = document.createElement('h3');
      title.className = 'moment-title';
      title.textContent = ev.title;

      const desc = document.createElement('p');
      desc.className = 'moment-desc';
      desc.textContent = ev.description;

      const note = document.createElement('p');
      note.className = 'moment-note';
      const unc = (ev.uncertainty || []).join(' ');
      note.textContent = `Goalkeeper: ${ev.goalkeeperVisibility}${unc ? ` · Uncertainty: ${unc}` : ''}`;

      const actions = document.createElement('div');
      actions.className = 'moment-actions';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn moment-btn';
      btn.textContent = `Jump & Describe (${index + 1})`;
      if (index === state.activeMomentIndex) {
        btn.setAttribute('aria-current', 'true');
      }
      btn.addEventListener('click', () => jumpToMoment(index, { speak: true }));

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-secondary';
      playBtn.textContent = `Play Moment ${index + 1}`;
      playBtn.addEventListener('click', () => playFromMoment(index));

      actions.append(btn, playBtn);

      if (clip.dirtyTracks || state.isLocalFile) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn btn-secondary';
        removeBtn.textContent = `Remove Moment ${index + 1}`;
        removeBtn.addEventListener('click', () => removeMoment(index));
        actions.append(removeBtn);
      }

      li.append(meta, title, desc, note, actions);
      elements.momentsList.appendChild(li);
    });
  }

  elements.footer.textContent = `${clip.sourceLabel || 'Local session'} · License: ${clip.licenseSummary || 'Local media'} · ${clip.attribution || ''}`;
  syncTracks();
}

function removeMoment(index) {
  const events = state.activeClip?.events;
  if (!events || index < 0 || index >= events.length) return;
  const [removed] = events.splice(index, 1);
  events.forEach((ev, i) => { ev.id = `moment-${i + 1}`; });
  state.activeClip.dirtyTracks = true;
  state.activeMomentIndex = events.length ? Math.min(index, events.length - 1) : -1;
  announceStatus(`Removed moment "${removed.title}".`);
  renderClip();
}

function playFromMoment(index) {
  const ev = state.activeClip?.events?.[index];
  if (!ev) return;
  stopSpeech({ pauseVideo: false, resumeIfPaused: false });
  state.activeMomentIndex = index;
  state.spokenCueIds.add(ev.id);
  elements.video.currentTime = ev.startSeconds;
  updateActiveCardHighlight();
  elements.video.play().catch(() => {});
  announceStatus(`Playing original video from moment ${index + 1}.`);
}

function updateActiveCardHighlight() {
  const cards = elements.momentsList.querySelectorAll('.moment-card');
  cards.forEach((card, index) => {
    const isActive = index === state.activeMomentIndex;
    card.classList.toggle('is-active', isActive);
    const btn = card.querySelector('.moment-btn');
    if (btn) {
      if (isActive) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
    }
  });
}

function describeMomentText(ev, index) {
  const unc = ev.uncertainty?.length ? ` Note: ${ev.uncertainty.join(' ')}` : '';
  return `Moment ${index + 1}, ${formatSeconds(ev.startSeconds)}. ${ev.title}. ${ev.description}${unc}`;
}

function jumpToMoment(index, { speak = true } = {}) {
  const events = state.activeClip?.events || [];
  if (!events.length || index < 0 || index >= events.length) return;
  state.activeMomentIndex = index;
  const ev = events[index];
  state.spokenCueIds.add(ev.id);
  elements.video.currentTime = ev.startSeconds;
  updateActiveCardHighlight();
  if (speak) {
    speakText(describeMomentText(ev, index), { pauseVideo: true, resumeAfterPlayback: false });
  }
}

function localReplayAnswer(kind, clip, index) {
  const event = clip?.events?.[index];
  if (!event) return 'Choose an analysed moment first.';
  if (kind === 'previous') {
    const previous = clip.events[index - 1];
    return previous
      ? `Previous analysed moment, approximately ${previous.startSeconds.toFixed(1)} seconds. ${previous.description} ${(previous.uncertainty || []).join(' ')} Unanalysed action may occur between moments.`
      : 'There is no earlier analysed moment in this clip.';
  }
  if (kind === 'goalkeeper') {
    return event.goalkeeperVisibility === 'visible' && event.goalkeeperDescription?.trim()
      ? `${event.goalkeeperDescription} ${(event.uncertainty || []).join(' ')}`
      : 'This view does not establish the goalkeeper’s position.';
  }
  if (kind === 'unclear') {
    if (event.uncertainty?.length) return event.uncertainty.join(' ');
    return clip.verificationStatus === 'verified_human'
      ? 'No specific uncertainty was recorded for this human-reviewed moment.'
      : 'No specific uncertainty was recorded for this session moment.';
  }
  return 'That question is not supported in this prototype.';
}

async function askReplayQuestion(kind) {
  const clip = state.activeClip;
  if (!clip) return;
  const index = state.activeMomentIndex >= 0 ? state.activeMomentIndex : 0;

  let answer;
  try {
    if (!clip.events?.length) {
      answer = 'No football moments exist for this clip.';
    } else if (!state.isLocalFile && !clip.dirtyTracks) {
      const res = await fetch(`/api/clips/${encodeURIComponent(clip.id)}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, momentIndex: index }),
      });
      if (!res.ok) throw new Error('Answer request failed');
      const data = await res.json();
      answer = data.answer || 'Unable to answer question.';
    } else {
      answer = localReplayAnswer(kind, clip, index);
    }
  } catch {
    answer = localReplayAnswer(kind, clip, index);
  }

  elements.qaAnswer.textContent = answer;
  speakText(answer, { pauseVideo: true, resumeAfterPlayback: false });
}

async function loadBundledClip(id) {
  stopSpeech({ pauseVideo: true, resumeIfPaused: false });
  if (state.localVideoUrl) {
    URL.revokeObjectURL(state.localVideoUrl);
    state.localVideoUrl = null;
  }
  state.isLocalFile = false;
  state.spokenCueIds.clear();
  state.activeMomentIndex = -1;

  try {
    const res = await fetch(`/api/clips/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error('Clip unavailable');
    const clip = await res.json();
    state.activeClip = clip;
    elements.video.src = clip.mediaUrl;
    elements.qaAnswer.textContent = clip.events.length
      ? 'Ready. Pick a moment or ask a question.'
      : 'Non-football control clip: no football moments recorded.';
    elements.liveBox.textContent = clip.overview;
    if (clip.events.length) state.activeMomentIndex = 0;
    announceStatus(`Loaded ${clip.title} (${clip.events.length} moments).`);
    renderClip();
  } catch {
    announceStatus('Unable to load the selected sample clip.');
  }
}

function handleLocalMp4(file) {
  if (!file) return;
  stopSpeech({ resumeIfPaused: false });
  if (state.localVideoUrl) {
    URL.revokeObjectURL(state.localVideoUrl);
  }
  const objectUrl = URL.createObjectURL(file);
  state.localVideoUrl = objectUrl;
  state.isLocalFile = true;
  state.spokenCueIds.clear();
  state.activeMomentIndex = -1;
  state.activeClip = {
    id: 'local-upload',
    title: file.name,
    durationSeconds: 0,
    status: 'authored',
    verificationStatus: 'local_session',
    sourceLabel: `Local browser file (${file.name}, never uploaded)`,
    licenseSummary: 'User-supplied local file',
    attribution: 'Local playback only.',
    overview: `Loaded local MP4 "${file.name}". Open Coach / Volunteer Cue Authoring below to mark moments or import a .vtt/.json file.`,
    warnings: ['No moments authored yet for this local MP4.'],
    events: [],
    dirtyTracks: true,
  };
  elements.video.src = objectUrl;
  elements.video.onloadedmetadata = () => {
    if (state.activeClip && state.isLocalFile) {
      state.activeClip.durationSeconds = Number(elements.video.duration) || 30;
    }
  };
  elements.liveBox.textContent = state.activeClip.overview;
  renderClip();
}

function parseSimpleVtt(vttText) {
  const blocks = vttText.replace(/\r/gu, '').split(/\n\n+/u);
  const events = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const arrowIndex = lines.findIndex((l) => l.includes('-->'));
    if (arrowIndex < 0) continue;
    const [rawStart, rawEnd] = lines[arrowIndex].split('-->').map((s) => s.trim().split(' ')[0]);
    const toSeconds = (ts) => {
      const parts = ts.split(':').map(Number);
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      return Number(ts);
    };
    const startSeconds = toSeconds(rawStart);
    const endSeconds = toSeconds(rawEnd);
    const desc = lines.slice(arrowIndex + 1).join(' ');
    if (Number.isFinite(startSeconds) && Number.isFinite(endSeconds) && endSeconds > startSeconds && desc) {
      events.push({
        id: `moment-${events.length + 1}`,
        startSeconds,
        endSeconds,
        title: `Cue ${events.length + 1}`,
        description: desc,
        goalkeeperVisibility: 'uncertain',
        goalkeeperDescription: null,
        uncertainty: [],
      });
    }
  }
  return events;
}

function downloadText(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindEvents() {
  elements.clipSelect.addEventListener('change', (e) => loadBundledClip(e.target.value));
  elements.reloadClipBtn.addEventListener('click', () => {
    if (elements.clipSelect.value) loadBundledClip(elements.clipSelect.value);
  });
  elements.localVideoInput.addEventListener('change', (e) => handleLocalMp4(e.target.files?.[0]));
  elements.stopSpeechBtn.addEventListener('click', () => {
    stopSpeech({ pauseVideo: true, resumeIfPaused: false });
    announceStatus('Stopped speech and paused video.');
  });
  document.querySelectorAll('input[name="narration-mode"]').forEach((radio) => {
    radio.addEventListener('change', syncLiveRegions);
  });

  elements.video.addEventListener('play', () => {
    stopSpeech({ pauseVideo: false, resumeIfPaused: false });
  });
  elements.video.addEventListener('error', () => {
    stopSpeech({ pauseVideo: false, resumeIfPaused: false });
    const message = 'The selected video could not be decoded by this browser. Choose a playable H.264 MP4.';
    elements.liveBox.textContent = message;
    announceStatus(message);
  });

  elements.readOverviewBtn.addEventListener('click', () => {
    if (!state.activeClip) return;
    const warningText = (state.activeClip.warnings || []).length
      ? ` Caveats: ${state.activeClip.warnings.join(' ')}`
      : '';
    const sourceText = state.activeClip.verificationStatus === 'verified_human'
      ? 'Human-reviewed description.'
      : 'Local session description.';
    speakText(`${sourceText} ${state.activeClip.overview}${warningText}`, {
      pauseVideo: true,
      resumeAfterPlayback: false,
    });
  });

  elements.exploreMomentsBtn.addEventListener('click', () => {
    elements.momentsHeading.focus();
    announceStatus('Moved focus to explorable moments.');
  });

  elements.playToggleBtn.addEventListener('click', () => {
    if (elements.video.paused) {
      stopSpeech({ pauseVideo: false, resumeIfPaused: false });
      elements.video.play().catch(() => {});
    } else {
      elements.video.pause();
    }
  });

  elements.prevBtn.addEventListener('click', () => {
    const nextIdx = Math.max(0, (state.activeMomentIndex >= 0 ? state.activeMomentIndex : 0) - 1);
    jumpToMoment(nextIdx, { speak: true });
  });

  elements.nextBtn.addEventListener('click', () => {
    const maxIdx = (state.activeClip?.events?.length || 1) - 1;
    const nextIdx = Math.min(maxIdx, state.activeMomentIndex + 1);
    jumpToMoment(nextIdx, { speak: true });
  });

  elements.repeatBtn.addEventListener('click', () => {
    const idx = state.activeMomentIndex >= 0 ? state.activeMomentIndex : 0;
    const ev = state.activeClip?.events?.[idx];
    if (ev) speakText(describeMomentText(ev, idx), { pauseVideo: true, resumeAfterPlayback: false });
    else speakText(state.activeClip?.overview || 'No moment available.', { pauseVideo: true, resumeAfterPlayback: false });
  });

  document.querySelectorAll('.qa-btn').forEach((btn) => {
    btn.addEventListener('click', () => askReplayQuestion(btn.dataset.qa));
  });

  elements.video.addEventListener('timeupdate', () => {
    const t = elements.video.currentTime;
    if (t < state.lastCueTime - 0.5) {
      state.spokenCueIds.clear();
    }
    state.lastCueTime = t;
    const events = state.activeClip?.events || [];
    const idx = events.findIndex((ev) => t >= ev.startSeconds && t < ev.endSeconds);
    if (idx >= 0 && idx !== state.activeMomentIndex) {
      state.activeMomentIndex = idx;
      updateActiveCardHighlight();
      if (!elements.autoNarratePlayback?.checked) {
        return;
      }
      const ev = events[idx];
      if (!state.spokenCueIds.has(ev.id)) {
        state.spokenCueIds.add(ev.id);
        const mode = narrationMode();
        if (mode === 'speech') {
          speakText(describeMomentText(ev, idx), { pauseVideo: true, resumeAfterPlayback: true });
        } else if (mode === 'muted') {
          elements.liveBox.textContent = describeMomentText(ev, idx);
        }
      }
    }
  });

  elements.markStartBtn.addEventListener('click', () => {
    elements.cueStart.value = elements.video.currentTime.toFixed(2);
  });
  elements.markEndBtn.addEventListener('click', () => {
    const duration = Number(elements.video.duration) || state.activeClip?.durationSeconds || 600;
    const candidate = Math.max(Number(elements.cueStart.value) + 0.5, elements.video.currentTime);
    elements.cueEnd.value = Math.min(duration, candidate).toFixed(2);
  });

  elements.authorForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state.activeClip) return;
    const startSeconds = Number(elements.cueStart.value);
    const endSeconds = Number(elements.cueEnd.value);
    const title = elements.cueTitle.value.trim();
    const description = elements.cueDescription.value.trim();
    const goalkeeperVisibility = elements.cueKeeperVis.value;
    const goalkeeperDescription = goalkeeperVisibility === 'visible' ? elements.cueKeeperDesc.value.trim() : null;
    const uncertaintyText = elements.cueUncertainty.value.trim();

    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || startSeconds >= endSeconds) {
      elements.authorFeedback.textContent = 'Invalid timestamps: require 0 <= start < end.';
      return;
    }
    if (goalkeeperVisibility === 'visible' && !goalkeeperDescription) {
      elements.authorFeedback.textContent = 'Enter a goalkeeper description when Goalkeeper is set to Visible.';
      return;
    }

    const updated = [
      ...(state.activeClip.events || []),
      {
        id: `moment-${(state.activeClip.events?.length || 0) + 1}`,
        startSeconds,
        endSeconds,
        title,
        description,
        goalkeeperVisibility,
        goalkeeperDescription,
        uncertainty: uncertaintyText ? [uncertaintyText] : [],
      },
    ].sort((a, b) => a.startSeconds - b.startSeconds);

    updated.forEach((ev, i) => { ev.id = `moment-${i + 1}`; });
    state.activeClip.events = updated;
    state.activeClip.dirtyTracks = true;
    state.activeClip.warnings = [];
    state.activeMomentIndex = updated.findIndex((ev) => ev.startSeconds === startSeconds && ev.title === title);
    elements.authorFeedback.textContent = `Added "${title}" (${formatSeconds(startSeconds)} – ${formatSeconds(endSeconds)}).`;
    elements.cueTitle.value = '';
    elements.cueDescription.value = '';
    elements.cueUncertainty.value = '';
    renderClip();
  });

  elements.exportVttBtn.addEventListener('click', async () => {
    if (!state.activeClip) return;
    const duration = Number(elements.video.duration) || state.activeClip.durationSeconds || 60;
    try {
      const res = await fetch('/api/export-vtt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          durationSeconds: duration,
          kind: 'descriptions',
          events: state.activeClip.events || [],
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        elements.authorFeedback.textContent = err.message || 'Export failed.';
        return;
      }
      const vtt = await res.text();
      downloadText(`${state.activeClip.id || 'clip'}-descriptions.vtt`, vtt, 'text/vtt');
      elements.authorFeedback.textContent = 'Exported validated WebVTT track.';
    } catch {
      elements.authorFeedback.textContent = 'Unable to export WebVTT right now.';
    }
  });

  elements.exportJsonBtn.addEventListener('click', () => {
    if (!state.activeClip) return;
    downloadText(`${state.activeClip.id || 'clip'}-moments.json`, JSON.stringify(state.activeClip.events || [], null, 2), 'application/json');
    elements.authorFeedback.textContent = 'Exported moments JSON.';
  });

  elements.importCuesBtn.addEventListener('click', () => {
    elements.importCuesInput.click();
  });

  elements.importCuesInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.activeClip) return;
    const text = await file.text();
    try {
      const imported = file.name.endsWith('.vtt') ? parseSimpleVtt(text) : JSON.parse(text);
      if (!Array.isArray(imported)) throw new Error('Expected an array of moments.');
      const duration = Number(elements.video.duration) || state.activeClip.durationSeconds || 60;
      const res = await fetch('/api/validate-moments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ durationSeconds: duration, events: imported }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || 'Invalid cues');
      }
      const validated = await res.json();
      state.activeClip.events = validated.events;
      state.activeClip.dirtyTracks = true;
      state.activeMomentIndex = validated.events.length ? 0 : -1;
      elements.authorFeedback.textContent = `Imported ${validated.events.length} validated moments from ${file.name}.`;
      announceStatus(`Imported ${validated.events.length} moments.`);
      renderClip();
    } catch (error) {
      elements.authorFeedback.textContent = error?.message || `Could not parse ${file.name}.`;
    } finally {
      e.target.value = '';
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      stopSpeech({ pauseVideo: true, resumeIfPaused: false });
      return;
    }
    if (!elements.enableShortcuts?.checked) {
      return;
    }
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const key = e.key.toLowerCase();
    if (key === 'k') {
      e.preventDefault();
      elements.playToggleBtn.click();
    } else if (key === 'j') {
      e.preventDefault();
      elements.prevBtn.click();
    } else if (key === 'n') {
      e.preventDefault();
      elements.nextBtn.click();
    } else if (key === 'r') {
      e.preventDefault();
      elements.repeatBtn.click();
    } else if (key === 's') {
      stopSpeech({ pauseVideo: true, resumeIfPaused: false });
    } else if (key === 'p') {
      e.preventDefault();
      askReplayQuestion('previous');
    } else if (key === 'g') {
      e.preventDefault();
      askReplayQuestion('goalkeeper');
    } else if (key === 'q') {
      e.preventDefault();
      askReplayQuestion('unclear');
    } else if (/^[1-6]$/u.test(key)) {
      const idx = Number(key) - 1;
      if (state.activeClip?.events?.[idx]) {
        e.preventDefault();
        jumpToMoment(idx, { speak: true });
      }
    }
  });
}

async function init() {
  bindEvents();
  syncLiveRegions();
  try {
    const res = await fetch('/api/clips');
    if (!res.ok) throw new Error('Catalog unavailable');
    const data = await res.json();
    state.clips = data.clips || [];

    for (const clip of state.clips) {
      const opt = document.createElement('option');
      opt.value = clip.id;
      opt.textContent = `${clip.title} (${clip.durationSeconds.toFixed(1)}s · ${clip.momentCount} moments)`;
      elements.clipSelect.appendChild(opt);
    }

    const defaultClip = state.clips.find((c) => c.id === 'clip-003') || state.clips[0];
    if (defaultClip) {
      elements.clipSelect.value = defaultClip.id;
      await loadBundledClip(defaultClip.id);
    }
  } catch {
    announceStatus('Unable to load the clip catalog from the local server.');
  }
}

init();
