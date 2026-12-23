/** Report a failure that must not interrupt the page. Shows in DevTools when the "Verbose" level is on. */
function logError(context, err) {
  try {
    console.debug(`[Jugaadu Flex] ${context}`, err);
  } catch {}
}
