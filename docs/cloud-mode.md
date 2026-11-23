# OpenFlow Cloud Mode

## Goal

openflow Pro lets users subscribe instead of bringing their own Groq API key.
The macOS app authenticates with NeuroQuest Labs Auth and calls the openflow
cloud HTTP API for entitlement, transcription, cleanup, and billing.

This repository is the Mac client only. The cloud service is not published here.

## Provider Modes

- `localGroq`: Mac calls Groq with the Keychain key. No subscription required.
- `openflowCloud`: Cloud transcription using a server-side Groq credential.
- A stored BYO key always wins: Whisper and cleanup skip the cloud even if the
  user is signed in or entitled. Optional `POST /openflow/activity` still runs
  when they have a session.

The subscription page lets the user sign in, subscribe, manage billing, or
choose the separate bring-your-own-key path.

## Auth Flow

The macOS app uses the NQL Auth device-code flow in `CloudAuthService`. There is
no `/api/sso/exchange` or `/api/sso/jwt` step.

1. App `POST`s `https://auth.neuroquestlabs.ai/api/openflow/device/start` with
   the Mac's device name.
2. Auth returns a device code, user code, verification URI, expiry, and poll
   interval.
3. App runs `CloudURLPolicy.validate` on `verificationUriComplete` (or
   `verificationUri`) with usage `.deviceVerification` before opening it.
4. App opens that URL with `CloudURLPolicy.openExternal` so the user can confirm
   the code in the browser.
5. App `POST`s `/api/openflow/device/token` at the server interval until a
   terminal state:
   - `202` pending: keep polling
   - `2xx` with a session token: store the token in Keychain and finish
   - any other status: fail with the server error message
   - deadline from `expiresIn` reached: fail as expired
6. Cancellation of the Swift task aborts polling without storing a token.

## Remote session revocation

Website account settings delete the NQL Auth session immediately. The Mac
revalidates the stored Keychain token with
`POST https://auth.neuroquestlabs.ai/api/openflow/introspect` (Bearer token,
`{"product":"openflow"}`) at launch before signed-in UI, when the app becomes
active, on system wake, every 12 minutes
(`CloudSessionValidator.refreshInterval`), and on every menu-bar click
(`DictationCoordinator.revalidateStoredCloudSession`, debounced to one call per
15 seconds via `CloudSessionValidator.menuRevalidateInterval`).

`CloudSessionValidator.validity(statusCode:body:)` is the only place that
decides whether a session is dead. The rule is "the body decides, not the
status code":

| Introspect response                               | Verdict         | Effect                       |
| ------------------------------------------------- | --------------- | ---------------------------- |
| Body parses with `active: false` (any status)     | `revoked`       | cloud token deleted          |
| 2xx with `active: true`                           | `valid`         | none                         |
| 2xx without an `active` field                     | `indeterminate` | none                         |
| 401 with empty, HTML, or non-JSON body            | `indeterminate` | none                         |
| 5xx, 429, other non-2xx without `active: false`   | `indeterminate` | none                         |
| Transport error or timeout (5s)                   | `indeterminate` | none                         |

- `revoked`: `DictationCoordinator.applyRemoteCloudRevocation()` runs
  `CloudAuthService.signOut()` / `KeychainService.deleteCloudTokens()` only.
  BYO Groq (`openflow.groq`) stays, and if a BYO key exists `providerMode`
  falls back to `localGroq`. Cloud stats and tier reset, signed-in surfaces
  flip off, and `.openflowCloudSessionDidChange` is posted. Message
  (`CloudSessionValidator.revokedUserMessage`): “Your session was signed out
  from your account settings. Sign in again to use openflow cloud.”
- `indeterminate`: no state change. Airplane mode works as before.

### Convex `401` is a hint, not a verdict

`OpenFlowCloudService` throws `OpenflowError.cloudSessionRevoked` when an
authenticated cloud call (a token was present) returns HTTP 401. That error
never deletes the token by itself. Every catch site routes it through
`DictationCoordinator.confirmRemoteCloudRevocation()`, which re-runs introspect
and returns `true` only when nql-auth answers `active: false`:

```swift
// DictationCoordinator
func confirmRemoteCloudRevocation() async -> Bool {
    switch await cloudAuth.validateStoredSession() {
    case .revoked:            applyRemoteCloudRevocation(); return true
    case .valid, .indeterminate: return false   // keep the token
    }
}
```

