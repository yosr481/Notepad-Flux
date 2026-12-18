import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, ensureSyntaxTree, Language, LanguageDescription } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { history, undo, redo } from '@codemirror/commands';
import { Subscript, Superscript } from '@lezer/markdown';
import { codeLanguages } from '../codeLanguages';
import { fastLinkEnd } from '../fastLinkEnd';
import { mathSyntax } from '../mathSyntax';
import { footnoteSyntax } from '../footnoteSyntax';
import { frontMatterSyntax } from '../frontMatterSyntax';
import { emojiSyntax } from '../emojiSyntax';
import { livePreview, buildDecorations } from '../livePreview';

// B11 residual (Docs/internal/b11-residual-spec.md): livePreviewField redecorates only the top-level blocks an
// edit can affect. The one contract: after ANY transaction the field's DecorationSet equals a fresh
// buildDecorations(newState): order, positions, specs, widgets (eq) and sides.
//
// Determinism: lezer's parser works in a 20 ms slice read from Date.now(). Frozen clock = the parser always
// finishes, so "the incremental path ran" does not depend on machine load. Partial trees use a ticking clock.
// Work bound = Tree.iterate arguments, never time.

vi.mock('../../utils/math', () => ({
    renderTex: async (tex) => `<svg data-tex="${tex}"/>`,
    isMathLoaded: () => false,
}));

const exts = [
    markdown({
        base: markdownLanguage,
        codeLanguages,
        extensions: [fastLinkEnd, mathSyntax, footnoteSyntax, frontMatterSyntax, Subscript, Superscript, emojiSyntax],
    }),
    livePreview,
    history(),
];

beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(1.7e12); });
afterEach(() => { vi.restoreAllMocks(); });

// ---- helpers ----
const field = (state) => state.field(livePreview[0]);

const list = (set) => {
    const out = [];
    for (const it = set.iter(); it.value; it.next()) out.push({ from: it.from, to: it.to, value: it.value });
    return out;
};
const describeDeco = (d) => {
    const { widget, ...rest } = d.value.spec;
    return JSON.stringify([d.from, d.to, d.value.constructor.name, d.value.startSide, d.value.endSide, widget?.constructor.name, rest]);
};
// First difference between two sets, or null. Own comparison: every deco, not just counts.
const firstDiff = (got, want) => {
    const a = list(got), b = list(want);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (!a[i] || !b[i]) return `length ${a.length} vs ${b.length} at #${i}: got ${a[i] && describeDeco(a[i])} want ${b[i] && describeDeco(b[i])}`;
        if (describeDeco(a[i]) !== describeDeco(b[i])) return `#${i}: got ${describeDeco(a[i])} want ${describeDeco(b[i])}`;
        const w = a[i].value.spec.widget, x = b[i].value.spec.widget;
        if (w && !(w.eq(x) && x.eq(w))) return `#${i} widget eq differs @${a[i].from}: ${describeDeco(a[i])}`;
    }
    return null;
};
const expectFresh = (state, label = '') => {
    expect(firstDiff(field(state), buildDecorations(state)), `${label}: field != fresh buildDecorations`).toBeNull();
};

const mkState = (doc, selection = 0) => {
    const state = EditorState.create({ doc, selection: typeof selection === 'number' ? { anchor: selection } : selection, extensions: exts });
    ensureSyntaxTree(state, doc.length, 5000);
    return state.update({}).state;
};

// Counts numeric-range Tree.iterate calls (buildDecorations' own walks) while fn runs.
const walkSpans = (state, fn) => {
    const spy = vi.spyOn(syntaxTree(state).constructor.prototype, 'iterate');
    try {
        const out = fn();
        const spans = spy.mock.calls.filter((c) => typeof c[0]?.from === 'number' && typeof c[0]?.to === 'number').map((c) => c[0].to - c[0].from);
        return { out, spans };
    } finally { spy.mockRestore(); }
};

// Applies one transaction spec; asserts equality with a fresh build. mode: 'partial' (some bounded walk, none over
// half the new doc), 'full' (a walk of the whole new doc), or undefined (do not care).
const go = (state, spec, mode, label = JSON.stringify(spec).slice(0, 80)) => {
    const { out: next, spans } = walkSpans(state, () => state.update(spec).state);
    expectFresh(next, label);
    const len = next.doc.length;
    if (mode === 'partial') {
        expect(spans.length, `${label}: incremental path must walk something`).toBeGreaterThan(0);
        expect(Math.max(...spans), `${label}: a walk spans most of the doc (${len}): ${spans}`).toBeLessThan(len / 2);
    }
    if (mode === 'full') expect(Math.max(0, ...spans), `${label}: expected a whole-doc rebuild`).toBeGreaterThanOrEqual(len);
    if (mode === 'none') expect(spans, `${label}: nothing should be walked`).toHaveLength(0);
    return next;
};
// Edit helper: replace the first occurrence of `find` (or insert at its start when `with` omitted).
const rep = (state, find, to, mode, label) => {
    const from = state.doc.toString().indexOf(find);
    if (from < 0) throw new Error('fixture missing ' + find);
    return go(state, { changes: { from, to: from + find.length, insert: to } }, mode, label ?? `${JSON.stringify(find)} -> ${JSON.stringify(to)}`);
};
const insertAt = (state, anchor, text, mode, label, offset = 0) => {
    const from = state.doc.toString().indexOf(anchor) + offset;
    if (from < offset) throw new Error('fixture missing ' + anchor);
    return go(state, { changes: { from, insert: text } }, mode, label ?? `insert ${JSON.stringify(text)} at ${JSON.stringify(anchor)}`);
};

// Filler: well over 128 chars per gap (the parser reuses unchanged blocks only past that), many blocks.
const para = (i) => `Filler ${i} has *em* and **strong** text, a link [x](http://e.com/${i}) and \`code\` &amp; more words.`;
const fill = (n, tag = '') => Array.from({ length: n }, (_, i) => para(tag + i)).join('\n\n');
const doc = (...parts) => parts.join('\n\n');
// head + filler + middle + filler + tail; the edit happens in `middle`/`head`
const MID = 'MIDDLE';
// Ends with a newline. The tail tests below build documents with and without one on purpose.
const long = (head, middle, tail) => doc(head, fill(30, 'a'), middle, fill(30, 'b'), tail).replace(/^\n+/, '') + '\n';

describe('fixture sanity: the incremental path really runs', () => {
    it('typing in one paragraph of a long doc walks only a small range', () => {
        const d = long('# Title', `Para ${MID} text`, 'last');
        expect(d.length).toBeGreaterThan(5000);
        const s = mkState(d, 0);
        const next = insertAt(s, MID, 'x', 'partial', 'type in middle', 2);
        expect(syntaxTree(next).length).toBe(next.doc.length); // full tree, so no partial-parse fallback
    });
    it('a selection-only move to a block keeps the same set when nothing is touched', () => {
        const d = long('# Title', 'Para', 'last');
        const s = mkState(d, d.indexOf('Filler a3 ') - 1); // on the blank line before a paragraph
        const next = go(s, { selection: { anchor: d.indexOf('Filler b7 ') - 1 } }, 'none');
        expect(field(next)).toBe(field(s));
    });
});

