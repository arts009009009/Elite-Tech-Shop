use wasm_bindgen::prelude::*;

const CS: usize = 16;
const CH: usize = 64;
const WATER: usize = 20;
const NX: usize = 5;
const NZ: usize = 5;
const MAX_BLOCK: u8 = 15;

// Block ids (must match frontend palettes)
const AIR: u8 = 0;
const GRASS: u8 = 1;
const DIRT: u8 = 2;
const STONE: u8 = 3;
const BEDROCK: u8 = 4;
const WOOD: u8 = 5;
const SAND: u8 = 6;
const WATER_BLOCK: u8 = 7;
const LEAVES: u8 = 8;
const COAL: u8 = 9;
const IRON: u8 = 10;
const GOLD: u8 = 11;
const DIAMOND: u8 = 12;
const GRAVEL: u8 = 13;
const SNOW: u8 = 14;
const CLAY: u8 = 15;

type Chunk = Vec<Vec<Vec<u8>>>;

#[wasm_bindgen]
pub struct VoxelWorld {
    chunks: Vec<Chunk>,
    seed: u32,
}

#[wasm_bindgen]
impl VoxelWorld {
    #[wasm_bindgen(constructor)]
    pub fn new(seed: u32) -> VoxelWorld {
        let mut world = VoxelWorld {
            chunks: Vec::with_capacity(NX * NZ),
            seed,
        };
        for cx in 0..NX as i32 {
            for cz in 0..NZ as i32 {
                world.gen_chunk(cx, cz);
            }
        }
        world
    }

    fn hash(&self, x: i32, z: i32) -> f64 {
        let n = (x as u64)
            .wrapping_mul(374761393)
            .wrapping_add((z as u64).wrapping_mul(668265263))
            .wrapping_add((self.seed as u64).wrapping_mul(1274126177)) as f64;
        (n.sin() * 43758.5453).fract()
    }

    fn hash3(&self, x: i32, y: i32, z: i32) -> f64 {
        let n = (x as u64)
            .wrapping_mul(374761393)
            .wrapping_add((y as u64).wrapping_mul(668265263))
            .wrapping_add((z as u64).wrapping_mul(1274126177))
            .wrapping_add((self.seed as u64).wrapping_mul(2654435761)) as f64;
        (n.sin() * 43758.5453).fract()
    }

    fn noise(&self, x: f64, z: f64) -> f64 {
        let ix = x.floor() as i32;
        let iz = z.floor() as i32;
        let fx = x - ix as f64;
        let fz = z - iz as f64;
        let sx = fx * fx * (3.0 - 2.0 * fx);
        let sz = fz * fz * (3.0 - 2.0 * fz);
        let n00 = self.hash(ix, iz);
        let n10 = self.hash(ix + 1, iz);
        let n01 = self.hash(ix, iz + 1);
        let n11 = self.hash(ix + 1, iz + 1);
        let nx0 = n00 * (1.0 - sx) + n10 * sx;
        let nx1 = n01 * (1.0 - sx) + n11 * sx;
        nx0 * (1.0 - sz) + nx1 * sz
    }

    fn noise3(&self, x: f64, y: f64, z: f64) -> f64 {
        let ix = x.floor() as i32;
        let iy = y.floor() as i32;
        let iz = z.floor() as i32;
        let fx = x - ix as f64;
        let fy = y - iy as f64;
        let fz = z - iz as f64;
        let sx = fx * fx * (3.0 - 2.0 * fx);
        let sy = fy * fy * (3.0 - 2.0 * fy);
        let sz = fz * fz * (3.0 - 2.0 * fz);
        let n = |dy: i32, dz: i32| -> f64 {
            let n00 = self.hash3(ix, iy + dy, iz + dz);
            let n10 = self.hash3(ix + 1, iy + dy, iz + dz);
            let n01 = self.hash3(ix, iy + dy, iz + dz + 1);
            let n11 = self.hash3(ix + 1, iy + dy, iz + dz + 1);
            let nx0 = n00 * (1.0 - sx) + n10 * sx;
            let nx1 = n01 * (1.0 - sx) + n11 * sx;
            nx0 * (1.0 - sz) + nx1 * sz
        };
        let a = n(0, 0) * (1.0 - sy) + n(1, 0) * sy;
        let b = n(0, 1) * (1.0 - sy) + n(1, 1) * sy;
        a * (1.0 - sz) + b * sz
    }

