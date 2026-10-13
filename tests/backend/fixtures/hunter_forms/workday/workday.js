// Fixture behaviour for the Workday candidate pages (R70-R74). It approximates
// Workday's public candidate UI by its data-automation-ids; it was never
// checked against a live tenant.
(() => {
  const body = document.body;
  const api = body.dataset.api;
  const site = body.dataset.site;
  const $ = (sel, root = document) => root.querySelector(sel);
  const post = async (path, data) => {
    const response = await fetch(api + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    try { return await response.json(); } catch (e) { return {}; }
  };
  const app = $("#app");
  const stages = Array.from(document.querySelectorAll("template[data-stage]"));
  let current = -1;

  const render = (index) => {
    current = index;
    app.innerHTML = "";
    app.appendChild(stages[index].content.cloneNode(true));
  };

  const show = (html) => { const box = document.createElement("div"); box.innerHTML = html; app.appendChild(box); };

  const signIn = $("[data-automation-id='signInSubmitButton']");
  if (signIn) {
    signIn.addEventListener("click", async () => {
      const form = $("[data-automation-id='signInContent']");
      const reply = await post("/login", {
        email: $("[data-automation-id='email']", form).value, password: $("[data-automation-id='password']", form).value,
      });
      if (reply.ok) {
        if (stages.length) render(0); else location.href = site + "/userHome";
      } else if (reply.mfa) {
        app.innerHTML = '<div data-automation-id="mfaContent"><label for="code">Verification code</label>'
          + '<input id="code" data-automation-id="verificationCode"></div>';
      } else if (reply.captcha) {
        show('<iframe title="reCAPTCHA" width="304" height="78" src="https://www.google.com/recaptcha/api2/anchor?k=f&amp;size=normal"></iframe>');
      } else {
        show('<div data-automation-id="errorMessage">Wrong email address or password.</div>');
      }
    });
  }

  const createLink = $("[data-automation-id='createAccountLink']");
  if (createLink) {
    createLink.addEventListener("click", () => { $("[data-automation-id='createAccountContent']").hidden = false; });
    $("[data-automation-id='createAccountSubmitButton']").addEventListener("click", async () => {
      const form = $("[data-automation-id='createAccountContent']");
      const box = $("[data-automation-id='createAccountCheckbox']", form);
      const reply = await post("/createAccount", {
        email: $("[data-automation-id='email']", form).value, password: $("[data-automation-id='password']", form).value,
        verifyPassword: $("[data-automation-id='verifyPassword']", form).value, consent: box ? box.checked : null,
      });
      if (reply.silent) return;
      if (reply.ok) show('<div data-automation-id="verifyEmailMessage">Please verify your email to finish.</div>');
      else show('<div data-automation-id="errorMessage">An account already exists.</div>');
    });
  }

  const valueOf = (el) => (el.type === "checkbox" || el.type === "radio" ? (el.checked ? el.value || "on" : null) : el.value);
  const missing = (section) => Array.from(section.querySelectorAll("[required]")).some((el) => {
    if (el.type === "radio") return !section.querySelector(`input[name="${el.name}"]:checked`);
    if (el.type === "checkbox") return !el.checked;
    if (el.type === "file") return !el.files.length;
    return !el.value;
  });

  document.addEventListener("click", async (event) => {
    const next = event.target.closest("[data-automation-id='bottom-navigation-next-button']");
    if (!next || current < 0) return;
    const section = app.querySelector("section[data-automation-id]");
    if (missing(section)) { section.querySelector("[data-automation-id='errorBanner']").hidden = false; return; }
    const data = {};
    for (const el of section.querySelectorAll("input, select, textarea")) {
      if (el.type === "file") { data[el.id] = el.files.length ? await el.files[0].text() : null; continue; }
      const value = valueOf(el);
      if (value !== null) (data[el.name || el.id] = data[el.name || el.id] || []).push(value);
    }
    const stage = section.dataset.automationId;
    if (stage === "applyFlowReviewPage") {
      // Pages that claim success without sending anything (the tests' hostile or mistaken tenants).
      const mode = document.body.dataset.submitMode;
      if (mode === "dedicated_no_request") {
        app.innerHTML = '<div data-automation-id="applicationSubmitted">Application Submitted. Thank you for applying!</div>';
        return;
      }
      if (mode === "dialog_no_request") {
        app.innerHTML = '<div role="dialog">Application submitted. Thank you for applying!</div>';
        return;
      }
      const reply = await post("/applyManually/submit", { stage });
      if (reply.ok) app.innerHTML = '<div data-automation-id="applicationSubmitted">Application Submitted. Thank you for applying!</div>';
      return;
    }
    await post("/stage", { stage, data });
    render(current + 1);
  });
})();
