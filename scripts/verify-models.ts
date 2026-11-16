/**
 * Checks the upload validator against generated fixtures, including files
 * built specifically to get past it.
 *
 *   npm run verify:models
 *
 * No server and no database — this exercises `src/lib/models.ts` directly, so
 * it runs in under a second and can sit in a pre-commit hook.
 */
import { zipSync, zlibSync } from "fflate";
import {
  inspectModel,
  formatBytes,
  safeFilename,
  MAX_BYTES,
  type Rejection,
} from "../src/lib/models";
import { MAX_TRIANGLES } from "../src/lib/upload-limits";

let passed = 0;
const failures: string[] = [];

function check(name: string, ok: boolean, detail = "") {
  console.info(`  ${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `\n          ${detail}`}`);
  ok ? passed++ : failures.push(name);
}
const section = (t: string) => console.info(`\n── ${t} ${"─".repeat(Math.max(0, 52 - t.length))}`);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** The 12 triangles of an axis-aligned box from the origin to (x, y, z). */
function boxTriangles(x: number, y: number, z: number): number[][] {
  const p = [
    [0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0],
    [0, 0, z], [x, 0, z], [x, y, z], [0, y, z],
  ];
  const faces = [
    [0, 1, 2], [0, 2, 3], // bottom
    [4, 6, 5], [4, 7, 6], // top
    [0, 4, 5], [0, 5, 1], // front
    [1, 5, 6], [1, 6, 2], // right
    [2, 6, 7], [2, 7, 3], // back
    [3, 7, 4], [3, 4, 0], // left
  ];
  return faces.map((f) => f.flatMap((i) => p[i]!));
}

function binaryStl(x: number, y: number, z: number, header = "generated"): Uint8Array {
  const tris = boxTriangles(x, y, z);
  const buf = new Uint8Array(84 + tris.length * 50);
  const view = new DataView(buf.buffer);
  new TextEncoder().encodeInto(header, buf.subarray(0, 80));
  view.setUint32(80, tris.length, true);
  let off = 84;
  for (const t of tris) {
    // normal left at 0,0,0 — slicers recompute it anyway
    for (let i = 0; i < 9; i++) view.setFloat32(off + 12 + i * 4, t[i]!, true);
    off += 50;
  }
  return buf;
}

function asciiStl(x: number, y: number, z: number): Uint8Array {
  const tris = boxTriangles(x, y, z);
  let s = "solid generated\n";
  for (const t of tris) {
    s += "  facet normal 0 0 0\n    outer loop\n";
    for (let v = 0; v < 3; v++) {
      s += `      vertex ${t[v * 3]} ${t[v * 3 + 1]} ${t[v * 3 + 2]}\n`;
    }
    s += "    endloop\n  endfacet\n";
  }
  return new TextEncoder().encode(s + "endsolid generated\n");
}

function threeMf(x: number, y: number, z: number, unit = "millimeter"): Uint8Array {
  const p = [
    [0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0],
    [0, 0, z], [x, 0, z], [x, y, z], [0, y, z],
  ];
  const model =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="${unit}" xml:lang="en-US">\n<resources><object id="1" type="model"><mesh>\n<vertices>\n` +
    p.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join("\n") +
    `\n</vertices>\n<triangles>\n` +
    boxTriangles(1, 1, 1).map((_, i) => `<triangle v1="0" v2="1" v3="2" i="${i}"/>`).join("\n") +
    `\n</triangles>\n</mesh></object></resources>\n</model>`;
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(`<?xml version="1.0"?><Types/>`),
    "3D/3dmodel.model": new TextEncoder().encode(model),
  });
}

/**
 * A 3MF in the shape the *production extension* emits: the root part carries no
 * geometry of its own, only a component that references a mesh in a separate
 * `3D/Objects/*.model` part. Bambu Studio, OrcaSlicer multi-object plates and
 * several CAD exporters write this — and it was being refused because the
 * validator read only the root part. Regression guard for that bug.
 */
function threeMfProduction(x: number, y: number, z: number): Uint8Array {
  const p = [
    [0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0],
    [0, 0, z], [x, 0, z], [x, y, z], [0, y, z],
  ];
  const objectPart =
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter">\n<resources>` +
    `<object id="2" type="model"><mesh><vertices>` +
    p.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join("") +
    `</vertices><triangles>` +
    boxTriangles(1, 1, 1).map(() => `<triangle v1="0" v2="1" v3="2"/>`).join("") +
    `</triangles></mesh></object></resources>\n</model>`;
  const root =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">\n` +
    `<resources><object id="1" type="model"><components>` +
    `<component objectid="2" p:path="/3D/Objects/object_1.model"/>` +
    `</components></object></resources><build><item objectid="1"/></build>\n</model>`;
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(`<?xml version="1.0"?><Types/>`),
    "3D/3dmodel.model": new TextEncoder().encode(root),
    "3D/Objects/object_1.model": new TextEncoder().encode(objectPart),
  });
}