    /// Fractal Brownian motion over the 2D base noise.
    fn fbm(&self, x: f64, z: f64, octaves: u32) -> f64 {
        let mut amp = 1.0;
        let mut freq = 1.0;
        let mut sum = 0.0;
        let mut norm = 0.0;
        for _ in 0..octaves {
            sum += self.noise(x * freq, z * freq) * amp;
            norm += amp;
            amp *= 0.5;
            freq *= 2.0;
        }
        sum / norm
    }

    /// Surface height for a world column.
    fn terrain_height(&self, wx: i32, wz: i32) -> usize {
        let x = wx as f64;
        let z = wz as f64;
        // Continental base
        let mut h = self.fbm(x * 0.008, z * 0.008, 4) * 26.0;
        // Rolling hills
        h += self.fbm(x * 0.04, z * 0.04, 3) * 7.0;
        // Fine detail
        h += self.noise(x * 0.12, z * 0.12) * 2.0;
        // Ridged mountains where the continent mask is high
        let ridge = 1.0 - (self.noise(x * 0.015, z * 0.015) * 2.0 - 1.0).abs();
        let mask = (self.noise(x * 0.006, z * 0.006) - 0.55).max(0.0) / 0.45;
        h += ridge * ridge * 22.0 * mask;
        ((h + 14.0) as usize).clamp(4, CH - 2)
    }

    /// 0 = desert, 1 = plains/forest, 2 = snowy
    fn biome(&self, wx: i32, wz: i32, height: usize) -> u8 {
        if height >= 40 {
            return 2; // high peaks are always snowy
        }
        let t = self.fbm(wx as f64 * 0.005, wz as f64 * 0.005, 3);
        if t < 0.34 {
            0
        } else if t > 0.66 {
            2
        } else {
            1
        }
    }

    fn gen_chunk(&mut self, cx: i32, cz: i32) {
        let mut chunk: Chunk = vec![vec![vec![0u8; CS]; CH]; CS];
        let mut tree_positions: Vec<(i32, i32, u8)> = Vec::new();

        for x in 0..CS {
            for z in 0..CS {
                let wx = cx * CS as i32 + x as i32;
                let wz = cz * CS as i32 + z as i32;
                let ht = self.terrain_height(wx, wz);
                let biome = self.biome(wx, wz, ht);

                for y in 0..CH {
                    let block: u8 = if y == 0 {
                        BEDROCK
                    } else if y < 3 && self.hash3(wx, y as i32, wz) < 0.5 {
                        BEDROCK // jagged bedrock floor
                    } else if y + 1 < ht {
                        // Caves carve through the underground
                        let cave = self.cave_at(wx, y as i32, wz);
                        if cave {
                            AIR
                        } else {
                            self.underground_block(wx, y as i32, wz, ht)
                        }
                    } else if y + 1 == ht {
                        self.surface_block(biome, ht)
                    } else if y < WATER {
                        if y + 1 >= ht - 2 && self.hash(wx, wz + 500) < 0.35 {
                            CLAY
                        } else {
                            WATER_BLOCK
                        }
                    } else {
                        AIR
                    };
                    chunk[x][y][z] = block;
                }

                // Vegetation: trees in forest/snow biomes, never on beaches
                if ht > WATER + 1 && biome != 0 {
                    let tv = self.hash(wx, wz + 1000);
                    let density = if biome == 2 { 0.015 } else { 0.05 };
                    if tv < density {
                        tree_positions.push((wx, wz, biome));
                    }
                }
                // Cacti in the desert
                if ht > WATER + 1 && biome == 0 {
                    let tv = self.hash(wx + 3000, wz + 3000);
                    if tv < 0.008 {
                        tree_positions.push((wx, wz, 3)); // 3 = cactus
                    }
                }
            }
        }

        for (tx, tz, kind) in &tree_positions {
            self.place_tree(&mut chunk, cx, cz, *tx, *tz, *kind);
        }

        self.chunks.push(chunk);
    }

