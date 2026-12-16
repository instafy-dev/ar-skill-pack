import { check, measure } from './glb.mjs';

// Distances are in millimetres. This is a numerical tolerance, not an
// estimate of physical accuracy. Never interpret hit pairs as solid spans.
const epsilon = 0.0001;

function sample(value) {
  const pair = value.split(',');
  check(pair.length === 2 && pair.every(s => /^-?\d+(?:\.\d+)?$/.test(s) && Math.abs(Number(s)) <= 1e6),
    'Expected two decimal coordinates in mm, each within ±1000000.');
  return { atMm: pair.map(Number), hits: [], uncertain: false };
}

function summarize({ atMm, hits, uncertain }) {
  const hitsMm = [];
  let previous;
  for (const hit of hits.sort((a,b) => a.z - b.z)) {
    if (previous && hit.z - previous.z <= epsilon) {
      // Adjacent triangles can meet at a seam. Coincident interiors and
      // changes of facing can also indicate overlapping or tangent surfaces.
      if (!previous.edge || !hit.edge || previous.sign !== hit.sign) uncertain = true;
      previous.shared = true;
      continue;
    }
    if (previous?.sign === hit.sign || (previous?.edge && !previous.shared)) uncertain = true;
    hitsMm.push(Number(hit.z.toFixed(5)));
    previous = hit;
  }
  if (previous?.edge && !previous.shared) uncertain = true;
  return { atMm, hitsMm, uncertain: uncertain || hitsMm.length % 2 !== 0 };
}

export function probe(model, axis, points) {
  check(['x', 'y', 'z'].includes(axis) && points.length >= 1 && points.length <= 8,
    'Choose --axis x, y or z and one to eight --at-mm pairs.');
  const d = 'xyz'.indexOf(axis);
  const [u,v] = [0,1,2].filter(i => i !== d);
  const samples = points.map(sample);
  const { min, max } = measure(model, triangle => {
    // Project the world-space triangle onto the two fixed axes. Interpolate
    // the third coordinate from barycentric weights, accepting either winding.
    const x = triangle[u]*1000, y = triangle[v]*1000;
    const bx = triangle[u+3]*1000, by = triangle[v+3]*1000;
    const cx = triangle[u+6]*1000, cy = triangle[v+6]*1000;
    const minX = Math.min(x,bx,cx)-epsilon, maxX = Math.max(x,bx,cx)+epsilon;
    const minY = Math.min(y,by,cy)-epsilon, maxY = Math.max(y,by,cy)+epsilon;
    const area = (bx-x)*(cy-y) - (by-y)*(cx-x);
    const tolerance = epsilon * Math.max(maxX-minX, maxY-minY);
    for (const line of samples) {
      const [px,py] = line.atMm;
      if (px < minX || px > maxX || py < minY || py > maxY) continue;
      const b = (px-x)*(cy-y) - (py-y)*(cx-x);
      const c = (bx-x)*(py-y) - (by-y)*(px-x);
      const a = area - b - c;
      const outside = area < 0 ? Math.max(a,b,c) : -Math.min(a,b,c);
      if (outside > tolerance) continue;
      if (Math.abs(area) <= tolerance || outside > 0) {
        line.uncertain = true;
        continue;
      }
      const z = (a*triangle[d] + b*triangle[d+3] + c*triangle[d+6])*1000 / area;
      check(line.hits.length < 512, 'Too many intersections along this line. Choose a different location.');
      line.hits.push({ z, edge: outside >= -tolerance, sign: Math.sign(area) });
    }
  });
  check([...min, ...max].every(v => Math.abs(v) <= 1000), 'Model bounds must be within ±1000000 mm.');
  return { axis, fixedAxes: ['xyz'[u], 'xyz'[v]], toleranceMm: epsilon, samples: samples.map(summarize) };
}