/**
 * A 3MF in the shape Cura writes: the mesh is stored in a scaled-down local
 * space and the real size lives in the `<build>` `<item>` transform. Reading
 * the raw vertices reports a box a thousandth of the true size — the bug that
 * showed real models as "0 × 0 × 0 mm". The item here scales by 1000, so a
 * mesh spanning `dim/1000` locally must come back as `dim` millimetres.
 */
function threeMfScaled(x: number, y: number, z: number): Uint8Array {
  const s = 1000;
  const p = [
    [0, 0, 0], [x / s, 0, 0], [x / s, y / s, 0], [0, y / s, 0],
    [0, 0, z / s], [x / s, 0, z / s], [x / s, y / s, z / s], [0, y / s, z / s],
  ];
  const model =
    `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter">\n<resources>` +
    `<object id="1" type="model"><mesh><vertices>` +
    p.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join("") +
    `</vertices><triangles>` +
    boxTriangles(1, 1, 1).map(() => `<triangle v1="0" v2="1" v3="2"/>`).join("") +
    `</triangles></mesh></object></resources>` +
    `<build><item objectid="1" transform="${s} 0 0 0 ${s} 0 0 0 ${s} 0 0 0"/></build>\n</model>`;
  return zipSync({
    "[Content_Types].xml": new TextEncoder().encode(`<?xml version="1.0"?><Types/>`),
    "3D/3dmodel.model": new TextEncoder().encode(model),
  });
}

/** The eight corners of the box from the origin to (x, y, z), as `v` lines. */
function objVertices(x: number, y: number, z: number): string {
  return [
    [0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0],
    [0, 0, z], [x, 0, z], [x, y, z], [0, y, z],
  ].map((p) => `v ${p.join(" ")}\n`).join("");
}

/** The same box's twelve triangles, 1-based, as boxTriangles orders them. */
const OBJ_BOX_TRIANGLES = [
  [1, 2, 3], [1, 3, 4], [5, 7, 6], [5, 8, 7], [1, 5, 6], [1, 6, 2],
  [2, 6, 7], [2, 7, 3], [3, 7, 8], [3, 8, 4], [4, 8, 5], [4, 5, 1],
];

/** And its six sides as quads. */
const OBJ_BOX_QUADS = [
  [1, 4, 3, 2], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8],
];

/** `f` lines, each corner written by `corner` from its 1-based vertex. */
const objFaces = (faces: number[][], corner: (v: number) => string = String) =>
  faces.map((f) => `f ${f.map(corner).join(" ")}\n`).join("");

const objBox = (x: number, y: number, z: number) =>
  new TextEncoder().encode(objVertices(x, y, z) + objFaces(OBJ_BOX_TRIANGLES));

const text = (s: string) => new TextEncoder().encode(s);

const ok = (r: ReturnType<typeof inspectModel>) => (r.ok ? r : null);
const why = (r: ReturnType<typeof inspectModel>): Rejection | "accepted" =>
  r.ok ? "accepted" : r.reason;

// ---------------------------------------------------------------------------

section("legitimate files are measured correctly");

const bin = inspectModel("hook.stl", binaryStl(78, 40, 22));
check("binary STL accepted", bin.ok, why(bin));
check("binary STL dimensions match the mesh", ok(bin)?.dims === "78 × 40 × 22 mm", ok(bin)?.dims);
check("binary STL triangle count is right", ok(bin)?.triangles === 12, String(ok(bin)?.triangles));

const asc = inspectModel("hook.stl", asciiStl(120, 18, 12));
check("ASCII STL accepted", asc.ok, why(asc));
check("ASCII STL dimensions match the mesh", ok(asc)?.dims === "120 × 18 × 12 mm", ok(asc)?.dims);

