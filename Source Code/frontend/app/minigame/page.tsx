"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";

const BLOCK_NAMES = ["Air","Grass","Dirt","Stone","Bedrock","Wood","Sand","Water","Leaves","Coal Ore","Iron Ore","Gold Ore","Diamond Ore","Gravel","Snow","Clay"];
const BLOCK_COLORS: [number,number,number][] = [
  [0,0,0],[0.3,0.7,0.2],[0.55,0.35,0.15],[0.5,0.5,0.5],[0.2,0.2,0.2],
  [0.45,0.3,0.1],[0.85,0.8,0.5],[0.2,0.4,0.8],[0.15,0.55,0.15],
  [0.3,0.3,0.3],[0.6,0.5,0.35],[0.7,0.6,0.2],[0.3,0.6,0.7],
  [0.45,0.4,0.35],[0.95,0.95,0.95],[0.6,0.55,0.45],
];
const HOTBAR_BLOCKS = [1, 2, 3, 5, 6, 8, 9, 10, 12];

// eslint-disable-next-line @typescript-eslint/no-unused-vars
interface _VoxelWorld {
  get_mesh(subdiv: number): Float32Array;
  chunks_loaded(): number;
  set_block(x: number, y: number, z: number, block: number): void;
  get_block_at(x: number, y: number, z: number): number;
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): Float32Array;
}

function drawBlockPreview(ctx: CanvasRenderingContext2D, blockId: number, size: number) {
  const c = BLOCK_COLORS[blockId] || [0.5, 0.5, 0.5];
  const r = Math.round(c[0] * 255);
  const g = Math.round(c[1] * 255);
  const b = Math.round(c[2] * 255);
  const s = size * 0.7;
  const ox = (size - s) / 2;
  const oy = (size - s) / 2;
  const d = s * 0.2;
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(ox + d, oy, s - d, s - d);
  ctx.fillStyle = `rgb(${Math.round(r * 0.6)},${Math.round(g * 0.6)},${Math.round(b * 0.6)})`;
  ctx.fillRect(ox, oy + d, d, s - d);
  ctx.fillRect(ox + d, oy + s - d, s - d, d);
  ctx.fillStyle = `rgb(${Math.min(255, Math.round(r * 1.3))},${Math.min(255, Math.round(g * 1.3))},${Math.min(255, Math.round(b * 1.3))})`;
  ctx.fillRect(ox + d, oy + d, s - d * 2, s - d * 2);
  ctx.strokeStyle = "rgba(0,0,0,0.3)";
  ctx.lineWidth = 1;
  ctx.strokeRect(ox, oy, s, s);
}

