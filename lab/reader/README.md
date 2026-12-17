# Caramel Reader for Mac

Open an included PDF, edit the line and press **Speak** or **Command-Return**. The Mac reader plays the result directly. It never puts PCM text on the clipboard. Use the popup next to **Open PDF** to switch examples. Edits live in memory and disappear when you switch pages or close the app.

## Included examples

| Page | What runs when you press Speak |
| --- | --- |
| Voice.pdf | The exact TinyVoice neural synthesizer embedded in the PDF button generates 24 kHz mono speech. Enter up to 140 English characters. Try the speed and pitch controls. |
| Digits.pdf | The PDF runs the final Caramel-2 vocoder layer on prepared features for the requested digits. Enter one to six digits. Leading zeros are preserved. Output is 48 kHz mono. |
| Saturn.pdf | **Play saved take** plays the original 48 kHz recording without a model. **Speak** generates the current script using the embedded Captain card and local Caramel-2 weights, or the installed Mac voice if selected. |
| Ada.pdf | The page holds an editable script and a reusable synthetic voice card. Choose **Mac · Samantha** for the installed system voice, or **Caramel-2 · Ada** for the attached voice with the original local checkpoint. |

Voice and Digits are optional build targets. Neither needs a separate speech model. The full Caramel-2 mode asks for the local **Original** folder the first time you press Speak. It verifies the five pinned BF16 checkpoint files, about 2.4 GB, and uses the [native CPU engine](../../native/README.md). The Compact checkpoint is unsupported. Keep the voice card private unless you have permission to share it.

To try an edit, open **Saturn.pdf** from the popup and press **Play saved take**. Replace the line with “We are about to land on the moon.” Press **Speak**. The saved performance remains intact. To keep your script, edit and save a copy in Firefox, then open the saved PDF in Reader. Reader uses the current form field, the original voice card and its own generation defaults. Timing, direction and generation settings from the attachment are ignored.

## Build

Use an Apple Silicon Mac running macOS 15 or later with recent Xcode Command Line Tools. Run these commands from this folder inside the Cast checkout. For a basic reader using the existing Ada demo, the Apple toolchain is sufficient.

~~~sh
SHEET=../pdf/ada-script.pdf ./build.sh
open "build/Caramel Reader.app"
~~~

Set `VOICE_PDF` to the approved, unmodified Voice.pdf to include TinyVoice. Add `DIGITS=1` for the original Digits demo or `SATURN=1` for the saved take example. Cast card and take sheets open even if you omit the examples. Omit both `VOICE_PDF` and `DIGITS` to build without a direct JavaScriptCore dependency. Set `CAST_ROOT` to an absolute project root if building from outside the checkout.

~~~sh
SHEET=../pdf/ada-script.pdf VOICE_PDF=../../docs/Voice.pdf DIGITS=1 SATURN=1 ./build.sh
~~~

## Build and verify a kit

Python is needed only for authoring the short companion Ada page, running the verifier and packaging. The app itself uses system frameworks and the existing C++ source. Skip `SHEET` to generate the short page automatically.

~~~sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
PYTHON=.venv/bin/python VOICE_PDF=../../docs/Voice.pdf DIGITS=1 SATURN=1 REPEATS=5 ./build.sh --kit
~~~

Use `--check` for the same tests without the archive. Set `WEIGHTS=/path/to/Original` to add the full Caramel-2 test. `--kit` creates `build/Caramel-Reader-macOS-arm64.zip` with screenshots and audio evidence, plus a separate SHA-256 file. It extracts the archive and verifies it again. To inspect a previously unpacked app, use `.venv/bin/python verify.py "/path/to/Caramel Reader.app"`. This experimental app is ad hoc signed, with no Apple Developer ID signature or notarization. Build locally from source if macOS restricts the prebuilt copy.

The offscreen test changes the input, presses the actual AppKit button and captures the WAV passed to AVAudioPlayer. It skips playback on the host speakers. Samantha is tested locally and her recording is discarded before packaging. The benchmark measures button press to decoded WAV in memory, including startup of a fresh JavaScript context. Its 50-character test line is “One ticket to Boston, please. The afternoon train.” The log reports the median, range and audio duration. Checks cover speed changes, leading zeros, corrupted attachments and modified PDFs. The Saturn test edits the form, verifies that replay still matches the original WAV byte for byte, and uses Caramel-2 for the revised script when `WEIGHTS` is set.

## Trust boundary

- Core Graphics renders the static page. Native fields and controls replace the browser-specific footer. Links, document-open actions, keystroke actions and attachments are never executed.
- Only the complete file hashes and decompressed button hashes in `Pins.h` authorize JavaScript. The build checks selected files against this list. The reader independently checks both hashes at runtime. Resaving an active PDF in any viewer breaks its fingerprint. Use the original and edit inside Reader.
- On Voice and Digits, each explicit Speak click runs only the reviewed Mouse Up stream in a fresh JavaScriptCore context. A minimal form adapter supplies the field values as data. There are no file, browser, network or native-method bindings. The reader decodes the returned PCM without changing its samples and supplies WAV framing for playback. Stop discards pending output or stops playback. A running computation can finish in the background.
- Cast script sheets take a separate data-only path. Reader accepts one unencrypted, unrotated page, one `cast_script` text field and one uncompressed attachment matching the subject. C2V1 sheets are up to 2.5 MB, 612 points wide and 400–850 points tall.
- Saved take sheets use the studio's 612 × 792 layout and C2T1 format, with the same file size limit as the studio. The native card parser verifies the WAV bounds, checksums and embedded C2V1 card. Both digests must match the subject. These checks detect damage and mismatches. They do not establish who created a file.
- The reader never dispatches the media annotation or follows a link. If a Screen is present it must reference the same attachment. Playback wraps only its bounded PCM samples in a fresh WAV header. The script editor stays independent of playback. Keep your original file because some editors remove attachments. Open files only from sources you trust.

Caramel-2 is by [Cloudy](https://cloudy.so). The Ada reference uses a synthetic [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) blend. See the [project credits](../../THIRD_PARTY.md), [native notices](../../native/NOTICE) and the credits attached to the pinned PDFs. Keep the license notices with redistributed builds.
