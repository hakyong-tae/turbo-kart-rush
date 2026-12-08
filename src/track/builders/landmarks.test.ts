import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Centerline } from '../Centerline';
import { TerrainField } from '../TerrainField';
import { TrackFeatures } from '../features';
import type { BuildContext } from './context';
import { buildLandmarks } from './landmarks';
import { TRACKS } from '../tracks';

// CGQA-76: on Canyon Rally a mesa stood across the road. Mesas have no collision, so a kart
// drove straight through rock. Every vertex of every mesa must be clear of the walls.
const mesaTracks = TRACKS.filter((d) => d.theme === 'desert' || d.theme === 'volcano');

describe.each(mesaTracks.map((d) => [d.id, d] as const))('mesas on %s', (_id, def) => {
  it('stay off the road', () => {
    const cl = new Centerline(def);
    const field = new TerrainField(def, cl);
    const ctx: BuildContext = {
      def,
      cl,
      field,
      rng: () => 0.5,
      disposables: [],
      updaters: [],
      timeUniform: { value: 0 },
      features: new TrackFeatures(def, cl),
      movers: [],
    };
    const group = buildLandmarks(ctx);
    const mesas = group.getObjectByName('mesas') as THREE.Mesh;
    expect(mesas).toBeTruthy();
    mesas.updateMatrixWorld(true);
    const pos = mesas.geometry.getAttribute('position') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    let closest = Infinity;
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(mesas.matrixWorld);
      closest = Math.min(closest, field.distanceToTrack(v.x, v.z));
    }
    expect(closest).toBeGreaterThan(cl.maxWallHalfWidth + 2);
  });
});
