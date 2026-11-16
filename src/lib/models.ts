/**
 * Validation and measurement of uploaded model files.
 *
 * The handoff asks for extension and magic-byte validation, a size cap, and a
 * parse pass that fills in the displayed meta. Everything here runs on the
 * server against the bytes that actually arrived — a filename is a claim, not
 * evidence.
 *
 * The numbers themselves live in `upload-limits.ts`, because the upload form
 * needs the same ones and cannot import this module without dragging `fflate`
 * into the browser bundle.
 */
import { unzipSync } from "fflate";

import {
  ACCEPTED_EXTENSIONS,
  MAX_INFLATED_BYTES,
  MAX_TRIANGLES,
  MAX_UPLOAD_BYTES,
  formatBytes,
} from "@/lib/upload-limits";

/** Re-exported so existing callers keep one import to reach for. */
export { ACCEPTED_EXTENSIONS, formatBytes };
export const MAX_BYTES = MAX_UPLOAD_BYTES;

export type ModelFormat = "stl" | "3mf" | "obj";

/**
 * The one name each format may arrive under. Typed against the accepted list,
 * so a format cannot be added here without its extension being accepted, and
 * the name/content check below cannot forget a format.
 */
const EXTENSION_FOR: Record<ModelFormat, (typeof ACCEPTED_EXTENSIONS)[number]> = {
  stl: ".stl",
  "3mf": ".3mf",
  obj: ".obj",
};

export type Rejection =
  | "empty"
  | "too_large"
  | "bad_extension"
  | "not_a_model"
  | "corrupt"
  | "no_geometry"
  | "too_complex";

export const REJECTION_COPY: Record<Rejection, string> = {
  empty: "That file is empty.",
  too_large: `That file is over ${formatBytes(MAX_UPLOAD_BYTES)}.`,
  bad_extension: "Only .stl, .3mf and .obj files can be printed here.",
  not_a_model:
    "That does not look like an STL, 3MF or OBJ inside, whatever it is named.",
  corrupt: "That file is damaged — it could not be read all the way through.",
  no_geometry: "There is no geometry in that file.",
  too_complex:
    `That model is more detailed than this app takes: over ` +
    `${MAX_TRIANGLES.toLocaleString("en-US")} triangles.`,
};

export type Measured = {
  format: ModelFormat;
  triangles: number;
  /** Bounding box in millimetres. */
  size: { x: number; y: number; z: number };
  /** "78 × 40 × 22 mm" */
  dims: string;
};

export type Inspection =
  | ({ ok: true } & Measured)
  | { ok: false; reason: Rejection };

// ---------------------------------------------------------------------------
// Sniffing
// ---------------------------------------------------------------------------

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // "PK\x03\x04"

const startsWith = (b: Uint8Array, sig: number[]) =>
  sig.every((byte, i) => b[i] === byte);

/**
 * A binary STL has no magic number, so it is identified structurally: an
 * 80-byte header, a uint32 triangle count, then exactly 50 bytes per
 * triangle. If the arithmetic lands on the file length, it is a binary STL
 * and nothing else plausibly is.
 *
 * This check has to come first, because binary STLs written by some tools
 * begin with the ASCII word "solid" in their header and would otherwise be
 * mistaken for the text format.
 */
function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (count > MAX_TRIANGLES) return false;
  return bytes.length === 84 + count * 50;
}

function isAsciiStl(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, 2048))
    .trimStart()
    .toLowerCase();
  // Both markers required: "solid" alone is too weak a signal.
  return head.startsWith("solid") && head.includes("facet normal");
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot).toLowerCase();
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

type Box = { min: [number, number, number]; max: [number, number, number] };

const emptyBox = (): Box => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});

function expand(box: Box, x: number, y: number, z: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
  const p = [x, y, z] as const;
  for (let i = 0; i < 3; i++) {
    if (p[i]! < box.min[i]!) box.min[i] = p[i]!;
    if (p[i]! > box.max[i]!) box.max[i] = p[i]!;
  }
}

/**
 * What a reader gives back: the bounding box and the triangle count, or the
 * reason it stopped. Every reader compares its count with the limit as it
 * counts (MAX_TRIANGLES, src/lib/upload-limits.ts), so a model over it is
 * refused as `too_complex` whatever its format.
 */
type Measuring = { box: Box; triangles: number } | { refused: Rejection };