When confirmation fails (`false`), the user stays signed in and the surface
that hit the 401 shows a retryable
`OpenflowError.cloudProviderUnavailable("Couldn’t connect to openflow right
now. Please try again.")` instead of the revoked message. This applies to the
dictation pill error, Settings and onboarding entitlement checks, and the Stripe
checkout/portal links. A missing token stays `cloudAuthenticationRequired` so
sign-in prompts still make sense.

Diagnostics: look for `[openflow-session]` in the unified log. "signed out
after nql-auth reported an inactive session" means the token was deleted;
"keeping cloud token; nql-auth did not report active:false" means a 401 was
seen but not confirmed.

`scripts/check-cloud-session-validator.swift` pins the decision table above and
`scripts/verify-production-readiness.sh` fails if a catch site bypasses
`confirmRemoteCloudRevocation`.

## Cloud HTTP routes the Mac calls

The production site URL is configured in `UserSettings`. Routes include:

- `GET /openflow/entitlement`
- `POST /openflow/audio-upload-url`
- `POST /openflow/transcribe`
- `POST /openflow/transcribe-fast` (direct audio upload)
- `POST /openflow/warm` (fire-and-forget connection/auth warm-up)
- `POST /openflow/cleanup`
- `POST /openflow/generate-style` (Pro only on the server-key path)
- `POST /openflow/billing/checkout`
- `POST /openflow/billing/portal`
- `GET /status/load` (unauthenticated; `BackendLoadMonitor` polls it while the
  app is awake -- see [backend-load.md](backend-load.md))

`POST /openflow/generate-style` is Pro-only on the server-key path. Free
accounts write a style themselves. A stored BYO Groq key generates on the Mac
for any plan and does not call this route.

## Upload timing

- Every cloud call (warm, transcribe, tickets) shares one ephemeral
  `URLSession` (`httpMaximumConnectionsPerHost = 2`,
  `waitsForConnectivity = false`) so the connection a warm ping opens is reused
  by the upload that follows.
- On hotkey press `TranscriptionService.warmUp` fires `POST /openflow/warm`,
  throttled to one call per 60 seconds by `CloudWarmUpGate`, to prime server
  auth and the TLS/HTTP2 connection. It is fire-and-forget: every failure is
  ignored, and a 404 just means the backend predates the route. It only runs
  when `OpenFlowProviderRouting` resolves to cloud transcription -- a stored
  BYO Groq key skips it entirely.
- Clips up to 8 MB (`directUploadLimit`) upload directly to
  `POST /openflow/transcribe-fast`. The request timeout scales with audio:
  `min(30, 4 + 0.25 * audioSeconds)`. A timeout or a 5xx gets exactly one
  immediate retry -- the expected failure mode is a cold backend, not
  congestion. 401/4xx responses and non-timeout transport errors are never
  retried.
- Only oversized clips take the ticket/storage path, and only they get the
  missing-route fallback to Convex storage. Direct-size clips surface the
  real error instead of paying a second upload round trip.

## Server-Provided URL Trust

Every URL that arrives in a backend or auth-server response is untrusted input.
`CloudURLPolicy.validate` requires https, no embedded credentials, and a host on
the usage-specific allowlist plus the configured backend host, and it guards the
device-flow verification link, the Stripe checkout and portal links, and the
audio upload reservation. `CloudURLPolicy.openExternal` re-checks the scheme at
the `NSWorkspace` sink, so no code path can launch a `file://` bundle or a custom
scheme handler from a server response. Adding a new backend-provided link means
extending the allowlist, never bypassing the policy;
`scripts/verify-production-readiness.sh` enforces both halves.

## Stripe (client)

- Checkout and the customer portal open from URLs returned by the cloud API.
- Those links must pass `CloudURLPolicy` before `NSWorkspace` opens them.
- Transcription and cleanup require an active entitlement. Billing routes may
  be used while signed in without an active cloud entitlement.

## Privacy Defaults

- Cleanup requests, in both modes, include the transcript and the name of the
  app being dictated into. With Context awareness on, they also include any
  selected text and the text near the cursor in that field. With Browser
  detection on (it requires Context awareness), they may also include the
  address of the page open in a supported browser. Both settings default on and
  can be turned off in Settings.
- Local mode sends audio, transcript, and that same cleanup context directly
  from the Mac to Groq using the user's key. It does not pass through
  NeuroQuest Labs servers.
- Local mode with a signed-in session still posts usage metadata (word count,
  audio length and size, time, target app name) to `POST /openflow/activity`.
  No audio or transcript text.
- Cloud mode proxies through NeuroQuest/OpenFlow infrastructure.
- Cloud mode stores usage, error, latency, and target app metadata only.
- Cloud mode does not retain audio, transcript, or cleanup context text unless a future explicit opt-in debug feature is designed.
