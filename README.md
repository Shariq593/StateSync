# StateSync Studio — Websites That Resume Themselves

**SNH'26 · Track 2 Web Development · Challenge SNH-WD-01 (StateSync Web)**

A dashboard-builder web app that reconstructs your exact working state, not just your saved data, across devices, crashes, closed tabs and lost connectivity.

> Start designing a dashboard on Laptop A, lose internet, open Tablet B, and it says:
> *"Dashboard: **Festive season sales**. Step: **3 of 4, configure**. Unsaved changes: **1**. Selected widget: **Total revenue**. Rough working: **projecting ₹11.07 Cr**."* Then press **Carry on here**.

## What makes it different

Most WD-01 entries save data to localStorage or sync it through Firebase. StateSync goes further:

| Feature | What it does | Why it matters |
|---|---|---|
| **History (time machine)** | A slider through every captured moment of your work. Scrub back and the *whole real UI* shows that exact moment (read-only). Restore it with one click, unsaved edits included. | It's undo across crashes, reloads and devices. It proves the app captures *working state*, not just data. |
| **Open on phone** | Click *Open on phone*, scan with your phone, and it opens on the exact same screen. No login, no prompt. | It turns "cross-device recovery" into a two-second live demo on a real phone. |
| **Predictive protection** | Probes latency every 2s and tracks the trend and jitter to forecast connection loss. When risk passes 50%, it secures work *before* the drop: it pushes the session, flushes queued saves, refreshes the offline cache, and speeds up syncing. | It *anticipates* going offline instead of reacting. In testing, it secured work **about 9 seconds before** a simulated drop. |
| **Human conflict resolution** | Edits to the same field from different devices are never silently overwritten. You pick the winner. | Most sync apps quietly lose one version. |
| **Server-enforced permissions** | The Viewer role is rejected by the server (403), and drafts are kept. | Security is enforced on the server, not just hidden in the UI. |

## What gets reconstructed

| State the challenge asks for | Where it lives in StateSync |
|---|---|
| UI position | Canvas scroll x/y, page scroll, zoom level, active inspector tab |
| Unsaved work | Every edit is a *draft* (with the base version it was made against) until you press Save |
| Workflow stage | 4-step builder: Data source → Layout → Configure → Publish |
| Selected components | Selected widget |
| Temporary calculations | Projection scratchpad: inputs, live result, and history tape |
| Navigation state | Open dashboard, plus the last stage per dashboard |
| Permissions | Editor/Viewer role, enforced by the **server** (HTTP 403), synced to every device |
| Partially completed actions | 3-step Publish flow (validate → audience → note) resumes at the same step |

## Expected outputs: how each one is shown

| Output | Implementation |
|---|---|
| **State capture** | Every interaction calls `commit()`, which writes the full session snapshot to `localStorage` synchronously (so it survives a crash), then pushes it to the server after a 300 ms debounce. `sendBeacon` on tab hide or close. |
| **State synchronization** | Server-Sent Events push saved fields, session snapshots, presence, conflicts and role changes to every device in real time. |
| **Conflict resolution** | The document is a set of field-level registers stamped with **Hybrid Logical Clocks**. Each save carries the version it was based on. Edits to different fields merge automatically. Concurrent edits to the same field are detected on the server and sent to a human with a side-by-side choice. Conflicts are persisted, so they survive restarts and can be resolved from any device. |
| **Cross-device recovery** | A new device fetches every device's latest snapshot, says what it found ("Laptop A, 9s ago: …") and rebuilds it with one click. The original device is told *"Your session continued on Tablet B"*. |
| **Offline/online transition** | Saves while offline go into a persisted outbox (they survive a reload while still offline). On reconnect: full resync, then outbox flush, then conflict check. A service worker caches the app shell, so the UI loads with no network at all. |
| **Restoring unfinished workflows** | Half-finished publish flow, drafts, scratch calculations and stage all come back after a crash, a reload or a device switch. |

## Run it

No dependencies. You only need Node 18 or newer.

```bash
npm start
```

Open `http://localhost:3000`. The terminal also prints a LAN address, such as `http://192.168.1.20:3000`. **Open that address on your real phone or tablet (same Wi-Fi) for a true cross-device demo.**