const mf = inspectModel("sign.3mf", threeMf(160, 60, 8));
check("3MF accepted", mf.ok, why(mf));
check("3MF dimensions match the mesh", ok(mf)?.dims === "160 × 60 × 8 mm", ok(mf)?.dims);

const inches = inspectModel("sign.3mf", threeMf(1, 2, 4, "inch"));
check("3MF unit attribute is honoured (inch -> mm)",
      ok(inches)?.dims === "25 × 51 × 102 mm", ok(inches)?.dims);

const microns = inspectModel("tiny.3mf", threeMf(10000, 20000, 5000, "micron"));
check("3MF micron unit is honoured", ok(microns)?.dims === "10 × 20 × 5 mm", ok(microns)?.dims);

// The bug this guards: a production-extension 3MF (geometry in a separate
// component part) was refused because only the root part was read.
const prod = inspectModel("plate.3mf", threeMfProduction(30, 20, 10));
check("3MF production extension accepted (geometry in a component part)", prod.ok, why(prod));
check("its dimensions come from the referenced part",
      ok(prod)?.dims === "30 × 20 × 10 mm", ok(prod)?.dims);

// The bug this guards: a Cura-style 3MF measured 0 × 0 × 0 because the size
// lived in the build item's transform, which was not applied.
const scaled = inspectModel("cura.3mf", threeMfScaled(30, 20, 10));
check("3MF build-item transform is applied (not 0 × 0 × 0)",
      ok(scaled)?.dims === "30 × 20 × 10 mm", ok(scaled)?.dims);

// A binary STL whose 80-byte header begins with the word "solid" — the classic
// way a naive sniffer misreads the format.
const trap = inspectModel("trap.stl", binaryStl(30, 30, 30, "solid but actually binary"));
check("a binary STL with a 'solid' header is not mistaken for ASCII",
      ok(trap)?.dims === "30 × 30 × 30 mm", ok(trap)?.dims);

section("hostile and malformed files are refused");

const cases: Array<[string, string, Uint8Array, Rejection]> = [
  ["an empty file", "x.stl", new Uint8Array(0), "empty"],
  ["a PDF renamed to .stl", "invoice.stl",
    new TextEncoder().encode("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n1 0 obj"), "not_a_model"],
  ["an ELF binary renamed to .stl", "payload.stl",
    new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, ...new Array(200).fill(0)]), "not_a_model"],
  ["an HTML file renamed to .stl", "page.stl",
    new TextEncoder().encode("<!DOCTYPE html><script>alert(1)</script>"), "not_a_model"],
  ["a .exe", "tool.exe", binaryStl(10, 10, 10), "bad_extension"],
  ["no extension at all", "model", binaryStl(10, 10, 10), "bad_extension"],
  ["a zip that is not a 3MF", "archive.3mf",
    zipSync({ "readme.txt": new TextEncoder().encode("nothing here") }), "not_a_model"],
  ["a 3MF whose model part has no vertices", "hollow.3mf",
    zipSync({ "3D/3dmodel.model": new TextEncoder().encode('<?xml version="1.0"?><model/>') }),
    "not_a_model"],
];

for (const [label, name, bytes, expected] of cases) {
  const r = inspectModel(name, bytes);
  check(`${label} is refused`, !r.ok && r.reason === expected, `got "${why(r)}", expected "${expected}"`);
}

// An STL that lies about its triangle count: the structural size check is what
// catches this, since 84 + count*50 will not equal the real length.
const liar = binaryStl(20, 20, 20);
new DataView(liar.buffer).setUint32(80, 5_000_000, true);
const liarResult = inspectModel("liar.stl", liar);
check("an STL lying about its triangle count is refused",
      !liarResult.ok && liarResult.reason === "not_a_model", why(liarResult));

// Extension and content must agree even when both are printable formats.
const mismatch = inspectModel("mislabelled.3mf", binaryStl(20, 20, 20));
check("an STL renamed to .3mf is refused", !mismatch.ok, why(mismatch));
const mismatch2 = inspectModel("mislabelled.stl", threeMf(20, 20, 20));
check("a 3MF renamed to .stl is refused", !mismatch2.ok, why(mismatch2));

// Path traversal via the archive member name must not reach the filesystem —
// nothing is ever written from the archive, but the member must not be picked
// up as the model part either.
const traversal = zipSync({
  "../../../../etc/3dmodel.model": new TextEncoder().encode('<?xml version="1.0"?><model/>'),
});
const traversalResult = inspectModel("evil.3mf", traversal);
check("a 3MF with a traversal path in its member name is refused",
      !traversalResult.ok, why(traversalResult));

