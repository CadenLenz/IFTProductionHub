type LifecycleCounters = {
  workersCreated: number;
  workersTerminated: number;
  activeWorkers: number;
  objectUrlsCreated: number;
  objectUrlsRevoked: number;
  activeObjectUrls: number;
  listenersAdded: number;
  listenersRemoved: number;
  activeListeners: number;
  viewerMounts: number;
  viewerUnmounts: number;
};

declare global {
  interface Window {
    __mwiLifecycleProbeInstalled?: boolean;
  }
}

function installLifecycleProbe() {
  if (!import.meta.env.DEV || window.__mwiLifecycleProbeInstalled) return;
  if (new URLSearchParams(window.location.search).get("__mwiLifecycleProbe") !== "1") return;
  window.__mwiLifecycleProbeInstalled = true;
  const counters: LifecycleCounters = {
    workersCreated: 0,
    workersTerminated: 0,
    activeWorkers: 0,
    objectUrlsCreated: 0,
    objectUrlsRevoked: 0,
    activeObjectUrls: 0,
    listenersAdded: 0,
    listenersRemoved: 0,
    activeListeners: 0,
    viewerMounts: 0,
    viewerUnmounts: 0
  };

  const NativeWorker = window.Worker;
  if (NativeWorker) {
    class MeasuredWorker extends NativeWorker {
      private measuredActive = true;
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        counters.workersCreated += 1;
        counters.activeWorkers += 1;
      }
      override terminate() {
        if (this.measuredActive) {
          this.measuredActive = false;
          counters.workersTerminated += 1;
          counters.activeWorkers -= 1;
        }
        super.terminate();
      }
    }
    Object.defineProperty(window, "Worker", { configurable: true, value: MeasuredWorker });
  }

  const activeObjectUrls = new Set<string>();
  const nativeCreateObjectUrl = URL.createObjectURL.bind(URL);
  const nativeRevokeObjectUrl = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const url = nativeCreateObjectUrl(object);
    activeObjectUrls.add(url);
    counters.objectUrlsCreated += 1;
    counters.activeObjectUrls = activeObjectUrls.size;
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    if (activeObjectUrls.delete(url)) counters.objectUrlsRevoked += 1;
    counters.activeObjectUrls = activeObjectUrls.size;
    nativeRevokeObjectUrl(url);
  };

  const nativeAdd = EventTarget.prototype.addEventListener;
  const nativeRemove = EventTarget.prototype.removeEventListener;
  const registrations = new WeakMap<EventTarget, Map<string, Set<EventListenerOrEventListenerObject>>>();
  // Count only registrations on lifetime-persistent targets. Listeners attached to
  // short-lived DOM nodes disappear with their target and cannot be observed as a
  // removal; treating those as active would manufacture a monotonic leak signal.
  const isPersistentTarget = (target: EventTarget) => target === window || target === document;
  const capture = (options?: boolean | AddEventListenerOptions | EventListenerOptions) =>
    typeof options === "boolean" ? options : Boolean(options?.capture);
  EventTarget.prototype.addEventListener = function measuredAdd(type, listener, options) {
    const once = typeof options === "object" && Boolean(options?.once);
    if (listener && !once && isPersistentTarget(this)) {
      let byType = registrations.get(this);
      if (!byType) {
        byType = new Map();
        registrations.set(this, byType);
      }
      const key = `${type}|${capture(options)}`;
      let listeners = byType.get(key);
      if (!listeners) {
        listeners = new Set();
        byType.set(key, listeners);
      }
      if (!listeners.has(listener)) {
        listeners.add(listener);
        counters.listenersAdded += 1;
        counters.activeListeners += 1;
      }
    }
    nativeAdd.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function measuredRemove(type, listener, options) {
    if (listener && isPersistentTarget(this)) {
      const listeners = registrations.get(this)?.get(`${type}|${capture(options)}`);
      if (listeners?.delete(listener)) {
        counters.listenersRemoved += 1;
        counters.activeListeners -= 1;
      }
    }
    nativeRemove.call(this, type, listener, options);
  };

  let previousViewerCount = 0;
  const publish = () => {
    const viewerCount = document.querySelectorAll(".react-pdf__Document").length;
    if (viewerCount > previousViewerCount) counters.viewerMounts += viewerCount - previousViewerCount;
    if (viewerCount < previousViewerCount) counters.viewerUnmounts += previousViewerCount - viewerCount;
    previousViewerCount = viewerCount;
    const memory = performance as Performance & { memory?: { usedJSHeapSize?: number } };
    document.documentElement.dataset.mwiLifecycle = JSON.stringify({
      canvases: document.querySelectorAll(".pdf-page canvas").length,
      renderedPages: document.querySelectorAll(".react-pdf__Page").length,
      activeWorkers: counters.activeWorkers,
      activeObjectUrls: counters.activeObjectUrls,
      activeListeners: counters.activeListeners,
      jsHeapUsed: memory.memory?.usedJSHeapSize ?? null,
      totals: counters
    });
  };
  const observer = new MutationObserver(publish);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.setInterval(publish, 500);
  publish();
}

installLifecycleProbe();
