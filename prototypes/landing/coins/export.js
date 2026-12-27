import { deflateSync } from 'node:zlib';
import './scene.js';

function uint(value) {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(value);
  return data;
}

function chunk(type, bytes) {
  const payload = Buffer.concat([Buffer.from(type), bytes]);
  return Buffer.concat([uint(bytes.length), payload, uint(Bun.hash.crc32(payload))]);
}

function engraving() {
  const size = 512;
  const data = Buffer.alloc((size + 1) * size);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const x = ((col + 0.5) * 2) / size - 1,
        y = 1 - ((row + 0.5) * 2) / size;
      const radius = Math.hypot(x, y);
      if (radius > 0.83) continue;
      const angle = Math.atan2(y, x);
      const t = Math.min(1, Math.max(0, (radius - 0.22) / 0.58));
      const phase = radius * 310 + 4.2 * Math.sin(angle * 18 + radius * 6) * t * t * (3 - 2 * t);
      const v =
        208 +
        25 * Math.cos(phase) +
        7 * Math.cos(phase * 1.98) +
        8 * Math.sin(angle * 26 + radius * 16);
      data[row * (size + 1) + col + 1] = Math.round(v / 4) * 4;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.concat([uint(size), uint(size), Buffer.from([8, 0, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const finishes = [
  ['Guilloché', 0.91, 0.36],
  ['Polished rim', 1, 0.19],
  ['Shirred border', 0.91, 0.26],
  ['Currency mark', 1, 0.23],
  ['Relief bevel', 0.68, 0.2],
  ['Reeded edge', 0.72, 0.29],
];
const texture = engraving();

function model(name, index, tint) {
  const { vertices, triangles } = globalThis.createMint.geometry(index);
  const bufferViews = [],
    accessors = [],
    bin = [];
  let byteLength = 0;
  function append(data, target) {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const entry =
      bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, target }) - 1;
    const padding = -bytes.length & 3;
    bin.push(bytes, Buffer.alloc(padding));
    byteLength += bytes.length + padding;
    return entry;
  }
  function attribute(data, type, dimensions) {
    return (
      accessors.push({
        bufferView: append(data, type === 'SCALAR' ? 34963 : 34962),
        componentType: type === 'SCALAR' ? 5123 : 5126,
        type,
        count: data.length / dimensions,
      }) - 1
    );
  }

  const groups = finishes.map(() => ({ positions: [], normals: [], uv: [], indices: [] }));
  const remap = [];
  for (let i = 0; i < vertices.length; i += 7) {
    const [x, y, z, nx, ny, nz, kind] = vertices.slice(i, i + 7);
    const group = groups[kind];
    remap.push(group.positions.length / 3);
    group.positions.push(x, y, z);
    group.normals.push(nx, ny, nz);
    if (!kind) group.uv.push(0.5 + 0.5 * x * Math.sign(z), 0.5 - 0.5 * y);
  }
  for (const i of triangles) groups[vertices[i * 7 + 6]].indices.push(remap[i]);
  const primitives = groups.map(({ positions, normals, uv, indices }, material) => {
    const points = new Float32Array(positions);
    const POSITION = attribute(points, 'VEC3', 3);
    const NORMAL = attribute(new Float32Array(normals), 'VEC3', 3);
    const TEXCOORD_0 = material === 0 ? attribute(new Float32Array(uv), 'VEC2', 2) : undefined;
    const axes = [0, 1, 2].map((axis) => points.filter((_, i) => i % 3 === axis));
    accessors[POSITION].min = axes.map((values) => Math.min(...values));
    accessors[POSITION].max = axes.map((values) => Math.max(...values));
    return {
      attributes: { POSITION, NORMAL, TEXCOORD_0 },
      material,
      indices: attribute(new Uint16Array(indices), 'SCALAR', 1),
    };
  });
  const materials = finishes.map(([label, scale, roughnessFactor], i) => ({
    name: label,
    pbrMetallicRoughness: {
      baseColorFactor: [...tint.map((channel) => channel * scale), 1],
      baseColorTexture: i === 0 ? { index: 0 } : undefined,
      metallicFactor: 0.82,
      roughnessFactor,
    },
  }));
  const root = {
    asset: { version: '2.0', generator: 'Pasillo Mint' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives }],
    materials,
    textures: [{ source: 0 }],
    images: [{ mimeType: 'image/png', bufferView: append(texture) }],
    buffers: [{ byteLength }],
    bufferViews,
    accessors,
  };
  const json = Buffer.from(JSON.stringify(root));
  const jsonSize = (json.length + 3) & ~3;
  const size = 28 + jsonSize + byteLength;
  return Buffer.concat([
    Buffer.from(new Uint32Array([0x46546c67, 2, size, jsonSize, 0x4e4f534a]).buffer),
    json,
    Buffer.alloc(jsonSize - json.length, 32),
    Buffer.from(new Uint32Array([byteLength, 0x004e4942]).buffer),
    ...bin,
  ]);
}

for (const [index, [currency, tint]] of [
  ['EUR', [0.36, 0.86, 0.83]],
  ['USD', [0.76, 0.54, 0.98]],
].entries()) {
  await Bun.write(import.meta.dir + '/' + currency + '.glb', model(currency, index, tint));
}
