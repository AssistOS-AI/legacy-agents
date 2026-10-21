import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import * as stateApi from '../../../AchillesIDE/explorer/shared/document/scripta-state.js';
import { remapScriptaVariantImagePositions } from '../../../AchillesIDE/explorer/shared/document/scripta-document.js';

const source = (await fs.readFile(new URL('../IDE-plugins/scripta-variants/scripta-variants.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ["'][^"']+["'];\n/gm, '')
    .replace('export class ScriptaVariants', 'globalThis.ScriptaVariants = class ScriptaVariants');
let uploads = 0;
const context = vm.createContext({
    ...stateApi,
    createVariantId: stateApi.createScriptaVariantId,
    getWinningVariant: stateApi.getScriptaWinningVariant,
    getReactionStats: stateApi.getScriptaReactionStats,
    normalizeReactionType: stateApi.normalizeScriptaReactionType,
    setReaction: stateApi.setScriptaReaction,
    REACTION_LIKE: stateApi.SCRIPTA_REACTION_LIKE,
    REACTION_DISLIKE: stateApi.SCRIPTA_REACTION_DISLIKE,
    remapScriptaVariantImagePositions,
    uploadWorkspaceImage: async () => { uploads++; return { assetId: 'workspace-asset', workspaceUrl: '/docs/notes.assets/diagram-uuid.png', alt: 'Diagram' }; },
    assistOS: { UI: { sanitize: String }, showToast() {} }, console,
});
vm.runInContext(source, context);
const Plugin = context.ScriptaVariants;
function plugin() {
    const paragraph = { text: 'Hello', metadata: {}, pluginState: { scripta: {
        activeVariantId: 'variant-one', variants: [{ id: 'variant-one', text: 'Hello', createdBy: 'owner', images: [] }], reactionsByVariant: {},
    } } };
    const controls = [{ disabled: false }, { disabled: true }];
    return Object.assign(Object.create(Plugin.prototype), {
        userHash: 'owner', paragraph, chapter: { id: 'chapter' },
        variantsView: { querySelectorAll: () => controls, setAttribute() {}, removeAttribute() {} },
        documentPresenter: { element: { getAttribute: () => '/docs/notes.md' }, isMarkdownCrdtDocument: () => true, updateParagraphModel: async () => {} },
        pickVariantImage: async () => ({ name: 'Diagram.png' }), syncSharedView() {}, controls,
    });
}

test('variant image insertion persists draft text, image identity and Markdown, then supports layout, replacement and deletion', async () => {
    const p = plugin();
    const payload = { variantId: 'variant-one', text: 'Hello draft', position: 5 };
    await p.mutateVariantImage('insert', payload);
    let variant = p.paragraph.pluginState.scripta.variants[0];
    assert.equal(variant.text, 'Hello draft');
    assert.equal(variant.images.length, 1);
    assert.equal(variant.images[0].position, 5);
    assert.match(p.paragraph.text, /!\[Diagram\]\(\/docs\/notes.assets\/diagram-uuid.png\)/);
    const imageId = variant.images[0].imageId;
    await p.mutateVariantImage('layout', { variantId: 'variant-one', imageId, layout: { widthPercent: 60, alignment: 'left' } });
    variant = p.paragraph.pluginState.scripta.variants[0];
    assert.equal(variant.images[0].layout.widthPercent, 60);
    await p.mutateVariantImage('replace', { variantId: 'variant-one', imageId });
    assert.equal(p.paragraph.pluginState.scripta.variants[0].images[0].imageId, imageId);
    await p.mutateVariantImage('delete', { variantId: 'variant-one', imageId });
    assert.equal(p.paragraph.pluginState.scripta.variants[0].images.length, 0);
    assert.equal(p.mutationBusy, false);
    assert.deepEqual(p.controls.map(c => c.disabled), [false, true]);
});

test('file cancellation preserves the draft; duplicate activation is ignored; ownership and persistence failures are handled', async () => {
    const p = plugin();
    let resolvePicker;
    p.pickVariantImage = () => new Promise(resolve => { resolvePicker = resolve; });
    const first = p.mutateVariantImage('insert', { variantId: 'variant-one', text: 'unsaved draft' });
    await p.mutateVariantImage('insert', { variantId: 'variant-one' });
    assert.equal(p.mutationBusy, true);
    resolvePicker(null);
    await first;
    assert.equal(p.paragraph.pluginState.scripta.variants[0].text, 'Hello');
    const beforeUploads = uploads;
    p.userHash = 'other';
    await p.mutateVariantImage('insert', { variantId: 'variant-one' });
    assert.equal(uploads, beforeUploads);
    p.userHash = 'owner';
    p.pickVariantImage = async () => ({});
    p.documentPresenter.updateParagraphModel = async () => { throw new Error('Save failed'); };
    await p.mutateVariantImage('insert', { variantId: 'variant-one' });
    assert.equal(p.paragraph.pluginState.scripta.variants[0].images.length, 0);
    assert.equal(p.paragraph.text, 'Hello');
    assert.equal(p.mutationBusy, false);
});

function deferred() {
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
}

function addSecondVariant(p) {
    p.paragraph.pluginState.scripta.variants.push({ id: 'variant-two', text: 'Second', createdBy: 'owner', images: [] });
}

test('Delete accepts one request and stays locked through persistence and the final UI update', async () => {
    const p = plugin();
    addSecondVariant(p);
    const save = deferred();
    const render = deferred();
    let writes = 0, renders = 0;
    p.documentPresenter.updateParagraphModel = async () => { writes++; await save.promise; };
    p.syncSharedView = async () => { renders++; await render.promise; };
    const first = p.deleteVariant({ variantId: 'variant-two' });
    assert.equal(p.mutationBusy, true);
    assert.equal(p.controls[0].disabled, true);
    await p.deleteVariant({ variantId: 'variant-two' });
    await p.addVariant('Must not be submitted during Delete');
    assert.equal(writes, 1);
    save.resolve();
    await new Promise(setImmediate);
    assert.equal(renders, 1);
    assert.equal(p.mutationBusy, true);
    await p.deleteVariant({ variantId: 'variant-two' });
    assert.equal(writes, 1);
    render.resolve();
    await first;
    assert.equal(p.mutationBusy, false);
    assert.equal(p.controls[0].disabled, false);
    assert.equal(p.paragraph.pluginState.scripta.variants.length, 1);
});

test('Save, Add, Vote and image actions share the same guard and recover from save errors', async () => {
    const operations = [
        p => p.editVariant({ variantId: 'variant-one', text: 'Updated' }),
        p => p.addVariant('Third'),
        p => p.reactVariant({ variantId: 'variant-one', type: 'like' }),
        p => p.mutateVariantImage('insert', { variantId: 'variant-one' }),
    ];
    for (const operation of operations) {
        const p = plugin();
        addSecondVariant(p);
        const gate = deferred();
        let writes = 0;
        p.documentPresenter.updateParagraphModel = async () => { writes++; await gate.promise; };
        const first = operation(p);
        await new Promise(setImmediate);
        await operation(p);
        await p.deleteVariant({ variantId: 'variant-two' });
        assert.equal(writes, 1);
        gate.reject(new Error('Write failed'));
        await first;
        assert.equal(p.mutationBusy, false);
        assert.equal(p.paragraph.pluginState.scripta.variants.length, 2);
        assert.equal(p.paragraph.pluginState.scripta.variants[0].text, 'Hello');
        assert.equal(p.controls[0].disabled, false);
        p.documentPresenter.updateParagraphModel = async () => { writes++; };
        await operation(p);
        assert.equal(writes, 2);
    }
});

test('a pending operation disables newly rendered controls and preserves unavailable controls on unlock', () => {
    const p = plugin();
    p.mutationBusy = true;
    p.updateMutationControls();
    const newControl = { disabled: false };
    const unavailableControl = { disabled: true };
    p.controls.splice(0, p.controls.length, newControl, unavailableControl);
    p.updateMutationControls();
    assert.equal(newControl.disabled, true);
    p.mutationBusy = false;
    p.updateMutationControls();
    assert.equal(newControl.disabled, false);
    assert.equal(unavailableControl.disabled, true);
});
