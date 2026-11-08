# FERIXDI Threads — Chrome extension

## Installation
1. Download the ZIP archive of the `ferixdi-extension-release` branch.
2. Extract the archive to a regular folder.
3. Open `chrome://extensions` in Chrome or Yandex Browser.
4. Enable **Developer mode**.
5. Click **Load unpacked** and select the extracted folder (the folder containing `manifest.json`).
6. Open Threads and sign in to your account as usual.

## Activation
Open the extension popup, enter your promo code and click **АКТИВИРОВАТЬ**.

## Workflow
1. Open Threads in the active browser tab.
2. Click **СКАНИРОВАТЬ ЛЕНТУ**.
3. Click **СГЕНЕРИРОВАТЬ КОММЕНТАРИЙ** on a suitable post.
4. Copy the generated comment and publish it yourself in Threads.

The extension connects to the FERIXDI Threads API at:
`https://ferixdi-threads-api-7ar1.onrender.com`

## Important
This release includes feed scanning, filters, license activation, AI comment generation and copy-to-clipboard. It does **not** automatically publish comments yet. The existing Threads login stays in the user's browser; credentials and cookies are not sent to the API.
