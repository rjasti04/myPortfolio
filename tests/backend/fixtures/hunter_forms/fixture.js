// The behaviour every vendor fixture shares, served at the vendor's own host.
// A form marked `data-fixture-form` is checked client-side (as the vendors'
// React forms do, with `novalidate`), and only a valid one is POSTed - as
// multipart, to `data-submit-url`. The test's responder answers with JSON:
// `{next}` navigates there, `{html}` replaces `[data-fixture-root]`.
(function () {
  function empty(form, el) {
    if (el.type === "file") return !el.files || el.files.length === 0;
    if (el.type === "checkbox" || el.type === "radio") {
      if (!el.name) return !el.checked;
      return !form.querySelector('input[name="' + CSS.escape(el.name) + '"]:checked');
    }
    return !el.value;
  }

  function showErrors(form, invalid) {
    invalid.forEach(function (el) { el.setAttribute("aria-invalid", "true"); });
    form.querySelectorAll("[data-fixture-error]").forEach(function (el) { el.hidden = false; });
  }

  document.addEventListener("submit", async function (event) {
    var form = event.target;
    if (!form.matches || !form.matches("[data-fixture-form]")) return;
    event.preventDefault();
    var invalid = Array.prototype.filter.call(
      form.querySelectorAll("[required], [aria-required=true]"),
      function (el) { return el.matches("input, select, textarea") && empty(form, el); }
    );
    if (invalid.length || form.hasAttribute("data-fixture-reject")) {
      showErrors(form, invalid);
      return;
    }
    // `data-fixture-late`: the page holds the request back that many milliseconds while
    // a control is marked invalid - an invisible CAPTCHA or an upload that takes a while.
    var late = Number(form.getAttribute("data-fixture-late") || 0);
    if (late) {
      form.querySelector("input, select, textarea").setAttribute("aria-invalid", "true");
      await new Promise(function (resolve) { setTimeout(resolve, late); });
    }
    var reply = {};
    try {
      var response = await fetch(form.getAttribute("data-submit-url"), { method: "POST", body: new FormData(form) });
      reply = await response.json();
    } catch (error) {
      reply = {};
    }
    if (reply.next) {
      window.location.assign(reply.next);
    } else if (reply.html) {
      document.querySelector("[data-fixture-root]").innerHTML = reply.html;
    }
  });
})();
