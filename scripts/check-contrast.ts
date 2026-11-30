/**
 * Every pair of colours the app puts text or a keyline on, measured against
 * WCAG AA (#124).
 *
 *   npm run check:contrast             # the table, worst first; exit 1 on a failure
 *   npm run check:contrast -- --all    # every row, not only the ones near the line
 *
 * Reads the palette out of the CSS rather than restating it: the `@theme`
 * blocks in src/app/globals.css. Then measures:
 *
 *   - every text-on-fill pair written on one element in src/ — each class
 *     string's text-* against its bg-*, and again for hover:, disabled: and
 *     the rest, because a hover that swaps the fill swaps the ink with it;
 *   - every text-* written inside a ground in the same file, against that
 *     ground: the JSX is read, so `<div class="bg-sun text-ink"><a
 *     class="text-cherry-dk">` measures cherry-dk on sun, which no single
 *     class string says. A ground set from a variable (`${rail.bar}`) or in
 *     another component is not followed;
 *   - a few pairs written on an ancestor, which neither of those sees, listed
 *     by hand below;
 *   - the keyline and the focus ring on every ground of the counter and on
 *     the page, and what sits on the header's band, at 3:1, the bar for a
 *     component's edge (WCAG 1.4.11).
 *
 * The page is cream under the build plate's grid (`.plate`), so text written
 * straight on it is measured against both, the grid's lines where they cross
 * included.
 *
 * AA is 4.5:1 for text, 3:1 for large text (24px, or 18.66px bold) and for
 * an edge. A pair below it fails, unless it is one of the few in
 * `DINER_BELOW_AA` below, which are frozen at the ratio they have today: they
 * are reported, and fail only on getting worse.
 *
 * The 3D viewer and the "whatever" swatch are not here: one is lit, not
 * painted, and the other is a glyph with its own shade on a colour nobody
 * chose. What a page actually renders is for the screenshots to show.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ALL = process.argv.includes("--all");
const GLOBALS = "src/app/globals.css";

// --- the palette ---------------------------------------------------------

/** The body of the block opened by the first match of `open`, braces balanced. */
function block(css: string, open: RegExp): string {
  const m = open.exec(css);
  if (!m) throw new Error(`No ${open} block.`);
  let depth = 0;
  for (let i = m.index + m[0].length - 1; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(m.index + m[0].length, i);
  }
  throw new Error(`Unclosed ${open} block.`);
}

function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name, value] of body.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) out.set(name!, value!.trim());
  return out;
}

const globals = readFileSync(GLOBALS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const raw = new Map([...declarations(block(globals, /@theme\s*\{/)), ...declarations(block(globals, /@theme static\s*\{/))]);

/** A colour: red, green and blue in 0–255, alpha in 0–1. */
type Rgba = [number, number, number, number];

function fromHex(hex: string): Rgba {
  const h = hex.slice(1);
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b, a] = [0, 2, 4, 6].map((i) => parseInt(full.slice(i, i + 2) || "ff", 16));
  return [r!, g!, b!, a! / 255];
}

/** `top` painted over an opaque `under`, as the browser composites it. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i]! * a + under[i]! * (1 - a)).concat(1) as Rgba;
}

/**
 * The tokens as colours, each var() resolved as the browser does. Understands
 * a hex, a var() of another token, `transparent`, and the one color-mix() form
 * the CSS uses: a colour at a percentage, mixed with transparent — which is
 * that colour at that alpha.
 */
const palette = new Map<string, Rgba>();
{
  const parse = (v: string, seen: string[]): Rgba | undefined => {
    const ref = /^var\(--color-([\w-]+)\)$/.exec(v);
    if (ref) return resolve(ref[1]!, seen);
    if (/^#[0-9a-f]{3,8}$/i.test(v)) return fromHex(v);
    if (v === "transparent") return [0, 0, 0, 0];
    const mix = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*transparent\)$/.exec(v);
    const base = mix ? parse(mix[1]!, seen) : undefined;
    return base && [base[0], base[1], base[2], (base[3] * Number(mix![2])) / 100];
  };
  const resolve = (name: string, seen: string[] = []): Rgba | undefined => {
    const v = raw.get(name);
    return !v || seen.includes(name) ? undefined : parse(v, [...seen, name]);
  };
  for (const name of raw.keys()) {
    const colour = resolve(name);
    if (colour) palette.set(name, colour);
  }
}

/**
 * The grounds of the counter: the light fills cards, panels and menus are
 * made of, which other things sit on. A keyline and a focus ring must show on
 * each of them. The signs (sun, aqua, mint, cherry, chrome and their -dk) are
 * things, not grounds, and carry a keyline of their own.
 */
const COUNTER = ["cream", "cream-2", "cream-3", "porcelain", "cherry-wash", "aqua-wash", "sun-wash", "mint-wash"];

// --- what the source writes ----------------------------------------------

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sources(full, found);
    else if (/\.tsx?$/.test(entry)) found.push(full);
  }
  return found;
}