export default function MinigamePage() {
  const router = useRouter();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [hotbar, setHotbar] = useState(HOTBAR_BLOCKS);
  const [selected, setSelected] = useState(0);
  const [pointerLocked, setPointerLocked] = useState(false);
  const [graphicsLevel, setGraphicsLevel] = useState<1 | 4 | 16>(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Build score: every block placed feeds the shop crossover — each
  // BUILD_SCORE_PER_REWARD placed blocks converts into reward points via the
  // "add-reward-points" event handled by RewardsContext.
  const [blocksPlaced, setBlocksPlaced] = useState(0);
  const [highScore, setHighScore] = useState(0);
  const [leaderboard, setLeaderboard] = useState<Array<{ rank: number; username: string; blocks: number }>>([]);
  const [submittedScore, setSubmittedScore] = useState(false);
  const blocksPlacedRef = useRef(0);
  const rewardedMilestoneRef = useRef(0);
  const selectedRef = useRef(0);
  const graphicsLevelRef = useRef(1);
  const rebuildRef = useRef<((subdiv: number) => void) | null>(null);
  const hotbarCanvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);

  const BLOCKS_PER_REWARD = 100;
  const POINTS_PER_MILESTONE = 50;

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem("frostcraft_best_builds"));
      if (Number.isFinite(saved) && saved > 0) setHighScore(Math.trunc(saved));
    } catch {}
    // Public leaderboard from the Go backend.
    fetch("/api/minigame/leaderboard")
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setLeaderboard(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, []);

  // Submit the current best to the Go-backed leaderboard once the user has a
  // session (best-effort; the game keeps working offline either way).
  const submitScore = useCallback(async (blocks: number) => {
    try {
      const { goFetch } = await import("@/lib/goFetch");
      const res = await goFetch("/api/minigame/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blocks }),
      });
      if (!res.ok) return;
      setSubmittedScore(true);
      const lb = await fetch("/api/minigame/leaderboard").then((r) => (r.ok ? r.json() : []));
      setLeaderboard(Array.isArray(lb) ? lb : []);
    } catch {}
  }, []);

  const registerBlockPlaced = useCallback(() => {
    blocksPlacedRef.current += 1;
    const placed = blocksPlacedRef.current;
    setBlocksPlaced(placed);
    if (placed >= (rewardedMilestoneRef.current + 1) * BLOCKS_PER_REWARD) {
      rewardedMilestoneRef.current = Math.floor(placed / BLOCKS_PER_REWARD);
      window.dispatchEvent(new CustomEvent("add-reward-points", { detail: POINTS_PER_MILESTONE }));
      window.dispatchEvent(new CustomEvent("notify", {
        detail: `Build milestone! ${rewardedMilestoneRef.current * BLOCKS_PER_REWARD} blocks placed — ${POINTS_PER_MILESTONE} rewards points added.`,
      }));
    }
    try {
      const saved = Number(localStorage.getItem("frostcraft_best_builds")) || 0;
      if (placed > saved) {
        localStorage.setItem("frostcraft_best_builds", String(placed));
        setHighScore(placed);
      }
      // The Frostbite OS share card reads this for the session total.
      localStorage.setItem("frostcraft_session_builds", String(placed));
    } catch {}
  }, []);

  const drawHotbar = useCallback(() => {
    hotbarCanvasRefs.current.forEach((cvs, i) => {
      if (!cvs) return;
      const ctx = cvs.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, 48, 48);
      drawBlockPreview(ctx, hotbar[i], 48);
      if (i === selected) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 3;
        ctx.strokeRect(1, 1, 46, 46);
      }
    });
  }, [hotbar, selected]);

  useEffect(() => { drawHotbar(); }, [drawHotbar]);

  useEffect(() => {
    graphicsLevelRef.current = graphicsLevel;
    rebuildRef.current?.(graphicsLevel);
  }, [graphicsLevel]);

  useEffect(() => {
    let destroyed = false;

    async function init() {
      if (destroyed) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const canvasEl = canvas;

      console.log("[minigame] Loading WASM...");
      const resp = await fetch("/minigame_bg.wasm");
      // A 404 answers with an HTML body — passing that to
      // WebAssembly.instantiate only produces a cryptic compile error.
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}: ${resp.statusText} for /minigame_bg.wasm`);
      }
      const bytes = await resp.arrayBuffer();
      console.log("[minigame] WASM loaded, size:", bytes.byteLength);

      const importObject = {
        wbg: {
          __wbindgen_throw: (arg0: number, arg1: number) => {
            const msg = new TextDecoder().decode(new Uint8Array(wasmMem.buffer, arg0, arg1));
            throw new Error(msg);
          },
        },
      };

      const result = await WebAssembly.instantiate(bytes, importObject);
      if (destroyed) return;
      const wasm = result.instance.exports as Record<string, (...args: unknown[]) => unknown>;
      const wasmMem = wasm.memory as unknown as WebAssembly.Memory;
      console.log("[minigame] WASM instantiated, exports:", Object.keys(wasm));

      let cachedDV: DataView | null = null;
      function getDataView(): DataView {
        if (!cachedDV || cachedDV.buffer !== wasmMem.buffer) cachedDV = new DataView(wasmMem.buffer);
        return cachedDV;
      }

      class VoxelWorldImpl {
        ptr: number;
        constructor(seed: number) {
          this.ptr = ((wasm.voxelworld_new as (s: number) => number)(seed)) >>> 0;
        }
        free() {
          if (this.ptr !== 0) {
            (wasm.__wbg_voxelworld_free as (p: number, a: number) => void | undefined)?.(this.ptr, 1);
            this.ptr = 0;
          }
        }
        get_mesh(subdiv: number): Float32Array {
          const retptr = (wasm.__wbindgen_add_to_stack_pointer as (n: number) => number)(-16);
          (wasm.voxelworld_get_mesh as (r: number, p: number, s: number) => void)(retptr, this.ptr, subdiv);
          const dv = getDataView();
          const ptr = dv.getInt32(retptr + 0, true) >>> 0;
          const len = dv.getInt32(retptr + 4, true);
          const f32 = new Float32Array(wasmMem.buffer, ptr, len).slice();
          (wasm.__wbindgen_export_0 as (p: number, s: number, a: number) => void)(ptr, len * 4, 4);
          (wasm.__wbindgen_add_to_stack_pointer as (n: number) => number)(16);
          return f32;
        }
        chunks_loaded(): number { return ((wasm.voxelworld_chunks_loaded as (p: number) => number)(this.ptr)) >>> 0; }
        set_block(x: number, y: number, z: number, block: number) {
          (wasm.voxelworld_set_block as (p: number, x: number, y: number, z: number, b: number) => void)(this.ptr, x, y, z, block);
        }
        get_block_at(x: number, y: number, z: number): number {
          return ((wasm.voxelworld_get_block_at as (p: number, x: number, y: number, z: number) => number)(this.ptr, x, y, z)) >>> 0;
        }
        raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): Float32Array {
          const retptr = (wasm.__wbindgen_add_to_stack_pointer as (n: number) => number)(-16);
          (wasm.voxelworld_raycast as (r: number, p: number, ...args: unknown[]) => void)(retptr, this.ptr, ox, oy, oz, dx, dy, dz, max);
          const dv = getDataView();
          const ptr = dv.getInt32(retptr + 0, true) >>> 0;
          const len = dv.getInt32(retptr + 4, true);
          const f32 = new Float32Array(wasmMem.buffer, ptr, len).slice();
          (wasm.__wbindgen_export_0 as (p: number, s: number, a: number) => void)(ptr, len * 4, 4);
          (wasm.__wbindgen_add_to_stack_pointer as (n: number) => number)(16);
          return f32;
        }
      }

      const world = new VoxelWorldImpl(42);
      console.log("[minigame] Chunks loaded:", world.chunks_loaded());

      const gl = (canvasEl.getContext("webgl2") || canvasEl.getContext("webgl")) as WebGLRenderingContext;
      if (!gl) return;

      const vsSource = `attribute vec3 aPos; attribute vec3 aNorm; attribute vec3 aCol;
        uniform mat4 uMVP; varying vec3 vCol; varying vec3 vNorm; varying float vFog;
        void main(){ gl_Position=uMVP*vec4(aPos,1.0); vCol=aCol; vNorm=aNorm;
        vFog=clamp(length(aPos-vec3(24,30,24))/80.0,0.0,1.0); }`;
      const fsSource = `precision mediump float; varying vec3 vCol; varying vec3 vNorm; varying float vFog;
        void main(){ vec3 light=normalize(vec3(0.4,0.8,0.3)); float diff=max(dot(vNorm,light),0.25);
        vec3 c=vCol*diff; c=mix(c,vec3(0.53,0.81,0.92),vFog*vFog); gl_FragColor=vec4(c,1.0); }`;

      function mkShader(type: number, src: string) {
        const s = gl!.createShader(type)!;
        gl!.shaderSource(s, src);
        gl!.compileShader(s);
        return s;
      }
      const vs = mkShader(gl.VERTEX_SHADER, vsSource);
      const fs = mkShader(gl.FRAGMENT_SHADER, fsSource);
      const prog = gl.createProgram()!;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.useProgram(prog);

      let mesh = world.get_mesh(graphicsLevelRef.current);
      const F = 9;
      let verts = mesh.length / F;
      console.log("[minigame] Mesh vertices:", verts);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);

      rebuildRef.current = (subdiv: number) => {
        mesh = world.get_mesh(subdiv);
        verts = mesh.length / F;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
      };

      const aPos = gl.getAttribLocation(prog, "aPos");
      const aNorm = gl.getAttribLocation(prog, "aNorm");
      const aCol = gl.getAttribLocation(prog, "aCol");
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, F * 4, 0);
      gl.enableVertexAttribArray(aNorm);
      gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, F * 4, 12);
      gl.enableVertexAttribArray(aCol);
      gl.vertexAttribPointer(aCol, 3, gl.FLOAT, false, F * 4, 24);

      const uMVP = gl.getUniformLocation(prog, "uMVP");
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0.53, 0.81, 0.92, 1.0);

      let camX = 24, camY = 50, camZ = 40;
      let yaw = -0.6, pitch = -0.3;
      let velY = 0;
      let onGround = false;
      const GRAVITY = -28;
      const JUMP_VEL = 9;
      const MOVE_SPEED = 5;
      const EYE_HEIGHT = 2.8;
      const PLAYER_W = 0.3;
      const PLAYER_H = 3.0;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const SPAWN_X = 24, SPAWN_Y = 50, SPAWN_Z = 40;
      const keys: Record<string, boolean> = {};
      const fov = 70 * Math.PI / 180;

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvasEl.width = window.innerWidth * dpr;
        canvasEl.height = window.innerHeight * dpr;
        gl.viewport(0, 0, canvasEl.width, canvasEl.height);
      }
      resize();
      window.addEventListener("resize", resize);

      let mouseDX = 0, mouseDY = 0;
      function onMouse(e: MouseEvent) {
        if (document.pointerLockElement === canvasEl) {
          mouseDX += e.movementX;
          mouseDY += e.movementY;
        }
      }
      function onMouseDown(e: MouseEvent) {
        if (document.pointerLockElement !== canvasEl) {
          canvasEl.requestPointerLock();
          return;
        }
        const fx = Math.cos(yaw) * Math.cos(pitch);
        const fy = Math.sin(pitch);
        const fz = Math.sin(yaw) * Math.cos(pitch);
        const hit = world.raycast(camX, camY + EYE_HEIGHT, camZ, fx, fy, fz, 8);
        if (hit.length >= 7 && hit[0] >= 0) {
          if (e.button === 0) {
            world.set_block(hit[0], hit[1], hit[2], 0);
            mesh = world.get_mesh(graphicsLevelRef.current);
            verts = mesh.length / F;
            gl.bindBuffer(gl.ARRAY_BUFFER, buf);
            gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
          } else if (e.button === 2) {
            const blockType = hotbar[selectedRef.current];
            const px = hit[3], py = hit[4], pz = hit[5];
            if (blockType !== 7 || world.get_block_at(px, py, pz) !== 7) {
              world.set_block(px, py, pz, blockType);
              registerBlockPlaced();
              mesh = world.get_mesh(graphicsLevelRef.current);
              verts = mesh.length / F;
              gl.bindBuffer(gl.ARRAY_BUFFER, buf);
              gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
            }
          }
        }
      }
      const onClick = () => { if (document.pointerLockElement !== canvasEl) canvasEl.requestPointerLock(); };
      const onContextMenu = (e: Event) => e.preventDefault();
      canvasEl.addEventListener("click", onClick);
      canvasEl.addEventListener("mousedown", onMouseDown);
      canvasEl.addEventListener("contextmenu", onContextMenu);
      document.addEventListener("mousemove", onMouse);

      const onPointerLockChange = () => {
        const locked = document.pointerLockElement === canvasEl;
        setPointerLocked(locked);
      };
      document.addEventListener("pointerlockchange", onPointerLockChange);

      function onKeyDown(e: KeyboardEvent) {
        if (e.code === "ArrowUp" || e.code === "ArrowDown" || e.code === "ArrowLeft" || e.code === "ArrowRight" || e.code === "Space") e.preventDefault();
        keys[e.code] = true;
        if (e.code >= "Digit1" && e.code <= "Digit9") {
          const idx = parseInt(e.code.charAt(5)) - 1;
          setSelected(idx);
          selectedRef.current = idx;
        }
      }
      function onKeyUp(e: KeyboardEvent) { keys[e.code] = false; }
      function onWheel(e: WheelEvent) {
        let idx = selectedRef.current;
        if (e.deltaY > 0) idx = (idx + 1) % hotbar.length;
        else idx = (idx - 1 + hotbar.length) % hotbar.length;
        setSelected(idx);
        selectedRef.current = idx;
      }
      document.addEventListener("keydown", onKeyDown);
      document.addEventListener("keyup", onKeyUp);
      document.addEventListener("wheel", onWheel);

      const _projOut = new Float32Array(16);
      const _viewOut = new Float32Array(16);
      const _mvpOut = new Float32Array(16);
      const projMat = (aspect: number) => {
        const f = 1 / Math.tan(fov / 2);
        const near = 1.0;
        const far = 200;
        const nf = near + far;
        const range = near - far;
        _projOut[0] = f / aspect; _projOut[1] = 0; _projOut[2] = 0; _projOut[3] = 0;
        _projOut[4] = 0; _projOut[5] = f; _projOut[6] = 0; _projOut[7] = 0;
        _projOut[8] = 0; _projOut[9] = 0; _projOut[10] = nf / range; _projOut[11] = -1;
        _projOut[12] = 0; _projOut[13] = 0; _projOut[14] = (2 * near * far) / range; _projOut[15] = 0;
        return _projOut;
      };
      const viewMat = () => {
        const eyeY = camY + EYE_HEIGHT;
        const fx = Math.cos(yaw) * Math.cos(pitch);
        const fy = Math.sin(pitch);
        const fz = Math.sin(yaw) * Math.cos(pitch);
        const ux = 0, uy = 1, uz = 0;
        let rx = fy * uz - fz * uy;
        let ry = fz * ux - fx * uz;
        let rz = fx * uy - fy * ux;
        const l = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
        rx /= l; ry /= l; rz /= l;
        const upx = ry * fz - rz * fy;
        const upy = rz * fx - rx * fz;
        const upz = rx * fy - ry * fx;
        _viewOut[0] = rx; _viewOut[1] = upx; _viewOut[2] = -fx; _viewOut[3] = 0;
        _viewOut[4] = ry; _viewOut[5] = upy; _viewOut[6] = -fy; _viewOut[7] = 0;
        _viewOut[8] = rz; _viewOut[9] = upz; _viewOut[10] = -fz; _viewOut[11] = 0;
        _viewOut[12] = -(rx * camX + ry * eyeY + rz * camZ);
        _viewOut[13] = -(upx * camX + upy * eyeY + upz * camZ);
        _viewOut[14] = (fx * camX + fy * eyeY + fz * camZ);
        _viewOut[15] = 1;
        return _viewOut;
      };
      const mul4 = (a: Float32Array, b: Float32Array) => {
        for (let i = 0; i < 4; i++)
          for (let j = 0; j < 4; j++)
            _mvpOut[j * 4 + i] = a[i] * b[j * 4] + a[4 + i] * b[j * 4 + 1] + a[8 + i] * b[j * 4 + 2] + a[12 + i] * b[j * 4 + 3];
        return _mvpOut;
      };

      function isSolid(x: number, y: number, z: number): boolean {
        const b = world.get_block_at(Math.floor(x), Math.floor(y), Math.floor(z));
        return b !== 0 && b !== 7;
      }

      function collides(px: number, py: number, pz: number): boolean {
        const minX = Math.floor(px - PLAYER_W);
        const maxX = Math.floor(px + PLAYER_W);
        const minY = Math.floor(py);
        const maxY = Math.floor(py + PLAYER_H);
        const minZ = Math.floor(pz - PLAYER_W);
        const maxZ = Math.floor(pz + PLAYER_W);
        for (let bx = minX; bx <= maxX; bx++) {
          for (let by = minY; by <= maxY; by++) {
            for (let bz = minZ; bz <= maxZ; bz++) {
              const block = world.get_block_at(bx, by, bz);
              if (block !== 0 && block !== 7) {
                return true;
              }
            }
          }
        }
        return false;
      }

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      function pushOut(px: number, py: number, pz: number): [number, number, number] {
        const x = px;
        let y = py;
        const z = pz;
        for (let iter = 0; iter < 20; iter++) {
          if (!isSolid(x, y, z) && !isSolid(x, y + EYE_HEIGHT, z)) break;
          y += 1;
        }
        if (isSolid(x, y, z) || isSolid(x, y + EYE_HEIGHT, z)) {
          y = findSpawnY(Math.floor(x), Math.floor(z));
        }
        return [x, y, z];
      }

      function findSpawnY(x: number, z: number): number {
        for (let y = 63; y >= 0; y--) {
          if (!isSolid(x, y, z) && !isSolid(x, y + 1, z) && isSolid(x, y - 1, z)) return y;
        }
        return 40;
      }

      camY = findSpawnY(camX, camZ);

      let last = performance.now();
      function cleanup() {
        window.removeEventListener("resize", resize);
        document.removeEventListener("mousemove", onMouse);
        canvasEl.removeEventListener("click", onClick);
        canvasEl.removeEventListener("mousedown", onMouseDown);
        canvasEl.removeEventListener("contextmenu", onContextMenu);
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("keyup", onKeyUp);
        document.removeEventListener("wheel", onWheel);
        document.removeEventListener("pointerlockchange", onPointerLockChange);
        if (document.pointerLockElement === canvasEl) document.exitPointerLock();
        world.free();
        gl.deleteBuffer(buf);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        gl.deleteProgram(prog);
        const ext = gl.getExtension("WEBGL_lose_context");
        ext?.loseContext();
      }

      cleanupRef.current = cleanup;

      function frame() {
        if (destroyed) { cleanup(); cleanupRef.current = null; return; }
        const now = performance.now();
        const dt = Math.min((now - last) / 1000, 0.1);
        last = now;

        yaw += mouseDX * 0.002;
        pitch -= mouseDY * 0.002;
        pitch = Math.max(-1.5, Math.min(1.5, pitch));
        mouseDX = 0;
        mouseDY = 0;

        if (camY < -10) {
          camX = SPAWN_X;
          camY = findSpawnY(SPAWN_X, SPAWN_Z);
          camZ = SPAWN_Z;
          velY = 0;
        }

        velY += GRAVITY * dt;
        if (keys["Space"] && onGround) {
          velY = JUMP_VEL;
          onGround = false;
        }

        const moveX = Math.cos(yaw);
        const moveZ = Math.sin(yaw);
        let dx = 0, dz = 0;
        if (keys["KeyW"] || keys["ArrowUp"]) { dx += moveX; dz += moveZ; }
        if (keys["KeyS"] || keys["ArrowDown"]) { dx -= moveX; dz -= moveZ; }
        if (keys["KeyA"] || keys["ArrowLeft"]) { dx -= Math.cos(yaw + Math.PI / 2); dz -= Math.sin(yaw + Math.PI / 2); }
        if (keys["KeyD"] || keys["ArrowRight"]) { dx += Math.cos(yaw + Math.PI / 2); dz += Math.sin(yaw + Math.PI / 2); }
        const len = Math.sqrt(dx * dx + dz * dz);
        if (len > 0) { dx /= len; dz /= len; }
        const spd = MOVE_SPEED * dt;

        const newX = camX + dx * spd;
        const newZ = camZ + dz * spd;

        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx * spd), Math.abs(dz * spd)) / 0.3));
        const stepX = (newX - camX) / steps;
        const stepZ = (newZ - camZ) / steps;
        for (let s = 0; s < steps; s++) {
          if (!collides(camX + stepX, camY, camZ + stepZ)) {
            camX += stepX;
            camZ += stepZ;
          } else if (!collides(camX + stepX, camY, camZ)) {
            camX += stepX;
          } else if (!collides(camX, camY, camZ + stepZ)) {
            camZ += stepZ;
          }
        }

        const newY = camY + velY * dt;
        const vSteps = Math.max(1, Math.ceil(Math.abs(velY * dt) / 0.3));
        const stepY = (newY - camY) / vSteps;
        let landed = false;
        for (let s = 0; s < vSteps; s++) {
          if (!collides(camX, camY + stepY, camZ)) {
            camY += stepY;
          } else {
            if (stepY < 0) landed = true;
            break;
          }
        }
        if (landed) {
          onGround = true;
          velY = 0;
        } else if (camY === newY) {
          onGround = false;
        }

        while (isSolid(camX, camY + EYE_HEIGHT, camZ)) {
          camY += 1;
          velY = 0;
        }

        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        const aspect = canvasEl.width / canvasEl.height;
        const mvp = mul4(projMat(aspect), viewMat());
        gl.uniformMatrix4fv(uMVP, false, mvp);
        gl.drawArrays(gl.TRIANGLES, 0, verts);

        requestAnimationFrame(frame);
      }
      frame();
    }

    const cleanupRef = { current: null as (() => void) | null };

    init().catch((e: unknown) => {
      console.error("[minigame] ERROR:", e);
      if (!destroyed) {
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    });
    return () => { destroyed = true; cleanupRef.current?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <canvas ref={canvasRef} style={{ position: "fixed", top: 0, right: 0, bottom: 0, left: 0, width: "100%", height: "100%", zIndex: pointerLocked ? 50 : 1 }} />

      <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", zIndex: 100, pointerEvents: "none" }}>
        <div style={{ width: 24, height: 24, position: "relative" }}>
          <div style={{ position: "absolute", top: "50%", left: 0, right: 0, height: 2, background: "rgba(255,255,255,0.8)", transform: "translateY(-50%)", boxShadow: "0 0 2px rgba(0,0,0,0.5)" }} />
          <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 2, background: "rgba(255,255,255,0.8)", transform: "translateX(-50%)", boxShadow: "0 0 2px rgba(0,0,0,0.5)" }} />
        </div>
      </div>

      <div style={{ position: "fixed", top: 12, left: 12, zIndex: 100, color: "white", fontFamily: "monospace", fontSize: 13, pointerEvents: "none", textShadow: "1px 1px 2px #000" }}>
        <div style={{ fontSize: 18, fontWeight: "bold", marginBottom: 4 }}>Minecraft Alpha</div>
        <div>WASD/Arrows Move | Space Jump</div>
        <div>Left Click Mine | Right Click Place</div>
        <div>1-9 or Scroll Select Block</div>
        <div style={{ marginTop: 6, color: "#00ff41" }}>
          Blocks placed: {blocksPlaced} (best {highScore})
        </div>
        <div style={{ fontSize: 11, opacity: 0.8 }}>
          {BLOCKS_PER_REWARD} blocks = {POINTS_PER_MILESTONE} rewards points
        </div>
        {leaderboard.length > 0 && (
          <div style={{ marginTop: 8, fontSize: 11 }}>
            <div style={{ fontWeight: "bold", color: "#ffd700" }}>Top builders</div>
            {leaderboard.slice(0, 5).map((entry) => (
              <div key={`${entry.rank}-${entry.username}`} style={{ opacity: 0.9 }}>
                #{entry.rank} {entry.username} — {entry.blocks}
              </div>
            ))}
          </div>
        )}
      </div>
      {highScore > 0 && !submittedScore && (
        <div style={{ position: "fixed", top: 12, right: 12, zIndex: 100, fontFamily: "monospace", fontSize: 12 }}>
          <button
            onClick={() => submitScore(highScore)}
            style={{ background: "rgba(0,212,255,0.9)", color: "#000", border: "none", borderRadius: 6, padding: "6px 10px", cursor: "pointer", fontWeight: "bold" }}
          >
            Submit score to leaderboard
          </button>
        </div>
      )}

      <div style={{ position: "fixed", bottom: 16, left: "50%", transform: "translateX(-50%)", zIndex: 100, display: "flex", gap: 4, background: "rgba(0,0,0,0.5)", padding: 6, borderRadius: 8 }}>
        {hotbar.map((blockId, i) => (
          <div key={i} style={{ position: "relative", width: 52, height: 52, border: i === selected ? "3px solid #fff" : "2px solid rgba(255,255,255,0.3)", borderRadius: 4, background: "rgba(0,0,0,0.4)" }}>
            <canvas
              ref={(el) => { hotbarCanvasRefs.current[i] = el; }}
              width={48}
              height={48}
              style={{ width: 48, height: 48, display: "block", margin: "auto", marginTop: i === selected ? 0 : 2 }}
            />
            <div style={{ position: "absolute", bottom: 1, right: 3, color: "rgba(255,255,255,0.6)", fontSize: 10, fontFamily: "monospace" }}>
              {i + 1}
            </div>
          </div>
        ))}
      </div>

      <div style={{ position: "fixed", bottom: 78, left: "50%", transform: "translateX(-50%)", zIndex: 100, color: "white", fontFamily: "monospace", fontSize: 12, pointerEvents: "none", textShadow: "1px 1px 2px #000", textAlign: "center" }}>
        {BLOCK_NAMES[hotbar[selected]]}
      </div>

      {loadError && (
        <div style={{ position: "fixed", inset: 0, zIndex: 300, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "rgba(0, 0, 0, 0.9)", color: "white", fontFamily: "monospace", textAlign: "center", padding: 24 }}>
          <div style={{ fontSize: 22, fontWeight: "bold", marginBottom: 12 }}>Unable to start Minecraft Alpha</div>
          <div style={{ fontSize: 14, color: "rgba(255,255,255,0.7)", marginBottom: 20, maxWidth: 480 }}>{loadError}</div>
          <button
            onClick={() => router.push("/")}
            style={{
              padding: "14px 32px",
              fontSize: 16,
              fontFamily: "monospace",
              fontWeight: "bold",
              color: "white",
              background: "rgba(220,38,38,0.8)",
              border: "2px solid #ef4444",
              borderRadius: 8,
              cursor: "pointer",
            }}
          >
            Exit Game
          </button>
        </div>
      )}

      {!pointerLocked && (
        <div onClick={() => canvasRef.current?.requestPointerLock()} style={{ position: "fixed", inset: 0, zIndex: 200, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.6)" }}>
          <div style={{ color: "white", fontFamily: "monospace", fontSize: 24, fontWeight: "bold", marginBottom: 24, textShadow: "2px 2px 4px #000" }}>Game Paused</div>
          <button
            onClick={(e) => { e.stopPropagation(); router.push("/"); }}
            style={{
              padding: "14px 32px",
              fontSize: 16,
              fontFamily: "monospace",
              fontWeight: "bold",
              color: "white",
              background: "rgba(220,38,38,0.8)",
              border: "2px solid #ef4444",
              borderRadius: 8,
              cursor: "pointer",
            }}
          >
            Exit Game
          </button>
          <div style={{ color: "rgba(255,255,255,0.6)", fontFamily: "monospace", fontSize: 12, marginTop: 20, marginBottom: 6 }}>Graphics</div>
          <div style={{ display: "flex", gap: 8 }}>
            {([1, 4, 16] as const).map((level) => (
              <button
                key={level}
                onClick={(e) => { e.stopPropagation(); setGraphicsLevel(level); }}
                  style={{
                    padding: "8px 16px",
                    fontSize: 13,
                    fontFamily: "monospace",
                    fontWeight: graphicsLevel === level ? "bold" : "normal",
                    color: graphicsLevel === level ? "#fff" : "rgba(255,255,255,0.6)",
                    background: graphicsLevel === level ? "rgba(59,130,246,0.8)" : "rgba(255,255,255,0.1)",
                    border: `2px solid ${graphicsLevel === level ? "rgba(59,130,246,1)" : "rgba(255,255,255,0.2)"}`,
                    borderRadius: 6,
                    cursor: "pointer",
                  }}
              >
                {level}x{level}
              </button>
            ))}
          </div>
          <div style={{ color: "rgba(255,255,255,0.5)", fontFamily: "monospace", fontSize: 13, marginTop: 16 }}>Click anywhere to resume</div>
        </div>
      )}
    </>
  );
}
