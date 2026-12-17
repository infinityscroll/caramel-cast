"""Make and consume playable Caramel-2 voice cards on Apple Silicon.

The bridge adds keys to engine.voices in memory. It never rewrites the
checkpoint or the stock voices.safetensors file.
"""

import argparse
from pathlib import Path

import caramel
import mlx.core as mx
import numpy as np
import soundfile as sf
from voice_card import VoiceCard

REF_START, REF_END = 103, 104
WEIGHTS = Path(__file__).resolve().parents[1] / "weights"


def _new_speaker(model, latents):
    """Batch the audio patches and compute the isolated VoxCPM2 reference prefix."""
    patches = mx.array(latents[None], dtype=mx.bfloat16)
    audio = model.enc_to_lm_proj(model.feat_encoder(patches))
    boundary = model.base_lm.embed_tokens(mx.array([[REF_START, REF_END]], mx.int32))
    mixed = mx.concatenate([boundary[:, :1], audio, boundary[:, 1:]], axis=1)
    hidden, base = model.base_lm(mixed, causal=True)
    # The reference markers are ordinary text embeddings. Quantize only audio.
    quantized = model.fsq_layer(hidden[:, 1:-1])
    primary = mx.concatenate([hidden[:, :1], quantized, hidden[:, -1:]], axis=1)
    padded = mx.pad(audio, [(0, 0), (1, 1), (0, 0)])
    fused = model.fusion_concat_proj(mx.concatenate([primary, padded], axis=-1))
    _, residual = model.residual_lm(fused, causal=True)
    state = {
        stack + key: mx.stack([layer[i] for layer in layers])
        for stack, layers in (("b", base), ("r", residual))
        for i, key in enumerate(("k", "v"))
    }
    mx.eval(state)
    features = latents.reshape(-1, 64)
    power = np.linalg.norm(features, axis=-1)
    active = features[power >= np.percentile(power, 25)].mean(axis=0)
    state["vec"] = active / (np.linalg.norm(active) + 1e-8)
    return state


def install(engine, card: VoiceCard, name="cast"):
    """Use the new name with ordinary engine.generate() or engine.stream()."""
    if not name or name in caramel.VOICES or "." in name:
        raise ValueError("Use a new voice ID with no dots.")
    engine.voices[name] = _new_speaker(engine.model, card.latents)
    return name


def export(engine, name, path):
    """Save one speaker in the stock five-tensor layout."""
    data = {f"{name}.{k}": mx.array(v) for k, v in engine.voices[name].items()}
    mx.save_safetensors(str(path), data)


def open_engine(weights):
    """Load either the original weights or a directory built by compact.py."""
    if (Path(weights) / "compact.json").is_file():
        from compact import PackedEngine

        return PackedEngine(weights)
    return caramel.CaramelEngine(Path(weights))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, default=WEIGHTS)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser(
        "create", help="Turn an authorized recording into a playable voice card."
    )
    make.add_argument("recording", type=Path)
    make.add_argument("--name", required=True)
    make.add_argument("--encoder", type=Path)
    make.add_argument("--output", "-o", type=Path, required=True)
    use = commands.add_parser("say", help="Read a new line using a voice card.")
    use.add_argument("card", type=Path)
    use.add_argument("text")
    use.add_argument("--tone", choices=caramel.STYLES, default="normal")
    use.add_argument("--best-of", type=int, choices=range(1, 5), default=1)
    use.add_argument("--output", "-o", type=Path, required=True)
    speed = use.add_mutually_exclusive_group()
    speed.add_argument(
        "--steps",
        type=int,
        choices=range(4, 17),
        help="Standard sampler, 10 steps by default.",
    )
    speed.add_argument(
        "--fast", action="store_true", help="Use the calibrated six-call sampler."
    )
    use.add_argument("--seed", type=int, default=697)
    save = commands.add_parser("export", help="Write the standard five-tensor cache.")
    save.add_argument("card", type=Path)
    save.add_argument("--output", "-o", type=Path, required=True)
    args = parser.parse_args()
    out = args.output.resolve()
    ext = {"create": ".cast.wav", "say": ".wav", "export": ".safetensors"}[args.command]
    if not out.name.lower().endswith(ext):
        parser.error("Choose an output ending in " + ext)
    if out.exists():
        parser.error(f"{out} already exists. Choose a new output path.")
    if args.command == "say":
        if (
            not args.text.strip()
            or len(args.text) > 600
            or not 0 <= args.seed <= 2**32 - 1
        ):
            parser.error("Use a short line and an unsigned 32-bit seed.")
        if args.fast and args.best_of != 1:
            parser.error("Fast mode reads one take at a time. Omit --best-of.")
    if args.command != "create" and not any(
        (args.weights / f).is_file() for f in ("model.safetensors", "compact.json")
    ):
        parser.error("Missing weights. Follow the Python quickstart in README.md.")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        if args.command == "create":
            from encoder import from_recording

            encoder = args.encoder or args.weights / "audiovae.safetensors"
            card = from_recording(args.recording, args.name, encoder)
            out.write_bytes(card.to_bytes())
        else:
            card = VoiceCard.read(args.card)
            engine = open_engine(args.weights)
            name = install(engine, card)
            if args.command == "export":
                export(engine, name, out)
            elif args.fast:
                from fewstep import FewStep

                chunks = FewStep(engine).stream(
                    args.text, voice=name, style=args.tone, seed=args.seed
                )
                audio = caramel._master_audio(np.concatenate(list(chunks)))
                if not np.isfinite(audio).all() or np.max(np.abs(audio)) < 0.001:
                    raise ValueError("Silent or unstable take. Try another seed.")
                sf.write(out, audio, caramel.SAMPLE_RATE, subtype="PCM_24")
            else:
                engine.generate(
                    args.text,
                    voice=name,
                    style=args.tone,
                    seed=args.seed,
                    steps=args.steps or 10,
                    output=out,
                    best_of=args.best_of,
                )
    except (ValueError, OSError, RuntimeError, KeyError) as error:
        parser.error(str(error))
    print(f"Saved {out}")


if __name__ == "__main__":
    main()
