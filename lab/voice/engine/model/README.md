# Model inputs and attribution

The voice is a new student of Muhammed Nazeem's Apache-2.0 [tiny-voca checkpoint](https://huggingface.co/n4ze3m/tiny-voca/tree/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600) at the 20 November 2026 revision. Its teacher has two voices. This project uses only F2. The [reference implementation](https://github.com/n4ze3m/tiny-voca/tree/8ecb8f250ef9a7fea00a885662b80053e9de81ed) describes the acoustic representation.

| File | Origin | SHA-256 |
| --- | --- | --- |
| student.npz | Our unquantized 179,545-parameter model with 135 means and standard deviations | `b5f81abb7fa623aecb1950068e0f3853f4034cec23087dad36872c89d46c8c8f` |
| config.json | [Unchanged teacher configuration](https://huggingface.co/n4ze3m/tiny-voca/blob/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600/config.json), used only for vocabulary IDs | `27bcbf322fc428581f0e959be1c141dd7751c61f4fed5eded326e779b215f69c` |
| lexicon.tsv | [Unchanged Dizione dictionary](https://huggingface.co/n4ze3m/tiny-voca/blob/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600/phonemizer/lexicon.tsv) | `3fc930345c6b3cabc533981c4b212fa309eec83913fcdbd42919338270d64b06` |

`student.npz` is a regular NumPy archive of named arrays. It has no Python object payloads. The build flattens every convolution by output channel and quantizes matrix rows symmetrically to signed int8 using `max(abs(row)) / 127` with a floor of 1e-8. The row scales and all vectors stay float32. The vocabulary uses `phone + 76 * stress`. The runtime adds weak function-word pronunciations and several technical terms before dictionary compression.

The [Dizione source notes](https://github.com/n4ze3m/dizione/blob/main/docs/design.md#sources-and-licences) attribute the dictionary to [CMUdict](https://github.com/cmusphinx/cmudict/tree/74790861f652b15e4ac49015a90074ad62a27690) and handwritten tables. The dictionary retains the BSD-style [CMUdict notice](../LICENSE.cmudict). The optional upstream Wikipedia-trained homograph classifier and letter model are absent. The teacher publisher's [homograph license](https://huggingface.co/n4ze3m/tiny-voca/blob/5fe06641d0afecb3c04bc9faca2cf64d9b2b1600/phonemizer/LICENSE.homograph-data) is byte-identical to the enclosed [Apache-2.0 license](../LICENSE).

The teacher author's [upstream synthetic speech dataset](https://huggingface.co/datasets/n4ze3m/tiny-voca) is listed separately under CC BY 4.0. This training recipe uses the Apache-licensed model with new text. It does not download or redistribute that dataset, reference recordings, eSpeak, or third-party audio samples.