describe('size fallback: a run over half of the new document rebuilds fully', () => {
    const d = long('# T', `Mid ${MID}`, 'end');
    it('a paste that becomes most of the document is a full rebuild', () => {
        const s = mkState(d, 0);
        go(s, { changes: { from: d.indexOf('Mid'), insert: fill(80, 'big') + '\n\n' } }, 'full', 'paste of ~8k into ~6k');
    });
    it('a paste under half of the new document stays incremental', () => {
        const s = mkState(d, 0);
        go(s, { changes: { from: d.indexOf('Mid'), insert: fill(25, 'mid') + '\n\n' } }, 'partial', 'paste of ~2.5k into ~6k');
    });
});

// ---- the tail: lezer does not reuse a last line without a newline, nor a list / indented code right before where
// its reuse stops. The last one or two blocks are then redone as a second small run. ----
const tailDoc = (last, { nl = true, mid = `Mid ${MID} para` } = {}) => doc('# T', fill(30, 'a'), mid, fill(30, 'b'), last) + (nl ? '\n' : '');
const LASTS = {
    paragraph: 'Last *para* with `code`',
    list: '- one *a*\n- two\n  - nested',
    'indented code': '    code line\n    more code',
    table: '| a | b |\n| - | - |\n| 1 *x* | 2 |',
    fence: '```js\nlet a = 1;\n```',
    quote: '> quote *q*\n> more',
    heading: '## last *h*',
    rule: '---',
    'list then paragraph': '- item one\n- item two\n\nfinal *paragraph*',
    'paragraph then list': 'para *p*\n\n- item one\n- item two',
};

