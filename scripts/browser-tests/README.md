# Messages typing regression

This fixture imports the real compiled ViperConnect app and CSS, with synthetic
API/socket adapters only. It never connects WhatsApp, uses credentials or sends
real messages. POSTs from the component are accepted only by an in-memory mock.

1. Run `npm run build:frontend`.
2. Run `node scripts/browser-tests/session_messages_server.cjs` in an interactive
   terminal. It prints a loopback URL with a dynamically assigned port.
   Add `--staged` to serve assets from the Git index instead of the working tree,
   for validating a partial commit without including unrelated local changes.
3. Open that URL with a named `playwright-cli` session and take a snapshot.
4. Run `playwright-cli --session <name> run-code --filename <absolute path to session_messages_typing.js>`.
5. Inspect `playwright-cli --session <name> eval 'window.typingResults'`:
   both 1440 px and 390 px must report `passed: true`. Assertion failures throw
   rather than reporting a pass. Run-code console output alone is not proof.
6. Close only that browser session, then type `stop` + Enter in the fixture's
   terminal (or Ctrl+C). Remove only diagnostic CLI artifacts you created.

Coverage: recipient/focus/selection across ten status events, delayed contact
results, continuous accented text, incoming history, replacing highlighted text,
outer app renders, synthetic IME composition, mobile back/reopen, pending send
and late acceptance, revocation and cross-session privacy. No real delivery is
claimed. Physical Android/iOS keyboard behavior remains a separate validation.