// ---------------------------------------------------------------------------
// OBJ. It has no signature, so it is identified by being read through, and the
// hostile cases below are mostly text that is nearly an OBJ.
// ---------------------------------------------------------------------------

section("an OBJ is measured correctly");

const objTri = inspectModel("bracket.obj", objBox(30, 20, 10));
check("OBJ of triangles accepted", objTri.ok, why(objTri));
check("its dimensions match the mesh", ok(objTri)?.dims === "30 × 20 × 10 mm", ok(objTri)?.dims);
check("its triangle count is right", ok(objTri)?.triangles === 12, String(ok(objTri)?.triangles));
check("and it is recorded as an OBJ", ok(objTri)?.format === "obj", ok(objTri)?.format);

const objQuad = inspectModel("bracket.obj", text(objVertices(30, 20, 10) + objFaces(OBJ_BOX_QUADS)));
check("OBJ of quads accepted, two triangles each",
      ok(objQuad)?.triangles === 12 && ok(objQuad)?.dims === "30 × 20 × 10 mm",
      `${why(objQuad)} ${ok(objQuad)?.triangles}`);

// Negative indices count back from the last vertex defined: after eight, -8 is
// the first. Written straight after the vertices, so every face reaches back.
const objRelative = inspectModel("relative.obj",
  text(objVertices(40, 10, 5) + objFaces(OBJ_BOX_TRIANGLES, (v) => String(v - 9))));
check("negative (relative) indices accepted",
      ok(objRelative)?.dims === "40 × 10 × 5 mm" && ok(objRelative)?.triangles === 12, why(objRelative));

const uvs = "vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1 0\n";
const normals = "vn 0 0 1\nvn 0 0 -1\n";
const forms: Array<[string, (v: number) => string]> = [
  ["v/vt", (v) => `${v}/${((v - 1) % 4) + 1}`],
  ["v//vn", (v) => `${v}//${(v % 2) + 1}`],
  ["v/vt/vn", (v) => `${v}/${((v - 1) % 4) + 1}/-1`],
];
for (const [form, corner] of forms) {
  const r = inspectModel("formed.obj",
    text(objVertices(12, 34, 56) + uvs + normals + objFaces(OBJ_BOX_QUADS, corner)));
  check(`the ${form} corner form is accepted`, ok(r)?.dims === "12 × 34 × 56 mm", why(r));
}

// What a real exporter writes around the geometry: a header, a material
// library, object and group names, smoothing groups, a loose edge, vertex
// colours, a byte-order mark, CRLF, tabs and a name that is not ASCII.
const exported = text(
  "\uFEFF# Blender 4.2.0\r\n# www.blender.org\r\nmtllib bracket.mtl\r\no Würfel\r\n" +
  objVertices(25, 15, 5).replace(/\n/g, " 0.8 0.1 0.1\r\n") +
  "vn 0 0 1\r\nvt 0.5 0.5\r\ns 0\r\ng side\r\nusemtl Material.001\r\ns off\r\n" +
  objFaces(OBJ_BOX_QUADS).replace(/ /g, "\t").replace(/\n/g, "\r\n") +
  "l 1 7\r\n\r\n   \r\n# end\r\n",
);
const exportedResult = inspectModel("exported.obj", exported);
check("an exporter's OBJ, with everything around the geometry, is accepted",
      ok(exportedResult)?.dims === "25 × 15 × 5 mm", why(exportedResult));

// A face is what is measured: vertices nothing uses do not widen the box.
const strays = inspectModel("strays.obj",
  text(objVertices(10, 10, 10) + "v 5000 -5000 9000\n" + objFaces(OBJ_BOX_TRIANGLES) + "v -800 0 0\n"));
check("unused vertices do not count towards the size",
      ok(strays)?.dims === "10 × 10 × 10 mm", ok(strays)?.dims ?? why(strays));

// One face of a thousand corners: a long line, and n − 2 triangles.
const ring = Array.from({ length: 1000 }, (_, i) => {
  const a = (i / 1000) * 2 * Math.PI;
  return `v ${(50 + 50 * Math.cos(a)).toFixed(4)} ${(50 + 50 * Math.sin(a)).toFixed(4)} 0\n`;
}).join("");
const ngon = inspectModel("disc.obj",
  text(ring + `f ${Array.from({ length: 1000 }, (_, i) => i + 1).join(" ")}\n`));
