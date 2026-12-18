'use strict';

// Display-only export policy. Do not normalize source JSON/CSV, labels, URLs,
// speaker lookup keys, or shared player prototypes used by the editor.
const OfflineTextFilter = (() => {
    const replacements = Object.freeze({
        '\u2014': '\u2500',
        '\u201c': '\u300e',
        '\u201d': '\u300f',
        '~': '\uff5e',
        ' ': '\u3000',
    });
    const installed = new WeakSet();
    function normalize(text) {
        return typeof text === 'string'
            ? text.replace(/[\u2014\u201c\u201d~ ]/g, character => replacements[character])
            : text;
    }
    function install(player) {
        if (installed.has(player)) return;
        const dialogue = player._scenarioPlayer;
        const choices = player._selectList;
        for (const [target, method] of [[dialogue, 'play'], [dialogue, 'replaceCurrentText'],
            [dialogue, 'controlSpeaker'], [choices, 'addItem'], [choices, 'updateItemText']]) {
            if (typeof target?.[method] !== 'function')
                throw new Error(`Offline text filter requires ${method}`);
        }
        for (const [target, method] of [[dialogue, 'play'], [dialogue, 'replaceCurrentText'], [choices, 'addItem']]) {
            const original = target[method];
            target[method] = function (text, ...args) {
                return original.call(this, normalize(text), ...args);
            };
        }
        const updateItemText = choices.updateItemText;
        choices.updateItemText = function (trackIndex, historyPosition, text, ...args) {
            return updateItemText.call(this, trackIndex, historyPosition, normalize(text), ...args);
        };
        const controlSpeaker = dialogue.controlSpeaker;
        dialogue.controlSpeaker = function (speaker, ...args) {
            // Run control commands with the ORIGINAL speaker. Resource/icon
            // lookup has already run; normalize only the PIXI display label.
            const result = controlSpeaker.call(this, speaker, ...args);
            if (this._speakerObj) this._speakerObj.text = normalize(this._speakerObj.text);
            return result;
        };
        installed.add(player);
    }
    return Object.freeze({ version: 'shiny-punctuation-v1', normalize, install });
})();

if (typeof module !== 'undefined' && module.exports) module.exports = OfflineTextFilter;
