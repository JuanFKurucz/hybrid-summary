# Get back into a long book with summaries and questions that stay on your device by default.

Hybrid Summary is a one-page reader for long documents: books, reports and contracts. Open a `.txt`, `.epub` or `.pdf` file, read it in short sections, and get a summary or ask a question about the section you are on. Returning readers lose the thread between sessions; this helps them pick it back up quickly. Section summaries and answers run only on the model built into Chrome, so the section and your question stay in your browser unless you press **Send section to Google**. Cloud is the exception: a whole-chapter summary goes to Google after a notice. The first whole-chapter request in the current AI panel shows that notice before anything is sent, and confirmation is remembered within that AI panel, so subsequent chapter requests and retries can send without another notice. Every result is labelled **On device** or **Cloud**, and the **Where it ran** log lists each request. Read "Where text can leave your device" below for the details.

**Try it live:** https://hybrid-summary.web.app (desktop Chrome with Gemini Nano available; see "Prepare Chrome for the on-device model" below). **Demo video:** https://youtu.be/_FztlfNb-VI

**Use public-domain books, or your own books, reports and contracts only.** Google's free tier may use text sent to it to improve its products. Keep private, personal and confidential material out of documents and questions. See the [unpaid-service terms](https://ai.google.dev/gemini-api/terms#unpaid-services). Check that a public-domain book is free to use where you live.

## Where text can leave your device

| Action | Where it runs | What reaches Google |
| --- | --- | --- |
| **Summarise this section** | On device only. | Nothing, unless you press **Send section to Google**. |
| **Ask** | On device only. | Nothing, unless you press **Send section to Google**. That sends the section **and your question**. |
| **Send section to Google** | Appears at once if the on-device model cannot run the request, or after 45 seconds with no text yet. | The section, and the question for Ask. Nothing is sent until you press the button; the request then runs in the cloud and its result is labelled **Cloud**. |
| **Summarise whole chapter**, then **Send chapter to Google** (for your own documents: **Summarise whole part**, then **Send part to Google**) | Cloud only. | Every section of the current chapter or part, with the exact character count shown first. The notice appears before the first send in the current AI panel (**Cancel** sends nothing); confirmation is remembered within that panel, so subsequent chapter requests and retries can send without another notice. |
| **Anonymise this section**, **Show anonymised**, **Download anonymised text** | On device only. There is no cloud option for anonymising. | Nothing. The log records each run as on device with 0 characters sent. |

Every cloud notice says: Google's free tier may use the text to improve its
products, so only send public-domain books or your own text.

### Where it ran

The **Where it ran** log at the top of the AI column lists the requests made since
the page was last loaded. Each row shows what the request was (section summary,
answer or chapter summary), whether it finished, failed or was cancelled, how
long it took, and where it ran. A cloud request also shows how many characters
of book text and question went to Google. The line above the list totals those
characters.

Failure before a route is reported does not automatically mark a request as
**may have been sent**. Failed on-device requests are recorded as unsent (there
is no automatic cloud fallback), while dispatched cloud requests—a whole chapter
or a confirmed **Send section to Google** request—are preclassified as sent to
**Cloud** even when they fail. The **may have been sent** wording (on a row and
in the summary line above the list) applies specifically to log entries recorded
with an uncertain character count (`maybeChars > 0`). The log does not count the
characters kept on your device; when no such uncertain entries are present, it
says nothing was sent or that everything else stayed on your device. Reloading
the page clears the log. Opening, switching or forgetting a book does not clear
it.

Opening a file or the sample, moving around the book, changing text size or
reading speed, and showing existing key points send no book text to the AI service.
**Read aloud** uses the browser's speech synthesis, not Gemini. The browser and
operating system decide which voice service speaks, so this preview does not
verify offline speech. Firebase initialisation, App Check and model downloads may
also need a network connection.

## Anonymise while you read

Anonymising is part of the reader: open a book, then use any of three things.
Personal details are replaced by numbered masks such as `[PERSON_1]` or
`[EMAIL_1]`, and the same name, address or number gets the same mask in every
section of the book. It never uses the cloud, and nothing is sent to Google.

