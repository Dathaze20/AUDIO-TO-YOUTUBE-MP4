# Setup: YouTube OAuth

The extension needs an OAuth client ID to upload videos on your behalf.
Follow these steps once — takes about 5 minutes.

---

## Step 1 — Load the extension and get its ID

1. Open `chrome://extensions/`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** → select the `chrome-extension/` folder
4. Copy the **Extension ID** shown under the extension name  
   (looks like `abcdefghijklmnopqrstuvwxyzabcdef`)

---

## Step 2 — Create a Google Cloud project

1. Go to <https://console.cloud.google.com/>
2. Click the project picker (top bar) → **New Project**
3. Name it anything (e.g. "Story to YouTube") → **Create**
4. Make sure the new project is selected

---

## Step 3 — Enable YouTube Data API v3

1. In the left menu: **APIs & Services → Library**
2. Search **YouTube Data API v3** → click it → **Enable**

---

## Step 4 — Create OAuth credentials

1. **APIs & Services → Credentials → Create Credentials → OAuth client ID**
2. If prompted, configure the consent screen first:
   - User type: **External**
   - App name: anything
   - Add your Gmail address as a test user
   - Scopes: add `https://www.googleapis.com/auth/youtube.upload`
   - Save and back to Credentials
3. Back in **Create OAuth client ID**:
   - Application type: **Web application**
   - Name: anything
   - Under **Authorized redirect URIs** click **Add URI** and paste:
     ```
     https://YOUR_EXTENSION_ID.chromiumapp.org/
     ```
     Replace `YOUR_EXTENSION_ID` with the ID from Step 1.
4. Click **Create** → copy the **Client ID**  
   (looks like `123456789-abc...apps.googleusercontent.com`)

---

## Step 5 — Put the Client ID in the extension

1. Open `chrome-extension/page.js`
2. Find this line near the top:
   ```js
   YOUTUBE_CLIENT_ID: 'YOUR_CLIENT_ID_HERE',
   ```
3. Replace `YOUR_CLIENT_ID_HERE` with your Client ID from Step 4
4. Go back to `chrome://extensions/` → click **↻ Reload** on the extension

---

## Done — test it

Open any Medium or Substack article, copy the URL, then open:

```
chrome-extension://YOUR_EXTENSION_ID/page.html?url=YOUR_STORY_URL
```

Or click the extension toolbar button to open a blank page, fill in
the fields manually, and choose your audio file.

---

## Notes

- Videos are uploaded as **private** — you must manually publish them on YouTube.
- The OAuth token expires after 1 hour; the extension will re-prompt when needed.
- If the consent screen says "app not verified", click **Advanced → Go to app** —
  this is expected for a personal, unpublished extension.
