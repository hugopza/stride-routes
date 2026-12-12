# @stride/strava

Server-side TypeScript ESM for Stride v2. The package exports TypeScript source and uses Node built-ins and Fetch. Run it on a Node.js server or through the server build. Keep credentials, keys, access tokens, and provider responses out of browser code and logs.

`isStravaEnabled(process.env)` is false unless the server sets `STRAVA_ENABLED=1`. Check it at the application's routes and jobs before processing live data. The open questions on storage and derived data are tracked in [Strava compliance](../../docs/strava-compliance.md). See the [security notes](../../docs/security.md) for credential storage and user isolation.

## OAuth and tokens

1. Call `createOAuthState({ includePrivateActivities })` with the user's explicit opt-in. The default state lifetime is ten minutes. Store the returned record against the authenticated session on the server and use an HTTP-only session cookie. Redirect to `buildAuthorizeUrl({ clientId, redirectUri, state })`. It requests `activity:read` and adds `activity:read_all` with opt-in.
2. Load the state for the same session and pass the callback's `URLSearchParams` to `exchangeCode(config, { query, state, consumeState })`. The app's `consumeState` must atomically match and remove the stored value from that session. Store the verified `athleteId` and effective scopes with the connection. Require the private scope before importing any Only Me activity.
3. Use `createTokenCipher({ activeKeyId, keys })` with 32-byte keys from server configuration or a vault. Pass the internal user ID and the column's token kind (`"access"` or `"refresh"`) to both cipher methods. The envelope stores the key ID, 12-byte nonce, authentication tag, and ciphertext. During key rotation, read with both key versions, write envelopes with the new active ID, and retire the old key after migration. Connections with ciphertext from before token-kind binding need renewed consent.
4. Use `refreshStoredTokens` to check the five-minute refresh window and durably persist the latest pair before using it. Expiry is in Unix seconds. See the store contract below.
5. Use `revokeToken` for deauthorization. It sends credentials with HTTP Basic authentication and the token in the form body to Strava's current revocation endpoint. An empty successful response is expected. Purge the connection's tokens and data, including derived records, through the app's deletion job. [Strava authentication](https://developers.strava.com/docs/authentication/)

### Refresh store contract

Implement `withLockedTokens` with a per-connection lock across workers. Read the current pair inside that lock. The supplied `replace` must atomically write both encrypted tokens and their expiry, resolve after durable commit, and safely accept the same pair again if the prior write failed or its acknowledgement was lost. Keep the connection lock through each attempt. A write staged for commit after the callback returns does not meet this contract.

`refreshStoredTokens` makes up to three write attempts on the same pair under the lock after a single upstream request. Its abort signal is checked before starting rotation. Once rotation begins, let the request and write attempts finish independently of caller cancellation. Use a transport-level timeout suitable for credential rotation.

A lost or unreadable refresh response or exhausted persistence retries produce a sanitized `reauthorization_required` error, with no token pair returned. Handle the error inside the store's lock by marking the connection `needs_reauth` and propagating the error. If the store is unavailable, retry the status update conditionally against the same connection generation. Preserve any credentials written by a later successful rotation or reconnection. Stop automatic refresh retries for the affected generation and prompt for renewed consent. A provider rotation and a database write cannot share an atomic commit.

## Activity reads

`createStravaClient({ fetch })` requires an injected Fetch implementation. `listActivities(accessToken, { after, before, page, per_page })` takes Unix-second bounds and returns one page of neutral activities, quota metadata, and `nextPage`. A page with fewer than `per_page` activities returns `nextPage: null` and ends the backfill. Keep backfills bounded and persist the cursor. `getActivityStreams` returns time, distance, heart rate, altitude and cadence of one activity, never its position. `getActivity` returns the normalized activity, its upstream owner ID when present, and quota metadata. The current API host is the default. The `apiHost` option also supports Strava's announced `api-v3.strava.com` host. [Strava API documentation](https://developers.strava.com/docs/), [API changelog](https://developers.strava.com/docs/changelog/)

`mapActivity` takes an unknown JSON value. It requires a valid activity ID and a timestamp with an explicit UTC offset, normalizes the instant to ISO UTC, and uses the activity's timezone or `Europe/Madrid`. It prefers `id_str` for 64-bit IDs. Missing metrics, sport type, and privacy are `null`. Genuine zero distance, time, and elevation values are preserved. Treat unknown privacy as unresolved. Raw payloads and routes are discarded.

The client parses both overall and read limits for each quota window. GET requests retry on 429 and 5xx with bounded exponential jitter. A 429 waits for the relevant UTC quota reset and respects any later `Retry-After` value. If the delay exceeds the configured in-process limit or the attempts run out, `StravaHttpError.retryAtMs` gives the worker a reschedule time. Errors carry status and quota data where available. Request and response bodies are omitted from errors. [Strava rate limits](https://developers.strava.com/docs/rate-limits/)

## Webhooks

Respond to the verification GET with `validateWebhookChallenge`'s JSON result and HTTP 200 on success. For POSTs, `parseWebhookEvent` validates the shape and checks the configured subscription ID. Resolve the athlete against a known server-side connection, enqueue with a unique `webhookIdempotencyKey`, and acknowledge within two seconds. If a webhook ID is outside JavaScript's safe integer range, preserve it as a decimal string at the JSON decoding boundary.

In the worker, use `refetchWebhookActivity` for create, update, and delete hints. It fetches using the stored connection and verifies the returned owner. Apply the fetched visibility and granted scopes, and remove a local record when an authoritative API response confirms it is deleted or inaccessible. For an athlete deauthorization hint, `getAuthenticatedAthleteId` checks the connection through Strava. If an access token is refused, check authorization with the current refresh credential under the connection lock before treating it as revoked. Retry transient failures through the job queue. A matching subscription ID and owner ID only route the event. [Strava webhooks](https://developers.strava.com/docs/webhooks/)

## Retention and development

`shouldPurge(record, policy, nowMs)` selects data once it hits the cache deadline or as soon as a confirmed deletion is due. `getPurgeDeadline` returns the earliest applicable deadline for monitoring. Defaults are seven days for cached data, 48 hours for Strava-side activity deletions, and 30 days for disconnects and account deletions. Policies can shorten these windows. Run these helpers from an application job that purges data and derived records and handles deletion confirmation.

From this directory, run `npm install`, `npm test`, and `npm run typecheck`. The test suite uses injected Fetch mocks and synthetic data.
