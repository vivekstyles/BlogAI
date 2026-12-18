const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
const GEOIP_TIMEOUT_MS = 2500;
const GEOLOCATION_TIMEOUT_MS = 2000;

function safe(read, fallback = null) {
  try {
    const value = read();
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

async function safeAsync(read, fallback = null) {
  try {
    const value = await read();
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function testStorage(storageKey) {
  return safe(() => {
    const storage = window[storageKey];
    if (!storage) return false;
    storage.setItem('__test', '1');
    storage.removeItem('__test');
    return true;
  }, false);
}

function collectWebGLInfo() {
  return safe(() => {
    if (typeof window.WebGLRenderingContext !== 'function') {
      return { supported: false };
    }
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return { supported: false };

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      supported: true,
      vendor: safe(() => gl.getParameter(gl.VENDOR)),
      renderer: safe(() => gl.getParameter(gl.RENDERER)),
      unmaskedVendor: debugInfo
        ? safe(() => gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL))
        : null,
      unmaskedRenderer: debugInfo
        ? safe(() => gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
        : null,
    };
  }, { supported: false });
}

async function fetchJsonWithTimeout(url, timeoutMs = GEOIP_TIMEOUT_MS) {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function collectIpAndGeo() {
  // Primary: ipapi.co
  const ipapi = await fetchJsonWithTimeout('https://ipapi.co/json/');
  if (ipapi && ipapi.ip && !ipapi.error) {
    return {
      ip: ipapi.ip,
      location: {
        source: 'ipapi.co',
        city: ipapi.city || null,
        region: ipapi.region || null,
        regionCode: ipapi.region_code || null,
        country: ipapi.country_name || null,
        countryCode: ipapi.country_code || null,
        postal: ipapi.postal || null,
        latitude: ipapi.latitude ?? null,
        longitude: ipapi.longitude ?? null,
        timezone: ipapi.timezone || null,
        utcOffset: ipapi.utc_offset || null,
        isp: ipapi.org || null,
        asn: ipapi.asn || null,
        currency: ipapi.currency || null,
      },
    };
  }

  // Fallback 1: ipwho.is
  const ipwhois = await fetchJsonWithTimeout('https://ipwho.is/');
  if (ipwhois && ipwhois.success !== false && ipwhois.ip) {
    return {
      ip: ipwhois.ip,
      location: {
        source: 'ipwho.is',
        city: ipwhois.city || null,
        region: ipwhois.region || null,
        regionCode: ipwhois.region_code || null,
        country: ipwhois.country || null,
        countryCode: ipwhois.country_code || null,
        postal: ipwhois.postal || null,
        latitude: ipwhois.latitude ?? null,
        longitude: ipwhois.longitude ?? null,
        timezone: ipwhois.timezone?.id || null,
        utcOffset: ipwhois.timezone?.utc || null,
        isp: ipwhois.connection?.isp || ipwhois.connection?.org || null,
        asn: ipwhois.connection?.asn ? String(ipwhois.connection.asn) : null,
        currency: ipwhois.currency?.code || null,
      },
    };
  }

  // Fallback 2: ipify (IP only)
  const ipify = await fetchJsonWithTimeout('https://api.ipify.org?format=json');
  if (ipify && ipify.ip) {
    return {
      ip: ipify.ip,
      location: null,
    };
  }

  return { ip: null, location: null };
}

async function collectPermissionsSnapshot() {
  const names = ['geolocation', 'notifications', 'camera', 'microphone'];
  const nav = window.navigator;
  if (!nav?.permissions?.query) return null;

  const entries = await Promise.all(
    names.map(async (name) => {
      const status = await safeAsync(() => nav.permissions.query({ name }));
      return [name, status?.state || null];
    })
  );
  return Object.fromEntries(entries);
}

async function collectBrowserGeolocation(permissions) {
  const nav = window.navigator;
  if (!nav?.geolocation?.getCurrentPosition) return null;
  // Only read precise GPS coordinates if permission is already granted so we don't interrupt submission.
  if (permissions && permissions.geolocation !== 'granted') return null;

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, GEOLOCATION_TIMEOUT_MS);

    try {
      nav.geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            altitude: pos.coords.altitude,
            altitudeAccuracy: pos.coords.altitudeAccuracy,
            heading: pos.coords.heading,
            speed: pos.coords.speed,
            timestamp: pos.timestamp,
          });
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(null);
        },
        {
          enableHighAccuracy: false,
          timeout: GEOLOCATION_TIMEOUT_MS,
          maximumAge: 60000,
        }
      );
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

async function collectHighEntropyUA() {
  const uaData = window.navigator?.userAgentData;
  if (!uaData?.getHighEntropyValues) return null;
  return safeAsync(() =>
    uaData.getHighEntropyValues([
      'architecture',
      'bitness',
      'model',
      'platformVersion',
      'uaFullVersion',
      'fullVersionList',
      'wow64',
    ])
  );
}

async function collectBatteryInfo() {
  const nav = window.navigator;
  if (!nav?.getBattery) return null;
  const battery = await safeAsync(() => nav.getBattery());
  if (!battery) return null;
  return {
    charging: safe(() => battery.charging),
    level: safe(() => battery.level),
    chargingTime: safe(() => battery.chargingTime),
    dischargingTime: safe(() => battery.dischargingTime),
  };
}

async function collectStorageEstimate() {
  const nav = window.navigator;
  if (!nav?.storage?.estimate) return null;
  const estimate = await safeAsync(() => nav.storage.estimate());
  if (!estimate) return null;
  return {
    quotaBytes: estimate.quota ?? null,
    usageBytes: estimate.usage ?? null,
  };
}

async function collectMediaDevicesSummary() {
  const nav = window.navigator;
  if (!nav?.mediaDevices?.enumerateDevices) return null;
  const devices = await safeAsync(() => nav.mediaDevices.enumerateDevices());
  if (!Array.isArray(devices)) return null;
  return {
    audioInputCount: devices.filter((d) => d.kind === 'audioinput').length,
    videoInputCount: devices.filter((d) => d.kind === 'videoinput').length,
    audioOutputCount: devices.filter((d) => d.kind === 'audiooutput').length,
  };
}

/**
 * Collects synchronous browser, device, display, network, and timing metadata
 * available to the page at submission time.
 */
export function collectSubmitterContext({ formStartedAt, analytics } = {}) {
  if (typeof window === 'undefined') return {};

  const nav = window.navigator || {};
  const params = safe(() => new URLSearchParams(window.location.search), new URLSearchParams());
  const utm = {};
  for (const key of UTM_KEYS) {
    const value = params.get(key);
    if (value) utm[key] = value;
  }

  const uaData = nav.userAgentData;
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection || null;

  const plugins = safe(
    () =>
      Array.from(nav.plugins || [])
        .slice(0, 15)
        .map((p) => p.name),
    []
  );
  const mimeTypesCount = safe(() => (nav.mimeTypes ? nav.mimeTypes.length : null));
  const historyLength = safe(() => window.history.length);
  const storageAvailable = testStorage('localStorage');
  const sessionStorageAvailable = testStorage('sessionStorage');
  const visibilityState = safe(() => document.visibilityState);

  const navEntry = safe(() =>
    window.performance &&
    window.performance.getEntriesByType &&
    window.performance.getEntriesByType('navigation')[0]
      ? window.performance.getEntriesByType('navigation')[0]
      : null
  );

  const navigationType = safe(() => (navEntry ? navEntry.type : null));
  const pageLoadMs = safe(() =>
    window.performance && window.performance.timing
      ? window.performance.timing.domContentLoadedEventEnd -
        window.performance.timing.navigationStart
      : null
  );
  const performanceMetrics = navEntry
    ? {
        domInteractiveMs: safe(() => Math.round(navEntry.domInteractive)),
        loadEventEndMs: safe(() => Math.round(navEntry.loadEventEnd)),
        transferSize: safe(() => navEntry.transferSize),
        encodedBodySize: safe(() => navEntry.encodedBodySize),
        nextHopProtocol: safe(() => navEntry.nextHopProtocol),
      }
    : null;

  const memory = safe(() =>
    window.performance && window.performance.memory
      ? {
          jsHeapSizeLimit: window.performance.memory.jsHeapSizeLimit,
          totalJSHeapSize: window.performance.memory.totalJSHeapSize,
          usedJSHeapSize: window.performance.memory.usedJSHeapSize,
        }
      : null
  );

  const hardwareConcurrency = safe(() => nav.hardwareConcurrency);
  const deviceMemoryGb = safe(() => nav.deviceMemory);
  const maxTouchPoints = safe(() => nav.maxTouchPoints);

  const pointerType = safe(() =>
    window.matchMedia('(pointer: fine)').matches
      ? 'fine'
      : window.matchMedia('(pointer: coarse)').matches
        ? 'coarse'
        : 'none'
  );
  const hoverCapable = safe(() => window.matchMedia('(hover: hover)').matches);

  const colorDepth = safe(() => window.screen.colorDepth);
  const pixelDepth = safe(() => window.screen.pixelDepth);
  const orientation = safe(() =>
    window.screen.orientation
      ? window.screen.orientation.type
      : window.innerWidth > window.innerHeight
        ? 'landscape'
        : 'portrait'
  );

  const prefersReducedMotion = safe(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const prefersHighContrast = safe(
    () => window.matchMedia('(prefers-contrast: more)').matches
  );
  const forcedColors = safe(() => window.matchMedia('(forced-colors: active)').matches);

  const network = conn
    ? {
        effectiveType: safe(() => conn.effectiveType),
        type: safe(() => conn.type),
        downlink: safe(() => conn.downlink),
        rtt: safe(() => conn.rtt),
        saveData: safe(() => conn.saveData),
      }
    : null;

  const intlOptions = safe(() => Intl.DateTimeFormat().resolvedOptions(), {});
  const now = new Date();

  return {
    page: safe(() => window.location.origin + window.location.pathname),
    pageTitle: safe(() => document.title) || '',
    referrer: safe(() => document.referrer) || '',
    utm,
    characterSet: safe(() => document.characterSet) || '',
    compatMode: safe(() => document.compatMode) || '',
    // UA & platform
    userAgent: nav.userAgent || '',
    uaBrands: safe(() => (uaData ? uaData.brands.map((b) => `${b.brand} ${b.version}`) : []), []),
    platform: safe(() => (uaData && uaData.platform) || nav.platform || ''),
    mobile: safe(() => (uaData ? uaData.mobile : null)),
    vendor: safe(() => nav.vendor) || '',
    oscpu: safe(() => nav.oscpu) || null,
    productSub: safe(() => nav.productSub) || '',
    webdriver: safe(() => Boolean(nav.webdriver), false),
    pdfViewerEnabled: safe(() => nav.pdfViewerEnabled),
    // Language, locale & time
    language: nav.language || '',
    languages: safe(() => Array.from(nav.languages || []), []),
    timeZone: intlOptions.timeZone || '',
    timezoneOffsetMinutes: now.getTimezoneOffset(),
    intl: {
      locale: intlOptions.locale || null,
      calendar: intlOptions.calendar || null,
      numberingSystem: intlOptions.numberingSystem || null,
      hourCycle: intlOptions.hourCycle || null,
    },
    submittedAtIso: now.toISOString(),
    submittedAtLocal: safe(() => now.toString()),
    // Display & window
    screen: safe(() => ({
      width: window.screen.width,
      height: window.screen.height,
      availWidth: window.screen.availWidth,
      availHeight: window.screen.availHeight,
    })),
    viewport: safe(() => ({ width: window.innerWidth, height: window.innerHeight })),
    outerWindow: safe(() => ({
      width: window.outerWidth,
      height: window.outerHeight,
      screenX: window.screenX,
      screenY: window.screenY,
    })),
    devicePixelRatio: safe(() => window.devicePixelRatio),
    colorDepth,
    pixelDepth,
    orientation,
    // Input & interaction
    maxTouchPoints,
    pointerType,
    hoverCapable,
    // User preferences
    prefersDarkScheme: safe(() => window.matchMedia('(prefers-color-scheme: dark)').matches),
    prefersReducedMotion,
    prefersHighContrast,
    forcedColors,
    // Hardware & graphics
    hardwareConcurrency,
    deviceMemoryGb,
    webgl: collectWebGLInfo(),
    memory,
    // Network & capabilities
    onLine: safe(() => nav.onLine),
    network,
    isSecureContext: safe(() => window.isSecureContext),
    crossOriginIsolated: safe(() => window.crossOriginIsolated),
    capabilities: {
      serviceWorker: safe(() => 'serviceWorker' in nav, false),
      webSocket: safe(() => typeof window.WebSocket === 'function', false),
      webRTC: safe(() => typeof window.RTCPeerConnection === 'function', false),
      indexedDB: safe(() => Boolean(window.indexedDB), false),
      localStorage: storageAvailable,
      sessionStorage: sessionStorageAvailable,
      cookiesEnabled: safe(() => nav.cookieEnabled, false),
    },
    // Privacy signals
    cookiesEnabled: safe(() => nav.cookieEnabled),
    doNotTrack: safe(() => nav.doNotTrack === '1' || window.doNotTrack === '1', false),
    globalPrivacyControl: safe(() => nav.globalPrivacyControl === true, false),
    storageAvailable,
    // Browser environment
    plugins,
    mimeTypesCount,
    historyLength,
    visibilityState,
    navigationType,
    pageLoadMs,
    performanceMetrics,
    // Analytics identifiers (if provided)
    analytics: analytics || null,
    // Form timing
    formStartedAtIso:
      typeof formStartedAt === 'number' ? new Date(formStartedAt).toISOString() : null,
    formDurationSeconds:
      typeof formStartedAt === 'number' ? Math.round((Date.now() - formStartedAt) / 1000) : null,
  };
}

/**
 * Collects full submitter context including asynchronous IP address, GeoIP location,
 * permitted browser geolocation, high-entropy UA hints, battery, storage quota,
 * media device counts, and permission states. All async lookups are time-bounded
 * and fail-safe so they never block form submission.
 */
export async function collectFullSubmitterContext({ formStartedAt, analytics } = {}) {
  const baseContext = collectSubmitterContext({ formStartedAt, analytics });
  if (typeof window === 'undefined') return baseContext;

  const permissions = await collectPermissionsSnapshot();

  const [ipGeo, geolocation, uaHighEntropy, battery, storageEstimate, mediaDevices] =
    await Promise.all([
      collectIpAndGeo(),
      collectBrowserGeolocation(permissions),
      collectHighEntropyUA(),
      collectBatteryInfo(),
      collectStorageEstimate(),
      collectMediaDevicesSummary(),
    ]);

  return {
    ...baseContext,
    ip: ipGeo.ip,
    location: ipGeo.location,
    geolocation,
    permissions,
    uaHighEntropy,
    battery,
    storageEstimate,
    mediaDevices,
  };
}