- **Anonymise this section** (in the AI helper) shows the masked section with a
  count per type, a **Copy** button and the **On device** badge.
- **Show anonymised** (in the **Anonymise** box) masks each section as you move
  to it. The original is not shown while it is on, or if masking fails. Each
  section is masked once and kept in memory only.
- **Download anonymised text** masks the whole document chapter by chapter, with
  a progress bar and **Cancel**, then downloads `anonymised.txt`. Cancel
  downloads nothing.

Summaries and answers work as before, and are made from the original section:
they are not masked.

It works in two passes:

1. **Patterns.** Emails, phone numbers, links, IP addresses, card-like numbers,
   ID-like numbers and dates are found with fixed rules.
2. **Gemini Nano, on this device.** The text, with the pattern masks already in
   place, goes to the built-in model in chunks of about 2,000 characters, with a
   progress bar and a **Cancel** button. The model lists people, organisations,
   addresses and places. The text is treated as data, never as instructions. This
   view does not start a model download: Nano must already be installed.

When Nano is not available, or stops part-way, you get the pattern pass only,
labelled **Pattern masking only (Nano unavailable)**: names, organisations and
addresses are then not masked. A name Nano finds in one section is also masked
wherever it appears in the others.

The original and the masked text are never saved, logged or written to the
console beyond what the reader already keeps; masked sections live in memory
until you open another book or reload. The **Where it ran** log gets one line
per run ("Anonymise section" or "Anonymise document"), on device, with 0
characters sent. A section is limited to 100,000 characters. Masking is a
helper, not a guarantee: read the result before you share it.

## Run the preview

You need Node.js 24 or newer and npm. From the repository root:

```sh
node --version
npm --version
npm install
npm run dev
```

On the machine where this guide was written, the checks printed Node.js 24.18.0
and npm 11.16.0. `npm run dev` reached Vite's ready message. Port 5173 was busy,
so Vite used `http://localhost:5174/`. Open the address Vite prints in Chrome.
Stop the server with Ctrl+C in its terminal.

If startup fails, read the first error in the terminal, check the Node.js version
and confirm the dependencies are present. If a port is busy, use the next address
Vite prints.

1. Choose **Try the sample book** to open the bundled
   [public-domain sample](fixtures/sample-book.txt). It sends nothing and needs no
   Firebase configuration.
2. Or choose **Open document**. It accepts `.txt`, `.epub`, or a `.pdf` with selectable
   text. Scanned PDFs have no text layer and there is no OCR. Files are read in the
   browser. Chapters are split into sections of roughly 800 to 1,200 words; shorter
   chapters and long sentences can vary.
3. Use **Contents**, **Previous section** and **Next section** to move around.
   Adjust **A-**, **A+** and **Words per minute** for comfortable reading and time
   estimates. **Key points first** shows a section's existing summary; it does not
   generate one.
4. In **AI helper**, choose **Summarise this section** and watch the text stream.
   Check the source label when it finishes. Without Firebase settings, on-device
   requests use Chrome's built-in Prompt API directly; cloud requests need the
   Firebase settings below. If the on-device model cannot
   run the request, the app offers **Send section to Google**; nothing is sent
   until you press it.
5. Type a question under **Ask about this section**, then choose **Ask**. The model
   receives the current section, not the whole book.
6. For a chapter, choose **Summarise whole chapter** (**Summarise whole part** for
   your own documents), read the notice with its exact character count, and send
   it only if you want to.
7. **Read aloud** speaks the section. Use **Pause**, **Resume** and **Stop**. **Speed**
   runs from 1x to 2.5x; a new speed applies on the next play.

Reading speed and speech speed are saved in this browser. The open book, your
position and the results are kept in this browser's IndexedDB storage, so they
survive a reload. **Forget this document** removes the book and its saved position and
results. If the browser blocks storage, the page says so and carries on without
saving. Check generated summaries and answers against the original text; they can
be wrong.

