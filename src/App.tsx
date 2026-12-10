import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CameraPresetMode,
  LiveToolCallMessage,
  SpatialEdge,
  SpatialLayoutMode,
  SpatialNode,
  VoiceConnectionState,
} from './types';
import {
  computeSpawnPosition,
  computeTopologyPositions,
  findNodeByQuery,
  pickClusterColor,
  relax3DPositions,
} from './utils/spatialLayout';
import { LiveVoiceClient } from './utils/liveVoiceClient';
import { SpatialCanvas3D, SpatialCanvasHandle } from './components/SpatialCanvas3D';
import { VoicePresence } from './components/VoicePresence';

function createInitialNodes(): { nodes: SpatialNode[]; edges: SpatialEdge[] } {
  const now = Date.now();
  const nodes: SpatialNode[] = [
    {
      id: 'seed-core',
      title: 'Offener Ideenraum',
      bullets: [
        'Alles per Stimme steuern',
        '3D-Raum frei durchscrollen',
        'Klick klappt Details auf',
      ],
      details:
        'Willkommen in Gridspace. Tippe unten auf die Klanglinie und sprich einfach frei drauflos — nenne ein beliebiges Thema für ein visuelles Brainstorming, lass einzelne Knoten größer oder kleiner werden, verschiebe sie im Raum, bilde neue Cluster oder generiere jederzeit neue Fotos.',
      photoPrompt:
        'Minimalist architectural glass observatory pavilion suspended above dark basalt volcanic rocks at twilight, warm golden interior reflection against deep twilight sky, editorial medium format photography',
      imageUrl: '',
      imageLoading: true,
      cluster: 'Ursprung',
      accentColor: '#38BDF8',
      scale: 1.12,
      pos3D: { x: 0, y: 0.5, z: 0 },
      expanded: false,
      createdAt: now,
    },
    {
      id: 'seed-visual',
      title: 'Visuelles Brainstorming',
      bullets: [
        'Echte KI-Fotografie pro Idee',
        'Wenig Text, klare Stichpunkte',
        'Beliebig in die Tiefe verzweigen',
      ],
      details:
        'Jeder Gedanke materialisiert sich sofort als fotografische Karte im dreidimensionalen Raum. Sag einfach „Vertiefe diesen Knoten“, „Mach das Foto surrealer“ oder „Erstelle fünf Ideen zu nachhaltiger Architektur“ — der Live-Agent baut den Raum in Echtzeit mit dir um.',
      photoPrompt:
        'Macro studio photograph of refracted light prisms passing through sculptural optical crystal lenses on dark matte obsidian slate, delicate amber and ice-blue caustics, Leica 50mm lens',
      imageUrl: '',
      imageLoading: true,
      cluster: 'Methode',
      accentColor: '#F59E0B',
      scale: 0.96,
      pos3D: { x: -13.5, y: 2.4, z: -5.5 },
      parentId: 'seed-core',
      expanded: false,
      createdAt: now + 1,
    },
    {
      id: 'seed-cluster',
      title: 'Lebendige Topologie',
      bullets: [
        'Clustern, verschieben, skalieren',
        'Kugel, Ring, Zeitachse, Inseln',
        'Kausal- & Resonanzpfade',
      ],
      details:
        'Ordnung entsteht dynamisch im Gespräch. Bitte den Agenten jederzeit darum, Themen als schwebende Inseln zu clustern, eine 360°-Galerie um dich herum zu formen, wichtige Konzepte doppelt so groß hervorzuheben oder Verbindungen zwischen entfernten Ideen zu ziehen.',
      photoPrompt:
        'Aerial fine-art photograph of luminous geometric architectural pathways weaving across dark volcanic sand dunes at blue hour, subtle misty atmosphere, minimalist composition',
      imageUrl: '',
      imageLoading: true,
      cluster: 'Struktur',
      accentColor: '#34D399',
      scale: 0.96,
      pos3D: { x: 13.5, y: -1.8, z: -4.8 },
      parentId: 'seed-core',
      expanded: false,
      createdAt: now + 2,
    },
  ];

  const edges: SpatialEdge[] = [
    { id: 'edge-seed-1', sourceId: 'seed-core', targetId: 'seed-visual', kind: 'causal' },
    { id: 'edge-seed-2', sourceId: 'seed-core', targetId: 'seed-cluster', kind: 'causal' },
    { id: 'edge-seed-3', sourceId: 'seed-visual', targetId: 'seed-cluster', kind: 'resonance' },
  ];

  return { nodes, edges };
}

