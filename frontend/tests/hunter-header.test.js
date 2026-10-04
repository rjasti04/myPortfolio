import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

let initHunterHeader;
let renderSignedOutAccount;
let renderAccountMenu;

describe('Hunter Header & Navigation', () => {
  const parse = (file) =>
    new JSDOM(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).window.document;
  const index = parse('index.html');
  const hunter = parse('hunter.html');
  const squash = (node) => node.outerHTML.replace(/\s+/g, ' ').trim();

  it('is the SPA header, control for control', () => {
    for (const id of [
      'theme-customizer-dropdown',
      'hamburger-toggle',
      'worldcup-link',
      'ucl-link',
      'theme-toggle',
    ]) {
      assert.equal(squash(hunter.getElementById(id)), squash(index.getElementById(id)), `#${id} drifted`);
    }
    assert.equal(
      squash(hunter.querySelector('.nav-menu-header')),
      squash(index.querySelector('.nav-menu-header'))
    );
    const shape = (doc) =>
      [...doc.querySelector('#header').children].map((node) => `${node.tagName}#${node.id}.${node.className}`);
    assert.deepEqual(shape(hunter), shape(index));
    const actions = (doc) => [...doc.querySelector('#header .header-actions').children].map((node) => node.id);
    assert.deepEqual(actions(hunter), actions(index));
  });

  it('links every section the SPA nav does, in the same order', () => {
    const links = (doc) =>
      [...doc.querySelectorAll('#nav-menu .nav-menu-links a')].map((link) => ({
        label: link.textContent.trim(),
        icon: link.querySelector('.nav-icon').className,
        section: (link.dataset.target || link.getAttribute('href').replace(/^\/#?/, '')) || 'home',
      }));
    assert.deepEqual(links(hunter), links(index));
    for (const link of hunter.querySelectorAll('#nav-menu a')) {
      assert.match(link.getAttribute('href'), /^\/(#[a-z]+)?$/, 'links leave for the SPA');
      assert.equal(link.dataset.target, undefined, 'nothing routes in place on /hunter');
    }
  });

  let dom;
  before(async () => {
    dom = new JSDOM(
      `<!DOCTYPE html><html><body>
        <div id="header">
          <button type="button" id="hamburger-toggle"></button>
          <nav id="nav-menu"></nav>
          <div id="theme-customizer-dropdown">
            <button type="button" id="palette-toggle"></button>
            <button type="button" id="theme-customizer-close"></button>
          </div>
          <button type="button" id="theme-toggle"><i id="theme-icon"></i></button>
          <div class="nav-auth-container" id="nav-auth-container"></div>
        </div>
      </body></html>`,
      { url: 'https://rjasti.com/hunter' }
    );
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.requestAnimationFrame = (cb) => cb();
    global.MutationObserver = dom.window.MutationObserver;
    global.AbortController = dom.window.AbortController;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

    ({ initHunterHeader, renderSignedOutAccount, renderAccountMenu } = await import(
      '../js/hunter/hunter-header.js'
    ));
  });

  after(() => {
    delete global.window;
    delete global.document;
    delete global.localStorage;
    delete global.requestAnimationFrame;
    delete global.MutationObserver;
    delete global.AbortController;
  });

  describe('Account Menu Component', () => {
    beforeEach(() => {
      document.getElementById('nav-auth-container').innerHTML = '';
    });

    it('initializes hunter header without errors', () => {
      assert.doesNotThrow(() => initHunterHeader());
    });

    it('renders signed out state with login button pointing to /', () => {
      renderSignedOutAccount();
      const loginBtn = document.getElementById('nav-login-btn');
      assert.ok(loginBtn, 'login button must be rendered');
      assert.equal(loginBtn.getAttribute('href'), '/');
      assert.ok(loginBtn.querySelector('.fa-right-to-bracket'));
    });

    it('renders account menu with Admin Panel, Hunter (active), Back to portfolio, and Logout', () => {
      const user = { username: 'testadmin', email: 'admin@example.com', role: 'admin' };
      renderAccountMenu(user);

      const userBtn = document.getElementById('nav-user-btn');
      assert.ok(userBtn, 'user button must be rendered');
      assert.equal(userBtn.getAttribute('aria-expanded'), 'false');
      assert.equal(userBtn.textContent.trim(), 'T');

      const dropdown = document.getElementById('nav-user-dropdown');
      assert.ok(dropdown, 'dropdown must be rendered');

      const adminLink = document.getElementById('nav-admin-btn');
      assert.ok(adminLink, 'admin link must exist');
      assert.equal(adminLink.getAttribute('href'), '/admin');
      assert.equal(adminLink.getAttribute('aria-current'), null);
      assert.ok(adminLink.querySelector('.fa-chart-line'));

      const hunterLink = document.getElementById('nav-hunter-btn');
      assert.ok(hunterLink, 'hunter link must exist');
      assert.equal(hunterLink.getAttribute('href'), '/hunter');
      assert.equal(hunterLink.getAttribute('aria-current'), 'page');
      assert.ok(hunterLink.querySelector('.fa-crosshairs'));

      const logoutBtn = document.getElementById('nav-logout-btn');
      assert.ok(logoutBtn, 'logout button must exist');
      assert.ok(logoutBtn.querySelector('.fa-right-from-bracket'));
    });

    it('toggles dropdown visibility when clicking the user button', () => {
      const user = { username: 'testadmin', email: 'admin@example.com', role: 'admin' };
      renderAccountMenu(user);

      const userBtn = document.getElementById('nav-user-btn');
      const dropdown = document.getElementById('nav-user-dropdown');

      userBtn.click();
      assert.equal(dropdown.classList.contains('show'), true);
      assert.equal(userBtn.getAttribute('aria-expanded'), 'true');

      userBtn.click();
      assert.equal(dropdown.classList.contains('show'), false);
      assert.equal(userBtn.getAttribute('aria-expanded'), 'false');
    });
  });
});
