// SPDX-License-Identifier: Apache-2.0
// The output stage of Cloudy's Caramel-2 vocoder, adapted for a PDF button.
// No startup script, network, file access or audio playback.
(function (doc) {
    var result = doc.getField("result"), pcm = doc.getField("pcm");
    try {
        var digits = doc.getField("digits"), code = digits.valueAsString;
        if (typeof code !== "string") code = String(digits.value);
        // Firefox treats unspaced digit strings as numbers. A space between
        // digits preserves leading zeros in both tested PDF engines.
        code = code.replace(/ /g, "");
        if (!/^[0-9]{1,6}$/.test(code)) {
            pcm.value = "";
            result.value = "Enter one to six digits, using only 0 through 9.";
            return;
        }
        var start = Date.now();
        var words = __WORDS__, a = __SNAKE__, w = __KERNEL__, b = __BIAS__;
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        var lookup = [], i;
        for (i = 0; i < 64; ++i) lookup[alphabet.charCodeAt(i)] = i;

        // Each segment contains six additional history frames at the start,
        // so a causal 7 x 32 filter can exactly follow the selected trim.
        function render(word, bytes, offset) {
            var data = word.data, scale = word.scale, count = word.count;
            var hidden = new Float32Array((count + 6) * 32);
            var bits = 0, value = 0, pos = 0, j, t;
            for (j = 0; j < data.length; ++j) {
                value = (value << 6) | lookup[data.charCodeAt(j)];
                bits += 6;
                if (bits >= 8) {
                    bits -= 8;
                    var k = pos & 31, x = (((value >>> bits) & 255) - 128) * scale[k];
                    var s = Math.sin(a[k] * x);
                    hidden[pos++] = x + s * s / (a[k] + 1e-9);
                }
            }
            for (t = 0; t < count; ++t) {
                var sum = b;
                for (j = 0; j < 224; ++j) sum += w[j] * hidden[32 * t + j];
                // Apply a short fade to each end before writing PCM16.
                var fade = Math.min(1, t / 479, (count - 1 - t) / 1439);
                var y = Math.tanh(sum) * word.gain * fade;
                var sample = Math.max(-32768, Math.min(32767, Math.round(y * 32768)));
                bytes[2 * (offset + t)] = sample & 255;
                bytes[2 * (offset + t) + 1] = (sample >> 8) & 255;
            }
        }

        // Decode in input order, including repeats. Compute only the requested
        // words, then separate them by 60 milliseconds at the original 48 kHz.
        var gap = 2880, n = gap * (code.length - 1), at = 0;
        for (i = 0; i < code.length; ++i) n += words[code.charAt(i)].count;
        var bytes = new Uint8Array(2 * n);
        for (i = 0; i < code.length; ++i) {
            var word = words[code.charAt(i)];
            render(word, bytes, at);
            at += word.count + gap;
        }

        // All lengths are multiples of 480 samples. No Base64 padding is needed.
        var encoded = "";
        for (i = 0; i < bytes.length; i += 3) {
            var v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
            encoded += alphabet[v >>> 18] + alphabet[(v >>> 12) & 63] +
                       alphabet[(v >>> 6) & 63] + alphabet[v & 63];
        }
        var elapsed = Date.now() - start;
        pcm.value = encoded;
        result.value = code.split("").join(" ") + "    /    " + (n / 48000).toFixed(2) +
                       " s    /    " + n + " samples    /    " + elapsed + " ms to compute";
    } catch (error) {
        pcm.value = "";
        result.value = "This viewer could not run the demo. Try Firefox or Chrome.";
    }
})(this);
