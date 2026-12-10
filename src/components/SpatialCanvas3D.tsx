import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CameraPresetMode, SpatialEdge, SpatialNode } from '../types';
import { PhotoCard3D } from './PhotoCard3D';

export interface SpatialCanvasHandle {
  flyToNode: (nodeId: string, distance?: number) => void;
  applyCameraPreset: (preset: CameraPresetMode) => void;
  zoomBy: (factor: number) => void;
  orbitByDegrees: (degrees: number) => void;
}

interface SpatialCanvas3DProps {
  nodes: SpatialNode[];
  edges: SpatialEdge[];
  onToggleExpand: (nodeId: string) => void;
}

// Pre-allocated math helpers outside animation loop (zero GC)
const _vA = new THREE.Vector3();
const _vViewPos = new THREE.Vector3();
const _obj3D = new THREE.Object3D();
const _dummy = new THREE.Object3D();

const BASE_CARD_SCALE = 0.0235;
const ANCHOR_Y_OFFSET = -4.2;

function epsilon(value: number): number {
  return Math.abs(value) < 1e-10 ? 0 : value;
}

function getCameraCSSMatrix(matrix: THREE.Matrix4): string {
  const e = matrix.elements;
  return (
    'matrix3d(' +
    epsilon(e[0]) + ',' + epsilon(-e[1]) + ',' + epsilon(e[2]) + ',' + epsilon(e[3]) + ',' +
    epsilon(e[4]) + ',' + epsilon(-e[5]) + ',' + epsilon(e[6]) + ',' + epsilon(e[7]) + ',' +
    epsilon(e[8]) + ',' + epsilon(-e[9]) + ',' + epsilon(e[10]) + ',' + epsilon(e[11]) + ',' +
    epsilon(e[12]) + ',' + epsilon(-e[13]) + ',' + epsilon(e[14]) + ',' + epsilon(e[15]) +
    ')'
  );
}

function getObjectCSSMatrix(matrix: THREE.Matrix4): string {
  const e = matrix.elements;
  return (
    'matrix3d(' +
    epsilon(e[0]) + ',' + epsilon(e[1]) + ',' + epsilon(e[2]) + ',' + epsilon(e[3]) + ',' +
    epsilon(-e[4]) + ',' + epsilon(-e[5]) + ',' + epsilon(-e[6]) + ',' + epsilon(-e[7]) + ',' +
    epsilon(e[8]) + ',' + epsilon(e[9]) + ',' + epsilon(e[10]) + ',' + epsilon(e[11]) + ',' +
    epsilon(e[12]) + ',' + epsilon(e[13]) + ',' + epsilon(e[14]) + ',' + epsilon(e[15]) +
    ')'
  );
}

interface NodeVisual {
  currentPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  currentScale: number;
  targetScale: number;
  anchorGroup: THREE.Group;
  ring: THREE.Mesh;
  core: THREE.Mesh;
  accentHex: number;
}

interface EdgeVisual {
  curve: THREE.CatmullRomCurve3 | THREE.QuadraticBezierCurve3;
  object: THREE.Object3D;
  kind: 'causal' | 'resonance';
  phase: number;
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
    const mat = (obj as THREE.Mesh).material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}

function createAnchorGroup(
  accentHex: number,
  sharedGeos: {
    core: THREE.OctahedronGeometry;
    ring: THREE.TorusGeometry;
    stem: THREE.CylinderGeometry;
  }
): { group: THREE.Group; ring: THREE.Mesh; core: THREE.Mesh } {
  const group = new THREE.Group();

  // 1. Primary crystalline core
  const core = new THREE.Mesh(
    sharedGeos.core,
    new THREE.MeshPhysicalMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.45,
      metalness: 0.2,
      roughness: 0.16,
      clearcoat: 1.0,
    })
  );
  group.add(core);

  // 2. Brushed metallic orbital ring
  const ring = new THREE.Mesh(
    sharedGeos.ring,
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.88,
      roughness: 0.22,
    })
  );
  ring.rotation.x = Math.PI * 0.45;
  group.add(ring);

  // 3. Fine vertical tether stem
  const stem = new THREE.Mesh(
    sharedGeos.stem,
    new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.25,
      metalness: 0.5,
      roughness: 0.4,
      transparent: true,
      opacity: 0.5,
    })
  );
  stem.position.y = 0.72;
  group.add(stem);

  return { group, ring, core };
}