    fn cave_at(&self, wx: i32, wy: i32, wz: i32) -> bool {
        if wy < 4 || wy > 44 {
            return false;
        }
        // Two intersecting noise tubes form winding cave tunnels
        let a = self.noise3(wx as f64 * 0.06, wy as f64 * 0.09, wz as f64 * 0.06);
        let b = self.noise3(wx as f64 * 0.06 + 100.0, wy as f64 * 0.09, wz as f64 * 0.06 - 100.0);
        let tube = (a - 0.5).abs() < 0.055 && (b - 0.5).abs() < 0.055;
        // Occasional caverns deeper down
        let cavern = wy < 26
            && self.noise3(wx as f64 * 0.045 + 7.0, wy as f64 * 0.07, wz as f64 * 0.045) > 0.78;
        tube || cavern
    }

    fn underground_block(&self, wx: i32, y: i32, wz: i32, ht: usize) -> u8 {
        let h3 = self.hash3(wx, y, wz);
        let depth = ht as i32 - y;
        if depth > 4 {
            // Gravel pockets
            if h3 < 0.015 {
                return GRAVEL;
            }
            if h3 < 0.045 {
                return COAL;
            }
            if h3 < 0.062 && y < 40 {
                return IRON;
            }
            if h3 < 0.070 && y < 24 {
                return GOLD;
            }
            if h3 < 0.074 && y < 12 {
                return DIAMOND;
            }
            STONE
        } else if ht <= WATER + 2 {
            SAND
        } else {
            DIRT
        }
    }

    fn surface_block(&self, biome: u8, ht: usize) -> u8 {
        if ht <= WATER + 1 {
            return SAND; // beaches
        }
        match biome {
            0 => SAND,  // desert
            2 => SNOW,  // snowy
            _ => GRASS,
        }
    }

    /// kind: 0 = spruce (snow biome), 1 = oak (forest), 3 = cactus (desert)
    fn place_tree(&self, chunk: &mut Chunk, cx: i32, cz: i32, tx: i32, tz: i32, kind: u8) {
        let lx = tx.rem_euclid(CS as i32) as usize;
        let lz = tz.rem_euclid(CS as i32) as usize;
        let mut top_y = 0usize;
        for y in (0..CH).rev() {
            let b = chunk[lx][y][lz];
            if b == GRASS || b == SNOW || b == SAND {
                top_y = y;
                break;
            }
        }
        if top_y == 0 || top_y + 9 >= CH {
            return;
        }

        let put = |chunk: &mut Chunk, wx: i32, y: usize, wz: i32, block: u8| {
            if wx < cx * CS as i32 || wx >= (cx + 1) * CS as i32 {
                return;
            }
            if wz < cz * CS as i32 || wz >= (cz + 1) * CS as i32 {
                return;
            }
            let nlx = wx.rem_euclid(CS as i32) as usize;
            let nlz = wz.rem_euclid(CS as i32) as usize;
            if chunk[nlx][y][nlz] == AIR {
                chunk[nlx][y][nlz] = block;
            }
        };

        if kind == 3 {
            // Cactus: 2-3 wood blocks topped with nothing
            let h = 2 + (self.hash(tx, tz * 11) * 2.0) as usize;
            for dy in 1..=h {
                put(chunk, tx, top_y + dy, tz, WOOD);
            }
            return;
        }

        let spruce = kind == 0;
        let trunk_h = if spruce {
            5 + (self.hash(tx, tz * 7) * 3.0) as usize
        } else {
            4 + (self.hash(tx, tz * 7) * 2.0) as usize
        };
        for dy in 0..trunk_h {
            put(chunk, tx, top_y + 1 + dy, tz, WOOD);
        }

        if spruce {
            // Conical layered canopy
            let layers = 3;
            for l in 0..layers {
                let ly = top_y + trunk_h - 1 + l;
                if ly >= CH {
                    break;
                }
                let r = (layers - l) as i32;
                for lx2 in -r..=r {
                    for lz2 in -r..=r {
                        if lx2.abs() + lz2.abs() > r {
                            continue;
                        }
                        put(chunk, tx + lx2, ly, tz + lz2, LEAVES);
                    }
                }
            }
            put(chunk, tx, (top_y + trunk_h + layers).min(CH - 1), tz, LEAVES);
        } else {
            // Round oak canopy
            let leaf_base = top_y + trunk_h - 1;
            let leaf_top = top_y + trunk_h + 2;
            for ly in leaf_base..=leaf_top.min(CH - 1) {
                let r: i32 = if ly >= leaf_top { 1 } else { 2 };
                for lx2 in -r..=r {
                    for lz2 in -r..=r {
                        if lx2 == 0 && lz2 == 0 && ly < leaf_top {
                            continue;
                        }
                        if lx2.abs() + lz2.abs() > r + 1 {
                            continue;
                        }
                        put(chunk, tx + lx2, ly, tz + lz2, LEAVES);
                    }
                }
            }
        }
    }

