const assert = require("node:assert/strict");
const test = require("node:test");

test("the mobile navigation button controls the existing sidebar", async () => {
  const { renderAppShell } = await import("../frontend/js/components/appShell.js");
  const { renderTopNav } = await import("../frontend/js/components/topNav.js");
  const shell = renderAppShell();
  assert.equal(shell.match(/id="sidebar"/g).length, 1);
  assert.match(shell, /data-mobile-navigation-backdrop aria-hidden="true"/);
  const button = renderTopNav().match(/<button[^>]*data-action="toggle-mobile-navigation"[^>]*>/)[0];
  assert.match(button, /aria-label="Main navigation"/);
  assert.match(button, /aria-controls="sidebar"/);
  assert.match(button, /aria-expanded="false"/);
});

async function fixture() {
  const { setupMobileNavigation } = await import("../frontend/js/components/mobileNavigation.js");
  const events = {};
  const addEventListener = (name, handler) => { events[name] = handler; };
  const desktop = { matches: false, addEventListener };
  const page = {
    addEventListener,
    defaultView: {
      addEventListener,
      matchMedia(query) {
        assert.equal(query, "(min-width: 768px)");
        return desktop;
      },
    },
  };
  const main = {};
  const panel = {};
  const classes = new Set();
  const shell = {
    ownerDocument: page,
    querySelector: () => main,
    classList: {
      contains: name => classes.has(name),
      toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
    },
  };
  const link = { focus() { page.activeElement = this; } };
  const summary = { ...link, closest: () => null };
  const picker = { open: false, querySelector: () => summary, contains: target => target === summary };
  const sidebar = {
    contains: target => target === summary || target === link,
    querySelector(selector) {
      if (selector === ".sidebar-links a") return link;
      if (selector === ".sidebar-db-picker[open]" && picker.open) return picker;
      return null;
    },
  };
  const toggle = {
    ...link,
    closest: selector => selector === '[data-action="toggle-mobile-navigation"]' ? toggle : null,
    setAttribute(name, value) { this[name] = value; },
    querySelector: () => ({}),
  };
  const topNav = { querySelector: () => toggle };
  const navigation = setupMobileNavigation({ shell, sidebar, topNav, panel });
  const clickToggle = () => events.click({ target: toggle });
  return { navigation, page, desktop, events, clickToggle, toggle, picker, link, summary, main, panel };
}

test("Escape dismisses the picker before the navigation and restores focus at each step", async () => {
  const { navigation, page, clickToggle, toggle, picker, link, summary, main, panel } = await fixture();
  clickToggle();
  assert.equal(page.activeElement, link);
  assert.equal(toggle["aria-expanded"], "true");
  assert.ok(main.inert && panel.inert);
  picker.open = true;
  assert.equal(navigation.handleEscape(), true);
  assert.equal(picker.open, false);
  assert.equal(page.activeElement, summary);
  assert.ok(navigation.isOpen());
  assert.equal(navigation.handleEscape(), true);
  assert.equal(page.activeElement, toggle);
  assert.equal(toggle["aria-expanded"], "false");
  assert.ok(!main.inert && !panel.inert);
  assert.equal(navigation.handleEscape(), false);
});

test("clicks inside the picker keep navigation open and a backdrop click closes both", async () => {
  const { navigation, page, events, clickToggle, toggle, picker, summary } = await fixture();
  clickToggle();
  events.click({ target: summary });
  assert.ok(navigation.isOpen());
  picker.open = true;
  events.click({ target: { closest: () => null } });
  assert.equal(picker.open, false);
  assert.equal(navigation.isOpen(), false);
  assert.equal(page.activeElement, toggle);
});

test("hash changes and switching to desktop close navigation without focusing a hidden toggle", async () => {
  const { navigation, page, desktop, events, clickToggle, picker, link, main, panel } = await fixture();
  clickToggle();
  events.hashchange();
  assert.equal(navigation.isOpen(), false);
  clickToggle();
  picker.open = true;
  desktop.matches = true;
  events.change();
  assert.equal(navigation.isOpen(), false);
  assert.equal(picker.open, false);
  assert.equal(page.activeElement, link);
  assert.ok(!main.inert && !panel.inert);
});
