/* Sandboxed popup host: receives the popup UI from the shell and renders it. */
(() => {
  const escapeScript = (code) => code.replace(/<\/(script)/gi, "<\\/$1");

  /** Compose the full popup document from the downloaded UI files. */
  function compose({ html, css, js, bridge }) {
    return html
      .replace(/<link[^>]*href="shared\.css"[^>]*>/i, () => `<style>${css}</style>`)
      .replace(/<script[^>]*src="popup\.js"[^>]*><\/script>/i, "")
      .replace("</body>", () => `<script>${escapeScript(bridge)}</script><script>${escapeScript(js)}</script></body>`);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.jf !== "init") return;
    document.open();
    document.write(compose(event.data));
    document.close();
  }, { once: true });

  parent.postMessage({ jf: "ready" }, "*");
})();
