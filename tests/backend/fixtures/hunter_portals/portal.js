// Fixture behaviour for the modelled portal pages (R97-R99). It is driven by the
// page's own `portal-config` JSON so each vendor's markup keeps its own selectors.
// It approximates the vendors' public candidate UIs; none was checked against a
// live tenant.
(() => {
  const cfg = JSON.parse(document.getElementById("portal-config").textContent);
  const $ = (sel, root = document) => root.querySelector(sel);
  const post = async (path, data) => {
    const response = await fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    try { return await response.json(); } catch (e) { return {}; }
  };
  const CAPTCHA = '<iframe title="reCAPTCHA" width="304" height="78" src="https://www.google.com/recaptcha/api2/anchor?k=f&amp;size=normal"></iframe>';
  const app = $("#app");
  const stages = Array.from(document.querySelectorAll("template[data-stage]"));
  let current = -1;
  const render = (index) => {
    current = index;
    app.innerHTML = "";
    app.appendChild(stages[index].content.cloneNode(true));
  };
  const show = (html) => { const box = document.createElement("div"); box.innerHTML = html; app.appendChild(box); };
  const after = (reply) => {
    if (reply.ok) { if (stages.length) render(0); else location.href = cfg.home; }
    else if (reply.code) app.innerHTML = cfg.code.html;
    else if (reply.password) app.innerHTML = cfg.html.password;
    else if (reply.mfa) app.innerHTML = cfg.html.mfa;
    else if (reply.captcha) show(CAPTCHA);
    else show(cfg.html.loginError);
  };
  const valueOf = (el) => (el.type === "checkbox" || el.type === "radio" ? (el.checked ? el.value || "on" : null) : el.value);
  const missing = (section) => Array.from(section.querySelectorAll("[required]")).some((el) => {
    if (el.type === "radio") return !section.querySelector(`input[name="${el.name}"]:checked`);
    if (el.type === "checkbox") return !el.checked;
    if (el.type === "file") return !el.files.length;
    return !el.value;
  });

  document.addEventListener("click", async (event) => {
    const target = event.target;
    if (target.closest(`${cfg.signIn.form} ${cfg.signIn.submit}`)) {
      const form = $(cfg.signIn.form);
      const data = { email: $(cfg.signIn.email, form).value };
      if (cfg.signIn.password) data.password = $(cfg.signIn.password, form).value;
      after(await post(cfg.api + "/login", data));
      return;
    }
    if (cfg.code && target.closest(cfg.code.submit)) {
      after(await post(cfg.api + "/code", { code: $(cfg.code.input).value }));
      return;
    }
    if (cfg.create && target.closest(cfg.create.link)) {
      event.preventDefault();
      $(cfg.create.form).hidden = false;
      return;
    }
    if (cfg.create && target.closest(`${cfg.create.form} ${cfg.create.submit}`)) {
      const form = $(cfg.create.form);
      const box = $(cfg.create.checkbox, form);
      const reply = await post(cfg.api + "/createAccount", {
        email: $(cfg.create.email, form).value, password: $(cfg.create.password, form).value,
        verifyPassword: $(cfg.create.verify, form).value, consent: box ? box.checked : null,
      });
      show(reply.ok ? cfg.html.created : cfg.html.loginError);
      return;
    }
    if (!stages.length || !target.closest(`${cfg.next}, ${cfg.submitButton}`) || current < 0) return;
    const section = app.querySelector(`[${cfg.stageAttr}]`);
    if (missing(section)) { section.querySelector(cfg.stageError).hidden = false; return; }
    const data = {};
    for (const el of section.querySelectorAll("input, select, textarea")) {
      if (el.type === "file") { data[el.id] = el.files.length ? await el.files[0].text() : null; continue; }
      const value = valueOf(el);
      if (value !== null) (data[el.name || el.id] = data[el.name || el.id] || []).push(value);
    }
    const stage = section.getAttribute(cfg.stageAttr);
    if (stage === cfg.review) {
      const reply = await post(cfg.submit, { stage });
      if (reply.ok) app.innerHTML = cfg.html.submitted;
      return;
    }
    await post(cfg.api + "/stage", { stage, data });
    render(current + 1);
  });
})();