function measureBinaryStl(bytes: Uint8Array, maxTriangles: number): Measuring {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangles = view.getUint32(80, true);
  if (triangles > maxTriangles) return { refused: "too_complex" };
  const box = emptyBox();
  let offset = 84;
  for (let t = 0; t < triangles; t++) {
    // Skip the 12-byte normal; only the three vertices bound the mesh.
    for (let v = 0; v < 3; v++) {
      const base = offset + 12 + v * 12;
      expand(
        box,
        view.getFloat32(base, true),
        view.getFloat32(base + 4, true),
        view.getFloat32(base + 8, true),
      );
    }
    offset += 50;
  }
  return { box, triangles };
}

function measureAsciiStl(bytes: Uint8Array, maxTriangles: number): Measuring {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const box = emptyBox();
  let vertices = 0;
  const re = /vertex\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    expand(box, parseFloat(m[1]!), parseFloat(m[2]!), parseFloat(m[3]!));
    // Three vertices a triangle: stop at the first vertex past the limit.
    if (++vertices > maxTriangles * 3) return { refused: "too_complex" };
  }
  return { box, triangles: Math.floor(vertices / 3) };
}

/** 3MF declares its unit on the <model> element; everything becomes mm. */
const UNIT_TO_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

// --- 3MF geometry, honouring the transform tree ------------------------------
//
// A 3MF's real size is not the raw union of its vertices. Objects carry their
// coordinates in a local space and are placed by a transform on the `<build>`
// `<item>` (and, in the production extension, by a transform on each
// `<component>`). Cura is the case that makes this non-optional: it stores the
// mesh in a scaled-down space and puts the true size in the item matrix, so
// reading the raw vertices reports a box of a fraction of a millimetre — a
// model that measured "0 × 0 × 0 mm". Applying the transforms is what turns
// that back into the real dimensions.
//
// Matrices are row-major 4×4 in the row-vector convention (a point is p·M, so
// translation lives in the last row) — the same convention the 3MF `transform`
// attribute uses.

type Mat = number[]; // length 16
const IDENTITY_MAT: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A 3MF `transform="m00 m01 m02 m10 … m30 m31 m32"` (12 values) → 4×4. */
function parseTransform(s: string | undefined): Mat {
  if (!s) return IDENTITY_MAT;
  const n = s.trim().split(/\s+/).map(Number);
  if (n.length !== 12 || n.some((v) => !Number.isFinite(v))) return IDENTITY_MAT;
  const [a, b, c, d, e, f, g, h, i, j, k, l] = n as number[];
  return [a!, b!, c!, 0, d!, e!, f!, 0, g!, h!, i!, 0, j!, k!, l!, 1];
}

/** Child-then-parent for row vectors: the point p·A·B, i.e. standard A·B. */
function matMul(a: Mat, b: Mat): Mat {
  const out = new Array(16).fill(0) as Mat;
  for (let r = 0; r < 4; r++) {
    for (let col = 0; col < 4; col++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[r * 4 + k]! * b[k * 4 + col]!;
      out[r * 4 + col] = sum;
    }
  }
  return out;
}

type Obj3mf = {
  /** Flat x,y,z triples in the part's local space. */
  verts: number[];
  components: { objectid: string; path: string | null; tf: Mat }[];
};

type Part3mf = {
  /** Multiply a local coordinate by this to reach millimetres. */
  unitScale: number;
  objects: Map<string, Obj3mf>;
  buildItems: { objectid: string; tf: Mat }[];
};

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1];

/** Zip member names have no leading slash; a 3MF `p:path` usually does. */
const normalizePart = (p: string): string => p.replace(/^\/+/, "").toLowerCase();