type Pair = { text: string; fill: string; need: number; where: Set<string> };
const pairs = new Map<string, Pair>();
function add(text: string, fill: string, need: number, where: string) {
  const key = `${text}|${fill}|${need}`;
  const p = pairs.get(key) ?? { text, fill, need, where: new Set<string>() };
  p.where.add(where);
  pairs.set(key, p);
}

/** AA's bar for a class list: 3:1 for large text (24px, or 18.66px bold), else 4.5:1. */
function needOf(classes: string[]): number {
  const px = Math.max(0, ...classes.map((c) => Number(/^text-\[([\d.]+)px\]$/.exec(c)?.[1] ?? 0)));
  return px >= 24 || (px >= 18.66 && classes.includes("font-bold")) ? 3 : 4.5;
}

/**
 * Every string literal is a candidate class list. Quoted strings are read
 * wherever they are, including inside a template's `${…}`; a template is read
 * with its `${…}` taken out. So a ternary's two halves are two lists, which is
 * what they are on the page, and never one list mixing both. Comments go
 * first: a stray backtick in one would pair classes from two elements.
 */
function classLists(code: string): string[] {
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, "$1");
  const quoted = [...bare.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map((m) => m[1] ?? m[2] ?? "");
  const templates = [...bare.matchAll(/`([^`]*)`/g)].map((m) => m[1]!.replace(/\$\{[^}]*\}/g, " "));
  return [...quoted, ...templates];
}

const colours = new Set(palette.keys());
for (const file of sources("src")) {
  for (const list of classLists(readFileSync(file, "utf8"))) {
    const classes = list.split(/\s+/);
    const by = new Map<string, { bg?: string; text?: string }>();
    for (const c of classes) {
      const m = /^((?:[\w-]+:)*)(bg|text)-([\w-]+)$/.exec(c);
      if (!m || !colours.has(m[3]!)) continue;
      const [, variant, kind, colour] = m as unknown as [string, string, "bg" | "text", string];
      const slot = by.get(variant) ?? {};
      slot[kind] = colour;
      by.set(variant, slot);
    }
    const base = by.get("") ?? {};
    const need = needOf(classes);
    for (const [variant, slot] of by) {
      const text = slot.text ?? base.text;
      const fill = slot.bg ?? base.bg;
      if (text && fill) add(text, fill, need, `${file.replace(/^src\//, "")} ${variant}`.trim());
    }
  }
}

// --- what the markup nests -------------------------------------------------

const split = (s: string) => s.split(/\s+/).filter(Boolean);

/**
 * One class list a className can produce, and the branch it was taken on for
 * each condition it went through (by the condition's source text), so that a
 * child is measured only on the parent's ground from the same branch: a chip
 * that is `on ? "bg-cherry-dk" : "bg-porcelain"` holding a count that is
 * `on ? "text-cream" : "text-ink-3"` is cream on cherry-dk or ink-3 on
 * porcelain, never the other two.
 */
