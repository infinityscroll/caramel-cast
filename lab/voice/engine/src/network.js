/* TinyVoice. Fitted context network, duration head, acoustic frames and waveform.
   The packed JSON-compatible constants are injected at build time. */
var TinyVoice = (function () {
    "use strict";
    var W = null;
    var channels = 80, mid = 96, frameDim = 64;
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var base64 = new Int32Array(128);
    var z;
    for (z = 0; z < alphabet.length; z++) base64[alphabet.charCodeAt(z)] = z;

    function decode(text, from, to) {
        var out = new Uint8Array((to - from) * 3 / 4), n = 0, i, x;
        for (i = from; i < to; i += 4) {
            x = (base64[text.charCodeAt(i)] << 18) |
                (base64[text.charCodeAt(i+1)] << 12) |
                (base64[text.charCodeAt(i+2)] << 6) | base64[text.charCodeAt(i+3)];
            out[n++] = x >> 16; out[n++] = x >> 8; out[n++] = x;
        }
        return out;
    }

    // Each int8 row has its own float32 scale. Small vectors stay float32.
    function unpack(layout, text) {
        var bytes = decode(text, 0, text.length);
        var result = {}, n, info, scales, array, i, j, raw, row, width, rows;
        for (n = 0; n < layout.length; n++) {
            info = layout[n]; rows = info[2]; width = info[3];
            scales = new Float32Array(bytes.buffer, info[1], rows);
            if (!width) result[info[0]] = scales;
            else {
                raw = new Int8Array(bytes.buffer, info[1] + 4 * rows, rows * width);
                array = new Float32Array(rows * width);
                for (i = 0; i < rows; i++) {
                    row = i * width;
                    for (j = 0; j < width; j++) array[row + j] = raw[row + j] * scales[i];
                }
                result[info[0]] = array;
            }
        }
        return result;
    }

    function initialize() {
        if (!W) W = unpack(/*LAYOUT*/, /*BINARY*/);
    }

    function normalize(name, x, width) {
        var a = W[name + ".weight"], b = W[name + ".bias"];
        var y = new Float32Array(x.length), i, j, mean, v, sum;
        for (i = 0; i < x.length; i += width) {
            mean = 0; sum = 0;
            for (j = 0; j < width; j++) mean += x[i+j];
            mean /= width;
            for (j = 0; j < width; j++) {v = x[i+j]-mean; sum += v*v;}
            v = 1 / Math.sqrt(sum/width + 1e-5);
            for (j = 0; j < width; j++) y[i+j] = (x[i+j]-mean)*v*a[j]+b[j];
        }
        return y;
    }

    // Matrix multiplication and temporal convolution share the same hot loop.
    function project(name, x, width, activation) {
        var w = W[name + ".weight"], b = W[name + ".bias"], rows = b.length;
        var depth = w.length / rows, count = x.length / width;
        var y = new Float32Array(count*rows), i, j, k, start, end, ptr, sum;
        if (depth > width) {
            var padded = new Float32Array(x.length+depth-width);
            padded.set(x, (depth-width)/2);
            x = padded;
        }
        var bulk = depth - (depth % 8);
        for (i = 0; i < count; i++) {
            start = i * width;
            /*BEGIN PROJECT*/for (j = 0; j < rows; j++) {/*END PROJECT*/
                sum = b[j]; ptr = j * depth; end = start + bulk;
                for (k = start; k < end; k += 8, ptr += 8) {
                    sum += x[k] * w[ptr] + x[k+1] * w[ptr+1] +
                           x[k+2] * w[ptr+2] + x[k+3] * w[ptr+3] +
                           x[k+4] * w[ptr+4] + x[k+5] * w[ptr+5] +
                           x[k+6] * w[ptr+6] + x[k+7] * w[ptr+7];
                }
                for (; k < start + depth; k++) sum += x[k] * w[ptr++];
                y[i*rows+j] = activation ? sum/(1+Math.exp(-sum)) : sum;
            }
        }
        return y;
    }

    function plus(x,y) {
        var i;
        for (i = 0; i < x.length; i++) x[i] += y[i];
        return x;
    }

    function encode(p) {
        var n = p.length, c = new Float32Array(5*n), i, j, layer, x;
        for (i = 0; i < n; i++) {
            c[i*5] = Math.min(i/12,1);
            c[i*5+1] = Math.min((n-1-i)/12,1);
            c[i*5+2] = i/n;
            c[i*5+3] = p[n-2] === 7 ? 1 : 0;
            c[i*5+4] = p[n-2] === 8 ? 1 : 0;
        }
        x = project("features",c,5,false);
        for (i = 0; i < n; i++) {
            for (j = 0; j < channels; j++) x[i*channels+j] += W["embed.weight"][p[i]*channels+j];
        }
        for (i = 0; i < 4; i++) {
            layer = "blocks." + i;
            c = normalize(layer+".norm",x,channels);
            c = project(layer+".conv",c,channels,true);
            plus(x,project(layer+".out",c,channels,false));
        }
        return normalize("norm",x,channels);
    }

    function durations(p,x,rate) {
        var y = project("d2",project("d1",x,channels,true),48,false);
        var d = new Int32Array(p.length), n, i;
        for (i = 0; i < p.length; i++) {
            n = Math.exp(y[i*2]*0.6+2)-1;
            d[i] = p[i] < 17 && y[i*2+1] <= 0 ? 0 : Math.max(1,Math.min(60,Math.round(n/rate)));
        }
        return d;
    }

    function predict(hidden,d,count) {
        var i,j,k,t,r,b,p=0,row,weight;
        var phase = new Float32Array(count*8), context = project("p1",hidden,channels,false);
        for (i = 0; i < d.length; i++) {
            for (j = 0; j < d[i]; j++) {
                b = d[i]-1-j; r = (j+0.5)/d[i];
                phase[p++] = r; phase[p++] = 1-r;
                phase[p++] = Math.sin(Math.PI*r);
                phase[p++] = Math.log(1+d[i])/3;
                phase[p++] = Math.exp(-j); phase[p++] = Math.exp(-b);
                phase[p++] = Math.exp(-j/4); phase[p++] = Math.exp(-b/4);
            }
        }
        var x = project("p2",phase,8,false);
        p = 0;
        for (i = 0; i < d.length; i++) {
            for (j = 0; j < d[i]; j++) {
                for (k = 0; k < mid; k++) {
                    t = x[p]+context[i*mid+k];
                    x[p++] = t/(1+Math.exp(-t));
                }
            }
        }
        x = normalize("norm2",project("temporal",x,mid,false),frameDim);
        plus(x,project("hidden",x,frameDim,true));
        var out = project("out",x,frameDim,false);
        for (i = 0; i < count; i++) {
            row = i*135;
            for (j = 0; j < 135; j++) {
                weight = W.std[j];
                out[row+j] = W.mean[j] + out[row+j]*weight;
            }
        }
        return out;
    }
