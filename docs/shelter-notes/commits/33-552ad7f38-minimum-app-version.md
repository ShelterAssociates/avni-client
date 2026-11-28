# 33. gis: close the app when the Shelter server says this build is too old

| | |
|---|---|
| Commit | `552ad7f38` |
| Date | 2026-11-28 |
| Phase | Phase 10 - the map as an answer, and supported versions |

## Why this exists

Shelter builds reach field staff over WhatsApp or from the developer by hand, not from the Play
Store, so nothing tells a phone it is out of date. An old APK can stay in use for months, with
bugs already fixed and features the forms now rely on missing.

## What it does

| Step | Where |
|---|---|
| The developer sets the minimum version (and optionally the latest) in Shelter admin → *Avni app releases* | `avni.AvniAppRelease` (Shelter server, branch `feature/avni-app-min-version`, commit `8922473f`) |
| After every **successful** sync, once all Avni and house-link uploads are done, the app asks `GET /component/avni_app_status/` | `GisSyncService.checkAppStatus` |
| The answer is kept on disk | `gis/app_status.json` (`appStatus.js`) |
| Below the minimum: a full-screen *Update required* with the server's message, the installed and required versions, and only **Close app** (`BackHandler.exitApp`) | `AppUpdateGate`, wrapped round the routes in `App.js` |
| The block returns at every start, offline too, until a newer APK is installed | the gate reads the stored answer on mount |
| Below the latest version only: a dismissible reminder | same gate |

Because the check runs only after a successful sync, the phone has nothing unsent when it closes.

### It never locks people out by mistake

- The server unreachable, an HTTP error, or an unreadable value: the last stored answer stands and
  a phone that was never told anything runs.
- Versions compare numerically (`1.10.0` > `1.9.0`, `1.3` = `1.3.0`); anything not dotted numbers
  is ignored rather than treated as old.
- Debug builds (`__DEV__`, version "1") are never blocked.

## Tests

`appVersionTest.js` (comparison and every verdict) and five cases in `GisSyncServiceTest.js`
(stored answer, the open screen told at once, last answer kept on failure, nothing before the
first check, the GIS key sent).

## Rolling out

The server side is in production as of 28 November 2026. Old builds (before 2.5.0) never call the
endpoint, so they keep working and can never be blocked; the move to 2.5.0 has to be by hand. Add
an *Avni app releases* row only once most phones run the version it names.

## Not verified

The block screen itself has not been seen on a phone: it needs a release row set above the
installed version.
