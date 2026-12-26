# Privacy Policy — Oxide Deck

**Effective Date:** December 26, 2026  
**Publisher:** Xeb-Dev  
**Source Code:** https://github.com/Xeb-Dev/oxide_deck  

Oxide Deck is a local-first spaced repetition flashcard application. We do not operate developer-owned backend servers, do not run advertising SDKs, and do not collect analytics or telemetry.

---

## 1. Local-First Data Storage

All flashcards, decks, subjects, folders, images, mock exam records, study history, and diagnostic logs are stored **locally on your device** in an SQLite database and app-private storage directory.

API keys (Google Gemini / Groq) and WebDAV passwords are stored in **OS-protected encrypted storage**:
- **Windows:** Encrypted via Windows DPAPI (`CryptProtectData`), bound to your Windows user account.
- **Android / Non-Windows:** Encrypted via authenticated AES-256-GCM; Android background sync credentials are protected with `AndroidKeyStore`.

---

## 2. Optional Cloud AI Processing (Bring-Your-Own-Key)

Oxide Deck only sends study content to a cloud AI provider when **all three** conditions are met:
1. You explicitly enter your own API key in **Settings → AI & Models**;
2. You grant explicit consent in the in-app **Cloud AI Data-Sharing Consent** prompt; and
3. You trigger an AI feature (flashcard scanning, PDF/diagram extraction, quiz generation, answer validation, Socratic tutoring, mock exam analysis, or diagram grading).

When enabled, only the text, images, PDF pages, or prompts required for that request are transmitted directly from your device to your selected provider:
- **Google Gemini API** (`generativelanguage.googleapis.com`) — governed by Google's Privacy Policy and Gemini API Terms.
- **Groq API** (`api.groq.com`) — governed by Groq's Privacy Policy and Terms.

When using a **Local LLM** (LM Studio, Ollama, or another self-hosted endpoint), data stays on your local machine or local network and is not sent to third-party cloud providers.

You may revoke Cloud AI consent at any time under **Settings → Privacy & Legal**.

---

## 3. Optional WebDAV Synchronization

If you enable **Cloud & WebDAV Sync**, Oxide Deck connects **exclusively to the WebDAV server URL you configure** (such as your own Nextcloud, ownCloud, or NAS server). The publisher never receives your synced data or server credentials.

---

## 4. Offline QR Code Sharing

QR deck sharing compresses and encodes deck data directly into QR codes using the `oxidedeck://share` scheme. Scanning and importing happen completely offline on your device.

---

## 5. Device Permissions

- **Camera (`CAMERA`):** Used strictly on-device when you open the QR deck scanner or take a photo of notes/diagrams. Camera imagery is never transmitted unless you explicitly invoke a cloud AI feature on a captured image.
- **Notifications (`POST_NOTIFICATIONS`):** Used strictly for local study reminders and daily streak notifications scheduled on your device.

---

## 6. Diagnostic Logs & AI Content Safety Reports

Diagnostic logs and optional AI output safety reports are stored locally on your device. Passwords, API keys, authorization tokens, emails, and flashcard body content are excluded from diagnostic logs. You may view, export, or delete logs and AI safety reports at any time from **Settings → Data & Maintenance** and **Settings → Privacy & Legal**.

If you choose to click **Send Report on GitHub** from the AI reporting dialog, your browser opens a pre-filled draft issue where you decide what to submit before posting publicly.

---

## 7. No Tracking, Advertising, or Sale of Data

Oxide Deck contains no third-party analytics, crash-reporting beacons, ad networks, or tracking cookies. We do not sell, rent, or share personal information.

---

## 8. Data Retention & Deletion

Because Oxide Deck stores data locally on your device, you control retention completely:
- Delete all decks, flashcards, review history, and stored API credentials instantly via **Settings → Data & Maintenance → Reset Entire Database**.
- Uninstall the application to remove all local app data.

---

## 9. Children's Privacy

Oxide Deck does not knowingly collect personal information from children or any other users.

---

## 10. Open-Source License & Contact

Oxide Deck is distributed under the **GNU General Public License v3.0 (GPL-3.0)**.  
For privacy questions or bug reports, please open an issue at: https://github.com/Xeb-Dev/oxide_deck/issues
