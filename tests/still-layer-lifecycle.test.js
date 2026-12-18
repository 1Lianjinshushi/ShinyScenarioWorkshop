'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness() {
    class Display {
        constructor() {
            Object.assign(this, { children: [], x: 0, y: 0, rotation: 0, alpha: 1,
                visible: true, renderable: true, scale: { x: 1, y: 1 }, skew: { x: 0, y: 0 } });
        }
        addChild(child) { this.children.push(child); child.parent = this; return child; }
        removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
        removeChildren() { for (const child of this.children.slice()) this.removeChild(child); }
        destroy(options) { this.destroyed = true; this.destroyOptions = options; }
        beginFill() {} drawRect() {} drawCircle() {} endFill() {}
    }
    class Sprite extends Display { constructor(texture) { super(); this.texture = texture; } }
    const resources = { card: { texture: {} }, next: { texture: {} } }, tweens = [];
    const TweenMax = {
        to(target, duration, props) {
            const tween = { target, duration, props, killed: false };
            tweens.push(tween); return tween;
        },
        killTweensOf(target) { for (const tween of tweens) if (tween.target === target) tween.killed = true; },
    };
    const context = { PIXI: { Container: Display, Graphics: Display, Sprite, Loader: { shared: { resources } } },
        TweenMax, Power1: { easeIn: 'in', easeOut: 'out', easeInOut: 'both' }, console };
    vm.createContext(context);
    for (const file of ['StillLayer', 'EffectLayer']) vm.runInContext(
        fs.readFileSync(path.join(__dirname, '../scripts', file + '.js'), 'utf8') + `\nthis.${file} = ${file};`, context);
    const finish = tween => { if (!tween.killed) { tween.target.alpha = tween.props.alpha; tween.props.onComplete?.(); } };
    return { still: new context.StillLayer(), effect: new context.EffectLayer(), tweens, resources, finish, Display };
}

test('ordinary visible card off keeps its 500 ms fade and the shared texture', () => {
    const h = harness(); h.still.control('card', { instant: true });
    const sprite = h.still._current;
    h.still.control('off');
    assert.equal(h.still.stageObj.children.length, 1);
    assert.equal(h.tweens.at(-1).duration, 0.5);
    h.finish(h.tweens.at(-1));
    assert.equal(h.still.stageObj.children.length, 0);
    assert.equal(sprite.destroyed, true);
    assert.equal(sprite.destroyOptions, undefined); // never destroy the loader texture
    assert.equal(sprite.texture, h.resources.card.texture);
});

test('off during fade-in cancels that tween and cannot resurrect its pending card', () => {
    const h = harness(); h.still.control('card');
    const incoming = h.tweens.at(-1), sprite = incoming.target;
    h.still.control('off');
    assert.equal(incoming.killed, true);
    incoming.props.onComplete(); // even an already queued stale callback is harmless
    assert.equal(h.still._current, null);
    h.finish(h.tweens.at(-1));
    assert.equal(sprite.destroyed, true);
    assert.equal(h.still.stageObj.children.length, 0);
});

test('opaque-mask reset removes both current and pending sprites, cancelling late callbacks', () => {
    const h = harness(); h.still.control('card', { instant: true }); h.still.control('next');
    const incoming = h.tweens.at(-1), old = h.still._current;
    h.still.control('off', { instant: true }); incoming.props.onComplete();
    assert.equal(old.destroyed, true);
    assert.equal(incoming.target.destroyed, true);
    assert.equal(incoming.killed, true);
    assert.equal(h.still.stageObj.children.length, 0);
    assert.equal(h.still._current, null);
});

test('rapid card replacement disposes only obsolete sprites, latest fade-in still completes', () => {
    const h = harness(); h.still.control('card'); const first = h.tweens.at(-1);
    h.still.control('next'); const second = h.tweens.at(-1);
    first.props.onComplete(); h.finish(second);
    assert.equal(first.target.destroyed, true);
    assert.equal(h.still._current, second.target);
    assert.equal(h.still.stageObj.children.length, 1);
});

function rect(h, target = {}) {
    const effect = h.effect._createTarget({ type: 'rect', ...target });
    h.effect._effectMap.set('black', effect); h.effect.stageObj.addChild(effect); return effect;
}
test('only a really opaque, full viewport rectangle counts as coverage', () => {
    const h = harness(), effect = rect(h);
    assert.equal(h.effect.coversStage(), true);
    for (const [key, value] of [['alpha', 0.999], ['visible', false], ['renderable', false],
        ['mask', {}], ['filters', [{}]], ['blendMode', 1], ['rotation', 0.1], ['x', 1]]) {
        const previous = effect[key]; effect[key] = value;
        assert.equal(h.effect.coversStage(), false, key); effect[key] = previous;
    }
    effect.scale.x = -1;
    assert.equal(h.effect.coversStage(), false);
    effect.x = 1136;
    assert.equal(h.effect.coversStage(), true); // mirrored but still covers the viewport
    h.effect.reset();
    assert.equal(h.effect.coversStage(), false);
});

test('small rectangles, images, transparent parents and transformed layers do not force removal', () => {
    const h = harness(); rect(h, { width: 100 });
    assert.equal(h.effect.coversStage(), false);
    h.effect.reset();
    const image = h.effect._createTarget({ type: 'image', key: 'card' });
    h.effect._effectMap.set('black', image); h.effect.stageObj.addChild(image);
    assert.equal(h.effect.coversStage(), false);
    h.effect.reset(); rect(h);
    const parent = new h.Display(); parent.addChild(h.effect.stageObj); parent.alpha = 0.5;
    assert.equal(h.effect.coversStage(), false);
    parent.alpha = 1; h.effect.stageObj.scale.y = 0.9;
    assert.equal(h.effect.coversStage(), false);
});
