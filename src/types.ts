export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type SpatialLayoutMode =
  | 'constellation'
  | 'radial_sphere'
  | 'clusters'
  | 'timeline'
  | 'hierarchy'
  | 'ring';

export type CameraPresetMode =
  | 'overview'
  | 'top'
  | 'side'
  | 'inside'
  | 'closeup';

export interface SpatialNode {
  id: string;
  title: string;
  bullets: string[]; // 2-3 ultra-concise Stichpunkte
  details: string; // Rich text shown when the expandable window unfolds
  photoPrompt: string;
  imageUrl: string;
  imageLoading: boolean;
  imageError?: boolean;
  cluster: string;
  accentColor: string;
  scale: number; // 0.55 .. 2.2
  pos3D: Vec3;
  parentId?: string;
  expanded: boolean;
  createdAt: number;
}

export interface SpatialEdge {
  id: string;
  sourceId: string;
  targetId: string;
  kind: 'causal' | 'resonance';
}

export type VoiceConnectionState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'acting'
  | 'error';

export interface LiveToolCallMessage {
  type: 'tool_call';
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface LiveStateNodeSummary {
  id: string;
  title: string;
  cluster: string;
  scale: number;
  expanded: boolean;
  pos3D: Vec3;
  parentId?: string;
  bullets: string[];
}
