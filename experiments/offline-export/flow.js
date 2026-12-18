'use strict';

const tailKeysOnly = (value, keys) => value && typeof value === 'object'
    && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
const tailAlphaEffect = value => tailKeysOnly(value, ['type', 'alpha', 'time', 'ease', 'easing'])
    && (value.time === undefined || (Number.isFinite(value.time) && value.time >= 0));
function isOpaqueBlackRect(target) {
    return tailKeysOnly(target, ['type', 'width', 'height', 'color', 'alpha'])
        && target.type === 'rect' && Number.isFinite(target.width ?? 1136) && Number.isFinite(target.height ?? 640)
        && (target.width ?? 1136) >= 1136 && (target.height ?? 640) >= 640
        && (target.alpha === undefined || target.alpha === 1)
        && (target.color === 0 || /^(?:#|0x)?0{6}$/i.test(String(target.color)));
}
function terminalCleanup(tracks, start, allowBackgroundFadeSound = true) {
    let cursor = start, rectangleLabel = null, rectangleOpaque = false, rectangleIndex = -1;
    const seen = new Set();
    while (cursor < tracks.length) {
        if (cursor < 0 || seen.has(cursor)) return null;
        seen.add(cursor);
        const t = tracks[cursor];
        if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
        const keys = new Set(['id', 'label', 'nextLabel', 'textFrame']);
        if (t.textFrame !== undefined && t.textFrame !== 'off') return null;
        if (t.bg === '00000' && t.bgEffect === 'fade') {
            // Retain the historical policy for a sound attached to this exact
            // background fade. Standalone sounds and effect sounds stay intact.
            if (!allowBackgroundFadeSound && t.se) return null;
            ['bg', 'bgEffect', 'bgEffectTime', 'waitType', 'waitTime', 'bgmFadeTime', 'se'].forEach(k => keys.add(k));
        } else if (t.charEffect?.type === 'to' && t.charEffect.alpha === 0
                && Object.keys(t.charEffect).every(k => ['type', 'alpha', 'time'].includes(k))
                && (!t.charAnim1 || t.charAnim1 === 'wait') && (!rectangleLabel || rectangleOpaque)) {
            ['charEffect', 'charLabel', 'charAnim1', 'waitType', 'waitTime'].forEach(k => keys.add(k));
        } else if (!rectangleLabel && typeof t.effectLabel === 'string' && t.effectLabel
                && isOpaqueBlackRect(t.effectTarget) && tailAlphaEffect(t.effectValue)
                && ((t.effectValue.type === 'from' && t.effectValue.alpha === 0)
                    || (t.effectValue.type === 'to' && t.effectValue.alpha === 1))
                && (t.waitType === undefined || t.waitType === 'effect')
                // EffectLayer reuses an existing label and ignores its new
                // target. Do not infer black/opaque from a redeclaration whose
                // prior state may depend on a different choice route.
                && !tracks.slice(0, cursor).some(previous => previous.effectLabel === t.effectLabel)) {
            rectangleLabel = t.effectLabel; rectangleOpaque = true; rectangleIndex = cursor;
            ['effectLabel', 'effectTarget', 'effectValue', 'waitType'].forEach(k => keys.add(k));
        } else if (rectangleOpaque && t.stillCtrl === 'off') {
            keys.add('stillCtrl');
        } else if (rectangleOpaque && t.effectLabel === rectangleLabel && !t.effectTarget
                && tailAlphaEffect(t.effectValue) && t.effectValue.type === 'to' && t.effectValue.alpha === 0
                && (t.waitType === undefined || t.waitType === 'effect')) {
            rectangleOpaque = false;
            ['effectLabel', 'effectValue', 'waitType'].forEach(k => keys.add(k));
        } else if (rectangleLabel && t.waitType === 'time' && Number.isFinite(t.waitTime) && t.waitTime >= 0) {
            // Only pure waiting after a proven terminal black-screen sequence;
            // arbitrary silent pauses before it may still be storytelling.
            ['waitType', 'waitTime'].forEach(k => keys.add(k));
        }
        if (Object.keys(t).some(k => !keys.has(k))) return null;
        cursor = t.nextLabel ? tracks.findIndex(next => next.label === t.nextLabel) : cursor + 1;
    }
    return { rectangleIndex };
}

// Export policy only. Never rewrites source tracks or production player code.
const OfflineFlow = {
    storyNodeIndices(tracks) {
        // A node is counted once even when returning to the choice screen.
        // This is story coverage, not an estimate of remaining render time.
        return tracks.flatMap((track, index) =>
            track.text || track.select || track.movie || track.gameEventCommunicationMovie ? [index] : []);
    },
    choiceOrder(items) {
        if (items.length === 1) return items.slice();
        if (items.length !== 3) throw new Error('This trial requires exactly one or three choices');
        const byX = items.slice().sort((a, b) => a.x - b.x);
        return [byX[1], byX[0], byX[2]];
    },
    previewStart(tracks) {
        const choice = tracks.findIndex(t => t.select);
        const texts = tracks.map((t, i) => t.text && i < choice ? i : -1).filter(i => i >= 0);
        if (choice < 0 || texts.length < 2) throw new Error('Preview needs a choice and two preceding lines');
        return texts.at(-2);
    },
    terminalOutro(tracks) {
        // Only the final, silent black tail. Intermediate/branch fades stay intact.
        const lastText = tracks.findLastIndex(t => t.text || t.select || t.movie || t.gameEventCommunicationMovie);
        for (let i = lastText + 1; i < tracks.length; i++) {
            const t = tracks[i];
            if (t.bg === '00000' && t.bgEffect === 'fade' && !t.voice && !t.se
                && tracks.slice(i + 1).every(n => Object.keys(n).every(k => ['label', 'textFrame'].includes(k)))) return i;
            if (terminalCleanup(tracks, i, false)?.rectangleIndex === i) return i;
        }
        return -1;
    },
    terminalDialogue(tracks, index, nextLabel) {
        // Inspect the actual outgoing route, not the last text in file order:
        // the last visited choice may jump past other branches to `end`.
        if (!tracks[index]?.text) return false;
        const labelIndex = label => tracks.findIndex(t => t.label === label);
        let cursor = nextLabel ? labelIndex(nextLabel) : index + 1;
        if (cursor < 0) return false;
        return terminalCleanup(tracks, cursor) !== null;
    },
    movieFrame(timestamps, seconds) {
        let low = 0, high = timestamps.length - 1;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (timestamps[mid] <= seconds + 1e-7) low = mid;
            else high = mid - 1;
        }
        return low;
    },
};
if (typeof module !== 'undefined') module.exports = OfflineFlow;
if (typeof window !== 'undefined') window.OfflineFlow = OfflineFlow;