function parsePart(xml: string): Part3mf {
  const unit = /<model[^>]*\bunit\s*=\s*"([^"]+)"/i.exec(xml)?.[1]?.toLowerCase();
  const unitScale = UNIT_TO_MM[unit ?? "millimeter"] ?? 1;

  const objects = new Map<string, Obj3mf>();
  // Objects do not nest, so a non-greedy body match is safe. Self-closing
  // objects carry no geometry and are simply skipped.
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(xml)) !== null) {
    const id = attr(om[1]!, "id");
    if (id === undefined) continue;
    const body = om[2]!;

    const verts: number[] = [];
    const vertexTag = /<vertex\b[^>]*\/?>/g;
    let vt: RegExpExecArray | null;
    while ((vt = vertexTag.exec(body)) !== null) {
      const s = vt[0];
      // Attribute order is not fixed by the spec, so match each separately.
      const x = /\bx\s*=\s*"(-?[\d.eE+-]+)"/.exec(s)?.[1];
      const y = /\by\s*=\s*"(-?[\d.eE+-]+)"/.exec(s)?.[1];
      const z = /\bz\s*=\s*"(-?[\d.eE+-]+)"/.exec(s)?.[1];
      if (x === undefined || y === undefined || z === undefined) continue;
      verts.push(parseFloat(x), parseFloat(y), parseFloat(z));
    }

    const components: Obj3mf["components"] = [];
    const compTag = /<component\b[^>]*\/?>/g;
    let ct: RegExpExecArray | null;
    while ((ct = compTag.exec(body)) !== null) {
      const objectid = attr(ct[0], "objectid");
      if (objectid === undefined) continue;
      // The path attribute is namespaced (`p:path`); match it prefix-agnostically.
      const path = /\b[\w]*:?path\s*=\s*"([^"]+)"/i.exec(ct[0])?.[1] ?? null;
      components.push({ objectid, path, tf: parseTransform(attr(ct[0], "transform")) });
    }

    objects.set(id, { verts, components });
  }

  const buildItems: Part3mf["buildItems"] = [];
  const buildBlock = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(xml)?.[1] ?? "";
  const itemTag = /<item\b[^>]*\/?>/g;
  let it: RegExpExecArray | null;
  while ((it = itemTag.exec(buildBlock)) !== null) {
    const objectid = attr(it[0], "objectid");
    if (objectid === undefined) continue;
    buildItems.push({ objectid, tf: parseTransform(attr(it[0], "transform")) });
  }

  return { unitScale, objects, buildItems };
}

function measure3mf(bytes: Uint8Array, maxTriangles: number): Measuring | null {
  let files: Record<string, Uint8Array>;
  try {
    let inflated = 0;
    files = unzipSync(bytes, {
      filter: (file) => {
        // EVERY model part, not only `3dmodel.model`. The 3MF production
        // extension (Bambu, OrcaSlicer multi-object plates, several CAD
        // exporters) puts each object's geometry in its own
        // `3D/Objects/*.model` and leaves the root part merely referencing
        // them — so reading the root alone finds no geometry and the whole
        // file was being refused. Some exporters also name the root part
        // something other than `3dmodel.model`. Reading any `*.model` covers
        // both. Nothing is ever written from these names (storage keys are
        // generated), so an odd or traversal-shaped member name is harmless.
        if (!/\.model$/i.test(file.name)) return false;
        inflated += file.originalSize ?? 0;
        if (inflated > MAX_INFLATED_BYTES) {
          throw new Error("archive inflates to an implausible size");
        }
        return true;
      },
    });
  } catch {
    return null;
  }

  const parts = new Map<string, Part3mf>();
  let triangles = 0;
  for (const name of Object.keys(files)) {
    if (!/\.model$/i.test(name)) continue;
    const xml = new TextDecoder("utf-8", { fatal: false }).decode(files[name]!);
    parts.set(name.toLowerCase(), parsePart(xml));
    triangles += (xml.match(/<triangle\b/g) ?? []).length;
    // Counted per part, so a plate split over many parts is held to the
    // same total as one part.
    if (triangles > maxTriangles) return { refused: "too_complex" };
  }
  if (parts.size === 0) return null;

  const box = emptyBox();
  let placed = 0;

  // Walk from each build item down through components, composing transforms and
  // expanding the box with every mesh vertex in its final placed position. A
  // visited set (keyed by part+object at a given depth) plus a depth cap guards
  // against a malformed file whose components reference each other in a cycle.
  const walk = (partKey: string, objectId: string, m: Mat, depth: number) => {
    if (depth > 50) return;
    const part = parts.get(partKey);
    const obj = part?.objects.get(objectId);
    if (!part || !obj) return;

    const s = part.unitScale;
    for (let i = 0; i + 2 < obj.verts.length; i += 3) {
      const x = obj.verts[i]!, y = obj.verts[i + 1]!, z = obj.verts[i + 2]!;
      expand(
        box,
        (x * m[0]! + y * m[4]! + z * m[8]! + m[12]!) * s,
        (x * m[1]! + y * m[5]! + z * m[9]! + m[13]!) * s,
        (x * m[2]! + y * m[6]! + z * m[10]! + m[14]!) * s,
      );
      placed++;
    }
    for (const c of obj.components) {
      const childKey = c.path ? normalizePart(c.path) : partKey;
      walk(childKey, c.objectid, matMul(c.tf, m), depth + 1);
    }
  };

  // The root part is the one that carries the build. Fall back to any part with
  // items, then — for a file that omits <build> entirely — to placing every
  // object at identity so such a file is still measured rather than refused.
  const roots = [...parts].filter(([, p]) => p.buildItems.length > 0);
  if (roots.length > 0) {
    for (const [key, part] of roots) {
      for (const item of part.buildItems) walk(key, item.objectid, item.tf, 0);
    }
  } else {
    for (const [key, part] of parts) {
      for (const id of part.objects.keys()) walk(key, id, IDENTITY_MAT, 0);
    }
  }

  // Last resort: if the transform walk placed nothing (an object graph we could
  // not resolve — an unusual production layout, say), fall back to the raw
  // union of every vertex so a printable file is still accepted, only with a
  // looser box. Acceptance must never regress on account of the maths above.
  if (placed === 0) {
    for (const part of parts.values()) {
      for (const obj of part.objects.values()) {
        for (let i = 0; i + 2 < obj.verts.length; i += 3) {
          expand(box, obj.verts[i]! * part.unitScale, obj.verts[i + 1]! * part.unitScale, obj.verts[i + 2]! * part.unitScale);
          placed++;
        }
      }
    }
  }

  return placed > 0 ? { box, triangles } : null;
}

