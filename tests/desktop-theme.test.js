'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('app and embedded guide stay in light mode regardless of device theme', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const css = fs.readFileSync('assets/css/style.css', 'utf8');
  const guide = fs.readFileSync('assets/js/user-guide.js', 'utf8');
  assert.doesNotMatch(html, /desktop-theme\.js|desktopThemeToggle|Mode tampilan/);
  assert.doesNotMatch(css, /data-desktop-theme|desktop-theme-setting/);
  assert.doesNotMatch(guide, /guideDark|user-guide-dark\.css/);
  assert.equal(fs.existsSync('assets/js/desktop-theme.js'), false);
  assert.equal(fs.existsSync('assets/css/user-guide-dark.css'), false);
});