    fn get_block(&self, wx: i32, wy: i32, wz: i32) -> u8 {
        if wy < 0 || wy >= CH as i32 {
            return 0;
        }
        let cx = wx.div_euclid(CS as i32);
        let cz = wz.div_euclid(CS as i32);
        let idx = (cx * NX as i32 + cz) as usize;
        if idx >= self.chunks.len() {
            return 0;
        }
        let lx = wx.rem_euclid(CS as i32) as usize;
        let lz = wz.rem_euclid(CS as i32) as usize;
        self.chunks[idx][lx][wy as usize][lz]
    }

    fn set_block_raw(&mut self, wx: i32, wy: i32, wz: i32, block: u8) {
        if wy < 0 || wy >= CH as i32 {
            return;
        }
        let cx = wx.div_euclid(CS as i32);
        let cz = wz.div_euclid(CS as i32);
        let idx = (cx * NX as i32 + cz) as usize;
        if idx >= self.chunks.len() {
            return;
        }
        let lx = wx.rem_euclid(CS as i32) as usize;
        let lz = wz.rem_euclid(CS as i32) as usize;
        self.chunks[idx][lx][wy as usize][lz] = block;
    }

    #[wasm_bindgen]
    pub fn set_block(&mut self, wx: i32, wy: i32, wz: i32, block: u8) {
        self.set_block_raw(wx, wy, wz, block.min(MAX_BLOCK));
    }

    #[wasm_bindgen]
    pub fn get_block_at(&self, wx: i32, wy: i32, wz: i32) -> u8 {
        self.get_block(wx, wy, wz)
    }

