import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const reloadStorageKey = "mwi-route-chunk-reload";

export function isRouteChunkLoadError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk [^ ]+ failed|ChunkLoadError/i.test(message);
}

export function lazyRoute<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      const module = await loader();
      window.sessionStorage.removeItem(reloadStorageKey);
      if (typeof module.default !== "function") throw new Error("Route module is missing its selected component export.");
      return module;
    } catch (error) {
      if (isRouteChunkLoadError(error)) {
        const routeKey = `${window.location.pathname}${window.location.search}`;
        if (window.sessionStorage.getItem(reloadStorageKey) !== routeKey) {
          window.sessionStorage.setItem(reloadStorageKey, routeKey);
          window.location.reload();
          return new Promise<never>(() => undefined);
        }
        window.sessionStorage.removeItem(reloadStorageKey);
      }
      throw error;
    }
  });
}