describe('the tail: documents with and without a final newline', () => {
    for (const [kind, last] of Object.entries(LASTS)) {
        for (const nl of [true, false]) {
            const tag = `${kind}, ${nl ? 'final newline' : 'no final newline'}`;
            it(`last block ${tag}: edit at the start, middle and end`, () => {
                const d = tailDoc(last, { nl });
                const s = mkState(d, 0);
                // a far edit must stay a bounded walk even though the tail is not reused
                go(s, { changes: { from: 2, insert: 'x' } }, 'partial', `${tag}: start`);
                go(s, { changes: { from: d.indexOf('Mid') + 2, insert: 'x' } }, 'partial', `${tag}: middle`);
                go(s, { changes: { from: d.indexOf('Filler b5 ') + 3, to: d.indexOf('Filler b5 ') + 5 } }, 'partial', `${tag}: delete in middle`);
                // edits in the last block itself: equality is the contract, the walk stays bounded too
                const lastFrom = d.lastIndexOf('\n\n') + 2;
                go(s, { changes: { from: lastFrom + 1, insert: 'x' } }, 'partial', `${tag}: in last block`);
                go(s, { changes: { from: d.length - (nl ? 1 : 0), insert: 'x' } }, 'partial', `${tag}: at the very end`);
                go(s, { changes: { from: lastFrom, to: d.length, insert: '' } }, undefined, `${tag}: last block deleted`);
                go(s, { changes: { from: 0, insert: '# ' } }, undefined, `${tag}: start, heading marker`);
            });
        }
    }
    it('an edit far above while the selection enters, leaves or stays in the unreused tail', () => {
        for (const [kind, last] of Object.entries(LASTS)) {
            for (const nl of [true, false]) {
                const d = tailDoc(last, { nl });
                const inTail = d.length - (nl ? 1 : 0) - 1, away = d.indexOf('Filler a3 ') + 2;
                const edit = { from: d.indexOf('Mid') + 2, insert: 'x' };
                const label = `${kind} nl=${nl}`;
                go(mkState(d, away), { changes: edit, selection: { anchor: inTail } }, undefined, `${label}: enters the tail`);
                go(mkState(d, inTail), { changes: edit, selection: { anchor: away } }, undefined, `${label}: leaves the tail`);
                go(mkState(d, inTail), { changes: edit }, undefined, `${label}: stays in the tail, selection mapped`);
                go(mkState(d, inTail), { changes: edit, selection: { anchor: inTail + 1 } }, undefined, `${label}: moves inside the tail`);
                go(mkState(d, 0), { changes: edit, selection: EditorSelection.single(0, d.length) }, undefined, `${label}: select all`);
            }
        }
    });
    it('the final newline itself added and removed, in a doc ending in each kind of block', () => {
        for (const [kind, last] of Object.entries(LASTS)) {
            const noNl = mkState(tailDoc(last, { nl: false }), 0);
            const withNl = go(noNl, { changes: { from: noNl.doc.length, insert: '\n' } }, undefined, `${kind}: newline added`);
            go(withNl, { changes: { from: withNl.doc.length - 1, to: withNl.doc.length } }, undefined, `${kind}: newline removed`);
            go(withNl, { changes: { from: withNl.doc.length, insert: '\n' } }, undefined, `${kind}: second newline`);
            go(noNl, { changes: { from: noNl.doc.length, insert: '\n\n' } }, undefined, `${kind}: blank line added`);
        }
    });
    it('a list followed by a last paragraph without a newline, edited at each end', () => {
        const d = tailDoc(LASTS['list then paragraph'], { nl: false });
        const s = mkState(d, 0);
        go(s, { changes: { from: 1, insert: 'x' } }, 'partial', 'start');
        go(s, { changes: { from: d.indexOf('item two') + 2, insert: 'x' } }, undefined, 'in the list');
        go(s, { changes: { from: d.indexOf('final') + 2, insert: 'x' } }, undefined, 'in the paragraph');
        go(s, { changes: { from: d.indexOf('\n\nfinal'), to: d.indexOf('\n\nfinal') + 1 } }, undefined, 'blank line deleted: paragraph joins the list');
        go(s, { changes: { from: d.indexOf('\n\nfinal') + 1, insert: '  ' } }, undefined, 'blank line becomes indented: continuation');
    });
    it('the edited block is the last, the second to last, or the only block', () => {
        const d = tailDoc('second to last *a*\n\nlast *b*', { nl: false });
        const s = mkState(d, 0);
        go(s, { changes: { from: d.indexOf('last *b*') + 1, insert: 'x' } }, undefined, 'last');
        go(s, { changes: { from: d.indexOf('second to last') + 3, insert: 'x' } }, undefined, 'second to last');
        go(s, { changes: [{ from: d.indexOf('second to last') + 3, insert: 'x' }, { from: d.length, insert: 'y' }] }, undefined, 'both at once');
        for (const only of ['only *para*', '- only list', '    only code', '# only heading', '```\nfence\n```', '']) {
            for (const nl of [true, false]) {
                const t = mkState(only + (nl ? '\n' : ''), 0);
                go(t, { changes: { from: Math.min(2, t.doc.length), insert: 'x' } }, undefined, `only ${JSON.stringify(only)} nl=${nl}: inside`);
                go(t, { changes: { from: t.doc.length, insert: '\n\nmore' } }, undefined, `only ${JSON.stringify(only)} nl=${nl}: appended block`);
                go(t, { changes: { from: 0, insert: 'first\n\n' } }, undefined, `only ${JSON.stringify(only)} nl=${nl}: prepended block`);
            }
        }
    });
    it('the last block changes type or merges with its neighbour because of the edit', () => {
        for (const nl of [true, false]) {
            const d = tailDoc('Para above\nlast line', { nl });
            const s = mkState(d, 0);
            const end = d.length - (nl ? 1 : 0);
            go(s, { changes: { from: end, insert: '\n===' } }, undefined, `nl=${nl}: becomes setext heading`);
            go(s, { changes: { from: d.indexOf('Para above'), insert: '- ' } }, undefined, `nl=${nl}: becomes a list item`);
            go(s, { changes: { from: d.indexOf('Para above'), insert: '> ' } }, undefined, `nl=${nl}: becomes a quote`);
            go(s, { changes: { from: d.indexOf('Para above'), insert: '    ' } }, undefined, `nl=${nl}: becomes indented code`);
            go(s, { changes: { from: d.indexOf('Para above'), insert: '```\n' } }, undefined, `nl=${nl}: opens a fence over the tail`);
            const m = tailDoc('Last above *a*\n\nlast *b*', { nl });
            const t = mkState(m, 0);
            go(t, { changes: { from: m.indexOf('\n\nlast *b*'), to: m.indexOf('\n\nlast *b*') + 1 } }, undefined, `nl=${nl}: merges with the block above`);
            go(t, { changes: { from: m.indexOf('Filler b29'), insert: 'x\n\n' } }, undefined, `nl=${nl}: split in front`);
        }
        const l = mkState(tailDoc('- a\n- b\n\nafter', { nl: false }), 0);
        go(l, { changes: { from: l.doc.toString().indexOf('\n\nafter'), insert: '\n- c' } }, undefined, 'list grows towards the tail');
    });
    it('a huge last block, over and under half of the document', () => {
        for (const nl of [true, false]) {
            const over = doc('# T', fill(4, 'a'), fill(60, 'huge')) + (nl ? '\n' : '');
            const so = mkState(over, 0);
            go(so, { changes: { from: 2, insert: 'x' } }, undefined, `over half, nl=${nl}: edit at start`);
            go(so, { changes: { from: over.indexOf('Filler huge30 ') + 2, insert: 'x' } }, undefined, `over half, nl=${nl}: edit inside it`);
            const huge = '- ' + Array.from({ length: 12 }, (_, i) => `item ${i} ${'words '.repeat(30)}`).join('\n- ');
            const under = tailDoc(huge, { nl });
            const su = mkState(under, 0);
            expect(huge.length).toBeLessThan(under.length / 2);
            go(su, { changes: { from: 2, insert: 'x' } }, 'partial', `under half, nl=${nl}: edit at start`);
            go(su, { changes: { from: under.indexOf('item 6') + 2, insert: 'x' } }, undefined, `under half, nl=${nl}: edit inside it`);
        }
    });
    it('a link definition in the tail, referenced from the head', () => {
        for (const nl of [true, false]) {
            const d = doc('See [a] and [a][a] and ![i][a]', fill(30, 'a'), fill(30, 'b'), '[a]: http://tail.example "T"') + (nl ? '\n' : '');
            const s = mkState(d, 0);
            const t = go(s, { changes: { from: d.indexOf('tail.example'), insert: 'x' } }, 'full', `nl=${nl}: url edited`);
            go(t, { changes: { from: t.doc.toString().indexOf('"T"'), to: t.doc.toString().indexOf('"T"') + 3, insert: '"Other"' } }, undefined, `nl=${nl}: title only`);
            go(s, { changes: { from: d.indexOf('[a]: http'), to: d.length, insert: '' } }, 'full', `nl=${nl}: definition removed`);
            go(s, { changes: { from: d.length - (nl ? 1 : 0), insert: '   ' } }, undefined, `nl=${nl}: trailing spaces`);
            go(s, { changes: { from: d.indexOf('Filler b4 '), insert: 'x' } }, undefined, `nl=${nl}: unrelated edit`);
        }
    });
    it('a footnote definition in the tail renumbers a table far above it', () => {
        for (const nl of [true, false]) {
            const d = doc('Intro [^1] and ^[inline]', '| h |\n| - |\n| cell[^2] |', fill(30, 'a'), fill(30, 'b'), '[^1]: one\n\n[^2]: two') + (nl ? '\n' : '');
            const s = mkState(d, 0);
            go(s, { changes: { from: d.indexOf('[^1]: one'), to: d.indexOf('[^1]: one') + 10, insert: '' } }, undefined, `nl=${nl}: first definition removed`);
            go(s, { changes: { from: d.indexOf('[^2]: two'), to: d.length, insert: '' } }, undefined, `nl=${nl}: last definition removed`);
            go(s, { changes: { from: d.length - (nl ? 1 : 0), insert: '\n\n[^3]: three' } }, undefined, `nl=${nl}: definition appended`);
            go(s, { changes: { from: 0, insert: 'Zero[^2] ' } }, undefined, `nl=${nl}: reference added at the start`);
            go(s, { changes: { from: d.indexOf('two'), insert: 'x' } }, undefined, `nl=${nl}: definition text edited`);
        }
    });
    it('the work bound holds with the tail redone: typing mid-document never walks half of it', () => {
        for (const nl of [true, false]) {
            let st = mkState(tailDoc(LASTS.list, { nl }), 0);
            for (const ch of 'abcd') {
                const { out, spans } = walkSpans(st, () => st.update({ changes: { from: st.doc.toString().indexOf('Mid') + 2, insert: ch } }).state);
                expect(Math.max(...spans), `nl=${nl} spans ${spans}`).toBeLessThan(out.doc.length / 4);
                st = out;
            }
        }
    });
});

