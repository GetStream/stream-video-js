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
     "pronto": { "apiKey": "...", "secret": "..." },
     "pronto-sales": { "apiKey": "...", "secret": "..." }
   }
   ```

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
?use_local_coordinator=true  (uses env NEXT_PUBLIC_STREAM_API_URL)
```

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
