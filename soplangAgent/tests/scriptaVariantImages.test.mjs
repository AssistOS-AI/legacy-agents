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
    assert.equal(p.imageBusy, false);
    assert.deepEqual(p.controls.map(c => c.disabled), [false, true]);
});

test('file cancellation preserves the draft; duplicate activation is ignored; ownership and persistence failures are handled', async () => {
    const p = plugin();
    let resolvePicker;
    p.pickVariantImage = () => new Promise(resolve => { resolvePicker = resolve; });
    const first = p.mutateVariantImage('insert', { variantId: 'variant-one', text: 'unsaved draft' });
    await p.mutateVariantImage('insert', { variantId: 'variant-one' });
    assert.equal(p.imageBusy, true);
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
    assert.equal(p.imageBusy, false);
});