type Alt = { classes: string[]; conds: Map<string, boolean> };
const consistent = (a: Map<string, boolean>, b: Map<string, boolean>) =>
  [...a].every(([k, v]) => !b.has(k) || b.get(k) === v);
const merge = (a: Map<string, boolean>, b: Map<string, boolean>) => new Map([...a, ...b]);

/**
 * The class lists a className expression can produce: a string is one, a
 * template is its text with each `${…}` filled by every list that can
 * produce, a ternary is either branch, `a && b` is b or nothing. Anything
 * else — a variable, a lookup — produces nothing known, so a ground set that
 * way is not followed (`unknown`).
 */
function alternatives(e: ts.Expression | undefined, source: ts.SourceFile): { alts: Alt[]; unknown: boolean } {
  const one = (classes: string[]): Alt[] => [{ classes, conds: new Map() }];
  if (!e) return { alts: one([]), unknown: false };
  if (ts.isParenthesizedExpression(e)) return alternatives(e.expression, source);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { alts: one(split(e.text)), unknown: false };
  if (ts.isTemplateExpression(e)) {
    let alts = one(split(e.head.text));
    let unknown = false;
    for (const span of e.templateSpans) {
      const inner = alternatives(span.expression, source);
      unknown ||= inner.unknown;
      alts = alts
        .flatMap((a) =>
          inner.alts
            .filter((b) => consistent(a.conds, b.conds))
            .map((b) => ({ classes: [...a.classes, ...b.classes, ...split(span.literal.text)], conds: merge(a.conds, b.conds) })),
        )
        .slice(0, 64);
    }
    return { alts, unknown };
  }
  if (ts.isConditionalExpression(e)) {
    const key = e.condition.getText(source).replace(/\s+/g, " ");
    const tag = (alts: Alt[], v: boolean) =>
      alts.filter((a) => !a.conds.has(key) || a.conds.get(key) === v).map((a) => ({ ...a, conds: merge(a.conds, new Map([[key, v]])) }));
    const [t, f] = [alternatives(e.whenTrue, source), alternatives(e.whenFalse, source)];
    return { alts: [...tag(t.alts, true), ...tag(f.alts, false)], unknown: t.unknown || f.unknown };
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    const key = e.left.getText(source).replace(/\s+/g, " ");
    const r = alternatives(e.right, source);
    return {
      alts: [...r.alts.map((a) => ({ ...a, conds: merge(a.conds, new Map([[key, true]])) })), { classes: [], conds: new Map([[key, false]]) }],
      unknown: r.unknown,
    };
  }
  return { alts: one([]), unknown: true };
}

/** Colour classes of one kind in a list, written without a variant. */
function baseColours(list: string[], kind: "bg" | "text") {
  const out: string[] = [];
  for (const c of list) {
    const m = /^(bg|text)-([\w-]+)$/.exec(c);
    if (m && m[1] === kind && colours.has(m[2]!)) out.push(m[2]!);
  }
  return out;
}

/**
 * Walk each file's JSX with the ground around every element: the nearest
 * enclosing element's bg-* in this file, as a set when its className has
 * branches. Each text-* written on an element with no ground of its own is
 * measured on every ground it can be in.
 */
