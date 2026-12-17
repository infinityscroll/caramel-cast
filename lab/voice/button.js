// SPDX-License-Identifier: Apache-2.0
// This single Mouse Up action does the inference, synthesis and encoding.
(function (doc) {
    var get = function (key) { return doc.getField(key); };
    var result = get("result");
    var field = get("line");
    var text = typeof field.valueAsString === "string" ? field.valueAsString : String(field.value);
    var pcmField = get("pcm"), marks = get("marks");
    var start = Date.now();
    try {
        if (!/[A-Za-z0-9]/.test(text)) throw new Error("Enter some English words or numbers.");
        // Optional device speech in desktop Acrobat. The embedded voice runs
        // independently in viewers without its global TTS API.
        try {
            if (typeof tts !== "undefined" && tts && tts.available) {
                tts.stop();
                tts.qText(text);
                tts.talk();
                pcmField.value = "";
                marks.value = "";
                result.value = "Queued with Acrobat's device voice.";
                return;
            }
        } catch (noVoice) {
            // Continue into local neural synthesis if the OS voice fails.
        }
        /*ENGINE*/
        var out = TinyVoice.speak(text, {
            rate: Number(get("tempo").value || "1"),
            pitch: Number(get("pitch").value || "0")
        });
        var pcm = out.pcm, n = pcm.length;
        var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        // Three little-endian samples are two groups of three bytes.
        var s = "", i, a, b, c;
        for (i = 0; i < n; i += 3) {
            a = pcm[i] & 65535; b = pcm[i+1] & 65535; c = pcm[i+2] & 65535;
            var x = ((a & 255) << 16) | (a & 65280) | (b & 255);
            var y = ((b & 65280) << 8) | ((c & 255) << 8) | (c >> 8);
            s += abc.charAt(x >> 18) + abc.charAt((x >> 12) & 63) + abc.charAt((x >> 6) & 63) +
                 (i + 1 < n ? abc.charAt(x & 63) : "=");
            if (i + 1 < n) {
                s += abc.charAt(y >> 18) + abc.charAt((y >> 12) & 63) +
                     (i + 2 < n ? abc.charAt((y >> 6) & 63) + abc.charAt(y & 63) : "==");
            }
        }
        pcmField.value = s;
        marks.value = JSON.stringify(out.words);
        var prompt = get("prompt");
        if (prompt) prompt.value = JSON.stringify([text, Number(get("tempo").value || 1), Number(get("pitch").value || 0)]);
        // An inexpensive cross-reader comparison, not a cryptographic digest.
        var hash = 2166136261;
        for (i = 0; i < s.length; ++i) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619);
        var id = ("00000000" + (hash >>> 0).toString(16)).slice(-8);
        result.value = (n / out.sampleRate).toFixed(2) + " s    /    " + n +
                       " samples    /    " + (Date.now() - start) + " ms    /    #" + id;
    } catch (err) {
        pcmField.value = "";
        marks.value = "";
        result.value = err.message || String(err);
    }
})(this);
