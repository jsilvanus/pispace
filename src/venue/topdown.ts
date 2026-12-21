import type { DetectionArea, Point2D, Point3D, SpatialScene, VenueModel } from '../types.js';
import { findZoneAtPoint, getZoneById } from './model.js';

/** Length of a camera view cone on the plan when the optical axis hits no floor point. */
export const DEFAULT_CONE_RANGE_M = 12;

export interface ConeInput {
  origin: Point2D;
  /** Direction in plan coordinates (need not be unit length). */
  dir: Point2D;
  hfovDeg: number;
  range: number;
}

/**
 * Plan-view view cone of a camera: apex at the camera, two edges at +/- half the horizontal
 * field of view, arc at the far end. Returns the polygon in venue metres.
 */
export function viewCone({ origin, dir, hfovDeg, range }: ConeInput): Point2D[] {
  const len = Math.hypot(dir.x, dir.y) || 1;
  const ux = dir.x / len;
  const uy = dir.y / len;
  const half = (Math.min(Math.max(hfovDeg, 1), 170) * Math.PI) / 360;
  const steps = Math.max(2, Math.ceil((2 * half) / (Math.PI / 90)));
  const pts: Point2D[] = [origin];
  for (let i = 0; i <= steps; i++) {
    const a = -half + (2 * half * i) / steps;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const rx = ux * cos - uy * sin;
    const ry = ux * sin + uy * cos;
    pts.push({ x: origin.x + rx * range, y: origin.y + ry * range });
  }
  return pts;
}

/**
 * Plan direction of a camera. Uses the live optical axis when the scene has one, else the
 * mount's base pan (0 = +Y towards the altar, clockwise, 90 = +X).
 */
export function cameraPlanView(
  venue: VenueModel,
  scene: SpatialScene | undefined,
  cameraId: string,
): { origin: Point2D; dir: Point2D; hfovDeg: number; range: number } | null {
  const state = scene?.cameras[cameraId];
  const mount = state?.mount ?? venue.cameras[cameraId];
  if (!mount) return null;
  const origin = { x: mount.position.x, y: mount.position.y };
  const frustum = state?.frustum;
  if (frustum) {
    const hit = frustum.targetIntersection;
    const dist = hit ? Math.hypot(hit.x - mount.position.x, hit.y - mount.position.y) : DEFAULT_CONE_RANGE_M;
    return {
      origin,
      dir: { x: frustum.opticalAxis.x, y: frustum.opticalAxis.y },
      hfovDeg: frustum.hfovDeg,
      range: Math.min(Math.max(dist, 3), 30),
    };
  }
  const panRad = (mount.baseOrientation.pan * Math.PI) / 180;
  return {
    origin,
    dir: { x: Math.sin(panRad), y: Math.cos(panRad) },
    hfovDeg: 60,
    range: DEFAULT_CONE_RANGE_M,
  };
}

/** Checks and normalises the body of PUT /api/v1/venue/detection-areas. Throws on bad input. */
export function validateDetectionAreas(raw: unknown): DetectionArea[] {
  if (!Array.isArray(raw)) throw new Error('areas must be an array');
  const ids = new Set<string>();
  return raw.map((item: unknown, i: number): DetectionArea => {
    if (!item || typeof item !== 'object') throw new Error(`areas[${i}] must be an object`);
    const a = item as Record<string, unknown>;
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    if (!id) throw new Error(`areas[${i}].id is required`);
    if (ids.has(id)) throw new Error(`Duplicate area id "${id}"`);
    ids.add(id);
    const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim() : id;
    if (!Array.isArray(a.polygon) || a.polygon.length < 3) {
      throw new Error(`area "${id}" needs a polygon of at least 3 points`);
    }
    const polygon: Point2D[] = a.polygon.map((p: unknown, j: number) => {
      const q = (p ?? {}) as Record<string, unknown>;
      if (typeof q.x !== 'number' || typeof q.y !== 'number' || !Number.isFinite(q.x) || !Number.isFinite(q.y)) {
        throw new Error(`area "${id}" point ${j} needs numeric x and y`);
      }
      return { x: q.x, y: q.y };
    });
    const out: DetectionArea = { id, name, polygon };
    if (typeof a.purpose === 'string') out.purpose = a.purpose;
    if (typeof a.color === 'string') out.color = a.color;
    return out;
  });
}

export interface PrivacyFocusTarget {
  cameraId: string;
  zoneId: string;
  /** 'aim-point': the camera's optical axis hits the zone; 'zone-centroid': it does not. */
  basis: 'aim-point' | 'zone-centroid';
  /** Distance camera to the focus point, metres (3D). */
  focusDistanceM: number;
  /** Nearest and farthest zone vertex from the camera, metres. */
  nearM: number;
  farM: number;
  focusPoint: Point3D;
}

const dist3 = (a: Point3D, b: Point3D): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Focus distance for a privacy blur on one camera. Combines the camera pose (FreeD via the live
 * scene, else the mount) with the congregation zone geometry. Returns null when the camera or zone
 * is unknown. Distances are geometric; mapping a distance to a lens focus value is calibration
 * (picam, per camera and preset).
 */
export function privacyFocusTarget(
  venue: VenueModel,
  scene: SpatialScene | undefined,
  cameraId: string,
  zoneId: string,
): PrivacyFocusTarget | null {
  const zone = getZoneById(venue, zoneId);
  const mount = scene?.cameras[cameraId]?.mount ?? venue.cameras[cameraId];
  if (!zone || !mount || zone.polygon.length === 0) return null;
  const cam: Point3D = mount.position;
  const floorZ = zone.floorHeight;

  const verts = zone.polygon.map((p) => ({ x: p.x, y: p.y, z: floorZ }));
  const dists = verts.map((v) => dist3(cam, v));
  const nearM = Math.min(...dists);
  const farM = Math.max(...dists);

  const aim = scene?.cameras[cameraId]?.frustum?.targetIntersection ?? null;
  if (aim && findZoneAtPoint(venue, aim)?.id === zoneId) {
    return {
      cameraId, zoneId, basis: 'aim-point',
      focusDistanceM: dist3(cam, aim), nearM, farM, focusPoint: aim,
    };
  }
  const cx = zone.polygon.reduce((s, p) => s + p.x, 0) / zone.polygon.length;
  const cy = zone.polygon.reduce((s, p) => s + p.y, 0) / zone.polygon.length;
  const centre: Point3D = { x: cx, y: cy, z: floorZ };
  return {
    cameraId, zoneId, basis: 'zone-centroid',
    focusDistanceM: dist3(cam, centre), nearM, farM, focusPoint: centre,
  };
}
