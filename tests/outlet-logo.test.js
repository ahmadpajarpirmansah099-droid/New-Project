'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const match = read('assets/js/app.js').match(/function renderDashboardGreeting\(\) \{[\s\S]*?\n\}/);
assert.ok(match, 'renderDashboardGreeting must exist in app.js');

// Stand-in for the greeting <h1>: setting textContent drops its child nodes, like the DOM does.
class Title {
  constructor() { this.nodes = []; this.text = 'Selamat datang.'; }
  get textContent() { return this.nodes.length ? '' : this.text; }
  set textContent(value) { this.replaceChildren(); this.text = value; }
  replaceChildren(...nodes) {
    this.nodes.forEach((node) => { node.isConnected = false; });
    nodes.forEach((node) => { node.isConnected = true; });
    this.nodes = nodes;
    this.text = '';
  }
}

function setup() {
  const title = new Title();
  const state = { context: null };
  const runtime = vm.createContext({
    $: (id) => (id === 'dashboardGreeting' ? title : null),
    document: { createElement: (tag) => ({ tagName: tag.toUpperCase(), isConnected: false }) },
    window: { AppAuth: { getContext: () => state.context } }
  });
  vm.runInContext(match[0], runtime);
  const render = (workspaceName) => {
    state.context = { workspaceName };
    vm.runInContext('renderDashboardGreeting()', runtime);
    return title;
  };
  return { title, render };
}

test('each outlet shows its own logo, and the file ships with the app', () => {
  const { render } = setup();
  for (const [outlet, file] of [['Lazy Jennie', 'lazy-jennie'], ['MANNAKA', 'mannaka'], ['Rumah Sejoli Purnawarman', 'rumah-sejoli']]) {
    const [logo] = render(outlet).nodes;
    assert.equal(logo.tagName, 'IMG');
    assert.equal(logo.src, 'assets/images/outlets/' + file + '.png');
    assert.equal(logo.alt, outlet);
    assert.ok(fs.existsSync(path.join(root, logo.src)), logo.src + ' must exist');
  }
});

test('an outlet without a logo keeps "Selamat datang."', () => {
  const { render } = setup();
  render('Lazy Jennie');
  const title = render('Outlet Baru');
  assert.equal(title.nodes.length, 0);
  assert.equal(title.textContent, 'Selamat datang.');
  assert.equal(render(undefined).textContent, 'Selamat datang.');
});

test('a logo that fails to load falls back to the text, but a late error from the previous outlet does not', () => {
  const { title, render } = setup();
  const [previous] = render('Mannaka').nodes;
  const [current] = render('Lazy Jennie').nodes;
  previous.onerror();
  assert.equal(title.nodes[0], current);
  current.onerror();
  assert.equal(title.textContent, 'Selamat datang.');
});

test('the greeting starts as text and is refreshed on every login and outlet switch', () => {
  assert.match(read('index.html'), /<h1 id="dashboardGreeting">Selamat datang\.<\/h1>/);
  assert.match(read('assets/js/app-startup.js'), /applyRoleNavigation\(\);\s*renderDashboardGreeting\(\);/);
});
