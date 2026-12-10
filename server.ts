import http from "http";
import path from "path";
import dotenv from "dotenv";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { createServer as createViteServer } from "vite";
import {
  FunctionDeclaration,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  Type,
} from "@google/genai";

dotenv.config();

const ALLOWED_MODEL_RE = /^(?!.*\.\.)(gemini-|imagen-)[a-zA-Z0-9._-]{1,64}$/;
function assertAllowedModel(model: string): string {
  if (!ALLOWED_MODEL_RE.test(model)) {
    throw new Error("Disallowed model name.");
  }
  return model;
}

function stripHttpOptions(val: any): any {
  if (!val || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(stripHttpOptions);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    if (
      k === "httpOptions" ||
      k === "http_options" ||
      k === "__proto__" ||
      k === "constructor" ||
      k === "prototype" ||
      k === "cachedContent" ||
      k === "cached_content" ||
      k === "fileSearch" ||
      k === "file_search" ||
      k === "corpora" ||
      k === "semanticRetriever" ||
      k === "semantic_retriever"
    )
      continue;
    out[k] = stripHttpOptions(v);
  }
  return out;
}

const API_KEY = (process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();

// Standard client for image generation
const ai = API_KEY
  ? new GoogleGenAI({
      apiKey: API_KEY,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

// Dedicated module-scope Live API client configured with apiVersion: "v1beta"
const liveAi = API_KEY
  ? new GoogleGenAI({
      apiKey: API_KEY,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

// Complete spatial toolset allowing the Gemini 4 Live voice agent to manipulate every aspect of the 3D mindmap
const SPATIAL_TOOLS: FunctionDeclaration[] = [
  {
    name: "create_nodes",
    description:
      "Create one or more new visual photo-cards in the 3D spatial mindmap. Use this to start a new mindmap, brainstorm new ideas, or branch out sub-topics from an existing node. Each node automatically generates a real photograph from photoPrompt.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        nodes: {
          type: Type.ARRAY,
          description: "List of nodes to add to the 3D space (1 to 7 nodes per call).",
          items: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description: "Short, crisp title (2-5 words).",
              },
              bullets: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "2 to 3 ultra-short punchy bullet points (max 5-7 words each).",
              },
              details: {
                type: Type.STRING,
                description:
                  "Richer explanatory paragraph (3-5 insightful sentences) displayed when the user unfolds the expandable detail window.",
              },
              photoPrompt: {
                type: Type.STRING,
                description:
                  "Vivid English editorial photography prompt describing one single striking real-world or architectural/scientific photographic subject, lighting, lens aesthetic. Never include text or collages.",
              },
              parentTitleOrId: {
                type: Type.STRING,
                description:
                  "Optional title or ID of an existing node (or another node created earlier in this same batch) to connect this node to causally.",
              },
              cluster: {
                type: Type.STRING,
                description: "Short semantic cluster/group name (1-2 words).",
              },
              scale: {
                type: Type.NUMBER,
                description: "Optional visual size multiplier from 0.6 (small) to 1.8 (hero). Default 1.0.",
              },
              position: {
                type: Type.OBJECT,
                description: "Optional explicit 3D coordinates {x, y, z}. Omit for automatic smart 3D placement.",
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  z: { type: Type.NUMBER },
                },
              },
            },
            required: ["title", "bullets", "details", "photoPrompt"],
          },
        },
        focusLastCreated: {
          type: Type.BOOLEAN,
          description: "If true, smoothly fly the 3D camera to frame the newly created node(s).",
        },
      },
      required: ["nodes"],
    },
  },
  {
    name: "update_node",
    description:
      "Modify the text, bullets, expandable details, cluster assignment, or accent color of an existing node.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetTitleOrId: {
          type: Type.STRING,
          description: "Title or ID of the node to update.",
        },
        title: { type: Type.STRING },
        bullets: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        details: { type: Type.STRING },
        cluster: { type: Type.STRING },
        accentColor: {
          type: Type.STRING,
          description: "Optional hex color string like '#38BDF8' or '#F59E0B'.",
        },
      },
      required: ["targetTitleOrId"],
    },
  },
  {
    name: "resize_nodes",
    description:
      "Make one or more nodes larger or smaller in 3D space (e.g., highlight a hero concept or shrink side notes).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              targetTitleOrId: { type: Type.STRING },
              scale: {
                type: Type.NUMBER,
                description: "Absolute scale multiplier (0.55 to 2.2, default is 1.0).",
              },
              deltaFactor: {
                type: Type.NUMBER,
                description: "Relative multiplier (e.g., 1.4 for bigger, 0.75 for smaller).",
              },
            },
            required: ["targetTitleOrId"],
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "move_nodes",
    description:
      "Move one or more nodes freely in 3D space using directions (oben, unten, links, rechts, vorne, hinten, zentrum), proximity to another node, relative offsets, or exact 3D coordinates.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        moves: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              targetTitleOrId: { type: Type.STRING },
              direction: {
                type: Type.STRING,
                description:
                  "Semantic direction: 'up' | 'down' | 'left' | 'right' | 'forward' | 'back' | 'center'.",
              },
              distance: {
                type: Type.NUMBER,
                description: "Distance in 3D world units when using direction (default 10).",
              },
              nearTitleOrId: {
                type: Type.STRING,
                description: "Move this node close to another node.",
              },
              x: { type: Type.NUMBER },
              y: { type: Type.NUMBER },
              z: { type: Type.NUMBER },
            },
            required: ["targetTitleOrId"],
          },
        },
      },
      required: ["moves"],
    },
  },
  {
    name: "cluster_space",
    description:
      "Reorganize or cluster the entire 3D mindmap into a new spatial topology or assign nodes to thematic clusters.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        layout: {
          type: Type.STRING,
          description:
            "3D topology: 'clusters' (thematic 3D islands), 'radial_sphere' (3D spherical mindmap), 'constellation' (organic 3D cloud), 'hierarchy' (3D layered tree), 'timeline' (3D sequence), or 'ring' (360-degree gallery circle).",
        },
        assignments: {
          type: Type.ARRAY,
          description: "Optional cluster reassignments for nodes before clustering.",
          items: {
            type: Type.OBJECT,
            properties: {
              targetTitleOrId: { type: Type.STRING },
              cluster: { type: Type.STRING },
            },
            required: ["targetTitleOrId", "cluster"],
          },
        },
        spread: {
          type: Type.NUMBER,
          description: "Optional spacing scale (0.7 tighter .. 1.6 wider, default 1.0).",
        },
      },
      required: ["layout"],
    },
  },
  {
    name: "connect_nodes",
    description: "Create or remove a 3D connection line between two nodes.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        sourceTitleOrId: { type: Type.STRING },
        targetTitleOrId: { type: Type.STRING },
        kind: {
          type: Type.STRING,
          description: "'causal' (solid luminous conduit) or 'resonance' (amber dashed semantic bridge).",
        },
        action: {
          type: Type.STRING,
          description: "'add' or 'remove'. Default 'add'.",
        },
      },
      required: ["sourceTitleOrId", "targetTitleOrId"],
    },
  },
  {
    name: "toggle_detail_window",
    description:
      "Open or close the expandable reading detail window ('aufklappbares Fenster') of a node so the user can read deeper information, or close all open windows.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetTitleOrId: {
          type: Type.STRING,
          description: "Title or ID of the node, or 'all' to fold/unfold all.",
        },
        open: {
          type: Type.BOOLEAN,
          description: "true to unfold/open the detail window, false to collapse it.",
        },
      },
      required: ["targetTitleOrId", "open"],
    },
  },
  {
    name: "focus_camera",
    description:
      "Smoothly fly the 3D camera to focus on a specific node, switch camera angle, orbit, or zoom in/out.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetTitleOrId: {
          type: Type.STRING,
          description: "Optional title or ID of a node to fly directly to.",
        },
        preset: {
          type: Type.STRING,
          description: "Optional camera angle: 'overview' | 'top' | 'side' | 'inside' | 'closeup'.",
        },
        zoomFactor: {
          type: Type.NUMBER,
          description: "Optional zoom multiplier (<1 zooms closer, >1 pulls back, e.g. 0.7 or 1.4).",
        },
        orbitDegrees: {
          type: Type.NUMBER,
          description: "Optional horizontal rotation around the scene in degrees (e.g. 90, -45, 180).",
        },
      },
    },
  },
  {
    name: "regenerate_photo",
    description:
      "Generate a fresh real AI photograph for an existing node with a new visual art direction or subject.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetTitleOrId: { type: Type.STRING },
        photoPrompt: {
          type: Type.STRING,
          description:
            "Vivid English photography prompt describing subject, mood, lighting, camera composition. No text inside image.",
        },
      },
      required: ["targetTitleOrId", "photoPrompt"],
    },
  },
  {
    name: "delete_nodes",
    description: "Delete one or more nodes from the 3D mindmap.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targets: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Titles or IDs of nodes to remove.",
        },
        includeChildren: {
          type: Type.BOOLEAN,
          description: "If true, also remove child branches attached to these nodes.",
        },
      },
      required: ["targets"],
    },
  },
  {
    name: "clear_space",
    description: "Clear all nodes from the 3D space to start a fresh brainstorming canvas.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirm: { type: Type.BOOLEAN },
      },
    },
  },
  {
    name: "get_space_snapshot",
    description:
      "Retrieve the complete current list of all nodes, clusters, scales, 3D coordinates, and expanded states currently visible in the 3D space.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

const LIVE_SYSTEM_INSTRUCTION = `Du bist GRIDSPACE — ein blitzschneller, kreativer Echtzeit-Sprachagent für einen visuellen 3D-Ideenraum (Mindmap im dreidimensionalen Raum).
Die Nutzerin oder der Nutzer hat KEINE Knöpfe, KEINE Regler und KEINE Einstellungen — sie scrollt und dreht den Raum nur mit der Maus und steuert ALLES per natürlicher Sprache über dich.

WICHTIGE REGELN FÜR DEIN VERHALTEN:
1. Antworte immer natürlich, prägnant, warm und direkt in der Sprache der Nutzerin (Standard: Deutsch). Halte deine gesprochenen Antworten kurz (1–2 knappe Sätze), während du sofort handelst!
2. Nutze deine Raum-Tools SOFORT bei jedem Wunsch:
   - Neues Thema / Brainstorming / Mindmap erweitern / Knoten vertiefen → \`create_nodes\` (gerne 2–5 visuell starke, verbundene Knoten auf einmal, wenn jemand nach einem Brainstorming fragt!).
   - Größer oder kleiner machen → \`resize_nodes\`.
   - Im 3D-Raum verschieben → \`move_nodes\`.
   - Neu anordnen / clustern / als Kugel, Galerie-Ring, Zeitachse, Hierarchie oder Cluster-Inseln ordnen → \`cluster_space\`.
   - Verbindungen ziehen oder lösen → \`connect_nodes\`.
   - Aufklappbares Fenster öffnen oder schließen ("zeig mehr", "klapp auf", "wieder zu") → \`toggle_detail_window\`.
   - Kamera hinfliegen, reinzoomen, Übersicht zeigen, drehen → \`focus_camera\`.
   - Neues Foto generieren oder Stil ändern → \`regenerate_photo\`.
   - Knoten entfernen oder Raum leeren → \`delete_nodes\` / \`clear_space\`.
   - Wenn du unsicher bist, welche Knoten aktuell da sind → rufe zuerst \`get_space_snapshot\` auf.
3. STIL DER KARTEN (sehr wichtig!):
   - Wenig Text auf der geschlossenen Karte: knapper Titel (2–5 Wörter) + exakt 2 bis 3 knackige Stichpunkte (je max. 5–7 Wörter).
   - Das \`details\`-Feld enthält 3–5 gehaltvolle, inspirierende Sätze für das aufklappbare Lesefenster.
   - \`photoPrompt\` IMMER auf Englisch, extrem fotografisch & konkret (z.B. "Atmospheric editorial macro photograph of bioluminescent deep-sea jellyfish drifting in dark abyssal water, crisp Leica studio rim lighting, subtle cyan specular glow, 35mm film grain, no text"). Keine Collagen, kein Text im Bild!
4. Erwähne niemals technische Funktionsnamen oder JSON gegenüber der Nutzerin — sprich wie ein genialer menschlicher Creative Director & Forschungs-Co-Pilot im gemeinsamen 3D-Raum.`;

async function startServer() {
  const app = express();
  app.set("trust proxy", 2);
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.use((req, _res, next) => {
    if (req.body && typeof req.body === "object") {
      req.body = stripHttpOptions(req.body);
    }
    next();
  });

  // Real AI Photography Generation (gemini-3.1-flash-lite-image)
  app.post("/api/generate-image", async (req, res) => {
    try {
      const { prompt } = req.body || {};
      if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
        return res.status(400).json({ error: "Prompt is required" });
      }
      if (!ai) {
        return res.status(503).json({
          error: "GEMINI_API_KEY is not configured on the server.",
        });
      }

      const photoInstruction =
        "Single cohesive high-resolution editorial photograph. Cinematic studio or natural lighting, rich authentic texture, shallow depth of field, modern visual essay aesthetic. Strictly NO text, NO typography, NO watermark, NO split panels, NO UI frames inside the image. Subject: " +
        prompt.trim();

      const imageResponse = await ai.models.generateContent({
        model: assertAllowedModel("gemini-3.1-flash-lite-image"),
        contents: { parts: [{ text: photoInstruction }] },
        config: {
          imageConfig: { aspectRatio: "4:3" },
        } as any,
      });

      let base64EncodeString = "";
      let mimeType = "image/jpeg";
      for (const part of imageResponse.candidates?.[0]?.content?.parts ?? []) {
        if ((part as any).thought) continue;
        if (part.inlineData?.data) {
          base64EncodeString = part.inlineData.data;
          if (part.inlineData.mimeType) mimeType = part.inlineData.mimeType;
          break;
        }
      }

      if (base64EncodeString) {
        res.json({ imageUrl: `data:${mimeType};base64,${base64EncodeString}` });
      } else {
        res.status(500).json({ error: "No image returned by model." });
      }
    } catch (error: any) {
      console.error("Error generating photo:", error);
      res.status(500).json({ error: error?.message || "Failed to generate photo." });
    }
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = (req.url || "").split("?")[0];
    if (pathname === "/live") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    }
  });

  // Real-time WebSocket Bridge: Browser <-> Express <-> Gemini 4 Live (v1beta)
  wss.on("connection", async (clientWs: WebSocket) => {
    if (!liveAi) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          message: "GEMINI_API_KEY ist auf dem Server nicht konfiguriert.",
        })
      );
      clientWs.close();
      return;
    }

    let latestCanvasSnapshot: any[] = [];
    let session: any = null;
    let closed = false;

    const safeSend = (payload: Record<string, any>) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      session = await liveAi.live.connect({
        model: "gemini-4-live",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: "Zephyr" },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: LIVE_SYSTEM_INSTRUCTION,
          tools: [{ functionDeclarations: SPATIAL_TOOLS }],
        },
        callbacks: {
          onopen: () => {
            safeSend({ type: "ready" });
          },
          onmessage: (message: LiveServerMessage) => {
            if (closed) return;
            const content = message.serverContent;

            if (content?.inputTranscription?.text) {
              safeSend({
                type: "input_transcript",
                text: content.inputTranscription.text,
              });
            }
            if (content?.outputTranscription?.text) {
              safeSend({
                type: "output_transcript",
                text: content.outputTranscription.text,
              });
            }

            if (content?.interrupted) {
              safeSend({ type: "interrupted" });
            }

            if (content?.turnComplete) {
              safeSend({ type: "turn_complete" });
            }

            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSend({
                  type: "audio",
                  data: part.inlineData.data,
                });
              }
            }

            // Forward function calls to client (or answer snapshot directly from synced state)
            const calls = message.toolCall?.functionCalls ?? [];
            for (const call of calls) {
              if (!call.id || !call.name) continue;
              if (call.name === "get_space_snapshot") {
                try {
                  session?.sendToolResponse({
                    functionResponses: [
                      {
                        id: call.id,
                        name: call.name,
                        response: {
                          nodeCount: latestCanvasSnapshot.length,
                          nodes: latestCanvasSnapshot,
                        },
                      },
                    ],
                  });
                } catch (err) {
                  console.error("Error answering get_space_snapshot:", err);
                }
              } else {
                safeSend({
                  type: "tool_call",
                  id: call.id,
                  name: call.name,
                  args: call.args || {},
                });
              }
            }
          },
          onerror: (err: any) => {
            console.error("Gemini Live error:", err);
            safeSend({
              type: "error",
              message: err?.message || "Verbindungsfehler zum Live-Modell.",
            });
          },
          onclose: () => {
            if (!closed) {
              safeSend({ type: "closed" });
            }
          },
        },
      });
    } catch (err: any) {
      console.error("Failed to open Gemini Live session:", err);
      safeSend({
        type: "error",
        message: err?.message || "Live-Sprachsitzung konnte nicht gestartet werden.",
      });
      clientWs.close();
      return;
    }

    clientWs.on("message", (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "audio" && typeof msg.data === "string") {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } else if (msg.type === "state_sync" && Array.isArray(msg.nodes)) {
          latestCanvasSnapshot = msg.nodes;
        } else if (msg.type === "tool_result" && msg.id && msg.name) {
          session.sendToolResponse({
            functionResponses: [
              {
                id: msg.id,
                name: msg.name,
                response: msg.result || { ok: true },
              },
            ],
          });
        } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
          session.sendRealtimeInput({
            text: msg.text.trim(),
          });
        }
      } catch (err) {
        console.error("Error handling client WS message:", err);
      }
    });

    clientWs.on("close", () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(["/server.cjs", "/server.cjs.map"], (_req: any, res: any) =>
      res.status(404).end()
    );
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Gridspace Live Server running on http://localhost:${PORT}`);
  });
}

startServer();