export default function App() {
  const initial = useRef(createInitialNodes());
  const [nodes, setNodes] = useState<SpatialNode[]>(initial.current.nodes);
  const [edges, setEdges] = useState<SpatialEdge[]>(initial.current.edges);
  const [voiceState, setVoiceState] = useState<VoiceConnectionState>('idle');
  const [whisperText, setWhisperText] = useState<string>('');
  const [whisperSpeaker, setWhisperSpeaker] = useState<'user' | 'agent' | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const canvasRef = useRef<SpatialCanvasHandle>(null);
  const voiceClientRef = useRef<LiveVoiceClient | null>(null);
  const inputLevelRef = useRef<number>(0);
  const outputLevelRef = useRef<number>(0);
  const whisperTimeoutRef = useRef<number | null>(null);
  const lastSpeakerRef = useRef<'user' | 'agent' | null>(null);
  const seedPhotosFiredRef = useRef<boolean>(false);

  // Fresh mutable refs so live voice tool calls never read stale state
  const nodesRef = useRef<SpatialNode[]>(nodes);
  nodesRef.current = nodes;
  const edgesRef = useRef<SpatialEdge[]>(edges);
  edgesRef.current = edges;

  // Generate a real AI photograph for a node via /api/generate-image
  const fetchPhotoForNode = useCallback((nodeId: string, photoPrompt: string) => {
    if (!photoPrompt.trim()) return;
    fetch('/api/generate-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: photoPrompt }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (data?.imageUrl) {
          setNodes((prev) =>
            prev.map((n) =>
              n.id === nodeId
                ? { ...n, imageUrl: data.imageUrl, imageLoading: false, imageError: false }
                : n
            )
          );
        } else {
          setNodes((prev) =>
            prev.map((n) =>
              n.id === nodeId ? { ...n, imageLoading: false, imageError: true } : n
            )
          );
        }
      })
      .catch(() => {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === nodeId ? { ...n, imageLoading: false, imageError: true } : n
          )
        );
      });
  }, []);

  // Automatically develop real AI photos for the initial 3 starter nodes on mount
  useEffect(() => {
    if (seedPhotosFiredRef.current) return;
    seedPhotosFiredRef.current = true;
    initial.current.nodes.forEach((n) => {
      fetchPhotoForNode(n.id, n.photoPrompt);
    });
  }, [fetchPhotoForNode]);

  // Continuously sync compact 3D mindmap state to the live voice server
  useEffect(() => {
    const summary = nodes.map((n) => ({
      id: n.id,
      title: n.title,
      cluster: n.cluster,
      scale: Number(n.scale.toFixed(2)),
      expanded: n.expanded,
      pos3D: n.pos3D,
      parentId: n.parentId,
      bullets: n.bullets,
    }));
    voiceClientRef.current?.syncState(summary);
  }, [nodes]);

  const handleToggleExpand = useCallback((nodeId: string) => {
    setNodes((prev) => {
      const target = prev.find((n) => n.id === nodeId);
      const willOpen = target ? !target.expanded : false;
      if (willOpen) {
        setTimeout(() => canvasRef.current?.flyToNode(nodeId, 15.5), 40);
      }
      return prev.map((n) => (n.id === nodeId ? { ...n, expanded: !n.expanded } : n));
    });
  }, []);

  // Execute every Gemini 4 Live voice spatial tool call in real time
  const handleToolCall = useCallback(
    (call: LiveToolCallMessage): Record<string, any> => {
      const args = call.args || {};

      if (call.name === 'create_nodes') {
        const rawList = Array.isArray(args.nodes) ? args.nodes : [];
        if (rawList.length === 0) return { ok: false, error: 'Keine Knoten angegeben.' };

        let workingNodes = [...nodesRef.current];
        const workingEdges = [...edgesRef.current];
        const created: Array<{ id: string; title: string; pos3D: any }> = [];
        const photosToGenerate: Array<{ id: string; prompt: string }> = [];

        rawList.slice(0, 8).forEach((item: any, idx: number) => {
          const title = String(item.title || 'Neuer Gedanke').trim();
          const id = `node-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`;
          const parent = item.parentTitleOrId
            ? findNodeByQuery(workingNodes, String(item.parentTitleOrId))
            : undefined;
          const cluster = String(item.cluster || parent?.cluster || 'Idee').trim();
          const accentColor = pickClusterColor(cluster);
          const scale = Math.max(0.55, Math.min(2.2, Number(item.scale) || 1.0));

          const pos3D =
            item.position &&
            Number.isFinite(Number(item.position.x)) &&
            Number.isFinite(Number(item.position.y)) &&
            Number.isFinite(Number(item.position.z))
              ? {
                  x: Number(item.position.x),
                  y: Number(item.position.y),
                  z: Number(item.position.z),
                }
              : computeSpawnPosition(workingNodes, parent, idx);

          const bullets = Array.isArray(item.bullets)
            ? item.bullets.map((b: any) => String(b).trim()).filter(Boolean).slice(0, 3)
            : [];
          const details = String(item.details || bullets.join('. ')).trim();
          const photoPrompt = String(
            item.photoPrompt || `Atmospheric editorial photography representing ${title}`
          ).trim();

          const newNode: SpatialNode = {
            id,
            title,
            bullets,
            details,
            photoPrompt,
            imageUrl: '',
            imageLoading: true,
            cluster,
            accentColor,
            scale,
            pos3D,
            parentId: parent?.id,
            expanded: false,
            createdAt: Date.now() + idx,
          };

          workingNodes.push(newNode);
          created.push({ id, title, pos3D });
          photosToGenerate.push({ id, prompt: photoPrompt });

          if (parent) {
            workingEdges.push({
              id: `edge-${parent.id}-${id}`,
              sourceId: parent.id,
              targetId: id,
              kind: 'causal',
            });
          }
        });

        // Relax positions smoothly so new cards never intersect existing ones
        const existingPinned = new Set(nodesRef.current.map((n) => n.id));
        const rawPosMap: Record<string, { x: number; y: number; z: number }> = {};
        workingNodes.forEach((n) => {
          rawPosMap[n.id] = n.pos3D;
        });
        const relaxed = relax3DPositions(workingNodes, rawPosMap, existingPinned);
        workingNodes = workingNodes.map((n) => ({
          ...n,
          pos3D: relaxed[n.id] || n.pos3D,
        }));

        nodesRef.current = workingNodes;
        edgesRef.current = workingEdges;
        setNodes(workingNodes);
        setEdges(workingEdges);

        // Kick off real AI photography generation for every created card
        photosToGenerate.forEach((p) => fetchPhotoForNode(p.id, p.prompt));

        // Smooth camera framing
        if (args.focusLastCreated !== false && created.length > 0) {
          setTimeout(() => {
            if (created.length >= 3) {
              canvasRef.current?.applyCameraPreset('overview');
            } else {
              canvasRef.current?.flyToNode(created[created.length - 1].id);
            }
          }, 110);
        }

        return { ok: true, createdCount: created.length, created };
      }

      if (call.name === 'update_node') {
        const target = findNodeByQuery(nodesRef.current, String(args.targetTitleOrId || ''));
        if (!target) return { ok: false, error: 'Knoten nicht gefunden.' };

        const nextNodes = nodesRef.current.map((n) => {
          if (n.id !== target.id) return n;
          const nextCluster = args.cluster ? String(args.cluster).trim() : n.cluster;
          return {
            ...n,
            title: args.title ? String(args.title).trim() : n.title,
            bullets: Array.isArray(args.bullets)
              ? args.bullets.map((b: any) => String(b).trim()).filter(Boolean).slice(0, 3)
              : n.bullets,
            details: args.details ? String(args.details).trim() : n.details,
            cluster: nextCluster,
            accentColor: args.accentColor
              ? String(args.accentColor)
              : args.cluster
              ? pickClusterColor(nextCluster)
              : n.accentColor,
          };
        });
        nodesRef.current = nextNodes;
        setNodes(nextNodes);
        return { ok: true, updatedId: target.id, title: args.title || target.title };
      }

      if (call.name === 'resize_nodes') {
        const items = Array.isArray(args.items) ? args.items : [];
        let working = [...nodesRef.current];
        const resized: string[] = [];

        items.forEach((it: any) => {
          const target = findNodeByQuery(working, String(it.targetTitleOrId || ''));
          if (!target) return;
          const nextScale = Number.isFinite(Number(it.scale))
            ? Number(it.scale)
            : Number.isFinite(Number(it.deltaFactor))
            ? target.scale * Number(it.deltaFactor)
            : target.scale;
          const clamped = Math.max(0.55, Math.min(2.2, Number(nextScale.toFixed(2))));
          working = working.map((n) => (n.id === target.id ? { ...n, scale: clamped } : n));
          resized.push(`${target.title} (${clamped}x)`);
        });

        const rawMap: Record<string, { x: number; y: number; z: number }> = {};
        working.forEach((n) => (rawMap[n.id] = n.pos3D));
        const relaxed = relax3DPositions(working, rawMap);
        working = working.map((n) => ({ ...n, pos3D: relaxed[n.id] || n.pos3D }));

        nodesRef.current = working;
        setNodes(working);
        return { ok: true, resized };
      }

      if (call.name === 'move_nodes') {
        const moves = Array.isArray(args.moves) ? args.moves : [];
        let working = [...nodesRef.current];
        const moved: string[] = [];

        moves.forEach((mv: any) => {
          const target = findNodeByQuery(working, String(mv.targetTitleOrId || ''));
          if (!target) return;

          let nextPos = { ...target.pos3D };
          const dist = Number.isFinite(Number(mv.distance)) ? Number(mv.distance) : 11;

          if (mv.nearTitleOrId) {
            const anchor = findNodeByQuery(working, String(mv.nearTitleOrId));
            if (anchor) {
              nextPos = {
                x: anchor.pos3D.x + 10,
                y: anchor.pos3D.y + 1.5,
                z: anchor.pos3D.z + 4,
              };
            }
          } else if (
            Number.isFinite(Number(mv.x)) &&
            Number.isFinite(Number(mv.y)) &&
            Number.isFinite(Number(mv.z))
          ) {
            nextPos = { x: Number(mv.x), y: Number(mv.y), z: Number(mv.z) };
          } else if (mv.direction) {
            const d = String(mv.direction).toLowerCase();
            if (d === 'up' || d === 'oben') nextPos.y += dist;
            else if (d === 'down' || d === 'unten') nextPos.y -= dist;
            else if (d === 'left' || d === 'links') nextPos.x -= dist;
            else if (d === 'right' || d === 'rechts') nextPos.x += dist;
            else if (d === 'forward' || d === 'vorne') nextPos.z += dist;
            else if (d === 'back' || d === 'hinten') nextPos.z -= dist;
            else if (d === 'center' || d === 'zentrum') nextPos = { x: 0, y: 0, z: 0 };
          }

          working = working.map((n) => (n.id === target.id ? { ...n, pos3D: nextPos } : n));
          moved.push(target.title);
        });

        nodesRef.current = working;
        setNodes(working);
        return { ok: true, moved };
      }

      if (call.name === 'cluster_space') {
        const validLayouts: SpatialLayoutMode[] = [
          'constellation',
          'radial_sphere',
          'clusters',
          'timeline',
          'hierarchy',
          'ring',
        ];
        const layout: SpatialLayoutMode = validLayouts.includes(args.layout)
          ? args.layout
          : 'clusters';
        const spread = Number.isFinite(Number(args.spread))
          ? Math.max(0.65, Math.min(1.8, Number(args.spread)))
          : 1.0;

        let working = [...nodesRef.current];
        if (Array.isArray(args.assignments)) {
          args.assignments.forEach((a: any) => {
            const target = findNodeByQuery(working, String(a.targetTitleOrId || ''));
            if (!target || !a.cluster) return;
            const cl = String(a.cluster).trim();
            working = working.map((n) =>
              n.id === target.id
                ? { ...n, cluster: cl, accentColor: pickClusterColor(cl) }
                : n
            );
          });
        }

        const posMap = computeTopologyPositions(working, layout, spread);
        working = working.map((n) => ({ ...n, pos3D: posMap[n.id] || n.pos3D }));
        nodesRef.current = working;
        setNodes(working);

        setTimeout(() => canvasRef.current?.applyCameraPreset('overview'), 100);
        return { ok: true, layout, nodeCount: working.length };
      }

      if (call.name === 'connect_nodes') {
        const src = findNodeByQuery(nodesRef.current, String(args.sourceTitleOrId || ''));
        const tgt = findNodeByQuery(nodesRef.current, String(args.targetTitleOrId || ''));
        if (!src || !tgt || src.id === tgt.id) {
          return { ok: false, error: 'Mindestens einer der beiden Knoten wurde nicht gefunden.' };
        }
        const action = String(args.action || 'add').toLowerCase();
        const kind = args.kind === 'resonance' ? 'resonance' : 'causal';

        let nextEdges = [...edgesRef.current];
        if (action === 'remove') {
          nextEdges = nextEdges.filter(
            (e) =>
              !(
                (e.sourceId === src.id && e.targetId === tgt.id) ||
                (e.sourceId === tgt.id && e.targetId === src.id)
              )
          );
        } else {
          const exists = nextEdges.some(
            (e) =>
              (e.sourceId === src.id && e.targetId === tgt.id) ||
              (e.sourceId === tgt.id && e.targetId === src.id)
          );
          if (!exists) {
            nextEdges.push({
              id: `edge-${src.id}-${tgt.id}-${Date.now()}`,
              sourceId: src.id,
              targetId: tgt.id,
              kind,
            });
          }
        }
        edgesRef.current = nextEdges;
        setEdges(nextEdges);
        return { ok: true, action, from: src.title, to: tgt.title, kind };
      }

      if (call.name === 'toggle_detail_window') {
        const open = Boolean(args.open);
        const query = String(args.targetTitleOrId || '').trim();
        if (query.toLowerCase() === 'all' || query.toLowerCase() === 'alle') {
          const next = nodesRef.current.map((n) => ({ ...n, expanded: open }));
          nodesRef.current = next;
          setNodes(next);
          return { ok: true, target: 'all', open };
        }

        const target = findNodeByQuery(nodesRef.current, query);
        if (!target) return { ok: false, error: 'Knoten zum Aufklappen nicht gefunden.' };
        const next = nodesRef.current.map((n) =>
          n.id === target.id ? { ...n, expanded: open } : n
        );
        nodesRef.current = next;
        setNodes(next);
        if (open) {
          setTimeout(() => canvasRef.current?.flyToNode(target.id, 15.5), 60);
        }
        return { ok: true, target: target.title, open };
      }

      if (call.name === 'focus_camera') {
        if (args.targetTitleOrId) {
          const target = findNodeByQuery(nodesRef.current, String(args.targetTitleOrId));
          if (target) {
            canvasRef.current?.flyToNode(target.id);
            return { ok: true, focused: target.title };
          }
        }
        if (args.preset) {
          const validPresets: CameraPresetMode[] = [
            'overview',
            'top',
            'side',
            'inside',
            'closeup',
          ];
          const p: CameraPresetMode = validPresets.includes(args.preset)
            ? args.preset
            : 'overview';
          canvasRef.current?.applyCameraPreset(p);
          return { ok: true, preset: p };
        }
        if (Number.isFinite(Number(args.zoomFactor))) {
          canvasRef.current?.zoomBy(Number(args.zoomFactor));
          return { ok: true, zoomFactor: Number(args.zoomFactor) };
        }
        if (Number.isFinite(Number(args.orbitDegrees))) {
          canvasRef.current?.orbitByDegrees(Number(args.orbitDegrees));
          return { ok: true, orbitDegrees: Number(args.orbitDegrees) };
        }
        canvasRef.current?.applyCameraPreset('overview');
        return { ok: true, preset: 'overview' };
      }

      if (call.name === 'regenerate_photo') {
        const target = findNodeByQuery(nodesRef.current, String(args.targetTitleOrId || ''));
        if (!target) return { ok: false, error: 'Knoten für neues Foto nicht gefunden.' };
        const prompt = String(args.photoPrompt || target.photoPrompt).trim();
        const next = nodesRef.current.map((n) =>
          n.id === target.id
            ? { ...n, photoPrompt: prompt, imageLoading: true, imageError: false }
            : n
        );
        nodesRef.current = next;
        setNodes(next);
        fetchPhotoForNode(target.id, prompt);
        return { ok: true, target: target.title };
      }

      if (call.name === 'delete_nodes') {
        const targets = Array.isArray(args.targets) ? args.targets : [];
        const includeChildren = Boolean(args.includeChildren);
        const toRemove = new Set<string>();

        const collectDescendants = (parentId: string) => {
          nodesRef.current
            .filter((n) => n.parentId === parentId)
            .forEach((child) => {
              if (!toRemove.has(child.id)) {
                toRemove.add(child.id);
                collectDescendants(child.id);
              }
            });
        };

        targets.forEach((q: any) => {
          const found = findNodeByQuery(nodesRef.current, String(q));
          if (found) {
            toRemove.add(found.id);
            if (includeChildren) collectDescendants(found.id);
          }
        });

        const nextNodes = nodesRef.current.filter((n) => !toRemove.has(n.id));
        const nextEdges = edgesRef.current.filter(
          (e) => !toRemove.has(e.sourceId) && !toRemove.has(e.targetId)
        );
        nodesRef.current = nextNodes;
        edgesRef.current = nextEdges;
        setNodes(nextNodes);
        setEdges(nextEdges);
        return { ok: true, removedCount: toRemove.size };
      }

      if (call.name === 'clear_space') {
        nodesRef.current = [];
        edgesRef.current = [];
        setNodes([]);
        setEdges([]);
        return { ok: true, cleared: true };
      }

      return { ok: false, error: `Unbekannte Operation: ${call.name}` };
    },
    [fetchPhotoForNode]
  );

  // Initialize LiveVoiceClient once
  useEffect(() => {
    const client = new LiveVoiceClient({
      onStateChange: (next) => {
        setVoiceState(next);
        if (next === 'listening' || next === 'speaking') {
          setVoiceError(null);
        }
      },
      onTranscript: (speaker, chunk) => {
        if (!chunk) return;
        setWhisperSpeaker(speaker);
        setWhisperText((prev) => {
          const fresh = lastSpeakerRef.current !== speaker ? chunk.trim() : `${prev} ${chunk.trim()}`.trim();
          lastSpeakerRef.current = speaker;
          // Keep whisper caption clean and single-thought (~130 chars max)
          return fresh.length > 140 ? `…${fresh.slice(-136)}` : fresh;
        });

        if (whisperTimeoutRef.current !== null) {
          window.clearTimeout(whisperTimeoutRef.current);
        }
        whisperTimeoutRef.current = window.setTimeout(() => {
          setWhisperText('');
          lastSpeakerRef.current = null;
        }, 5200);
      },
      onToolCall: handleToolCall,
      onError: (msg) => {
        setVoiceError(msg);
      },
      onAudioLevel: (inLvl, outLvl) => {
        inputLevelRef.current = inLvl;
        outputLevelRef.current = outLvl;
      },
    });

    voiceClientRef.current = client;

    return () => {
      if (whisperTimeoutRef.current !== null) {
        window.clearTimeout(whisperTimeoutRef.current);
      }
      client.disconnect();
      voiceClientRef.current = null;
    };
  }, [handleToolCall]);

  const handleToggleVoice = useCallback(() => {
    const client = voiceClientRef.current;
    if (!client) return;
    if (voiceState === 'idle' || voiceState === 'error') {
      setVoiceError(null);
      client.connect();
    } else {
      client.disconnect();
      setWhisperText('');
    }
  }, [voiceState]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#080A0F] text-slate-100">
      {/* 100% Pure, Unobstructed 3D Photo Mindmap (Mouse Scroll / Orbit / Pan / Zoom Only) */}
      <SpatialCanvas3D
        ref={canvasRef}
        nodes={nodes}
        edges={edges}
        onToggleExpand={handleToggleExpand}
      />

      {/* Ultra-quiet unboxed wordmark (zero buttons, zero settings, zero chrome) */}
      <div className="pointer-events-none fixed top-6 left-7 z-20 select-none">
        <span className="font-display text-[15px] font-semibold tracking-tight text-slate-200/75">
          GRIDSPACE
        </span>
      </div>

      {/* Serene Empty Space Whisper (only visible if user clears the space by voice) */}
      {nodes.length === 0 && (
        <div className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center px-6">
          <p className="text-center font-display text-xl font-medium tracking-tight text-slate-400/75">
            Sprich ein Thema aus — dein 3D-Raum entsteht live
          </p>
        </div>
      )}

      {/* Sole Voice Presence Filament at Bottom Center */}
      <VoicePresence
        state={voiceState}
        inputLevelRef={inputLevelRef}
        outputLevelRef={outputLevelRef}
        whisperText={whisperText}
        whisperSpeaker={whisperSpeaker}
        errorText={voiceError}
        onToggleVoice={handleToggleVoice}
      />
    </main>
  );
}
