// Still-image layer — mirrors original stillLayer / charStill handling.
class StillLayer {
    constructor() {
        this._container  = new PIXI.Container();
        this._loader     = PIXI.Loader.shared;
        this._current    = null;
        this._pending    = null;
        this._generation = 0;
    }

    get stageObj() { return this._container; }

    // Switch to still image or apply still-layer command.
    control(name, opts = {}) {
        if (name === 'on') {
            if (this._current) this._current.visible = true;
            return;
        }
        if (!name || name === 'off') {
            if (opts.instant) { this.reset(); return; }
            this._fadeOut();
            return;
        }
        if (name === 'fade_out') {
            if (opts.instant) { this.reset(); return; }
            this._fadeOut();
            return;
        }
        if (/^\d+$/.test(String(name))) {
            if (opts.instant) { this.reset(); return; }
            this._fadeOut(Number(name));
            return;
        }
        const res = this._loader.resources[name];
        if (!res || !res.texture) { console.warn(`[StillLayer] missing: ${name}`); return; }

        const generation = ++this._generation;
        if (this._pending) this._dispose(this._pending);
        this._pending = null;

        const sprite  = new PIXI.Sprite(res.texture);
        sprite.width  = 1136;
        sprite.height = 640;
        sprite.alpha  = opts.instant ? 1 : 0;
        this._container.addChild(sprite);

        if (opts.instant) {
            this._replaceSprite(sprite);
            return;
        }

        this._pending = sprite;
        TweenMax.to(sprite, 0.5, {
            alpha: 1,
            ease: Power1.easeIn,
            onComplete: () => { if (generation === this._generation) this._replaceSprite(sprite); },
        });
    }

    // controlState handles textFrame visibility on top of still
    controlState(state) { /* reserved for future use */ }

    reset() {
        ++this._generation;
        for (const sprite of this._container.children.slice()) this._dispose(sprite);
        this._current = null;
        this._pending = null;
    }

    _dispose(sprite) {
        TweenMax.killTweensOf(sprite);
        if (this._container.children.includes(sprite)) this._container.removeChild(sprite);
        // Keep the shared loader texture alive for later cards/replays.
        if (!sprite.destroyed) sprite.destroy();
    }

    _replaceSprite(next) {
        if (!this._container.children.includes(next) || next.destroyed) return;
        if (this._current && this._current !== next) {
            this._dispose(this._current);
        }
        if (this._pending === next) this._pending = null;
        this._current = next;
    }

    _fadeOut(durationMs = 500) {
        const sprites = [...new Set([this._current, this._pending].filter(Boolean))];
        if (!sprites.length) return;
        ++this._generation;
        this._current = null;
        this._pending = null;
        for (const old of sprites) {
            TweenMax.killTweensOf(old);
            TweenMax.to(old, (durationMs || 500) / 1000, {
                alpha: 0,
                ease: Power1.easeOut,
                onComplete: () => this._dispose(old),
            });
        }
    }
}