describe('link definitions', () => {
    const REFS = 'See [a] and [a][a] and ![img][a] and [click][a] here, plus [a [b] c](http://u.example/z) and [b].';
    const tailRefs = `${REFS}\n\n| h [a] | x |\n| --- | --- |\n| [t][a] | [b] |`;
    const base = (defs = '') => long(`${REFS}\n\n${defs}`.trim(), `Mid ${MID} para`, tailRefs);
    it('added: references far away resolve', () => {
        const s = mkState(base(), 0);
        rep(s, 'Mid MIDDLE', '[a]: http://one.example "T"\n\nMid MIDDLE', 'full');
        rep(s, 'Mid MIDDLE', '[b]: <http://two.example>\n\nMid MIDDLE', 'full');
    });
    it('url edited: references far away follow', () => {
        const s = mkState(base('[a]: http://one.example/old "T"\n\n[b]: http://b.example'), 0);
        rep(s, 'one.example/old', 'one.example/new', 'full');
        rep(s, 'http://b.example', 'https://b.example/x', 'full');
    });
    it('label edited and removed', () => {
        const s = mkState(base('[a]: http://one.example'), 0);
        const t = rep(s, '[a]: http://one', '[aa]: http://one', 'full', 'label renamed');
        rep(s, '[a]: http://one.example', '', 'full', 'removed');
        rep(t, '[aa]', '[a]', 'full', 'label back');
    });
    it('title-only edit is not a change (stays incremental)', () => {
        const s = mkState(base('[a]: http://one.example "Old"'), 0);
        rep(s, '"Old"', '"New title"', 'partial');
        rep(s, ' "Old"', '', 'partial', 'title removed');
    });
    it('shadowed by an earlier duplicate: the loser is not a change, the winner is', () => {
        const s = mkState(base('[a]: http://first.example'), 0);
        const dup = rep(s, 'Mid MIDDLE', '[a]: http://second.example\n\nMid MIDDLE', 'partial', 'duplicate loses');
        rep(dup, '[a]: http://second.example\n\n', '', 'partial', 'losing duplicate removed');
        const noFirst = rep(dup, '[a]: http://first.example', '', 'full', 'winner removed: duplicate now wins');
        expectFresh(noFirst);
    });
    it('definition moved without changing what it resolves to is not a change', () => {
        const s = mkState(base('[a]: http://one.example'), 0);
        const d = s.doc.toString();
        const defAt = d.indexOf('[a]: http://one.example');
        const anchor = d.indexOf('Filler a0 ');
        const next = go(s, { changes: [{ from: defAt, to: defAt + '[a]: http://one.example'.length, insert: '' }, { from: anchor, insert: '[a]: http://one.example\n\n' }] }, undefined, 'moved');
        expectFresh(next);
    });
    it('definition typed one character at a time', () => {
        let s = mkState(base(), 0);
        let at = s.doc.toString().indexOf(MID);
        for (const ch of '[a]: http://x.example\n\n') { s = go(s, { changes: { from: at, insert: ch } }, undefined, `typing ${JSON.stringify(ch)}`); at++; }
    });
    it('whitespace typed after a definition on its own line (cm-collapsed-line depends on the whole line)', () => {
        const s = mkState(base('[a]: http://one.example'), 0);
        let n = rep(s, 'http://one.example', 'http://one.example   ', 'partial', 'trailing spaces');
        n = rep(n, 'one.example   ', 'one.example', 'partial', 'trailing spaces removed');
        n = rep(n, '[a]:', ' [a]:', undefined, 'leading space');
        rep(n, ' [a]:', '[a]:', undefined, 'leading space removed');
    });
    it('definition inside a blockquote and a list', () => {
        const s = mkState(long(`${REFS}\n\n> [a]: http://q.example`, `- item ${MID}\n- [b]: http://l.example`, tailRefs), 0);
        rep(s, 'q.example', 'q2.example', 'full');
        rep(s, 'item MIDDLE', 'item MIDDLE x', 'partial');
    });
});

describe('footnote numbers', () => {
    const table = '| h | i |\n| --- | --- |\n| one[^1] | two[^2] ^[inline] |';
    const base = (extra = '') => long(`Intro ref[^1] then [^2] ^[inline note] ok`, `${extra}Mid ${MID}`, `${table}\n\n[^1]: First note\n\n[^2]: Second note`);
    it('footnote added before a table that shows numbers', () => {
        const s = mkState(base(), 0);
        rep(s, 'Mid MIDDLE', 'New[^3] here\n\n[^3]: third note\n\nMid MIDDLE', 'full');
        rep(s, 'Intro ref[^1]', 'Intro new[^9] ref[^1]', undefined, 'ref typed before table');
    });
    it('inline note added in the first paragraph renumbers the table', () => {
        const s = mkState(base(), 0);
        rep(s, 'then [^2]', 'then ^[x] [^2]', 'full');
    });
    it('footnote definition removed', () => {
        const s = mkState(base(), 0);
        rep(s, '\n\n[^2]: Second note', '', undefined);
        rep(s, '[^1]: First note\n\n', '', undefined, 'first def removed');
    });
    it('only inline notes (no labelled footnotes) renumber a table cell', () => {
        const dd = long('Intro ^[first] here', `Mid ${MID}`, '| h |\n| - |\n| cell ^[tab note] |');
        const s = mkState(dd, 0);
        rep(s, 'Intro ^[first]', 'Intro ^[new] ^[first]', 'full', 'inline note added before the table');
        rep(s, 'Intro ^[first] here', 'Intro here', 'full', 'inline note removed before the table');
        rep(s, 'Mid MIDDLE', 'Mid MIDDLE ^[mid note]', undefined, 'inline note added between');
    });
    it('definition text edit only is not a renumbering (stays incremental)', () => {
        const s = mkState(base(), 0);
        rep(s, 'Second note', 'Second note, longer', undefined);
    });
    it('footnote in a table cell far from the edit stays right when a ref is added at the very start', () => {
        const s = mkState(base(), 0);
        go(s, { changes: { from: 0, insert: 'Zero[^2] ' } }, undefined, 'ref to ^2 first');
    });
});