To simulate several devices on one laptop, open these in two windows:

- `http://localhost:3000/?as=Laptop%20A`
- `http://localhost:3000/?as=Tablet%20B`

Use `?ws=team1` for a separate workspace.

## 3-minute demo script

1. **Laptop**: open *Festive season sales*. In **Data source**, pick the **North-East** region (it stays highlighted in yellow because it's unsaved). Go to **Layout**, drag a widget, click *Revenue by zone* and rename it. Go to **Configure** and type `85000000` / `4.5` / `6` into the rough working. It projects about ₹11 Cr.
2. **Demo tools → Crash this tab.** The page dies and reloads, and *everything* is back, including the unsaved rename and the calculation.
3. **Open on phone**: scan the QR code with a real phone. It opens on the same step with the same unsaved changes. *(This is the money shot.)*
4. **History**: drag the slider back. The screen rewinds to earlier moments. Click **Restore this moment**.
5. **Demo tools → Slowly degrade the network.** The connection status goes from *good* to *fair* to *weak*, and shows "work secured" about 9 seconds *before* the drop.
6. While offline, rename the widget and **Save**: the change waits on the device. On the phone, rename the same widget to something else and save.
7. **Go back online.** A dialog asks which version to keep, showing the device and time for each. Pick one, and both devices update instantly.
8. Click **Can edit** to switch to *View only*, then try to save. The server refuses (403) and your changes are kept.
9. **Demo tools → Show the captured state** to show judges the live state and the event log.

Use **Demo tools → Reset demo data** between rehearsals.

## Design

The look is based on the *bahi-khata*, the cloth-bound ledger Indian businesses have kept for generations and the original "pick up where you left off" record:

* an indigo sidebar like a ledger spine, a crimson ribbon bookmark as the logo, and ruled paper with a double red margin for the layout canvas
* unsaved work is always highlighted in haldi yellow, like a marker
* colours: chalk `#F2F4F3`, indigo ink `#1C2333`, sindoor `#B3263E`, haldi `#E0A526`, peacock `#156B73`
* type: [Anek Latin](https://fonts.google.com/specimen/Anek+Latin), designed by Ek Type, a type foundry in Mumbai
* data in ₹ lakh and crore, Indian zones (North, South, East, West, Central, North-East) and cities, and periods based on the Indian financial year

## Architecture

```
┌──────── Browser (each device) ────────┐         ┌──────────── server.js ────────────┐
│ Session snapshot ──► localStorage      │  POST   │ fields{key → {v, HLC ts, device}} │
│   (route, stage, drafts, selection,    │ ──────► │ sessions{device → snapshot}       │
│    scroll, zoom, calc, publish-step)   │         │ conflicts[]   role                 │
│ Outbox (offline saves) ─► localStorage │  SSE    │ LWW + concurrent-edit detection   │
│ Doc cache  ─► localStorage             │ ◄────── │ permission check (403)            │
│ Service worker (app shell offline)     │         │ persists to data/db.json          │
└────────────────────────────────────────┘         └───────────────────────────────────┘
```

* `server.js`: about 230 lines, zero dependencies. Uses Node `http` and SSE, and persists to a JSON file.
* `public/app.js`: state model, HLC, capture, sync, outbox, resume and handoff, conflict UI, and rendering.
* `public/sw.js`: offline app shell.

## Deploy (free)

**Render.com**: New → Web Service → connect the repo → Build command: *(none)*, Start command: `npm start`.
Railway, Fly.io, or any VPS running `node server.js` also work. Note: SSE needs a host that allows long-lived HTTP connections, which all of these do.

## What's next (for the pitch)

* Swap the per-field registers for a CRDT (Yjs or Automerge) to get character-level merging of long text.
* End-to-end encrypt session snapshots, so the server never sees unsaved drafts.
* Sync the Time Machine across devices, so you can rewind work that was done on another device.
* Learn each user's connectivity patterns (for example, the daily commute) to make predictions days ahead, not just seconds ahead.
* An SDK: `stateSync.capture(key, value)` so any web app can become resumable.