// --- OBJ ---------------------------------------------------------------------
//
// Wavefront OBJ is text with no signature. Any file with a `v 1 2 3` line
// starts like one, so there is nothing to sniff: an OBJ is identified by being
// read all the way through under a grammar that refuses anything it does not
// name. A text file is not an OBJ because it parses a little; it is one
// because every line is something an OBJ says, and its faces point at
// vertices that exist.
//
// What is checked, and why each one:
//
//   * Text, and nothing else. A control byte or a NUL anywhere is a refusal,
//     which is also what keeps every binary format (an ELF, a zip, a binary
//     STL) out of this path. Bytes above 0x7f pass, because names and comments
//     may be in any encoding; nothing ever reads or shows them, and a data
//     line that holds one is not a number and is refused for that.
//   * A closed set of keywords. `v`, `vt`, `vn` and `f` carry the geometry;
//     `l`, `o`, `g`, `s`, `usemtl` and `mtllib` are accepted and ignored. The
//     rest of the format (free-form curves and surfaces, `call`, `csh`, …) is
//     refused: no slicer prints it, and `csh` is a shell command in the spec.
//   * Numbers as the viewer reads them. A coordinate is a plain decimal, which
//     `parseFloat` in the browser and a slicer's reader agree on; `NaN`,
//     `Infinity`, hex and a value past what a 32-bit float holds (the
//     precision slicers keep a mesh in) are refused rather than measured.
//   * Every reference in range when it is read: from 1 up, or from -1 back,
//     against what has been defined so far. The viewer's loader resolves them
//     the same way, so a forward reference is as broken there as a wrong one.
//   * Triangles counted as a slicer will make them, n − 2 per face, against
//     MAX_TRIANGLES. One face line can be thousands of triangles, so the
//     byte cap does not imply it.
//   * At least one face. Without one there is nothing to print, and nothing
//     to tell the file from any text with a few `v` lines in it.
//   * The box is measured over the vertices a face uses, not every `v` line:
//     an exporter may leave stray vertices behind, and a slicer prints faces.
//   * No line longer than OBJ_MAX_LINE_BYTES, which bounds every string the
//     reader makes.
//
// `mtllib` and the texture names inside a material are file names on the
// uploader's machine. They are read past and never followed, here or in the
// viewer (see model-viewer.tsx), so a hostile path in one reaches nothing.

/**
 * The longest line an OBJ may have: 1 MiB.
 *
 * Generous on purpose. The long lines in real files are n-gon faces, such as
 * the cap of a finely divided cylinder at a few bytes per corner, and 1 MiB
 * is tens of thousands of corners. It is also the size of the block the file
 * is read in, so it bounds what one decoded string can be, whatever the file
 * holds.
 */
const OBJ_MAX_LINE_BYTES = 1024 * 1024;

