import test from 'node:test';
import assert from 'node:assert/strict';
import { paintTraffic, trafficKey, trafficLabels, trafficTagAt, trafficTargets } from '../public/traffic-display.js';
import { boxIntersectsSegment } from '../public/chart-symbology.js';

const view = { width: 1024, height: 680, project: (lon, lat) => [lon, lat], zoom: 8 };
const pilot = { cid: 1, callsign: 'ANA218', aircraft: 'B77W', altitude: 35000, groundspeed: 450,
  heading: 120, lon: 512, lat: 340, departure: 'RJTT', arrival: 'RJOO' };
const widthOf = text => text.length * 6;

test('enroute labels stay callsign-only even on selection or with airport detail enabled', () => {
  const at = (zoom, extra = {}) => trafficTargets([pilot], { ...view, detailed: true, zoom, ...extra })[0];
  assert.equal(at(4).label, undefined);
  const selected = at(4, { selected: trafficKey(pilot) });
  assert.equal(selected.selected, true);
  assert.deepEqual(selected.label, { primary: pilot.callsign, details: [], fontSize: 10 });
  assert.equal(selected.pilot.aircraft, 'B77W');
  assert.equal(selected.pilot.altitude, 35000);
  assert.deepEqual(at(5).label, { primary: pilot.callsign, details: [], fontSize: 9 });
  assert.equal(at(5).label.fontSize, at(7).label.fontSize);
  assert.ok(at(7).label.fontSize < at(10).label.fontSize);
  assert.deepEqual(at(10).label, selected.label);
  assert.deepEqual(at(10, { detailed: false }).label, selected.label);
});

test('smaller callsigns keep the airport type size and enroute tags reserve a single row', () => {
  for (const surface of [false, true]) {
    for (const zoom of surface ? [13, 14, 15, 16, 20] : [4, 5, 7, 9, 11]) {
      for (const selected of [null, trafficKey(pilot)]) {
        const options = { ...view, zoom, surface, selected, detailed: true };
        const targets = trafficTargets([pilot], options);
        if (!selected && zoom === (surface ? 13 : 4)) {
          assert.equal(targets[0].label, undefined);
          continue;
        }
        const [{ size }] = trafficLabels(targets, widthOf, options);
        const px = selected || zoom >= (surface ? 16 : 9) ? 10 : 9;
        assert.equal(size.nameFont, '500 ' + px + 'px "EFB Sans", sans-serif');
        if (surface) assert.equal(size.dataFont, '500 ' + px + 'px "EFB Mono", monospace');
        else assert.equal(size.height, px + 6);
      }
    }
  }
});

test('airport view prioritizes taxiing aircraft and reveals parked tags on zoom or tap', () => {
  const parked = { ...pilot, groundspeed: 0, altitude: 8 };
  const taxi = { ...parked, cid: 2, callsign: 'JAL44', groundspeed: 15, lon: 540 };
  assert.deepEqual(trafficTargets([parked, taxi], view), []);
  const at = (zoom, selected) => trafficTargets([parked, taxi], { ...view, surface: true, zoom, selected });
  const [moving, waiting] = at(14);
  assert.equal(moving.pilot, taxi);
  assert.equal(moving.label.altitude, null);
  assert.deepEqual(moving.label.details, []);
  assert.equal(waiting.label, undefined);
  assert.equal(at(12, trafficKey(parked))[0].label.primary, parked.callsign);
  const [near] = trafficTargets([parked], { ...view, surface: true, zoom: 17 });
  assert.equal(near.label.aircraft, 'B77W');
  assert.ok(near.label.fontSize > moving.label.fontSize);
  const overhead = { ...taxi, altitude: 2100 };
  const [airborne] = trafficTargets([overhead], { ...view, surface: true, groundElevationFt: 25, zoom: 16 });
  assert.equal(airborne.label.altitude, '2100ft');
  const roll = { ...taxi, onGround: true, groundspeed: 120 };
  assert.deepEqual(trafficTargets([roll], { ...view, detailed: true, selected: trafficKey(roll) }), []);
});