    #[wasm_bindgen]
    pub fn raycast(
        &self,
        ox: f32,
        oy: f32,
        oz: f32,
        dx: f32,
        dy: f32,
        dz: f32,
        max_dist: f32,
    ) -> Vec<f32> {
        let mut x = ox.floor();
        let mut y = oy.floor();
        let mut z = oz.floor();
        let step_x = if dx > 0.0 { 1.0 } else { -1.0 };
        let step_y = if dy > 0.0 { 1.0 } else { -1.0 };
        let step_z = if dz > 0.0 { 1.0 } else { -1.0 };
        let mut t_max_x = if dx != 0.0 {
            ((if dx > 0.0 { x + 1.0 } else { x }) - ox) / dx
        } else {
            f32::MAX
        };
        let mut t_max_y = if dy != 0.0 {
            ((if dy > 0.0 { y + 1.0 } else { y }) - oy) / dy
        } else {
            f32::MAX
        };
        let mut t_max_z = if dz != 0.0 {
            ((if dz > 0.0 { z + 1.0 } else { z }) - oz) / dz
        } else {
            f32::MAX
        };
        let t_delta_x = if dx != 0.0 { 1.0 / dx.abs() } else { f32::MAX };
        let t_delta_y = if dy != 0.0 { 1.0 / dy.abs() } else { f32::MAX };
        let t_delta_z = if dz != 0.0 { 1.0 / dz.abs() } else { f32::MAX };

        let mut prev_x = ox.floor() as i32;
        let mut prev_y = oy.floor() as i32;
        let mut prev_z = oz.floor() as i32;

        for _ in 0..(max_dist * 3.0) as i32 {
            let bx = x as i32;
            let by = y as i32;
            let bz = z as i32;
            let b = self.get_block(bx, by, bz);
            if b != 0 && b != 7 {
                return vec![
                    bx as f32,
                    by as f32,
                    bz as f32,
                    prev_x as f32,
                    prev_y as f32,
                    prev_z as f32,
                    b as f32,
                ];
            }
            prev_x = bx;
            prev_y = by;
            prev_z = bz;
            if t_max_x < t_max_y {
                if t_max_x < t_max_z {
                    if t_max_x > max_dist {
                        break;
                    }
                    x += step_x;
                    t_max_x += t_delta_x;
                } else {
                    if t_max_z > max_dist {
                        break;
                    }
                    z += step_z;
                    t_max_z += t_delta_z;
                }
            } else if t_max_y < t_max_z {
                if t_max_y > max_dist {
                    break;
                }
                y += step_y;
                t_max_y += t_delta_y;
            } else {
                if t_max_z > max_dist {
                    break;
                }
                z += step_z;
                t_max_z += t_delta_z;
            }
        }
        vec![-1.0]
    }

