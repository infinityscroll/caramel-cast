"""Build static JavaScript loops optimized for interpreters.

A 32-point block keeps butterfly intermediates in local variables. The outer
FFT stages share twiddles across a group. Swapping the two arrays applies
the inverse sign without another copy. The packed inverse uses the same
tables with stride two. No code generation happens in the reader.
"""

import re
from pathlib import Path

# Fixed cos/sin(2*pi*j/32) decimal strings keep the build independent of
# the host's libm. Multiples of pi/4 have simpler special cases.
ROOTS = {
    1: ("0.98078528040323043", "0.19509032201612825"),
    2: ("0.92387953251128674", "0.38268343236508978"),
    3: ("0.83146961230254524", "0.55557023301960218"),
    5: ("0.55557023301960229", "0.83146961230254524"),
    6: ("0.38268343236508984", "0.92387953251128674"),
    7: ("0.19509032201612833", "0.98078528040323043"),
    9: ("-0.19509032201612819", "0.98078528040323043"),
    10: ("-0.38268343236508973", "0.92387953251128674"),
    11: ("-0.55557023301960196", "0.83146961230254535"),
    13: ("-0.83146961230254535", "0.55557023301960218"),
    14: ("-0.92387953251128674", "0.38268343236508989"),
    15: ("-0.98078528040323043", "0.19509032201612861"),
}


def kernel(R, K, first=False):
    """Unroll one block of R complex values separated by stride K."""
    step = 1
    code = []
    for j in range(R):
        t = "p" if j == 0 else f"p+{K * j}"
        code.append(f"x{j}=r[{t}];y{j}=i[{t}];")
    while step < R:
        for j in range(step):
            t = step + j
            if not first:
                pos = f"(p+{K * j})*(scale*{R // (2 * step)})"
                code.append(f"c=cos[{pos}];s=sin[{pos}];")
            elif j != 0 and 2 * j != step and j * 4 != step and j * 4 != 3 * step:
                code.append(
                    f"c={ROOTS[(16 * j) // step][0]};s={ROOTS[(16 * j) // step][1]};"
                )
            for k in range(j, R, 2 * step):
                z = k + step
                if first and j == 0:
                    code.append(f"a=x{z};b=y{z};")
                elif first and 2 * j == step:
                    code.append(f"a=y{z};b=-x{z};")
                elif first and 4 * j == step:
                    code.append(f"a=(x{z}+y{z})*H;b=(y{z}-x{z})*H;")
                elif first and 4 * j == 3 * step:
                    code.append(f"a=(y{z}-x{z})*H;b=-(y{z}+x{z})*H;")
                else:
                    code.append(f"a=c*x{z}+s*y{z};b=c*y{z}-s*x{z};")
                code.append(f"x{z}=x{k}-a;y{z}=y{k}-b;x{k}+=a;y{k}+=b;")
        step *= 2
    for j in range(R):
        t = "p" if j == 0 else "p+" + str(K * j)
        code.append(f"r[{t}]=x{j};i[{t}]=y{j};")
    return "\n".join(code)


def generate_fft():
    """Emit a bit-reversed DIT FFT specialized for the three synthesis sizes."""
    R = 32
    lengths = (128, 256, 512)
    maxR = max(R, max(lengths) // R)
    names = ", ".join(f"x{k},y{k}" for k in range(maxR))
    s = f"""function transform(r,i,N,scale) {{
    var {names};
    var a,b,c,s,p,H=0.7071067811865476;
    for(p=0;p<N;p+={R}){{
    {kernel(R, 1, True)}
    }}
"""
    for n in lengths:
        s += f"if(N==={n})for(p=0;p<{R};p++){{\n"
        s += kernel(n // R, R)
        s += "\n}\n"
    return s + "}\n"


def projection():
    """Read each eight-element input tile once and reuse it across eight rows."""
    M = 8
    depth = 8
    variables = (
        [f"v{i}" for i in range(depth)]
        + [f"s{i}" for i in range(M)]
        + [f"p{i}" for i in range(M)]
        + ["blocks"]
    )
    rows = [
        f"var {', '.join(variables)};",
        f"blocks=rows-rows%{M};",
        f"for(j=0;j<blocks;j+={M})" + "{",
    ]
    rows.extend(f"s{i}=b[j+{i}];p{i}=(j+{i})*depth;" for i in range(M))
    rows.append("end=start+bulk;")
    rows.append("for(k=start;k<end;k+=8){")
    rows.append("".join(f"v{i}=x[k+{i}];" for i in range(depth)))
    for i in range(M):
        rows.append(
            f"s{i}+="
            + "+".join(f"v{j}*w[p{i}+{j}]" for j in range(depth))
            + f";p{i}+=8;"
        )
    rows.append("}")
    rows.append("for(;k<start+depth;k++){")
    rows.append("".join(f"s{i}+=x[k]*w[p{i}++];" for i in range(M)))
    rows.append("}")
    rows.extend(
        f"y[i*rows+j+{m}]=activation?s{m}/(1+Math.exp(-s{m})):s{m};" for m in range(M)
    )
    rows.append("}")
    rows.append("for(;j<rows;j++){")
    return "\n".join(rows)


def substitute(text, reference):
    impl = {
        "PROJECT": projection(),
        "SCRATCH": "var fr = new Float64Array(mid), fi = new Float64Array(mid);\n        var bitrev =",
        "FFT": generate_fft(),
        "FORWARD": "transform(re,im,n,1);",
        "INVERSE": (Path(__file__).parent / "inverse.js").read_text(encoding="ascii"),
    }

    def select(match):
        kind, baseline = match.groups()
        replacement = impl.pop(kind)
        return baseline if reference else replacement

    result = re.sub(
        r"/\*BEGIN ([A-Z]+)\*/(.*?)/\*END \1\*/", select, text, flags=re.DOTALL
    )
    if impl:
        raise ValueError(f"Missing template markers: {list(impl)}")
    return result
