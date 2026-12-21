// ===== CONFIG — edit these values =====
const CONFIG = {
  // Paste your Google OAuth client ID here after following SETUP.md
  YOUTUBE_CLIENT_ID: 'YOUR_CLIENT_ID_HERE',

  BLOG_URL: 'https://medium.com/@dathaze20',
  BOOK_URL: 'https://dathaze.gumroad.com/l/psychedelic-pioneers',
  BMAC_URL: 'https://buymeacoffee.com/dathaze20',
  BOOK_LABEL: 'Psychedelic Pioneers',

  // Extra seconds to record the end card after audio finishes
  END_CARD_SECONDS: 10,

  // YouTube video category: 22 = People & Blogs
  YT_CATEGORY_ID: '22',
};

// ===== DOM refs =====
const $ = id => document.getElementById(id);
const urlBar = $('url-bar');
const coverImg = $('cover-img');
const coverPlaceholder = $('cover-placeholder');
const titleInput = $('title-input');
const descInput = $('desc-input');
const tagsInput = $('tags-input');
const audioZone = $('audio-zone');
const audioInput = $('audio-input');
const audioName = $('audio-name');
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const buildBtn = $('build-btn');
const statusBar = $('status-bar');
const statusText = $('status-text');
const progressFill = $('progress-fill');
const output = $('output');
const ytLink = $('yt-link');
const errorBox = $('error-box');

// ===== STATE =====
let coverDataUrl = null;
let coverImageEl = null;
let audioFile = null;
let storyUrl = null;

// ===== INIT =====
document.addEventListener('DOMContentLoaded', init);

async function init() {
  const params = new URLSearchParams(location.search);
  storyUrl = params.get('url');

  if (storyUrl) {
    urlBar.textContent = storyUrl;
    urlBar.classList.add('visible');
    await fetchStory(storyUrl);
  }

  audioInput.addEventListener('change', onAudioSelected);
  buildBtn.addEventListener('click', onBuild);
}

// ===== STORY FETCHING =====
async function fetchStory(url) {
  setStatus('Fetching story…', 5);
  statusBar.classList.add('visible');

  try {
    const { html, error } = await bg({ type: 'FETCH_HTML', url });
    if (error) throw new Error(error);

    const meta = parseStoryHtml(html, url);
    titleInput.value = meta.title;
    descInput.value = meta.description;
    tagsInput.value = meta.tags.join(', ');

    if (meta.coverImageUrl) {
      await loadCoverImage(meta.coverImageUrl);
    }
    setStatus('Story loaded — choose your audio file', 10);
  } catch (err) {
    showError(`Could not load story: ${err.message}`);
    setStatus('Story fetch failed — fill in fields manually', 0);
  }
}

function parseStoryHtml(html, pageUrl) {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const og = prop => doc.querySelector(`meta[property="${prop}"]`)?.content || '';
  const meta = name => doc.querySelector(`meta[name="${name}"]`)?.content || '';

  let title = og('og:title') || meta('title') || doc.title || '';
  // Strip site name suffix (e.g. " | Medium")
  title = title.replace(/\s*[\|—–]\s*(Medium|Substack).*/i, '').trim();

  let description = og('og:description') || meta('description') || '';
  let coverImageUrl = og('og:image') || '';
  let tags = [];

  // Keywords from meta
  const kw = meta('keywords') || meta('news_keywords');
  if (kw) tags = kw.split(',').map(t => t.trim()).filter(Boolean);

  // Fallback: JSON-LD
  if (!tags.length) {
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
      try {
        const data = JSON.parse(script.textContent);
        const kws = data.keywords || data.about;
        if (typeof kws === 'string') {
          tags = kws.split(',').map(t => t.trim()).filter(Boolean);
        } else if (Array.isArray(kws)) {
          tags = kws.map(k => (typeof k === 'string' ? k : k.name || '')).filter(Boolean);
        }
      } catch {}
    });
  }

  return { title, description, coverImageUrl, tags };
}

async function loadCoverImage(url) {
  try {
    const { dataUrl, error } = await bg({ type: 'FETCH_IMAGE', url });
    if (error) throw new Error(error);
    coverDataUrl = dataUrl;

    // Show preview
    coverImg.src = dataUrl;
    coverImg.style.display = 'block';
    coverPlaceholder.style.display = 'none';

    // Pre-load for canvas
    coverImageEl = new Image();
    await new Promise((res, rej) => {
      coverImageEl.onload = res;
      coverImageEl.onerror = rej;
      coverImageEl.src = dataUrl;
    });
  } catch (err) {
    console.warn('Cover image failed:', err.message);
  }
}

// ===== AUDIO SELECTION =====
function onAudioSelected() {
  audioFile = audioInput.files[0];
  if (!audioFile) return;
  audioZone.classList.add('has-file');
  audioName.textContent = audioFile.name;
  audioName.style.display = 'block';
  buildBtn.disabled = false;
}

