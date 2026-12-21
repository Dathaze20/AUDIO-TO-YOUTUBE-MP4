// Service worker — handles cross-origin fetches and YouTube OAuth

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('page.html') });
});

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  switch (request.type) {
    case 'FETCH_HTML':
      fetchHtml(request.url).then(sendResponse).catch(e => sendResponse({ error: e.message }));
      return true;

    case 'FETCH_IMAGE':
      fetchImageAsDataUrl(request.url).then(sendResponse).catch(e => sendResponse({ error: e.message }));
      return true;

    case 'GET_YOUTUBE_TOKEN':
      getYouTubeToken(request.clientId).then(sendResponse).catch(e => sendResponse({ error: e.message }));
      return true;
  }
});

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; bot)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching story`);
  const html = await res.text();
  return { html };
}

async function fetchImageAsDataUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching image`);
  const blob = await res.blob();
  const dataUrl = await blobToDataUrl(blob);
  return { dataUrl };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

async function getYouTubeToken(clientId) {
  // Check cached token first
  const cached = await chrome.storage.local.get(['yt_token', 'yt_token_expiry']);
  if (cached.yt_token && cached.yt_token_expiry > Date.now() + 60_000) {
    return { token: cached.yt_token };
  }

  const extensionId = chrome.runtime.id;
  const redirectUri = `https://${extensionId}.chromiumapp.org/`;

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'token');
  authUrl.searchParams.set('scope', 'https://www.googleapis.com/auth/youtube.upload');
  authUrl.searchParams.set('prompt', 'consent');

  const callbackUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: authUrl.toString(), interactive: true },
      (url) => {
        if (chrome.runtime.lastError || !url) {
          reject(new Error(chrome.runtime.lastError?.message || 'Auth cancelled'));
        } else {
          resolve(url);
        }
      }
    );
  });

  const fragment = new URLSearchParams(new URL(callbackUrl).hash.slice(1));
  const token = fragment.get('access_token');
  const expiresIn = parseInt(fragment.get('expires_in') || '3600', 10);
  if (!token) throw new Error('No access_token in OAuth response');

  await chrome.storage.local.set({
    yt_token: token,
    yt_token_expiry: Date.now() + expiresIn * 1000,
  });
  return { token };
}
