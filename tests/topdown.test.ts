import test from 'node:test';
import assert from 'node:assert/strict';
import { privacyFocusTarget, validateDetectionAreas, viewCone, cameraPlanView } from '../src/venue/topdown.js';
import { renderVenueSvg } from '../src/venue/svg-map.js';
import type { SpatialScene, VenueModel } from '../src/types.js';

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

function venue(): VenueModel {
  return {
    name: 'Hall', description: '', dimensions: { widthMeters: 10, lengthMeters: 20, heightMeters: 8 },
    originDescription: 'altar', cameras: {
      cam1: { id: 'cam1', name: 'Cam 1', position: { x: 0, y: -10, z: 3 }, baseOrientation: { pan: 0, tilt: -10, roll: 0 } },
    },
    zones: [{ id: 'nave', name: 'Nave', floorHeight: 0, ceilingHeight: 8, polygon: square(-4, -12, 4, -2) }],
  };
}

test('view cone opens around the direction and reaches the range', () => {
  const cone = viewCone({ origin: { x: 0, y: 0 }, dir: { x: 0, y: 1 }, hfovDeg: 60, range: 10 });
  assert.deepEqual(cone[0], { x: 0, y: 0 });
  const far = cone.slice(1);
  for (const p of far) assert.ok(Math.abs(Math.hypot(p.x, p.y) - 10) < 1e-9);
  assert.ok(Math.abs(far[0]!.x) > 4 && far[0]!.y > 0, 'first edge is off-axis towards +Y');
  assert.ok(Math.abs(far[far.length - 1]!.x + far[0]!.x) < 1e-9, 'cone is symmetric');
});

test('base pan 90 points along +X (clockwise from +Y)', () => {
  const v = venue();
  v.cameras.cam1!.baseOrientation.pan = 90;
  const view = cameraPlanView(v, undefined, 'cam1');
  assert.ok(view);
  assert.ok(Math.abs(view.dir.x - 1) < 1e-9 && Math.abs(view.dir.y) < 1e-9);
});

test('detection areas validate and reject bad input', () => {
  const ok = validateDetectionAreas([{ id: 'lectern', name: 'Lectern', polygon: square(1, 0, 2, 1), purpose: 'speaker' }]);
  assert.equal(ok[0]!.id, 'lectern');
  assert.throws(() => validateDetectionAreas([{ id: 'a', polygon: [{ x: 0, y: 0 }] }]), /at least 3/);
  assert.throws(() => validateDetectionAreas([{ id: 'a', polygon: square(0, 0, 1, 1) }, { id: 'a', polygon: square(0, 0, 1, 1) }]), /Duplicate/);
  assert.throws(() => validateDetectionAreas({}), /array/);
});

test('privacy focus uses the aim point when the optical axis is in the zone', () => {
  const scene = {
    updatedAt: '', subjects: [], activeZones: [],
    cameras: { cam1: { id: 'cam1', mount: venue().cameras.cam1!, telemetry: null, isStreaming: true, onAir: true,
      frustum: { opticalAxis: { x: 0, y: 1, z: 0 }, targetIntersection: { x: 0, y: -5, z: 0 }, hfovDeg: 30, vfovDeg: 20, focalLengthMm: 40, activeZoneId: 'nave' } } },
  } as unknown as SpatialScene;
  const t = privacyFocusTarget(venue(), scene, 'cam1', 'nave');
  assert.ok(t);
  assert.equal(t.basis, 'aim-point');
  assert.ok(Math.abs(t.focusDistanceM - Math.hypot(5, 3 - 0)) < 1e-9);
  assert.ok(t.nearM < t.focusDistanceM && t.focusDistanceM < t.farM);
});

test('privacy focus falls back to the zone centroid without an aim point', () => {
  const t = privacyFocusTarget(venue(), undefined, 'cam1', 'nave');
  assert.ok(t);
  assert.equal(t.basis, 'zone-centroid');
  assert.ok(Math.abs(t.focusPoint.y + 7) < 1e-9);
  assert.equal(privacyFocusTarget(venue(), undefined, 'nope', 'nave'), null);
});

test('top-down svg draws cones, people and areas', () => {
  const v = venue();
  v.detectionAreas = validateDetectionAreas([{ id: 'candle', name: 'Candle <lighter>', polygon: square(-1, 2, 0, 3) }]);
  const scene = {
    updatedAt: '', activeZones: [], cameras: {},
    subjects: [{ trackId: 1, sourceCameraId: 'cam1', position: { x: 0, y: -4, z: 0 }, headHeight: 1.7, zoneId: 'nave', zoneName: 'Nave', confidence: 0.9, label: 'Person 1', lastSeenAt: '' }],
  } as unknown as SpatialScene;
  const svg = renderVenueSvg(v, { scene, areas: v.detectionAreas });
  assert.match(svg, /cam1 view/);
  assert.match(svg, /<title>Person 1 - Nave<\/title>/);
  assert.match(svg, /Candle &lt;lighter&gt;/);
});

test('svg root carries the frame so a click can be mapped back to venue metres', () => {
  const svg = renderVenueSvg(venue(), { scale: 20 });
  const m = svg.match(/data-min-x="([-\d.]+)" data-min-y="([-\d.]+)" data-scale="(\d+)"/);
  assert.ok(m);
  assert.equal(Number(m[3]), 20);
});