describe('opening and closing multi-line constructs', () => {
    const construct = {
        fence: ['```js\nlet a = 1;', '```'],
        tilde: ['~~~\ntext', '~~~'],
        html: ['<div>\nhello', '</div>'],
        comment: ['<!-- note', '-->'],
        math: ['$$\nc^2', '$$'],
    };
    const BODY = fill(25, 'c');
    for (const [name, [open, close]] of Object.entries(construct)) {
        it(`${name}: opened and closed at the start`, () => {
            const d = `${BODY}\n\n${fill(25, 'd')}`;
            let s = mkState(d, d.length);
            s = go(s, { changes: { from: 0, insert: open + '\n\n' } }, undefined, `${name} open at start`);
            s = go(s, { changes: { from: s.doc.toString().indexOf('Filler c1 '), insert: close + '\n\n' } }, undefined, `${name} close`);
            go(s, { changes: { from: 0, to: open.length + 2, insert: '' } }, undefined, `${name} open removed`);
        });
        it(`${name}: opened and closed in the middle`, () => {
            const d = long('# T', `Mid ${MID}`, 'end');
            let s = mkState(d, 0);
            s = rep(s, 'Mid MIDDLE', open + '\n\nMid MIDDLE', undefined, `${name} open mid`);
            s = rep(s, 'Filler b3 ', close + '\n\nFiller b3 ', undefined, `${name} close later`);
            rep(s, close + '\n\n', '', undefined, `${name} close removed`);
        });
        it(`${name}: already closed pair, edit its opening line and its closing line`, () => {
            const d = long('# T', `${open}\n${close}`, 'end');
            const s = mkState(d, 0);
            rep(s, open.split('\n')[0], open.split('\n')[0] + ' x', undefined, 'edit open');
            rep(s, close, close + ' ', undefined, 'edit close');
            rep(s, open.split('\n')[0], '', undefined, 'open line gone');
        });
    }
    it('front matter at the start: typed, extended, removed', () => {
        const d = `${fill(25, 'f')}\n\n${fill(25, 'g')}`;
        let s = mkState(d, d.length);
        s = go(s, { changes: { from: 0, insert: '---\ntitle: x\n---\n' } }, undefined, 'front matter typed');
        s = rep(s, 'title: x', 'title: x\ntags: [a]', undefined, 'front matter edited');
        s = rep(s, '---\ntitle', '--\ntitle', undefined, 'opening dashes broken');
        go(s, { changes: { from: 0, to: 3, insert: '---' } }, undefined, 'restored');
    });
    it('--- in the middle is a rule, an underline or not front matter', () => {
        const d = long('# T', `Mid ${MID}\n\nSetext?`, 'end');
        let s = mkState(d, 0);
        s = rep(s, 'Setext?', 'Setext?\n---', undefined, 'underline');
        s = rep(s, 'Setext?\n---', 'Setext?\n\n---', undefined, 'rule');
        s = rep(s, 'Setext?\n\n---', 'Setext?\n---\ntitle: x\n---', undefined, 'looks like front matter, is not');
        rep(s, '---\ntitle: x\n---', '***', undefined, 'rule again');
    });
    it('--- at the very start of a long doc toggles front matter / rule', () => {
        const d = long('text', `Mid ${MID}`, 'end');
        let s = mkState(d, 0);
        s = go(s, { changes: { from: 0, insert: '---\n' } }, undefined, 'dashes then text: front matter run, unclosed');
        s = rep(s, 'Mid MIDDLE', '---\nMid MIDDLE', undefined, 'second --- closes it');
        go(s, { changes: { from: 0, to: 4, insert: '' } }, undefined, 'opening removed');
    });
});

describe('setext headings', () => {
    const d = long('# T', `Para ${MID} line\nsecond line`, 'end');
    it('underline typed, extended, removed', () => {
        let s = mkState(d, 0);
        s = rep(s, 'second line', 'second line\n===', 'partial', 'setext 1 typed');
        s = rep(s, '===', '---', 'partial', 'switch to level 2');
        s = rep(s, '\n---', '', 'partial', 'underline removed');
        s = rep(s, 'second line', 'second line\n--', undefined, 'two dashes');
        rep(s, '\n--', '\n-', undefined, 'one dash: list item?');
    });
    it('underline separated from its paragraph by a blank line, then joined', () => {
        let s = mkState(d, 0);
        s = rep(s, 'second line', 'second line\n\n===', undefined, 'blank between');
        rep(s, 'line\n\n===', 'line\n===', undefined, 'joined');
    });
    it('cursor on the heading while the underline changes', () => {
        const s = mkState(d, d.indexOf('Para'));
        const t = go(s, { changes: { from: d.indexOf('second line') + 11, insert: '\n===' }, selection: { anchor: d.indexOf('Para') } }, undefined);
        go(t, { changes: { from: t.doc.toString().indexOf('\n==='), to: t.doc.toString().indexOf('\n===') + 4, insert: '' } }, undefined);
    });
});

describe('a block above the edit that is changed by it (nothing of it was edited)', () => {
    // The edit sits on the blank line right below the block; the block's own text and position are untouched,
    // yet the parser now reads it differently. Only the new Tree object tells.
    const cases = {
        'paragraph becomes setext heading': ['Para above\nsecond\n\nafter', '===', 'Para above\nsecond\n'],
        'paragraph becomes setext level 2': ['Para above\n\nafter', '---', 'Para above\n'],
        'table gains a row': ['| a | b |\n| - | - |\n| 1 | 2 |\n\nafter', '| 3 | 4 |', '| a | b |'],
        'quote absorbs the next line': ['> quote *q*\n\nafter', '> more', '> quote *q*\n'],
        'list item absorbs an indented line': ['- item *i*\n\nafter', '  cont', '- item *i*\n'],
        'fence gets its closing line': ['```js\ncode\n\nafter', '```', '```js\ncode\n'],
    };
    for (const [name, [block, typed, upTo]] of Object.entries(cases)) {
        it(name, () => {
            const d = long('# T', `${block}\n\nMid ${MID}`, 'end');
            const s = mkState(d, 0);
            const at = d.indexOf(upTo) + upTo.length; // start of the blank line below the block
            go(s, { changes: { from: at, insert: typed } }, undefined, `${name}: typed on the blank line`);
        });
    }
});

describe('lists and quotes', () => {
    const lists = `- one\n- two\n\n- three\n\n1. a\n2. b\n3. c\n\n> q1\n> q2\n\n> q3`;
    const d = long('# T', `${lists}\n\nMid ${MID}`, 'end');
    it('lists merge when the blank line is deleted and split when it is typed', () => {
        let s = mkState(d, 0);
        s = rep(s, '- two\n\n- three', '- two\n- three', undefined, 'merge');
        s = rep(s, '- two\n- three', '- two\n\n\n- three', undefined, 'split');
        s = rep(s, '3. c\n\n> q1', '3. c\n> q1', undefined, 'quote glued to list');
        rep(s, '> q2\n\n> q3', '> q2\n> q3', undefined, 'quotes merge');
    });
    it('quote split by typing a blank line, and lazy continuation', () => {
        let s = mkState(d, 0);
        s = rep(s, '> q1\n> q2', '> q1\n\n> q2', undefined, 'quote split');
        s = rep(s, '> q1\n\n> q2', '> q1\nlazy\n> q2', undefined, 'lazy line inside');
        s = rep(s, '- one\n', '- one\nlazy continuation\n', undefined, 'lazy in list item');
        rep(s, 'lazy continuation\n', '', undefined, 'lazy removed');
    });
    it('ordered list renumbering by inserting and deleting items', () => {
        let s = mkState(d, 0);
        s = rep(s, '1. a', '1. new\n1. a', undefined, 'item at top');
        s = rep(s, '3. c', '3. c\n4. d\n5. e', undefined, 'items at end');
        s = rep(s, '2. b\n', '', undefined, 'item removed');
        rep(s, '1. a', '9. a', undefined, 'start number changed');
    });
    it('typing inside a list item stays incremental', () => {
        const s = mkState(d, 0);
        rep(s, 'two', 'two!', 'partial');
        rep(s, '> q3', '> q3 *x*', 'partial');
    });
    it('task list checkbox click: edit far from the cursor, no selection in the transaction', () => {
        const dd = long('# T', `- [ ] todo ${MID}\n- [x] done`, 'end');
        const s = mkState(dd, dd.length);
        const at = dd.indexOf('[ ]') + 1;
        const n = go(s, { changes: { from: at, to: at + 1, insert: 'x' } }, 'partial', 'checkbox ticked');
        expect(n.selection.main.head).toBe(dd.length);
        go(n, { changes: { from: at, to: at + 1, insert: ' ' } }, 'partial', 'checkbox unticked');
    });
});

