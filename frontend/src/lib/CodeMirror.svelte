<script>
	import { onMount } from 'svelte';
	import { EditorView, basicSetup } from 'codemirror';
	import { keymap } from '@codemirror/view';
	import { json } from '@codemirror/lang-json';
	import { oneDark } from '@codemirror/theme-one-dark';

	let { text = '', onChange, onSave } = $props();

	let host = $state(null);

	onMount(() => {
		const view = new EditorView({
			doc: text,
			parent: host,
			extensions: [
				basicSetup,
				json(),
				oneDark,
				keymap.of([
					{
						key: 'Mod-s',
						preventDefault: true,
						run: () => {
							onSave?.(view.state.doc.toString());
							return true;
						}
					}
				]),
				EditorView.theme({
					'&': { height: '100%', fontSize: '14px' },
					'.cm-scroller': {
						overflow: 'auto',
						fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
					}
				}),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) onChange?.(update.state.doc.toString());
				})
			]
		});

		return () => view.destroy();
	});
</script>

<div class="cm-host" bind:this={host}></div>

<style>
	.cm-host {
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden;
	}

	.cm-host :global(.cm-editor) {
		height: 100%;
	}
</style>
