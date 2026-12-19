// WebMCP: let AI agents in the browser call this page's features as tools,
// instead of clicking through the screen.
//
// The API is still an origin trial in Chrome and keeps changing
// (https://developer.chrome.com/docs/ai/webmcp/updates). This helper:
// - uses document.modelContext (Chrome 150+) and falls back to
//   navigator.modelContext (older builds),
// - does nothing at all when neither exists, so normal browsers are unaffected,
// - unregisters through an AbortSignal (unregisterTool() was removed in Chrome 148).

export function getModelContext(scope = globalThis) {
  const fromDocument = scope && scope.document && scope.document.modelContext;
  const fromNavigator = scope && scope.navigator && scope.navigator.modelContext;
  const modelContext = fromDocument || fromNavigator;
  return modelContext && typeof modelContext.registerTool === 'function' ? modelContext : null;
}

export function registerWebMcpTools(tools, { scope = globalThis, signal } = {}) {
  const modelContext = getModelContext(scope);
  if (!modelContext) return null;
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  for (const tool of tools) {
    try {
      const pending = modelContext.registerTool(tool, { signal: controller.signal });
      if (pending && typeof pending.catch === 'function') {
        pending.catch((error) => console.warn('[webmcp] could not register', tool.name, error));
      }
    } catch (error) {
      console.warn('[webmcp] could not register', tool.name, error);
    }
  }
  return controller;
}
