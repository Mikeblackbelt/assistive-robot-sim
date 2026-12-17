'use strict';
const $ = id => document.getElementById(id);
const canvas = $('plot'), video = $('video'), still = $('still');
const idPattern = /^[a-z0-9][a-z0-9_.-]{0,79}$/i;
let data, frames = [], mediaUrl, mediaReady = false, index = 0, generation = 0;
let marks = {}, drawnFrame = -1;
const hasMedia = () => frames.length > 0 || !video.hidden;
const fps = () => Number($('fps').value);
const first = () => data.times[0];
const time = () => hasMedia() ? first() + index / fps() : data.times[index];
const message = text => { $('error').textContent = text; };

// Read numeric columns only. Never display arbitrary CSV headers or extra columns.
function parseCSV(text) {
  const lines = text.trim().split(/\r?\n/);
  const cells = line => line.split(',').map(s => s.trim().replace(/^"(.*)"$/, '$1'));
  const headers = cells(lines.shift()).map(s => s.toLowerCase().replace(/^waist_/, '').replaceAll('_', ''));
  const t = headers.findIndex(h => ['t', 'time', 'times', 'ts', 'timestamp', 'timestamps'].includes(h));
  const label = headers.indexOf('label');
  const signals = {};
  for (const [name, prefixes] of [['Acceleration', ['a', 'acc', 'accel']], ['Gyroscope', ['g', 'gyro']]]) {
    const axes = ['x', 'y', 'z'].map(axis => headers.findIndex(h => prefixes.includes(h.slice(0, -1)) && h.endsWith(axis)));
    if (axes.every(i => i >= 0)) signals[name] = { axes, samples: [], peak: 0 };
  }
  if (t < 0 || !Object.keys(signals).length || lines.length < 2)
    throw Error('Expected time_s and ax, ay, az or gx, gy, gz with at least two samples.');
  if (label < 0)
    throw Error('Add a label column with SIMULATED or RECORDED on every row. Unlabelled traces are not accepted.');
  const times = [];
  let source;
  lines.forEach((line, i) => {
    const row = cells(line);
    const number = col => {
      if (!row[col] || !Number.isFinite(Number(row[col]))) throw Error('Invalid measurement on row ' + (i + 2));
      return Number(row[col]);
    };
    const value = number(t);
    if (value < 0 || value <= times.at(-1)) throw Error('Times must increase and be nonnegative. Check row ' + (i + 2));
    times.push(value);
    const kind = row[label];
    if (!['SIMULATED', 'RECORDED'].includes(kind) || (source && kind !== source))
      throw Error('Use one source label throughout the file, SIMULATED or RECORDED.');
    source = kind;
    for (const signal of Object.values(signals)) {
      const values = signal.axes.map(number);
      signal.samples.push(values);
      signal.peak = Math.max(signal.peak, ...values.map(Math.abs));
    }
  });
  return { times, signals, source };
}

function resetMarks() {
  marks = {};
  $('onsetTime').textContent = $('impactTime').textContent = 'TBD';
  $('save').disabled = true;
  $('status').textContent = 'Set both marks before saving.';
}

function clearMedia() {
  video.removeAttribute('src');
  video.load();
  still.removeAttribute('src');
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaUrl = null;
  frames = [];
  drawnFrame = -1;
  mediaReady = false;
  $('preview').hidden = video.hidden = still.hidden = true;
  $('fps').disabled = true;
  $('fps').value = '';
  resetMarks();
  message('');
}

$('csv').onchange = async () => {
  const file = $('csv').files[0];
  if (!file) return;
  const request = ++generation;
  clearMedia();
  data = null;
  for (const id of ['videoFile', 'folder', 'recording', 'direction', 'notes']) $(id).value = '';
  $('signal').replaceChildren();
  updateSource();
  try {
    const text = await file.text();
    if (request !== generation) return;
    data = parseCSV(text);
    for (const key of Object.keys(data.signals)) $('signal').add(new Option(key, key));
    const stem = file.name.replace(/\.csv$/i, '');
    if (idPattern.test(stem)) $('recording').value = stem;
    updateSource();
  } catch (e) { if (request === generation) message(e.message); }
};

