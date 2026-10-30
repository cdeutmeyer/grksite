<script>
	import { onMount } from 'svelte';

	let { channel } = $props();

	let video = $state(null);
	let status = $state('Connecting…');

	onMount(() => {
		let player;
		let stopped = false;
		let retry;

		async function start() {
			status = 'Connecting…';
			const mpegts = (await import('mpegts.js')).default;
			if (stopped) return;
			if (!mpegts.isSupported()) {
				status = 'This browser cannot play the stream.';
				return;
			}

			player = mpegts.createPlayer(
				{
					type: 'flv',
					isLive: true,
					url: `/api/cameras/${channel}/live`
				},
				{
					enableWorker: false,
					lazyLoad: false,
					liveBufferLatencyChasing: true
				}
			);
			player.attachMediaElement(video);
			player.on(mpegts.Events.ERROR, () => {
				if (stopped) return;
				status = 'Reconnecting…';
				stopPlayer();
				retry = setTimeout(start, 1500);
			});
			player.on(mpegts.Events.MEDIA_INFO, () => {
				status = '';
			});
			player.load();
			video.play().catch(() => {});
		}

		function stopPlayer() {
			if (!player) return;
			try {
				player.pause();
				player.unload();
				player.detachMediaElement();
				player.destroy();
			} catch {
				/* already closed */
			}
			player = undefined;
		}

		start();

		return () => {
			stopped = true;
			clearTimeout(retry);
			stopPlayer();
		};
	});
</script>

<div class="player">
	<video
		bind:this={video}
		autoplay
		muted
		playsinline
		controls
		onplaying={() => (status = '')}
	></video>
	{#if status}
		<p>{status}</p>
	{/if}
</div>

<style>
	.player {
		position: relative;
		flex: 1 1 auto;
		min-height: 0;
		background: #000;
	}

	video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: #000;
	}

	p {
		position: absolute;
		left: 1rem;
		bottom: 1rem;
		margin: 0;
		color: #ccc;
	}
</style>