check("an n-gon of 1000 corners is 998 triangles", ok(ngon)?.triangles === 998, why(ngon));

// The material library names a file on the uploader's machine. It is read
// past: the upload is accepted, and nothing is fetched or opened for it.
let fetched = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetched++;
  throw new Error("verify:models: the validator tried to fetch something");
}) as typeof fetch;
const mtl = inspectModel("materials.obj", text(
  "mtllib ../../../../etc/passwd /dev/zero http://169.254.169.254/latest/x.mtl C:\\Windows\\win.ini\n" +
  "usemtl ../../secret\n" + objVertices(8, 8, 8) + objFaces(OBJ_BOX_TRIANGLES)));
globalThis.fetch = realFetch;
check("an absurd mtllib path is accepted and ignored", ok(mtl)?.dims === "8 × 8 × 8 mm", why(mtl));
check("and nothing was fetched for it", fetched === 0, `${fetched} fetch call(s)`);

section("text that is nearly an OBJ is refused");

const box = objVertices(10, 10, 10);
const boxFaces = objFaces(OBJ_BOX_TRIANGLES);
const objCases: Array<[string, string, Uint8Array, Rejection]> = [
  ["any text named .obj", "notes.obj",
    text("Dear printer owner,\nplease print this for me.\nThanks!\n"), "not_a_model"],
  ["vertices and no face", "cloud.obj", text(box), "not_a_model"],
  ["only comments", "empty.obj", text("# exported by nothing\n# at all\n"), "not_a_model"],
  ["a face index past the last vertex", "far.obj", text(box + "f 1 2 9\n"), "not_a_model"],
  ["a face index of 0", "zero.obj", text(box + "f 0 1 2\n"), "not_a_model"],
  ["a face index of -0", "minus-zero.obj", text(box + "f -0 1 2\n"), "not_a_model"],
  ["a negative index reaching before the first vertex", "back.obj", text(box + "f -9 -1 -2\n"), "not_a_model"],
  ["a face using a vertex defined after it", "forward.obj",
    text("v 0 0 0\nv 1 0 0\nf 1 2 3\nv 0 1 0\n"), "not_a_model"],
  ["a face of two corners", "edge.obj", text(box + boxFaces + "f 1 2\n"), "not_a_model"],
  ["a face that mixes corner forms", "mixed.obj", text(box + uvs + "f 1/1 2 3\n"), "not_a_model"],
  ["a texture index out of range", "uv.obj", text(box + uvs + "f 1/1 2/2 3/9\n"), "not_a_model"],
  ["a normal index with no normals", "vn.obj", text(box + "f 1//1 2//1 3//1\n"), "not_a_model"],
  ["a malformed corner", "slash.obj", text(box + "f 1/ 2/ 3/\n"), "not_a_model"],
  ["an index with a plus sign", "plus.obj", text(box + "f +1 2 3\n"), "not_a_model"],
  ["a NaN coordinate", "nan.obj", text("v NaN 0 0\n" + box + boxFaces), "not_a_model"],
  ["an Infinity coordinate", "inf.obj", text("v Infinity 0 0\n" + box + boxFaces), "not_a_model"],
  ["a coordinate past a 32-bit float", "huge.obj", text("v 1e39 0 0\n" + box + boxFaces), "not_a_model"],
  ["a hex coordinate", "hex.obj", text("v 0x10 0 0\n" + box + boxFaces), "not_a_model"],
  ["a vertex of two numbers", "short.obj", text("v 1 2\n" + box + boxFaces), "not_a_model"],
  ["a vertex of five numbers", "five.obj", text("v 1 2 3 4 5\n" + box + boxFaces), "not_a_model"],
  ["a comment after a coordinate", "trailing.obj", text("v 1 2 3 # corner\n" + box + boxFaces), "not_a_model"],
  ["a NUL byte at the end", "nul.obj", text(box + boxFaces + "\0"), "not_a_model"],
  ["a NUL byte in a comment", "nul2.obj", text("# a\0b\n" + box + boxFaces), "not_a_model"],
  // In a name, which is otherwise never read: only the byte check sees it.
  ["another control byte", "bell.obj", text("o part\x07\n" + box + boxFaces), "not_a_model"],
  ["a keyword the format has but no slicer prints", "curve.obj",
    text(box + boxFaces + "cstype bspline\ncurv 0 1 1 2\n"), "not_a_model"],
  ["the spec's shell-command keyword", "csh.obj", text("csh rm -rf /\n" + box + boxFaces), "not_a_model"],
  ["an uppercase keyword", "upper.obj", text("V 1 2 3\n" + box + boxFaces), "not_a_model"],
  ["a line longer than 1 MiB", "long.obj",
    text(box + boxFaces + "# " + "x".repeat(1024 * 1024) + "\n"), "not_a_model"],
  ["an HTML page named .obj", "page.obj",
    text("<!DOCTYPE html><script>alert(1)</script>\n"), "not_a_model"],
];
for (const [label, name, bytes, expected] of objCases) {
  const r = inspectModel(name, bytes);
  check(`${label} is refused`, !r.ok && r.reason === expected, `got "${why(r)}", expected "${expected}"`);
}

