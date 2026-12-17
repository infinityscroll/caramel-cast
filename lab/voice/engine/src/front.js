    // The pronunciation dictionary is front-coded, then split into small
    // independently decodable blocks. One lookup reads at most 96 entries.
    var index = /*INDEX*/;
    var dictionary = /*DICT*/;
    var symbols = /*SYMBOLS*/;
    function lookup(word) {
        var lo = 0, hi = index.length, m;
        while (lo + 1 < hi) {
            m = (lo + hi) >> 1;
            if (index[m][0] <= word) lo = m;
            else hi = m;
        }
        var end = lo+1 < index.length ? index[lo+1][1] : dictionary.length;
        var data = decode(dictionary,index[lo][1],end);
        var key = "", off = 0, i, code, phon = [];
        for (i = 0; i < index[lo][2]; i++) {
            // The upper and lower nibbles count shared letters and phones.
            code = data[off++];
            key = key.slice(0,code >> 4);
            phon.length = code & 15;
            do {
                code = data[off++];
                key += String.fromCharCode(code & 127);
            } while (code < 128);
            if (key > word) return null;
            do {
                code = data[off++];
                phon.push(symbols[code & 127]);
            } while (code < 128);
            if (key === word) return phon;
        }
        return null;
    }
    var digit = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
    var tens = ["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"];
    function integer(n) {
        if (n < 20) return [digit[n]];
        if (n < 100) return [tens[Math.floor(n/10)]].concat(n%10 ? [digit[n%10]] : []);
        var k = n < 1000 ? 100 : n < 1000000 ? 1000 : n < 1000000000 ? 1000000 : 1000000000;
        var scale = k===100 ? "hundred" : k===1000 ? "thousand" : k===1000000 ? "million" : "billion";
        return integer(Math.floor(n/k)).concat([scale],n%k ? integer(n%k) : []);
    }
    function numberWords(token) {
        var pieces = token.split("."), left = pieces[0], out = [], i;
        if (left.length > 10 || left.charAt(0) === "0") {
            for (i=0;i<left.length;i++) out.push(digit[+left.charAt(i)]);
        } else out = integer(+left);
        if (pieces.length>1) {
            out.push("point");
            for (i=0;i<pieces[1].length;i++) out.push(digit[+pieces[1].charAt(i)]);
        }
        return out;
    }
    var letters = [[135],[18,125],[27,125],[20,125],[125],[126,23],[40,125],[135,39],[136],[40,135],[21,135],[126,35],[126,32],[126,33],[138],[17,125],[21,37,133],[129,36],[126,27],[19,125],[37,133],[24,125],[20,128,18,74,37,133],[126,21,27],[38,136],[28,125]];
    var singles = [[51],[18],[21],[20],[50],[23],[22],[31],[47],[40],[21],[35],[32],[33],[53],[17],[21],[36],[27],[19],[52],[24],[38],[21,27],[48],[28]];
    var pairs = {sh:29,ch:39,th:25,ph:23,ng:34,ee:49,ea:49,oo:57,ou:63,oi:61,oy:61,ow:63,oa:62,ai:59,ay:59,er:45,or:68,ar:66,ir:45,ck:21};
    function guess(word) {
        var out = [], i, c, pair, j;
        var s = word.replace(/'/g,"");
        for (i=0;i<s.length;i++) {
            c = s.charAt(i); pair = s.slice(i,i+2);
            if (pair.length===2 && pairs[pair]) {out.push(pairs[pair]);i++;continue;}
            if (i && c===s.charAt(i-1)) continue;
            if (c==="e" && s.length>3 && i===s.length-1) continue;
            if (c==="c" && /[eiy]/.test(s.charAt(i+1))) out.push(27);
            else out = out.concat(singles[s.charCodeAt(i)-97]);
        }
        for (j=0;j<out.length;j++) {
            if (out[j]>=43) {out[j]+=76;break;}
        }
        return out;
    }
    function pronounce(raw) {
        var word=raw.toLowerCase(), p=lookup(word), i;
        if (p) return p;
        if (/^[A-Z]{2,6}$/.test(raw) || !/[aeiouy]/.test(word)) {
            p=[];
            for (i=0;i<word.length;i++) if (word.charAt(i)!=="'") p=p.concat(letters[word.charCodeAt(i)-97]);
            return p;
        }
        if (/s$/.test(word) && (p=lookup(word.replace(/'?s$/,""))))
            return p.concat([17,19,21,23,25].indexOf(p[p.length-1])>=0?27:28);
        if (/ing$/.test(word) && (p=lookup(word.slice(0,-3))||lookup(word.slice(0,-3)+"e"))) return p.concat([47,34]);
        return guess(word);
    }

    function phonemes(text) {
        if (typeof text !== "string" || text.length > 240) throw new Error("Use up to 240 characters.");
        text=text.replace(/[\u2018\u2019]/g,"'").replace(/[\u2013\u2014]/g,", ");
        var tokens=text.match(/[A-Za-z]+(?:'[A-Za-z]+)*|[0-9]+(?:\.[0-9]+)?|[,.?!:;]/g)||[];
        var p=[1], words=[], i, j, parts, word, start, mark;
        for (i=0;i<tokens.length;i++) {
            word=tokens[i];
            mark=",.?!:;".indexOf(word);
            if(mark>=0) {
                if(p[p.length-1]>=17) p.push(mark>3 || i<tokens.length-1 ? 5 : 5+mark);
                continue;
            }
            parts=/^[0-9]/.test(word) ? numberWords(word) : [word];
            start=p.length;
            for(j=0;j<parts.length;j++){
                if(p[p.length-1]>=17) p.push(3);
                if(!j) start=p.length;
                p=p.concat(pronounce(parts[j]));
                if(p.length>320) throw new Error("Split this line into shorter sentences.");
            }
            words.push({word:word,first:start,last:p.length});
        }
        if(!words.length) throw new Error("Enter English words or numbers.");
        if(p[p.length-1]>=17) p.push(6);
        if(p[p.length-1]===5) p[p.length-1]=6;
        p.push(2);
        return {ids:p,words:words};
    }

    function speak(text,options) {
        options=options||{};
        var rate=options.rate===undefined ? 1 : options.rate;
        var pitch=options.pitch===undefined ? 0 : options.pitch;
        if(typeof rate!=="number" || !(rate>=0.65 && rate<=1.5)) throw new Error("Choose a rate between 0.65 and 1.5.");
        if(typeof pitch!=="number" || !(pitch>=-5 && pitch<=5)) throw new Error("Choose a pitch from -5 to 5 semitones.");
        var line=phonemes(text), p=line.ids, words=[], i, w;
        initialize();
        var h=encode(p), d=durations(p,h,rate), offset=[0], n=0;
        for(i=0;i<d.length;i++) {
            if(p[i]===5 && d[i]<10) d[i]=Math.round(12/rate);
            n+=d[i]; offset.push(n);
        }
        if(n>1800) throw new Error("Split this line into shorter sentences.");
        var y=predict(h,d,n);
        var raw=renderWave(y,n,pitch);
        var trim=Math.max(0,d[0]-6);
        for(i=0;i<line.words.length;i++){
            w=line.words[i];
            words.push({word:w.word,start:(offset[w.first]-trim)*256/24000,end:(offset[w.last]-trim)*256/24000});
        }
        return {sampleRate:24000,pcm:master(raw.subarray(trim*256)),words:words};
    }
    return {speak:speak,phonemes:phonemes};
}());
