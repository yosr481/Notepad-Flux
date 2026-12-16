import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { livePreview } from '../livePreview';
import { linkHandler } from '../linkHandler';
import { fastLinkEnd } from '../fastLinkEnd';

// B20: `[x](#heading)` inside a rendered table cell jumps to the heading on Ctrl/Cmd+click, like outside tables.
// Everything here goes through the real markdown parse and live preview; the widget DOM is what the user clicks.

// jsdom has no layout: stub what CodeMirror's measure pass calls.
const emptyRect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => emptyRect;

const views = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); vi.restoreAllMocks(); });

// Heading first, table later; selection starts at 0 (outside the table) so the table renders as a widget.
const mount = (cell, tail = '') => {
    const doc = `intro\n\n## Some Heading\n\ntext\n\n| a |\n|---|\n| ${cell} |\n${tail}`;
    const state = EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [markdown({ base: markdownLanguage, extensions: [fastLinkEnd] }), livePreview, linkHandler],
    });
    ensureSyntaxTree(state, state.doc.length, 5000);
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({ state, parent });
    views.push(view);
    const widget = view.dom.querySelector('.cm-table-widget');
    return { view, doc, widget, a: widget?.querySelector('tbody a'), tablePos: doc.indexOf('| a |') };
};
const fire = (el, type, init = {}) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
    el.dispatchEvent(ev);
    return ev;
};

describe('table cell heading links (real parse + live preview)', () => {
    it('renders a heading link as an anchor with NO href (browser must never navigate)', () => {
        const { a } = mount('[x](#some-heading)');
        expect(a).toBeTruthy();
        expect(a.hasAttribute('href')).toBe(false);
    });

    for (const key of ['ctrlKey', 'metaKey']) {
        it(`${key}+click jumps to the start of the heading line and is defaultPrevented`, () => {
            const { view, doc, a } = mount('[x](#some-heading)');
            const ev = fire(a, 'click', { [key]: true });
            expect(ev.defaultPrevented).toBe(true);
            const sel = view.state.selection.main;
            expect(sel.anchor).toBe(doc.indexOf('## Some Heading'));
            expect(sel.head).toBe(sel.anchor);
        });
    }

    it('fragment match is case-insensitive like outside tables (#SOME-HEADING)', () => {
        const { view, doc, a } = mount('[x](#SOME-HEADING)');
        fire(a, 'click', { ctrlKey: true });
        expect(view.state.selection.main.head).toBe(doc.indexOf('## Some Heading'));
    });

    it('reference-style link resolving to #heading jumps too', () => {
        const { view, doc, a } = mount('[x][r]', '\n[r]: #some-heading\n');
        expect(a.hasAttribute('href')).toBe(false);
        const ev = fire(a, 'click', { ctrlKey: true });
        expect(ev.defaultPrevented).toBe(true);
        expect(view.state.selection.main.head).toBe(doc.indexOf('## Some Heading'));
    });

    it('plain click does not jump, is defaultPrevented', () => {
        const { view, a } = mount('[x](#some-heading)');
        const ev = fire(a, 'click');
        expect(ev.defaultPrevented).toBe(true);
        expect(view.state.selection.main.head).toBe(0);
    });

    it('plain mousedown sends the cursor to the table, not the heading', () => {
        const { view, a, tablePos } = mount('[x](#some-heading)');
        view.posAtDOM = () => tablePos; // jsdom has no layout
        const ev = fire(a, 'mousedown');
        expect(ev.defaultPrevented).toBe(true);
        expect(view.state.selection.main.head).toBe(tablePos);
    });

    it('missing heading: selection untouched, no unsafe-link warning, still defaultPrevented', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const open = vi.spyOn(window, 'open').mockImplementation(() => null);
        const { view, a } = mount('[x](#no-such-heading)');
        expect(a.hasAttribute('href')).toBe(false);
        const ev = fire(a, 'click', { ctrlKey: true });
        expect(ev.defaultPrevented).toBe(true);
        expect(view.state.selection.main.head).toBe(0);
        expect(warn).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
    });

    it('external link keeps href/target and native Ctrl+click is not prevented', () => {
        const { view, a } = mount('[x](https://example.com)');
        expect(a.getAttribute('href')).toBe('https://example.com');
        expect(a.getAttribute('target')).toBe('_blank');
        const ev = fire(a, 'click', { ctrlKey: true });
        expect(ev.defaultPrevented).toBe(false);
        expect(view.state.selection.main.head).toBe(0);
    });

    for (const [name, dest] of [['relative', 'other.md'], ['javascript:', 'javascript:alert(1)'], ['file:', 'file:///etc/passwd']]) {
        it(`${name} link: no href; Ctrl+click moves nothing, opens nothing`, () => {
            const open = vi.spyOn(window, 'open').mockImplementation(() => null);
            const { view, a } = mount(`[x](${dest})`);
            expect(a.hasAttribute('href')).toBe(false);
            fire(a, 'click', { ctrlKey: true });
            expect(view.state.selection.main.head).toBe(0);
            expect(open).not.toHaveBeenCalled();
        });
    }
});