// Extension and content agree across all three formats. The two STL forms
// are tried as .obj too: the ASCII one is text, and it must be the STL
// sniffer that claims it, never the OBJ reader.
const crossed: Array<[string, string, Uint8Array]> = [
  ["a binary STL renamed .obj", "binary.obj", binaryStl(20, 20, 20)],
  ["an ASCII STL renamed .obj", "ascii.obj", asciiStl(20, 20, 20)],
  ["a 3MF renamed .obj", "plate.obj", threeMf(20, 20, 20)],
  ["an OBJ renamed .stl", "bracket.stl", objBox(20, 20, 20)],
  ["an OBJ renamed .3mf", "bracket.3mf", objBox(20, 20, 20)],
  // Opens like an ASCII STL, then turns into an OBJ.
  ["text that opens like an ASCII STL", "hybrid.obj",
    text("solid x\nfacet normal 0 0 1\n" + box + boxFaces)],
  // An ASCII STL whose markers are too far apart for the STL sniffer to see:
  // it reaches the OBJ reader, which has no keyword `solid`.
  ["an ASCII STL the STL sniffer misses", "padded.obj",
    text(`solid ${"x".repeat(4000)}\n` + new TextDecoder().decode(asciiStl(20, 20, 20)).split("\n").slice(1).join("\n"))],
];
for (const [label, name, bytes] of crossed) {
  const r = inspectModel(name, bytes);
  check(`${label} is refused`, !r.ok && r.reason === "not_a_model", `got "${why(r)}"`);
}

section("an OBJ's limits hold");

// Each face line names thousands of corners, so a file of a few megabytes is
// far more than MAX_TRIANGLES triangles. The byte cap cannot catch this.
const wideFace = "f" + " 1 2 3".repeat(150_000) + "\n";
const tooMany = text("v 0 0 0\nv 1 0 0\nv 0 1 0\n" + wideFace.repeat(18));
const tooManyResult = inspectModel("dense.obj", tooMany);
check(`over 8,000,000 triangles is refused as too detailed (${formatBytes(tooMany.length)} of text)`,
      !tooManyResult.ok && tooManyResult.reason === "too_complex", why(tooManyResult));


// The reader keeps one bit per vertex rather than every position, so a file of
// nothing but vertices costs little to refuse. 64 MB here; the byte cap is 250.
const pointsOnly = new Uint8Array(64 * 1024 * 1024);
const point = text("v 0 0 0\n");
for (let i = 0; i + point.length <= pointsOnly.length; i += point.length) pointsOnly.set(point, i);
const t1 = Date.now();
const pointsResult = inspectModel("points.obj", pointsOnly);
const pointsElapsed = Date.now() - t1;
check("64 MB of vertices and no face is refused",
      !pointsResult.ok && pointsResult.reason === "not_a_model", why(pointsResult));
check("and refused in a few seconds", pointsElapsed < 4000, `took ${pointsElapsed}ms`);

section("every reader holds the triangle limit");

// A 3MF's parts are compressed, so a small upload can inflate to more triangles
// than the limit: 8,000,001 of them here, from a file of a few hundred KB.
// `<triangle/>` is the shortest element the reader counts.
const denseModel =
  `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter"><resources><object id="1" type="model"><mesh>` +
  `<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>` +
  `<triangles>` + "<triangle/>".repeat(MAX_TRIANGLES + 1) + `</triangles></mesh></object></resources></model>`;