function updateSource() {
  for (const id of ['videoFile', 'folder', 'signal']) $(id).disabled = !data;
  $('badge').textContent = $('badge').dataset.source = data?.source || 'TBD';
  $('empty').hidden = !!data;
  document.querySelector('.legend').hidden = !data;
  configure();
}

$('videoFile').onchange = () => {
  const file = $('videoFile').files[0];
  if (!file) return;
  clearMedia();
  $('folder').value = '';
  $('preview').hidden = video.hidden = $('fps').disabled = false;
  video.src = mediaUrl = URL.createObjectURL(file);
  configure();
};
video.onloadedmetadata = () => { if (!video.hidden) configure(); };
video.onseeked = video.onloadeddata = () => {
  if (!video.hidden && !video.seeking && video.readyState >= 2) {
    mediaReady = true;
    enableMarks();
  }
};
video.onerror = still.onerror = () => {
  if (!hasMedia()) return;
  mediaReady = false;
  enableMarks();
  message('Cannot display this media. Choose a supported video or image sequence.');
};
$('folder').onchange = () => {
  clearMedia();
  $('videoFile').value = '';
  frames = Array.from($('folder').files).filter(f => /\.(jpe?g|png|webp)$/i.test(f.name))
    .sort((a, b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath, 'en', { numeric: true }));
  if (!frames.length) message('The folder contains no JPEG, PNG or WebP frames.');
  else $('preview').hidden = still.hidden = $('fps').disabled = false;
  configure();
};
still.onload = () => { mediaReady = true; enableMarks(); };
$('fps').oninput = () => { resetMarks(); configure(); };
$('signal').onchange = draw;

function configure() {
  let max = data ? data.times.length - 1 : -1;
  if (hasMedia()) {
    const last = frames.length ? frames.length - 1 : Math.ceil(video.duration * fps() - 1e-7) - 1;
    max = Math.min(last, Math.floor((data.times.at(-1) - first()) * fps() + 1e-7));
    if (!(fps() > 0 && Number.isSafeInteger(max))) max = -1;
  }
  for (const id of ['prev', 'next', 'scrub']) $(id).disabled = max < 0;
  $('scrub').max = Math.max(0, max);
  seek(0);
}

function enableMarks() {
  const ready = !$('scrub').disabled && (!hasMedia() || mediaReady);
  $('onset').disabled = $('impact').disabled = !ready;
}

function seek(i) {
  index = Math.min(Number($('scrub').max), Math.max(0, i));
  $('scrub').value = index;
  if ($('scrub').disabled) {
    $('clock').textContent = data ? 'Enter the frame rate' : 'TBD';
  } else {
    $('clock').textContent = time().toFixed(4) + ' s' + (hasMedia() ? ' · Frame ' + index : '');
    if (frames.length && index !== drawnFrame) {
      mediaReady = false;
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      still.src = mediaUrl = URL.createObjectURL(frames[index]);
      drawnFrame = index;
    } else if (!video.hidden) {
      mediaReady = false;
      // Seek inside the frame to avoid decoder rounding at a frame boundary.
      video.currentTime = Math.min((index + 0.25) / fps(), (video.duration + index / fps()) / 2);
    }
  }
  enableMarks();
  draw();
}
$('scrub').oninput = () => seek(Number($('scrub').value));
$('prev').onclick = () => seek(index - 1);
$('next').onclick = () => seek(index + 1);