// The reader works on the bytes, not on decoded strings. Splitting each line
// into words with a regular expression and testing each word with another is
// correct, and eight times slower than the ASCII STL reader on a file of the
// same size: at the byte cap, several seconds with the server's event loop
// held. Scanning bytes brings it to about what the ASCII STL reader spends per
// triangle. Strings are made only where a value is needed: the coordinates of
// the vertices a face uses, in the second pass.

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const HASH = 0x23; // #
const PLUS = 0x2b; // +
const MINUS = 0x2d; // -
const DOT = 0x2e; // .
const SLASH = 0x2f; // /
const ZERO = 0x30;
const NINE = 0x39;

const isDigit = (c: number) => c >= ZERO && c <= NINE;

/** Above this, a decimal may not fit in a 32-bit float (whose largest is 3.4e38). */
const FLOAT32_DIGITS = 38;

type ObjCounts = { v: number; vt: number; vn: number };

type ObjKeyword = "v" | "vt" | "vn" | "f" | "l" | "ignored" | "comment" | "unknown";

const wordIs = (b: Uint8Array, start: number, word: string) => {
  for (let k = 0; k < word.length; k++) if (b[start + k] !== word.charCodeAt(k)) return false;
  return true;
};

/**
 * One line of a block, read word by word.
 *
 * It holds offsets into the block rather than strings: the current word is
 * `b[start, stop)`, and `at` is a cursor inside it for reading a face corner.
 * Words are separated by spaces and tabs only. Not by every Unicode space:
 * a no-break space is part of a word, so a number with one in it is refused.
 */
class ObjWords {
  private b: Uint8Array = new Uint8Array(0);
  private pos = 0;
  private end = 0;
  start = 0;
  stop = 0;
  private at = 0;
  /** The vertex the last corner named, zero-based. */
  vertex = 0;

  /** Start on `b[start, end)`, which holds one line without its break. */
  line(b: Uint8Array, start: number, end: number) {
    this.b = b;
    this.pos = start;
    this.end = end;
  }

  /** Move to the next word. False at the end of the line. */
  next(): boolean {
    const b = this.b;
    let i = this.pos;
    while (i < this.end && (b[i] === SPACE || b[i] === TAB)) i++;
    if (i >= this.end) return false;
    this.start = i;
    while (i < this.end && b[i] !== SPACE && b[i] !== TAB) i++;
    this.stop = i;
    this.pos = i;
    this.at = this.start;
    return true;
  }

  /**
   * The current word as a keyword. The closed set: anything else is
   * "unknown", and the caller refuses the file for it.
   */
  keyword(): ObjKeyword {
    const b = this.b;
    const c = b[this.start]!;
    const length = this.stop - this.start;
    if (c === HASH) return "comment";
    if (length === 1) {
      if (c === 0x76) return "v";
      if (c === 0x66) return "f";
      if (c === 0x6c) return "l";
      if (c === 0x6f || c === 0x67 || c === 0x73) return "ignored"; // o g s
    } else if (length === 2 && c === 0x76) {
      if (b[this.start + 1] === 0x74) return "vt";
      if (b[this.start + 1] === 0x6e) return "vn";
    } else if (length === 6) {
      if (wordIs(b, this.start, "usemtl") || wordIs(b, this.start, "mtllib")) return "ignored";
    }
    return "unknown";
  }

  /**
   * Whether the current word is a decimal as an OBJ writes it,
   * `[+-]?(digits[.digits?] | .digits)([eE][+-]?digits)?`, and fits in a
   * 32-bit float. Hex, `NaN` and `Infinity` are not decimals, so they fail on
   * syntax: deliberately not `Number()`, which takes `0x1f` and `Infinity`.
   */
  number(): boolean {
    const b = this.b;
    const stop = this.stop;
    let i = this.start;
    if (b[i] === PLUS || b[i] === MINUS) i++;
    let digits = 0;
    let significant = 0; // integer digits after any leading zeros
    while (i < stop && isDigit(b[i]!)) {
      if (significant > 0 || b[i] !== ZERO) significant++;
      digits++;
      i++;
    }
    if (i < stop && b[i] === DOT) {
      i++;
      while (i < stop && isDigit(b[i]!)) {
        digits++;
        i++;
      }
    }
    if (digits === 0) return false;
    let exponent = 0;
    if (i < stop && (b[i] === 0x65 || b[i] === 0x45)) {
      i++;
      const negative = b[i] === MINUS;
      if (b[i] === PLUS || b[i] === MINUS) i++;
      const first = i;
      // Capped so a thousand-digit exponent cannot overflow the count.
      while (i < stop && isDigit(b[i]!)) exponent = Math.min(exponent * 10 + b[i++]! - ZERO, 1e6);
      if (i === first) return false;
      if (negative) exponent = -exponent;
    }
    if (i !== stop) return false;
    // The value is below 10^(significant + exponent). Only when that bound
    // could pass the float's largest value is the real one worked out.
    if (significant + exponent <= FLOAT32_DIGITS) return true;
    const text = new TextDecoder("windows-1252").decode(b.subarray(this.start, stop));
    return Number.isFinite(Math.fround(Number(text)));
  }

