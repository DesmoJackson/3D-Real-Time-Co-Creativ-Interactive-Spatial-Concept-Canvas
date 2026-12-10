import { SpatialLayoutMode, SpatialNode, Vec3 } from '../types';

const CLUSTER_PALETTE = [
  '#38BDF8', // Ice Cyan
  '#F59E0B', // Warm Amber
  '#34D399', // Emerald Mint
  '#FB7185', // Editorial Coral
  '#A78BFA', // Soft Violet
  '#FBBF24', // Ochre Gold
  '#2DD4BF', // Teal
];

export function pickClusterColor(clusterName: string): string {
  const clean = (clusterName || 'Kern').trim().toLowerCase();
  let h = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    h ^= clean.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return CLUSTER_PALETTE[Math.abs(h) % CLUSTER_PALETTE.length];
}

/**
 * Deterministic 3D spatial relaxation so no two cards intersect while respecting each card's scale.
 */
export function relax3DPositions(
  nodes: SpatialNode[],
  rawPositions: Record<string, Vec3>,
  pinnedIds?: Set<string>
): Record<string, Vec3> {
  const working = nodes.map((n) => {
    const p = rawPositions[n.id] || n.pos3D;
    return {
      id: n.id,
      x: p.x,
      y: p.y,
      z: p.z,
      scale: n.scale || 1,
      pinned: pinnedIds?.has(n.id) ?? false,
    };
  });

  const iterations = 26;
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < working.length; i++) {
      for (let j = i + 1; j < working.length; j++) {
        const a = working[i];
        const b = working[j];
        const minDist = 6.2 * (a.scale + b.scale) + 2.2;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dz = b.z - a.z;
        let dist = Math.hypot(dx, dy, dz);

        if (dist < 0.001) {
          dx = Math.cos(i * 1.9 + j * 2.7) * 0.6;
          dy = Math.sin(i * 1.4 - j * 2.1) * 0.6;
          dz = Math.cos(i * 2.3 + j * 0.8) * 0.6;
          dist = Math.hypot(dx, dy, dz) || 1;
        }

        if (dist < minDist) {
          const push = ((minDist - dist) / dist) * 0.45;
          const wa = a.pinned ? 0.08 : 0.5;
          const wb = b.pinned ? 0.08 : 0.5;
          const total = wa + wb || 1;
          a.x -= dx * push * (wa / total);
          a.y -= dy * push * (wa / total);
          a.z -= dz * push * (wa / total);
          b.x += dx * push * (wb / total);
          b.y += dy * push * (wb / total);
          b.z += dz * push * (wb / total);
        }
      }
    }
  }

  const out: Record<string, Vec3> = {};
  working.forEach((w) => {
    out[w.id] = {
      x: Number(w.x.toFixed(2)),
      y: Number(w.y.toFixed(2)),
      z: Number(w.z.toFixed(2)),
    };
  });
  return out;
}

/**
 * Computes a smart spawn position in 3D space for a newly created node
 * relative to its parent (or around the center if it's a root node).
 */
export function computeSpawnPosition(
  existingNodes: SpatialNode[],
  parentNode: SpatialNode | undefined,
  siblingIndex: number
): Vec3 {
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  if (parentNode) {
    const count = existingNodes.filter((n) => n.parentId === parentNode.id).length + siblingIndex;
    const radius = 14.5 + (count % 3) * 2.2;
    const theta = goldenAngle * (count + 1) + parentNode.pos3D.x * 0.17;
    const phi = ((count % 5) - 2) * 0.34;

    // Bias outward away from origin so mindmap expands naturally in 3D
    const outX = parentNode.pos3D.x;
    const outY = parentNode.pos3D.y;
    const outZ = parentNode.pos3D.z;
    const outLen = Math.hypot(outX, outY, outZ);
    const biasX = outLen > 1 ? (outX / outLen) * 5.5 : 0;
    const biasY = outLen > 1 ? (outY / outLen) * 3.0 : 0;
    const biasZ = outLen > 1 ? (outZ / outLen) * 5.5 : 0;

    return {
      x: parentNode.pos3D.x + Math.cos(theta) * Math.cos(phi) * radius + biasX,
      y: parentNode.pos3D.y + Math.sin(phi) * radius * 0.72 + biasY,
      z: parentNode.pos3D.z + Math.sin(theta) * Math.cos(phi) * radius + biasZ,
    };
  }

  if (existingNodes.length === 0 && siblingIndex === 0) {
    return { x: 0, y: 0, z: 0 };
  }

  const idx = existingNodes.length + siblingIndex;
  const r = 15 + Math.floor(idx / 6) * 10;
  const angle = goldenAngle * idx;
  const elev = Math.sin(idx * 1.1) * 6.5;
  return {
    x: Math.cos(angle) * r,
    y: elev,
    z: Math.sin(angle) * r,
  };
}