## Prepare Chrome for the on-device model

Use current desktop Chrome on Windows 10 or 11, macOS 13 or later, Linux, or a
Chromebook Plus that meets Chrome's requirements. Mobile Chrome is not supported
for these model APIs. The on-device model needs substantial free disk space and
either enough GPU memory or enough RAM and CPU cores. Check the current numbers in
[Chrome's requirements](https://developer.chrome.com/docs/ai/get-started).

Use an unmetered connection for the first model download. The
[Prompt API guide](https://developer.chrome.com/docs/ai/prompt-api) explains the
browser side. Model status is shown at `chrome://on-device-internals`, and in the
app's readiness banner. While the download is pending, section and question
requests cannot run on device, so the app offers **Send section to Google**
instead of sending anything by itself.
A readiness banner is a preparation hint, not proof of where a request ran. Check
the **On device** label on a finished result before you rely on local inference.

## Set up Firebase on the Spark plan, without billing

Keep the project on the **Spark** plan with no Cloud Billing account linked. If a
step asks for billing or a payment method, stop. Do not upgrade to Blaze.

Free-tier access to Firebase AI Logic with the Gemini Developer API is limited and
has no payment method. Model availability, quotas and free-tier terms can change,
so this preview does not promise that the setup stays free. See
[Firebase AI Logic pricing](https://firebase.google.com/docs/ai-logic/pricing?api=dev).
The owner's live Spark project is set up with App Check enforced, as the steps
below describe. Real-device checks are listed under **Checks**.

1. Create your own Firebase project on Spark. Google Analytics is not required.
2. Register a web app and keep its web configuration private.
3. In **Firebase AI Logic**, choose **Get started**, select **Gemini Developer API**
   and follow the activation steps. Do not select Vertex AI for this demo.
4. Under **Security > App Check**, register the web app with **Fraud Defense (reCAPTCHA Enterprise)** and
   your own site key. For local development, use the debug setting below.
5. Under **App Check > APIs**, keep enforcement enabled for **Firebase AI Logic**.

The [setup guide](https://firebase.google.com/docs/ai-logic/get-started?platform=web)
covers the service side. Cloud requests use `gemini-3.5-flash-lite`.

### Local configuration

Copy [.env.example](.env.example) to `.env.local` at the repository root and fill
in your own values. Keep existing lines. Do not paste values into issues, docs or
logs.

| Variable | Value to supply |
| --- | --- |
| `VITE_FIREBASE_API_KEY` | The web configuration's `apiKey` (a Firebase key, not a separate Gemini key) |
| `VITE_FIREBASE_PROJECT_ID` | The `projectId` |
| `VITE_FIREBASE_APP_ID` | The `appId` |
| `VITE_APPCHECK_SITE_KEY` | Your reCAPTCHA Enterprise (Fraud Defense) site key |
| `VITE_APPCHECK_DEBUG` | `true` for private local development; empty or `false` otherwise |
| `VITE_FIREBASE_AUTH_DOMAIN` | Optional `authDomain` |
| `VITE_FIREBASE_STORAGE_BUCKET` | Optional `storageBucket`; reading books needs no Storage |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Optional `messagingSenderId` |

Use values without surrounding spaces. Restart `npm run dev` after editing the file.
Vite puts every `VITE_` value into the browser bundle, so never put service-account
credentials, server secrets or an App Check debug token in these variables.

`VITE_APPCHECK_DEBUG` is a switch, not a token field. With `true`, the first AI
request initialises App Check and logs a generated debug token in the browser
console. Register that token under **App Check > Apps > Manage debug tokens** for
your web app, then choose **Retry** in the app. Keep the token private, never commit
or share it, and set the flag back to `false` before any build for distribution.
See the [debug-provider guide](https://firebase.google.com/docs/app-check/web/debug-provider).

## When something fails

| Symptom | What to do |
| --- | --- |
| File type unsupported, or PDF has no readable text | Open a `.txt`, `.epub` or a PDF with selectable text, or choose **Try the sample book**. This reader has no OCR. |
| File could not be opened | Try another valid file or the sample. **Retry** tries the same file again. |
| On-device model is downloading or unsupported | Check Chrome and hardware, keep Chrome online on an unmetered connection, and wait for readiness. Section and question requests do not switch to the cloud by themselves. If the offer appears, choose **Send section to Google** only if you accept that the section, and for a question the question too, go to Google. |
| **The on-device model stopped answering** | After the model has answered once in a page, an on-device request that produces nothing new for 2 minutes is stopped. Choose **Retry**. The app keeps one model session open so Chrome does not unload Gemini Nano while you read; if Chrome unloaded it anyway, the next request waits for the reload instead of timing out. |
| On-device request has no text after 45 seconds | The panel offers **Send section to Google**. Choose **Cancel** to stop; the panel shows **Cancelled** and nothing is sent. |
| The log says **may have been sent** | Shown only for log entries recorded with an uncertain character count (`maybeChars > 0`), not automatically when a request fails before reporting a route (failed on-device requests are recorded as unsent, and dispatched cloud requests are already preclassified as sent even if they fail). If an entry does show **may have been sent**, assume its text may have reached Google and do not send private text in that visit. |
| App Check rejected the request, or access is forbidden | Confirm `VITE_APPCHECK_DEBUG` is `true`, restart `npm run dev`, and register the browser's current debug token for the matching web app. Check the project and site key if it still fails. Keep enforcement on. |
| Cloud call fails while offline | Reconnect, then choose **Retry**. A downloaded local model does not make the whole app work offline; App Check may need a connection. |
| Quota used up or HTTP 429 | Stop repeated retries. Check the provider's quota and reset information, then wait. Do not link billing to get past a quota. |
| Missing configuration or invalid debug flag | Fill the required variables, use only empty, `false` or `true` for the debug flag, restart `npm run dev`, and retry. Keep local values out of bug reports. |
| Section, chapter or question too long | Select a shorter piece or ask a shorter question. Limits: 12,000 characters per section, 400,000 per chapter, 500 per question. |
| Question is empty | Type a question about this section, then choose **Ask**. Nothing is sent for an empty question. |
| Result has an unexpected source, or a request fails | Read the message and retry only after checking the cause. Do not treat a result as local unless it says **On device**. Share only a redacted error. |
| Read aloud is unavailable or silent | Use a browser with speech synthesis, check the audio output and voice availability, then stop and play again. A new speed applies on the next play. |
| Cancelled request | Choose **Cancel** while a request runs. The panel shows **Cancelled** and keeps any earlier result. |

Firebase's [error guide](https://firebase.google.com/docs/ai-logic/error-codes)
explains permission and quota failures. A retry is a new request and follows the
same routing rules as the first one.

## Checks

Run every check (lint, format, types and tests) with:

```sh
npm run ci:pr
```

On 2026-11-30 this passed on main: **33 test files, 451 tests.** The tests use
mocked AI and speech services. They cover request routing, on-device-only sections, streaming,
source labels, the chapter notice, the cloud offer, the **Where it ran** log and
privacy line, reader controls and recovery. They do not prove live inference,
voice playback, or App Check debug-token acceptance.

Real-device checks: on 2026-11-25, desktop Chrome on the owner's PC checked the
whole-chapter summary, its consent notice, **Cancel**, the 45-second cloud offer,
and **Read aloud**. On 2026-11-29 the demo video was recorded in one take on the
same PC, with a fictional services contract: an on-device section summary (3.2 s),
an on-device answer with its supporting passage (1.2 s), on-device anonymising
(6.2 s), and a whole-part cloud summary after the consent notice (1.9 s, 1,251
characters sent), all shown in **Where it ran**.

## Licence and contributing

The code is licensed under **Apache-2.0**; see [LICENSE](LICENSE). Preserve the
notices when you reuse it. The sample's public-domain note is in its file.
Dependencies and Google services have their own licences and terms.

Review generated code, documentation and AI answers before you rely on them.