  /**
   * Read one reference at the cursor and resolve it against the `defined`
   * elements so far: zero-based, or -1 if it is not a reference to one.
   *
   * OBJ counts from 1, so 0 refers to nothing, and a negative value counts
   * back from the last element defined (`-1` is the previous vertex). `-0` is
   * 0. Ten digits at most, so the value is always exact.
   */
  private index(defined: number): number {
    const b = this.b;
    let i = this.at;
    const negative = b[i] === MINUS;
    if (negative) i++;
    const first = i;
    let n = 0;
    while (i < this.stop && isDigit(b[i]!)) {
      if (i - first === 10) return -1;
      n = n * 10 + b[i++]! - ZERO;
    }
    if (i === first || n === 0 || n > defined) return -1;
    this.at = i;
    return negative ? defined - n : n - 1;
  }

  private slash(): boolean {
    if (this.at >= this.stop || this.b[this.at] !== SLASH) return false;
    this.at++;
    return true;
  }

  /**
   * The current word as a corner of a face (`v`, `v/vt`, `v//vn`,
   * `v/vt/vn`) or of a line (the first two): its form, 0 to 3, or -1 if it is
   * not one or names something that is not there. The vertex it names is
   * left in `vertex`.
   */
  corner(counts: ObjCounts, withNormals: boolean): number {
    const v = this.index(counts.v);
    if (v < 0) return -1;
    this.vertex = v;
    if (this.at === this.stop) return 0; // v
    if (!this.slash()) return -1;
    let form: number;
    if (this.slash()) {
      if (!withNormals || this.index(counts.vn) < 0) return -1;
      form = 2; // v//vn
    } else {
      if (this.index(counts.vt) < 0) return -1;
      if (this.at === this.stop) return 1; // v/vt
      if (!withNormals || !this.slash() || this.index(counts.vn) < 0) return -1;
      form = 3; // v/vt/vn
    }
    return this.at === this.stop ? form : -1;
  }
}

/**
 * The lines of a block, without their break or the CR of a CRLF file, as
 * `[start, end)` pairs handed to `each`. Stops early if `each` says so.
 */
function forEachObjLine(block: Uint8Array, each: (start: number, end: number) => boolean): boolean {
  let start = 0;
  while (start < block.length) {
    let end = block.indexOf(LF, start);
    if (end < 0) end = block.length;
    const next = end + 1;
    if (end > start && block[end - 1] === CR) end--;
    if (!each(start, end)) return false;
    start = next;
  }
  return true;
}

/**
 * The file as blocks of at most OBJ_MAX_LINE_BYTES that each end on a line
 * break, or null if some line is longer than that.
 *
 * Read this way rather than decoded into one string: at the byte cap that
 * string would be 250 MB, and splitting it into lines several times that.
 * The blocks are views onto the upload, not copies.
 */
function objBlocks(bytes: Uint8Array): Uint8Array[] | null {
  const blocks: Uint8Array[] = [];
  // A UTF-8 byte-order mark is text, and some Windows tools write one.
  let pos = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (pos < bytes.length) {
    let end = Math.min(pos + OBJ_MAX_LINE_BYTES, bytes.length);
    if (end < bytes.length) {
      const lastBreak = bytes.lastIndexOf(LF, end - 1);
      // No break in a whole block: a line longer than any OBJ writes.
      if (lastBreak < pos) return null;
      end = lastBreak + 1;
    }
    blocks.push(bytes.subarray(pos, end));
    pos = end;
  }
  return blocks;
}

