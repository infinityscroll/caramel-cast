// Caramel's fixed tokenizer is byte-fallback BPE with no pre-tokenizer. The
// short line limit makes a leftmost minimum-rank scan cheap and auditable.
export const tones = {
	normal: '',
	thinking: 'thoughtful and warm, speaking clearly with little pauses',
	happy: 'warm, smiling, cheerful tone',
	excited: 'joyful, warm and animated, speaking clearly at an easy pace',
	serious: 'serious, lower pitched, slow and restrained',
	shout: 'shouting loudly, projecting the voice over a long distance',
} as const;

export type Tone = keyof typeof tones;
const pauses = new Map([
	['<p:200>', 73442],
	['<p:500>', 73443],
	['<p:900>', 73444],
]);
const bytes = new TextEncoder();
const space = /[\s\x1C-\x1F\u0085]+/gu;
export type TimedPrompt = { ids: number[]; words: string[]; positions: number[] };
type Vocabulary = Record<string, number>;

export class Tokenizer {
	private vocab: Vocabulary;
	private ranks: Map<string, number>;
	private added: Map<string, number>;
	private split: RegExp;

	constructor(json: string) {
		const data: {
			model: { type: string; vocab: Vocabulary; merges: string[] };
			added_tokens: { content: string; id: number }[];
		} = JSON.parse(json);
		if (data.model.type !== 'BPE' || data.model.merges.length !== 104297)
			throw new Error('Use tokenizer.json from Caramel-2.');
		this.vocab = Object.assign(Object.create(null), data.model.vocab);
		this.ranks = new Map(data.model.merges.map((pair, i) => [pair, i]));
		this.added = new Map(data.added_tokens.map(({ content, id }) => [content, id]));
		this.split = new RegExp(
			'(' + [...this.added.keys()].map((s) => s.replaceAll('|', '\\|')).join('|') + ')',
			'g',
		);
	}

	private bpe(text: string, offset: number, ends: number[]): number[] {
		// Track exclusive UTF-16 ends. The artificial leading space overlaps
		// the first character, and byte-fallback pieces share an endpoint.
		const base = ends.length;
		let cursor = -1;
		const parts: string[] = [];
		for (const ch of '▁' + text.replaceAll(' ', '▁')) {
			cursor += ch.length;
			if (ch in this.vocab) parts.push(ch);
			else
				for (const b of bytes.encode(ch))
					parts.push('<0x' + b.toString(16).toUpperCase().padStart(2, '0') + '>');
			while (ends.length < base + parts.length) ends.push(offset + Math.max(1, cursor));
		}
		for (;;) {
			let at = -1;
			let best = Infinity;
			for (let i = 0; i + 1 < parts.length; i++) {
				const rank = this.ranks.get(parts[i] + ' ' + parts[i + 1]);
				if (rank !== undefined && rank < best) {
					best = rank;
					at = i;
				}
			}
			if (at === -1) break;
			parts.splice(at, 2, parts[at] + parts[at + 1]);
			ends.splice(base + at, 1);
		}
		return parts.map((part) => this.vocab[part] ?? 0);
	}

	prompt(text: string, description = ''): number[] {
		return this.withOffsets(text, description).ids;
	}

	/** The first token covering each displayed word, including the BOS offset. */
	withOffsets(text: string, description = ''): TimedPrompt {
		if (!text.trim()) throw new Error('Write a line to speak.');
		if (text.length > 600 || description.length > 240)
			throw new Error('Use a shorter line or voice description.');
		const prefix = description.trim() ? ('(' + description.trim() + ')').replace(space, ' ') : '';
		const source = (prefix + text).replace(space, ' ').trim();
		const ids = [1],
			words: string[] = [],
			positions: number[] = [];
		let cursor = 0;
		for (const chunk of source.split(/(<p:200>|<p:500>|<p:900>)/)) {
			const start = cursor + chunk.length - chunk.trimStart().length;
			cursor += chunk.length;
			const pause = pauses.get(chunk);
			if (pause !== undefined) {
				ids.push(pause);
				continue;
			}
			const base = ids.length,
				ends: number[] = [];
			let offset = 0;
			for (const part of chunk.trim().split(this.split)) {
				if (!part) continue;
				const token = this.added.get(part);
				if (token !== undefined) {
					ids.push(token);
					ends.push(offset + part.length);
				} else ids.push(...this.bpe(part, offset, ends));
				offset += part.length;
			}
			const hidden = Math.max(0, prefix.length - start);
			let at = 0;
			for (const word of chunk.trim().slice(hidden).matchAll(/\S+/gu)) {
				while (at < ends.length && ends[at] <= hidden + word.index) at++;
				words.push(word[0]);
				positions.push(base + at);
			}
		}
		ids.push(101);
		return { ids, words, positions };
	}
}