test('dense traffic keeps every target, protects other labels, ownship and route, and has stable priority', () => {
  // Place half the traffic near a hub and scatter the rest across the viewport.
  const pilots = Array.from({ length: 261 }, (_, i) => ({
    ...pilot, cid: i, callsign: 'ABC' + i,
    lon: i % 2 ? 32 + i * 179 % 960 : 300 + i * 137 % 210,
    lat: i % 2 ? 25 + i * 223 % 630 : 290 + i * 61 % 135,
  }));
  const own = { x: 512, y: 340, radius: 21, altitudeFt: 32000 };
  const corridor = [[0, 150, 1024, 540]];
  const obstacles = [{ x0: 25, x1: 240, y0: 47, y1: 205 }];
  const opts = { ...view, own, corridor, obstacles };
  const targets = trafficTargets(pilots, opts);
  assert.equal(targets.length, pilots.length);
  const names = items => items.filter(t => t.label).map(t => t.key);
  assert.deepEqual(names(targets), names(trafficTargets([...pilots].reverse(), opts)));
  assert.ok(names(targets).length < 50);
  assert.ok(names(targets).length > names(trafficTargets(pilots, { ...opts, zoom: 5 })).length);
  const tags = trafficLabels(targets, widthOf, opts);
  assert.ok(tags.length > 0);
  const blocked = [...obstacles, ...[...targets, own].map(({ x, y, radius }) =>
    ({ x0: x - radius, x1: x + radius, y0: y - radius, y1: y + radius }))];
  for (const { box } of tags) {
    assert.ok(!boxIntersectsSegment(box, corridor[0]));
    assert.ok(!blocked.some(b => b.x0 < box.x1 && b.x1 > box.x0 && b.y0 < box.y1 && b.y1 > box.y0));
    blocked.push(box);
  }
});

test('painted tags show one enroute row and retain two ground or three airborne rows on Airport Map', t => {
  const original = globalThis.Path2D;
  globalThis.Path2D = class { constructor(path) { this.path = path; } };
  t.after(() => { if (original) globalThis.Path2D = original; else delete globalThis.Path2D; });
  const words = [], arrows = [], rotations = [];
  const ctx = new Proxy({
    measureText: text => ({ width: widthOf(text) }),
    fill: shape => { if (shape) arrows.push(shape.path); },
    rotate: angle => rotations.push(angle),
    fillText(text, x, y) { words.push({ text, x, y, align: this.textAlign, font: this.font }); },
  }, { get: (o, key) => o[key] ?? (() => {}) });
  const pilots = [pilot, { ...pilot, lon: 180, cid: 3, callsign: 'UAL1', aircraft: '' }];
  const enroute = trafficTargets(pilots, { ...view, selected: trafficKey(pilot), detailed: true });
  paintTraffic(ctx, enroute, view, {});
  assert.deepEqual(arrows, Array(2).fill('M0-7.5L5.6 5.8L0 2.6L-5.6 5.8Z'));
  assert.ok(rotations.every(angle => Math.abs(angle - 2 * Math.PI / 3) < 1e-6));
  assert.deepEqual(words.map(w => w.text), ['ANA218', 'UAL1']);
  assert.equal(trafficTagAt(enroute, words[0].x, words[0].y)?.pilot, pilot);
  assert.equal(trafficTagAt(enroute, words[0].x, words[0].y + 12), undefined);

  words.length = 0;
  const airport = { ...view, surface: true, zoom: 15 };
  const targets = trafficTargets(pilots, airport);
  paintTraffic(ctx, targets, airport, {});
  const [name, type, alt] = words;
  assert.deepEqual(words.map(w => w.text), ['ANA218', 'B77W', 'FL350', 'UAL1', '—', 'FL350']);
  assert.ok(name.x === type.x && type.x === alt.x && name.y < type.y && type.y < alt.y);
  assert.ok(words.every(w => w.align === 'center'));
  assert.match(name.font, /9px/);
  assert.match(type.font, /9px/);
  assert.equal(alt.font, type.font);
  assert.equal(trafficTagAt(targets, type.x, type.y)?.pilot, pilot);
  assert.equal(trafficTagAt(targets, 0, 0), undefined);

  words.length = 0;
  paintTraffic(ctx, trafficTargets([{ ...pilot, transponder: '2100' }], { ...airport, detailed: true }), airport, {});
  assert.equal(new Set(words.map(w => w.y)).size, 3);
  assert.deepEqual(words.slice(0, 3).map(w => w.text), ['ANA218', 'B77W', 'FL350']);
  for (let i = 0; i < 3; i++) {
    assert.equal(words[i].y, words[i + 3].y);
    assert.ok(words[i].x < words[i + 3].x);
    assert.equal(words[i].align, 'center');
    assert.equal(words[i + 3].align, 'left');
  }

  for (const detailed of [false, true]) {
    const surface = { ...view, zoom: 17, surface: true, detailed };
    const taxi = { ...pilot, altitude: 80, groundspeed: 16, transponder: '2100' };
    const onGround = trafficTargets([taxi], surface);
    words.length = 0;
    paintTraffic(ctx, onGround, surface, {});
    assert.deepEqual(words.filter(w => w.align === 'center').map(w => w.text), ['ANA218', 'B77W']);
    assert.equal(new Set(words.map(w => w.y)).size, 2);
    assert.ok(words.every(w => !w.text.includes('80ft')));
    assert.equal(onGround[0].box.bottom - onGround[0].box.top, 31);
  }
});