// ===== BUILD & UPLOAD =====
async function onBuild() {
  buildBtn.disabled = true;
  output.classList.remove('visible');
  errorBox.classList.remove('visible');
  canvas.classList.add('visible');
  statusBar.classList.add('visible');

  try {
    const blob = await recordVideo();
    setStatus('Recording done — authenticating with YouTube…', 90);
    const token = await getYouTubeToken();
    setStatus('Uploading to YouTube…', 93);
    const videoId = await uploadToYouTube(token, blob);
    onDone(videoId);
  } catch (err) {
    showError(err.message);
    buildBtn.disabled = false;
  }
}

// ===== VIDEO RECORDING =====
async function recordVideo() {
  const title = titleInput.value || 'Story';
  const audioCtx = new AudioContext();
  const destination = audioCtx.createMediaStreamDestination();

  // Load audio
  const audioEl = new Audio();
  audioEl.src = URL.createObjectURL(audioFile);
  audioEl.crossOrigin = 'anonymous';
  await new Promise((res, rej) => {
    audioEl.oncanplaythrough = res;
    audioEl.onerror = rej;
  });

  const source = audioCtx.createMediaElementSource(audioEl);
  source.connect(audioCtx.destination);
  source.connect(destination);

  const duration = audioEl.duration;

  // Draw first frame before captureStream so mobile Chrome gets a valid initial frame
  if (coverImageEl) {
    drawMainFrame(title);
  } else {
    drawPlaceholder(title);
  }

  const videoStream = canvas.captureStream(30);
  const combined = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...destination.stream.getAudioTracks(),
  ]);

  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(combined, { mimeType });
  const chunks = [];
  recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };

  return new Promise((resolve, reject) => {
    let raf = null;
    let endCardStart = null;
    let phase = 'main'; // 'main' | 'endcard'

    function draw(now) {
      if (phase === 'main') {
        const elapsed = audioEl.currentTime;
        const pct = duration > 0 ? Math.min(elapsed / duration, 1) : 0;
        setStatus(`Recording… ${formatTime(elapsed)} / ${formatTime(duration)}`, 10 + pct * 75);

        if (coverImageEl) {
          drawMainFrame(title);
        } else {
          drawPlaceholder(title);
        }
      } else {
        const elapsed = (now - endCardStart) / 1000;
        const pct = Math.min(elapsed / CONFIG.END_CARD_SECONDS, 1);
        setStatus(`End card… ${Math.ceil(CONFIG.END_CARD_SECONDS - elapsed)}s`, 85 + pct * 5);
        drawEndCard(title);

        if (elapsed >= CONFIG.END_CARD_SECONDS) {
          recorder.stop();
          return;
        }
      }
      raf = requestAnimationFrame(draw);
    }

    audioEl.onended = () => {
      phase = 'endcard';
      endCardStart = performance.now();
    };

    recorder.onstop = () => {
      cancelAnimationFrame(raf);
      audioCtx.close();
      URL.revokeObjectURL(audioEl.src);
      if (chunks.length === 0) {
        reject(new Error('Recording produced no data'));
        return;
      }
      const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
      resolve(new Blob(chunks, { type: mimeType }));
    };

    recorder.onerror = e => reject(new Error(`Recorder error: ${e.error?.message}`));

    recorder.start();
    audioEl.play().catch(reject);
    raf = requestAnimationFrame(draw);
  });
}

function pickMimeType() {
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/webm',
  ];
  return candidates.find(t => MediaRecorder.isTypeSupported(t)) || '';
}

// ===== CANVAS DRAWING =====
function drawMainFrame(title) {
  const W = 1280, H = 720;
  ctx.clearRect(0, 0, W, H);

  if (coverImageEl) {
    // Cover image — object-fit: cover
    const imgAspect = coverImageEl.naturalWidth / coverImageEl.naturalHeight;
    const canvasAspect = W / H;
    let sw, sh, sx, sy;
    if (imgAspect > canvasAspect) {
      sh = coverImageEl.naturalHeight;
      sw = sh * canvasAspect;
      sx = (coverImageEl.naturalWidth - sw) / 2;
      sy = 0;
    } else {
      sw = coverImageEl.naturalWidth;
      sh = sw / canvasAspect;
      sx = 0;
      sy = (coverImageEl.naturalHeight - sh) / 2;
    }
    ctx.drawImage(coverImageEl, sx, sy, sw, sh, 0, 0, W, H);
  } else {
    // Dark gradient placeholder
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#1a1a2e');
    grad.addColorStop(1, '#0d0d14');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // Title bar at bottom
  const barH = 90;
  const grad = ctx.createLinearGradient(0, H - barH - 20, 0, H);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, H - barH - 20, W, barH + 20);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 36px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  const maxW = W - 80;
  const lines = wrapText(ctx, title, maxW);
  const lineH = 42;
  lines.slice(-2).reverse().forEach((line, i) => {
    ctx.fillText(line, 40, H - 24 - i * lineH);
  });
}