/**
 * Read an OBJ, or say why it is not one.
 *
 * Two passes. The first checks every line and every reference, counts the
 * triangles, and notes which vertices a face uses, one bit each. The second
 * reads the `v` lines again and measures only the ones noted. The positions
 * cannot be measured in the first pass without keeping all of them, because a
 * face may use any vertex defined before it: a file of nothing but `v 0 0 0`
 * lines would then hold 33 million of them at the byte cap. The bits for the
 * same file come to 4 MB, and it is refused at the end of the first pass for
 * having no face, before the second begins.
 */
function measureObj(bytes: Uint8Array, maxTriangles: number): Measuring {
  const blocks = objBlocks(bytes);
  if (!blocks) return { refused: "not_a_model" };

  const words = new ObjWords();
  const counts: ObjCounts = { v: 0, vt: 0, vn: 0 };
  let used = new Uint8Array(1024);
  let faces = 0;
  let triangles = 0;
  let refusal: Rejection | null = null;

  /** How many numbers follow the keyword, or -1 if one of them is not a number. */
  const numbers = (most: number): number => {
    let n = 0;
    while (words.next()) if (++n > most || !words.number()) return -1;
    return n;
  };

  /** One line of the first pass. False, with `refusal` set, to stop. */
  const check = (): boolean => {
    if (!words.next()) return true; // a blank line
    const keyword = words.keyword();
    switch (keyword) {
      case "comment":
      case "ignored":
        // The rest of the line is a name, a smoothing group or a file name on
        // the uploader's machine. Nothing reads it.
        return true;
      case "v": {
        // x y z, then either an optional w or a vertex colour (r g b). Five
        // or seven numbers are neither, and are refused rather than read as
        // whichever one the reader guesses.
        const n = numbers(6);
        if (n !== 3 && n !== 4 && n !== 6) break;
        if (++counts.v > used.length * 8) {
          const grown = new Uint8Array(used.length * 2);
          grown.set(used);
          used = grown;
        }
        return true;
      }
      case "vt": {
        const n = numbers(3);
        if (n < 1) break;
        counts.vt++;
        return true;
      }
      case "vn":
        if (numbers(3) !== 3) break;
        counts.vn++;
        return true;
      case "f":
      case "l": {
        // A face, or a polyline: loose edges, which Blender writes. A line is
        // never printed and not measured, but its references are checked
        // like a face's. One element keeps to one form of corner: that is the
        // spec, and the viewer's loader relies on it, deciding from the first
        // corner whether a face has texture coordinates and normals and then
        // reading them for every corner.
        const isFace = keyword === "f";
        let n = 0;
        let form = -1;
        let ok = true;
        while (words.next()) {
          const thisForm = words.corner(counts, isFace);
          if (thisForm < 0 || (form >= 0 && thisForm !== form)) {
            ok = false;
            break;
          }
          form = thisForm;
          n++;
          if (isFace) used[words.vertex >> 3] = used[words.vertex >> 3]! | (1 << (words.vertex & 7));
        }
        if (!ok || n < (isFace ? 3 : 2)) break;
        if (isFace) {
          faces++;
          triangles += n - 2;
          if (triangles > maxTriangles) {
            refusal = "too_complex";
            return false;
          }
        }
        return true;
      }
      case "unknown":
        break;
    }
    refusal = "not_a_model";
    return false;
  };

  for (const block of blocks) {
    // Before anything else, so nothing that is not text is parsed at all.
    for (let i = 0; i < block.length; i++) {
      const c = block[i]!;
      // Tab, LF and CR are the only control bytes text has. DEL is refused too.
      if ((c < SPACE && c !== TAB && c !== LF && c !== CR) || c === 0x7f) {
        return { refused: "not_a_model" };
      }
    }
    const read = forEachObjLine(block, (start, end) => {
      words.line(block, start, end);
      return check();
    });
    if (!read) return { refused: refusal ?? "not_a_model" };
  }

  // Vertices with no face are a point cloud at best, and any text with a few
  // `v` lines is that. A face is what makes it a model.
  if (faces === 0) return { refused: "not_a_model" };

  // Every line has been checked by now, so this pass only has to find the
  // `v` lines, count them in the same order, and read the ones a face uses.
  // Windows-1252 maps each byte to one character, so offsets into the block
  // are offsets into the string.
  const decoder = new TextDecoder("windows-1252");
  const box = emptyBox();
  let v = 0;
  for (const block of blocks) {
    let text: string | null = null;
    forEachObjLine(block, (start, end) => {
      words.line(block, start, end);
      if (!words.next() || words.keyword() !== "v") return true;
      if ((used[v >> 3]! & (1 << (v & 7))) !== 0) {
        const line = (text ??= decoder.decode(block));
        const coordinate = () => {
          words.next();
          return Number(line.slice(words.start, words.stop));
        };
        expand(box, coordinate(), coordinate(), coordinate());
      }
      v++;
      return true;
    });
  }
  return { box, triangles };
}


// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/*
 * There is deliberately no print-time estimate here.
 *
 * A figure derived from the bounding box is a guess dressed as a measurement:
 * it cannot know infill, layer height, wall count or the printer's speeds,
 * and it is worst on exactly the models people care about — hollow parts and
 * lattices. The handoff's definition of done says nothing should claim to
 * know what the printer is doing, and a number someone might plan their
 * afternoon around is the kind of claim it is warning about.
 *
 * So the app shows only what it actually measured: dimensions and file size.
 *
 * To add a real one, shell out to `prusa-slicer --export-gcode` after upload
 * (in a background job — slicing takes seconds) and read
 * `; estimated printing time` out of the G-code. That number is worth
 * showing; this one was not.
 */

const round = (n: number) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Inspect an uploaded file. Extension, size and content must all agree before
 * anything is stored.
 */
export function inspectModel(
  filename: string,
  bytes: Uint8Array,
  /** The triangle limit. Only verify:models passes another, to reach it with a small file. */
  maxTriangles: number = MAX_TRIANGLES,
): Inspection {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_BYTES) return { ok: false, reason: "too_large" };

  const ext = extensionOf(filename);
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    return { ok: false, reason: "bad_extension" };
  }

  let format: ModelFormat;
  let measured: Measuring | null;

  try {
    if (isBinaryStl(bytes)) {
      format = "stl";
      measured = measureBinaryStl(bytes, maxTriangles);
    } else if (isAsciiStl(bytes)) {
      format = "stl";
      measured = measureAsciiStl(bytes, maxTriangles);
    } else if (startsWith(bytes, ZIP_MAGIC)) {
      format = "3mf";
      measured = measure3mf(bytes, maxTriangles);
      if (!measured) return { ok: false, reason: "not_a_model" };
    } else {
      // Last, because it is the only format with no signature: everything
      // that proves itself structurally has had its turn. Nothing an OBJ
      // grammar accepts can have been taken for one of the others either:
      // its bytes 80–83 are text, which as a binary STL's triangle count is
      // far over MAX_TRIANGLES, and it cannot open with `solid`, which is not
      // an OBJ keyword.
      const obj = measureObj(bytes, maxTriangles);
      if ("refused" in obj) return { ok: false, reason: obj.refused };
      format = "obj";
      measured = obj;
    }
  } catch {
    return { ok: false, reason: "corrupt" };
  }

  // The name has to agree with the bytes: a .3mf that is really an STL is a
  // sign something is wrong, even if both are printable.
  if (ext !== EXTENSION_FOR[format]) {
    return { ok: false, reason: "not_a_model" };
  }

  if (measured && "refused" in measured) return { ok: false, reason: measured.refused };
  if (!measured || measured.triangles === 0) {
    return { ok: false, reason: "no_geometry" };
  }
  if (!Number.isFinite(measured.box.min[0])) {
    return { ok: false, reason: "no_geometry" };
  }

  const size = {
    x: round(measured.box.max[0]! - measured.box.min[0]!),
    y: round(measured.box.max[1]! - measured.box.min[1]!),
    z: round(measured.box.max[2]! - measured.box.min[2]!),
  };

  return {
    ok: true,
    format,
    triangles: measured.triangles,
    size,
    dims: `${Math.round(size.x)} × ${Math.round(size.y)} × ${Math.round(size.z)} mm`,
  };
}

/**
 * A filename safe to store and echo back. The original never builds a storage
 * path — see `storageKeyFor` in storage.ts — but it is shown in the UI, so
 * strip anything path-like or controlish first.
 */
export function safeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? "model";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    // Control characters, plus the set that is path-significant or
    // reserved on Windows. Spaces, unicode and digits are kept, so a
    // person's filename still looks like their filename.
    .replace(/[\u0000-\u001f\u007f<>:"|?*\\/]/g, "")
    .trim();
  return (cleaned || "model").slice(0, 120);
}