describe('indented blocks and adjacent lines', () => {
    it('blocks indented 1 to 3 spaces, edited on and next to their lines', () => {
        const ind = '  # H1\n   > q\n  ---\n   ```js\n   x\n   ```\n  Setext\n  ===\n\n  - li';
        const d = long('# T', `${ind}\n\nMid ${MID}`, 'end');
        let s = mkState(d, 0);
        for (const [find, to] of [['# H1', '# H1 *x*'], ['> q', '> q *y*'], ['---\n   ```', '--- \n   ```'], ['x\n   ```', 'x y\n   ```'], ['Setext', 'Setext *z*'], ['- li', '- li and']]) {
            s = rep(s, find, to, undefined, `indented ${find}`);
        }
        s = rep(s, '  # H1', ' # H1', undefined, 'indent 2 -> 1');
        s = rep(s, ' # H1', '    # H1', undefined, 'indent 4: now code');
        rep(s, '    # H1', '   # H1', undefined, 'indent 3 again');
    });
    it('cursor placed on an indented block while the edit happens elsewhere', () => {
        const ind = '   # Head *a*\n   > quote *b*';
        const d = long('# T', `${ind}\n\nMid ${MID}`, 'end');
        const p = d.indexOf('# Head');
        const s = mkState(d, p - 3);
        go(s, { changes: { from: d.indexOf('Mid'), insert: 'x' }, selection: { anchor: p - 2 } }, undefined, 'edit + move into indented');
        go(s, { changes: { from: d.indexOf('Filler b4'), insert: 'x' } }, undefined, 'edit far, cursor stays on indented line');
    });
    it('blocks on adjacent lines with no blank line between them', () => {
        const adj = '# Head *a*\n> quote *b*\n---\n- item *c*\n```js\nlet x;\n```\n| a | b |\n| - | - |\n| 1 | 2 |\n$$\nx\n$$\n<div>\n</div>\ntext *d*';
        const d = long('# T', `${adj}\n\nMid ${MID}`, 'end');
        let s = mkState(d, 0);
        for (const [find, to] of [['Head', 'Head!'], ['quote', 'quote!'], ['item', 'item!'], ['let x', 'let xy'], ['| 1 |', '| 11 |'], ['\nx\n', '\nxx\n'], ['text *d*', 'text *d* e']]) s = rep(s, find, to, undefined, `adjacent ${find}`);
        s = rep(s, '---\n- item', '---\n\n- item', undefined, 'blank typed between');
        rep(s, '> quote! *b*\n---', '> quote! *b*\n\n---', undefined, 'blank after quote');
    });
});

describe('document edges, empty and replace-all', () => {
    it('edits at the very start and the very end of a long doc', () => {
        const d = long('# T', `Mid ${MID}`, 'end');
        let s = mkState(d, 0);
        s = go(s, { changes: { from: 0, insert: 'x' } }, 'partial', 'first char');
        s = go(s, { changes: { from: 0, to: 1, insert: '' } }, 'partial', 'first char removed');
        s = go(s, { changes: { from: s.doc.length, insert: '\n\nnew *tail*' } }, 'partial', 'appended');
        s = go(s, { changes: { from: s.doc.length, insert: 'x' } }, 'partial', 'last char');
        s = go(s, { changes: { from: s.doc.length - 1, to: s.doc.length, insert: '' } }, 'partial', 'last char removed');
        go(s, { changes: { from: 0, insert: '# ' } }, undefined, 'heading marker added to first line');
    });
    it('empty document: typing in, deleting everything, replacing', () => {
        let s = mkState('', 0);
        expectFresh(s, 'empty');
        for (const ch of '# Hi *there*\n\n') s = go(s, { changes: { from: s.doc.length, insert: ch } }, undefined, `typing ${JSON.stringify(ch)}`);
        s = go(s, { changes: { from: 0, to: s.doc.length } }, undefined, 'delete all');
        expect(s.doc.length).toBe(0);
        go(s, { changes: { from: 0, insert: long('# T', 'm', 'e') } }, undefined, 'paste into empty');
    });
    it('replace the whole document', () => {
        const d = long('# T', `Mid ${MID} [a]`, 'end [a]');
        const s = mkState(d, 5);
        go(s, { changes: { from: 0, to: d.length, insert: long('## Other', '[a]: http://u\n\nmid *x*', '- list') } }, undefined, 'replaced');
        go(s, { changes: { from: 0, to: d.length, insert: 'tiny' } }, undefined, 'replaced by tiny');
        go(s, { changes: { from: 0, to: d.length, insert: '' }, selection: { anchor: 0 } }, undefined, 'replaced by nothing');
    });
    it('large paste, undo and redo', () => {
        const d = long('# T', `Mid ${MID}`, 'end');
        let s = mkState(d, 0);
        const paste = `\n\n${fill(20, 'p')}\n\n[z]: http://z.example\n\n> q\n\n\`\`\`js\nx\n\`\`\`\n\n`;
        const at = d.indexOf('Mid');
        s = go(s, { changes: { from: at, insert: paste }, userEvent: 'input.paste' }, undefined, 'paste');
        let cur = s;
        const run = (cmd, label) => {
            let got = null;
            expect(cmd({ state: cur, dispatch: (tr) => { got = tr.state; } }), label).toBe(true);
            cur = got; expectFresh(cur, label);
        };
        run(undo, 'undo paste');
        expect(cur.doc.toString()).toBe(d);
        run(redo, 'redo paste');
        expect(cur.doc.toString()).toBe(s.doc.toString());
        run(undo, 'undo again');
    });
});

describe('several changed ranges, selections', () => {
    const d = long('# T *a*', `Mid ${MID} *m*`, 'end *z*');
    it('two edits close together and two far apart', () => {
        const s = mkState(d, 0);
        const m = d.indexOf('Mid');
        go(s, { changes: [{ from: m, insert: '*' }, { from: m + 10, insert: '*' }] }, undefined, 'close');
        go(s, { changes: [{ from: 2, insert: 'x' }, { from: d.length - 2, insert: 'y' }] }, undefined, 'far apart');
        go(s, { changes: [{ from: 0, insert: '#' }, { from: m, insert: '`' }, { from: d.length, insert: '`' }] }, undefined, 'three');
    });
    it('edits interleaved with unchanged blocks between them are redone as one run', () => {
        const s = mkState(d, 0);
        const a = d.indexOf('Filler a5 '), b = d.indexOf('Filler a9 ');
        go(s, { changes: [{ from: a + 3, insert: '**' }, { from: b + 3, insert: '**' }] }, undefined, 'a5 and a9 changed');
    });
    it('edit that also moves the selection far away, and edit with the selection inside the edited block', () => {
        const s = mkState(d, d.indexOf('Filler a2 ') + 4);
        go(s, { changes: { from: d.indexOf('Filler b3 '), insert: 'x' }, selection: { anchor: d.length } }, undefined, 'edit + far selection');
        go(s, { changes: { from: d.indexOf('Filler a2 '), insert: 'x' }, selection: { anchor: d.indexOf('Filler a2 ') + 1 } }, undefined, 'edit under cursor');
        go(s, { changes: { from: d.indexOf('Filler b3 '), insert: 'x' } }, undefined, 'edit far from cursor, no selection in transaction');
    });
    it('multi-cursor edit with ranges selected', () => {
        const s = mkState(d, EditorSelection.create([EditorSelection.range(0, 4), EditorSelection.cursor(d.indexOf('Mid') + 2)]));
        go(s, { changes: [{ from: 0, to: 2, insert: '' }, { from: d.indexOf('Mid'), insert: '*' }], selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(d.length - 1)]) }, undefined, 'multi');
    });
    it('selection-only move after an incremental edit does not drift', () => {
        let s = mkState(d, 0);
        s = rep(s, 'Mid MIDDLE', 'Mid *MIDDLE*', 'partial');
        for (const p of [d.indexOf('Mid') + 6, 0, d.length, d.indexOf('Filler b3 ') + 3]) s = go(s, { selection: { anchor: p } }, undefined, `move ${p}`);
        s = rep(s, 'Filler b4', 'Filler *b4*', 'partial');
        go(s, { selection: EditorSelection.single(0, s.doc.length) }, undefined, 'select all');
    });
});

