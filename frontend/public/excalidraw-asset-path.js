// CSP script-src 'self' allows this external bootstrap script, but blocks
// inline scripts. Keep it before the main module so Excalidraw's lazily
// imported chunks always see the self-hosted asset base URL.
(function () {
  var base = "/excalidraw-assets/";
  window.EXCALIDRAW_ASSET_PATH = base;
  var cdnPrefix = /^https:\/\/esm\.sh\/@excalidraw\/excalidraw@[^/]+\/dist\/prod\//;
  var cdnInSrc = /https:\/\/esm\.sh\/@excalidraw\/excalidraw@[^/]+\/dist\/prod\//g;

  // Even when the editor has already collected its font metadata, make every
  // FontFace source self-hosted before the browser can request a font.
  if (typeof window.FontFace === "function") {
    var NativeFontFace = window.FontFace;
    var LocalFontFace = function (family, source, descriptors) {
      var rewritten =
        typeof source === "string" ? source.replace(cdnInSrc, base) : source;
      return new NativeFontFace(family, rewritten, descriptors);
    };
    LocalFontFace.prototype = NativeFontFace.prototype;
    if (Object.setPrototypeOf) Object.setPrototypeOf(LocalFontFace, NativeFontFace);
    window.FontFace = LocalFontFace;
  }

  // Excalidraw's font loader falls back to esm.sh when its default candidate
  // list is used. CSP correctly blocks that CDN, so make the fallback fetch
  // resolve to the copied fonts as well. The files are byte-identical to the
  // installed @excalidraw/excalidraw@0.18.1 distribution.
  if (typeof window.fetch === "function") {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        var url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input && input.url;
        if (url && cdnPrefix.test(url)) {
          var local = url.replace(cdnPrefix, base);
          if (typeof input === "string" || input instanceof URL) input = local;
          else input = new Request(local, input);
        }
      } catch (_) {
        // Keep the original request if this is not a normal fetch input.
      }
      return originalFetch(input, init);
    };
  }
})();