function walkMarkup(file: string) {
  const code = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const where = (node: ts.Node) =>
    `${file.replace(/^src\//, "")}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

  /** The grounds an element can be on: each a fill, and the branches that give it. */
  type Ground = Array<{ fill: string; conds: Map<string, boolean> }>;
  const visit = (node: ts.Node, ground: Ground | null) => {
    let inner = ground;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const cls = opening.attributes.properties
        .filter(ts.isJsxAttribute)
        .find((a) => a.name.getText(source) === "className");
      const init = cls?.initializer;
      const { alts, unknown } = alternatives(
        !init ? undefined : ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) ? init.expression : undefined,
        source,
      );
      const own: Ground = [];
      for (const { classes: list, conds } of alts) {
        const bg = baseColours(list, "bg");
        const text = baseColours(list, "text");
        for (const b of bg) own.push({ fill: b, conds });
        // An ink written with no ground of its own lands on the ground around it.
        if (text.length && !bg.length) {
          const around = (ground ?? []).filter((g) => consistent(g.conds, conds));
          for (const t of text) for (const g of around) add(t, g.fill, needOf(list), `${where(node)}, inside`);
        }
      }
      // A ground this element sets becomes the one around its children. One
      // that may come from a variable is unknown, and so, then, is what is
      // around them: better a pair not measured than one measured on the
      // wrong ground.
      if (unknown) inner = null;
      else if (own.length) inner = own;
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, null);
}

for (const file of sources("src").filter((f) => f.endsWith(".tsx"))) walkMarkup(file);

// Written on an ancestor, or not in a class at all, so neither of the above
// pairs them.
add("ink", "sun", 4.5, "::selection (globals.css)");
add("cream", "ink", 4.5, "components/app-header.tsx: the band's links and wordmark");
add("ink-3", "porcelain", 4.5, "most cards: the typed meta line");
add("ink-3", "page", 4.5, "components/source-link.tsx: the footer, on the page");
add("cherry", "cream", 4.5, "hover:text-cherry on links (user-menu, invite, set-password)");

// --- measure -------------------------------------------------------------

function luminance([r, g, b]: Rgba): number {
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
}
function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100;
}

/** A colour drawn as a fill, text or a line: it must be there, and opaque. */
const solid = (name: string) => {
  const colour = palette.get(name);
  if (!colour) throw new Error(`--color-${name} does not resolve to a colour.`);
  if (colour[3] !== 1) throw new Error(`--color-${name} is drawn as a colour and must be opaque.`);
  return colour;
};

/**
 * The build plate's grid over the page: two layers of ink at the alpha
 * `.plate` gives them in globals.css, one per direction, so a point of the
 * page is cream, cream under one line, or cream under two.
 */
const PLATE = Number(/\.plate\s*\{[\s\S]*?var\(--color-ink\)\s+([\d.]+)%/.exec(globals)?.[1]);
if (!PLATE) throw new Error(`No .plate grid alpha in ${GLOBALS}.`);

/** Every colour a ground can be: a fill is its colour; the page is cream under the grid. */
function grounds(fill: string): Rgba[] {
  if (fill !== "page") return [solid(fill)];
  const cream = solid("cream");
  const line: Rgba = [...solid("ink").slice(0, 3), PLATE / 100] as Rgba;
  return [cream, over(line, cream), over(line, over(line, cream))];
}

const worstOn = (text: Rgba, ground: Rgba[]) => Math.min(...ground.map((g) => ratio(text, g)));
/** An edge at 3:1: the fill or its keyline, whichever stands out more, on the worst ground. */
const edge = (fill: string, keyline: string, on: Rgba[]) =>
  Math.min(...on.map((g) => Math.max(ratio(solid(fill), g), ratio(solid(keyline), g))));

type Row = { label: string; where: string; need: number; ratio: number };
const rows: Row[] = [];
for (const p of pairs.values()) {
  const where = [...p.where];
  rows.push({
    label: `${p.text} on ${p.fill}`,
    where: where.slice(0, 3).join("; ") + (where.length > 3 ? ` (+${where.length - 3})` : ""),
    need: p.need,
    ratio: worstOn(solid(p.text), grounds(p.fill)),
  });
}

// Edges, at 3:1: what tells a card or a ring from what it sits on.
for (const f of [...COUNTER, "page"]) {
  rows.push({ label: `keyline (ink) on ${f}`, where: "border-ink", need: 3, ratio: worstOn(solid("ink"), grounds(f)) });
  rows.push({
    label: `focus ring (cherry-dk) on ${f}`, where: ":focus-visible", need: 3,
    ratio: worstOn(solid("cherry-dk"), grounds(f)),
  });
}

// The header's band, components/app-header.tsx: ink, under the layer lines,
// which are ink too. What sits on it: the wordmark's disc (cherry) and the
// active pill (sun), each with a keyline in ink, which on ink is the fill
// alone; a hovered link (cream-2) and the Activity button (cream), likewise;
// the focus ring. The text inside each is a pair above already.
const BAND = "components/app-header.tsx, on the band";
const onBand: Array<[string, () => number]> = [
  ["cherry disc's edge", () => edge("cherry", "ink", grounds("ink"))],
  ["sun pill's edge", () => edge("sun", "ink", grounds("ink"))],
  ["Activity button's edge (cream)", () => edge("cream", "ink", grounds("ink"))],
  ["hovered link's edge (cream-2)", () => edge("cream-2", "ink", grounds("ink"))],
  ["focus ring (cherry-dk)", () => worstOn(solid("cherry-dk"), grounds("ink"))],
];
for (const [what, fn] of onBand) rows.push({ label: `${what} on the header's band`, where: BAND, need: 3, ratio: fn() });

rows.sort((x, y) => x.ratio / x.need - y.ratio / y.need);

/**
 * The pairs below AA that no token can clear without making another one
 * worse, at the ratio they have today (#124). Each is reported and not
 * failed; but only these, and only as bad as they are. A new pair below AA
 * fails, as one of these getting worse does, and so does one of these
 * clearing AA: fix one, and take it out of here.
 */
const DINER_BELOW_AA: Record<string, number> = {
  // The Delivery, Shipped and High chips, and "needs a look". Cherry carries
  // ink here and cream on the hover of Remove and Delete, and no cherry is
  // 4.5:1 to both: light enough for ink is too light for cream. The hovers
  // have it. The chips want the hovers on cherry-dk first, which is a class.
  "ink on cherry": 3.98,
  // The drop zone turns sun while a file is dragged over it, under its ink-3
  // "or click to choose a file" line. An ink-3 dark enough for sun would be
  // ink-2; the line wants text-ink-2 while dragging, which is a class.
  "ink-3 on sun": 3.17,
};

const failures: string[] = [];
const below = rows.filter((r) => r.ratio < r.need);
for (const r of below) {
  const frozen = DINER_BELOW_AA[r.label];
  if (frozen === undefined) {
    failures.push(`${r.label} is ${r.ratio}:1, needs ${r.need}:1 (${r.where}), and is not one of DINER_BELOW_AA`);
  } else if (r.ratio < frozen) {
    failures.push(`${r.label} is ${r.ratio}:1, worse than the ${frozen}:1 it was frozen at (${r.where})`);
  }
}
for (const label of Object.keys(DINER_BELOW_AA)) {
  if (!below.some((r) => r.label === label)) {
    failures.push(`"${label}" is no longer below AA — take it out of DINER_BELOW_AA.`);
  }
}

const shown = ALL ? rows : rows.filter((r) => r.ratio < r.need * 1.1);
const mark = (x: number, need: number) => `${x.toFixed(2)}${x < need ? " ✗" : ""}`;
console.info(`| pair | needs | ratio | where |`);
console.info(`| --- | --- | --- | --- |`);
for (const r of shown) console.info(`| ${r.label} | ${r.need} | ${mark(r.ratio, r.need)} | ${r.where} |`);
console.info(
  `\n${rows.length} pairs; shown: ${ALL ? "all" : "within 10% of the line"}. ` +
    `${below.length} below AA (reported, not failed while no worse than DINER_BELOW_AA).`,
);

for (const f of failures) console.error(`✗ ${f}`);
if (failures.length) process.exitCode = 1;
else console.info(`All ${rows.length} clear AA but the ${Object.keys(DINER_BELOW_AA).length} frozen, and those are no worse.`);
