import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { getParagraphScenes as buildParagraphScenes, getSceneDuration as sceneDuration, hasVisualScenes } from '../../../AchillesIDE/explorer/shared/document/media-scenes.js';

const source = (await readFile(new URL('../IDE-plugins/document-video-preview/document-video-preview.js', import.meta.url), 'utf8'))
    .replace(/^import .*?;\n/gm, '')
    .replace(/let blackScreen = .*?;/, 'let blackScreen = "black-screen";')
    .replace('export class DocumentVideoPreview', 'globalThis.DocumentVideoPreview = class DocumentVideoPreview');
const context = vm.createContext({ buildParagraphScenes, sceneDuration, hasVisualScenes, videoUtils: { formatTime: String }, assistOS: { loadModule: () => ({ getAudioURL: async (id) => `/blobs/explorer/${id}` }) }, console });
vm.runInContext(source, context);
const Preview = context.DocumentVideoPreview;

function preview() {
    return Object.assign(Object.create(Preview.prototype), {
        audioPlayer: { duration: 11.844 }, videoPlayer: { duration: 5 },
    });
}

test('zero-duration audio is background and both images keep their own scene time', () => {
    const player = preview();
    const paragraph = { mediaAttachments: { image: [{ id: 'first' }, { id: 'second' }], audio: [{ id: 'audio', duration: 0 }] } };
    const chapter = { paragraphs: [paragraph] };
    player.document = { chapters: [chapter] };
    const scenes = player.getParagraphScenes(chapter, paragraph, 0);
    assert.equal(scenes.length, 2);
    assert.equal(scenes[0].backgroundAudio.id, 'audio');
    assert.equal(scenes[0].audio, undefined);
    assert.equal(scenes.reduce((sum, scene) => sum + player.getSceneDuration(scene), 0), 6);
});

test('soundtrack follows scene navigation without reloading between images', async () => {
    const player = preview();
    const audio = {
        readyState: 0, duration: 12, currentTime: 0, paused: true,
        pause() { this.paused = true; },
        play() { this.paused = false; return Promise.resolve(); },
        addEventListener(_event, callback) { this.onMetadata = callback; },
        load() { this.loads = (this.loads || 0) + 1; this.readyState = 1; this.onMetadata(); },
    };
    const chapter = { paragraphs: [{ mediaAttachments: { image: [{id: 'a'}, {id: 'b'}], audio: [{ id: 'music', duration: 0, volume: 50 }] } }] };
    Object.assign(player, { document: { chapters: [chapter] }, documentAudioPlayer: audio, chapterIndex: 0, paragraphIndex: 0, paragraphSceneIndex: 0 });
    player.syncDocumentBackgroundAudio();
    await Promise.resolve();
    assert.equal(audio.paused, false);
    assert.equal(audio.currentTime, 0);
    player.paragraphSceneIndex = 1;
    player.syncDocumentBackgroundAudio();
    assert.equal(audio.currentTime, 3);
    assert.equal(audio.loads, 1);
    player.isPaused = true;
    audio.pause();
    player.paragraphSceneIndex = 0;
    player.syncDocumentBackgroundAudio();
    assert.equal(audio.currentTime, 0);
    assert.equal(audio.paused, true);
});

test('only existing players drive media completion; mixed scenes use loaded duration', () => {
    const player = preview();
    player.setPlayNextHandler({ audio: { duration: 0 } });
    assert.equal(player.playNextHandler, player.audioPlayer);
    player.setPlayNextHandler({ video: { start: 0, end: 0 } });
    assert.equal(player.playNextHandler, player.videoPlayer);
    player.setPlayNextHandler({ image: { id: 'still' } });
    assert.equal(player.playNextHandler, player.videoPlayer);
    player.setPlayNextHandler({ audio: { duration: 0 }, video: { start: 0, end: 0 } });
    assert.equal(player.playNextHandler, player.audioPlayer);
    player.videoPlayer.duration = 20;
    player.setPlayNextHandler({ audio: { duration: 0 }, video: { start: 0, end: 0 } });
    assert.equal(player.playNextHandler, player.videoPlayer);
});
