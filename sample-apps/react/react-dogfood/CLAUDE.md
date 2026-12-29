Next.js (Pages Router) dogfood app for `@stream-io/video-react-sdk`: the primary place to test SDK changes end to end.

## Commands

### Development

```bash
# Initial setup
yarn install                    # Install dependencies (run from repo root)
yarn build:react:deps          # Build all React SDK dependencies

# Development server
yarn dev                       # Start Next.js dev server on localhost:3000
yarn dev:https                 # Start with HTTPS for testing media permissions

# Watch mode for SDK development (run in separate terminals)
yarn start:react:sdk           # Watch @stream-io/video-react-sdk (JS + stylesheets)
yarn start:styling             # Watch only the React SDK stylesheets
yarn start:client              # Watch @stream-io/video-client
```

## Environment Setup

1. Copy environment template: `cp .env.example .env.local`
2. Required environment variables:
   - `STREAM_API_KEY` - Stream API key (for 'pronto' environment)
   - `STREAM_SECRET_KEY` - Stream secret key (for 'pronto' environment)
   - `NEXTAUTH_SECRET` - NextAuth secret for session signing
   - Optional: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` for OAuth

3. Multi-environment configuration via `SAMPLE_APP_CALL_CONFIG` JSON:

   ```json
   {
     "demo": { "apiKey": "...", "secret": "..." },
     "pronto-staging": { "apiKey": "...", "secret": "..." }
   }
   ```

   A `pronto-sales` entry is ignored: only the `pronto-sales` deployment creates tokens for that app, with its own keys.

## Tokens

- Pages get their first token from `getServerSideCredentialsProps`, and renew it through `/api/auth/session-token`. Both create 4-hour tokens for the signed-in session, following the identity rules in `lib/tokenPolicy.ts`.
- `?user_id=` picks another user on public environments and on the demo deployment, and is ignored on `pronto-sales`. `pronto` and `pronto-staging` count as public on their own deployments unless `STAFF_ONLY_SIGN_IN=true`. Other environments need a Stream employee session or local development.
- Connect the client with `useAppClient(props)`, which takes the page props as they are and renews the token for the same app. When you create a client another way, pass `tokenEnvironment` along with `userToken`. It is `null` when the page was opened with `?token=`, as that token can't be renewed.
- Pronto and pronto-staging accept guests unless `STAFF_ONLY_SIGN_IN=true`. With it, people sign in with a `@getstream.io` account of Stream's Google Workspace, guest sessions count as signed out, and `create-token` refuses both environments. This includes `/guest/join` and Vercel previews, where Google sign-in does not work. Read the session with `getAppSession`, not `getServerSession`.
- `STAFF_ONLY_SIGN_IN` is off wherever it is missing. To close pronto and pronto-staging, set it in both Vercel projects, for Production and Preview, and redeploy. Otherwise their previews stay open.
- Employees have to sign in with Google again after 7 days. Older staff sessions count as signed out.
- What each deployment allows is listed in `lib/deployments.ts`. Add a rule there instead of comparing `NEXT_PUBLIC_APP_ENVIRONMENT` to a name.
- `/api/auth/create-token` is for other apps only, and only serves the public environments of `lib/tokenPolicy.ts`. Don't use it here.

## Call state hooks

Import call state hooks (`useCallCallingState()`, `useCallStatsReport()`, ...) directly from the SDK instead of destructuring `useCallStateHooks()`, so React Compiler can optimize the component.

## Call stats

Call statistics UI lives in this app, not in the React SDK. Import `CallStats` and `StatCard` from
the local component directories; continue using the `useCallStatsReport()` hook from the SDK for
stats data. The app owns the `chart.js` and `react-chartjs-2` dependencies, the styles in
`style/CallStats.scss` and `style/StatCard.scss`, and the `callStats.*` / `statCard.*` translation keys
(accessed through `useAppI18n`). Keep the chart lazy-loaded so its dependencies load only when needed.

## Runtime switches

**Multi-environment support**:

- Environment determined by URL query param `?environment=pronto` or `NEXT_PUBLIC_APP_ENVIRONMENT`
- Config loaded from `lib/environmentConfig.ts` using `getEnvironmentConfig()`
- Allows testing against different Stream backends

### Coordinator URL Override

For local/custom coordinator testing:

```
?coordinator_url=http://localhost:3030
?use_local_coordinator=true  (same as above, wins when both are set)
```

`coordinator_url` accepts `localhost` and `127.0.0.1` on any port over http or https, and
`getstream.io`, `stream-io-api.com` and their subdomains over https. Only the origin is used.
Any other value, or a repeated param, is ignored and the default URL is used:
`NEXT_PUBLIC_STREAM_API_URL` when set, otherwise the SDK default.

Read these params with `getCoordinatorUrl(router.query)` from `lib/coordinatorUrl.ts`, never directly.

### Pinning a Ring to One Call

The Dialer page (`/ring`) generates a fresh call id per ring. To ring the same
call repeatedly - useful when testing re-rings or the ring state endpoint:

```
?call_id=my-test-call        (reuses this call instead of a random id)
?call_type=audio_call        (alias for ?type, wins when both are set)
```

Both are forwarded to `/join/<callId>` when the ring is answered.

### Skip Lobby

Set `NEXT_PUBLIC_SKIP_LOBBY=true` to bypass device selection and join directly.

### Disable Chat

Set `NEXT_PUBLIC_DISABLE_CHAT=true` to disable Stream Chat integration.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
