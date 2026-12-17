// Each cover is a family of phase-shifted cubic curves, drawn at the
// screen's own pixel density. The voice label seeds custom covers.
export function cover(canvas: HTMLCanvasElement, index: number) {
	const ctx = canvas.getContext('2d')!;
	const W = 640,
		H = 470;
	canvas.width = W;
	canvas.height = H;
	ctx.lineWidth = 2.2;
	const styles = [
		['#fa5827', '#f84910', '#f8831a'],
		['#8156da', '#5224bd', '#ba74ee'],
		['#03a383', '#007862', '#18a686'],
		['#ef8a15', '#eb6508', '#eca900'],
		['#3380e6', '#2356c1', '#567cfb'],
		['#ee477b', '#ca255b', '#eb7b8f'],
	];
	const color = styles[index % styles.length];
	const grad = ctx.createLinearGradient(0, 0, W, 0);
	for (let k = 0; k < 3; k++) grad.addColorStop(k * 0.5, color[k]);
	ctx.strokeStyle = grad;
	for (let i = 0; i <= 42; i++) {
		const t = i / 42;
		ctx.beginPath();
		// The wave continues off the left and right edges like a record sleeve.
		switch (index % 6) {
			case 0:
				ctx.moveTo(-25, 243 + 105 * t);
				ctx.bezierCurveTo(127, 260 + 189 * t, 160 + 116 * t, 448 - 172 * t, 321 + 45 * t, 234 - 57 * t);
				ctx.bezierCurveTo(466 + 70 * t, 16 + 110 * t, 499 + 87 * t, 60 + 330 * t, 678, 245 + 52 * t);
				break;
			case 1:
				ctx.moveTo(-20, 289 + 96 * t);
				ctx.bezierCurveTo(103 + 100 * t, 325 - 82 * t, 194, 287 - 210 * t, 306 + 110 * t, 230 + 46 * t);
				ctx.bezierCurveTo(
					403 + 115 * t,
					182 + 192 * t,
					512 + 140 * t,
					445 - 539 * t,
					670,
					103 + 117 * t,
				);
				break;
			case 2:
				ctx.moveTo(-20, 186 + 143 * t);
				ctx.bezierCurveTo(
					130 + 77 * t,
					444 - 282 * t,
					154 + 55 * t,
					109 + 338 * t,
					286 + 44 * t,
					230 + 59 * t,
				);
				ctx.bezierCurveTo(433 + 30 * t, 363 - 266 * t, 506 + 95 * t, 60 - 70 * t, 667, 237 + 105 * t);
				break;
			case 3:
				ctx.moveTo(-16, 291 - 96 * t);
				ctx.bezierCurveTo(
					141 - 30 * t,
					395 - 44 * t,
					146 + 154 * t,
					338 - 253 * t,
					288 + 85 * t,
					251 - 52 * t,
				);
				ctx.bezierCurveTo(371 + 45 * t, 200 + 129 * t, 535 - 100 * t, 69 + 447 * t, 678, 159 - 65 * t);
				break;
			case 4:
				ctx.moveTo(-15, 304 - 58 * t);
				ctx.bezierCurveTo(216, 423 - 172 * t, 187 + 211 * t, 54 - 28 * t, 285 + 136 * t, 198 + 78 * t);
				ctx.bezierCurveTo(410 + 11 * t, 414 - 104 * t, 564, 476 - 279 * t, 690, 147 + 36 * t);
				break;
			default:
				ctx.moveTo(-15, 241 + 96 * t);
				ctx.bezierCurveTo(
					154 + 93 * t,
					180 + 60 * t,
					160 + 130 * t,
					431 - 10 * t,
					306 + 104 * t,
					238 - 74 * t,
				);
				ctx.bezierCurveTo(434 + 59 * t, 65 - 52 * t, 559, 230 - 117 * t, 696, 315 + 35 * t);
		}
		ctx.stroke();
	}
}
