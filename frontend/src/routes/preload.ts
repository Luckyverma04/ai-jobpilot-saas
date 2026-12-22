/**
 * Shared loaders for route code, so a page can be fetched ahead of navigation (on idle, hover
 * or focus) and React.lazy reuses the same request. A failed download is retried next time.
 */
let auth: Promise<typeof import('@/pages/AuthPage')> | undefined;
export function loadAuthPage() {
  auth ??= import('@/pages/AuthPage').catch((error: unknown) => {
    auth = undefined;
    throw error;
  });
  return auth;
}
