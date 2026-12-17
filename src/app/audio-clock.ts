// Some audio devices can stop providing samples after sleep or disconnect.
// HTMLMediaElement and AudioContext may still report "playing" / "running".
// Require two consecutive stationary seconds in a visible tab before acting.
export function watchAudioClock(clock: { readonly currentTime: number }, onStall: () => void) {
	let last = clock.currentTime;
	let missed = 0;
	const timer = window.setInterval(() => {
		const current = clock.currentTime;
		missed = document.hidden || current !== last ? 0 : missed + 1;
		last = current;
		if (missed >= 2) {
			window.clearInterval(timer);
			onStall();
		}
	}, 1000);
	return () => window.clearInterval(timer);
}
