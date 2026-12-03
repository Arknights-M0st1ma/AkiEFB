import test from 'node:test';
import assert from 'node:assert/strict';
import { routeProgress } from '../public/route-progress.js';
const points=[{lat:0,lon:0},{lat:0,lon:10},{lat:0,lon:20}];
test('PTS moves continuously between route fixes and clamps at the route ends',()=>{
  const at=lon=>routeProgress(points,{latitude:0,longitude:lon});
  assert.equal(at(-2),0);
  assert.ok(Math.abs(at(2.5)-.25)<1e-8);
  assert.ok(Math.abs(at(7.5)-.75)<1e-8);
  assert.ok(Math.abs(at(15)-1.5)<1e-8);
  assert.equal(at(22),2);
});
test('PTS projects off-route aircraft and crosses the antimeridian on the short arc',()=>{
  assert.ok(Math.abs(routeProgress(points,{latitude:2,longitude:5})-.5)<1e-8);
  assert.ok(Math.abs(routeProgress([{lat:0,lon:170},{lat:0,lon:190}],{latitude:0,longitude:-180})-.5)<1e-8);
  assert.equal(routeProgress([],{latitude:0,longitude:0}),null);
  assert.equal(routeProgress(points,null),null);
});