/**
 * Rearranges all nodes cleanly in 3D space according to a voice-requested topology.
 */
export function computeTopologyPositions(
  nodes: SpatialNode[],
  layout: SpatialLayoutMode,
  spread = 1.0
): Record<string, Vec3> {
  if (nodes.length === 0) return {};
  const raw: Record<string, Vec3> = {};
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  // Helper to compute tree depth
  const getDepth = (node: SpatialNode, visited = new Set<string>()): number => {
    if (!node.parentId || !nodeMap.has(node.parentId) || visited.has(node.id)) return 0;
    visited.add(node.id);
    return 1 + getDepth(nodeMap.get(node.parentId)!, visited);
  };

  if (layout === 'ring') {
    const radius = Math.max(18, nodes.length * 3.4) * spread;
    nodes.forEach((node, idx) => {
      const a = (idx / Math.max(nodes.length, 1)) * Math.PI * 2;
      raw[node.id] = {
        x: Math.cos(a) * radius,
        y: Math.sin(a * 2) * 2.5,
        z: Math.sin(a) * radius,
      };
    });
  } else if (layout === 'timeline') {
    const stepX = 14.5 * spread;
    const offset = ((nodes.length - 1) * stepX) / 2;
    nodes.forEach((node, idx) => {
      raw[node.id] = {
        x: idx * stepX - offset,
        y: (idx % 2 === 0 ? 1 : -1) * 2.8,
        z: Math.sin(idx * 0.7) * 5.5 * spread,
      };
    });
  } else if (layout === 'hierarchy') {
    const byDepth = new Map<number, SpatialNode[]>();
    nodes.forEach((n) => {
      const d = getDepth(n);
      const list = byDepth.get(d) || [];
      list.push(n);
      byDepth.set(d, list);
    });
    const maxDepth = Math.max(...Array.from(byDepth.keys()), 0);
    byDepth.forEach((layerNodes, depth) => {
      const y = (maxDepth / 2 - depth) * 14.5 * spread;
      const r = depth === 0 && layerNodes.length === 1 ? 0 : Math.max(12, layerNodes.length * 4.4) * spread;
      layerNodes.forEach((n, i) => {
        const a = (i / Math.max(layerNodes.length, 1)) * Math.PI * 2;
        raw[n.id] = {
          x: Math.cos(a) * r,
          y,
          z: Math.sin(a) * r,
        };
      });
    });
  } else if (layout === 'clusters') {
    const groups = new Map<string, SpatialNode[]>();
    nodes.forEach((n) => {
      const key = (n.cluster || 'Allgemein').trim();
      const list = groups.get(key) || [];
      list.push(n);
      groups.set(key, list);
    });
    const clusterList = Array.from(groups.entries());
    const clusterRadius = clusterList.length <= 1 ? 0 : Math.max(20, clusterList.length * 7.5) * spread;

    clusterList.forEach(([, groupNodes], cIdx) => {
      const ca = (cIdx / Math.max(clusterList.length, 1)) * Math.PI * 2;
      const cx = Math.cos(ca) * clusterRadius;
      const cy = ((cIdx % 3) - 1) * 5.5 * spread;
      const cz = Math.sin(ca) * clusterRadius;

      groupNodes.forEach((n, nIdx) => {
        if (groupNodes.length === 1) {
          raw[n.id] = { x: cx, y: cy, z: cz };
          return;
        }
        const t = (nIdx + 0.5) / groupNodes.length;
        const yU = 1 - 2 * t;
        const rad = Math.sqrt(Math.max(0, 1 - yU * yU));
        const theta = goldenAngle * (nIdx + 1);
        const localR = (8.5 + Math.sqrt(groupNodes.length) * 2.5) * spread;
        raw[n.id] = {
          x: cx + Math.cos(theta) * rad * localR,
          y: cy + yU * localR * 0.7,
          z: cz + Math.sin(theta) * rad * localR,
        };
      });
    });
  } else if (layout === 'radial_sphere') {
    const byDepth = new Map<number, SpatialNode[]>();
    nodes.forEach((n) => {
      const d = getDepth(n);
      const list = byDepth.get(d) || [];
      list.push(n);
      byDepth.set(d, list);
    });
    byDepth.forEach((shellNodes, depth) => {
      if (depth === 0 && shellNodes.length === 1) {
        raw[shellNodes[0].id] = { x: 0, y: 0, z: 0 };
        return;
      }
      const r = Math.max(14, depth * 17.5) * spread;
      shellNodes.forEach((n, idx) => {
        const t = (idx + 0.5) / Math.max(shellNodes.length, 1);
        const yU = 1 - 2 * t;
        const rad = Math.sqrt(Math.max(0, 1 - yU * yU));
        const theta = goldenAngle * (idx + 1) + depth * 0.85;
        raw[n.id] = {
          x: Math.cos(theta) * rad * r,
          y: yU * r * 0.78,
          z: Math.sin(theta) * rad * r,
        };
      });
    });
  } else {
    // constellation: balanced organic 3D cloud
    const rBase = Math.max(15, Math.cbrt(nodes.length) * 14) * spread;
    nodes.forEach((n, idx) => {
      if (idx === 0) {
        raw[n.id] = { x: 0, y: 0, z: 0 };
        return;
      }
      const t = (idx + 0.5) / nodes.length;
      const yU = 1 - 2 * t;
      const rad = Math.sqrt(Math.max(0, 1 - yU * yU));
      const theta = goldenAngle * idx;
      const r = rBase * (0.68 + ((idx * 37) % 10) * 0.055);
      raw[n.id] = {
        x: Math.cos(theta) * rad * r,
        y: yU * r * 0.72,
        z: Math.sin(theta) * rad * r,
      };
    });
  }

  return relax3DPositions(nodes, raw);
}

