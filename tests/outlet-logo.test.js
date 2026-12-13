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
const auth = read('assets/js/auth.js');
const authHelpers = auth.slice(auth.indexOf('  function outletLogoSrc('), auth.indexOf('  function renderScopeMenu('));
assert.ok(authHelpers.includes('function outletLabel('), 'outlet logo helpers must exist in auth.js');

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
  vm.runInContext(authHelpers + match[0], runtime);
  runtime.window.AppAuth.outletLogoSrc = runtime.outletLogoSrc;
  const render = (workspaceName) => {
    state.context = { workspaceName };
    vm.runInContext('renderDashboardGreeting()', runtime);
    return title;
  };
  return { title, render };
}

// The outlet picker's label, built by auth.js with stand-in DOM nodes.
function pickerLabel(name) {
  const runtime = vm.createContext({
    document: { createElement: (tag) => ({ tagName: tag.toUpperCase(), replaceWith(node) { this.replacedBy = node; } }) }
  });
  vm.runInContext(authHelpers, runtime);
  return runtime.outletLabel(name);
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

test('the outlet picker shows the logo with the name as alt text, and the name if the logo fails', () => {
  const logo = pickerLabel('Rumah Sejoli');
  assert.equal(logo.tagName, 'IMG');
  assert.equal(logo.className, 'scope-outlet-logo');
  assert.equal(logo.src, 'assets/images/outlets/rumah-sejoli.png');
  assert.equal(logo.alt, 'Rumah Sejoli');
  logo.onerror();
  assert.equal(logo.replacedBy.tagName, 'SPAN');
  assert.equal(logo.replacedBy.textContent, 'Rumah Sejoli');
});

test('the outlet picker keeps the name for an outlet without a logo', () => {
  const label = pickerLabel('Outlet Baru');
  assert.equal(label.tagName, 'SPAN');
  assert.equal(label.textContent, 'Outlet Baru');
});

test('outlet rows and the chosen outlet use the logo label, divisions stay text', () => {
  assert.match(auth, /option\.append\(type==='outlet'\?outletLabel\(item\.name\):label,check\)/);
  assert.match(auth, /\$\('workspaceOutletValue'\)\.replaceChildren\(outletLabel\(/);
  assert.match(auth, /\$\('workspaceDivisionValue'\)\.textContent=/);
});
