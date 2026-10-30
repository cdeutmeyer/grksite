<script>
	import { onMount } from 'svelte';

	let { html = '', onChange, readOnly = false } = $props();

	let host = $state(null);
	let quill = null;
	let applying = false;

	function emit(source) {
		if (applying || !quill || source !== 'user') return;
		onChange?.(quill.root.innerHTML);
	}

	function setHtml(value) {
		if (!quill) return;
		applying = true;
		const next = value || '';
		try {
			const delta = quill.clipboard.convert({ html: next });
			quill.setContents(delta, 'silent');
		} catch {
			quill.root.innerHTML = next || '<p><br></p>';
		}
		applying = false;
	}

	function insertDataUrl(dataUrl) {
		const range = quill.getSelection(true) || { index: quill.getLength() };
		quill.insertEmbed(range.index, 'image', dataUrl, 'user');
		quill.setSelection(range.index + 1, 0, 'user');
	}

	function fileToDataUrl(file) {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result);
			reader.onerror = reject;
			reader.readAsDataURL(file);
		});
	}

	onMount(async () => {
		const { default: Quill } = await import('quill');
		await import('quill/dist/quill.snow.css');

		quill = new Quill(host, {
			theme: 'snow',
			readOnly,
			placeholder: readOnly ? '' : 'Write… paste or drop images here',
			modules: {
				toolbar: readOnly
					? false
					: {
							container: [
								[{ header: [1, 2, 3, false] }],
								['bold', 'italic', 'underline', 'strike'],
								[{ list: 'ordered' }, { list: 'bullet' }],
								['blockquote', 'code-block'],
								['link', 'image'],
								['clean']
							],
							handlers: {
								image() {
									const input = document.createElement('input');
									input.type = 'file';
									input.accept = 'image/*';
									input.onchange = async () => {
										const file = input.files?.[0];
										if (file) insertDataUrl(await fileToDataUrl(file));
									};
									input.click();
								}
							}
						}
			}
		});

		setHtml(html);
		quill.on('text-change', (_delta, _old, source) => emit(source));

		const root = quill.root;

		if (readOnly) return;

		async function onPaste(event) {
			const imageItems = [...(event.clipboardData?.items ?? [])].filter((item) =>
				item.type.startsWith('image/')
			);
			if (!imageItems.length) return;
			event.preventDefault();
			event.stopPropagation();
			for (const item of imageItems) {
				const file = item.getAsFile();
				if (file) insertDataUrl(await fileToDataUrl(file));
			}
		}

		async function onDrop(event) {
			const files = [...(event.dataTransfer?.files ?? [])].filter((file) =>
				file.type.startsWith('image/')
			);
			if (!files.length) return;
			event.preventDefault();
			event.stopPropagation();
			for (const file of files) insertDataUrl(await fileToDataUrl(file));
		}

		function onDragOver(event) {
			if ([...(event.dataTransfer?.items ?? [])].some((item) => item.type.startsWith('image/'))) {
				event.preventDefault();
			}
		}

		root.addEventListener('paste', onPaste, true);
		root.addEventListener('drop', onDrop, true);
		root.addEventListener('dragover', onDragOver, true);

		return () => {
			root.removeEventListener('paste', onPaste, true);
			root.removeEventListener('drop', onDrop, true);
			root.removeEventListener('dragover', onDragOver, true);
		};
	});
</script>

<div class="note-editor d-flex flex-column">
	<div bind:this={host}></div>
</div>

<style>
	.note-editor {
		flex: 1 1 auto;
		height: 100%;
		min-height: 0;
		overflow: hidden;
	}

	.note-editor :global(.ql-toolbar.ql-snow) {
		flex: 0 0 auto;
		border: 0;
		border-bottom: 1px solid var(--bs-border-color);
		background: #303030;
	}

	.note-editor :global(.ql-container.ql-snow) {
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		height: auto;
		min-height: 0;
		overflow: hidden;
		border: 0;
		font-size: 1rem;
		background: #222;
		color: #fff;
	}

	.note-editor :global(.ql-editor) {
		flex: 1 1 auto;
		height: auto;
		min-height: 0;
		overflow-y: auto;
	}

	.note-editor :global(.ql-editor.ql-blank::before) {
		color: #888;
		font-style: normal;
	}

	.note-editor :global(.ql-editor img) {
		max-width: 100%;
		height: auto;
	}

	.note-editor :global(.ql-snow .ql-stroke) {
		stroke: #ccc;
	}

	.note-editor :global(.ql-snow .ql-fill) {
		fill: #ccc;
	}

	.note-editor :global(.ql-snow .ql-picker) {
		color: #ccc;
	}

	.note-editor :global(.ql-snow .ql-picker-options) {
		background: #303030;
		border-color: var(--bs-border-color);
	}

	.note-editor :global(.ql-snow button:hover),
	.note-editor :global(.ql-snow button:focus),
	.note-editor :global(.ql-snow button.ql-active),
	.note-editor :global(.ql-snow .ql-picker-label:hover),
	.note-editor :global(.ql-snow .ql-picker-item:hover) {
		color: #fff;
	}

	.note-editor :global(.ql-snow.ql-toolbar button:hover .ql-stroke),
	.note-editor :global(.ql-snow.ql-toolbar button:focus .ql-stroke),
	.note-editor :global(.ql-snow.ql-toolbar button.ql-active .ql-stroke) {
		stroke: #fff;
	}
</style>