/**
 * Fuzzy node resolver so natural voice references ("Quantenbiologie", "der Knoten links", partial titles)
 * reliably match the intended node.
 */
export function findNodeByQuery(
  nodes: SpatialNode[],
  query?: string
): SpatialNode | undefined {
  if (!query || !query.trim()) return undefined;
  const q = query.trim().toLowerCase();

  // 1. Exact ID match
  const byId = nodes.find((n) => n.id.toLowerCase() === q);
  if (byId) return byId;

  // 2. Exact title match
  const byExactTitle = nodes.find((n) => n.title.toLowerCase() === q);
  if (byExactTitle) return byExactTitle;

  // 3. Substring title match
  const bySub = nodes.find(
    (n) => n.title.toLowerCase().includes(q) || q.includes(n.title.toLowerCase())
  );
  if (bySub) return bySub;

  // 4. Token overlap score across title + cluster + bullets
  const qTokens = q.split(/\s+/).filter((t) => t.length > 2);
  if (qTokens.length === 0) return undefined;

  let best: SpatialNode | undefined;
  let bestScore = 0;
  for (const node of nodes) {
    const haystack = `${node.title} ${node.cluster} ${node.bullets.join(' ')}`.toLowerCase();
    let score = 0;
    for (const tok of qTokens) {
      if (haystack.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return bestScore > 0 ? best : undefined;
}
