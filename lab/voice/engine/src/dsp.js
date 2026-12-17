/* Two time-varying cepstral filters. One DFT carries the real excitation
   and the imaginary cepstrum, so each frame takes one forward transform. */
function renderWave(features, frames, pitch) {
    var length = frames * 256;
    var audio = new Float32Array(length);
    var source = new Float32Array(length);
    var angle = 0, i, j, cycles = Math.PI * 2;
    var hz = 200 * Math.pow(2, pitch / 12);
    var seed = 1567;

    function excitation() {
        var a, b, ratio, f, k, harmonic, s, pulse;
        for (i = 0; i < frames; i++) {
            a = features[135 * i];
            b = features[135 * Math.min(i + 1, frames - 1)];
            f = hz * Math.exp(a);
            ratio = Math.exp((b - a) / 256);
            for (j = 0; j < 256; j++) {
                angle += cycles * f / 24000;
                if (angle >= cycles) angle -= cycles;
                harmonic = 11280 / f;
                k = Math.floor(harmonic);
                s = 2 * Math.sin(angle * 0.5);
                pulse = s < 1e-7 ? k : Math.sin((k + 0.5) * angle) / s - 0.5;
                pulse += (harmonic - k) * Math.cos((k + 1) * angle);
                source[i * 256 + j] = pulse * Math.sqrt(2 / harmonic);
                f *= ratio;
            }
        }
    }

    function filter(harmonic) {
        var n = harmonic ? 512 : 256, mid = n / 2, stride = n / 4;
        var count = length / stride;
        var re = new Float64Array(n), im = new Float64Array(n);
        var win = new Float64Array(n), cos = new Float64Array(mid), sin = new Float64Array(mid);
        /*BEGIN SCRATCH*/var bitrev =/*END SCRATCH*/ new Int32Array(n);
        var frame, k, t, v, z, pos, row, next, sub, gain, s, h, xr, xi, cr, ci, a, b;
        for (k = 0; k < n; k++) {
            v = k; z = 0;
            for (t = 1; t < n; t *= 2) {z = 2 * z + (v & 1); v >>= 1;}
            bitrev[k] = z;
            win[k] = 0.5 - 0.5 * Math.cos(cycles * k / n);
            if (k < mid) {
                cos[k] = Math.cos(cycles * k / n);
                sin[k] = Math.sin(cycles * k / n);
            }
        }

        // Iterative radix-2 butterfly. Inputs are already in bit-reversed order.
        /*BEGIN FFT*/function transform(sign) {
            var step, half, base, p, q, u, x, y, cs, sn, d;
            for (half = 1; half < n; half *= 2) {
                step = half * 2;
                d = n / step;
                for (base = 0; base < n; base += step) {
                    for (p = base, u = 0; p < base + half; p++, u += d) {
                        q = p + half;
                        cs = cos[u]; sn = sign * sin[u];
                        x = cs * re[q] - sn * im[q];
                        y = sn * re[q] + cs * im[q];
                        re[q] = re[p] - x; im[q] = im[p] - y;
                        re[p] += x; im[p] += y;
                    }
                }
            }
        }

/*END FFT*/        // Source-filter OLA. The three windows near either boundary include
        // zero-valued excitation outside the requested waveform.
        for (frame = 0; frame < count + 2; frame++) {
            pos = frame * stride - mid;
            sub = Math.min(count - 1, frame);
            row = Math.floor(sub * stride / 256) * 135;
            for (k = 0; k < n; k++) {
                z = bitrev[k];
                re[z] = pos + k >= 0 && pos + k < length ? source[pos + k] * win[k] : 0;
                im[z] = 0;
            }
            if (harmonic) {
                next = (sub & 1) && row + 135 < features.length ? row + 135 : row;
                im[0] = features[row + 1] + features[next + 1] + features[row + 97 + (sub & 1)];
                for (k = 1; k < 80; k++)
                    im[bitrev[k]] = 2 * (features[row + 1 + k] + features[next + 1 + k]) / (4 + k);
                for (k = 1; k <= 16; k++)
                    im[bitrev[n - k]] = 2 * (features[row + 80 + k] + features[next + 80 + k]) / (4 + k);
            } else {
                im[0] = 2 * features[row + 99] + features[row + 131 + (sub & 3)];
                for (k = 1; k < 32; k++) im[bitrev[k]] = 4 * features[row + 99 + k] / (4 + k);
            }
            /*BEGIN FORWARD*/transform(-1);/*END FORWARD*/
            for (k = 0; k <= mid; k++) {
                t = (n - k) & (n - 1);
                xr = 0.5 * (re[k] + re[t]);
                xi = 0.5 * (im[k] - im[t]);
                cr = 0.5 * (im[k] + im[t]);
                ci = 0.5 * (re[t] - re[k]);
                gain = Math.exp(Math.max(-14, Math.min(6, cr)));
                s = gain * Math.sin(ci); h = gain * Math.cos(ci);
                a = xr * h - xi * s; b = xr * s + xi * h;
/*BEGIN INVERSE*/                re[k] = a; re[t] = a; im[k] = b; im[t] = -b;
            }
            for (k = 1; k < n; k++) {
                t = bitrev[k];
                if (t > k) {
                    z = re[k]; re[k] = re[t]; re[t] = z;
                    z = im[k]; im[k] = im[t]; im[t] = z;
                }
            }
            transform(1);
            for (k = Math.max(0, -pos); k < n && pos + k < length; k++)
                audio[pos + k] += re[k] * win[k] / (1.5 * n);
/*END INVERSE*/        }
    }

    excitation();
    filter(true);
    for (i = 0; i < length; i++) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        source[i] = (seed / 4294967296 - 0.5) * 3.464101615;
    }
    filter(false);
    return audio;
}

function master(pcm) {
    var i, peak = 0, energy = 0, previous = 0, filtered = 0, x;
    for (i = 0; i < pcm.length; i++) {
        x = pcm[i];
        filtered = x - previous + 0.985 * filtered;
        previous = x;
        pcm[i] = filtered;
        peak = Math.max(peak, Math.abs(filtered));
        energy += filtered * filtered;
    }
    if (!(peak > 0.00001) || !(peak < 1000)) throw new Error("Unstable speech signal.");
    var gain = Math.min(1.35 / peak, 0.14 * Math.sqrt(pcm.length / energy));
    var out = new Int16Array(pcm.length), edge;
    for (i = 0; i < pcm.length; i++) {
        edge = Math.min(1, i / 120, (pcm.length - i - 1) / 240);
        x = pcm[i] * gain;
        out[i] = Math.round(edge * 32000 * x / Math.sqrt(1 + x * x));
    }
    return out;
}