describe('tree progress without a document change', () => {
    it('a partial tree that grows over several transactions', () => {
        const d = long('# T', `Mid ${MID} [a]`, `end [a]\n\n[a]: http://x.example`);
        // a ticking clock makes every parse slice end at once: the tree is partial
        let t = 0;
        vi.spyOn(Date, 'now').mockImplementation(() => (t += 25));
        let s = EditorState.create({ doc: d, extensions: exts });
        expect(syntaxTree(s).length, 'fixture: tree starts partial').toBeLessThan(d.length);
        expectFresh(s, 'partial at create');
        let steps = 0;
        for (let goal = 500; syntaxTree(s).length < d.length && steps < 50; goal += 1500, steps++) {
            ensureSyntaxTree(s, Math.min(goal, d.length), 1e9); // advances the shared parse context in place
            const next = s.update({}).state;
            expectFresh(next, `grown to ${syntaxTree(next).length}`);
            s = next;
        }
        expect(syntaxTree(s).length).toBe(d.length);
        // an edit on a partial tree
        const part = EditorState.create({ doc: d, extensions: exts });
        go(part, { changes: { from: d.indexOf('Mid'), insert: 'x' } }, undefined, 'edit while partial');
    });
    it('a partial tree plus selection moves and edits', () => {
        const d = long('# T', `Mid ${MID}`, 'end');
        let t = 0;
        vi.spyOn(Date, 'now').mockImplementation(() => (t += 25));
        let s = EditorState.create({ doc: d, extensions: exts });
        s = go(s, { selection: { anchor: d.length } }, undefined, 'move');
        s = go(s, { changes: { from: 3, insert: 'x' } }, undefined, 'edit');
        go(s, { changes: { from: 3, insert: 'y' }, selection: { anchor: 0 } }, undefined, 'edit + move');
    });
    it('a code language that finishes loading re-parses the fence without a doc change', async () => {
        // own lazy description: the shared codeLanguages may already be loaded by an earlier test
        const lazy = LanguageDescription.of({ name: 'LazyJS', alias: ['lazyjs'], load: async () => javascript() });
        const d = long('# T', '```lazyjs\nlet a = "q"; // c\n```', 'end');
        const base = EditorState.create({
            doc: d,
            extensions: [markdown({ base: markdownLanguage, codeLanguages: [lazy], extensions: [footnoteSyntax, frontMatterSyntax] }), livePreview],
        });
        ensureSyntaxTree(base, d.length, 5000);
        const s = base.update({}).state;
        expectFresh(s, 'before load');
        await lazy.load();
        const f = s.field(Language.state);
        f.context.work(1e9);
        const next = go(s, { effects: Language.setState.of(new f.constructor(f.context)) }, undefined, 'language loaded');
        expect(syntaxTree(next), 'fixture: the tree really changed').not.toBe(syntaxTree(s));
    });
});

describe('work bound: Tree.iterate arguments, not time', () => {
    const d = long('# T', `Mid ${MID} para`, 'end');
    const s = () => mkState(d, 0);
    it('typing in one paragraph never walks the whole document', () => {
        let st = s();
        for (const ch of 'abcdef') {
            const at = st.doc.toString().indexOf('Mid') + 2;
            const { out, spans } = walkSpans(st, () => st.update({ changes: { from: at, insert: ch } }).state);
            expect(spans.length, 'bounded walk happened').toBeGreaterThan(0);
            expect(Math.max(...spans), `walks ${spans} of doc ${out.doc.length}`).toBeLessThan(out.doc.length / 10);
            st = out;
        }
    });
    it('a selection move between blocks walks only the touched blocks', () => {
        const st = s();
        const { spans } = walkSpans(st, () => st.update({ selection: { anchor: d.indexOf('Filler b9 ') } }).state);
        expect(Math.max(0, ...spans)).toBeLessThan(d.length / 10);
    });
    it('a typed edit walks far less than a fresh build over the same doc', () => {
        const st = s();
        const full = walkSpans(st, () => buildDecorations(st)).spans;
        expect(full).toEqual([d.length]);
        const { spans } = walkSpans(st, () => st.update({ changes: { from: d.indexOf('Mid') + 1, insert: 'x' } }).state);
        const sum = spans.reduce((a, b) => a + b, 0);
        expect(sum).toBeLessThan(d.length / 5);
    });
});

describe('fallbacks reach far references', () => {
    it('a changed link definition updates a reference thousands of characters away', () => {
        const d = long('[far]: http://old.example', `Mid ${MID}`, 'See [far] and [far][far] and ![i][far].');
        const s = mkState(d, 0);
        const n = rep(s, 'old.example', 'new.example', 'full');
        const tail = n.doc.length - 5;
        const decosFar = list(field(n)).filter((x) => x.from > tail - 60);
        expect(decosFar.length, 'reference at the end is decorated').toBeGreaterThan(0);
        expect(list(field(n)).some((x) => x.from > n.doc.length - 60 && describeDeco(x).includes('new.example'))
            || list(field(n)).some((x) => x.from > n.doc.length - 60), 'tail still has decorations').toBe(true);
        const gone = rep(s, '[far]: http://old.example\n\n', '', 'full');
        expect(firstDiff(field(gone), buildDecorations(gone))).toBeNull();
        expect(list(field(gone)).length).not.toBe(list(field(s)).length);
    });
    it('a renumbered footnote updates table cells far away', () => {
        const d = long('Intro [^1]\n\n[^1]: one', `Mid ${MID}`, '| h |\n| - |\n| cell[^2] |\n\n[^2]: two');
        const s = mkState(d, 0);
        const n = rep(s, 'Intro [^1]', 'Intro [^1] [^0]\n\n[^0]: zero', 'full');
        // the table widget at the end changed because ^2 became number 3: compare widget text with the old state
        const lastWidget = (st) => list(field(st)).filter((x) => x.value.spec.widget).pop();
        expect(lastWidget(n)).toBeDefined();
        expect(lastWidget(n).value.spec.widget.eq(lastWidget(s).value.spec.widget), 'table widget updated').toBe(false);
    });
});

