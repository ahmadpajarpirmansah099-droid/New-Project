'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const guide = fs.readFileSync(path.join(root, 'assets/user-guide.html'), 'utf8');

// Top-level MP4 box types, in file order.
function boxTypes(buf) {
  const types = [];
  for (let at = 0; at + 8 <= buf.length;) {
    let size = buf.readUInt32BE(at);
    if (size === 1) size = Number(buf.readBigUInt64BE(at + 8));
    else if (size === 0) size = buf.length - at;
    assert.ok(size >= 8, 'broken MP4 box at byte ' + at);
    types.push(buf.toString('latin1', at + 4, at + 8));
    at += size;
  }
  return types;
}

test('guide clips exist, stay small and are plain MP4 files a phone can seek in', () => {
  const videos = [...guide.matchAll(/<video [^>]*>/g)].map((m) => m[0]);
  assert.ok(videos.length > 0);
  for (const tag of videos) {
    const src = tag.match(/src="([^"]+)"/)[1];
    // Nothing downloads until play is pressed: six clips at once would cost ~20 MB of mobile data.
    assert.match(tag, /preload="none"/, src + ' must not preload');
    const file = path.join(root, 'assets', src);
    assert.ok(fs.existsSync(file), src + ' is missing');
    const buf = fs.readFileSync(file);
    assert.ok(buf.length < 8 * 1048576, src + ' is over 8 MB');
    const types = boxTypes(buf);
    // Chrome records fragmented MP4 with no length in the header: the player shows no duration and cannot seek.
    assert.ok(!types.includes('moof'), src + ' is a raw recording; convert it with demo-film/faststart.mjs');
    assert.ok(types.includes('moov') && types.indexOf('moov') < types.indexOf('mdat'), src + ': moov must come before mdat');
  }
});