export const SpatialCanvas3D = forwardRef<SpatialCanvasHandle, SpatialCanvas3DProps>(
  function SpatialCanvas3D({ nodes, edges, onToggleExpand }, ref) {
    const mountRef = useRef<HTMLDivElement>(null);
    const cssSceneRef = useRef<HTMLDivElement>(null);
    const cssCameraRef = useRef<HTMLDivElement>(null);
    const cardElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
    const [webglLost, setWebglLost] = useState(false);

    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const edgesRef = useRef(edges);
    edgesRef.current = edges;

    const threeRef = useRef<{
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      controls: OrbitControls;
      visuals: Map<string, NodeVisual>;
      anchorsGroup: THREE.Group;
      edgesGroup: THREE.Group;
      halosGroup: THREE.Group;
      edgeVisuals: EdgeVisual[];
      pulseMesh: THREE.InstancedMesh;
      sharedGeos: {
        core: THREE.OctahedronGeometry;
        ring: THREE.TorusGeometry;
        stem: THREE.CylinderGeometry;
      };
      cameraGoal: { pos: THREE.Vector3; target: THREE.Vector3 } | null;
      rebuildGeometry: () => void;
    } | null>(null);

    useImperativeHandle(ref, () => ({
      flyToNode(nodeId: string, distance?: number) {
        const ctx = threeRef.current;
        if (!ctx) return;
        const vis = ctx.visuals.get(nodeId);
        const node = nodesRef.current.find((n) => n.id === nodeId);
        const target = vis
          ? vis.targetPos.clone()
          : node
          ? new THREE.Vector3(node.pos3D.x, node.pos3D.y, node.pos3D.z)
          : null;
        if (!target) return;

        const dir = ctx.camera.position.clone().sub(target);
        if (dir.lengthSq() < 1) dir.set(0.2, 0.14, 1);
        dir.normalize();
        const scale = node?.scale || 1;
        const idealDist = distance ?? Math.max(14, 17.5 * scale);
        ctx.cameraGoal = {
          target,
          pos: target.clone().addScaledVector(dir, idealDist),
        };
      },

      applyCameraPreset(preset: CameraPresetMode) {
        const ctx = threeRef.current;
        if (!ctx) return;
        const list = nodesRef.current;
        const center = new THREE.Vector3();
        let maxR = 24;
        if (list.length > 0) {
          list.forEach((n) => center.add(new THREE.Vector3(n.pos3D.x, n.pos3D.y, n.pos3D.z)));
          center.divideScalar(list.length);
          let furthest = 12;
          list.forEach((n) => {
            const d = center.distanceTo(new THREE.Vector3(n.pos3D.x, n.pos3D.y, n.pos3D.z));
            if (d > furthest) furthest = d;
          });
          maxR = Math.max(24, furthest * 1.95);
        }

        if (preset === 'top') {
          ctx.cameraGoal = {
            target: center,
            pos: center.clone().add(new THREE.Vector3(0.01, maxR * 1.35, 0.01)),
          };
        } else if (preset === 'side') {
          ctx.cameraGoal = {
            target: center,
            pos: center.clone().add(new THREE.Vector3(maxR * 1.3, 2, 0)),
          };
        } else if (preset === 'inside') {
          ctx.cameraGoal = {
            target: center.clone().add(new THREE.Vector3(0, 0, -14)),
            pos: center.clone().add(new THREE.Vector3(0, 1, 3.5)),
          };
        } else if (preset === 'closeup') {
          ctx.cameraGoal = {
            target: center,
            pos: center.clone().add(new THREE.Vector3(4, 3, 18)),
          };
        } else {
          ctx.cameraGoal = {
            target: center,
            pos: center.clone().add(new THREE.Vector3(maxR * 0.52, maxR * 0.34, maxR * 1.08)),
          };
        }
      },

      zoomBy(factor: number) {
        const ctx = threeRef.current;
        if (!ctx) return;
        const offset = ctx.camera.position.clone().sub(ctx.controls.target);
        const len = THREE.MathUtils.clamp(offset.length() * factor, 7, 160);
        offset.normalize().multiplyScalar(len);
        ctx.cameraGoal = {
          target: ctx.controls.target.clone(),
          pos: ctx.controls.target.clone().add(offset),
        };
      },

      orbitByDegrees(degrees: number) {
        const ctx = threeRef.current;
        if (!ctx) return;
        const rad = THREE.MathUtils.degToRad(degrees);
        const offset = ctx.camera.position.clone().sub(ctx.controls.target);
        offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), rad);
        ctx.cameraGoal = {
          target: ctx.controls.target.clone(),
          pos: ctx.controls.target.clone().add(offset),
        };
      },
    }));

    useEffect(() => {
      const mount = mountRef.current;
      if (!mount) return;

      const isSoftwareGl = (() => {
        try {
          const probe = document.createElement('canvas').getContext('webgl2');
          if (!probe) return true;
          const ext = probe.getExtension('WEBGL_debug_renderer_info');
          const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
          const gpu = String(probe.getParameter(param));
          probe.getExtension('WEBGL_lose_context')?.loseContext();
          return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
        } catch {
          return true;
        }
      })();

      const width = mount.clientWidth || window.innerWidth;
      const height = mount.clientHeight || window.innerHeight;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x080a0f);
      scene.fog = new THREE.FogExp2(0x080a0f, 0.0046);

      const camera = new THREE.PerspectiveCamera(46, width / height, 0.2, 420);
      camera.position.set(16, 10, 34);

      const renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.1;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height);
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      mount.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        setWebglLost(true);
      };
      const handleContextRestored = () => setWebglLost(false);
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

      const pmrem = new THREE.PMREMGenerator(renderer);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();

      // Studio lighting rig
      scene.add(new THREE.HemisphereLight(0xa5c9ff, 0x0f172a, 0.9));
      const key = new THREE.DirectionalLight(0xfff5e4, 1.35);
      key.position.set(32, 44, 30);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x38bdf8, 0.7);
      rim.position.set(-36, -14, -30);
      scene.add(rim);

      // Pure mouse navigation: 360° orbit, pan, scroll zoom
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.06;
      controls.rotateSpeed = 0.72;
      controls.panSpeed = 0.85;
      controls.zoomSpeed = 0.92;
      controls.minPolarAngle = 0.03;
      controls.maxPolarAngle = Math.PI - 0.03;
      controls.minDistance = 6;
      controls.maxDistance = 170;
      controls.screenSpacePanning = true;
      controls.target.set(0, 0, 0);

      // Subtle architectural depth grid far below
      const horizonGroup = new THREE.Group();
      horizonGroup.position.y = -24;
      const horizonMat = new THREE.LineBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.28,
      });
      [14, 28, 46, 68].forEach((r) => {
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= 72; i++) {
          const a = (i / 72) * Math.PI * 2;
          pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
        }
        horizonGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), horizonMat));
      });
      scene.add(horizonGroup);

      // Ambient spatial dust field for parallax during scrolling
      const starCount = 240;
      const starGeo = new THREE.OctahedronGeometry(0.13, 0);
      const starMat = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.44,
      });
      const stars = new THREE.InstancedMesh(starGeo, starMat, starCount);
      stars.frustumCulled = false;
      const c = new THREE.Color();
      for (let i = 0; i < starCount; i++) {
        const u = ((i * 0.6180339887) % 1) * 2 - 1;
        const theta = i * 2.3999632297;
        const r = 42 + ((i * 31) % 88);
        const s = Math.sqrt(Math.max(0, 1 - u * u));
        _dummy.position.set(Math.cos(theta) * s * r, u * r * 0.78, Math.sin(theta) * s * r);
        _dummy.scale.setScalar(0.5 + ((i * 17) % 10) * 0.1);
        _dummy.rotation.set(i * 0.2, i * 0.4, 0);
        _dummy.updateMatrix();
        stars.setMatrixAt(i, _dummy.matrix);
        c.setHex(i % 9 === 0 ? 0xf59e0b : i % 4 === 0 ? 0x38bdf8 : 0x475569);
        stars.setColorAt(i, c);
      }
      stars.instanceMatrix.needsUpdate = true;
      if (stars.instanceColor) stars.instanceColor.needsUpdate = true;
      scene.add(stars);

      const halosGroup = new THREE.Group();
      scene.add(halosGroup);
      const anchorsGroup = new THREE.Group();
      scene.add(anchorsGroup);
      const edgesGroup = new THREE.Group();
      scene.add(edgesGroup);

      const maxPulses = 80;
      const pulseGeo = new THREE.SphereGeometry(0.2, 8, 8);
      const pulseMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
      const pulseMesh = new THREE.InstancedMesh(pulseGeo, pulseMat, maxPulses);
      pulseMesh.count = 0;
      pulseMesh.frustumCulled = false;
      scene.add(pulseMesh);

      const sharedGeos = {
        core: new THREE.OctahedronGeometry(0.48, 0),
        ring: new THREE.TorusGeometry(0.88, 0.032, 8, 32),
        stem: new THREE.CylinderGeometry(0.02, 0.035, 1.35, 8),
      };

      const visuals = new Map<string, NodeVisual>();
      const edgeVisuals: EdgeVisual[] = [];

      const rebuildGeometry = () => {
        // Clear old edges
        while (edgesGroup.children.length > 0) {
          const ch = edgesGroup.children[0];
          edgesGroup.remove(ch);
          disposeTree(ch);
        }
        edgeVisuals.length = 0;

        // Clear old cluster halos
        while (halosGroup.children.length > 0) {
          const ch = halosGroup.children[0];
          halosGroup.remove(ch);
          disposeTree(ch);
        }

        // Build 3D edge conduits
        edgesRef.current.forEach((edge, idx) => {
          const a = visuals.get(edge.sourceId);
          const b = visuals.get(edge.targetId);
          if (!a || !b) return;

          const p0 = a.currentPos.clone();
          p0.y += ANCHOR_Y_OFFSET * a.currentScale;
          const p2 = b.currentPos.clone();
          p2.y += ANCHOR_Y_OFFSET * b.currentScale;

          const mid = p0.clone().add(p2).multiplyScalar(0.5);
          const dist = p0.distanceTo(p2);

          if (edge.kind === 'causal') {
            mid.y += Math.min(3.5, dist * 0.12);
            const curve = new THREE.CatmullRomCurve3([p0, mid, p2]);
            const tubeGeo = new THREE.TubeGeometry(curve, 22, 0.065, 8, false);
            const tubeMat = new THREE.MeshStandardMaterial({
              color: 0x38bdf8,
              emissive: 0x0c4a6e,
              emissiveIntensity: 0.55,
              metalness: 0.45,
              roughness: 0.3,
              transparent: true,
              opacity: 0.6,
            });
            const tube = new THREE.Mesh(tubeGeo, tubeMat);
            edgesGroup.add(tube);
            edgeVisuals.push({ curve, object: tube, kind: 'causal', phase: (idx * 0.29) % 1 });
          } else {
            mid.y += Math.min(5.2, dist * 0.2);
            const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
            const pts = curve.getPoints(28);
            const geo = new THREE.BufferGeometry().setFromPoints(pts);
            const mat = new THREE.LineDashedMaterial({
              color: 0xf59e0b,
              dashSize: 0.8,
              gapSize: 0.4,
              transparent: true,
              opacity: 0.65,
            });
            const line = new THREE.Line(geo, mat);
            line.computeLineDistances();
            edgesGroup.add(line);
            edgeVisuals.push({ curve, object: line, kind: 'resonance', phase: (idx * 0.37) % 1 });
          }
        });

        // Build subtle 3D cluster orbital halos when 2+ nodes share a cluster
        const byCluster = new Map<string, { positions: THREE.Vector3[]; color: string }>();
        nodesRef.current.forEach((n) => {
          const vis = visuals.get(n.id);
          if (!vis || !n.cluster) return;
          const entry = byCluster.get(n.cluster) || { positions: [], color: n.accentColor };
          entry.positions.push(vis.currentPos);
          byCluster.set(n.cluster, entry);
        });

        byCluster.forEach((entry) => {
          if (entry.positions.length < 2) return;
          const centroid = new THREE.Vector3();
          entry.positions.forEach((p) => centroid.add(p));
          centroid.divideScalar(entry.positions.length);

          let maxD = 7;
          entry.positions.forEach((p) => {
            const d = Math.hypot(p.x - centroid.x, p.z - centroid.z);
            if (d > maxD) maxD = d;
          });

          const ringR = maxD + 5.5;
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i <= 56; i++) {
            const a = (i / 56) * Math.PI * 2;
            pts.push(new THREE.Vector3(Math.cos(a) * ringR, 0, Math.sin(a) * ringR));
          }
          const halo = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({
              color: new THREE.Color(entry.color),
              transparent: true,
              opacity: 0.22,
            })
          );
          halo.position.set(centroid.x, centroid.y - 4.8, centroid.z);
          halosGroup.add(halo);
        });
      };

      const ctx = {
        scene,
        camera,
        controls,
        visuals,
        anchorsGroup,
        edgesGroup,
        halosGroup,
        edgeVisuals,
        pulseMesh,
        sharedGeos,
        cameraGoal: null as { pos: THREE.Vector3; target: THREE.Vector3 } | null,
        rebuildGeometry,
      };
      threeRef.current = ctx;

      const cancelGoal = () => {
        ctx.cameraGoal = null;
      };
      controls.addEventListener('start', cancelGoal);

      let vw = width;
      let vh = height;
      const onResize = () => {
        if (!mount) return;
        vw = mount.clientWidth || window.innerWidth;
        vh = mount.clientHeight || window.innerHeight;
        camera.aspect = vw / vh;
        camera.updateProjectionMatrix();
        renderer.setSize(vw, vh);
      };
      window.addEventListener('resize', onResize);

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      let frameId = 0;
      let disposed = false;
      let lastTime = performance.now();
      let lastEdgeRebuild = 0;

      const afterDraw = (cb: () => void) => {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (!gl || typeof gl.fenceSync !== 'function') {
          frameId = window.setTimeout(cb, 80);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      };

      const tick = () => {
        if (disposed) return;

        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;
        const elapsed = now * 0.001;

        // Smooth camera flight
        if (ctx.cameraGoal) {
          const lambda = 5.2;
          camera.position.x = THREE.MathUtils.damp(camera.position.x, ctx.cameraGoal.pos.x, lambda, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, ctx.cameraGoal.pos.y, lambda, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, ctx.cameraGoal.pos.z, lambda, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, ctx.cameraGoal.target.x, lambda, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, ctx.cameraGoal.target.y, lambda, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, ctx.cameraGoal.target.z, lambda, dt);
          if (
            camera.position.distanceToSquared(ctx.cameraGoal.pos) < 0.04 &&
            controls.target.distanceToSquared(ctx.cameraGoal.target) < 0.04
          ) {
            ctx.cameraGoal = null;
          }
        }

        controls.update();
        camera.updateMatrixWorld();

        // Smoothly damp 3D node positions and dynamic scales
        let moving = false;
        visuals.forEach((vis) => {
          if (vis.currentPos.distanceToSquared(vis.targetPos) > 0.002) {
            moving = true;
            vis.currentPos.x = THREE.MathUtils.damp(vis.currentPos.x, vis.targetPos.x, 5.8, dt);
            vis.currentPos.y = THREE.MathUtils.damp(vis.currentPos.y, vis.targetPos.y, 5.8, dt);
            vis.currentPos.z = THREE.MathUtils.damp(vis.currentPos.z, vis.targetPos.z, 5.8, dt);
          } else {
            vis.currentPos.copy(vis.targetPos);
          }

          if (Math.abs(vis.currentScale - vis.targetScale) > 0.002) {
            moving = true;
            vis.currentScale = THREE.MathUtils.damp(vis.currentScale, vis.targetScale, 6.2, dt);
          } else {
            vis.currentScale = vis.targetScale;
          }

          vis.anchorGroup.position.set(
            vis.currentPos.x,
            vis.currentPos.y + ANCHOR_Y_OFFSET * vis.currentScale,
            vis.currentPos.z
          );
          vis.anchorGroup.scale.setScalar(vis.currentScale);
          vis.ring.rotation.z += dt * 0.42;
          vis.core.rotation.y += dt * 0.5;
        });

        if (moving && now - lastEdgeRebuild > 45) {
          lastEdgeRebuild = now;
          rebuildGeometry();
        }

        // Animate directional pulses along causal tubes
        const causalEdges = edgeVisuals.filter((e) => e.kind === 'causal');
        const pulseCount = Math.min(causalEdges.length, maxPulses);
        pulseMesh.count = pulseCount;
        for (let i = 0; i < pulseCount; i++) {
          const item = causalEdges[i];
          const t = (elapsed * 0.22 + item.phase) % 1;
          item.curve.getPointAt(t, _vA);
          _dummy.position.copy(_vA);
          _dummy.scale.setScalar(0.65 + Math.sin(t * Math.PI) * 0.5);
          _dummy.rotation.set(0, 0, 0);
          _dummy.updateMatrix();
          pulseMesh.setMatrixAt(i, _dummy.matrix);
        }
        if (pulseCount > 0) pulseMesh.instanceMatrix.needsUpdate = true;

        renderer.render(scene, camera);

        // Pixel-exact CSS3D card sync
        const cssSceneEl = cssSceneRef.current;
        const cssCameraEl = cssCameraRef.current;
        if (cssSceneEl && cssCameraEl) {
          const halfW = vw / 2;
          const halfH = vh / 2;
          const fovPx = camera.projectionMatrix.elements[5] * halfH;

          cssSceneEl.style.perspective = `${fovPx}px`;
          cssCameraEl.style.transform = `translateZ(${fovPx}px) ${getCameraCSSMatrix(
            camera.matrixWorldInverse
          )} translate(${halfW}px, ${halfH}px)`;

          visuals.forEach((vis, id) => {
            const cardEl = cardElsRef.current.get(id);
            if (!cardEl) return;

            _vViewPos.copy(vis.currentPos).applyMatrix4(camera.matrixWorldInverse);
            if (_vViewPos.z > -1.2) {
              cardEl.style.visibility = 'hidden';
              cardEl.style.pointerEvents = 'none';
              return;
            }

            _obj3D.position.copy(vis.currentPos);
            _obj3D.quaternion.copy(camera.quaternion);
            _obj3D.scale.setScalar(BASE_CARD_SCALE * vis.currentScale);
            _obj3D.updateMatrixWorld(true);

            const dist = -_vViewPos.z;
            const zIndex = Math.max(1, Math.min(9999, Math.round(9000 - dist * 32)));
            const opacity = THREE.MathUtils.clamp(1.25 - (dist - 62) / 96, 0.28, 1);

            cardEl.style.visibility = 'visible';
            cardEl.style.pointerEvents = 'auto';
            cardEl.style.zIndex = String(zIndex);
            cardEl.style.opacity = opacity.toFixed(3);
            cardEl.style.transform = `translate(-50%, -50%) ${getObjectCSSMatrix(
              _obj3D.matrixWorld
            )}`;
          });
        }

        if (isSoftwareGl) afterDraw(tick);
        else frameId = requestAnimationFrame(tick);
      };

      tick();

      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        controls.removeEventListener('start', cancelGoal);
        controls.dispose();
        window.removeEventListener('resize', onResize);
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

        sharedGeos.core.dispose();
        sharedGeos.ring.dispose();
        sharedGeos.stem.dispose();
        starGeo.dispose();
        starMat.dispose();
        pulseGeo.dispose();
        pulseMat.dispose();
        envTex.dispose();
        disposeTree(scene);
        renderer.dispose();
        if (renderer.domElement.parentNode === mount) {
          mount.removeChild(renderer.domElement);
        }
        threeRef.current = null;
      };
    }, []);

    // Sync nodes, scales, positions, and edges into Three.js scene
    useEffect(() => {
      const ctx = threeRef.current;
      if (!ctx) return;

      const aliveIds = new Set(nodes.map((n) => n.id));
      ctx.visuals.forEach((vis, id) => {
        if (!aliveIds.has(id)) {
          ctx.anchorsGroup.remove(vis.anchorGroup);
          disposeTree(vis.anchorGroup);
          ctx.visuals.delete(id);
        }
      });

      nodes.forEach((node) => {
        const existing = ctx.visuals.get(node.id);
        const accentHex = new THREE.Color(node.accentColor || '#38BDF8').getHex();
        if (!existing) {
          const { group, ring, core } = createAnchorGroup(accentHex, ctx.sharedGeos);
          const targetPos = new THREE.Vector3(node.pos3D.x, node.pos3D.y, node.pos3D.z);
          const parentVis = node.parentId ? ctx.visuals.get(node.parentId) : null;
          const startPos = parentVis ? parentVis.currentPos.clone() : targetPos.clone();

          group.position.set(startPos.x, startPos.y + ANCHOR_Y_OFFSET, startPos.z);
          ctx.anchorsGroup.add(group);

          ctx.visuals.set(node.id, {
            currentPos: startPos,
            targetPos,
            currentScale: 0.2,
            targetScale: node.scale || 1,
            anchorGroup: group,
            ring,
            core,
            accentHex,
          });
        } else {
          existing.targetPos.set(node.pos3D.x, node.pos3D.y, node.pos3D.z);
          existing.targetScale = node.scale || 1;
          if (existing.accentHex !== accentHex) {
            existing.accentHex = accentHex;
            const mat = existing.core.material as THREE.MeshPhysicalMaterial;
            mat.color.setHex(accentHex);
            mat.emissive.setHex(accentHex);
          }
        }
      });

      ctx.rebuildGeometry();
    }, [nodes, edges]);

    // Precompute connected titles for each node's expanded detail window
    const titleById = new Map(nodes.map((n) => [n.id, n.title]));
    const connectedMap = new Map<string, string[]>();
    edges.forEach((e) => {
      const sTitle = titleById.get(e.sourceId);
      const tTitle = titleById.get(e.targetId);
      if (sTitle && tTitle) {
        const sList = connectedMap.get(e.sourceId) || [];
        if (!sList.includes(tTitle)) sList.push(tTitle);
        connectedMap.set(e.sourceId, sList);

        const tList = connectedMap.get(e.targetId) || [];
        if (!tList.includes(sTitle)) tList.push(sTitle);
        connectedMap.set(e.targetId, tList);
      }
    });

    return (
      <div className="relative h-full w-full overflow-hidden bg-[#080A0F]">
        <div
          ref={mountRef}
          className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing"
          aria-label="Dreidimensionaler Ideenraum"
        />

        <div ref={cssSceneRef} className="css3d-scene">
          <div ref={cssCameraRef} className="css3d-camera">
            {nodes.map((node) => (
              <div
                key={node.id}
                ref={(el) => {
                  if (el) cardElsRef.current.set(node.id, el);
                  else cardElsRef.current.delete(node.id);
                }}
                className="css3d-card-wrapper"
              >
                <PhotoCard3D
                  node={node}
                  connectedTitles={connectedMap.get(node.id) || []}
                  onToggleExpand={onToggleExpand}
                />
              </div>
            ))}
          </div>
        </div>

        {webglLost && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-[#080A0F]/95 p-6">
            <p className="font-display text-base text-slate-300">
              3D-Ansicht wird wiederhergestellt…
            </p>
          </div>
        )}
      </div>
    );
  }
);