const left = 57, right = 26;
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight, scale = window.devicePixelRatio;
  canvas.width = w * scale;
  canvas.height = h * scale;
  if (!data) return;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const signal = data.signals[$('signal').value];
  const span = data.times.at(-1) - first(), peak = signal.peak || 1;
  const x = t => left + (t - first()) / span * (w - left - right);
  const y = v => 19 + (1 - v / peak) * (h - 53) / 2;
  function line(a, b, c, d, color) {
    ctx.strokeStyle = color;
    ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke();
  }
  ctx.font = '12px monospace';
  ctx.fillStyle = '#a7b9cf';
  ctx.textAlign = 'right';
  for (const ratio of [-1, -.5, 0, .5, 1]) {
    const v = peak * ratio;
    line(left, y(v), w - right, y(v), '#29394d');
    ctx.fillText(String(+v.toPrecision(3)), left - 8, y(v) + 4);
  }
  ctx.textAlign = 'center';
  const ticks = Math.max(2, Math.floor((w - left - right) / 85));
  for (let i = 0; i <= ticks; i++) {
    const t = first() + i / ticks * span;
    line(x(t), y(peak), x(t), y(-peak), '#223044');
    ctx.fillText(+t.toFixed(3) + 's', x(t), h - 10);
  }
  ['#51d9f1', '#c4a3ff', '#ffba64'].forEach((color, axis) => {
    ctx.strokeStyle = color;
    ctx.beginPath();
    signal.samples.forEach((row, i) => ctx.lineTo(x(data.times[i]), y(row[axis])));
    ctx.stroke();
  });
  if (!$('scrub').disabled) line(x(time()), 6, x(time()), h - 27, '#fff');
  for (const [key, color] of [['onset', '#72e0c0'], ['impact', '#ff887d']]) {
    if (!marks[key]) continue;
    const pos = x(marks[key].time);
    ctx.lineWidth = 2;
    line(pos, 14, pos, h - 27, color);
    ctx.fillStyle = color;
    ctx.textAlign = key === 'onset' ? 'right' : 'left';
    ctx.fillText(key, pos + (key === 'onset' ? -4 : 4), 13);
  }
}
new ResizeObserver(draw).observe(canvas);
canvas.onpointerdown = event => {
  if ($('scrub').disabled) return;
  const fraction = (event.offsetX - left) / (canvas.clientWidth - left - right);
  const delta = fraction * (data.times.at(-1) - first());
  if (hasMedia()) return seek(Math.round(delta * fps()));
  const t = first() + delta;
  const i = data.times.findIndex(v => v >= t);
  if (i < 0) return seek(data.times.length - 1);
  seek(i && t - data.times[i - 1] < data.times[i] - t ? i - 1 : i);
};

for (const key of ['onset', 'impact']) {
  $(key).onclick = () => {
    marks[key] = { time: time(), frame: index };
    $(key + 'Time').textContent = time().toFixed(4) + ' s' + (hasMedia() ? ' · #' + index : '');
    const complete = marks.impact && marks.onset;
    const reversed = complete && marks.impact.time < marks.onset.time;
    $('save').disabled = !complete || reversed;
    $('status').textContent = reversed ? 'Impact cannot precede onset. Mark again.' :
      complete ? 'Review your marks and choose a direction.' : 'Set both marks before saving.';
    draw();
  };
}

$('review').onsubmit = event => {
  event.preventDefault();
  if ($('save').disabled) return;
  const rater_id = $('rater').value.trim(), recording_id = $('recording').value.trim();
  if (![rater_id, recording_id].every(id => idPattern.test(id))) {
    $('status').textContent = 'Start each ID with a letter or digit. Use only letters, digits, dots, underscores and hyphens.';
    return;
  }
  const row = {
    label: data.source, recording_id, rater_id, onset_s: marks.onset.time, impact_s: marks.impact.time,
    direction: $('direction').value, notes: $('notes').value, tool_version: '1.0.0', timestamp: new Date().toISOString()
  };
  if (hasMedia()) Object.assign(row, { onset_frame: marks.onset.frame, impact_frame: marks.impact.frame, fps: fps() });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(row, null, 2) + '\n'], { type: 'application/json' }));
  link.download = recording_id + '--' + rater_id + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  $('status').textContent = 'Download requested. Keep each rater’s files in a separate folder.';
};
updateSource();