function drawPlaceholder(title) {
  const W = 1280, H = 720;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#1a1a2e');
  grad.addColorStop(1, '#0d0d14');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
  drawMainFrame(title); // re-draws without image — just title bar
}

function drawEndCard(storyTitle) {
  const W = 1280, H = 720;

  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0d0d14');
  bg.addColorStop(1, '#1a1032');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle accent line at top
  ctx.fillStyle = '#7c6af7';
  ctx.fillRect(0, 0, W, 4);

  const cx = W / 2;

  // "Thanks for reading!" header
  ctx.fillStyle = '#e8e8f0';
  ctx.font = 'bold 48px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('Thanks for reading!', cx, 100);

  // Story title (truncated)
  const shortTitle = storyTitle.length > 70 ? storyTitle.slice(0, 67) + '…' : storyTitle;
  ctx.fillStyle = '#888899';
  ctx.font = '28px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  ctx.fillText(shortTitle, cx, 168);

  // Divider
  ctx.strokeStyle = '#2a2a3a';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 240, 240);
  ctx.lineTo(cx + 240, 240);
  ctx.stroke();

  // Links section
  const links = [
    { icon: '📖', label: 'Read more:', value: CONFIG.BLOG_URL },
    { icon: '📚', label: `Book: ${CONFIG.BOOK_LABEL}`, value: CONFIG.BOOK_URL },
    { icon: '☕', label: 'Support on Buy Me a Coffee:', value: CONFIG.BMAC_URL },
  ];

  links.forEach((link, i) => {
    const y = 290 + i * 110;
    ctx.fillStyle = '#e8e8f0';
    ctx.font = `bold 26px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`${link.icon}  ${link.label}`, cx, y);
    ctx.fillStyle = '#7c6af7';
    ctx.font = `22px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;
    ctx.fillText(link.value, cx, y + 36);
  });
}

function wrapText(ctx, text, maxWidth) {
  const words = text.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatTime(s) {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

// ===== YOUTUBE =====
async function getYouTubeToken() {
  if (!CONFIG.YOUTUBE_CLIENT_ID || CONFIG.YOUTUBE_CLIENT_ID === 'YOUR_CLIENT_ID_HERE') {
    throw new Error('YouTube Client ID not set. Open SETUP.md and follow the instructions.');
  }
  const { token, error } = await bg({ type: 'GET_YOUTUBE_TOKEN', clientId: CONFIG.YOUTUBE_CLIENT_ID });
  if (error) throw new Error(error);
  return token;
}

async function uploadToYouTube(accessToken, videoBlob) {
  const title = (titleInput.value || 'Untitled Story').slice(0, 100);
  const description = buildYtDescription();
  const tags = tagsInput.value.split(',').map(t => t.trim()).filter(Boolean).slice(0, 50);

  const resource = {
    snippet: {
      title,
      description,
      tags,
      categoryId: CONFIG.YT_CATEGORY_ID,
    },
    status: {
      privacyStatus: 'private',
      selfDeclaredMadeForKids: false,
    },
  };

  // Initiate resumable upload
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': videoBlob.type || 'video/webm',
        'X-Upload-Content-Length': String(videoBlob.size),
      },
      body: JSON.stringify(resource),
    }
  );

  if (!initRes.ok) {
    let msg = `YouTube init error ${initRes.status}`;
    try { const j = await initRes.json(); msg = j.error?.message || msg; } catch {}
    throw new Error(msg);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) throw new Error('YouTube returned no upload URL');

  setStatus('Uploading video…', 95);

  const uploadRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': videoBlob.type || 'video/webm' },
    body: videoBlob,
  });

  if (!uploadRes.ok && uploadRes.status !== 201) {
    throw new Error(`Video upload failed with status ${uploadRes.status}`);
  }

  const result = await uploadRes.json();
  if (!result.id) throw new Error('YouTube returned no video ID');
  return result.id;
}

function buildYtDescription() {
  const base = descInput.value || '';
  const url = storyUrl || '';
  return [
    base,
    '',
    '---',
    url ? `Read the full story: ${url}` : '',
    'Audio: AI-generated via NotebookLM',
    '',
    '---',
    `📖 Blog: ${CONFIG.BLOG_URL}`,
    `📚 Book: ${CONFIG.BOOK_URL}`,
    `☕ Support: ${CONFIG.BMAC_URL}`,
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n').trim();
}

// ===== DONE =====
function onDone(videoId) {
  setStatus('Done!', 100);
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  ytLink.href = url;
  ytLink.textContent = url;
  output.classList.add('visible');
  canvas.classList.remove('visible');
}

// ===== HELPERS =====
function setStatus(msg, pct) {
  statusText.textContent = msg;
  if (pct != null) progressFill.style.width = `${pct}%`;
}

function showError(msg) {
  errorBox.textContent = `Error: ${msg}`;
  errorBox.classList.add('visible');
  statusBar.classList.remove('visible');
}

function bg(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, resolve));
}