const dense3mf = zipSync({
  "[Content_Types].xml": new TextEncoder().encode(`<?xml version="1.0"?><Types/>`),
  "3D/3dmodel.model": new TextEncoder().encode(denseModel),
});
const dense3mfResult = inspectModel("dense.3mf", dense3mf);
check(`a 3MF over 8,000,000 triangles is refused as too detailed (${formatBytes(dense3mf.length)} zipped)`,
      !dense3mfResult.ok && dense3mfResult.reason === "too_complex", why(dense3mfResult));

// The byte cap stops an ASCII STL long before eight million triangles (twelve
// bytes or more a vertex), so each reader is held to a lower limit here, the
// one argument inspectModel takes for it: one under each model's own count is
// refused, its own count is not. Every model below has 12 triangles.
for (const [name, bytes] of [
  ["box.stl (binary)", binaryStl(20, 20, 20)],
  ["box.stl (ASCII)", asciiStl(20, 20, 20)],
  ["box.3mf", threeMf(20, 20, 20)],
  ["box.obj", objBox(20, 20, 20)],
] as const) {
  const file = name.split(" ")[0]!;
  const over = inspectModel(file, bytes, 11);
  const at = inspectModel(file, bytes, 12);
  check(`${name}: 12 triangles against a limit of 11 is refused as too detailed`,
        !over.ok && over.reason === "too_complex", why(over));
  check(`${name}: and against a limit of 12 it is accepted`, at.ok && at.triangles === 12, why(at));
}
// Split over two parts, six triangles each, the count is their total.
const half = (id: number) => new TextEncoder().encode(
  `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter"><resources><object id="${id}" type="model"><mesh>` +
  `<vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="9"/></vertices>` +
  `<triangles>` + `<triangle v1="0" v2="1" v3="2"/>`.repeat(6) + `</triangles></mesh></object></resources></model>`);
const twoParts = zipSync({
  "[Content_Types].xml": new TextEncoder().encode(`<?xml version="1.0"?><Types/>`),
  "3D/Objects/a.model": half(1),
  "3D/Objects/b.model": half(2),
});
const twoOver = inspectModel("plate.3mf", twoParts, 11);
const twoAt = inspectModel("plate.3mf", twoParts, 12);
check("a 3MF whose two parts add up to more than the limit is refused as too detailed",
      !twoOver.ok && twoOver.reason === "too_complex", why(twoOver));
check("and the same two parts at the limit are accepted", twoAt.ok && twoAt.triangles === 12, why(twoAt));

section("resource limits hold");

const oversize = new Uint8Array(MAX_BYTES + 1);
oversize.set([0x50, 0x4b, 0x03, 0x04]);
const big = inspectModel("huge.stl", oversize);
check("a file over 50 MB is refused before parsing",
      !big.ok && big.reason === "too_large", why(big));

// A zip bomb: a small archive that inflates enormously. The guard has to fire
// on the declared uncompressed size, before the bytes are actually inflated.
const bombPayload = new Uint8Array(400 * 1024 * 1024);
const bomb = zipSync({ "3D/3dmodel.model": zlibSync(bombPayload, { level: 9 }) });
const t0 = Date.now();
const bombResult = inspectModel("bomb.3mf", bomb);
const elapsed = Date.now() - t0;
check("a zip bomb is refused", !bombResult.ok, why(bombResult));
check("and refused quickly, without inflating it", elapsed < 4000, `took ${elapsed}ms`);

section("presentation helpers");

check("byte formatting", formatBytes(2_517_000) === "2.4 MB", formatBytes(2_517_000));
// No print-time estimate is produced at all — the module must not grow one
// back by accident, since a guessed duration is exactly what the handoff's
// definition of done rules out.
check("nothing infers a print time",
      !Object.keys(inspectModel("x.stl", binaryStl(10, 10, 10)) as object).includes("estimate"));
check("filename traversal is stripped",
      safeFilename("../../etc/passwd.stl") === "passwd.stl");
check("unicode filenames survive",
      safeFilename("rapport été (v2).stl") === "rapport été (v2).stl");

console.info(
  `\n${passed} checks passed, ${failures.length} failed` +
    (failures.length ? `:\n  - ${failures.join("\n  - ")}` : ""),
);
process.exitCode = failures.length ? 1 : 0;
