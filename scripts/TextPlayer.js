// Typewriter text driver. PIXI EventEmitter — emits 'end' when text fully shown.
// `update(delta)` is called every frame with the PIXI ticker delta (~1.0 per
// frame at 60fps). Each segment reveals its first character immediately, then
// one character every `_charIntervalMs` ms (delta * 1000/60). Speed semantics:
//   speed = 100  →  100ms/char (NORMAL)
//   speed = 8000 →  1.25ms/char (FAST, mostly instant)
// Formula: charIntervalMs = BASE_INTERVAL / (speed/100), BASE_INTERVAL=100.
// Even empty/single-character segments finish on update(), never inside play().
class TextPlayer extends PIXI.utils.EventEmitter {
    constructor(opts) {
        super();
        this._textObj   = opts.text;       // PIXI.Text
        this._content   = '';
        this._segmentStart = 0;
        this._segmentId = 0;
        this._index     = 0;
        this._playing   = false;
        this._elapsedMs = 0;
        this._baseIntervalMs = 100;   // enza textSpeed=1 → floor(elapsedMs/100*1) → 10 cps
        this._charIntervalMs = this._baseIntervalMs;
        this._speed     = 100;
        this.speed      = opts.speed != null ? opts.speed : 100;
    }

    get speed()    { return this._speed; }
    set speed(v)   {
        this._speed = v || 100;
        // Higher speed value → faster typing → smaller interval.
        const interval = this._baseIntervalMs * (100 / this._speed);
        // Preserve the segment's progress, including a partial character, when
        // switching modes. In particular, slowing down must not hide text.
        this._elapsedMs *= interval / this._charIntervalMs;
        this._charIntervalMs = interval;
    }
    get playing()  { return this._playing; }
    get content()  { return this._content; }

    update(delta) {
        if (!this._playing) return;
        if (this._index >= this._content.length - 1) {
            this._end();
            return;
        }
        this._elapsedMs += delta * (1000 / 60);
        const newIndex = Math.min(this._content.length - 1,
            this._segmentStart + Math.floor(this._elapsedMs / this._charIntervalMs));
        if (newIndex === this._index) return;
        this._index = newIndex;
        this._forwardContent();
    }

    play(text, doClear = true) {
        if (doClear) this.clear();
        this._segmentId++;
        this._segmentStart = this._content.length;
        this._content += this._normalizeLineBreaks(text || '');
        this._index = this._segmentStart;
        this._elapsedMs = 0;
        this._playing = true;
        // Only paint here: _forwardContent() could synchronously emit 'end',
        // re-entering the track player before it has finished setting up.
        this._textObj.text = this._content.slice(0, this._index + 1);
    }

    clear() {
        this._playing = false;
        this._textObj.text = '';
        this._content = '';
        this._segmentStart = 0;
        this._index   = 0;
        this._elapsedMs = 0;
    }

    addLineBreak() {
        this._content += '\n';
    }

    replaceCurrentSegment(text) {
        const wasPlaying = this._playing;
        const normalized = this._normalizeLineBreaks(text || '');
        this._content = this._content.slice(0, this._segmentStart) + normalized;
        this._textObj.text = this._content;
        this._index = Math.max(0, this._content.length - 1);
        this._elapsedMs = this._charIntervalMs * Math.max(0, this._index - this._segmentStart);
        if (wasPlaying) this._end();
    }

    _normalizeLineBreaks(text) {
        return String(text).replace(/\r\n|\r/g, '\n');
    }

    showAll() {
        this._textObj.text = this._content;
        this._index     = Math.max(0, this._content.length - 1);
        this._elapsedMs = this._charIntervalMs * Math.max(0, this._index - this._segmentStart);
        this._end();
    }

    destroy() {
        this._playing = false;
        this.removeAllListeners();
    }

    _forwardContent() {
        if (!this._content) return;
        this._textObj.text = this._content.slice(0, this._index + 1);
        if (this._index >= this._content.length - 1) this._end();
    }

    _end() {
        if (!this._playing) return;
        this._playing = false;
        this.emit('end');
    }
}
