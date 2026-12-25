import { expect, test as base, type BrowserContext } from "@playwright/test";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

// Same shape as a typical og:image, so object-fit boxes and load handlers behave
// as they do with a publisher's real picture.
const EXTERNAL_IMAGE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">'
  + '<rect width="1200" height="630" fill="#4b647d"/></svg>';

/**
 * Article cards point at hundreds of publisher thumbnails and favicons. Fetching
 * them for real ties every `page.goto()` (which waits for `load`) to the speed of
 * third-party servers and to whichever articles are in today's data. Serve them
 * locally instead. Routes a test registers itself still take precedence.
 */
export async function serveExternalImagesLocally(context: BrowserContext): Promise<void> {
  await context.route(
    (url) => /^https?:$/.test(url.protocol) && !LOCAL_HOSTS.has(url.hostname),
    async (route) => {
      if (route.request().resourceType() !== "image") {
        await route.fallback();
        return;
      }
      await route.fulfill({ contentType: "image/svg+xml", body: EXTERNAL_IMAGE });
    },
  );
}

/**
 * Call once a test body is finished, before its context closes. Pages keep loading
 * Pagefind and images while idle; closing the context under a route handler that is
 * still proxying one of those requests fails a test whose assertions all passed.
 */
export async function detachRoutes(context: BrowserContext): Promise<void> {
  await Promise.all(context.pages().map((page) => page.unrouteAll({ behavior: "ignoreErrors" })));
  await context.unrouteAll({ behavior: "ignoreErrors" });
}

export const test = base.extend({
  context: async ({ context }, use) => {
    await serveExternalImagesLocally(context);
    await use(context);
    await detachRoutes(context);
  },
});

export { expect };