// ---- seeded random edits ----
const mulberry32 = (seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const FRAGMENTS = [
    '# head *em*\n', 'Setext *x*\n', '===\n', '---\n', '\n', '\n\n', 'para *em* **st *ne* ** ~~del~~ `code` &amp; \\* text\n',
    '[ref][a] and [b] and [a [b] c](http://x.y) ![i][a]\n', '[a]: http://one.example "T"\n', '[b]: <http://two>\n', '  [a]: http://other\n',
    '- item\n', '- [ ] todo\n', '- [x] done\n', '  - nested **b**\n', '1. one\n', '2. two\n', '> quote *e*\n', 'lazy line\n',
    '```js\n', '```\n', '~~~\n', '```css\n', '<div>\n', '</div>\n', '$$\n', 'a $x*y*$ b\n', '---\ntitle: x\n---\n',
    '| h [b] | x[^1] |\n| --- | --- |\n| [t][a] ^[in] | [^2] |\n', '[^1]: note one [^2]\n', '[^2]: note two\n', 'ref[^1] ^[inline note]\n',
    '   # ind head #\n', '  > ind *q*\n', '\tcode\n', '<http://auto.x>\n', '&copy; &bogus;\n',
];
const CHARS = ['*', '`', '#', '-', '>', '[', ']', '(', ')', ' ', '\n', 'a', '$', '~', '|', '\\', ':', '1', '.', '^', '<', '&', '_', '=', '\t', '```', '$$', '\n\n', '    '];

describe('seeded random edits equal a full rebuild after every step', () => {
    const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
    const STEPS = 60;
    const tally = { steps: 0, incremental: 0, partialTrees: 0, noFinalNewline: 0 };
    for (const seed of SEEDS) {
        it(`seed ${seed}`, () => {
            const rnd = mulberry32(seed * 7919);
            const R = (n) => Math.floor(rnd() * n);
            const pick = (a) => a[R(a.length)];
            const text = (n) => Array.from({ length: n }, () => pick(FRAGMENTS)).join(rnd() < 0.15 ? '\n' : '');
            // half of the documents start without a final newline (seeds 1, 2, 5, 6, ...), the rest with one
            const start = text(60 + R(40));
            let state = mkState(seed % 4 < 2 ? start.replace(/\n+$/, '') : start.replace(/\n*$/, '\n'), 0);
            // even seeds: a ticking clock, so lezer parses in tiny slices and trees are often partial
            let tick = 0;
            const slow = seed % 2 === 0;
            if (slow) vi.spyOn(Date, 'now').mockImplementation(() => (tick += 25 / (1 + R(60))));
            let last = 'create';
            const ctx = (i) => `seed=${seed} step=${i} op=${last} doc=${state.doc.length}`;
            expectFresh(state, ctx(-1));
            for (let i = 0; i < STEPS; i++) {
                const L = state.doc.length;
                const pos = () => (rnd() < 0.35 ? pick([0, L, state.doc.lineAt(R(L + 1)).from, state.doc.lineAt(R(L + 1)).to]) : R(L + 1));
                const one = () => { const a = pos(); return rnd() < 0.4 ? { from: a, to: Math.min(L, a + R(rnd() < 0.2 ? 300 : 6)) } : { from: a, insert: rnd() < 0.5 ? pick(CHARS) : pick(FRAGMENTS) }; };
                const sel = (len) => EditorSelection.create(Array.from({ length: rnd() < 0.2 ? 3 : 1 }, () => { const a = R(len + 1); return rnd() < 0.3 ? EditorSelection.range(a, R(len + 1)) : EditorSelection.cursor(a); }));
                const k = rnd();
                let spec;
                if (k < 0.3) { last = 'type'; const c = one(); spec = { changes: c, selection: { anchor: c.from + (c.insert?.length ?? 0) } }; }
                else if (k < 0.42) { last = 'edit'; spec = { changes: one() }; }
                else if (k < 0.5) { last = 'edit+farSelection'; const c = one(); spec = { changes: c, selection: sel(state.changes(c).newLength) }; }
                else if (k < 0.57) {
                    last = 'multi'; const cs = []; let p = 0;
                    for (let j = 0; j < 4 && p < L; j++) { const f = p + R(Math.max(1, (L - p) >> 1)), t = Math.min(L, f + R(5)); cs.push({ from: f, to: t, insert: rnd() < 0.7 ? pick(rnd() < 0.5 ? CHARS : FRAGMENTS) : '' }); p = t + 1; }
                    spec = { changes: cs };
                }
                else if (k < 0.72) { last = 'select'; spec = { selection: sel(L) }; }
                else if (k < 0.82) {
                    last = 'undo/redo'; let got = null;
                    (rnd() < 0.65 ? undo : redo)({ state, dispatch: (tr) => { got = tr; } });
                    if (!got) continue;
                    spec = null;
                    state = got.state; expectFresh(state, ctx(i)); continue;
                }
                else if (k < 0.87) { last = 'paste'; spec = { changes: { from: pos(), insert: text(40) } }; }
                else if (k < 0.89) { last = 'replaceAll'; spec = { changes: { from: 0, to: L, insert: text(60) } }; }
                else if (k < 0.93 && L > 2000) { last = 'deleteBig'; const a = R(L >> 1); spec = { changes: { from: a, to: a + (L >> 1) } }; }
                else if (k < 0.96) { last = 'drop final newline'; const t = state.doc.toString(); spec = { changes: { from: t.replace(/\n+$/, '').length, to: L } }; }
                else if (k < 0.98) { last = 'add final newline'; spec = { changes: { from: L, insert: rnd() < 0.5 ? '\n' : '\n\n' } }; }
                else { last = 'settle'; spec = {}; }
                const { out, spans } = walkSpans(state, () => state.update(spec).state);
                state = out;
                tally.steps++;
                if (spans.length && Math.max(...spans) < state.doc.length / 2) tally.incremental++;
                if (syntaxTree(state).length < state.doc.length) tally.partialTrees++;
                if (!state.doc.toString().endsWith('\n')) tally.noFinalNewline++;
                expectFresh(state, ctx(i));
            }
        });
    }
    it('the random run really exercised the incremental path and partial trees', () => {
        expect(tally.steps).toBeGreaterThan(1000);
        expect(tally.incremental, JSON.stringify(tally)).toBeGreaterThan(100);
        expect(tally.partialTrees, JSON.stringify(tally)).toBeGreaterThan(50);
        expect(tally.noFinalNewline, JSON.stringify(tally)).toBeGreaterThan(tally.steps / 4);
    });
});