    #[wasm_bindgen]
    pub fn get_mesh(&self, subdiv: u32) -> Vec<f32> {
        let s = subdiv.clamp(1, 16) as usize;
        let sf = s as f32;
        let mut v: Vec<f32> = Vec::with_capacity(1024 * 1024);
        let colors: [[f32; 3]; 16] = [
            [0.0, 0.0, 0.0],    // 0: air
            [0.3, 0.7, 0.2],    // 1: grass
            [0.55, 0.35, 0.15], // 2: dirt
            [0.5, 0.5, 0.5],    // 3: stone
            [0.2, 0.2, 0.2],    // 4: bedrock
            [0.45, 0.3, 0.1],   // 5: wood/log
            [0.85, 0.8, 0.5],   // 6: sand
            [0.2, 0.4, 0.8],    // 7: water
            [0.15, 0.55, 0.15], // 8: leaves
            [0.3, 0.3, 0.3],    // 9: coal ore
            [0.6, 0.5, 0.35],   // 10: iron ore
            [0.7, 0.6, 0.2],    // 11: gold ore
            [0.3, 0.6, 0.7],    // 12: diamond ore
            [0.45, 0.4, 0.35],  // 13: gravel
            [0.95, 0.95, 0.95], // 14: snow
            [0.6, 0.55, 0.45],  // 15: clay
        ];
        let dirs = [
            (1, 0, 0),
            (-1, 0, 0),
            (0, 1, 0),
            (0, -1, 0),
            (0, 0, 1),
            (0, 0, -1),
        ];
        let quads: [[(f32, f32, f32); 4]; 6] = [
            [(1., 0., 1.), (1., 1., 1.), (1., 1., 0.), (1., 0., 0.)],
            [(0., 0., 0.), (0., 1., 0.), (0., 1., 1.), (0., 0., 1.)],
            [(0., 1., 0.), (0., 1., 1.), (1., 1., 1.), (1., 1., 0.)],
            [(0., 0., 1.), (0., 0., 0.), (1., 0., 0.), (1., 0., 1.)],
            [(0., 0., 1.), (0., 1., 1.), (1., 1., 1.), (1., 0., 1.)],
            [(1., 0., 0.), (1., 1., 0.), (0., 1., 0.), (0., 0., 0.)],
        ];
        let idxs = [0, 1, 2, 0, 2, 3];

        for cx in 0..NX as i32 {
            for cz in 0..NZ as i32 {
                let chunk_idx = (cx * NX as i32 + cz) as usize;
                if chunk_idx >= self.chunks.len() {
                    continue;
                }
                for x in 0..CS {
                    for y in 0..CH {
                        for z in 0..CS {
                            let block = self.chunks[chunk_idx][x][y][z];
                            if block == 0 {
                                continue;
                            }
                            let bx = cx * CS as i32 + x as i32;
                            let bz = cz * CS as i32 + z as i32;
                            let c = colors[block as usize];

                            for fi in 0..6 {
                                let (dx, dy, dz) = dirs[fi];
                                let nb = self.get_block(bx + dx, y as i32 + dy, bz + dz);
                                if nb != 0 && !(nb == 7 && block != 7) {
                                    continue;
                                }

                                let q0 = quads[fi][0];
                                let eu = (
                                    quads[fi][1].0 - q0.0,
                                    quads[fi][1].1 - q0.1,
                                    quads[fi][1].2 - q0.2,
                                );
                                let ev = (
                                    quads[fi][3].0 - q0.0,
                                    quads[fi][3].1 - q0.1,
                                    quads[fi][3].2 - q0.2,
                                );

                                for gj in 0..s {
                                    for gi in 0..s {
                                        let u0 = gi as f32 / sf;
                                        let u1 = (gi + 1) as f32 / sf;
                                        let v0 = gj as f32 / sf;
                                        let v1 = (gj + 1) as f32 / sf;

                                        let corners = [
                                            (q0.0 + eu.0 * u0 + ev.0 * v0,
                                             q0.1 + eu.1 * u0 + ev.1 * v0,
                                             q0.2 + eu.2 * u0 + ev.2 * v0),
                                            (q0.0 + eu.0 * u1 + ev.0 * v0,
                                             q0.1 + eu.1 * u1 + ev.1 * v0,
                                             q0.2 + eu.2 * u1 + ev.2 * v0),
                                            (q0.0 + eu.0 * u1 + ev.0 * v1,
                                             q0.1 + eu.1 * u1 + ev.1 * v1,
                                             q0.2 + eu.2 * u1 + ev.2 * v1),
                                            (q0.0 + eu.0 * u0 + ev.0 * v1,
                                             q0.1 + eu.1 * u0 + ev.1 * v1,
                                             q0.2 + eu.2 * u0 + ev.2 * v1),
                                        ];

                                        let px_i = bx * s as i32 + gi as i32;
                                        let py_i = y as i32 * s as i32 + gj as i32;
                                        let hval = (px_i as u64)
                                            .wrapping_mul(0x9E3779B9)
                                            .wrapping_add(py_i as u64)
                                            .wrapping_mul(0x85EBCA6B)
                                            .wrapping_add(bz as u64)
                                            .wrapping_mul(0xC2B2AE35);
                                        let hv = ((hval >> 16) & 0xFF) as f32 / 255.0;
                                        let vary = (hv - 0.5) * 0.3;
                                        let cr = (c[0] + vary).clamp(0.0, 1.0);
                                        let cg = (c[1] + vary * 0.8).clamp(0.0, 1.0);
                                        let cb = (c[2] + vary * 0.6).clamp(0.0, 1.0);

                                        for &ti in &idxs {
                                            let (px, py, pz) = corners[ti];
                                            v.push(bx as f32 + px + dx as f32 * 0.005);
                                            v.push(y as f32 + py + dy as f32 * 0.005);
                                            v.push(bz as f32 + pz + dz as f32 * 0.005);
                                            v.push(dx as f32);
                                            v.push(dy as f32);
                                            v.push(dz as f32);
                                            v.push(cr);
                                            v.push(cg);
                                            v.push(cb);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        v
    }

    #[wasm_bindgen]
    pub fn chunks_loaded(&self) -> usize {
        self.chunks.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_world_creation() {
        let world = VoxelWorld::new(42);
        assert_eq!(world.seed, 42);
        assert_eq!(world.chunks.len(), NX * NZ);
    }

    #[test]
    fn test_chunks_loaded() {
        let world = VoxelWorld::new(1);
        assert_eq!(world.chunks_loaded(), NX * NZ);
        assert_eq!(NX * NZ, 25);
    }

    #[test]
    fn test_get_set_block() {
        let mut world = VoxelWorld::new(42);
        world.set_block(5, 30, 5, 1);
        assert_eq!(world.get_block_at(5, 30, 5), 1);
        world.set_block(5, 30, 5, 0);
        assert_eq!(world.get_block_at(5, 30, 5), 0);
    }

    #[test]
    fn test_get_mesh_not_empty() {
        let world = VoxelWorld::new(42);
        let mesh = world.get_mesh(1);
        assert!(!mesh.is_empty());
        assert_eq!(mesh.len() % 9, 0); // 9 floats per vertex
    }

    #[test]
    fn test_raycast_no_hit() {
        let world = VoxelWorld::new(42);
        let result = world.raycast(24.0, 60.0, 24.0, 0.0, 1.0, 0.0, 10.0);
        assert_eq!(result, vec![-1.0]);
    }

    #[test]
    fn test_raycast_hits_terrain() {
        // Cast straight down from high above the world center: must hit a solid block
        let world = VoxelWorld::new(42);
        let result = world.raycast(40.0, 63.0, 40.0, 0.0, -1.0, 0.0, 80.0);
        assert_ne!(result[0], -1.0, "raycast down should hit terrain");
        assert_ne!(result[6] as u8, AIR);
    }

    #[test]
    fn test_bedrock_floor() {
        let world = VoxelWorld::new(7);
        for x in 0..(NX * CS) as i32 {
            for z in 0..(NZ * CS) as i32 {
                assert_eq!(world.get_block_at(x, 0, z), BEDROCK);
            }
        }
    }

    #[test]
    fn test_block_id_clamp() {
        let mut world = VoxelWorld::new(42);
        world.set_block(0, 63, 0, 200);
        assert!(world.get_block_at(0, 63, 0) <= MAX_BLOCK);
    }

    #[test]
    fn test_ores_exist() {
        let world = VoxelWorld::new(42);
        let mut found = [false; 4]; // coal, iron, gold, diamond
        for x in 0..(NX * CS) as i32 {
            for y in 0..CH as i32 {
                for z in 0..(NZ * CS) as i32 {
                    match world.get_block_at(x, y, z) {
                        9 => found[0] = true,
                        10 => found[1] = true,
                        11 => found[2] = true,
                        12 => found[3] = true,
                        _ => {}
                    }
                }
            }
        }
        assert!(found.iter().all(|&f| f), "all four ore types should generate");
    }

    #[test]
    fn test_terrain_height_bounds() {
        let world = VoxelWorld::new(42);
        for x in 0..(NX * CS) as i32 {
            for z in 0..(NZ * CS) as i32 {
                let h = world.terrain_height(x, z);
                assert!((4..CH - 1).contains(&h));
            }
        }
    }

    #[test]
    fn test_deterministic() {
        let a = VoxelWorld::new(99);
        let b = VoxelWorld::new(99);
        assert_eq!(a.get_block_at(10, 30, 10), b.get_block_at(10, 30, 10));
        assert_eq!(a.get_block_at(50, 25, 60), b.get_block_at(50, 25, 60));
    }
}
